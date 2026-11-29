-- Apply only to the dedicated Medlive Doctor Supabase project,
-- after migration 019_dispatch_payments_withdrawals.sql.

-- Retire unused legacy checkout links before enforcing one open session per request.
update public.consultation_payments
set status = 'expired'
where provider = 'razorpay' and status = 'created';

-- Avoid concurrent creation of multiple open Payment Links for one request.
create unique index if not exists consultation_payments_one_created_link_per_request
  on public.consultation_payments(consultation_id)
  where status = 'created';

-- Immutable beneficiary data ensures a payout retry sends the same payload
-- together with the same RazorpayX idempotency key.
alter table public.doctor_withdrawal_requests
  add column if not exists provider_payout_id text,
  add column if not exists provider_payout_status text,
  add column if not exists payout_contact_name text,
  add column if not exists payout_contact_phone text,
  add column if not exists payout_contact_email text;

create unique index if not exists doctor_withdrawal_provider_payout_id_unique
  on public.doctor_withdrawal_requests(provider_payout_id)
  where provider_payout_id is not null;

alter table public.doctor_ledger_entries
  add column if not exists withdrawal_request_id uuid
    references public.doctor_withdrawal_requests(id) on delete set null;

create unique index if not exists doctor_ledger_withdrawal_request_unique
  on public.doctor_ledger_entries(withdrawal_request_id)
  where withdrawal_request_id is not null;

create or replace function public.credit_doctor_after_withdrawal_paid()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status = 'paid' and old.status is distinct from new.status then
    insert into public.doctor_ledger_entries(
      doctor_id, entry_type, amount_paise, currency, description, withdrawal_request_id
    )
    values (
      new.doctor_id,
      'payout',
      -abs(new.amount_paise),
      'INR',
      'Processed Medlive withdrawal',
      new.id
    )
    on conflict (withdrawal_request_id)
      where withdrawal_request_id is not null
      do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists credit_doctor_after_withdrawal_paid on public.doctor_withdrawal_requests;
create trigger credit_doctor_after_withdrawal_paid
after update of status on public.doctor_withdrawal_requests
for each row execute function public.credit_doctor_after_withdrawal_paid();

notify pgrst, 'reload schema';
