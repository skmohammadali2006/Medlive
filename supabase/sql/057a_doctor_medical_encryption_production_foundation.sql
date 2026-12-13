-- Apply ONLY to the Medlive Doctor Supabase project.
-- Staged envelope-encryption and access-audit foundation. Existing clinical
-- text remains readable until the versioned client and KMS broker are live.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'medlive_key_broker') then
    create role medlive_key_broker
      nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  end if;
end;
$$;

-- Supabase SQL sessions cannot alter global role attributes.
-- The role is created above with the required restricted attributes.



-- Narrow broker-only reads for staged legacy migration. These policies expose
-- only fields required by the migration runner and do not 

-- Narrow read/update access for the restricted migration and key-broker role.





drop policy if exists medlive_key_broker_envelopes_select on public.medical_encryption_envelopes;
create policy medlive_key_broker_envelopes_select
  on public.medical_encryption_envelopes for select to medlive_key_broker
  using (true);
drop policy if exists medlive_key_broker_envelopes_insert on public.medical_encryption_envelopes;
create policy medlive_key_broker_envelopes_insert
  on public.medical_encryption_envelopes for insert to medlive_key_broker
  with check (created_by is not null and patient_id is not null);
drop policy if exists medlive_key_broker_envelopes_update on public.medical_encryption_envelopes;
create policy medlive_key_broker_envelopes_update
  on public.medical_encryption_envelopes for update to medlive_key_broker
  using (true) with check (true);


-- Record-by-record cryptographic migration verification. Results contain no
-- plaintext medical content, wrapped keys, or decrypted data.
create table if not exists public.medical_encryption_verification_results (
  id uuid primary key default gen_random_uuid(),
  envelope_id uuid not null,
  resource_type text not null,
  resource_id uuid not null,
  patient_id uuid not null,
  ciphertext_sha256 text check (
    ciphertext_sha256 is null or ciphertext_sha256 ~ '^[a-f0-9]{64}$'
  ),
  verification_status text not null check (verification_status in ('verified','failed')),
  failure_code text check (failure_code in (
    'kms_key_mismatch',
    'ciphertext_digest_mismatch',
    'r2_object_unavailable',
    'kms_decrypt_failed',
    'gcm_authentication_failed',
    'schema_invalid',
    'file_signature_mismatch',
    'ciphertext_missing',
    'unsupported_envelope'
  )),
  verified_at timestamptz not null default now(),
  check (
    (verification_status = 'verified' and failure_code is null and ciphertext_sha256 is not null)
    or (verification_status = 'failed' and failure_code is not null)
  )
);

create index if not exists medical_encryption_verification_resource_idx
  on public.medical_encryption_verification_results(resource_type, resource_id, verified_at desc);

create index if not exists medical_encryption_verification_status_idx
  on public.medical_encryption_verification_results(verification_status, verified_at desc);

alter table public.medical_encryption_verification_results enable row level security;
revoke all on public.medical_encryption_verification_results from public, anon, authenticated, service_role;


-- The broker may read only the clinical columns needed to migrate and unwrap
-- SOAP notes. UPDATE is limited to the operational timestamp for row locking.
alter table public.clinical_notes enable row level security;

alter table public.prescriptions enable row level security;
grant select (
  id, consultation_id, doctor_id, patient_id, diagnosis, medicines,
  instructions, follow_up_on, status, pdf_storage_path, pdf_sha256, pdf_encrypted
) on public.prescriptions to medlive_key_broker;
drop policy if exists medlive_key_broker_prescriptions_select on public.prescriptions;
create policy medlive_key_broker_prescriptions_select
  on public.prescriptions for select to medlive_key_broker
  using (true);
drop policy if exists medlive_key_broker_prescriptions_update on public.prescriptions;
create policy medlive_key_broker_prescriptions_update
  on public.prescriptions for update to medlive_key_broker
  using (true) with check (true);

