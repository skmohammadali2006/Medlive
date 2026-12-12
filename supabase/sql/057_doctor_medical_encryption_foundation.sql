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
$;

-- Reassert restricted role attributes on reruns. Deliberately preserve LOGIN
-- state because the staged deployment sets LOGIN and a unique password after
-- the migrations have been applied.
alter role medlive_key_broker
  nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

grant usage on schema public to medlive_key_broker;

alter table public.doctor_profiles
  add column if not exists profile_encrypted boolean not null default false,
  add column if not exists signature_encrypted boolean not null default false;

-- The restricted migration/verifier role may read only the profile ID and
-- signature pointer/marker needed to migrate Doctor-owned signature objects.
-- It cannot read Doctor names, phone numbers, registration data or biographies.
alter table public.doctor_profiles enable row level security;
grant select (
  id, phone, registration_number, registration_council,
  profile_encrypted, signature_storage_path, signature_encrypted
) on public.doctor_profiles to medlive_key_broker;
-- SELECT FOR UPDATE needs UPDATE privilege. Only non-sensitive marker columns
-- are granted, never the private profile fields or active signature pointer.
grant update (profile_encrypted, signature_encrypted)
  on public.doctor_profiles to medlive_key_broker;
drop policy if exists medlive_key_broker_doctor_signature_pointer on public.doctor_profiles;
create policy medlive_key_broker_doctor_signature_pointer
  on public.doctor_profiles for select to medlive_key_broker
  using (true);
drop policy if exists medlive_key_broker_doctor_profile_migration_update on public.doctor_profiles;
create policy medlive_key_broker_doctor_profile_migration_update
  on public.doctor_profiles for update to medlive_key_broker
  using (true) with check (true);

alter table public.doctor_credentials
  add column if not exists metadata_encrypted boolean not null default false,
  add column if not exists file_encrypted boolean not null default false;

-- 048_live_location_call_logging.sql must be applied before this staged migration.
-- Location snapshots stay marked as legacy until their exact-resource encryption
-- and retention path is deployed. The markers prevent a false clean inventory.
alter table public.consultation_requests
  add column if not exists live_location_encrypted boolean not null default false;

alter table public.audio_call_sessions
  add column if not exists location_encrypted boolean not null default false;

alter table public.consultation_location_logs
  add column if not exists location_encrypted boolean not null default false;

alter table public.consultation_location_logs
  alter column latitude drop not null,
  alter column longitude drop not null;

-- Client-visible location history is limited to event metadata. Existing precise
-- coordinate columns remain inaccessible to authenticated Patient/Doctor roles.
revoke all on public.consultation_location_logs from public, anon, authenticated;
revoke select (latitude, longitude, accuracy_meters, locality, location_encrypted)
  on public.consultation_location_logs from public, anon, authenticated;
grant select (
  id, consultation_id, audio_call_session_id, participant_id,
  participant_role, event_stage, captured_at
) on public.consultation_location_logs to authenticated;

-- Narrow broker-only reads for staged legacy migration. These policies expose
-- only fields required by the migration runner and do not grant client access.
alter table public.doctor_credentials enable row level security;
grant select (
  id, doctor_id, credential_type, title, metadata_encrypted,
  storage_path, file_encrypted
) on public.doctor_credentials to medlive_key_broker;
grant update (metadata_encrypted, file_encrypted)
  on public.doctor_credentials to medlive_key_broker;
drop policy if exists medlive_key_broker_doctor_credential_file on public.doctor_credentials;
create policy medlive_key_broker_doctor_credential_file
  on public.doctor_credentials for select to medlive_key_broker
  using (true);
drop policy if exists medlive_key_broker_doctor_credential_migration_update on public.doctor_credentials;
create policy medlive_key_broker_doctor_credential_migration_update
  on public.doctor_credentials for update to medlive_key_broker
  using (true) with check (true);

alter table public.consultation_requests enable row level security;
grant select (
  id, patient_id, doctor_id, patient_display_name, patient_locality,
  patient_live_latitude, patient_live_longitude, patient_live_accuracy_m,
  patient_location_updated_at, doctor_live_latitude, doctor_live_longitude,
  doctor_live_accuracy_m, doctor_location_updated_at, live_location_encrypted
) on public.consultation_requests to medlive_key_broker;
grant update (live_location_encrypted)
  on public.consultation_requests to medlive_key_broker;
