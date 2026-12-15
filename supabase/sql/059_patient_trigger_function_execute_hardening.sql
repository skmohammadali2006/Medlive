-- Trigger-only helper. PostgreSQL does not require callers to have EXECUTE
-- privilege on a trigger function when the trigger fires.
-- Prevent direct RPC invocation through the Supabase Data API.
revoke all on function public.delete_patient_health_record_envelope()
  from public, anon, authenticated, service_role;