-- Restrict broker reads of transcripts to the fields that are encrypted. The
-- timestamp-only UPDATE grants exist solely to support SELECT FOR UPDATE locks.
alter table public.consultation_transcript_segments enable row level security;
grant select (
  id, consultation_id, audio_call_session_id, seq, speaker_id, speaker_role,
  speaker_name, language_mode, detected_language, transcript_text,
  english_translation, started_at_ms, created_at
) on public.consultation_transcript_segments to medlive_key_broker;
grant update (created_at) on public.consultation_transcript_segments to medlive_key_broker;
drop policy if exists medlive_key_broker_transcript_segments_select on public.consultation_transcript_segments;
create policy medlive_key_broker_transcript_segments_select
  on public.consultation_transcript_segments for select to medlive_key_broker
  using (true);
drop policy if exists medlive_key_broker_transcript_segments_update on public.consultation_transcript_segments;
create policy medlive_key_broker_transcript_segments_update
  on public.consultation_transcript_segments for update to medlive_key_broker
  using (true) with check (true);

alter table public.consultation_transcript_summaries enable row level security;
grant select (
  consultation_id, chief_complaint, summary_text, key_points,
  languages_used, segment_count, updated_at
) on public.consultation_transcript_summaries to medlive_key_broker;
grant update (updated_at) on public.consultation_transcript_summaries to medlive_key_broker;
drop policy if exists medlive_key_broker_transcript_summaries_select on public.consultation_transcript_summaries;
create policy medlive_key_broker_transcript_summaries_select
  on public.consultation_transcript_summaries for select to medlive_key_broker
  using (true);
drop policy if exists medlive_key_broker_transcript_summaries_update on public.consultation_transcript_summaries;
create policy medlive_key_broker_transcript_summaries_update
  on public.consultation_transcript_summaries for update to medlive_key_broker
  using (true) with check (true);

