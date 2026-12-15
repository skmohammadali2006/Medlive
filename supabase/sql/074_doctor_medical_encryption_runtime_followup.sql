-- Forward-only runtime repair for already-applied Doctor encryption migrations.
-- Apply to the Medlive Doctor Supabase project. This grants only the two
-- envelope metadata columns used by secure dispatch and prescription downloads.
grant select (id, doctor_id)
  on public.medical_encryption_envelopes to service_role;

-- Extend the existing reservation ledger to both live transcription and summary
-- operations without granting direct access to its rows.
alter table public.consultation_transcript_quota_reservations
  drop constraint if exists consultation_transcript_quota_reservations_action_check;
alter table public.consultation_transcript_quota_reservations
  add constraint consultation_transcript_quota_reservations_action_check
  check (action in ('summarize','transcribe-chunk'));

create or replace function public.consume_consultation_transcript_quota(
  p_consultation_id uuid,
  p_user_id uuid,
  p_action text,
  p_reservation_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_now timestamptz := now();
  v_user_row public.consultation_transcript_rate_limits%rowtype;
  v_consultation_row public.consultation_transcript_rate_limits%rowtype;
  v_user_count integer;
  v_consultation_count integer;
  v_user_limit integer;
  v_consultation_limit integer;
  v_window_seconds integer;
  v_user_window timestamptz;
  v_consultation_window timestamptz;
begin
  if coalesce(
    nullif(current_setting('role', true), ''),
    current_setting('request.jwt.claim.role', true),
    ''
  ) <> 'service_role' then
    raise exception 'Service role required to consume transcript quota';
  end if;

  if p_consultation_id is null or p_user_id is null or p_reservation_id is null or
     p_action not in ('summarize','transcribe-chunk') then
    return false;
  end if;

  if exists (
    select 1 from public.consultation_transcript_quota_reservations r
    where r.reservation_id = p_reservation_id
  ) then
    return false;
  end if;

  if p_action = 'transcribe-chunk' then
    v_window_seconds := 60;
    v_user_limit := 50;
    v_consultation_limit := 150;
  else
    v_window_seconds := 3600;
    v_user_limit := 2;
    v_consultation_limit := 4;
  end if;

  insert into public.consultation_transcript_rate_limits(scope_type, scope_id, action)
  values ('user', p_user_id, p_action)
  on conflict do nothing;

  insert into public.consultation_transcript_rate_limits(scope_type, scope_id, action)
  values ('consultation', p_consultation_id, p_action)
  on conflict do nothing;

  select * into v_user_row
  from public.consultation_transcript_rate_limits
  where scope_type = 'user' and scope_id = p_user_id and action = p_action
  for update;

  select * into v_consultation_row
  from public.consultation_transcript_rate_limits
  where scope_type = 'consultation' and scope_id = p_consultation_id and action = p_action
  for update;

  v_user_count := case
    when v_user_row.window_started_at <= v_now - make_interval(secs => v_window_seconds) then 0
    else v_user_row.request_count
  end;
  v_consultation_count := case
    when v_consultation_row.window_started_at <= v_now - make_interval(secs => v_window_seconds) then 0
    else v_consultation_row.request_count
  end;

  if v_user_count >= v_user_limit or v_consultation_count >= v_consultation_limit then
    return false;
  end if;

  v_user_window := case
    when v_user_row.window_started_at <= v_now - make_interval(secs => v_window_seconds) then v_now
    else v_user_row.window_started_at
  end;
  v_consultation_window := case
    when v_consultation_row.window_started_at <= v_now - make_interval(secs => v_window_seconds) then v_now
    else v_consultation_row.window_started_at
  end;

  update public.consultation_transcript_rate_limits
  set window_started_at = v_user_window, request_count = v_user_count + 1
  where scope_type = 'user' and scope_id = p_user_id and action = p_action;

  update public.consultation_transcript_rate_limits
  set window_started_at = v_consultation_window, request_count = v_consultation_count + 1
  where scope_type = 'consultation' and scope_id = p_consultation_id and action = p_action;

  insert into public.consultation_transcript_quota_reservations (
    reservation_id, consultation_id, user_id, action,
    user_window_started_at, consultation_window_started_at
  ) values (
    p_reservation_id, p_consultation_id, p_user_id, p_action,
    v_user_window, v_consultation_window
  );

  return true;
end;
$function$;

revoke all on function public.consume_consultation_transcript_quota(uuid,uuid,text,uuid)
  from public, anon, authenticated;
grant execute on function public.consume_consultation_transcript_quota(uuid,uuid,text,uuid)
  to service_role;

notify pgrst, 'reload schema';