drop policy if exists medlive_key_broker_consultation_location_state on public.consultation_requests;
create policy medlive_key_broker_consultation_location_state
  on public.consultation_requests for select to medlive_key_broker
  using (true);
drop policy if exists medlive_key_broker_consultation_location_state_update on public.consultation_requests;
create policy medlive_key_broker_consultation_location_state_update
  on public.consultation_requests for update to medlive_key_broker
  using (true) with check (true);

alter table public.audio_call_sessions enable row level security;
grant select (
  id, consultation_id, patient_id, doctor_id,
  patient_start_latitude, patient_start_longitude,
  doctor_start_latitude, doctor_start_longitude, location_encrypted
) on public.audio_call_sessions to medlive_key_broker;
grant update (location_encrypted)
  on public.audio_call_sessions to medlive_key_broker;
drop policy if exists medlive_key_broker_audio_call_location_state on public.audio_call_sessions;
create policy medlive_key_broker_audio_call_location_state
  on public.audio_call_sessions for select to medlive_key_broker
  using (true);
drop policy if exists medlive_key_broker_audio_call_location_state_update on public.audio_call_sessions;
create policy medlive_key_broker_audio_call_location_state_update
  on public.audio_call_sessions for update to medlive_key_broker
  using (true) with check (true);

grant select (
  id, consultation_id, audio_call_session_id, participant_id, participant_role,
  event_stage, latitude, longitude, accuracy_meters, locality, captured_at, location_encrypted
) on public.consultation_location_logs to medlive_key_broker;
grant update (location_encrypted)
  on public.consultation_location_logs to medlive_key_broker;
drop policy if exists medlive_key_broker_consultation_location_log on public.consultation_location_logs;
create policy medlive_key_broker_consultation_location_log
  on public.consultation_location_logs for select to medlive_key_broker
  using (true);
drop policy if exists medlive_key_broker_consultation_location_log_update on public.consultation_location_logs;
create policy medlive_key_broker_consultation_location_log_update
  on public.consultation_location_logs for update to medlive_key_broker
  using (true) with check (true);

-- Exact GPS is used only for the matching operation. The match table is RLS
-- protected and service-role-only. Purge expired points on a schedule when
-- pg_cron is enabled, and from dispatch as an opportunistic fallback.
create or replace function public.purge_expired_consultation_match_locations()
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $
declare
  v_deleted bigint;
begin
  delete from public.consultation_match_locations
  where expires_at <= now();
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$;

revoke all on function public.purge_expired_consultation_match_locations() from public, anon, authenticated;
grant execute on function public.purge_expired_consultation_match_locations() to service_role;

do $schedule$
declare
  v_job_id bigint;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    for v_job_id in execute
      'select jobid from cron.job where jobname = $1'
      using 'medlive-location-match-cleanup'
    loop
      execute 'select cron.unschedule($1)' using v_job_id;
    end loop;

    execute
      'select cron.schedule($1, $2, $3)'
      using
        'medlive-location-match-cleanup',
        '*/5 * * * *',
        'select public.purge_expired_consultation_match_locations();';
  end if;
end;
$schedule$;

-- The broker envelope table also stores Doctor-owned self-profile envelopes.
-- Clinical resources continue to require their exact consultation and patient.
create table if not exists public.medical_encryption_envelopes (
  id uuid primary key default gen_random_uuid(),
  resource_type text not null check (resource_type in (
    'patient_health_vault_record',
    'doctor_profile',
    'consultation_symptoms',
    'clinical_note',
    'prescription',
    'prescription_pdf',
    'consultation_message',
    'consultation_attachment',
    'transcript_segment',
    'transcript_summary'
  )),
  resource_id uuid not null,
  consultation_id uuid not null references public.consultation_requests(id) on delete cascade,
  patient_id uuid not null,
  doctor_id uuid,
  envelope_version smallint not null default 1 check (envelope_version = 1),
  algorithm text not null default 'AES-256-GCM' check (algorithm = 'AES-256-GCM'),
  kms_key_id text not null check (char_length(kms_key_id) between 1 and 512),
  wrapped_dek_b64 text not null check (char_length(wrapped_dek_b64) between 1 and 8192),
  nonce_b64 text not null check (char_length(nonce_b64) between 16 and 64),
  ciphertext_b64 text,
  storage_path text,
  ciphertext_sha256 text check (ciphertext_sha256 is null or ciphertext_sha256 ~ '^[a-f0-9]{64}$'),
  content_type text,
  is_current boolean not null default true,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  check (
    (ciphertext_b64 is not null and storage_path is null)
    or (ciphertext_b64 is null and storage_path is not null)
  )
);

