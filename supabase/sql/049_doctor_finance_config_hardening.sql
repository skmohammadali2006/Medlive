-- Apply only to the dedicated Medlive DOCTOR Supabase project.
-- Atomic admin wallet adjustments, payout state transitions, and public config cleanup.

alter table public.consultation_requests
  add column if not exists updated_at timestamptz not null default now();

create or replace function public.touch_consultation_requests_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists touch_consultation_requests_updated_at on public.consultation_requests;
create trigger touch_consultation_requests_updated_at
before update on public.consultation_requests
for each row execute function public.touch_consultation_requests_updated_at();

alter table public.patient_wallet_transactions
  add column if not exists admin_approval_id uuid;

create unique index if not exists patient_wallet_transactions_admin_approval_unique
  on public.patient_wallet_transactions(admin_approval_id)
  where admin_approval_id is not null;

create or replace function public.admin_adjust_patient_wallet(
  p_patient_id uuid,
  p_adjustment_id uuid,
  p_amount_paise bigint,
  p_description text
)
returns table(
  previous_balance_paise bigint,
  balance_after_paise bigint,
  transaction_id uuid
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_wallet public.patient_wallets%rowtype;
  v_existing public.patient_wallet_transactions%rowtype;
  v_next_balance bigint;
  v_description text := left(btrim(coalesce(p_description, 'Administrative wallet adjustment')), 300);
begin
  if coalesce(current_setting('role', true), '') <> 'service_role'
     and coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required for patient wallet adjustments';
  end if;
  if p_patient_id is null or p_adjustment_id is null
     or p_amount_paise is null or p_amount_paise = 0
     or char_length(v_description) < 1 then
    raise exception 'A valid patient, approval, non-zero amount and description are required';
  end if;

  insert into public.patient_wallets(patient_id, balance_paise)
  values (p_patient_id, 0)
  on conflict (patient_id) do nothing;

  select * into v_wallet
  from public.patient_wallets
  where patient_id = p_patient_id
  for update;

  select * into v_existing
  from public.patient_wallet_transactions
  where admin_approval_id = p_adjustment_id
  limit 1;

  if found then
    if v_existing.patient_id <> p_patient_id
       or v_existing.amount_paise <> p_amount_paise then
      raise exception 'This approval ID was already used for a different wallet adjustment';
    end if;
    return query select
      v_existing.balance_after_paise - v_existing.amount_paise,
      v_existing.balance_after_paise,
      v_existing.id;
    return;
  end if;

  v_next_balance := v_wallet.balance_paise + p_amount_paise;
  if v_next_balance < 0 then
    raise exception 'Patient wallet balance cannot become negative';
  end if;

  update public.patient_wallets
  set balance_paise = v_next_balance,
      updated_at = now()
  where patient_id = p_patient_id;

  insert into public.patient_wallet_transactions(
    patient_id, admin_approval_id, entry_type, amount_paise,
    balance_after_paise, currency, description
  )
  values (
    p_patient_id, p_adjustment_id, 'adjustment', p_amount_paise,
    v_next_balance, 'INR', v_description
  )
  returning * into v_existing;

  return query select v_wallet.balance_paise, v_next_balance, v_existing.id;
end;
$$;

revoke all on function public.admin_adjust_patient_wallet(uuid, uuid, bigint, text) from public, anon, authenticated;
grant execute on function public.admin_adjust_patient_wallet(uuid, uuid, bigint, text) to service_role;

alter table public.doctor_ledger_entries
  add column if not exists admin_approval_id uuid;

create unique index if not exists doctor_ledger_admin_approval_unique
  on public.doctor_ledger_entries(admin_approval_id)
  where admin_approval_id is not null;

create or replace function public.admin_adjust_doctor_ledger(
  p_doctor_id uuid,
  p_adjustment_id uuid,
  p_amount_paise integer,
  p_description text
)
returns table(
  transaction_id uuid,
  doctor_id uuid,
  amount_paise integer,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_existing public.doctor_ledger_entries%rowtype;
  v_result public.doctor_ledger_entries%rowtype;
  v_description text := left(btrim(coalesce(p_description, 'Administrative doctor ledger adjustment')), 300);
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required for doctor ledger adjustments';
  end if;
  if p_doctor_id is null or p_adjustment_id is null
     or p_amount_paise is null or p_amount_paise = 0
     or char_length(v_description) < 1 then
    raise exception 'A valid doctor, approval, non-zero amount and description are required';
  end if;
  if not exists (select 1 from public.doctor_profiles d where d.id = p_doctor_id) then
    raise exception 'Doctor account not found';
  end if;

  select * into v_existing
  from public.doctor_ledger_entries
  where admin_approval_id = p_adjustment_id
  for update;

  if found then
    if v_existing.doctor_id <> p_doctor_id
       or v_existing.amount_paise <> p_amount_paise then
      raise exception 'This approval ID was already used for a different doctor ledger adjustment';
    end if;
    return query select v_existing.id, v_existing.doctor_id, v_existing.amount_paise, v_existing.created_at;
    return;
  end if;

  insert into public.doctor_ledger_entries(
    doctor_id, entry_type, amount_paise, currency, description, admin_approval_id
  )
  values (
    p_doctor_id, 'adjustment', p_amount_paise, 'INR', v_description, p_adjustment_id
  )
  on conflict (admin_approval_id)
    where admin_approval_id is not null
    do nothing
  returning * into v_result;

  if not found then
    select * into v_result
    from public.doctor_ledger_entries
    where admin_approval_id = p_adjustment_id;
    if not found or v_result.doctor_id <> p_doctor_id or v_result.amount_paise <> p_amount_paise then
      raise exception 'The doctor ledger adjustment could not be reconciled safely';
    end if;
  end if;

  return query select v_result.id, v_result.doctor_id, v_result.amount_paise, v_result.created_at;
end;
$$;

revoke all on function public.admin_adjust_doctor_ledger(uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.admin_adjust_doctor_ledger(uuid, uuid, integer, text) to service_role;

create or replace function public.credit_wallet_from_walk_redemption(
  p_patient_id uuid,
  p_withdrawal_id uuid,
  p_amount_paise integer,
  p_coins bigint
)
returns table(
  transaction_id uuid,
  patient_id uuid,
  balance_paise bigint,
  amount_paise bigint,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_wallet public.patient_wallets%rowtype;
  v_tx public.patient_wallet_transactions%rowtype;
begin
  if coalesce(current_setting('role', true), '') <> 'service_role'
     and coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required for Walk&Earn wallet credit';
  end if;
  if p_patient_id is null or p_withdrawal_id is null
     or p_coins is null or p_coins < 50
     or p_amount_paise is null or p_amount_paise <> p_coins * 10
     or p_amount_paise < 500 or p_amount_paise > 1000000 then
    raise exception 'Invalid Walk&Earn wallet transfer amount';
  end if;

  insert into public.patient_wallets(patient_id, balance_paise)
  values (p_patient_id, 0)
  on conflict (patient_id) do nothing;

  select * into v_wallet
  from public.patient_wallets
  where patient_id = p_patient_id
  for update;

  select * into v_tx
  from public.patient_wallet_transactions
  where walk_withdrawal_id = p_withdrawal_id
  limit 1;

  if found then
    if v_tx.patient_id <> p_patient_id or v_tx.amount_paise <> p_amount_paise then
      raise exception 'This redemption ID is already linked to a different wallet credit';
    end if;
    return query
    select v_tx.id, v_wallet.patient_id, v_wallet.balance_paise, v_tx.amount_paise, v_tx.created_at;
    return;
  end if;

  update public.patient_wallets
  set balance_paise = balance_paise + p_amount_paise,
      updated_at = now()
  where patient_id = p_patient_id
  returning * into v_wallet;

  insert into public.patient_wallet_transactions(
    patient_id, walk_withdrawal_id, entry_type, amount_paise,
    balance_after_paise, currency, description
  )
  values (
    p_patient_id, p_withdrawal_id, 'topup', p_amount_paise,
    v_wallet.balance_paise, 'INR',
    format('Walk&Earn reward credit (%s coins)', p_coins)
  )
  returning * into v_tx;

  return query
  select v_tx.id, v_tx.patient_id, v_tx.balance_after_paise, v_tx.amount_paise, v_tx.created_at;
end;
$$;

revoke all on function public.credit_wallet_from_walk_redemption(uuid, uuid, integer, bigint) from public, anon, authenticated;
grant execute on function public.credit_wallet_from_walk_redemption(uuid, uuid, integer, bigint) to service_role;

create or replace function public.admin_review_doctor_withdrawal(
  p_withdrawal_id uuid,
  p_decision text,
  p_admin_note text default null,
  p_transfer_reference text default null
)
returns public.doctor_withdrawal_requests
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_row public.doctor_withdrawal_requests%rowtype;
begin
  if coalesce(current_setting('role', true), '') <> 'service_role'
     and coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required to review doctor withdrawals';
  end if;
  if p_decision not in ('processing','paid','rejected') then
    raise exception 'Choose processing, paid or rejected';
  end if;

  select * into v_row
  from public.doctor_withdrawal_requests
  where id = p_withdrawal_id
  for update;
  if not found then
    raise exception 'Withdrawal request not found';
  end if;
  if v_row.status in ('paid','rejected','cancelled') then
    raise exception 'This withdrawal request has already been closed';
  end if;
  if v_row.status not in ('requested','processing') then
    raise exception 'Only requested or processing withdrawals can be reviewed';
  end if;
  if p_decision = v_row.status then
    return v_row;
  end if;
  if p_decision = 'paid' and (
    v_row.status <> 'processing'
    or length(btrim(coalesce(p_transfer_reference,''))) < 6
  ) then
    raise exception 'Move the withdrawal to processing first and record a valid settlement reference before marking it paid';
  end if;

  if p_decision = 'processing' then
    update public.doctor_withdrawal_requests
    set status = 'processing',
        reviewed_at = coalesce(reviewed_at, now()),
        admin_note = nullif(btrim(p_admin_note),'')
    where id = p_withdrawal_id
    returning * into v_row;
  elsif p_decision = 'paid' then
    update public.doctor_withdrawal_requests
    set status = 'paid',
        reviewed_at = coalesce(reviewed_at, now()),
        processed_at = now(),
        transfer_reference = btrim(p_transfer_reference),
        admin_note = nullif(btrim(p_admin_note),'')
    where id = p_withdrawal_id
    returning * into v_row;
  else
    update public.doctor_withdrawal_requests
    set status = 'rejected',
        reviewed_at = coalesce(reviewed_at, now()),
        admin_note = nullif(btrim(p_admin_note),'')
    where id = p_withdrawal_id
    returning * into v_row;
  end if;
  return v_row;
end;
$function$;

revoke all on function public.admin_review_doctor_withdrawal(uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.admin_review_doctor_withdrawal(uuid,text,text,text) to service_role;

-- Strip any historical single-user messages from the anonymously readable config
-- before keeping the public read policy in place for non-sensitive app configuration.
update public.app_remote_configs c
set config = jsonb_set(
  coalesce(c.config, '{}'::jsonb),
  '{recent_notifications}',
  coalesce((
    select jsonb_agg(n.value order by n.ordinality)
    from jsonb_array_elements(
      case when jsonb_typeof(c.config->'recent_notifications') = 'array'
        then c.config->'recent_notifications'
        else '[]'::jsonb
      end
    ) with ordinality as n(value, ordinality)
    where coalesce(n.value->>'audience','') not in ('single_patient','single_doctor')
      and nullif(n.value->>'target_user_id','') is null
  ), '[]'::jsonb),
  true
)
where jsonb_typeof(c.config->'recent_notifications') = 'array';

notify pgrst, 'reload schema';
