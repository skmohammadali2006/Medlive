-- Apply ONLY to the 3rd dedicated Supabase project: Medlive Admin Control Plane.
-- This project stores admin identities, RBAC roles/permissions, two-person approval workflows,
-- immutable audit logs, remote app config versions, AI prompt versions, Walk&Earn config/risk flags,
-- notification campaigns, moderation reports, support tickets, and security/incident events.
-- Browser clients NEVER query this project directly; all access goes through the Cloudflare Worker Admin API.

create extension if not exists pgcrypto;

-- 1) Roles & granular permissions (default-deny everywhere)
create table if not exists public.admin_roles (
  role_key text primary key check (role_key ~ '^[a-z][a-z0-9_]{1,40}$'),
  display_name text not null,
  description text not null,
  is_privileged boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.admin_permissions (
  permission_key text primary key check (permission_key ~ '^[a-z][a-z0-9_.]{2,64}$'),
  module_key text not null,
  description text not null,
  requires_two_person_approval boolean not null default false,
  requires_fresh_mfa boolean not null default false
);

create table if not exists public.admin_role_permissions (
  role_key text not null references public.admin_roles(role_key) on delete cascade,
  permission_key text not null references public.admin_permissions(permission_key) on delete cascade,
  primary key (role_key, permission_key)
);

-- 2) Invited team accounts (no public registration)
create table if not exists public.admin_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (position('@' in email) > 1),
  full_name text not null check (char_length(btrim(full_name)) between 2 and 120),
  role_key text not null references public.admin_roles(role_key),
  status text not null default 'invited' check (status in ('invited', 'active', 'suspended', 'revoked')),
  invited_by uuid references public.admin_users(id) on delete set null,
  cf_access_sub text unique,
  passkey_enrolled boolean not null default false,
  mfa_enforced boolean not null default true,
  allowed_ips text[] not null default '{}',
  access_expires_at timestamptz,
  session_revoked_at timestamptz,
  last_login_at timestamptz,
  last_mfa_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_user_permission_overrides (
  admin_user_id uuid not null references public.admin_users(id) on delete cascade,
  permission_key text not null references public.admin_permissions(permission_key) on delete cascade,
  effect text not null check (effect in ('allow', 'deny')),
  reason text not null check (char_length(btrim(reason)) >= 3),
  granted_by uuid references public.admin_users(id) on delete set null,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (admin_user_id, permission_key)
);

create table if not exists public.admin_invitations (
  id uuid primary key default gen_random_uuid(),
  email text not null check (position('@' in email) > 1),
  full_name text not null,
  role_key text not null references public.admin_roles(role_key),
  token_hash text not null unique,
  invited_by uuid references public.admin_users(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'revoked', 'expired')),
  expires_at timestamptz not null default (now() + interval '48 hours'),
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.admin_sessions (
  id uuid primary key default gen_random_uuid(),
  admin_user_id uuid not null references public.admin_users(id) on delete cascade,
  cf_access_jwt_id text,
  device_label text,
  auth_method text not null default 'passkey_webauthn',
  ip_address text,
  mfa_verified_at timestamptz,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

-- 3) Two-person approval queue (first requester CANNOT approve own request)
create table if not exists public.admin_approval_requests (
  id uuid primary key default gen_random_uuid(),
  action_key text not null,
  target_project text not null check (target_project in ('patient', 'doctor', 'admin', 'cloudflare')),
  target_id text not null,
  summary text not null,
  reason text not null check (char_length(btrim(reason)) >= 5),
  payload jsonb not null default '{}'::jsonb,
  previous_state jsonb,
  requested_by uuid not null references public.admin_users(id),
  approved_by uuid references public.admin_users(id),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'executed', 'failed', 'expired')),
  decision_note text,
  execution_result jsonb,
  expires_at timestamptz not null default (now() + interval '24 hours'),
  decided_at timestamptz,
  executed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint admin_approval_no_self_approve check (approved_by is null or approved_by <> requested_by)
);

-- 4) Immutable audit logs (append-only; UPDATE & DELETE blocked by database trigger)
create table if not exists public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  admin_user_id uuid references public.admin_users(id) on delete set null,
  admin_email text not null,
  admin_role text not null,
  action text not null,
  module_key text not null,
  target_project text check (target_project in ('patient', 'doctor', 'admin', 'cloudflare', 'system')),
  target_id text,
  previous_value jsonb,
  new_value jsonb,
  reason text,
  approval_id uuid references public.admin_approval_requests(id) on delete set null,
  ip_address text,
  result text not null check (result in ('success', 'denied', 'failed', 'queued_approval')),
  error_detail text,
  created_at timestamptz not null default now()
);

create index if not exists admin_audit_logs_created_idx on public.admin_audit_logs(created_at desc);
create index if not exists admin_audit_logs_module_idx on public.admin_audit_logs(module_key, created_at desc);
create index if not exists admin_audit_logs_target_idx on public.admin_audit_logs(target_id, created_at desc);

create or replace function public.prevent_admin_audit_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'admin_audit_logs is strictly append-only and cannot be modified or deleted';
end;
$$;

drop trigger if exists admin_audit_logs_immutable on public.admin_audit_logs;
create trigger admin_audit_logs_immutable
  before update or delete on public.admin_audit_logs
  for each row execute function public.prevent_admin_audit_mutation();

