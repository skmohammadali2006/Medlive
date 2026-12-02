-- Apply cleanly after 001_admin_control_plane.sql on the Medlive Admin Control Plane Supabase project.
-- Seeds the 11 RBAC roles, granular default-deny permissions, initial App Configurations, Walk&Earn config, and CareCore AI baseline prompt.

insert into public.admin_roles (role_key, display_name, description, is_privileged) values
  ('owner_root', 'Owner / Root Admin', 'Full platform governance and emergency break-glass authority', true),
  ('security_admin', 'Security Admin', 'Team invites, RBAC assignments, passkeys, sessions and security audit', true),
  ('operations_admin', 'Operations Admin', 'Live consultation queues, dispatch recovery and platform operations', false),
  ('patient_support', 'Patient Support', 'Patient account lookup, support ticketing and read-only status triage', false),
  ('doctor_ops', 'Doctor Operations', 'Doctor onboarding, credential verification, service areas and availability', false),
  ('finance_admin', 'Finance Admin', 'Wallets, ledger adjustments (two-person approved), payouts and reconciliation', true),
  ('clinical_admin', 'Clinical Admin', 'Authorized access to clinical notes, prescriptions and medical vault reviews', true),
  ('ai_admin', 'AI Admin', 'CareCore AI model settings, prompt versioning and safety incident moderation', true),
  ('moderator', 'Moderator', 'Chat abuse reports, community Q&A moderation and spam enforcement', false),
  ('analyst', 'Analyst', 'Read-only analytics dashboards and redacted KPI exports', false),
  ('infra_admin', 'Infrastructure Admin', 'Supabase, Cloudflare Workers, R2 health and webhook integration checks', true)
on conflict (role_key) do update set
  display_name = excluded.display_name,
  description = excluded.description,
  is_privileged = excluded.is_privileged;

insert into public.admin_permissions (permission_key, module_key, description, requires_two_person_approval, requires_fresh_mfa) values
  ('overview.view', 'overview', 'View global platform dashboard KPIs and queues', false, false),
  ('patients.view', 'patients', 'View patient directory and account overview', false, false),
  ('patients.suspend', 'patients', 'Suspend or reactivate patient accounts', false, true),
  ('patients.delete', 'patients', 'Approve and execute permanent patient account erasure', true, true),
  ('doctors.view', 'doctors', 'View doctor directory, credentials and performance', false, false),
  ('doctors.verify', 'doctors', 'Verify or reject doctor medical registration and onboarding', false, true),
  ('doctors.suspend', 'doctors', 'Suspend or reactivate doctor accounts', false, true),
  ('consultations.view', 'consultations', 'View live consultation queue, matching and call logs', false, false),
  ('consultations.intervene', 'consultations', 'Cancel eligible pending request, retry matching or escalate', false, false),
  ('finance.view', 'finance', 'View wallets, ledger entries, payouts and revenue reconciliation', false, false),
  ('finance.payout_approve', 'finance', 'Approve doctor bank/UPI or Walk&Earn external payouts', true, true),
  ('finance.ledger_adjust', 'finance', 'Create recorded wallet/ledger adjustment transaction', true, true),
  ('walk.view', 'walk_earn', 'View step history, coin balances and suspicious flags', false, false),
  ('walk.moderate', 'walk_earn', 'Clear or freeze suspicious Walk&Earn step activity', false, false),
  ('walk.config_change', 'walk_earn', 'Change coin conversion rates, daily caps or campaign pause state', true, true),
  ('records.view_restricted', 'medical_records', 'Unlock authorized patient medical records & Rx with logged reason', false, true),
  ('records.export_sensitive', 'medical_records', 'Export sensitive medical records for compliance/legal requests', true, true),
  ('ai.view', 'carecore_ai', 'View CareCore AI telemetry, latency and safety reports', false, false),
  ('ai.config_change', 'carecore_ai', 'Modify CareCore AI prompt versions, model, limits or safety pause', true, true),
  ('comms.view', 'communication', 'View notification campaigns and moderation reports', false, false),
  ('comms.send', 'communication', 'Preview and dispatch push/in-app announcements', false, false),
  ('comms.moderate', 'communication', 'Resolve abuse reports and block abusive accounts', false, false),
  ('support.view', 'support', 'View patient and doctor support tickets and timelines', false, false),
  ('support.respond', 'support', 'Assign, annotate and update support tickets', false, false),
  ('analytics.view', 'analytics', 'View platform growth, conversion and financial analytics', false, false),
  ('analytics.export', 'analytics', 'Download CSV/JSON aggregate reports', false, false),
  ('config.view', 'app_config', 'View remote app feature flags and compatibility configuration', false, false),
  ('config.update', 'app_config', 'Propose/rollback feature flags and maintenance mode', false, true),
  ('config.pricing_change', 'app_config', 'Change consultation fee, platform fee or payment limits', true, true),
  ('infra.view', 'infrastructure', 'Inspect Supabase, Worker, R2 and webhook health status', false, false),
  ('infra.toggle_service', 'infrastructure', 'Disable or restart critical service integrations', true, true),
  ('security.team_manage', 'security', 'Invite admins, assign roles/permissions and revoke sessions', true, true),
  ('security.approvals_review', 'security', 'Review and co-approve privileged two-person requests', false, true),
  ('audit.view', 'audit', 'Read immutable platform and security audit logs', false, false)
on conflict (permission_key) do update set
  module_key = excluded.module_key,
  description = excluded.description,
  requires_two_person_approval = excluded.requires_two_person_approval,
  requires_fresh_mfa = excluded.requires_fresh_mfa;

