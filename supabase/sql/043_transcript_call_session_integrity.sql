-- Bind every stored transcript segment to the exact audio call session and consultation.
-- Apply only to the Medlive Doctor Supabase project, after migration 042.

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.audio_call_sessions'::regclass
      and conname = 'audio_call_sessions_id_consultation_unique'
  ) then
    alter table public.audio_call_sessions
      add constraint audio_call_sessions_id_consultation_unique
      unique (id, consultation_id);
  end if;
end;
$$;

-- No mismatched links were present at migration time. This defensive cleanup retains
-- transcript text but removes an invalid session association if a legacy row appears.
update public.consultation_transcript_segments s
set audio_call_session_id = null
where s.audio_call_session_id is not null
  and not exists (
    select 1
    from public.audio_call_sessions a
    where a.id = s.audio_call_session_id
      and a.consultation_id = s.consultation_id
  );

alter table public.consultation_transcript_segments
  drop constraint if exists consultation_transcript_segments_audio_call_session_id_fkey;

alter table public.consultation_transcript_segments
  add constraint consultation_transcript_segments_call_consultation_fkey
  foreign key (audio_call_session_id, consultation_id)
  references public.audio_call_sessions(id, consultation_id)
  on delete restrict;

notify pgrst, 'reload schema';
