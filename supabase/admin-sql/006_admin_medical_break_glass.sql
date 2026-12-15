-- Apply ONLY to the Medlive Admin Control Plane Supabase project.
-- Clinical administrator access is deny-by-default, resource-scoped, time-limited
-- and must be requested and approved by two different active administrators.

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

grant usage on schema public to medlive_key_broker;

-- Existing broad clinical read permission now requires two-person approval.
update public.admin_permissions
set requires_two_person_approval = true,
    requires_fresh_mfa = true,
    description = 'Unlock one approved patient medical resource with fresh MFA and a separate approval'
where permission_key = 'records.view_restricted';

insert into public.admin_permissions (
  permission_key, module_key, description,
  requires_two_person_approval, requires_fresh_mfa
) values
  ('records.access_request', 'medical_records', 'Request time-limited access to one exact medical resource', false, true),
  ('records.decrypt_approved', 'medical_records', 'Read one exact medical resource covered by an active two-person grant', false, true)
on conflict (permission_key) do update set
  module_key = excluded.module_key,
  description = excluded.description,
  requires_two_person_approval = excluded.requires_two_person_approval,
  requires_fresh_mfa = excluded.requires_fresh_mfa;

insert into public.admin_role_permissions (role_key, permission_key)
select role_key, permission_key
from public.admin_roles
cross join (values ('records.access_request'), ('records.decrypt_approved')) as p(permission_key)
where role_key in ('owner_root','clinical_admin')
on conflict do nothing;

