-- Doctor production ACL hardening for transcript quota reservations.
-- Quota code accesses this table only through the SECURITY DEFINER RPCs below.
-- The Edge Function service_role must not select, write, delete, truncate,
-- create references, or attach triggers directly to reservation rows.
revoke all on table public.consultation_transcript_quota_reservations
  from public, anon, authenticated, service_role;

-- The two SECURITY DEFINER entry points remain service-role callable only.
revoke all on function public.consume_consultation_transcript_quota(uuid,uuid,text,uuid)
  from public, anon, authenticated;
grant execute on function public.consume_consultation_transcript_quota(uuid,uuid,text,uuid)
  to service_role;

revoke all on function public.release_consultation_transcript_quota(uuid)
  from public, anon, authenticated;
grant execute on function public.release_consultation_transcript_quota(uuid)
  to service_role;
