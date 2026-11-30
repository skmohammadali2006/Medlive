-- 028: Doctor signature storage and settlement-aware earnings.
-- Keep completed emergency earnings visible while payment is deferred, but
-- exclude those amounts from withdrawable funds until payment is verified.

alter table public.doctor_profiles
  add column if not exists signature_storage_path text;

comment on column public.doctor_profiles.signature_storage_path is
  'Private Cloudflare R2 object key for the doctor supplied prescription signature image.';

alter table public.doctor_ledger_entries
  drop constraint if exists doctor_ledger_entries_entry_type_check;

alter table public.doctor_ledger_entries
  add constraint doctor_ledger_entries_entry_type_check
  check (entry_type in (
    'consultation_credit',
    'consultation_pending_payment',
    'adjustment',
    'refund',
    'payout'
  ));

create unique index if not exists doctor_ledger_pending_consultation_unique
  on public.doctor_ledger_entries(consultation_id, doctor_id)
  where consultation_id is not null and entry_type = 'consultation_pending_payment';

create or replace function public.credit_doctor_after_paid_completion()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.status = 'completed' and new.doctor_id is not null then
    if new.payment_status = 'paid' then
      if exists (
        select 1 from public.doctor_ledger_entries e
        where e.consultation_id = new.id
          and e.doctor_id = new.doctor_id
          and e.entry_type = 'consultation_credit'
      ) then
        delete from public.doctor_ledger_entries e
        where e.consultation_id = new.id
          and e.doctor_id = new.doctor_id
          and e.entry_type = 'consultation_pending_payment';
      else
        update public.doctor_ledger_entries e
        set entry_type = 'consultation_credit',
            amount_paise = new.doctor_entitlement_paise,
            currency = 'INR',
            description = 'Doctor entitlement for completed and paid Medlive consultation'
        where e.consultation_id = new.id
          and e.doctor_id = new.doctor_id
          and e.entry_type = 'consultation_pending_payment';

        if not found then
          insert into public.doctor_ledger_entries(
            doctor_id, consultation_id, entry_type, amount_paise, currency, description
          )
          values (
            new.doctor_id, new.id, 'consultation_credit',
            new.doctor_entitlement_paise, 'INR',
            'Doctor entitlement for completed and paid Medlive consultation'
          )
          on conflict (consultation_id, doctor_id)
            where consultation_id is not null and entry_type = 'consultation_credit'
          do nothing;
        end if;
      end if;
    elsif new.payment_status in ('deferred', 'pending_verification') then
      if not exists (
        select 1 from public.doctor_ledger_entries e
        where e.consultation_id = new.id
          and e.doctor_id = new.doctor_id
          and e.entry_type = 'consultation_credit'
      ) then
        insert into public.doctor_ledger_entries(
          doctor_id, consultation_id, entry_type, amount_paise, currency, description
        )
        values (
          new.doctor_id, new.id, 'consultation_pending_payment',
          new.doctor_entitlement_paise, 'INR',
          'Completed consultation, awaiting patient payment verification'
        )
        on conflict (consultation_id, doctor_id)
          where consultation_id is not null and entry_type = 'consultation_pending_payment'
        do nothing;
      end if;
    end if;
  end if;

  return new;
end;
$function$;

-- Repair completed consultations that predate the new settlement-aware trigger.
-- Deferred or submitted UPI amounts are visible as pending, never withdrawable.
insert into public.doctor_ledger_entries(
  doctor_id, consultation_id, entry_type, amount_paise, currency, description
)
select
  r.doctor_id,
  r.id,
  case when r.payment_status = 'paid'
    then 'consultation_credit'
    else 'consultation_pending_payment'
  end,
  r.doctor_entitlement_paise,
  'INR',
  case when r.payment_status = 'paid'
    then 'Doctor entitlement for completed and paid Medlive consultation'
    else 'Completed consultation, awaiting patient payment verification'
  end
from public.consultation_requests r
where r.status = 'completed'
  and r.doctor_id is not null
  and r.payment_status in ('paid', 'deferred', 'pending_verification')
  and not exists (
    select 1
    from public.doctor_ledger_entries e
    where e.consultation_id = r.id
      and e.doctor_id = r.doctor_id
      and e.entry_type in ('consultation_credit', 'consultation_pending_payment')
  )
on conflict do nothing;

-- Pending patient-payment entries must not be used to approve withdrawals.
create or replace function public.request_doctor_withdrawal(
  p_amount_paise integer,
  p_method text,
  p_upi_id text default null
)
returns public.doctor_withdrawal_requests
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_doctor_id uuid := auth.uid();
  v_balance bigint;
  v_pending bigint;
  v_row public.doctor_withdrawal_requests;
begin
  if v_doctor_id is null then raise exception 'Authentication required'; end if;
  if p_amount_paise is null or p_amount_paise < 10000 then
    raise exception 'Minimum withdrawal is ₹100';
  end if;
  if p_method not in ('online_upi','offline_manual') then
    raise exception 'Choose online UPI or offline manual withdrawal';
  end if;
  if p_method = 'online_upi' and (
    p_upi_id is null or p_upi_id !~ '^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9.-]{2,64}$'
  ) then
    raise exception 'Enter a valid UPI ID for online withdrawal';
  end if;
  if p_method = 'offline_manual' and p_upi_id is not null then
    raise exception 'Do not provide a UPI ID for offline withdrawal';
  end if;

  perform 1 from public.doctor_profiles where id = v_doctor_id for update;
  if not found then raise exception 'Doctor profile not found'; end if;

  select coalesce(sum(e.amount_paise), 0)::bigint into v_balance
  from public.doctor_ledger_entries e
  where e.doctor_id = v_doctor_id
    and e.entry_type <> 'consultation_pending_payment';

  select coalesce(sum(w.amount_paise), 0)::bigint into v_pending
  from public.doctor_withdrawal_requests w
  where w.doctor_id = v_doctor_id and w.status in ('requested','processing');

  if p_amount_paise > v_balance - v_pending then
    raise exception 'Insufficient available earnings for this withdrawal request';
  end if;

  insert into public.doctor_withdrawal_requests(doctor_id,amount_paise,method,upi_id)
  values(v_doctor_id,p_amount_paise,p_method,nullif(btrim(p_upi_id),'' ))
  returning * into v_row;

  return v_row;
end;
$function$;

revoke all on function public.request_doctor_withdrawal(integer,text,text) from public, anon;
grant execute on function public.request_doctor_withdrawal(integer,text,text) to authenticated;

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
      coalesce(sum(case when entry_type = 'consultation_pending_payment'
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
    ledger.pending_payment
  from ledger, withdrawals;
$function$;

revoke all on function public.get_doctor_wallet_summary_v2() from public, anon;
grant execute on function public.get_doctor_wallet_summary_v2() to authenticated;

notify pgrst, 'reload schema';
