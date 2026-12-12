export const ADMIN_ROLES = [
  { key: "owner_root", label: "Owner / Root Admin", privileged: true, summary: "Full platform governance and emergency break-glass authority" },
  { key: "security_admin", label: "Security Admin", privileged: true, summary: "Team invites, RBAC assignments, passkeys, sessions and audit review" },
  { key: "operations_admin", label: "Operations Admin", privileged: false, summary: "Live consultation queues, matching recovery and platform ops" },
  { key: "patient_support", label: "Patient Support", privileged: false, summary: "Patient account lookup, support tickets and read-only timeline review" },
  { key: "doctor_ops", label: "Doctor Operations", privileged: false, summary: "Doctor onboarding, credential verification, service areas and availability" },
  { key: "finance_admin", label: "Finance Admin", privileged: true, summary: "Wallets, recorded adjustments, payouts and cross-project reconciliation" },
  { key: "clinical_admin", label: "Clinical Admin", privileged: true, summary: "Authorized access to clinical notes, prescriptions and R2 document audit" },
  { key: "ai_admin", label: "AI Admin", privileged: true, summary: "CareCore AI prompt versions, model settings and safety monitoring" },
  { key: "moderator", label: "Moderator", privileged: false, summary: "Abuse reports, Q&A moderation, spam and Walk&Earn risk flags" },
  { key: "analyst", label: "Analyst", privileged: false, summary: "Read-only platform KPIs and redacted analytics exports" },
  { key: "infra_admin", label: "Infrastructure Admin", privileged: true, summary: "Supabase, Cloudflare Workers, R2 health and webhook integrations" },
] as const;

export type AdminRoleKey = (typeof ADMIN_ROLES)[number]["key"];

export type PermissionKey =
  | "overview.view"
  | "patients.view"
  | "patients.suspend"
  | "patients.delete"
  | "doctors.view"
  | "doctors.verify"
  | "doctors.suspend"
  | "consultations.view"
  | "consultations.intervene"
  | "finance.view"
  | "finance.payout_approve"
  | "finance.ledger_adjust"
  | "walk.view"
  | "walk.moderate"
  | "walk.config_change"
  | "records.view_restricted"
  | "records.access_request"
  | "records.decrypt_approved"
  | "records.export_sensitive"
  | "ai.view"
  | "ai.config_change"
  | "comms.view"
  | "comms.send"
  | "comms.moderate"
  | "support.view"
  | "support.respond"
  | "analytics.view"
  | "analytics.export"
  | "config.view"
  | "config.update"
  | "config.pricing_change"
  | "infra.view"
  | "infra.toggle_service"
  | "security.team_manage"
  | "security.approvals_review"
  | "audit.view";

export interface PermissionMeta {
  key: PermissionKey;
  module: AdminModuleKey;
  description: string;
  requiresTwoPersonApproval: boolean;
  requiresFreshMfa: boolean;
}

export type AdminModuleKey =
  | "overview"
  | "patients"
  | "doctors"
  | "consultations"
  | "finance"
  | "walk_earn"
  | "medical_records"
  | "carecore_ai"
  | "communication"
  | "support"
  | "analytics"
  | "app_config"
  | "infrastructure"
  | "security"
  | "audit"
  | "profile";

export const PERMISSION_CATALOG: PermissionMeta[] = [
  { key: "overview.view", module: "overview", description: "View global platform KPIs and live operational queues", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "patients.view", module: "patients", description: "Search patient directory and inspect account status", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "patients.suspend", module: "patients", description: "Suspend or reactivate patient accounts", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "patients.delete", module: "patients", description: "Approve and execute permanent patient account deletion", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "doctors.view", module: "doctors", description: "Inspect doctor directory, credentials and performance", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "doctors.verify", module: "doctors", description: "Verify or reject medical registration and onboarding", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "doctors.suspend", module: "doctors", description: "Suspend or reactivate doctor accounts", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "consultations.view", module: "consultations", description: "Monitor consultation requests, matching and call logs", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "consultations.intervene", module: "consultations", description: "Cancel pending requests, retry dispatch or escalate incidents", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "finance.view", module: "finance", description: "Inspect patient wallets, doctor ledger and revenue reconciliation", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "finance.payout_approve", module: "finance", description: "Approve external doctor UPI/bank or Walk&Earn payouts", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "finance.ledger_adjust", module: "finance", description: "Issue recorded wallet or ledger adjustment transactions", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "walk.view", module: "walk_earn", description: "Inspect Walk&Earn steps, coins and risk flags", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "walk.moderate", module: "walk_earn", description: "Clear or freeze suspicious Walk&Earn step records", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "walk.config_change", module: "walk_earn", description: "Modify reward rates, caps or pause Walk&Earn", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "records.view_restricted", module: "medical_records", description: "Unlock one approved medical resource after separate approval", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "records.access_request", module: "medical_records", description: "Request time-limited access to one exact medical resource", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "records.decrypt_approved", module: "medical_records", description: "Read one resource covered by a live two-person access grant", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "records.export_sensitive", module: "medical_records", description: "Export authorized clinical records for legal/privacy compliance", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "ai.view", module: "carecore_ai", description: "Monitor CareCore AI traffic, latency and flagged triage logs", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "ai.config_change", module: "carecore_ai", description: "Update or rollback CareCore AI prompt versions and safety pause", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "comms.view", module: "communication", description: "View notification campaigns and user moderation reports", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "comms.send", module: "communication", description: "Preview and dispatch push/announcement campaigns", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "comms.moderate", module: "communication", description: "Action abuse reports, spam and account blocks", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "support.view", module: "support", description: "Inspect patient and doctor support tickets and context", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "support.respond", module: "support", description: "Assign, escalate and add staff notes on support tickets", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "analytics.view", module: "analytics", description: "Inspect cross-platform growth and revenue analytics", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "analytics.export", module: "analytics", description: "Export aggregate platform CSV/JSON reports", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "config.view", module: "app_config", description: "View remote app feature flags and compatibility rules", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "config.update", module: "app_config", description: "Toggle maintenance mode, banners and non-pricing feature flags", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "config.pricing_change", module: "app_config", description: "Update consultation pricing, platform fees or payout splits", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "infra.view", module: "infrastructure", description: "Monitor Supabase, Workers, R2 and webhook health", requiresTwoPersonApproval: false, requiresFreshMfa: false },
  { key: "infra.toggle_service", module: "infrastructure", description: "Toggle or drain critical backend integrations", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "security.team_manage", module: "security", description: "Invite team accounts, manage roles/permissions and revoke sessions", requiresTwoPersonApproval: true, requiresFreshMfa: true },
  { key: "security.approvals_review", module: "security", description: "Co-approve or reject privileged two-person requests", requiresTwoPersonApproval: false, requiresFreshMfa: true },
  { key: "audit.view", module: "audit", description: "Inspect immutable platform and security audit logs", requiresTwoPersonApproval: false, requiresFreshMfa: false },
];

