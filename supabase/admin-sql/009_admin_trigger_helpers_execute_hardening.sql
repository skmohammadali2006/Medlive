-- Apply only to the Medlive Admin Control Plane production Supabase project.
-- Audit guards are invoked by their owning triggers, not direct RPC calls.

revoke all on function public.prevent_admin_audit_mutation()
  from public, anon, authenticated, service_role;

revoke all on function public.prevent_admin_medical_audit_mutation()
  from public, anon, authenticated, service_role;
