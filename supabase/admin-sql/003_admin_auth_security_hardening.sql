-- Admin authentication and session hardening.
-- Additive only. The browser never receives service-role access and all admin tables
-- remain service-role-only with RLS enabled.

-- A Cloudflare Access JWT ID identifies one protected browser/device session.
-- The partial unique index allows multiple legacy NULL values while preventing
-- duplicate records when parallel API requests first register a session.
create unique index if not exists admin_sessions_cf_jwt_id_uidx
  on public.admin_sessions (cf_access_jwt_id)
  where cf_access_jwt_id is not null;

create index if not exists admin_sessions_user_expiry_idx
  on public.admin_sessions (admin_user_id, expires_at desc);

-- Index every foreign-key column that was missing a covering leading index.
create index if not exists admin_account_restrictions_updated_by_idx
  on public.admin_account_restrictions (updated_by);

create index if not exists admin_ai_prompt_versions_approval_id_idx
  on public.admin_ai_prompt_versions (approval_id);
create index if not exists admin_ai_prompt_versions_created_by_idx
  on public.admin_ai_prompt_versions (created_by);

create index if not exists admin_ai_safety_reviews_reviewer_id_idx
  on public.admin_ai_safety_reviews (reviewer_id);

create index if not exists admin_app_configs_approval_id_idx
  on public.admin_app_configs (approval_id);
create index if not exists admin_app_configs_created_by_idx
  on public.admin_app_configs (created_by);

create index if not exists admin_approval_requests_approved_by_idx
  on public.admin_approval_requests (approved_by);
create index if not exists admin_approval_requests_requested_by_idx
  on public.admin_approval_requests (requested_by);

create index if not exists admin_audit_logs_admin_user_id_idx
  on public.admin_audit_logs (admin_user_id);
create index if not exists admin_audit_logs_approval_id_idx
  on public.admin_audit_logs (approval_id);

create index if not exists admin_incidents_acknowledged_by_idx
  on public.admin_incidents (acknowledged_by);

create index if not exists admin_invitations_invited_by_idx
  on public.admin_invitations (invited_by);
create index if not exists admin_invitations_role_key_idx
  on public.admin_invitations (role_key);

create index if not exists admin_moderation_reports_handled_by_idx
  on public.admin_moderation_reports (handled_by);

create index if not exists admin_notification_campaigns_created_by_idx
  on public.admin_notification_campaigns (created_by);

create index if not exists admin_role_permissions_permission_key_idx
  on public.admin_role_permissions (permission_key);

create index if not exists admin_sessions_admin_user_id_idx
  on public.admin_sessions (admin_user_id);

create index if not exists admin_support_case_notes_assigned_to_idx
  on public.admin_support_case_notes (assigned_to);
create index if not exists admin_support_case_notes_created_by_idx
  on public.admin_support_case_notes (created_by);

create index if not exists admin_user_permission_overrides_granted_by_idx
  on public.admin_user_permission_overrides (granted_by);
create index if not exists admin_user_permission_overrides_permission_key_idx
  on public.admin_user_permission_overrides (permission_key);

create index if not exists admin_users_invited_by_idx
  on public.admin_users (invited_by);
create index if not exists admin_users_role_key_idx
  on public.admin_users (role_key);

create index if not exists admin_walk_reward_configs_approval_id_idx
  on public.admin_walk_reward_configs (approval_id);
create index if not exists admin_walk_reward_configs_created_by_idx
  on public.admin_walk_reward_configs (created_by);

create index if not exists admin_walk_risk_flags_investigated_by_idx
  on public.admin_walk_risk_flags (investigated_by);

-- The immutable audit trigger does not need a mutable schema lookup path.
alter function public.prevent_admin_audit_mutation()
  set search_path = pg_catalog;