-- Called only by the independent key broker inside the envelope registration
-- transaction. It clears the plaintext SOAP narrative only after an exact,
-- current encrypted envelope has been inserted for this consultation/patient.
create or replace function public.medlive_finalize_medical_encryption(
  p_resource_type text,
  p_resource_id uuid,
  p_consultation_id uuid,
  p_patient_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_resource_type = 'doctor_profile' then
    if not exists (
      select 1
      from public.medical_encryption_envelopes e
      where e.resource_type = 'doctor_profile'
        and e.resource_id = p_resource_id
        and e.patient_id = p_patient_id
        and e.doctor_id = p_patient_id
        and e.consultation_id is null
        and e.is_current = true
    ) then
      return false;
    end if;

    update public.doctor_profiles
    set phone = null,
        registration_number = null,
        registration_council = null,
        profile_encrypted = true
    where id = p_resource_id
      and id = p_patient_id;
    return found;
  end if;

  if p_resource_type = 'doctor_signature' then
    if p_consultation_id is not null or p_resource_id <> p_patient_id then
      return false;
    end if;
    if not exists (
      select 1
      from public.medical_encryption_envelopes e
      where e.resource_type = 'doctor_signature'
        and e.resource_id = p_resource_id
        and e.patient_id = p_patient_id
        and e.doctor_id = p_patient_id
        and e.consultation_id is null
        and e.storage_path is not null
        and e.is_current = true
    ) then
      return false;
    end if;

    update public.doctor_profiles p
    set signature_storage_path = e.storage_path,
        signature_encrypted = true
    from public.medical_encryption_envelopes e
    where p.id = p_resource_id
      and p.id = p_patient_id
      and e.resource_type = 'doctor_signature'
      and e.resource_id = p_resource_id
      and e.patient_id = p_patient_id
      and e.doctor_id = p_patient_id
      and e.consultation_id is null
      and e.storage_path is not null
      and e.is_current = true;
    return found;
  end if;

  if p_resource_type = 'doctor_credential_file' then
    if p_consultation_id is not null then
      return false;
    end if;
    if not exists (
      select 1
      from public.medical_encryption_envelopes e
      where e.resource_type = 'doctor_credential_file'
        and e.resource_id = p_resource_id
        and e.patient_id = p_patient_id
        and e.doctor_id = p_patient_id
        and e.consultation_id is null
        and e.storage_path = 'doctors/' || p_patient_id::text || '/credentials/' || p_resource_id::text || '/encrypted.bin'
        and e.is_current = true
    ) then
      return false;
    end if;

    update public.doctor_credentials c
    set storage_path = e.storage_path,
        file_encrypted = true
    from public.medical_encryption_envelopes e
    where c.id = p_resource_id
      and c.doctor_id = p_patient_id
      and e.resource_type = 'doctor_credential_file'
      and e.resource_id = p_resource_id
      and e.patient_id = p_patient_id
      and e.doctor_id = p_patient_id
      and e.consultation_id is null
      and e.storage_path = 'doctors/' || p_patient_id::text || '/credentials/' || p_resource_id::text || '/encrypted.bin'
      and e.is_current = true;
    return found;
  end if;

  if p_resource_type = 'doctor_credential_metadata' then
    if not exists (
      select 1
      from public.medical_encryption_envelopes e
      where e.resource_type = 'doctor_credential_metadata'
        and e.resource_id = p_resource_id
        and e.patient_id = p_patient_id
        and e.doctor_id = p_patient_id
        and e.consultation_id is null
        and e.is_current = true
    ) then
      return false;
    end if;

    update public.doctor_credentials
    set credential_type = 'other',
        title = '[encrypted]',
        metadata_encrypted = true
    where id = p_resource_id
      and doctor_id = p_patient_id;
    return found;
  end if;

  if p_resource_type = 'consultation_message' then
    if p_consultation_id is null then
      return false;
    end if;
    if not exists (
      select 1
      from public.medical_encryption_envelopes e
      join public.consultation_requests r on r.id = e.consultation_id
      join public.consultation_messages m on m.id = e.resource_id
      where e.resource_type = 'consultation_message'
        and e.resource_id = p_resource_id
        and e.patient_id = p_patient_id
        and e.consultation_id = p_consultation_id
        and (e.doctor_id is null or e.doctor_id = r.doctor_id)
        and r.patient_id = p_patient_id
        and m.id = p_resource_id
        and m.consultation_id = p_consultation_id
        and e.ciphertext_b64 is not null
        and e.storage_path is null
        and e.content_type like 'text/plain%'
        and e.is_current = true
    ) then
      return false;
    end if;

    update public.consultation_messages m
    set body = '[encrypted]'
    where m.id = p_resource_id
      and m.consultation_id = p_consultation_id;
    return found;
  end if;

  if p_resource_type = 'consultation_attachment' then
    if p_consultation_id is null then
      return false;
    end if;
    if not exists (
      select 1
      from public.medical_encryption_envelopes e
      join public.consultation_requests r on r.id = e.consultation_id
      join public.consultation_messages m on m.id = e.resource_id
      where e.resource_type = 'consultation_attachment'
        and e.resource_id = p_resource_id
        and e.patient_id = p_patient_id
        and e.consultation_id = p_consultation_id
        and (e.doctor_id is null or e.doctor_id = r.doctor_id)
        and r.patient_id = p_patient_id
        and m.id = p_resource_id
        and m.consultation_id = p_consultation_id
        and e.storage_path = 'consultations/' || p_consultation_id::text || '/attachments/' || p_resource_id::text || '/encrypted.bin'
        and e.ciphertext_sha256 is not null
        and e.content_type in ('application/pdf','image/png','image/jpeg')
        and e.is_current = true
    ) then
      return false;
    end if;

    update public.consultation_messages m
    set body = 'Secure attachment',
        storage_path = e.storage_path,
        attachment_encrypted = true
    from public.medical_encryption_envelopes e
    where m.id = p_resource_id
      and m.consultation_id = p_consultation_id
      and e.resource_type = 'consultation_attachment'
      and e.resource_id = p_resource_id
      and e.patient_id = p_patient_id
      and e.consultation_id = p_consultation_id
      and e.storage_path = 'consultations/' || p_consultation_id::text || '/attachments/' || p_resource_id::text || '/encrypted.bin'
      and e.ciphertext_sha256 is not null
      and e.content_type in ('application/pdf','image/png','image/jpeg')
      and e.is_current = true;
    return found;
  end if;

  if p_resource_type = 'consultation_location' then
    if p_consultation_id is null then
      return false;
    end if;
    if not exists (
      select 1
      from public.medical_encryption_envelopes e
      join public.consultation_requests r on r.id = e.consultation_id
      join public.consultation_location_logs l on l.id = e.resource_id
      where e.resource_type = 'consultation_location'
        and e.resource_id = p_resource_id
        and e.patient_id = p_patient_id
        and e.doctor_id is not distinct from r.doctor_id
        and e.consultation_id = p_consultation_id
        and l.id = p_resource_id
        and l.consultation_id = p_consultation_id
        and r.patient_id = p_patient_id
        and e.is_current = true
    ) then
      return false;
    end if;

    update public.consultation_location_logs l
    set latitude = null,
        longitude = null,
        accuracy_meters = null,
        locality = null,
        location_encrypted = true
    from public.consultation_requests r
    where l.id = p_resource_id
      and l.consultation_id = p_consultation_id
      and r.id = p_consultation_id
      and r.patient_id = p_patient_id;
    return found;
  end if;

  if p_resource_type = 'consultation_location_state' then
    if p_consultation_id is null or p_resource_id <> p_consultation_id then
      return false;
    end if;
    if not exists (
      select 1
      from public.medical_encryption_envelopes e
      join public.consultation_requests r on r.id = e.consultation_id
      where e.resource_type = 'consultation_location_state'
        and e.resource_id = p_resource_id
        and e.patient_id = p_patient_id
        and e.doctor_id is not distinct from r.doctor_id
        and e.consultation_id = p_resource_id
        and r.id = p_resource_id
        and r.patient_id = p_patient_id
        and e.is_current = true
    ) then
      return false;
    end if;

    update public.consultation_requests r
    set patient_display_name = 'Patient',
        patient_locality = null,
        patient_live_latitude = null,
        patient_live_longitude = null,
        patient_live_accuracy_m = null,
        patient_location_updated_at = null,
        doctor_live_latitude = null,
        doctor_live_longitude = null,
        doctor_live_accuracy_m = null,
        doctor_location_updated_at = null,
        live_location_encrypted = true
    where r.id = p_resource_id
      and r.patient_id = p_patient_id;
    return found;
  end if;

  if p_resource_type = 'audio_call_location_state' then
    if p_consultation_id is null then
      return false;
    end if;
    if not exists (
      select 1
      from public.medical_encryption_envelopes e
      join public.audio_call_sessions a on a.id = e.resource_id
      where e.resource_type = 'audio_call_location_state'
        and e.resource_id = p_resource_id
        and e.patient_id = p_patient_id
        and e.doctor_id is not distinct from a.doctor_id
        and e.consultation_id = p_consultation_id
        and a.id = p_resource_id
        and a.consultation_id = p_consultation_id
        and a.patient_id = p_patient_id
        and e.is_current = true
    ) then
      return false;
    end if;

    update public.audio_call_sessions a
    set patient_start_latitude = null,
        patient_start_longitude = null,
        doctor_start_latitude = null,
        doctor_start_longitude = null,
        location_encrypted = true
    where a.id = p_resource_id
      and a.consultation_id = p_consultation_id
      and a.patient_id = p_patient_id;
    return found;
  end if;

  if p_resource_type not in ('clinical_note','prescription','transcript_segment','transcript_summary','consultation_symptoms') then
    return false;
  end if;

  if not exists (
    select 1
    from public.medical_encryption_envelopes e
    join public.consultation_requests r
      on r.id = e.consultation_id
     and r.patient_id = e.patient_id
    where e.resource_type = p_resource_type
      and e.resource_id = p_resource_id
      and e.consultation_id = p_consultation_id
      and e.patient_id = p_patient_id
      and e.is_current = true
  ) then
    return false;
  end if;

  if p_resource_type = 'consultation_symptoms' then
    update public.consultation_requests
    set symptoms_summary = '[encrypted]'
    where id = p_consultation_id
      and id = p_resource_id
      and patient_id = p_patient_id;
    return found;
  elsif p_resource_type = 'clinical_note' then
    update public.clinical_notes
    set subjective = null,
        objective = null,
        assessment = null,
        plan = null,
        ai_draft = null,
        updated_at = now()
    where id = p_resource_id
      and consultation_id = p_consultation_id;
    return found;
  elsif p_resource_type = 'prescription' then
    update public.prescriptions
    set diagnosis = '[encrypted]',
        medicines = '[]'::jsonb,
        instructions = null,
        follow_up_on = null
    where id = p_resource_id
      and consultation_id = p_consultation_id
      and patient_id = p_patient_id;
    return found;
  elsif p_resource_type = 'transcript_segment' then
    update public.consultation_transcript_segments
    set speaker_name = speaker_role,
        transcript_text = '[encrypted]',
        english_translation = null
    where id = p_resource_id
      and consultation_id = p_consultation_id;
    return found;
  elsif p_resource_type = 'transcript_summary' then
    update public.consultation_transcript_summaries
    set chief_complaint = null,
        summary_text = '[encrypted]',
        key_points = '[]'::jsonb,
        generated_by = 'encrypted'
    where consultation_id = p_consultation_id
      and p_resource_id = p_consultation_id;
    return found;
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid,uuid) to medlive_key_broker;


