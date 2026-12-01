-- Apply only to the dedicated Medlive Patient Supabase project.
-- Stores all CareCore AI user prompts, structured AI responses, detected specialty,
-- urgency triage level and open-source model integration metadata.

create table if not exists public.carecore_ai_logs (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references auth.users(id) on delete cascade,
  user_prompt text not null check (char_length(btrim(user_prompt)) between 1 and 2000),
  ai_response text not null check (char_length(btrim(ai_response)) between 1 and 8000),
  detected_specialty text,
  urgency_level text not null default 'routine' check (urgency_level in ('routine', 'soon', 'urgent')),
  model_name text not null default 'carecore-ai-triage-v1',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists carecore_ai_logs_patient_created_idx
  on public.carecore_ai_logs(patient_id, created_at desc);

alter table public.carecore_ai_logs enable row level security;
revoke all on table public.carecore_ai_logs from anon, authenticated;
grant select, insert on table public.carecore_ai_logs to authenticated;

drop policy if exists "patient reads own carecore ai logs" on public.carecore_ai_logs;
create policy "patient reads own carecore ai logs"
  on public.carecore_ai_logs
  for select
  to authenticated
  using ((select auth.uid()) = patient_id);

drop policy if exists "patient logs own carecore ai interaction" on public.carecore_ai_logs;
create policy "patient logs own carecore ai interaction"
  on public.carecore_ai_logs
  for insert
  to authenticated
  with check ((select auth.uid()) = patient_id);

notify pgrst, 'reload schema';
