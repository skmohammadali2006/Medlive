-- Apply ONLY to the Medlive Patient Supabase project.
-- Staged envelope-encryption storage. Existing plaintext data is deliberately
-- untouched until the new application version, KMS broker and migration
-- verification are deployed and tested.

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

-- Once profile_encrypted is true, identity and contact fields are represented
-- only by the encrypted Patient profile envelope.
alter table public.patient_profiles
  add column if not exists profile_encrypted boolean not null default false;

-- The older profile migration granted table-wide INSERT/UPDATE to authenticated.
-- Profile PII must now enter Postgres only through the security-definer finalizer
-- after the independent broker has registered its encrypted envelope. Keep reads
-- for the owner's marker row and permit only the non-sensitive language setting.
revoke insert, update on table public.patient_profiles from public, anon, authenticated;
revoke insert (full_name, phone, date_of_birth, locality, profile_encrypted)
  on table public.patient_profiles from public, anon, authenticated;
revoke update (full_name, phone, date_of_birth, locality, profile_encrypted)
  on table public.patient_profiles from public, anon, authenticated;
grant select on table public.patient_profiles to authenticated;
grant update (preferred_language) on table public.patient_profiles to authenticated;

alter table public.patient_health_records
  add column if not exists metadata_encrypted boolean not null default false,
  add column if not exists file_encrypted boolean not null default false;

alter table public.carecore_ai_logs
  add column if not exists content_encrypted boolean not null default false;

-- Patient records are read through the owner-scoped API and created/deleted by
-- the authenticated R2 service. Direct client writes must not bypass envelopes.
revoke insert, update on public.patient_health_records from public, anon, authenticated;
grant select, delete on public.patient_health_records to authenticated;

-- The restricted broker can migrate legacy file and metadata objects, but only
-- through these exact owner rows and only with marker/pointer columns exposed.
grant select (
  id, patient_id, record_type, title, storage_path, mime_type, recorded_on,
  created_at, metadata_encrypted, file_encrypted
) on public.patient_health_records to medlive_key_broker;
grant update (storage_path, metadata_encrypted, file_encrypted)
  on public.patient_health_records to medlive_key_broker;
drop policy if exists medlive_key_broker_patient_health_records_select on public.patient_health_records;
create policy medlive_key_broker_patient_health_records_select
  on public.patient_health_records for select to medlive_key_broker
  using (true);
drop policy if exists medlive_key_broker_patient_health_records_update on public.patient_health_records;
create policy medlive_key_broker_patient_health_records_update
  on public.patient_health_records for update to medlive_key_broker
  using (true) with check (true);

-- Only the original profile fields needed by the migration are visible to the
-- broker. It cannot read account credentials, consent evidence or auth metadata.
grant select (id, full_name, phone, date_of_birth, locality, profile_encrypted)
  on public.patient_profiles to medlive_key_broker;
grant update (profile_encrypted) on public.patient_profiles to medlive_key_broker;
drop policy if exists medlive_key_broker_patient_profile_select on public.patient_profiles;
create policy medlive_key_broker_patient_profile_select
  on public.patient_profiles for select to medlive_key_broker
  using (true);
drop policy if exists medlive_key_broker_patient_profile_update on public.patient_profiles;
create policy medlive_key_broker_patient_profile_update
  on public.patient_profiles for update to medlive_key_broker
  using (true) with check (true);

-- CareCore rows expose only the original prompt/response and the migration
-- completion marker. The broker cannot read other Patient account tables.
grant select (id, patient_id, user_prompt, ai_response, content_encrypted)
  on public.carecore_ai_logs to medlive_key_broker;
grant update (content_encrypted) on public.carecore_ai_logs to medlive_key_broker;
drop policy if exists medlive_key_broker_carecore_select on public.carecore_ai_logs;
create policy medlive_key_broker_carecore_select
  on public.carecore_ai_logs for select to medlive_key_broker
  using (true);
drop policy if exists medlive_key_broker_carecore_update on public.carecore_ai_logs;
create policy medlive_key_broker_carecore_update
  on public.carecore_ai_logs for update to medlive_key_broker
  using (true) with check (true);

