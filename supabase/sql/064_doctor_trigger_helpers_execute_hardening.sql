-- Apply only to the Medlive Doctor production Supabase project.
-- These functions are trigger helpers. Their triggers remain attached; callers
-- must not invoke the helper routines directly through RPC.

revoke all on function public.prevent_medical_data_audit_mutation()
  from public, anon, authenticated, service_role;

revoke all on function public.prevent_medical_verification_mutation()
  from public, anon, authenticated, service_role;

revoke all on function public.enforce_consultation_status_transition()
  from public, anon, authenticated, service_role;

revoke all on function public.record_doctor_offer_response()
  from public, anon, authenticated, service_role;

revoke all on function public.set_consultation_requests_updated_at()
  from public, anon, authenticated, service_role;

revoke all on function public.stamp_consultation_status()
  from public, anon, authenticated, service_role;

revoke all on function public.stamp_prescription_acknowledgement()
  from public, anon, authenticated, service_role;

revoke all on function public.touch_clinical_note_updated_at()
  from public, anon, authenticated, service_role;

revoke all on function public.touch_consultation_requests_updated_at()
  from public, anon, authenticated, service_role;
