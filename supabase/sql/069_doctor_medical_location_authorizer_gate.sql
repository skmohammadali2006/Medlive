-- Additive follow-up for Medlive Doctor. Apply to every database prepared
-- with 057a. A 057 database already denies these scopes, so applying this
-- there is a no-op. Runtime hotfix 067 is not a prerequisite.
-- This is a complete replacement of the authorizer and removes app-facing
-- precise-location encryption authorization until mobile writers exist.
-- Location finalizers remain available for controlled legacy migration.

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

  -- During a connected call, the assigned clinician may review exact resources
  -- from this same patient's completed prior consultations. The current call
  -- must be live, and every prior resource is independently tied to its parent
  -- consultation and the patient. This does not unlock Vault files outside calls.
  if p_actor_role = 'doctor'
     and p_operation = 'decrypt'
     and p_consultation_id is not null
     and p_resource_type in (
       'consultation_symptoms','clinical_note','prescription','prescription_pdf',
       'consultation_message','consultation_attachment','transcript_segment','transcript_summary'
     )
     and exists (
       select 1
       from public.consultation_requests prior
       where prior.id = p_consultation_id
         and prior.patient_id = p_patient_id
         and prior.status = 'completed'
     )
     and exists (
       select 1
       from public.audio_call_sessions active_call
       join public.consultation_requests active_consultation
         on active_consultation.id = active_call.consultation_id
       where active_call.doctor_id = p_actor_id
         and active_call.patient_id = p_patient_id
         and active_call.status = 'connected'
         and active_call.started_at is not null
         and active_call.ended_at is null
         and active_consultation.id <> p_consultation_id
         and active_consultation.patient_id = p_patient_id
         and active_consultation.doctor_id = p_actor_id
         and active_consultation.status = 'in_progress'
     ) then
    if not exists (
      select 1
      from public.audio_call_sessions active_call
      join public.consultation_requests active_consultation
        on active_consultation.id = active_call.consultation_id
      where active_call.doctor_id = p_actor_id
        and active_call.patient_id = p_patient_id
        and active_call.status = 'connected'
        and active_call.started_at is not null
        and active_call.ended_at is null
        and active_consultation.patient_id = p_patient_id
        and active_consultation.doctor_id = p_actor_id
        and active_consultation.status = 'in_progress'
    ) then
      return false;
    end if;

    if not exists (
      select 1 from public.consultation_requests prior
      where prior.id = p_consultation_id
        and prior.patient_id = p_patient_id
        and prior.status = 'completed'
    ) then
      return false;
    end if;

    if p_resource_type = 'consultation_symptoms' then
      return p_resource_id = p_consultation_id;
    elsif p_resource_type = 'clinical_note' then
      return exists (
        select 1 from public.clinical_notes n
        where n.id = p_resource_id
          and n.consultation_id = p_consultation_id
          and n.approved_at is not null
      );
    elsif p_resource_type = 'prescription' then
      return exists (
        select 1 from public.prescriptions p
        where p.id = p_resource_id
          and p.consultation_id = p_consultation_id
          and p.patient_id = p_patient_id
          and p.status = 'signed'
      );
    elsif p_resource_type = 'prescription_pdf' then
      return exists (
        select 1 from public.prescriptions p
        join public.medical_encryption_envelopes e
          on e.resource_type = 'prescription_pdf'
         and e.resource_id = p.id
         and e.patient_id = p.patient_id
         and e.consultation_id = p.consultation_id
         and e.storage_path = p.pdf_storage_path
         and e.ciphertext_sha256 = p.pdf_sha256
         and e.content_type = 'application/pdf'
         and e.is_current = true
        where p.id = p_resource_id
          and p.consultation_id = p_consultation_id
          and p.patient_id = p_patient_id
          and p.status = 'signed'
          and p.pdf_encrypted = true
          and p.pdf_storage_path is not null
          and p.pdf_storage_path = 'prescriptions/' || p.id::text || '/' ||
            split_part(p.pdf_storage_path, '/', 3)
          and array_length(string_to_array(p.pdf_storage_path, '/'), 1) = 3
          and split_part(p.pdf_storage_path, '/', 3) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.]pdf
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
          (
            p_actor_role = 'doctor'
            and n.doctor_id = p_actor_id
            and (
              p_operation = 'decrypt'
              or (p_operation = 'encrypt' and v_consultation.status = 'in_progress' and n.approved_at is null)
            )
          )
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and n.approved_at is not null)
        )
    );
  elsif p_resource_type = 'prescription' then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (
            p_actor_role = 'doctor'
            and p.doctor_id = p_actor_id
            and (
              p_operation = 'decrypt'
              or (
                p_operation = 'encrypt'
                and p.status = 'draft'
                and (
                  v_consultation.status in ('accepted','in_progress')
                  or (
                    v_consultation.status = 'completed'
                    and not exists (
                      select 1 from public.medical_encryption_envelopes e
                      where e.resource_type = 'prescription'
                        and e.resource_id = p.id
                        and e.is_current = true
                    )
                  )
                )
              )
            )
          )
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
        and (
          p_operation = 'decrypt'
          or (
            p_operation = 'encrypt'
            and v_consultation.status = 'in_progress'
            and m.sender_id = p_actor_id
          )
        )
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
  -- Precise-location encryption has no current mobile client writer.
  -- The finalizers remain available for controlled migration only. Keep new
  -- app-facing location access denied until both mobile writers are updated.
  elsif p_resource_type = 'transcript_summary' then
    return p_resource_id = p_consultation_id
      and exists (
        select 1 from public.consultation_transcript_summaries s
        where s.consultation_id = p_consultation_id
      )
      and (
        p_operation = 'decrypt'
        or (
          p_operation = 'encrypt'
          and p_actor_role in ('doctor','patient')
          and (
            (p_actor_role = 'doctor' and v_consultation.doctor_id = p_actor_id)
            or (p_actor_role = 'patient' and v_consultation.patient_id = p_actor_id)
          )
          and v_consultation.status in ('in_progress','completed')
          and not exists (
            select 1 from public.medical_encryption_envelopes e
            where e.resource_type = 'transcript_summary'
              and e.resource_id = p_consultation_id
              and e.is_current = true
          )
        )
      );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text)
  from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text)
  to medlive_key_broker;

