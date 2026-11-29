alter table public.audio_call_sessions
  add column if not exists room_id uuid,
  add column if not exists patient_joined_at timestamptz,
  add column if not exists doctor_joined_at timestamptz,
  add column if not exists last_activity_at timestamptz;

create table if not exists public.audio_call_signals (
  sequence bigint generated always as identity unique,
  id uuid primary key default gen_random_uuid(),
  audio_call_session_id uuid not null references public.audio_call_sessions(id) on delete cascade,
  room_id uuid not null,
  consultation_id uuid not null references public.consultation_requests(id) on delete cascade,
  sender_id uuid not null,
  recipient_id uuid not null,
  signal_type text not null check (signal_type in ('offer','answer','ice-candidate','peer-state')),
  payload jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists audio_call_signals_recipient_sequence_idx
  on public.audio_call_signals(audio_call_session_id, room_id, recipient_id, sequence);

create index if not exists audio_call_signals_consultation_id_idx
  on public.audio_call_signals(consultation_id);

create index if not exists audio_call_sessions_consultation_status_idx
  on public.audio_call_sessions(consultation_id,status,last_activity_at desc);

alter table public.audio_call_signals enable row level security;
revoke all on public.audio_call_signals from anon, authenticated;
grant all on public.audio_call_signals to service_role;

revoke insert, update, delete on public.audio_call_sessions from anon, authenticated;

comment on table public.audio_call_signals is
  'Short-lived WebRTC offer, answer and ICE signaling messages. Access only through the audio-call Edge Function. No audio media or recordings are stored here.';
comment on column public.audio_call_sessions.room_id is
  'Random per-call generation token. Prevents delayed signals from a previous call attempt from entering a new call.';

notify pgrst,'reload schema';