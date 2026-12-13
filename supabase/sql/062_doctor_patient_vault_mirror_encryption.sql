-- Operator sign-off warning:
-- These are Doctor-side mirror counters. They cannot prove that the Patient
-- project still has the matching key envelope. Require the Patient project's
-- 058_patient status to be green as well; never report 100% migration completion
-- from this Doctor mirror report alone.

-- Apply ONLY to the Medlive Doctor Supabase project.
-- The Patient Health Vault mirror is a service-only read index. This narrowly
-- scoped broker function mirrors the post-encryption state without persisting
-- document labels, types, MIME metadata, or dates in the Doctor project.

create or replace function public.medlive_sync_patient_health_vault_mirror(
  p_patient_id uuid,
  p_resource_id uuid,
  p_storage_path text,
  p_file_encrypted boolean,
  p_created_at timestamptz default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_rows integer;
begin
  if p_patient_id is null or p_resource_id is null or p_storage_path is null
     or char_length(p_storage_path) not between 1 and 500
     or p_storage_path like '/%'
     or position(chr(92) in p_storage_path) > 0
     or position('%' in p_storage_path) > 0
     or exists (
       select 1
       from regexp_split_to_table(p_storage_path, '/') as path_segment(segment)
       where segment in ('', '.', '..')
     ) then
    return false;
  end if;

  if not (
    p_storage_path like 'patients/' || p_patient_id::text ||
      '/records/' || p_resource_id::text || '/%'
    or p_storage_path like p_patient_id::text || '/%'
  ) then
    return false;
  end if;

  if p_file_encrypted is true and p_storage_path <>
     'patients/' || p_patient_id::text || '/records/' ||
       p_resource_id::text || '/encrypted.bin' then
    return false;
  end if;

  insert into public.patient_health_vault_index (
    id, patient_id, record_type, title, storage_path, mime_type,
    recorded_on, created_at, metadata_encrypted, file_encrypted
  )
  values (
    p_resource_id, p_patient_id, 'other', '[encrypted]', p_storage_path,
    'application/octet-stream', null, coalesce(p_created_at, now()), true,
    coalesce(p_file_encrypted, false)
  )
  on conflict (id) do update
    set record_type = 'other',
        title = '[encrypted]',
        storage_path = excluded.storage_path,
        mime_type = 'application/octet-stream',
        recorded_on = null,
        metadata_encrypted = true,
        file_encrypted = excluded.file_encrypted
    where public.patient_health_vault_index.patient_id = excluded.patient_id;

  get diagnostics v_rows = row_count;
  return v_rows = 1;
end;
$function$;

revoke all on function public.medlive_sync_patient_health_vault_mirror(uuid,uuid,text,boolean,timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.medlive_sync_patient_health_vault_mirror(uuid,uuid,text,boolean,timestamptz)
  to medlive_key_broker;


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
    count(*) filter (where
      n.subjective is null and n.objective is null and n.assessment is null
      and n.plan is null and n.ai_draft is null
      and exists (
        select 1 from public.medical_encryption_envelopes e
        where e.resource_type = 'clinical_note'
          and e.resource_id = n.id
          and e.patient_id = r.patient_id
          and e.consultation_id = n.consultation_id
          and e.is_current = true
      )
    )::bigint,
    count(*) filter (where
      n.subjective is not null or n.objective is not null or n.assessment is not null
      or n.plan is not null or n.ai_draft is not null
      or not exists (
        select 1 from public.medical_encryption_envelopes e
        where e.resource_type = 'clinical_note'
          and e.resource_id = n.id
          and e.patient_id = r.patient_id
          and e.consultation_id = n.consultation_id
          and e.is_current = true
      )
    )::bigint
  from public.clinical_notes n
  join public.consultation_requests r on r.id = n.consultation_id
  where n.subjective is not null
     or n.objective is not null
     or n.assessment is not null
     or n.plan is not null
     or n.ai_draft is not null
     or exists (
       select 1 from public.medical_encryption_envelopes e
       where e.resource_type = 'clinical_note'
         and e.resource_id = n.id
         and e.patient_id = r.patient_id
         and e.consultation_id = n.consultation_id
         and e.is_current = true
     )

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
    count(*) filter (where p.pdf_encrypted = true and exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'prescription_pdf'
        and e.resource_id = p.id
        and e.patient_id = p.patient_id
        and e.consultation_id = p.consultation_id
        and e.storage_path = p.pdf_storage_path
        and e.is_current = true
    ))::bigint,
    count(*) filter (where p.pdf_encrypted = false or not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'prescription_pdf'
        and e.resource_id = p.id
        and e.patient_id = p.patient_id
        and e.consultation_id = p.consultation_id
        and e.storage_path = p.pdf_storage_path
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
  where m.message_type = 'text'
    and m.body is not null

  union all

  select
    'consultation_attachment'::text,
    count(*)::bigint,
    count(*) filter (where m.attachment_encrypted = true and exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'consultation_attachment'
        and e.resource_id = m.id
        and e.patient_id = r.patient_id
        and e.consultation_id = m.consultation_id
        and e.is_current = true
    ))::bigint,
    count(*) filter (where m.attachment_encrypted = false or not exists (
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
    count(*) filter (where p.profile_encrypted = true and exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'doctor_profile'
        and e.resource_id = p.id
        and e.patient_id = p.id
        and e.doctor_id = p.id
        and e.consultation_id is null
        and e.is_current = true
    ))::bigint,
    count(*) filter (where not (
      p.profile_encrypted = true and exists (
        select 1 from public.medical_encryption_envelopes e
        where e.resource_type = 'doctor_profile'
          and e.resource_id = p.id
          and e.patient_id = p.id
          and e.doctor_id = p.id
          and e.consultation_id is null
          and e.is_current = true
      )
    ))::bigint
  from public.doctor_profiles p
  where p.profile_encrypted = true
     or p.phone is not null
     or p.registration_number is not null
     or p.registration_council is not null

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
  from public.doctor_credentials c

  union all

  -- Historical patient display names/localities duplicated into consultation
  -- rows must be anonymised or otherwise migrated before a clean status.
  select
    'consultation_request_demographics_legacy'::text,
    count(*)::bigint,
    0::bigint,
    count(*)::bigint
  from public.consultation_requests r
  where lower(btrim(coalesce(r.patient_display_name, 'Patient'))) <> 'patient'
     or nullif(btrim(r.patient_locality), '') is not null

  union all

  select
    'doctor_signature'::text,
    count(*) filter (where p.signature_storage_path is not null)::bigint,
    count(*) filter (
      where p.signature_storage_path is not null
        and p.signature_encrypted = true
        and exists (
          select 1 from public.medical_encryption_envelopes e
          where e.resource_type = 'doctor_signature'
            and e.resource_id = p.id
            and e.patient_id = p.id
            and e.doctor_id = p.id
            and e.consultation_id is null
            and e.is_current = true
        )
    )::bigint,
    count(*) filter (
      where p.signature_storage_path is not null
        and (p.signature_encrypted = false or not exists (
          select 1 from public.medical_encryption_envelopes e
          where e.resource_type = 'doctor_signature'
            and e.resource_id = p.id
            and e.patient_id = p.id
            and e.doctor_id = p.id
            and e.consultation_id is null
            and e.is_current = true
        ))
    )::bigint
  from public.doctor_profiles p

  union all

  select
    'consultation_location'::text,
    count(*) filter (where
      l.latitude is not null or l.longitude is not null
      or l.accuracy_meters is not null or l.locality is not null
      or l.location_encrypted = true
    )::bigint,
    count(*) filter (
      where l.location_encrypted = true
        and l.latitude is null
        and l.longitude is null
        and l.locality is null
        and exists (
          select 1 from public.medical_encryption_envelopes e
          where e.resource_type = 'consultation_location'
            and e.resource_id = l.id
            and e.patient_id = r.patient_id
            and e.doctor_id is not distinct from r.doctor_id
            and e.consultation_id = l.consultation_id
            and e.is_current = true
        )
    )::bigint,
    count(*) filter (
      where (
        l.latitude is not null or l.longitude is not null
        or l.accuracy_meters is not null or l.locality is not null
        or l.location_encrypted = true
      )
      and not (
        l.location_encrypted = true
        and l.latitude is null
        and l.longitude is null
        and l.accuracy_meters is null
        and l.locality is null
        and exists (
          select 1 from public.medical_encryption_envelopes e
          where e.resource_type = 'consultation_location'
            and e.resource_id = l.id
            and e.patient_id = r.patient_id
            and e.doctor_id is not distinct from r.doctor_id
            and e.consultation_id = l.consultation_id
            and e.is_current = true
        )
      )
    )::bigint
  from public.consultation_location_logs l
  join public.consultation_requests r on r.id = l.consultation_id

  union all

  select
    'consultation_location_state'::text,
    count(*) filter (where
      r.patient_live_latitude is not null or r.patient_live_longitude is not null
      or r.patient_live_accuracy_m is not null
      or r.doctor_live_latitude is not null or r.doctor_live_longitude is not null
      or r.doctor_live_accuracy_m is not null
      or r.patient_location_updated_at is not null
      or r.doctor_location_updated_at is not null
      or r.live_location_encrypted = true
    )::bigint,
    count(*) filter (where
      r.live_location_encrypted = true
      and r.patient_live_latitude is null and r.patient_live_longitude is null
      and r.patient_live_accuracy_m is null
      and r.doctor_live_latitude is null and r.doctor_live_longitude is null
      and r.doctor_live_accuracy_m is null
      and r.patient_location_updated_at is null
      and r.doctor_location_updated_at is null
      and exists (
        select 1 from public.medical_encryption_envelopes e
        where e.resource_type = 'consultation_location_state'
          and e.resource_id = r.id
          and e.patient_id = r.patient_id
          and e.doctor_id is not distinct from r.doctor_id
          and e.consultation_id = r.id
          and e.is_current = true
      )
    )::bigint,
    count(*) filter (where
      (
        r.patient_live_latitude is not null or r.patient_live_longitude is not null
        or r.patient_live_accuracy_m is not null
        or r.doctor_live_latitude is not null or r.doctor_live_longitude is not null
        or r.doctor_live_accuracy_m is not null
      or r.patient_location_updated_at is not null
      or r.doctor_location_updated_at is not null
        or r.live_location_encrypted = true
      )
      and not (
        r.live_location_encrypted = true
        and r.patient_live_latitude is null and r.patient_live_longitude is null
        and r.patient_live_accuracy_m is null
        and r.doctor_live_latitude is null and r.doctor_live_longitude is null
        and r.doctor_live_accuracy_m is null
      and r.patient_location_updated_at is null
      and r.doctor_location_updated_at is null
        and exists (
          select 1 from public.medical_encryption_envelopes e
          where e.resource_type = 'consultation_location_state'
            and e.resource_id = r.id
            and e.patient_id = r.patient_id
            and e.doctor_id is not distinct from r.doctor_id
            and e.consultation_id = r.id
            and e.is_current = true
        )
      )
    )::bigint
  from public.consultation_requests r

  union all

  select
    'audio_call_location_state'::text,
    count(*) filter (where
      a.patient_start_latitude is not null or a.patient_start_longitude is not null
      or a.doctor_start_latitude is not null or a.doctor_start_longitude is not null
      or a.location_encrypted = true
    )::bigint,
    count(*) filter (where
      a.location_encrypted = true
      and a.patient_start_latitude is null and a.patient_start_longitude is null
      and a.doctor_start_latitude is null and a.doctor_start_longitude is null
      and exists (
        select 1 from public.medical_encryption_envelopes e
        where e.resource_type = 'audio_call_location_state'
          and e.resource_id = a.id
          and e.patient_id = a.patient_id
          and e.doctor_id is not distinct from a.doctor_id
          and e.consultation_id = a.consultation_id
          and e.is_current = true
      )
    )::bigint,
    count(*) filter (where
      (
        a.patient_start_latitude is not null or a.patient_start_longitude is not null
        or a.doctor_start_latitude is not null or a.doctor_start_longitude is not null
        or a.location_encrypted = true
      )
      and not (
        a.location_encrypted = true
        and a.patient_start_latitude is null and a.patient_start_longitude is null
        and a.doctor_start_latitude is null and a.doctor_start_longitude is null
        and exists (
          select 1 from public.medical_encryption_envelopes e
          where e.resource_type = 'audio_call_location_state'
            and e.resource_id = a.id
            and e.patient_id = a.patient_id
            and e.doctor_id is not distinct from a.doctor_id
            and e.consultation_id = a.consultation_id
            and e.is_current = true
        )
      )
    )::bigint
  from public.audio_call_sessions a

  union all

  select
    'patient_health_vault_mirror_metadata_requires_patient_signoff'::text,
    count(*)::bigint,
    count(*) filter (where
      v.metadata_encrypted = true
      and v.record_type = 'other'
      and v.title = '[encrypted]'
      and v.mime_type = 'application/octet-stream'
      and v.recorded_on is null
    )::bigint,
    count(*) filter (where
      v.metadata_encrypted = false
      or v.record_type <> 'other'
      or v.title <> '[encrypted]'
      or v.mime_type is distinct from 'application/octet-stream'
      or v.recorded_on is not null
    )::bigint
  from public.patient_health_vault_index v

  union all

  select
    'patient_health_vault_mirror_file_requires_patient_signoff'::text,
    count(*)::bigint,
    count(*) filter (where
      v.file_encrypted = true
      and v.storage_path = 'patients/' || v.patient_id::text ||
        '/records/' || v.id::text || '/encrypted.bin'
    )::bigint,
    count(*) filter (where
      v.file_encrypted = false
      or v.storage_path <> 'patients/' || v.patient_id::text ||
        '/records/' || v.id::text || '/encrypted.bin'
    )::bigint
  from public.patient_health_vault_index v

$$;

revoke all on function public.medlive_medical_encryption_migration_status() from public, anon, authenticated;
grant execute on function public.medlive_medical_encryption_migration_status() to medlive_key_broker;

notify pgrst, 'reload schema';
