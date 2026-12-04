-- Live multilingual (English, Bengali, Hindi) turn-by-turn audio transcript segments
-- and AI clinical conversation summary for Patient, Doctor, and Admin dossier views.
-- Apply to the Medlive Doctor Supabase project.

create table if not exists public.consultation_transcript_segments (
  id uuid primary key default gen_random_uuid(),
  consultation_id uuid not null references public.consultation_requests(id) on delete cascade,
  audio_call_session_id uuid references public.audio_call_sessions(id) on delete set null,
  seq bigint generated always as identity,
  speaker_id uuid not null,
  speaker_role text not null check (speaker_role in ('doctor', 'patient')),
  speaker_name text not null,
  language_mode text not null default 'auto' check (language_mode in ('auto', 'en', 'bn', 'hi')),
  detected_language text not null default 'en',
  transcript_text text not null check (char_length(btrim(transcript_text)) between 1 and 4000),
  english_translation text null,
  started_at_ms bigint not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_consultation_tx_segments_order
  on public.consultation_transcript_segments (consultation_id, started_at_ms asc, seq asc);

create index if not exists idx_consultation_tx_segments_seq
  on public.consultation_transcript_segments (consultation_id, seq asc);

create table if not exists public.consultation_transcript_summaries (
  consultation_id uuid primary key references public.consultation_requests(id) on delete cascade,
  chief_complaint text null,
  summary_text text not null,
  key_points jsonb not null default '[]'::jsonb check (jsonb_typeof(key_points) = 'array'),
  languages_used jsonb not null default '[]'::jsonb check (jsonb_typeof(languages_used) = 'array'),
  segment_count integer not null default 0,
  generated_by text not null default 'gemini-2.5-flash',
  updated_at timestamptz not null default now()
);

alter table public.consultation_transcript_segments enable row level security;
alter table public.consultation_transcript_summaries enable row level security;

revoke all on table public.consultation_transcript_segments from public, anon, authenticated;
revoke all on table public.consultation_transcript_summaries from public, anon, authenticated;

grant select, insert, update, delete on table public.consultation_transcript_segments to service_role;
grant select, insert, update, delete on table public.consultation_transcript_summaries to service_role;

notify pgrst, 'reload schema';