notify pgrst, 'reload schema';

          and p.pdf_sha256 ~* '^[a-f0-9]{64}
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
  -- Precise-location encryption has no current mobile client writer.
  -- The finalizers remain available for controlled migration only. Keep new
  -- app-facing location access denied until both mobile writers are updated.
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

notify pgrst, 'reload schema';

      );
    elsif p_resource_type = 'consultation_message' then
      return exists (
        select 1 from public.consultation_messages m
        where m.id = p_resource_id
          and m.consultation_id = p_consultation_id
          and exists (
            select 1 from public.medical_encryption_envelopes e
            where e.resource_type = 'consultation_message'
              and e.resource_id = m.id
              and e.consultation_id = m.consultation_id
              and e.patient_id = p_patient_id
              and e.is_current = true
          )
      );
    elsif p_resource_type = 'consultation_attachment' then
      return exists (
        select 1 from public.consultation_messages m
        join public.medical_encryption_envelopes e
          on e.resource_type = 'consultation_attachment'
         and e.resource_id = m.id
         and e.consultation_id = m.consultation_id
         and e.patient_id = p_patient_id
         and e.storage_path = m.storage_path
         and e.is_current = true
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
        join public.medical_encryption_envelopes e
          on e.resource_type = 'transcript_segment'
         and e.resource_id = t.id
         and e.consultation_id = t.consultation_id
         and e.patient_id = p_patient_id
         and e.is_current = true
        where t.id = p_resource_id
          and t.consultation_id = p_consultation_id
          and t.audio_call_session_id is not null
      );
    elsif p_resource_type = 'transcript_summary' then
      return p_resource_id = p_consultation_id
        and exists (
          select 1 from public.consultation_transcript_summaries s
          join public.medical_encryption_envelopes e
            on e.resource_type = 'transcript_summary'
           and e.resource_id = s.consultation_id
           and e.consultation_id = s.consultation_id
           and e.patient_id = p_patient_id
           and e.is_current = true
          where s.consultation_id = p_consultation_id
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
  -- Precise-location encryption has no current mobile client writer.
  -- The finalizers remain available for controlled migration only. Keep new
  -- app-facing location access denied until both mobile writers are updated.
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

notify pgrst, 'reload schema';