create table if not exists public.medical_encryption_envelopes (
  id uuid primary key default gen_random_uuid(),
  resource_type text not null check (resource_type in (
    'patient_health_record',
    'patient_health_vault_metadata',
    'patient_profile',
    'carecore_ai_log'
  )),
  resource_id uuid not null,
  patient_id uuid not null references auth.users(id) on delete cascade,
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

create unique index if not exists medical_encryption_envelopes_current_uidx
  on public.medical_encryption_envelopes(resource_type, resource_id)
  where is_current;
create index if not exists medical_encryption_envelopes_patient_idx
  on public.medical_encryption_envelopes(patient_id, created_at desc);

-- Remove orphaned key envelopes when a patient deletes their Health Vault item.
create or replace function public.delete_patient_health_record_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  delete from public.medical_encryption_envelopes
  where resource_type in ('patient_health_record','patient_health_vault_metadata')
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$$;
drop trigger if exists patient_health_record_envelope_cleanup on public.patient_health_records;
create trigger patient_health_record_envelope_cleanup
  before delete on public.patient_health_records
  for each row execute function public.delete_patient_health_record_envelope();

alter table public.medical_encryption_envelopes enable row level security;
revoke all on public.medical_encryption_envelopes from public, anon, authenticated, service_role;
grant select, insert on public.medical_encryption_envelopes to medlive_key_broker;
grant update (is_current) on public.medical_encryption_envelopes to medlive_key_broker;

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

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

-- Broker authorization is deliberately patient-owner-only in this project.
-- Cross-project doctor access is authorised by the Doctor project's own
-- active-consultation function, never by a caller-supplied patient ID.
create or replace function public.medlive_authorize_medical_access(
  p_actor_id uuid,
  p_actor_role text,
  p_resource_type text,
  p_resource_id uuid,
  p_patient_id uuid,
  p_operation text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_actor_id is null
     or p_actor_role <> 'patient'
     or p_operation not in ('encrypt','decrypt')
     or p_resource_id is null
     or p_patient_id is distinct from p_actor_id then
    return false;
  end if;

  if p_resource_type in ('patient_health_record','patient_health_vault_metadata') then
    -- File bytes and descriptive metadata use separate envelope rows and
    -- separate DEKs, but share the same owner-scoped Health Vault record ID.
    if p_operation = 'encrypt' then
      if p_resource_type = 'patient_health_record' then
        -- The file key is needed before its metadata row exists.
        return p_patient_id = p_actor_id;
      end if;
      return exists (
        select 1 from public.patient_health_records r
        where r.id = p_resource_id and r.patient_id = p_actor_id
      );
    end if;
    return exists (
      select 1 from public.patient_health_records r
      where r.id = p_resource_id and r.patient_id = p_actor_id
    );
  elsif p_resource_type = 'patient_profile' then
    if p_resource_id <> p_actor_id then
      return false;
    end if;
    if p_operation = 'encrypt' then
      -- The broker creates the encrypted profile row after validating that the
      -- caller is encrypting only their own authenticated profile.
      return p_patient_id = p_actor_id;
    end if;
    return exists (
      select 1 from public.patient_profiles p
      where p.id = p_resource_id
        and p.id = p_actor_id
        and p.profile_encrypted = true
    );
  elsif p_resource_type = 'carecore_ai_log' then
    return exists (
      select 1 from public.carecore_ai_logs l
      where l.id = p_resource_id and l.patient_id = p_actor_id
    );
  end if;

  return false;
end;
$$;

revoke all on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text) to medlive_key_broker;

-- Persist CareCore interaction metadata without the prompt or model response.
-- The broker calls this only after inserting and validating the wrapped DEK.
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

  update public.carecore_ai_logs
  set user_prompt = '[encrypted]',
      ai_response = '[encrypted]',
      content_encrypted = true,
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('envelope_version', 1)
  where id = p_resource_id
    and patient_id = p_patient_id;

  return found;
end;
$medlive$;

revoke all on function public.medlive_finalize_medical_encryption(text,uuid,uuid) from public, anon, authenticated;
grant execute on function public.medlive_finalize_medical_encryption(text,uuid,uuid) to medlive_key_broker;


-- Remove a CareCore envelope if the owning history row is deleted. Keep audit history.
create or replace function public.delete_patient_carecore_envelope()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $cleanup$
begin
  delete from public.medical_encryption_envelopes
  where resource_type = 'carecore_ai_log'
    and resource_id = old.id
    and patient_id = old.patient_id;
  return old;
end;
$cleanup$;

revoke all on function public.delete_patient_carecore_envelope() from public, anon, authenticated;

drop trigger if exists patient_carecore_envelope_cleanup on public.carecore_ai_logs;
create trigger patient_carecore_envelope_cleanup
  before delete on public.carecore_ai_logs
  for each row execute function public.delete_patient_carecore_envelope();

notify pgrst, 'reload schema';