-- 5) Versioned Remote App Configuration & Rollback History
create table if not exists public.admin_app_configs (
  id uuid primary key default gen_random_uuid(),
  app_target text not null check (app_target in ('medlive_patient', 'medlive_doctor')),
  version_num integer not null,
  config jsonb not null,
  effective_at timestamptz not null default now(),
  is_active boolean not null default false,
  change_summary text not null,
  approval_id uuid references public.admin_approval_requests(id),
  created_by uuid references public.admin_users(id),
  created_at timestamptz not null default now(),
  unique (app_target, version_num)
);

-- 6) CareCore AI prompt/model governance & safety incident review
create table if not exists public.admin_ai_prompt_versions (
  id uuid primary key default gen_random_uuid(),
  version_num integer not null unique,
  model_name text not null,
  system_prompt text not null,
  rate_limit_per_hour integer not null default 30,
  is_paused boolean not null default false,
  is_active boolean not null default false,
  eval_score numeric(5,2),
  change_note text not null,
  approval_id uuid references public.admin_approval_requests(id),
  created_by uuid references public.admin_users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.admin_ai_safety_reviews (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null,
  ai_log_id uuid not null unique,
  severity text not null check (severity in ('low', 'medium', 'high', 'critical')),
  flag_reason text not null,
  review_status text not null default 'open' check (review_status in ('open', 'reviewed', 'escalated', 'resolved')),
  reviewer_id uuid references public.admin_users(id),
  reviewer_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 7) Walk & Earn governance & anti-abuse risk queue
create table if not exists public.admin_walk_reward_configs (
  id uuid primary key default gen_random_uuid(),
  version_num integer not null unique,
  coins_per_1000_steps integer not null default 20 check (coins_per_1000_steps between 1 and 500),
  paise_per_coin integer not null default 10 check (paise_per_coin between 1 and 500),
  daily_step_cap integer not null default 30000 check (daily_step_cap between 5000 and 100000),
  min_wallet_redeem_coins integer not null default 50,
  min_payout_withdraw_coins integer not null default 200,
  is_campaign_paused boolean not null default false,
  is_active boolean not null default false,
  effective_at timestamptz not null default now(),
  change_reason text not null,
  approval_id uuid references public.admin_approval_requests(id),
  created_by uuid references public.admin_users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.admin_walk_risk_flags (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null,
  activity_date date not null,
  steps_reported integer not null,
  flag_type text not null check (flag_type in ('step_spike', 'repeated_manual_sync', 'duplicate_redemption', 'device_anomaly')),
  status text not null default 'open' check (status in ('open', 'cleared', 'frozen')),
  investigated_by uuid references public.admin_users(id),
  note text,
  created_at timestamptz not null default now()
);

-- 8) Communication campaigns, moderation, support & incidents
create table if not exists public.admin_notification_campaigns (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null,
  audience text not null check (audience in ('all_patients', 'all_doctors', 'single_patient', 'single_doctor', 'emergency_broadcast')),
  target_user_id uuid,
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'sent', 'failed', 'cancelled')),
  scheduled_for timestamptz,
  sent_count integer not null default 0,
  failed_count integer not null default 0,
  created_by uuid references public.admin_users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.admin_moderation_reports (
  id uuid primary key default gen_random_uuid(),
  source_project text not null check (source_project in ('patient', 'doctor')),
  target_user_id uuid not null,
  target_role text not null check (target_role in ('patient', 'doctor')),
  consultation_id uuid,
  report_type text not null check (report_type in ('chat_abuse', 'spam', 'community_qa', 'fraud', 'other')),
  description text not null,
  status text not null default 'open' check (status in ('open', 'under_review', 'warned', 'blocked', 'dismissed')),
  handled_by uuid references public.admin_users(id),
  resolution_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_support_case_notes (
  id uuid primary key default gen_random_uuid(),
  source_project text not null check (source_project in ('patient', 'doctor')),
  support_request_id uuid not null,
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'critical')),
  assigned_to uuid references public.admin_users(id),
  linked_consultation_id uuid,
  internal_note text not null,
  escalation_status text not null default 'none' check (escalation_status in ('none', 'operations', 'finance', 'clinical', 'security')),
  created_by uuid references public.admin_users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.admin_incidents (
  id uuid primary key default gen_random_uuid(),
  severity text not null check (severity in ('info', 'warning', 'critical')),
  component text not null,
  title text not null,
  detail text not null,
  status text not null default 'open' check (status in ('open', 'acknowledged', 'resolved')),
  acknowledged_by uuid references public.admin_users(id),
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.admin_account_restrictions (
  target_project text not null check (target_project in ('patient', 'doctor')),
  user_id uuid not null,
  status text not null default 'active' check (status in ('active', 'restricted', 'suspended')),
  reason text not null,
  updated_by uuid references public.admin_users(id),
  updated_at timestamptz not null default now(),
  primary key (target_project, user_id)
);

-- Strictly enable RLS & revoke direct anon/authenticated access across ALL admin tables.
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'admin_roles', 'admin_permissions', 'admin_role_permissions',
    'admin_users', 'admin_user_permission_overrides', 'admin_invitations', 'admin_sessions',
    'admin_approval_requests', 'admin_audit_logs', 'admin_app_configs',
    'admin_ai_prompt_versions', 'admin_ai_safety_reviews',
    'admin_walk_reward_configs', 'admin_walk_risk_flags',
    'admin_notification_campaigns', 'admin_moderation_reports',
    'admin_support_case_notes', 'admin_incidents', 'admin_account_restrictions'
  ]
  loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on table public.%I from anon, authenticated', tbl);
    execute format('grant all on table public.%I to service_role', tbl);
  end loop;
end $$;

notify pgrst, 'reload schema';
