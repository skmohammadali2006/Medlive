-- Public read-only remote config & live banner state synced from Medlive Admin Control Plane.
-- Apply to the Medlive Doctor Supabase project.

create table if not exists public.app_remote_configs (
  app_target text primary key check (app_target in ('medlive_patient', 'medlive_doctor')),
  config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.app_remote_configs enable row level security;

revoke all on table public.app_remote_configs from public, anon, authenticated;
grant select on table public.app_remote_configs to anon, authenticated;
grant select, insert, update, delete on table public.app_remote_configs to service_role;

drop policy if exists "public reads app remote config" on public.app_remote_configs;
create policy "public reads app remote config"
  on public.app_remote_configs
  for select
  to anon, authenticated
  using (true);

notify pgrst, 'reload schema';
