-- Apply ONLY to the Medlive Doctor Supabase project.
-- Read-only aggregate verification for the staged medical-data encryption rollout.
-- Returns counts only. It never returns patient identifiers or record contents.

create or replace function public.medlive_medical_encryption_migration_status()
returns table (
  resource_type text,
  total_records bigint,
  encrypted_records bigint,
  legacy_records bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    'clinical_note'::text,
    count(*)::bigint,
    count(*) filter (where exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'clinical_note'
        and e.resource_id = n.id
        and e.patient_id = r.patient_id
        and e.consultation_id = n.consultation_id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'clinical_note'
        and e.resource_id = n.id
        and e.patient_id = r.patient_id
        and e.consultation_id = n.consultation_id
        and e.is_current = true
    ))::bigint
  from public.clinical_notes n
  join public.consultation_requests r on r.id = n.consultation_id
  where n.subjective is not null
     or n.objective is not null
     or n.assessment is not null
     or n.plan is not null
     or n.ai_draft is not null

  union all

  select
    'prescription'::text,
    count(*)::bigint,
    count(*) filter (where exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'prescription'
        and e.resource_id = p.id
        and e.patient_id = p.patient_id
        and e.consultation_id = p.consultation_id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'prescription'
        and e.resource_id = p.id
        and e.patient_id = p.patient_id
        and e.consultation_id = p.consultation_id
        and e.is_current = true
    ))::bigint
  from public.prescriptions p
  where p.diagnosis is not null
     or p.medicines <> '[]'::jsonb
     or p.instructions is not null
     or p.follow_up_on is not null

  union all

  select
    'prescription_pdf'::text,
    count(*)::bigint,
    count(*) filter (where exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'prescription_pdf'
        and e.resource_id = p.id
        and e.patient_id = p.patient_id
        and e.consultation_id = p.consultation_id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'prescription_pdf'
        and e.resource_id = p.id
        and e.patient_id = p.patient_id
        and e.consultation_id = p.consultation_id
        and e.is_current = true
    ))::bigint
  from public.prescriptions p
  where p.pdf_storage_path is not null

  union all

  select
    'consultation_message'::text,
    count(*)::bigint,
    count(*) filter (where exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'consultation_message'
        and e.resource_id = m.id
        and e.patient_id = r.patient_id
        and e.consultation_id = m.consultation_id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'consultation_message'
        and e.resource_id = m.id
        and e.patient_id = r.patient_id
        and e.consultation_id = m.consultation_id
        and e.is_current = true
    ))::bigint
  from public.consultation_messages m
  join public.consultation_requests r on r.id = m.consultation_id
  where m.body is not null

  union all

  select
    'consultation_attachment'::text,
    count(*)::bigint,
    count(*) filter (where exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'consultation_attachment'
        and e.resource_id = m.id
        and e.patient_id = r.patient_id
        and e.consultation_id = m.consultation_id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'consultation_attachment'
        and e.resource_id = m.id
        and e.patient_id = r.patient_id
        and e.consultation_id = m.consultation_id
        and e.is_current = true
    ))::bigint
  from public.consultation_messages m
  join public.consultation_requests r on r.id = m.consultation_id
  where m.storage_path is not null

  union all

  select
    'consultation_symptoms'::text,
    count(*)::bigint,
    count(*) filter (where exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'consultation_symptoms'
        and e.resource_id = r.id
        and e.patient_id = r.patient_id
        and e.consultation_id = r.id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'consultation_symptoms'
        and e.resource_id = r.id
        and e.patient_id = r.patient_id
        and e.consultation_id = r.id
        and e.is_current = true
    ))::bigint
  from public.consultation_requests r
  where r.symptoms_summary is not null

  union all

  select
    'transcript_segment'::text,
    count(*)::bigint,
    count(*) filter (where exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'transcript_segment'
        and e.resource_id = t.id
        and e.patient_id = r.patient_id
        and e.consultation_id = t.consultation_id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'transcript_segment'
        and e.resource_id = t.id
        and e.patient_id = r.patient_id
        and e.consultation_id = t.consultation_id
        and e.is_current = true
    ))::bigint
  from public.consultation_transcript_segments t
  join public.consultation_requests r on r.id = t.consultation_id

  union all

  select
    'transcript_summary'::text,
    count(*)::bigint,
    count(*) filter (where exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'transcript_summary'
        and e.resource_id = s.consultation_id
        and e.patient_id = r.patient_id
        and e.consultation_id = s.consultation_id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'transcript_summary'
        and e.resource_id = s.consultation_id
        and e.patient_id = r.patient_id
        and e.consultation_id = s.consultation_id
        and e.is_current = true
    ))::bigint
  from public.consultation_transcript_summaries s
  join public.consultation_requests r on r.id = s.consultation_id

  union all

  select
    'doctor_profile'::text,
    count(*)::bigint,
    count(*) filter (where exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'doctor_profile'
        and e.resource_id = p.id
        and e.patient_id = p.id
        and e.doctor_id = p.id
        and e.consultation_id is null
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'doctor_profile'
        and e.resource_id = p.id
        and e.patient_id = p.id
        and e.doctor_id = p.id
        and e.consultation_id is null
        and e.is_current = true
    ))::bigint
  from public.doctor_profiles p

  union all

  select
    'doctor_credential_metadata'::text,
    count(*)::bigint,
    count(*) filter (where exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'doctor_credential_metadata'
        and e.resource_id = c.id
        and e.patient_id = c.doctor_id
        and e.doctor_id = c.doctor_id
        and e.consultation_id is null
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'doctor_credential_metadata'
        and e.resource_id = c.id
        and e.patient_id = c.doctor_id
        and e.doctor_id = c.doctor_id
        and e.consultation_id is null
        and e.is_current = true
    ))::bigint
  from public.doctor_credentials c

  union all

  select
    'doctor_credential_file'::text,
    count(*)::bigint,
    count(*) filter (where c.file_encrypted = true and exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'doctor_credential_file'
        and e.resource_id = c.id
        and e.patient_id = c.doctor_id
        and e.doctor_id = c.doctor_id
        and e.consultation_id is null
        and e.is_current = true
    ))::bigint,
    count(*) filter (where c.file_encrypted = false or not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'doctor_credential_file'
        and e.resource_id = c.id
        and e.patient_id = c.doctor_id
        and e.doctor_id = c.doctor_id
        and e.consultation_id is null
        and e.is_current = true
    ))::bigint
  from public.doctor_credentials c;
$$;

revoke all on function public.medlive_medical_encryption_migration_status() from public, anon, authenticated;
grant execute on function public.medlive_medical_encryption_migration_status() to medlive_key_broker;

notify pgrst, 'reload schema';