export const ROLE_PERMISSION_MATRIX: Record<AdminRoleKey, PermissionKey[]> = {
  owner_root: PERMISSION_CATALOG.map((p) => p.key),
  security_admin: [
    "overview.view",
    "security.team_manage",
    "security.approvals_review",
    "audit.view",
    "patients.view",
    "doctors.view",
  ],
  operations_admin: [
    "overview.view",
    "patients.view",
    "doctors.view",
    "consultations.view",
    "consultations.intervene",
    "support.view",
    "support.respond",
    "config.view",
    "config.update",
    "audit.view",
  ],
  patient_support: [
    "overview.view",
    "patients.view",
    "consultations.view",
    "walk.view",
    "support.view",
    "support.respond",
  ],
  doctor_ops: [
    "overview.view",
    "doctors.view",
    "doctors.verify",
    "doctors.suspend",
    "consultations.view",
    "support.view",
  ],
  finance_admin: [
    "overview.view",
    "patients.view",
    "doctors.view",
    "finance.view",
    "finance.payout_approve",
    "finance.ledger_adjust",
    "walk.view",
    "analytics.view",
    "analytics.export",
    "security.approvals_review",
    "audit.view",
  ],
  clinical_admin: [
    "overview.view",
    "patients.view",
    "doctors.view",
    "consultations.view",
    "records.view_restricted",
    "records.access_request",
    "records.decrypt_approved",
    "records.export_sensitive",
    "audit.view",
  ],
  ai_admin: [
    "overview.view",
    "ai.view",
    "ai.config_change",
    "audit.view",
  ],
  moderator: [
    "overview.view",
    "comms.view",
    "comms.moderate",
    "walk.view",
    "walk.moderate",
  ],
  analyst: [
    "overview.view",
    "analytics.view",
    "analytics.export",
  ],
  infra_admin: [
    "overview.view",
    "infra.view",
    "infra.toggle_service",
    "audit.view",
  ],
};

export function hasPermission(effectivePermissions: readonly string[], required: PermissionKey): boolean {
  return effectivePermissions.includes(required);
}

export function permissionMeta(key: PermissionKey): PermissionMeta | undefined {
  return PERMISSION_CATALOG.find((p) => p.key === key);
}

export interface AdminUserRecord {
  id: string;
  email: string;
  full_name: string;
  role_key: AdminRoleKey;
  status: "invited" | "active" | "suspended" | "revoked";
  cf_access_sub?: string | null;
  passkey_enrolled: boolean;
  mfa_enforced: boolean;
  access_expires_at: string | null;
  session_revoked_at: string | null;
  last_login_at: string | null;
  last_mfa_at: string | null;
  created_at: string;
}

export interface AdminIdentity {
  admin: AdminUserRecord;
  effectivePermissions: PermissionKey[];
  cfAccess: {
    authenticated: boolean;
    email: string;
    authMethod: string;
    mfaVerified: boolean;
    mfaAgeSeconds: number | null;
    country: string | null;
  };
  pendingApprovalsCount: number;
}

export interface ApprovalRequestRecord {
  id: string;
  action_key: string;
  target_project: "patient" | "doctor" | "admin" | "cloudflare";
  target_id: string;
  summary: string;
  reason: string;
  payload: Record<string, unknown>;
  previous_state: Record<string, unknown> | null;
  requested_by: string;
  approved_by: string | null;
  status: "pending" | "approved" | "rejected" | "executed" | "failed" | "expired";
  decision_note: string | null;
  expires_at: string;
  created_at: string;
  decided_at: string | null;
  executed_at: string | null;
}

export interface AuditLogRecord {
  id: string;
  admin_user_id: string | null;
  admin_email: string;
  admin_role: string;
  action: string;
  module_key: string;
  target_project: string | null;
  target_id: string | null;
  previous_value: Record<string, unknown> | null;
  new_value: Record<string, unknown> | null;
  reason: string | null;
  approval_id: string | null;
  ip_address: string | null;
  result: "success" | "denied" | "failed" | "queued_approval";
  error_detail: string | null;
  created_at: string;
}
