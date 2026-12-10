-- 052: Preserve each audio call session instead of overwriting one row per consultation.
-- Apply only to the Medlive Doctor Supabase project after migrations 043-051.

do $migration$
declare
  v_constraint record;
begin
  for v_constraint in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.audio_call_sessions'::regclass
      and c.contype = 'u'
      and pg_get_constraintdef(c.oid) = 'UNIQUE (consultation_id)'
  loop
    execute format(
      'alter table public.audio_call_sessions drop constraint %I',
      v_constraint.conname
    );
  end loop;
end;
$migration$;

-- Multiple ended/failed sessions can now be retained. Only one ringing/connected
-- call is allowed per consultation at a time, including concurrent-start races.
create unique index if not exists audio_call_sessions_one_active_per_consultation
  on public.audio_call_sessions(consultation_id)
  where status in ('ringing', 'connected');

create index if not exists audio_call_sessions_consultation_created_idx
  on public.audio_call_sessions(consultation_id, created_at desc);

notify pgrst, 'reload schema';
