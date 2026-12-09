-- Live location logging for patient & doctor during consultation calls and active consulting.
-- Apply to the dedicated Medlive Doctor Supabase project.

alter table public.consultation_requests
  add column if not exists patient_live_latitude double precision,
  add column if not exists patient_live_longitude double precision,
  add column if not exists patient_live_accuracy_m double precision,
  add column if not exists patient_location_updated_at timestamptz,
  add column if not exists doctor_live_latitude double precision,
  add column if not exists doctor_live_longitude double precision,
  add column if not exists doctor_live_accuracy_m double precision,
  add column if not exists doctor_location_updated_at timestamptz;

alter table public.audio_call_sessions
  add column if not exists patient_start_latitude double precision,
  add column if not exists patient_start_longitude double precision,
  add column if not exists doctor_start_latitude double precision,
  add column if not exists doctor_start_longitude double precision;

create table if not exists public.consultation_location_logs (
  id uuid primary key default gen_random_uuid(),
  consultation_id uuid not null references public.consultation_requests(id) on delete cascade,
  audio_call_session_id uuid references public.audio_call_sessions(id) on delete set null,
  participant_id uuid not null,
  participant_role text not null check (participant_role in ('patient', 'doctor')),
  event_stage text not null check (
    event_stage in (
      'request_created',
      'offer_accepted',
      'call_started',
      'call_accepted',
      'consulting_heartbeat',
      'call_ended'
    )
  ),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  accuracy_meters double precision check (accuracy_meters is null or accuracy_meters >= 0),
  locality text,
  captured_at timestamptz not null default now()
);

create index if not exists consultation_location_logs_consultation_idx
  on public.consultation_location_logs (consultation_id, captured_at desc);

alter table public.consultation_location_logs enable row level security;

revoke all on public.consultation_location_logs from anon, authenticated;
grant select on public.consultation_location_logs to authenticated;

drop policy if exists "doctor reads assigned consultation location logs" on public.consultation_location_logs;
create policy "doctor reads assigned consultation location logs"
  on public.consultation_location_logs
  for select
  to authenticated
  using (
    exists (
      select 1 from public.consultation_requests r
      where r.id = consultation_id
        and (r.doctor_id = (select auth.uid()) or r.patient_id = (select auth.uid()))
    )
  );
