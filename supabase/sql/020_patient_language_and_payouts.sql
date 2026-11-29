-- Medlive patient language preference and doctor-side financial workflow.
-- Apply the patient_profiles section to the Medlive Patient project.
-- Apply the remaining sections to the Medlive Doctor project.

alter table public.patient_profiles
  add column if not exists preferred_language text not null default 'en';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.patient_profiles'::regclass
      and conname = 'patient_profiles_preferred_language_check'
  ) then
    alter table public.patient_profiles
      add constraint patient_profiles_preferred_language_check
      check (preferred_language in ('en','hi','bn')) not valid;
  end if;
end;
$$;

alter table public.patient_profiles
  validate constraint patient_profiles_preferred_language_check;

-- Only one active creation attempt may exist for a consultation at a time.
-- A paid record is retained for reconciliation; a failed/expired attempt may
-- be followed by a fresh link after the older attempt is marked accordingly.
create unique index if not exists consultation_payments_one_created_link_per_request
  on public.consultation_payments(consultation_id)
  where status = 'created';

-- Persist an immutable beneficiary snapshot and provider references so retries
-- cannot change the payout payload or accidentally create a second transfer.
alter table public.doctor_withdrawal_requests
  add column if not exists provider_payout_id text,
  add column if not exists provider_payout_status text,
  add column if not exists payout_contact_name text,
  add column if not exists payout_contact_phone text,
  add column if not exists payout_contact_email text;

create unique index if not exists doctor_withdrawal_provider_payout_id_unique
  on public.doctor_withdrawal_requests(provider_payout_id)
  where provider_payout_id is not null;

-- Link the negative payout ledger entry to its source withdrawal. The unique
-- index makes payout webhooks idempotent even when the provider retries them.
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
  if new.status = 'paid'
     and old.status is distinct from new.status then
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
