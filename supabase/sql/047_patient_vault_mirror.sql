-- Mirror metadata index of patient Health Vault documents on Doctor Supabase
-- so treating clinicians can inspect uploaded vault files ONLY during an active call.
-- Apply to the Medlive Doctor Supabase project.

create table if not exists public.patient_health_vault_index (
  id uuid primary key,
  patient_id uuid not null,
  record_type text not null,
  title text not null,
  storage_path text not null,
  mime_type text,
  recorded_on date,
  created_at timestamptz not null default now()
);

alter table public.patient_health_vault_index
  add column if not exists metadata_encrypted boolean not null default false,
  add column if not exists file_encrypted boolean not null default false;

create index if not exists idx_patient_health_vault_index_patient
  on public.patient_health_vault_index (patient_id, created_at desc);

alter table public.patient_health_vault_index enable row level security;

revoke all on table public.patient_health_vault_index from public, anon, authenticated;
grant select, insert, update, delete on table public.patient_health_vault_index to service_role;

notify pgrst, 'reload schema';
