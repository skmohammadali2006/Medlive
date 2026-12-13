-- Additive production hotfix. Apply only to Medlive Doctor.
-- Repairs prescription PDF authorisation order and live-location access, grants
-- Admin a column-limited envelope read path, enforces metadata envelope shape,
-- and removes profile/signature wrapped DEKs when a Doctor profile is deleted.

grant select (
  resource_type, resource_id, patient_id, consultation_id,
  algorithm, envelope_version, storage_path, ciphertext_sha256,
  content_type, is_current
) on public.medical_encryption_envelopes to service_role;

create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_consultation_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_consultation public.consultation_requests%rowtype;
begin
  if p_actor_id is null
     or p_actor_role not in ('patient','doctor')
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is null then
    return false;
  end if;

  -- A Doctor may encrypt/decrypt only their own private profile. This branch
  -- intentionally has no consultation ID and cannot authorise patient records.
  if p_resource_type in ('doctor_profile','doctor_credential_metadata','doctor_credential_file','doctor_signature') then
    if p_actor_role <> 'doctor' or p_actor_id <> p_patient_id then
      return false;
    end if;

    if p_resource_type = 'doctor_profile' then
      return p_resource_id = p_actor_id and exists (
        select 1 from public.doctor_profiles p
        where p.id = p_actor_id
          and (p_operation = 'encrypt' or p.profile_encrypted = true)
      );
    elsif p_resource_type = 'doctor_signature' then
      return p_resource_id = p_actor_id and exists (
        select 1 from public.doctor_profiles p
        where p.id = p_actor_id
          and (p_operation = 'encrypt' or p.signature_encrypted = true)
      );
    elsif p_resource_type = 'doctor_credential_metadata' then
      return exists (
        select 1 from public.doctor_credentials c
        where c.id = p_resource_id
          and c.doctor_id = p_actor_id
          and (p_operation = 'encrypt' or c.metadata_encrypted = true)
      );
    elsif p_resource_type = 'doctor_credential_file' then
      return exists (
        select 1 from public.doctor_credentials c
        where c.id = p_resource_id
          and c.doctor_id = p_actor_id
          and (p_operation = 'encrypt' or c.file_encrypted = true)
      );
    end if;
    return false;
  end if;

  if p_consultation_id is null then
    return false;
  end if;

  select * into v_consultation
  from public.consultation_requests r
  where r.id = p_consultation_id;

  if not found then
    return false;
  end if;

  if v_consultation.patient_id <> p_patient_id then
    return false;
  end if;
  if p_actor_role = 'patient' and v_consultation.patient_id <> p_actor_id then
    return false;
  end if;
  if p_actor_role = 'doctor' and v_consultation.doctor_id <> p_actor_id then
    return false;
  end if;

  if p_resource_type = 'consultation_symptoms' then
    if p_resource_id <> p_consultation_id then
      return false;
    end if;
    return
      (
        p_actor_role = 'patient'
        and p_actor_id = v_consultation.patient_id
        and (
          (p_operation = 'encrypt' and v_consultation.status in ('pending','payment_pending','offered','accepted','in_progress'))
          or p_operation = 'decrypt'
        )
      )
      or
      (
        p_actor_role = 'doctor'
        and p_actor_id = v_consultation.doctor_id
        and p_operation = 'decrypt'
        and v_consultation.status in ('offered','accepted','in_progress','completed')
      );
  elsif p_resource_type = 'patient_profile' then
    -- A doctor may decrypt the Patient-owned profile only for their exact,
    -- assigned consultation after accepting it. Patients remain the only
    -- writers of this Patient-project resource.
    return p_actor_role = 'doctor'
      and p_operation = 'decrypt'
      and v_consultation.doctor_id = p_actor_id
      and v_consultation.status in ('accepted','in_progress','completed');
  elsif p_resource_type in ('patient_health_vault_record','patient_health_vault_metadata') then
    if not exists (
      select 1 from public.patient_health_vault_index v
      where v.id = p_resource_id
        and v.patient_id = v_consultation.patient_id
        and (
          (p_resource_type = 'patient_health_vault_record' and
            (p_operation = 'encrypt' or v.file_encrypted = true))
          or
          (p_resource_type = 'patient_health_vault_metadata' and
            (p_operation = 'encrypt' or v.metadata_encrypted = true))
        )
    ) then
      return false;
    end if;
    if p_actor_role = 'doctor' and p_operation = 'encrypt' then
      return false;
    end if;
    if p_actor_role = 'doctor' then
      return exists (
        select 1 from public.audio_call_sessions s
        where s.consultation_id = p_consultation_id
          and s.doctor_id = p_actor_id
          and s.patient_id = v_consultation.patient_id
          and s.status = 'connected'
          and s.started_at is not null
          and s.ended_at is null
      );
    end if;
    return true;
  elsif p_resource_type = 'clinical_note' then
    return exists (
      select 1 from public.clinical_notes n
      where n.id = p_resource_id
        and n.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and n.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and n.approved_at is not null)
        )
    );
  elsif p_resource_type = 'prescription' then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
        )
    );
  elsif p_resource_type = 'prescription_pdf' then
    -- PDF issuance precedes the signed/encrypted row update. Only the assigned
    -- Doctor may create an envelope while the prescription is still a draft.
    -- Reads require the signed pointer, checksum and registered envelope to agree.
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and p.patient_id = p_patient_id
        and (
          (
            p_operation = 'encrypt'
            and p_actor_role = 'doctor'
            and p.doctor_id = p_actor_id
            and p.status = 'draft'
            and p.pdf_encrypted is not true
            and p.pdf_storage_path is null
            and p.pdf_sha256 is null
          )
          or
          (
            p_operation = 'decrypt'
            and p.status = 'signed'
            and p.pdf_encrypted = true
            and p.pdf_storage_path is not null
            and array_length(string_to_array(p.pdf_storage_path, '/'), 1) = 3
            and split_part(p.pdf_storage_path, '/', 1) = 'prescriptions'
            and split_part(p.pdf_storage_path, '/', 2) = p.id::text
            and split_part(p.pdf_storage_path, '/', 3) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.]pdf$'
            and p.pdf_sha256 ~* '^[a-f0-9]{64}$'
            and exists (
              select 1 from public.medical_encryption_envelopes e
              where e.resource_type = 'prescription_pdf'
                and e.resource_id = p.id
                and e.patient_id = p.patient_id
                and e.doctor_id = p.doctor_id
                and e.consultation_id = p.consultation_id
                and e.storage_path = p.pdf_storage_path
                and e.ciphertext_sha256 = p.pdf_sha256
                and e.content_type = 'application/pdf'
                and e.is_current = true
            )
          )
        )
    );
  elsif p_resource_type = 'consultation_message' then
    return exists (
      select 1 from public.consultation_messages m
      where m.id = p_resource_id
        and m.consultation_id = p_consultation_id
        and (p_operation = 'decrypt' or m.sender_id = p_actor_id)
    );
  elsif p_resource_type = 'consultation_attachment' then
    if p_operation = 'encrypt' then
      -- The attachment object is encrypted before its metadata row is created.
      -- The consultation owner/doctor membership was checked above.
      return v_consultation.status = 'in_progress';
    end if;
    return exists (
      select 1 from public.consultation_messages m
      where m.id = p_resource_id
        and m.consultation_id = p_consultation_id
        and m.attachment_encrypted = true
        and m.storage_path = 'consultations/' || p_consultation_id::text ||
          '/attachments/' || m.id::text || '/encrypted.bin'
        and m.message_type in ('image','document')
    );
  elsif p_resource_type = 'transcript_segment' then
    return exists (
      select 1 from public.consultation_transcript_segments t
      where t.id = p_resource_id
        and t.consultation_id = p_consultation_id
        and (
          p_operation = 'decrypt'
          or (
            t.audio_call_session_id is not null
            and exists (
              select 1 from public.audio_call_sessions s
              where s.id = t.audio_call_session_id
                and s.consultation_id = p_consultation_id
                and s.patient_id = p_patient_id
                and s.doctor_id = v_consultation.doctor_id
                and s.status = 'connected'
                and s.started_at is not null
                and s.ended_at is null
            )
          )
        )
    );
  elsif p_resource_type = 'consultation_location' then
    return p_actor_role = 'doctor'
      and p_operation in ('encrypt','decrypt')
      and v_consultation.doctor_id = p_actor_id
      and v_consultation.status in ('accepted','in_progress','completed')
      and exists (
        select 1 from public.consultation_location_logs l
        where l.id = p_resource_id
          and l.consultation_id = p_consultation_id
          and l.participant_id in (p_patient_id, p_actor_id)
          and (p_operation = 'encrypt' or l.location_encrypted = true)
      );
  elsif p_resource_type = 'consultation_location_state' then
    return p_actor_role = 'doctor'
      and p_resource_id = p_consultation_id
      and p_operation in ('encrypt','decrypt')
      and v_consultation.doctor_id = p_actor_id
      and v_consultation.status in ('accepted','in_progress','completed')
      and (p_operation = 'encrypt' or v_consultation.live_location_encrypted = true);
  elsif p_resource_type = 'audio_call_location_state' then
    return p_actor_role = 'doctor'
      and p_operation in ('encrypt','decrypt')
      and v_consultation.doctor_id = p_actor_id
      and v_consultation.status in ('accepted','in_progress','completed')
      and exists (
        select 1 from public.audio_call_sessions s
        where s.id = p_resource_id
          and s.consultation_id = p_consultation_id
          and s.patient_id = p_patient_id
          and s.doctor_id = p_actor_id
          and (p_operation = 'encrypt' or s.location_encrypted = true)
      );
  elsif p_resource_type = 'transcript_summary' then
    return p_resource_id = p_consultation_id
      and (p_operation = 'decrypt' or p_actor_role = 'doctor')
      and exists (
        select 1 from public.consultation_transcript_summaries s
        where s.consultation_id = p_consultation_id
      );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text)
  from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text)
  to medlive_key_broker;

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
  -- All inline Doctor metadata envelopes must contain JSON ciphertext. This
  -- duplicates the broker-side shape check at the transactional finalizer.
  if p_resource_type in (
    'doctor_profile','doctor_credential_metadata','clinical_note',
    'prescription','consultation_symptoms','consultation_location',
    'consultation_location_state','audio_call_location_state',
    'transcript_segment','transcript_summary'
  ) and not exists (
    select 1 from public.medical_encryption_envelopes e
    where e.resource_type = p_resource_type
      and e.resource_id = p_resource_id
      and e.consultation_id is not distinct from p_consultation_id
      and e.patient_id = p_patient_id
      and e.ciphertext_b64 is not null
      and e.storage_path is null
      and e.content_type = 'application/json'
      and e.is_current = true
  ) then
    return false;
  end if;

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

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid,uuid)
  to medlive_key_broker;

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
    elsif tg_table_name = 'doctor_profiles' then
      -- Remove wrapped DEKs for the profile and signature. The R2 signature
      -- object remains ciphertext-only until a separate retention worker.
      delete from public.medical_encryption_envelopes
      where resource_id = v_resource_id
        and resource_type in ('doctor_profile','doctor_signature')
        and patient_id = v_resource_id
        and doctor_id = v_resource_id;
    end if;
  end if;
  return old;
end;
$cleanup$;

revoke all on function public.delete_medical_resource_envelopes()
  from public, anon, authenticated;

drop trigger if exists medical_doctor_profile_envelopes_cleanup on public.doctor_profiles;
create trigger medical_doctor_profile_envelopes_cleanup
  before delete on public.doctor_profiles
  for each row execute function public.delete_medical_resource_envelopes();

notify pgrst, 'reload schema';
