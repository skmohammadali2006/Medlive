-- Precise consultation GPS remains server-side only.
-- Authenticated clients can see event metadata for their assigned consultation,
-- but cannot query latitude, longitude, accuracy or locality through PostgREST.
-- Edge Functions and the Admin API continue to use the service_role server path.
revoke select on table public.consultation_location_logs
  from public, anon, authenticated;

revoke select (latitude, longitude, accuracy_meters, locality, location_encrypted)
  on table public.consultation_location_logs
  from public, anon, authenticated;

grant select (
  id,
  consultation_id,
  audio_call_session_id,
  participant_id,
  participant_role,
  event_stage,
  captured_at
) on table public.consultation_location_logs to authenticated;
