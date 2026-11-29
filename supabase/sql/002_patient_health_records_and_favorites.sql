-- Patient health-record metadata and saved doctors.
create table if not exists public.patient_health_records (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references auth.users(id) on delete cascade,
  record_type text not null check (record_type in ('lab_report','prescription','imaging','discharge_summary','other')),
  title text not null check (char_length(btrim(title)) between 1 and 160),
  storage_path text not null check (char_length(storage_path) between 1 and 500),
  mime_type text,
  recorded_on date,
  created_at timestamptz not null default now()
);
create index if not exists patient_health_records_owner_created_idx on public.patient_health_records(patient_id, created_at desc);
alter table public.patient_health_records enable row level security;
revoke all on public.patient_health_records from anon, authenticated;
grant select, insert, update, delete on public.patient_health_records to authenticated;
drop policy if exists "patients manage own health records" on public.patient_health_records;
create policy "patients manage own health records" on public.patient_health_records for all to authenticated
  using ((select auth.uid()) = patient_id) with check ((select auth.uid()) = patient_id);

create table if not exists public.patient_favorite_doctors (
  patient_id uuid not null references auth.users(id) on delete cascade,
  doctor_id uuid not null,
  created_at timestamptz not null default now(),
  primary key(patient_id, doctor_id)
);
alter table public.patient_favorite_doctors enable row level security;
revoke all on public.patient_favorite_doctors from anon, authenticated;
grant select, insert, delete on public.patient_favorite_doctors to authenticated;
drop policy if exists "patients manage own doctor favorites" on public.patient_favorite_doctors;
create policy "patients manage own doctor favorites" on public.patient_favorite_doctors for all to authenticated
  using ((select auth.uid()) = patient_id) with check ((select auth.uid()) = patient_id);
notify pgrst, 'reload schema';
