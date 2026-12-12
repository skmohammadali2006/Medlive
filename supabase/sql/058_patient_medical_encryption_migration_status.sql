-- Apply ONLY to the Medlive Patient Supabase project.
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
    'patient_health_record'::text,
    count(*)::bigint,
    count(*) filter (where r.file_encrypted = true and exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'patient_health_record'
        and e.resource_id = r.id
        and e.patient_id = r.patient_id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not (r.file_encrypted = true and exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'patient_health_record'
        and e.resource_id = r.id
        and e.patient_id = r.patient_id
        and e.is_current = true
    )))::bigint
  from public.patient_health_records r

  union all

  select
    'patient_health_vault_metadata'::text,
    count(*)::bigint,
    count(*) filter (where r.metadata_encrypted = true and exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'patient_health_vault_metadata'
        and e.resource_id = r.id
        and e.patient_id = r.patient_id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not (r.metadata_encrypted = true and exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'patient_health_vault_metadata'
        and e.resource_id = r.id
        and e.patient_id = r.patient_id
        and e.is_current = true
    )))::bigint
  from public.patient_health_records r

  union all

  select
    'patient_profile'::text,
    count(*)::bigint,
    count(*) filter (where p.profile_encrypted = true and exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'patient_profile'
        and e.resource_id = p.id
        and e.patient_id = p.id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not (p.profile_encrypted = true and exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'patient_profile'
        and e.resource_id = p.id
        and e.patient_id = p.id
        and e.is_current = true
    )))::bigint
  from public.patient_profiles p

  union all

  select
    'carecore_ai_log'::text,
    count(*)::bigint,
    count(*) filter (where l.content_encrypted = true and exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'carecore_ai_log'
        and e.resource_id = l.id
        and e.patient_id = l.patient_id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not (l.content_encrypted = true and exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'carecore_ai_log'
        and e.resource_id = l.id
        and e.patient_id = l.patient_id
        and e.is_current = true
    )))::bigint
  from public.carecore_ai_logs l;
$$;

revoke all on function public.medlive_medical_encryption_migration_status() from public, anon, authenticated;
grant execute on function public.medlive_medical_encryption_migration_status() to medlive_key_broker;

notify pgrst, 'reload schema';
