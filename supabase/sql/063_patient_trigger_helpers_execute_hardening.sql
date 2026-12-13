-- Apply only to the Medlive Patient production Supabase project.
-- Trigger helpers are invoked by their owning triggers. Callers must not invoke
-- these immutable audit guards directly through the Data API or RPC surface.

revoke all on function public.prevent_medical_data_audit_mutation()
  from public, anon, authenticated, service_role;

revoke all on function public.prevent_medical_verification_mutation()
  from public, anon, authenticated, service_role;