-- Grant Owner / Root all permissions
insert into public.admin_role_permissions (role_key, permission_key)
select 'owner_root', permission_key from public.admin_permissions
on conflict do nothing;

-- Role-scoped least-privilege grants
insert into public.admin_role_permissions (role_key, permission_key) values
  ('security_admin', 'overview.view'),
  ('security_admin', 'security.team_manage'),
  ('security_admin', 'security.approvals_review'),
  ('security_admin', 'audit.view'),
  ('security_admin', 'patients.view'),
  ('security_admin', 'doctors.view'),

  ('operations_admin', 'overview.view'),
  ('operations_admin', 'patients.view'),
  ('operations_admin', 'doctors.view'),
  ('operations_admin', 'consultations.view'),
  ('operations_admin', 'consultations.intervene'),
  ('operations_admin', 'support.view'),
  ('operations_admin', 'support.respond'),
  ('operations_admin', 'config.view'),
  ('operations_admin', 'config.update'),
  ('operations_admin', 'audit.view'),

  ('patient_support', 'overview.view'),
  ('patient_support', 'patients.view'),
  ('patient_support', 'consultations.view'),
  ('patient_support', 'walk.view'),
  ('patient_support', 'support.view'),
  ('patient_support', 'support.respond'),

  ('doctor_ops', 'overview.view'),
  ('doctor_ops', 'doctors.view'),
  ('doctor_ops', 'doctors.verify'),
  ('doctor_ops', 'doctors.suspend'),
  ('doctor_ops', 'consultations.view'),
  ('doctor_ops', 'support.view'),

  ('finance_admin', 'overview.view'),
  ('finance_admin', 'patients.view'),
  ('finance_admin', 'doctors.view'),
  ('finance_admin', 'finance.view'),
  ('finance_admin', 'finance.payout_approve'),
  ('finance_admin', 'finance.ledger_adjust'),
  ('finance_admin', 'walk.view'),
  ('finance_admin', 'analytics.view'),
  ('finance_admin', 'analytics.export'),
  ('finance_admin', 'security.approvals_review'),
  ('finance_admin', 'audit.view'),

  ('clinical_admin', 'overview.view'),
  ('clinical_admin', 'patients.view'),
  ('clinical_admin', 'doctors.view'),
  ('clinical_admin', 'consultations.view'),
  ('clinical_admin', 'records.view_restricted'),
  ('clinical_admin', 'records.export_sensitive'),
  ('clinical_admin', 'audit.view'),

  ('ai_admin', 'overview.view'),
  ('ai_admin', 'ai.view'),
  ('ai_admin', 'ai.config_change'),
  ('ai_admin', 'audit.view'),

  ('moderator', 'overview.view'),
  ('moderator', 'comms.view'),
  ('moderator', 'comms.moderate'),
  ('moderator', 'walk.view'),
  ('moderator', 'walk.moderate'),

  ('analyst', 'overview.view'),
  ('analyst', 'analytics.view'),
  ('analyst', 'analytics.export'),

  ('infra_admin', 'overview.view'),
  ('infra_admin', 'infra.view'),
  ('infra_admin', 'infra.toggle_service'),
  ('infra_admin', 'audit.view')
on conflict do nothing;

-- Seed initial active App Configurations (Version 1)
insert into public.admin_app_configs (app_target, version_num, is_active, change_summary, config)
values
  (
    'medlive_patient',
    1,
    true,
    'Initial baseline production configuration',
    '{
      "maintenance_mode": false,
      "maintenance_message": "",
      "announcement_banner": null,
      "emergency_banner_enabled": true,
      "min_supported_version": "0.1.0",
      "consultation_fee_inr": 200,
      "carecore_ai_enabled": true,
      "walk_and_earn_enabled": true,
      "wallet_topup_enabled": true,
      "free_qa_enabled": true
    }'::jsonb
  ),
  (
    'medlive_doctor',
    1,
    true,
    'Initial baseline production configuration',
    '{
      "maintenance_mode": false,
      "maintenance_message": "",
      "announcement_banner": null,
      "emergency_banner_enabled": true,
      "min_supported_version": "0.1.0",
      "consultation_fee_inr": 200,
      "doctor_payout_inr": 190,
      "platform_fee_inr": 10,
      "doctor_onboarding_open": true,
      "auto_dispatch_enabled": true
    }'::jsonb
  )
on conflict (app_target, version_num) do nothing;

insert into public.admin_walk_reward_configs (
  version_num, coins_per_1000_steps, paise_per_coin, daily_step_cap,
  min_wallet_redeem_coins, min_payout_withdraw_coins, is_campaign_paused, is_active, change_reason
)
values (
  1, 20, 10, 30000, 50, 200, false, true, 'Initial Walk&Earn launch rules (20 coins per 1,000 steps; 10 coins = ₹1.00)'
)
on conflict (version_num) do nothing;

insert into public.admin_ai_prompt_versions (
  version_num, model_name, system_prompt, rate_limit_per_hour, is_paused, is_active, eval_score, change_note
)
values (
  1,
  'carecore-ai-triage-v1',
  'Provide concise educational health triage guidance, map symptoms to an appropriate clinical specialty, never prescribe schedule-H drugs autonomously, and instruct calling 112 immediately for red-flag symptoms.',
  30,
  false,
  true,
  94.50,
  'Baseline clinical triage instruction set'
)
on conflict (version_num) do nothing;

notify pgrst, 'reload schema';