alter table public.medical_encryption_envelopes
  alter column consultation_id drop not null;

-- Refresh the resource allowlist if an earlier draft of this staged migration
-- created the table before all encrypted resource types were added.
alter table public.medical_encryption_envelopes
  drop constraint if exists medical_encryption_envelopes_resource_type_check;
alter table public.medical_encryption_envelopes
  add constraint medical_encryption_envelopes_resource_type_check
  check (resource_type in (
    'patient_health_vault_record','doctor_profile','doctor_credential_metadata','doctor_credential_file','doctor_signature',
    'consultation_location','consultation_location_state','audio_call_location_state',
    'consultation_symptoms','clinical_note','prescription','prescription_pdf',
    'consultation_message','consultation_attachment','transcript_segment','transcript_summary'
  ));

create unique index if not exists medical_encryption_envelopes_current_uidx
  on public.medical_encryption_envelopes(resource_type, resource_id)
  where is_current;
create index if not exists medical_encryption_envelopes_consultation_idx
  on public.medical_encryption_envelopes(consultation_id, created_at desc);

alter table public.medical_encryption_envelopes enable row level security;
revoke all on public.medical_encryption_envelopes from public, anon, authenticated, service_role;
grant select, insert on public.medical_encryption_envelopes to medlive_key_broker;
grant update (is_current) on public.medical_encryption_envelopes to medlive_key_broker;

-- All Patient/Doctor message writes must pass through consultation-chat or the
-- scoped R2 upload function. Those Edge Functions authenticate the participant,
-- enforce the encryption rollout gate, and insert via service_role. Direct REST
-- inserts would bypass that validation and could store plaintext clinical chat.
revoke insert, update on public.consultation_messages from public, anon, authenticated;
revoke insert (consultation_id, sender_id, message_type, body, storage_path)
  on table public.consultation_messages from public, anon, authenticated;
revoke update (message_type, body, storage_path)
  on table public.consultation_messages from public, anon, authenticated;
grant select on public.consultation_messages to authenticated;

-- Keep only operational/public Doctor profile fields directly writable.
-- Phone and professional registration identifiers are stored in the private
-- doctor_profile envelope and cleared by the broker finalizer.
revoke insert, update on public.doctor_profiles from public, anon, authenticated;
revoke insert (phone, registration_number, registration_council, profile_encrypted)
  on public.doctor_profiles from public, anon, authenticated;
revoke update (phone, registration_number, registration_council, profile_encrypted)
  on public.doctor_profiles from public, anon, authenticated;
revoke insert on public.doctor_credentials from public, anon, authenticated;
revoke insert (doctor_id, credential_type, title, storage_path)
  on public.doctor_credentials from public, anon, authenticated;
grant select on public.doctor_credentials to authenticated;
grant select on public.doctor_profiles to authenticated;
grant insert (id, full_name, bio, years_experience, max_concurrent_consultations)
  on public.doctor_profiles to authenticated;
grant update (full_name, bio, years_experience, is_accepting_requests, max_concurrent_consultations)
  on public.doctor_profiles to authenticated;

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
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and (ciphertext_sha256 is null or char_length(ciphertext_sha256) = 64)
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
    (verification_status = 'verified' and failure_code is null)
    or (verification_status = 'failed' and failure_code is not null)
  )
);

create index if not exists medical_encryption_verification_resource_idx
  on public.medical_encryption_verification_results(resource_type, resource_id, verified_at desc);

create index if not exists medical_encryption_verification_status_idx
  on public.medical_encryption_verification_results(verification_status, verified_at desc);

alter table public.medical_encryption_verification_results enable row level security;
revoke all on public.medical_encryption_verification_results from public, anon, authenticated, service_role;
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and char_length(ciphertext_sha256) = 64
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and (ciphertext_sha256 is null or char_length(ciphertext_sha256) = 64)
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
    (verification_status = 'verified' and failure_code is null)
    or (verification_status = 'failed' and failure_code is not null)
  )
);