-- Keep envelope metadata aligned with resource deletion. Audit rows are retained.
create or replace function public.delete_medical_resource_envelopes()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
declare
  v_resource_id uuid;
begin
  if tg_table_name = 'consultation_transcript_summaries' then
    v_resource_id := old.consultation_id;
    delete from public.medical_encryption_envelopes
    where resource_id = v_resource_id
      and resource_type = 'transcript_summary';
  else
    v_resource_id := (to_jsonb(old)->>'id')::uuid;
    if tg_table_name = 'consultation_messages' then
      delete from public.medical_encryption_envelopes
      where resource_id = v_resource_id
        and resource_type in ('consultation_message','consultation_attachment');
    elsif tg_table_name = 'prescriptions' then
      delete from public.medical_encryption_envelopes
      where resource_id = v_resource_id
        and resource_type in ('prescription','prescription_pdf');
    elsif tg_table_name = 'clinical_notes' then
      delete from public.medical_encryption_envelopes
      where resource_id = v_resource_id
        and resource_type = 'clinical_note';
    elsif tg_table_name = 'consultation_transcript_segments' then
      delete from public.medical_encryption_envelopes
      where resource_id = v_resource_id
        and resource_type = 'transcript_segment';
    elsif tg_table_name = 'doctor_credentials' then
      delete from public.medical_encryption_envelopes
      where resource_id = v_resource_id
        and resource_type in ('doctor_credential_metadata','doctor_credential_file');
    end if;
  end if;
  return old;
