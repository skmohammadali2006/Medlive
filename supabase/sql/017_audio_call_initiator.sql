alter table public.audio_call_sessions
  add column if not exists initiated_by uuid;

alter table public.audio_call_sessions
  drop constraint if exists audio_call_sessions_initiated_by_participant_check;
alter table public.audio_call_sessions
  add constraint audio_call_sessions_initiated_by_participant_check
  check (initiated_by is null or initiated_by = patient_id or initiated_by = doctor_id);

create index if not exists audio_call_sessions_initiated_by_idx
  on public.audio_call_sessions(initiated_by,status);

notify pgrst,'reload schema';