create index if not exists medical_encryption_verification_resource_idx
  on public.medical_encryption_verification_results(resource_type, resource_id, verified_at desc);

create index if not exists medical_encryption_verification_status_idx
  on public.medical_encryption_verification_results(verification_status, verified_at desc);

alter table public.medical_encryption_verification_results enable row level security;
revoke all on public.medical_encryption_verification_results from public, anon, authenticated, service_role;
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and char_length(ciphertext_sha256) = 64
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and (ciphertext_sha256 is null or char_length(ciphertext_sha256) = 64)
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
    (verification_status = 'verified' and failure_code is null)
    or (verification_status = 'failed' and failure_code is not null)
  )
);

create index if not exists medical_encryption_verification_resource_idx
  on public.medical_encryption_verification_results(resource_type, resource_id, verified_at desc);

create index if not exists medical_encryption_verification_status_idx
  on public.medical_encryption_verification_results(verification_status, verified_at desc);

alter table public.medical_encryption_verification_results enable row level security;
revoke all on public.medical_encryption_verification_results from public, anon, authenticated, service_role;
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and char_length(ciphertext_sha256) = 64
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and (ciphertext_sha256 is null or char_length(ciphertext_sha256) = 64)
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
    (verification_status = 'verified' and failure_code is null)
    or (verification_status = 'failed' and failure_code is not null)
  )
);

create index if not exists medical_encryption_verification_resource_idx
  on public.medical_encryption_verification_results(resource_type, resource_id, verified_at desc);

create index if not exists medical_encryption_verification_status_idx
  on public.medical_encryption_verification_results(verification_status, verified_at desc);

alter table public.medical_encryption_verification_results enable row level security;
revoke all on public.medical_encryption_verification_results from public, anon, authenticated, service_role;
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and char_length(ciphertext_sha256) = 64
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and (ciphertext_sha256 is null or char_length(ciphertext_sha256) = 64)
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
    (verification_status = 'verified' and failure_code is null)
    or (verification_status = 'failed' and failure_code is not null)
  )
);

create index if not exists medical_encryption_verification_resource_idx
  on public.medical_encryption_verification_results(resource_type, resource_id, verified_at desc);

create index if not exists medical_encryption_verification_status_idx
  on public.medical_encryption_verification_results(verification_status, verified_at desc);

alter table public.medical_encryption_verification_results enable row level security;
revoke all on public.medical_encryption_verification_results from public, anon, authenticated, service_role;
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and char_length(ciphertext_sha256) = 64
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and (ciphertext_sha256 is null or char_length(ciphertext_sha256) = 64)
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
    (verification_status = 'verified' and failure_code is null)
    or (verification_status = 'failed' and failure_code is not null)
  )
);

create index if not exists medical_encryption_verification_resource_idx
  on public.medical_encryption_verification_results(resource_type, resource_id, verified_at desc);

create index if not exists medical_encryption_verification_status_idx
  on public.medical_encryption_verification_results(verification_status, verified_at desc);

alter table public.medical_encryption_verification_results enable row level security;
revoke all on public.medical_encryption_verification_results from public, anon, authenticated, service_role;
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and char_length(ciphertext_sha256) = 64
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and (ciphertext_sha256 is null or char_length(ciphertext_sha256) = 64)
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
    (verification_status = 'verified' and failure_code is null)
    or (verification_status = 'failed' and failure_code is not null)
  )
);

create index if not exists medical_encryption_verification_resource_idx
  on public.medical_encryption_verification_results(resource_type, resource_id, verified_at desc);

create index if not exists medical_encryption_verification_status_idx
  on public.medical_encryption_verification_results(verification_status, verified_at desc);

alter table public.medical_encryption_verification_results enable row level security;
revoke all on public.medical_encryption_verification_results from public, anon, authenticated, service_role;
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and char_length(ciphertext_sha256) = 64
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and (ciphertext_sha256 is null or char_length(ciphertext_sha256) = 64)
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
    (verification_status = 'verified' and failure_code is null)
    or (verification_status = 'failed' and failure_code is not null)
  )
);

create index if not exists medical_encryption_verification_resource_idx
  on public.medical_encryption_verification_results(resource_type, resource_id, verified_at desc);

create index if not exists medical_encryption_verification_status_idx
  on public.medical_encryption_verification_results(verification_status, verified_at desc);

