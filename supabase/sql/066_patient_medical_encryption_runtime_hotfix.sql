-- Additive production hotfix. Apply only to Medlive Patient.
-- Restores Admin envelope inspection with column-limited service_role access,
-- enforces inline JSON shape in the SQL finalizer, and shreds profile DEKs on delete.

grant select (
  resource_type, resource_id, patient_id, algorithm, envelope_version,
  storage_path, ciphertext_sha256, content_type, is_current
) on public.medical_encryption_envelopes to service_role;

create or replace function public.medlive_finalize_medical_encryption(
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $medlive$
begin
  if p_resource_type not in ('carecore_ai_log', 'patient_profile', 'patient_health_vault_metadata', 'patient_health_record') then
    return false;
  end if;

  if not exists (
    select 1
    from public.medical_encryption_envelopes e
    where e.resource_type = p_resource_type
      and e.resource_id = p_resource_id
      and e.patient_id = p_patient_id
      and e.is_current = true
  ) then
    return false;
  end if;

  if p_resource_type = 'patient_health_record' then
    if not exists (
      select 1
      from public.medical_encryption_envelopes e
      where e.resource_type = 'patient_health_record'
        and e.resource_id = p_resource_id
        and e.patient_id = p_patient_id
        and e.storage_path = 'patients/' || p_patient_id::text || '/records/' || p_resource_id::text || '/encrypted.bin'
        and e.ciphertext_sha256 is not null
        and e.content_type in ('application/pdf','image/png','image/jpeg')
        and e.is_current = true
    ) then
      return false;
    end if;

    update public.patient_health_records r
    set storage_path = e.storage_path,
        file_encrypted = true
    from public.medical_encryption_envelopes e
    where r.id = p_resource_id
      and r.patient_id = p_patient_id
      and e.resource_type = 'patient_health_record'
      and e.resource_id = p_resource_id
      and e.patient_id = p_patient_id
      and e.storage_path = 'patients/' || p_patient_id::text || '/records/' || p_resource_id::text || '/encrypted.bin'
      and e.ciphertext_sha256 is not null
      and e.content_type in ('application/pdf','image/png','image/jpeg')
      and e.is_current = true;
    return found;
  end if;

  if p_resource_type = 'patient_health_vault_metadata' then
    if not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'patient_health_vault_metadata'
        and e.resource_id = p_resource_id
        and e.patient_id = p_patient_id
        and e.ciphertext_b64 is not null
        and e.storage_path is null
        and e.content_type = 'application/json'
        and e.is_current = true
    ) then
      return false;
    end if;
    update public.patient_health_records
    set record_type = 'other',
        title = '[encrypted]',
        mime_type = 'application/octet-stream',
        recorded_on = null,
        metadata_encrypted = true
    where id = p_resource_id
      and patient_id = p_patient_id;
    return found;
  end if;

  if p_resource_type = 'patient_profile' then
    if not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'patient_profile'
        and e.resource_id = p_patient_id
        and e.patient_id = p_patient_id
        and e.ciphertext_b64 is not null
        and e.storage_path is null
        and e.content_type = 'application/json'
        and e.is_current = true
    ) then
      return false;
    end if;
    -- Create or redact the profile in the same transaction as envelope
    -- registration. Language and account timestamps remain operational metadata.
    insert into public.patient_profiles (
      id, full_name, phone, date_of_birth, locality, profile_encrypted
    )
    values (
      p_patient_id, 'Encrypted profile', null, null, null, true
    )
    on conflict (id) do update
      set full_name = 'Encrypted profile',
          phone = null,
          date_of_birth = null,
          locality = null,
          profile_encrypted = true;
    return true;
  end if;

  if p_resource_type = 'carecore_ai_log' then
    if not exists (
      select 1 from public.medical_encryption_envelopes e
      where e.resource_type = 'carecore_ai_log'
        and e.resource_id = p_resource_id
        and e.patient_id = p_patient_id
        and e.ciphertext_b64 is not null
        and e.storage_path is null
        and e.content_type = 'application/json'
        and e.is_current = true
    ) then
      return false;
    end if;

    update public.carecore_ai_logs
    set user_prompt = '[encrypted]',
        ai_response = '[encrypted]',
        content_encrypted = true,
        metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
    where id = p_resource_id
      and patient_id = p_patient_id;

    return found;
  end if;

  return false;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid)
  to medlive_key_broker;

create or replace function public.delete_patient_health_record_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_table_name = 'patient_profiles' then
    delete from public.medical_encryption_envelopes
    where resource_type = 'patient_profile'
      and resource_id = old.id
      and patient_id = old.id;
  elsif tg_table_name = 'patient_health_records' then
    delete from public.medical_encryption_envelopes
    where resource_type in ('patient_health_record','patient_health_vault_metadata')
      and resource_id = old.id
      and patient_id = old.patient_id;
  end if;
  return old;
end;
$$;

revoke all on function public.delete_patient_health_record_envelope()
  from public, anon, authenticated;

drop trigger if exists patient_health_record_envelope_cleanup on public.patient_health_records;
create trigger patient_health_record_envelope_cleanup
  before delete on public.patient_health_records
  for each row execute function public.delete_patient_health_record_envelope();

drop trigger if exists patient_profile_envelope_cleanup on public.patient_profiles;
create trigger patient_profile_envelope_cleanup
  before delete on public.patient_profiles
  for each row execute function public.delete_patient_health_record_envelope();

notify pgrst, 'reload schema';