end;
$cleanup$;

revoke all on function public.delete_medical_resource_envelopes() from public, anon, authenticated;

drop trigger if exists medical_message_envelopes_cleanup on public.consultation_messages;
create trigger medical_message_envelopes_cleanup
  before delete on public.consultation_messages
  for each row execute function public.delete_medical_resource_envelopes();

drop trigger if exists medical_prescription_envelopes_cleanup on public.prescriptions;
create trigger medical_prescription_envelopes_cleanup
  before delete on public.prescriptions
  for each row execute function public.delete_medical_resource_envelopes();

drop trigger if exists medical_clinical_note_envelopes_cleanup on public.clinical_notes;
create trigger medical_clinical_note_envelopes_cleanup
  before delete on public.clinical_notes
  for each row execute function public.delete_medical_resource_envelopes();

drop trigger if exists medical_transcript_segment_envelopes_cleanup on public.consultation_transcript_segments;
create trigger medical_transcript_segment_envelopes_cleanup
  before delete on public.consultation_transcript_segments
  for each row execute function public.delete_medical_resource_envelopes();

drop trigger if exists medical_transcript_summary_envelopes_cleanup on public.consultation_transcript_summaries;
create trigger medical_transcript_summary_envelopes_cleanup
  before delete on public.consultation_transcript_summaries
  for each row execute function public.delete_medical_resource_envelopes();

drop trigger if exists medical_doctor_credential_envelopes_cleanup on public.doctor_credentials;
create trigger medical_doctor_credential_envelopes_cleanup
  before delete on public.doctor_credentials
  for each row execute function public.delete_medical_resource_envelopes();

notify pgrst, 'reload schema';