create table if not exists public.admin_medical_access_grants (
  id uuid primary key default gen_random_uuid(),
  approval_request_id uuid not null unique references public.admin_approval_requests(id),
  requested_by uuid not null references public.admin_users(id),
  approved_by uuid not null references public.admin_users(id),
  patient_id uuid not null,
  resource_type text not null check (resource_type in (
    'patient_health_record','patient_health_vault_metadata','patient_profile','patient_health_vault_record','doctor_profile','doctor_signature','doctor_credential_metadata','doctor_credential_file','consultation_symptoms','clinical_note',
    'prescription','prescription_pdf','consultation_attachment','consultation_message',
    'transcript_segment','transcript_summary','carecore_ai_log'
  )),
  resource_id uuid not null,
  consultation_id uuid,
  reason text not null check (char_length(btrim(reason)) between 10 and 500),
  status text not null default 'active' check (status in ('active','revoked','expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by uuid references public.admin_users(id),
  check (requested_by <> approved_by),
  check (expires_at > created_at and expires_at <= created_at + interval '15 minutes'),
  check ((status = 'revoked' and revoked_at is not null) or status <> 'revoked')
);

-- Keep the resource allowlist current when this migration is rerun against
-- an Admin project that already has the break-glass grant table.
alter table public.admin_medical_access_grants
  drop constraint if exists admin_medical_access_grants_resource_type_check;
alter table public.admin_medical_access_grants
  add constraint admin_medical_access_grants_resource_type_check
  check (resource_type in (
    'patient_health_record','patient_health_vault_metadata','patient_profile','patient_health_vault_record','doctor_profile','doctor_signature','doctor_credential_metadata','doctor_credential_file',
    'consultation_symptoms','clinical_note','prescription','prescription_pdf','consultation_attachment','consultation_message',
    'transcript_segment','transcript_summary','carecore_ai_log'
  ));

create index if not exists admin_medical_access_grants_lookup_idx
  on public.admin_medical_access_grants(patient_id, resource_type, resource_id, expires_at desc);

alter table public.admin_medical_access_grants enable row level security;
revoke all on public.admin_medical_access_grants from public, anon, authenticated;
grant select, insert, update on public.admin_medical_access_grants to service_role;
grant select on public.admin_medical_access_grants to medlive_key_broker;

drop policy if exists admin_medical_access_grants_service_role on public.admin_medical_access_grants;
create policy admin_medical_access_grants_service_role
  on public.admin_medical_access_grants for all to service_role
  using (true) with check (true);
drop policy if exists admin_medical_access_grants_key_broker_read on public.admin_medical_access_grants;
create policy admin_medical_access_grants_key_broker_read
  on public.admin_medical_access_grants for select to medlive_key_broker
  using (true);

create table if not exists public.admin_medical_access_audit (
  id uuid primary key default gen_random_uuid(),
  grant_id uuid references public.admin_medical_access_grants(id),
  admin_user_id uuid,
  action text not null check (action in ('request','approve','read','decrypt','denied','revoke','expired')),
  patient_id uuid,
  resource_type text,
  resource_id uuid,
  reason text,
  request_id text,
  outcome text not null check (outcome in ('success','denied','failed')),
  created_at timestamptz not null default now()
);

create index if not exists admin_medical_access_audit_created_idx
  on public.admin_medical_access_audit(created_at desc);
alter table public.admin_medical_access_audit enable row level security;
revoke all on public.admin_medical_access_audit from public, anon, authenticated;
grant select, insert on public.admin_medical_access_audit to service_role;
grant insert on public.admin_medical_access_audit to medlive_key_broker;

drop policy if exists admin_medical_access_audit_service_select on public.admin_medical_access_audit;
create policy admin_medical_access_audit_service_select
  on public.admin_medical_access_audit for select to service_role
  using (true);
drop policy if exists admin_medical_access_audit_broker_insert on public.admin_medical_access_audit;
create policy admin_medical_access_audit_broker_insert
  on public.admin_medical_access_audit for insert to medlive_key_broker
  with check (true);

create or replace function public.prevent_admin_medical_audit_mutation()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'admin_medical_access_audit is append-only';
end;
$$;

drop trigger if exists admin_medical_access_audit_immutable on public.admin_medical_access_audit;
create trigger admin_medical_access_audit_immutable
  before update or delete on public.admin_medical_access_audit
  for each row execute function public.prevent_admin_medical_audit_mutation();

-- One-time, short-lived step-up challenge. The Admin API creates this
-- only after enforcing a fresh Cloudflare Access MFA assertion. The broker
-- consumes it atomically when it unwraps the DEK.
create table if not exists public.admin_medical_decrypt_challenges (
  id uuid primary key default gen_random_uuid(),
  grant_id uuid not null references public.admin_medical_access_grants(id) on delete cascade,
  admin_user_id uuid not null references public.admin_users(id),
  request_id text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  check (expires_at > created_at and expires_at <= created_at + interval '2 minutes')
);

create index if not exists admin_medical_decrypt_challenges_expiry_idx
  on public.admin_medical_decrypt_challenges(expires_at)
  where consumed_at is null;

alter table public.admin_medical_decrypt_challenges enable row level security;
revoke all on public.admin_medical_decrypt_challenges from public, anon, authenticated;
grant select, insert, update on public.admin_medical_decrypt_challenges to service_role;

drop policy if exists admin_medical_decrypt_challenges_service_role on public.admin_medical_decrypt_challenges;
create policy admin_medical_decrypt_challenges_service_role
  on public.admin_medical_decrypt_challenges for all to service_role
  using (true) with check (true);

create or replace function public.medlive_admin_consume_medical_decrypt_challenge(
  p_admin_user_id uuid,
  p_challenge_id uuid,
  p_patient_id uuid,
  p_resource_type text,
  p_resource_id uuid,
  p_consultation_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_grant_id uuid;
begin
  update public.admin_medical_decrypt_challenges c
  set consumed_at = now()
  from public.admin_medical_access_grants g
  join public.admin_approval_requests ar
    on ar.id = g.approval_request_id
   and ar.status = 'executed'
   and ar.action_key = 'records.view_restricted'
   and ar.requested_by = g.requested_by
   and ar.approved_by = g.approved_by
   and ar.target_id = g.resource_id::text
   and ar.target_project = case
     when g.resource_type in ('patient_health_record','patient_health_vault_record','patient_health_vault_metadata','carecore_ai_log','patient_profile') then 'patient'
     else 'doctor'
   end
  join public.admin_users requester
    on requester.id = g.requested_by
   and requester.status = 'active'
   and requester.role_key in ('clinical_admin','owner_root')
  join public.admin_users approver
    on approver.id = g.approved_by
   and approver.status = 'active'
  where c.grant_id = g.id
    and c.id = p_challenge_id
    and c.admin_user_id = p_admin_user_id
    and c.consumed_at is null
    and c.expires_at > now()
    and g.requested_by = p_admin_user_id
    and g.patient_id = p_patient_id
    and g.resource_type = p_resource_type
    and g.resource_id = p_resource_id
    and g.consultation_id is not distinct from p_consultation_id
    and g.status = 'active'
    and g.expires_at > now()
    and g.revoked_at is null
    and g.requested_by <> g.approved_by
    and (
      approver.role_key = 'owner_root'
      or exists (
        select 1 from public.admin_role_permissions rp
        where rp.role_key = approver.role_key
          and rp.permission_key in ('records.decrypt_approved', 'records.view_restricted')
      )
    )
  returning c.grant_id into v_grant_id;

  return v_grant_id;
end;
$$;

revoke all on function public.medlive_admin_consume_medical_decrypt_challenge(uuid,uuid,uuid,text,uuid,uuid) from public, anon, authenticated cascade;
grant execute on function public.medlive_admin_consume_medical_decrypt_challenge(uuid,uuid,uuid,text,uuid,uuid) to medlive_key_broker;

-- Return a grant only when the matching approval is executed, both admins are
-- active, neither identity is self-approved, and both have clinical authority.
create or replace function public.medlive_admin_has_medical_grant(
  p_admin_user_id uuid,
  p_patient_id uuid,
  p_resource_type text,
  p_resource_id uuid,
  p_consultation_id uuid
)
returns uuid
language sql
security definer
set search_path = public, pg_temp
as $$
  select g.id
  from public.admin_medical_access_grants g
  join public.admin_approval_requests ar
    on ar.id = g.approval_request_id
   and ar.status = 'executed'
   and ar.action_key = 'records.view_restricted'
   and ar.requested_by = g.requested_by
   and ar.approved_by = g.approved_by
   and ar.target_id = g.resource_id::text
   and ar.target_project = case
     when g.resource_type in ('patient_health_record','patient_health_vault_record','patient_health_vault_metadata','carecore_ai_log','patient_profile') then 'patient'
     else 'doctor'
   end
  join public.admin_users requester
    on requester.id = g.requested_by
   and requester.status = 'active'
   and requester.role_key in ('clinical_admin','owner_root')
  join public.admin_users approver
    on approver.id = g.approved_by
   and approver.status = 'active'
  where g.requested_by = p_admin_user_id
    and g.patient_id = p_patient_id
    and g.resource_type = p_resource_type
    and g.resource_id = p_resource_id
    and g.consultation_id is not distinct from p_consultation_id
    and g.status = 'active'
    and g.expires_at > now()
    and g.revoked_at is null
    and g.requested_by <> g.approved_by
    and (
      approver.role_key = 'owner_root'
      or exists (
        select 1 from public.admin_role_permissions rp
        where rp.role_key = approver.role_key
          and rp.permission_key in ('records.decrypt_approved', 'records.view_restricted')
      )
    )
  order by g.created_at desc
  limit 1;
$$;

revoke all on function public.medlive_admin_has_medical_grant(uuid,uuid,text,uuid,uuid) from public, anon, authenticated cascade;
grant execute on function public.medlive_admin_has_medical_grant(uuid,uuid,text,uuid,uuid) to medlive_key_broker, service_role;

-- Retain decrypt challenge rows briefly for operational investigation, then purge
-- expired/consumed one-time challenges. The access audit remains immutable.
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

do $$
begin
  if not exists (
    select 1 from cron.job
    where jobname = 'medlive-admin-medical-decrypt-challenge-retention'
  ) then
    perform cron.schedule(
      'medlive-admin-medical-decrypt-challenge-retention',
      '0 3 * * *',
      $job$delete from public.admin_medical_decrypt_challenges
        where expires_at < now() - interval '7 days'
           or consumed_at < now() - interval '7 days'$job$
    );
  end if;
end;
$$;

notify pgrst, 'reload schema';
