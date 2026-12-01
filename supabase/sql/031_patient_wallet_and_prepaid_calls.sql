-- Apply only to the dedicated Medlive Doctor Supabase project, after 030_search_qa_and_doctor_cleanup.sql.
-- 1) Creates patient wallet balance & transaction ledger tables (prepaid ₹200 consultation billing).
-- 2) Enforces sufficient wallet balance (>= ₹200) inside create_matched_consultation_request and atomically debits ₹200.
-- 3) Automatically refunds ₹200 back into patient wallet if a call is cancelled or expires before a doctor accepts.
-- 4) Credits doctor earnings directly on completion without pending/deferred UPI steps.

create table if not exists public.patient_wallets (
  patient_id uuid primary key,
  balance_paise bigint not null default 0 check (balance_paise >= 0),
  currency text not null default 'INR' check (currency = 'INR'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.patient_wallets enable row level security;
revoke all on table public.patient_wallets from anon, authenticated;
grant all on table public.patient_wallets to service_role;

create table if not exists public.patient_wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patient_wallets(patient_id) on delete cascade,
  consultation_id uuid references public.consultation_requests(id) on delete set null,
  entry_type text not null check (entry_type in ('topup', 'consultation_debit', 'consultation_refund', 'adjustment')),
  amount_paise bigint not null check (amount_paise <> 0),
  balance_after_paise bigint not null check (balance_after_paise >= 0),
  currency text not null default 'INR' check (currency = 'INR'),
  description text not null check (char_length(btrim(description)) between 1 and 300),
  created_at timestamptz not null default now()
);

create index if not exists patient_wallet_transactions_patient_created_idx
  on public.patient_wallet_transactions(patient_id, created_at desc);

create unique index if not exists patient_wallet_debit_unique
  on public.patient_wallet_transactions(consultation_id)
  where consultation_id is not null and entry_type = 'consultation_debit';

create unique index if not exists patient_wallet_refund_unique
  on public.patient_wallet_transactions(consultation_id)
  where consultation_id is not null and entry_type = 'consultation_refund';

alter table public.patient_wallet_transactions enable row level security;
revoke all on table public.patient_wallet_transactions from anon, authenticated;
grant all on table public.patient_wallet_transactions to service_role;

create or replace function public.get_patient_wallet_summary(
  p_patient_id uuid
)
returns table(
  patient_id uuid,
  balance_paise bigint,
  currency text,
  consultation_fee_paise integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_patient_id is null then
    raise exception 'Patient ID is required';
  end if;

  insert into public.patient_wallets(patient_id, balance_paise)
  values (p_patient_id, 0)
  on conflict (patient_id) do nothing;

  return query
  select
    w.patient_id,
    w.balance_paise,
    w.currency,
    20000 as consultation_fee_paise
  from public.patient_wallets w
  where w.patient_id = p_patient_id;
end;
$$;

revoke all on function public.get_patient_wallet_summary(uuid) from public, anon, authenticated;
grant execute on function public.get_patient_wallet_summary(uuid) to service_role;

create or replace function public.top_up_patient_wallet(
  p_patient_id uuid,
  p_amount_paise integer,
  p_note text default null
)
returns table(
  transaction_id uuid,
  patient_id uuid,
  balance_paise bigint,
  amount_paise bigint,
  entry_type text,
  description text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_balance bigint;
  v_desc text := coalesce(nullif(btrim(coalesce(p_note, '')), ''), 'Added money to MedLive Wallet');
  v_tx public.patient_wallet_transactions%rowtype;
begin
  if p_patient_id is null then
    raise exception 'Patient ID is required';
  end if;
  if p_amount_paise is null or p_amount_paise < 10000 or p_amount_paise > 5000000 then
    raise exception 'Top-up amount must be between ₹100 and ₹50,000';
  end if;

  insert into public.patient_wallets(patient_id, balance_paise)
  values (p_patient_id, 0)
  on conflict (patient_id) do nothing;

  update public.patient_wallets
     set balance_paise = balance_paise + p_amount_paise,
         updated_at = now()
   where patient_wallets.patient_id = p_patient_id
  returning patient_wallets.balance_paise into v_balance;

  insert into public.patient_wallet_transactions(
    patient_id,
    consultation_id,
    entry_type,
    amount_paise,
    balance_after_paise,
    currency,
    description
  )
  values (
    p_patient_id,
    null,
    'topup',
    p_amount_paise,
    v_balance,
    'INR',
    left(v_desc, 300)
  )
  returning * into v_tx;

  return query
  select
    v_tx.id,
    v_tx.patient_id,
    v_balance,
    v_tx.amount_paise,
    v_tx.entry_type,
    v_tx.description,
    v_tx.created_at;
end;
$$;

revoke all on function public.top_up_patient_wallet(uuid, integer, text) from public, anon, authenticated;
grant execute on function public.top_up_patient_wallet(uuid, integer, text) to service_role;

create or replace function public.refund_patient_wallet_for_consultation(
  p_consultation_id uuid,
  p_reason text default null
)
returns table(
  refunded boolean,
  patient_id uuid,
  balance_paise bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_request public.consultation_requests%rowtype;
  v_balance bigint := 0;
  v_desc text := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Automatic wallet refund for unfulfilled consultation');
  v_has_debit boolean := false;
begin
  select * into v_request
  from public.consultation_requests
  where id = p_consultation_id
  for update;

  if not found then
    return query select false, null::uuid, 0::bigint;
    return;
  end if;

  if v_request.payment_status <> 'paid' or v_request.status not in ('cancelled', 'expired') then
    select coalesce(w.balance_paise, 0) into v_balance
    from public.patient_wallets w
    where w.patient_id = v_request.patient_id;
    return query select false, v_request.patient_id, coalesce(v_balance, 0)::bigint;
    return;
  end if;

  select exists (
    select 1
    from public.patient_wallet_transactions t
    where t.consultation_id = p_consultation_id
      and t.patient_id = v_request.patient_id
      and t.entry_type = 'consultation_debit'
  ) into v_has_debit;

  if not v_has_debit then
    select coalesce(w.balance_paise, 0) into v_balance
    from public.patient_wallets w
    where w.patient_id = v_request.patient_id;
    return query select false, v_request.patient_id, coalesce(v_balance, 0)::bigint;
    return;
  end if;

  if exists (
    select 1
    from public.patient_wallet_transactions t
    where t.consultation_id = p_consultation_id
      and t.entry_type = 'consultation_refund'
  ) then
    select coalesce(w.balance_paise, 0) into v_balance
    from public.patient_wallets w
    where w.patient_id = v_request.patient_id;
    return query select false, v_request.patient_id, coalesce(v_balance, 0)::bigint;
    return;
  end if;

  insert into public.patient_wallets(patient_id, balance_paise)
  values (v_request.patient_id, 0)
  on conflict (patient_id) do nothing;

  update public.patient_wallets
     set balance_paise = balance_paise + greatest(0, v_request.patient_price_paise),
         updated_at = now()
   where patient_wallets.patient_id = v_request.patient_id
  returning patient_wallets.balance_paise into v_balance;

  insert into public.patient_wallet_transactions(
    patient_id,
    consultation_id,
    entry_type,
    amount_paise,
    balance_after_paise,
    currency,
    description
  )
  values (
    v_request.patient_id,
    p_consultation_id,
    'consultation_refund',
    greatest(0, v_request.patient_price_paise),
    v_balance,
    'INR',
    left(v_desc, 300)
  );

  update public.consultation_requests
     set payment_status = 'refunded'
   where id = p_consultation_id;

  return query select true, v_request.patient_id, v_balance;
end;
$$;

revoke all on function public.refund_patient_wallet_for_consultation(uuid, text) from public, anon, authenticated;
grant execute on function public.refund_patient_wallet_for_consultation(uuid, text) to service_role;

create or replace function public.trg_refund_wallet_on_unanswered_consultation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status in ('cancelled', 'expired')
     and old.status in ('payment_pending', 'pending', 'offered', 'declined')
     and new.payment_status = 'paid' then
    perform public.refund_patient_wallet_for_consultation(
      new.id,
      case
        when new.status = 'cancelled' then 'Consultation request cancelled — ₹200 refunded to wallet'
        else 'No online doctor accepted in time — ₹200 refunded to wallet'
      end
    );
  end if;
  return new;
end;
$;

revoke all on function public.trg_refund_wallet_on_unanswered_consultation() from public, anon, authenticated;

drop trigger if exists refund_wallet_on_unanswered_consultation on public.consultation_requests;
create trigger refund_wallet_on_unanswered_consultation
after update of status on public.consultation_requests
for each row
execute function public.trg_refund_wallet_on_unanswered_consultation();

-- Require at least ₹200 in MedLive Patient Wallet and atomically debit before creating any paid consultation.
create or replace function public.create_matched_consultation_request(
  p_patient_id uuid,
  p_patient_display_name text,
  p_specialty text,
  p_patient_locality text,
  p_request_type text,
  p_symptoms_summary text,
  p_patient_latitude double precision default null,
  p_patient_longitude double precision default null,
  p_immediate_dispatch boolean default false,
  p_allow_specialty_fallback boolean default true
)
returns table(request_id uuid, assigned_doctor_id uuid, request_status text, payment_status text)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_request_id uuid;
  v_location extensions.geography;
  v_wallet_balance bigint := 0;
  v_new_balance bigint := 0;
  v_fee_paise constant integer := 20000;
begin
  if p_request_type not in ('standard', 'emergency') then
    raise exception 'Invalid request type';
  end if;
  if p_symptoms_summary is not null and char_length(p_symptoms_summary) > 4000 then
    raise exception 'Symptoms summary is too long';
  end if;
  if (p_patient_latitude is null) <> (p_patient_longitude is null) then
    raise exception 'Both patient latitude and longitude are required';
  end if;
  if p_patient_latitude is not null then
    if p_patient_latitude < -90 or p_patient_latitude > 90
       or p_patient_longitude < -180 or p_patient_longitude > 180 then
      raise exception 'Patient coordinates are invalid';
    end if;
    v_location := extensions.ST_SetSRID(
      extensions.ST_MakePoint(p_patient_longitude, p_patient_latitude),
      4326
    )::extensions.geography;
  end if;

  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('medlive.internal_dispatch', 'on', true);

  -- Expire stale unaccepted requests cleanly (which also refunds any wallet-funded unanswered calls).
  update public.doctor_offer_attempts doa
  set state = 'expired',
      responded_at = coalesce(doa.responded_at, now())
  where doa.state = 'offered'
    and doa.expires_at <= now()
    and exists (
      select 1 from public.consultation_requests r
      where r.id = doa.consultation_id
        and r.patient_id = p_patient_id
        and r.status in ('offered', 'pending')
    );

  update public.consultation_requests r
  set status = 'expired',
      offer_expires_at = null
  where r.patient_id = p_patient_id
    and (
      (r.status = 'payment_pending' and r.created_at <= now() - interval '90 seconds')
      or (r.status = 'pending' and r.offer_attempt_count = 0 and r.created_at <= now() - interval '90 seconds')
      or (r.status = 'offered' and (r.offer_expires_at is null or r.offer_expires_at <= now() - interval '30 seconds'))
    );

  if exists (
    select 1 from public.consultation_requests r
    where r.patient_id = p_patient_id
      and r.status in ('payment_pending', 'pending', 'offered', 'accepted', 'in_progress')
      and r.created_at > now() - interval '10 minutes'
  ) then
    raise exception 'An active consultation request already exists for this patient';
  end if;

  insert into public.patient_wallets(patient_id, balance_paise)
  values (p_patient_id, 0)
  on conflict (patient_id) do nothing;

  select w.balance_paise into v_wallet_balance
  from public.patient_wallets w
  where w.patient_id = p_patient_id
  for update;

  if coalesce(v_wallet_balance, 0) < v_fee_paise then
    raise exception 'Insufficient wallet balance. Add at least ₹200 to your MedLive Wallet before placing a call.';
  end if;

  update public.patient_wallets
     set balance_paise = balance_paise - v_fee_paise,
         updated_at = now()
   where patient_id = p_patient_id
  returning balance_paise into v_new_balance;

  insert into public.consultation_requests(
    patient_id,
    patient_display_name,
    doctor_id,
    specialty,
    patient_locality,
    request_type,
    status,
    symptoms_summary,
    patient_price_paise,
    doctor_entitlement_paise,
    platform_fee_paise,
    payment_status,
    offer_attempt_count,
    offer_expires_at,
    allow_specialty_fallback
  )
  values (
    p_patient_id,
    left(p_patient_display_name, 120),
    null,
    nullif(btrim(p_specialty), ''),
    nullif(btrim(p_patient_locality), ''),
    p_request_type,
    'pending',
    nullif(btrim(p_symptoms_summary), ''),
    v_fee_paise,
    19000,
    1000,
    'paid',
    0,
    null,
    coalesce(p_allow_specialty_fallback, true)
  )
  returning id into v_request_id;

  insert into public.patient_wallet_transactions(
    patient_id,
    consultation_id,
    entry_type,
    amount_paise,
    balance_after_paise,
    currency,
    description
  )
  values (
    p_patient_id,
    v_request_id,
    'consultation_debit',
    -v_fee_paise,
    v_new_balance,
    'INR',
    case
      when nullif(btrim(p_specialty), '') is not null then 'Consultation call (' || btrim(p_specialty) || ')'
      else 'Instant doctor consultation call'
    end
  );

  if v_location is not null then
    insert into public.consultation_match_locations(consultation_id, patient_geog, expires_at)
    values (v_request_id, v_location, now() + interval '30 minutes');
  end if;

  return query select v_request_id, null::uuid, 'pending'::text, 'paid'::text;
end;
$$;

revoke all on function public.create_matched_consultation_request(uuid,text,text,text,text,text,double precision,double precision,boolean,boolean) from public, anon, authenticated;
grant execute on function public.create_matched_consultation_request(uuid,text,text,text,text,text,double precision,double precision,boolean,boolean) to service_role;

-- Direct doctor wallet credit on completion (no deferred or pending UPI settlement).
create or replace function public.credit_doctor_after_paid_completion()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.status = 'completed' and new.doctor_id is not null and new.payment_status = 'paid' then
    delete from public.doctor_ledger_entries e
    where e.consultation_id = new.id
      and e.doctor_id = new.doctor_id
      and e.entry_type = 'consultation_pending_payment';

    insert into public.doctor_ledger_entries(
      doctor_id, consultation_id, entry_type, amount_paise, currency, description
    )
    values (
      new.doctor_id,
      new.id,
      'consultation_credit',
      new.doctor_entitlement_paise,
      'INR',
      'Direct credit from patient MedLive Wallet'
    )
    on conflict (consultation_id, doctor_id)
      where consultation_id is not null and entry_type = 'consultation_credit'
    do nothing;
  end if;

  return new;
end;
$function$;

revoke all on function public.credit_doctor_after_paid_completion() from public, anon, authenticated;

create or replace function public.get_doctor_wallet_summary_v2()
returns table(
  earned_paise bigint,
  paid_out_paise bigint,
  pending_withdrawal_paise bigint,
  available_paise bigint,
  pending_payment_paise bigint
)
language sql
security invoker
set search_path = public
as $function$
  with ledger as (
    select
      coalesce(sum(case
        when entry_type <> 'consultation_pending_payment' and amount_paise > 0
        then amount_paise else 0 end), 0)::bigint as earned,
      coalesce(sum(case when entry_type = 'payout' then abs(amount_paise) else 0 end), 0)::bigint as paid,
      coalesce(sum(case
        when entry_type = 'consultation_pending_payment' and amount_paise > 0
        then amount_paise else 0 end), 0)::bigint as pending_payment
    from public.doctor_ledger_entries
    where doctor_id = (select auth.uid())
  ),
  withdrawals as (
    select coalesce(sum(amount_paise), 0)::bigint as pending
    from public.doctor_withdrawal_requests
    where doctor_id = (select auth.uid())
      and status in ('requested','processing')
  )
  select
    ledger.earned,
    ledger.paid,
    withdrawals.pending,
    greatest(0, ledger.earned - ledger.paid - withdrawals.pending),
    ledger.pending_payment as pending_payment_paise
  from ledger, withdrawals;
$function$;

revoke all on function public.get_doctor_wallet_summary_v2() from public, anon;
grant execute on function public.get_doctor_wallet_summary_v2() to authenticated;

notify pgrst, 'reload schema';
