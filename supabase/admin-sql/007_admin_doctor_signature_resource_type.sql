-- Additive Admin production follow-up.
-- The application now supports exact-resource break-glass access to a
-- Doctor-owned signature image. Expand the existing allowlist without
-- changing any grants, approvals, or audit records.
alter table public.admin_medical_access_grants
  drop constraint if exists admin_medical_access_grants_resource_type_check;

alter table public.admin_medical_access_grants
  add constraint admin_medical_access_grants_resource_type_check
  check (resource_type in (
    'patient_health_record',
    'patient_health_vault_metadata',
    'patient_profile',
    'patient_health_vault_record',
    'doctor_profile',
    'doctor_signature',
    'doctor_credential_metadata',
    'doctor_credential_file',
    'consultation_symptoms',
    'clinical_note',
    'prescription',
    'prescription_pdf',
    'consultation_attachment',
    'consultation_message',
    'transcript_segment',
    'transcript_summary',
    'carecore_ai_log'
  ));