alter table public.medical_encryption_verification_results enable row level security;
revoke all on public.medical_encryption_verification_results from public, anon, authenticated, service_role;
grant select, insert on public.medical_encryption_verification_results to medlive_key_broker;

drop policy if exists medlive_key_broker_verification_select on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_select
  on public.medical_encryption_verification_results for select to medlive_key_broker
  using (true);

drop policy if exists medlive_key_broker_verification_insert on public.medical_encryption_verification_results;
create policy medlive_key_broker_verification_insert
  on public.medical_encryption_verification_results for insert to medlive_key_broker
  with check (
    resource_id is not null
    and patient_id is not null
    and char_length(ciphertext_sha256) = 64
  );

create or replace function public.prevent_medical_verification_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_encryption_verification_results is append-only';
end;
$$;

drop trigger if exists medical_encryption_verification_immutable on public.medical_encryption_verification_results;
create trigger medical_encryption_verification_immutable
  before update or delete on public.medical_encryption_verification_results
  for each row execute function public.prevent_medical_verification_mutation();

create table if not exists public.medical_data_access_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  actor_role text not null check (actor_role in ('patient','doctor','admin','system')),
  action text not null check (action in (
    'data_key_generate','envelope_register','data_key_unwrap',
    'ciphertext_read','migration_verify','access_denied','key_rotation'
  )),
  resource_type text not null,
  resource_id uuid,
  consultation_id uuid,
  purpose text not null check (char_length(btrim(purpose)) between 5 and 500),
  approval_id uuid,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists medical_data_access_audit_created_idx
  on public.medical_data_access_audit(created_at desc);
create index if not exists medical_data_access_audit_resource_idx
  on public.medical_data_access_audit(resource_type, resource_id, created_at desc);

alter table public.medical_data_access_audit enable row level security;
revoke all on public.medical_data_access_audit from public, anon, authenticated, service_role;
grant insert on public.medical_data_access_audit to medlive_key_broker;

drop policy if exists medlive_key_broker_audit_insert on public.medical_data_access_audit;
create policy medlive_key_broker_audit_insert
  on public.medical_data_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_medical_data_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'medical_data_access_audit is append-only';
end;
$$;

drop trigger if exists medical_data_access_audit_immutable on public.medical_data_access_audit;
create trigger medical_data_access_audit_immutable
  before update or delete on public.medical_data_access_audit
  for each row execute function public.prevent_medical_data_audit_mutation();

-- Used by the independent key broker after it verifies the token with the
-- originating Supabase Auth server. Doctors only get patient vault data during
-- their exact connected consultation. Patients retain access to their own data.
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
    return p_actor_role = 'doctor'
      and p_actor_id = p_patient_id
      and (
        (p_resource_type in ('doctor_profile','doctor_signature')
          and p_resource_id = p_actor_id
          and exists (select 1 from public.doctor_profiles p where p.id = p_actor_id))
        or
        (p_resource_type in ('doctor_credential_metadata','doctor_credential_file')
          and exists (
            select 1 from public.doctor_credentials c
            where c.id = p_resource_id and c.doctor_id = p_actor_id
          ))
      );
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
      where v.id = p_resource_id and v.patient_id = v_consultation.patient_id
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
  elsif p_resource_type in ('prescription','prescription_pdf') then
    return exists (
      select 1 from public.prescriptions p
      where p.id = p_resource_id
        and p.consultation_id = p_consultation_id
        and (
          (p_actor_role = 'doctor' and p.doctor_id = p_actor_id)
          or (p_operation = 'decrypt' and p_actor_role = 'patient' and p.status = 'signed')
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
        and m.storage_path is not null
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

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text) to medlive_key_broker;

-- Authenticated Doctor clients may create a metadata-only clinical note shell.
-- Narrative fields must enter the database only as encrypted envelopes registered
-- through the independent broker. This overrides the older migration's broad
-- insert/update column grants.
revoke insert, update on public.clinical_notes from public, anon, authenticated;
-- PostgreSQL table-level REVOKE does not remove the column-level grants made
-- by the earlier 009 migration. Revoke those narrative column grants explicitly.
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

-- Prescription rows are metadata shells. Diagnosis, medicines, instructions and
-- follow-up date are persisted only inside the encrypted envelope.
revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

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
