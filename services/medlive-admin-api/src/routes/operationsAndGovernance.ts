import { Hono } from "hono";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { AdminRoleKey, ApprovalRequestRecord, PermissionKey } from "@medlive/admin-shared";
import { ADMIN_ROLES, PERMISSION_CATALOG } from "@medlive/admin-shared";
import type { Env } from "../env";
import { sendAdminFcmPush } from "../clients/fcm";
import type { AdminRequestContext } from "../security/rbac";
import {
  AuthorizationError,
  assertCanDecideApproval,
  createApprovalRequest,
  enforcePermission,
  recordAuditLog,
} from "../security/rbac";

type RouteContext = {
  Bindings: Env;
  Variables: { adminCtx: AdminRequestContext };
};

function isSafeR2ObjectKey(key: string): boolean {
  return Boolean(key) &&
    !key.startsWith("/") &&
    !key.includes("\\") &&
    !key.includes("%") &&
    !key.split("/").some((part) => !part || part === "." || part === "..");
}

const ENCRYPTED_BINARY_RESOURCE_TYPES = new Set([
  "patient_health_record",
  "patient_health_vault_record",
  "doctor_credential_file",
  "doctor_signature",
  "consultation_attachment",
  "prescription_pdf",
]);

export const walkEarnRoutes = new Hono<RouteContext>();
export const recordsRoutes = new Hono<RouteContext>();
export const carecoreRoutes = new Hono<RouteContext>();
export const commsRoutes = new Hono<RouteContext>();
export const supportRoutes = new Hono<RouteContext>();
export const analyticsRoutes = new Hono<RouteContext>();
export const configRoutes = new Hono<RouteContext>();
export const infraRoutes = new Hono<RouteContext>();
export const securityRoutes = new Hono<RouteContext>();
export const auditRoutes = new Hono<RouteContext>();

/* ============================================================================
 * 1) Walk & Earn Governance
 * ========================================================================== */
walkEarnRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "walk.view", { action: "walk.dashboard_view", moduleKey: "walk_earn" });

  const { patient, admin } = ctx.clients;
  const [balances, dailyLogs, transactions, withdrawals, riskFlags, rewardConfigs] = await Promise.all([
    patient.select<{ patient_id: string; coin_balance: number; lifetime_coins_earned: number; lifetime_steps: number }>(
      "patient_walk_balances",
      { select: "*", order: "lifetime_steps.desc", limit: "50" },
    ).catch(() => []),
    patient.select("patient_walk_daily_logs", { select: "*", order: "activity_date.desc", limit: "60" }).catch(() => []),
    patient.select("patient_walk_transactions", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    patient.select("patient_walk_withdrawals", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    admin.select("admin_walk_risk_flags", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    admin.select<Record<string, unknown>>("admin_walk_reward_configs", { select: "*", order: "version_num.desc", limit: "15" }).catch(() => []),
  ]);

  const totalSteps = balances.reduce((sum, b) => sum + Number(b.lifetime_steps ?? 0), 0);
  const activeCoins = balances.reduce((sum, b) => sum + Number(b.coin_balance ?? 0), 0);

  return c.json({
    summary: { total_steps: totalSteps, active_coin_liability: activeCoins, active_config: rewardConfigs.find((r: Record<string, unknown>) => Boolean(r.is_active)) ?? rewardConfigs[0] ?? null },
    balances,
    daily_logs: dailyLogs,
    transactions,
    withdrawals,
    risk_flags: riskFlags,
    reward_configs: rewardConfigs,
  });
});

walkEarnRoutes.post("/risk-flags/:id/moderate", async (c) => {
  const ctx = c.get("adminCtx");
  const flagId = c.req.param("id");
  await enforcePermission(ctx, "walk.moderate", {
    action: "walk.moderate_flag",
    moduleKey: "walk_earn",
    targetProject: "admin",
    targetId: flagId,
  });

  const body = (await c.req.json().catch(() => ({}))) as { status?: "cleared" | "frozen"; note?: string };
  if (body.status !== "cleared" && body.status !== "frozen") {
    return c.json({ error: "status must be 'cleared' or 'frozen'." }, 400);
  }
  const note = (body.note ?? "").trim();
  if (note.length < 4) {
    return c.json({ error: "Investigation note (>= 4 chars) is required." }, 400);
  }

  await ctx.clients.admin.update("admin_walk_risk_flags", { id: `eq.${flagId}` }, {
    status: body.status,
    investigated_by: ctx.identity.admin.id,
    note,
  });

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `walk.flag_${body.status}`,
    moduleKey: "walk_earn",
    targetProject: "admin",
    targetId: flagId,
    newValue: { status: body.status, note },
    reason: note,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, flag_id: flagId, status: body.status });
});

walkEarnRoutes.post("/risk-flags", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "walk.moderate", {
    action: "walk.flag_create",
    moduleKey: "walk_earn",
    targetProject: "patient",
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    patient_id?: string;
    activity_date?: string;
    steps_reported?: number;
    flag_type?: "step_spike" | "repeated_manual_sync" | "duplicate_redemption" | "device_anomaly";
    note?: string;
  };
  const patientId = (body.patient_id ?? "").trim();
  const note = (body.note ?? "").trim();
  const flagType = body.flag_type ?? "step_spike";
  if (!patientId || note.length < 4) {
    return c.json({ error: "patient_id and investigation note (>= 4 chars) are required." }, 400);
  }

  const inserted = await ctx.clients.admin.insert("admin_walk_risk_flags", {
    patient_id: patientId,
    activity_date: body.activity_date || new Date().toISOString().slice(0, 10),
    steps_reported: Number(body.steps_reported ?? 0),
    flag_type: flagType,
    status: "open",
    investigated_by: ctx.identity.admin.id,
    note,
  });

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "walk.risk_flag_created",
    moduleKey: "walk_earn",
    targetProject: "patient",
    targetId: patientId,
    newValue: { flag_type: flagType, steps_reported: body.steps_reported },
    reason: note,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, flag: inserted[0] ?? null }, 201);
});

walkEarnRoutes.post("/config/propose", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "walk.config_change", {
    action: "walk.config_change_request",
    moduleKey: "walk_earn",
    targetProject: "admin",
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    coins_per_1000_steps?: number;
    paise_per_coin?: number;
    daily_step_cap?: number;
    min_wallet_redeem_coins?: number;
    min_payout_withdraw_coins?: number;
    is_campaign_paused?: boolean;
    reason?: string;
  };
  const reason = (body.reason ?? "").trim();
  if (reason.length < 6) {
    return c.json({ error: "Change reason (>= 6 chars) is required." }, 400);
  }

  const approval = await createApprovalRequest(ctx, {
    actionKey: "walk.config_change",
    moduleKey: "walk_earn",
    targetProject: "admin",
    targetId: "walk_reward_config",
    summary: `Update Walk&Earn reward rules (${body.coins_per_1000_steps ?? 20} coins/1000 steps, paused=${Boolean(body.is_campaign_paused)})`,
    reason,
    payload: {
      coins_per_1000_steps: Number(body.coins_per_1000_steps ?? 20),
      paise_per_coin: Number(body.paise_per_coin ?? 10),
      daily_step_cap: Number(body.daily_step_cap ?? 30000),
      min_wallet_redeem_coins: Number(body.min_wallet_redeem_coins ?? 50),
      min_payout_withdraw_coins: Number(body.min_payout_withdraw_coins ?? 200),
      is_campaign_paused: Boolean(body.is_campaign_paused),
      change_reason: reason,
    },
  });

  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});

/* ============================================================================
 * 2) Medical Records, Prescriptions & R2 Document Audit
 * ========================================================================== */

// A clinical administrator requests one exact record. A second active
// clinical administrator or Owner / Root Admin must approve it.
recordsRoutes.post("/access-requests", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "records.access_request", {
    action: "records.medical_access_request",
    moduleKey: "medical_records",
    targetProject: "admin",
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    patient_id?: string;
    resource_type?: string;
    resource_id?: string;
    consultation_id?: string;
    reason?: string;
  };
  const patientId = (body.patient_id ?? "").trim();
  const resourceType = (body.resource_type ?? "").trim();
  const resourceId = (body.resource_id ?? "").trim();
  const consultationId = (body.consultation_id ?? "").trim() || null;
  const reason = (body.reason ?? "").trim();
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  const patientTypes = new Set(["patient_health_record", "patient_health_vault_record", "patient_health_vault_metadata", "carecore_ai_log", "patient_profile"]);
  const doctorTypes = new Set([
    "doctor_profile",
    "doctor_credential_metadata",
    "doctor_credential_file",
    "doctor_signature",
    "consultation_symptoms",
    "clinical_note",
    "prescription",
    "prescription_pdf",
    "consultation_attachment",
    "consultation_message",
    "transcript_segment",
    "transcript_summary",
  ]);
  if (!uuidPattern.test(patientId) || !uuidPattern.test(resourceId) || !reason || reason.length < 10 || reason.length > 500) {
    return c.json({ error: "A valid patient UUID, resource UUID and documented reason (10 to 500 characters) are required." }, 400);
  }
  if (!patientTypes.has(resourceType) && !doctorTypes.has(resourceType)) {
    return c.json({ error: "Unsupported clinical resource type." }, 400);
  }
  if (doctorTypes.has(resourceType) && !["doctor_profile", "doctor_signature", "doctor_credential_metadata", "doctor_credential_file"].includes(resourceType) &&
      (!consultationId || !uuidPattern.test(consultationId))) {
    return c.json({ error: "A valid consultation_id is required for this clinical resource." }, 400);
  }
  if (["transcript_summary", "consultation_symptoms"].includes(resourceType) && consultationId !== resourceId) {
    return c.json({ error: "For this resource, resource_id must equal consultation_id." }, 400);
  }

  const targetProject = patientTypes.has(resourceType) ? "patient" : "doctor";

  // Validate the exact patient/resource relationship before a request reaches
  // the approval queue. Never grant access using caller-supplied IDs alone.
  if (targetProject === "patient" && resourceType === "patient_profile") {
    if (resourceId !== patientId) {
      return c.json({ error: "A Patient profile resource ID must equal its owning patient ID." }, 400);
    }
    const rows = await ctx.clients.patient.select<{ id: string }>("patient_profiles", {
      id: `eq.${resourceId}`,
      select: "id",
      limit: "1",
    });
    if (!rows[0]) return c.json({ error: "The Patient profile does not exist." }, 404);
  } else if (targetProject === "patient" && ["patient_health_record", "patient_health_vault_record", "patient_health_vault_metadata"].includes(resourceType)) {
    const rows = await ctx.clients.patient.select<{
      id: string;
      storage_path: string | null;
      file_encrypted: boolean;
    }>("patient_health_records", {
      id: `eq.${resourceId}`,
      patient_id: `eq.${patientId}`,
      select: "id,storage_path,file_encrypted",
      limit: "1",
    });
    if (!rows[0]) return c.json({ error: "The medical record does not belong to the specified patient." }, 404);
    if (resourceType === "patient_health_record" || resourceType === "patient_health_vault_record") {
      const expectedPath = `patients/${patientId}/records/${resourceId}/encrypted.bin`;
      if (rows[0].file_encrypted !== true || rows[0].storage_path !== expectedPath) {
        return c.json({ error: "The Patient Health Vault file is not registered as an encrypted object." }, 409);
      }
    }
  } else if (targetProject === "patient" && resourceType === "carecore_ai_log") {
    const rows = await ctx.clients.patient.select<{ id: string }>("carecore_ai_logs", {
      id: `eq.${resourceId}`,
      patient_id: `eq.${patientId}`,
      select: "id",
      limit: "1",
    });
    if (!rows[0]) return c.json({ error: "The AI interaction does not belong to the specified patient." }, 404);
  } else if (targetProject === "doctor" && ["doctor_profile", "doctor_signature", "doctor_credential_metadata", "doctor_credential_file"].includes(resourceType)) {
    if (["doctor_profile", "doctor_signature"].includes(resourceType) && resourceId !== patientId) {
      return c.json({ error: "A Doctor profile resource ID must equal its owning Doctor ID." }, 400);
    }
    if (resourceType === "doctor_profile" || resourceType === "doctor_signature") {
      const rows = await ctx.clients.doctor.select<{ id: string; signature_storage_path?: string | null; signature_encrypted?: boolean }>("doctor_profiles", {
        id: `eq.${resourceId}`,
        select: "id,signature_storage_path,signature_encrypted",
        limit: "1",
      });
      const profile = rows[0];
      if (!profile) return c.json({ error: "The Doctor profile does not exist." }, 404);
      if (resourceType === "doctor_signature") {
        const signaturePath = String(profile.signature_storage_path ?? "");
        const expectedPath = new RegExp(`^doctors/${patientId}/signatures/[0-9a-f-]{36}/encrypted\\.binimport { Hono } from "hono";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { AdminRoleKey, ApprovalRequestRecord, PermissionKey } from "@medlive/admin-shared";
import { ADMIN_ROLES, PERMISSION_CATALOG } from "@medlive/admin-shared";
import type { Env } from "../env";
import { sendAdminFcmPush } from "../clients/fcm";
import type { AdminRequestContext } from "../security/rbac";
import {
  AuthorizationError,
  assertCanDecideApproval,
  createApprovalRequest,
  enforcePermission,
  recordAuditLog,
} from "../security/rbac";

type RouteContext = {
  Bindings: Env;
  Variables: { adminCtx: AdminRequestContext };
};

function isSafeR2ObjectKey(key: string): boolean {
  return Boolean(key) &&
    !key.startsWith("/") &&
    !key.includes("\\") &&
    !key.includes("%") &&
    !key.split("/").some((part) => !part || part === "." || part === "..");
}

const ENCRYPTED_BINARY_RESOURCE_TYPES = new Set([
  "patient_health_record",
  "patient_health_vault_record",
  "doctor_credential_file",
  "doctor_signature",
  "consultation_attachment",
  "prescription_pdf",
]);

export const walkEarnRoutes = new Hono<RouteContext>();
export const recordsRoutes = new Hono<RouteContext>();
export const carecoreRoutes = new Hono<RouteContext>();
export const commsRoutes = new Hono<RouteContext>();
export const supportRoutes = new Hono<RouteContext>();
export const analyticsRoutes = new Hono<RouteContext>();
export const configRoutes = new Hono<RouteContext>();
export const infraRoutes = new Hono<RouteContext>();
export const securityRoutes = new Hono<RouteContext>();
export const auditRoutes = new Hono<RouteContext>();

/* ============================================================================
 * 1) Walk & Earn Governance
 * ========================================================================== */
walkEarnRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "walk.view", { action: "walk.dashboard_view", moduleKey: "walk_earn" });

  const { patient, admin } = ctx.clients;
  const [balances, dailyLogs, transactions, withdrawals, riskFlags, rewardConfigs] = await Promise.all([
    patient.select<{ patient_id: string; coin_balance: number; lifetime_coins_earned: number; lifetime_steps: number }>(
      "patient_walk_balances",
      { select: "*", order: "lifetime_steps.desc", limit: "50" },
    ).catch(() => []),
    patient.select("patient_walk_daily_logs", { select: "*", order: "activity_date.desc", limit: "60" }).catch(() => []),
    patient.select("patient_walk_transactions", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    patient.select("patient_walk_withdrawals", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    admin.select("admin_walk_risk_flags", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    admin.select<Record<string, unknown>>("admin_walk_reward_configs", { select: "*", order: "version_num.desc", limit: "15" }).catch(() => []),
  ]);

  const totalSteps = balances.reduce((sum, b) => sum + Number(b.lifetime_steps ?? 0), 0);
  const activeCoins = balances.reduce((sum, b) => sum + Number(b.coin_balance ?? 0), 0);

  return c.json({
    summary: { total_steps: totalSteps, active_coin_liability: activeCoins, active_config: rewardConfigs.find((r: Record<string, unknown>) => Boolean(r.is_active)) ?? rewardConfigs[0] ?? null },
    balances,
    daily_logs: dailyLogs,
    transactions,
    withdrawals,
    risk_flags: riskFlags,
    reward_configs: rewardConfigs,
  });
});

walkEarnRoutes.post("/risk-flags/:id/moderate", async (c) => {
  const ctx = c.get("adminCtx");
  const flagId = c.req.param("id");
  await enforcePermission(ctx, "walk.moderate", {
    action: "walk.moderate_flag",
    moduleKey: "walk_earn",
    targetProject: "admin",
    targetId: flagId,
  });

  const body = (await c.req.json().catch(() => ({}))) as { status?: "cleared" | "frozen"; note?: string };
  if (body.status !== "cleared" && body.status !== "frozen") {
    return c.json({ error: "status must be 'cleared' or 'frozen'." }, 400);
  }
  const note = (body.note ?? "").trim();
  if (note.length < 4) {
    return c.json({ error: "Investigation note (>= 4 chars) is required." }, 400);
  }

  await ctx.clients.admin.update("admin_walk_risk_flags", { id: `eq.${flagId}` }, {
    status: body.status,
    investigated_by: ctx.identity.admin.id,
    note,
  });

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `walk.flag_${body.status}`,
    moduleKey: "walk_earn",
    targetProject: "admin",
    targetId: flagId,
    newValue: { status: body.status, note },
    reason: note,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, flag_id: flagId, status: body.status });
});

walkEarnRoutes.post("/risk-flags", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "walk.moderate", {
    action: "walk.flag_create",
    moduleKey: "walk_earn",
    targetProject: "patient",
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    patient_id?: string;
    activity_date?: string;
    steps_reported?: number;
    flag_type?: "step_spike" | "repeated_manual_sync" | "duplicate_redemption" | "device_anomaly";
    note?: string;
  };
  const patientId = (body.patient_id ?? "").trim();
  const note = (body.note ?? "").trim();
  const flagType = body.flag_type ?? "step_spike";
  if (!patientId || note.length < 4) {
    return c.json({ error: "patient_id and investigation note (>= 4 chars) are required." }, 400);
  }

  const inserted = await ctx.clients.admin.insert("admin_walk_risk_flags", {
    patient_id: patientId,
    activity_date: body.activity_date || new Date().toISOString().slice(0, 10),
    steps_reported: Number(body.steps_reported ?? 0),
    flag_type: flagType,
    status: "open",
    investigated_by: ctx.identity.admin.id,
    note,
  });

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "walk.risk_flag_created",
    moduleKey: "walk_earn",
    targetProject: "patient",
    targetId: patientId,
    newValue: { flag_type: flagType, steps_reported: body.steps_reported },
    reason: note,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, flag: inserted[0] ?? null }, 201);
});

walkEarnRoutes.post("/config/propose", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "walk.config_change", {
    action: "walk.config_change_request",
    moduleKey: "walk_earn",
    targetProject: "admin",
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    coins_per_1000_steps?: number;
    paise_per_coin?: number;
    daily_step_cap?: number;
    min_wallet_redeem_coins?: number;
    min_payout_withdraw_coins?: number;
    is_campaign_paused?: boolean;
    reason?: string;
  };
  const reason = (body.reason ?? "").trim();
  if (reason.length < 6) {
    return c.json({ error: "Change reason (>= 6 chars) is required." }, 400);
  }

  const approval = await createApprovalRequest(ctx, {
    actionKey: "walk.config_change",
    moduleKey: "walk_earn",
    targetProject: "admin",
    targetId: "walk_reward_config",
    summary: `Update Walk&Earn reward rules (${body.coins_per_1000_steps ?? 20} coins/1000 steps, paused=${Boolean(body.is_campaign_paused)})`,
    reason,
    payload: {
      coins_per_1000_steps: Number(body.coins_per_1000_steps ?? 20),
      paise_per_coin: Number(body.paise_per_coin ?? 10),
      daily_step_cap: Number(body.daily_step_cap ?? 30000),
      min_wallet_redeem_coins: Number(body.min_wallet_redeem_coins ?? 50),
      min_payout_withdraw_coins: Number(body.min_payout_withdraw_coins ?? 200),
      is_campaign_paused: Boolean(body.is_campaign_paused),
      change_reason: reason,
    },
  });

  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});

/* ============================================================================
 * 2) Medical Records, Prescriptions & R2 Document Audit
 * ========================================================================== */

// A clinical administrator requests one exact record. A second active
// clinical administrator or Owner / Root Admin must approve it.
recordsRoutes.post("/access-requests", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "records.access_request", {
    action: "records.medical_access_request",
    moduleKey: "medical_records",
    targetProject: "admin",
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    patient_id?: string;
    resource_type?: string;
    resource_id?: string;
    consultation_id?: string;
    reason?: string;
  };
  const patientId = (body.patient_id ?? "").trim();
  const resourceType = (body.resource_type ?? "").trim();
  const resourceId = (body.resource_id ?? "").trim();
  const consultationId = (body.consultation_id ?? "").trim() || null;
  const reason = (body.reason ?? "").trim();
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  const patientTypes = new Set(["patient_health_record", "patient_health_vault_record", "patient_health_vault_metadata", "carecore_ai_log", "patient_profile"]);
  const doctorTypes = new Set([
    "doctor_profile",
    "doctor_credential_metadata",
    "doctor_credential_file",
    "doctor_signature",
    "consultation_symptoms",
    "clinical_note",
    "prescription",
    "prescription_pdf",
    "consultation_attachment",
    "consultation_message",
    "transcript_segment",
    "transcript_summary",
  ]);
  if (!uuidPattern.test(patientId) || !uuidPattern.test(resourceId) || !reason || reason.length < 10 || reason.length > 500) {
    return c.json({ error: "A valid patient UUID, resource UUID and documented reason (10 to 500 characters) are required." }, 400);
  }
  if (!patientTypes.has(resourceType) && !doctorTypes.has(resourceType)) {
    return c.json({ error: "Unsupported clinical resource type." }, 400);
  }
  if (doctorTypes.has(resourceType) && !["doctor_profile", "doctor_credential_metadata", "doctor_credential_file"].includes(resourceType) &&
      (!consultationId || !uuidPattern.test(consultationId))) {
    return c.json({ error: "A valid consultation_id is required for this clinical resource." }, 400);
  }
  if (["transcript_summary", "consultation_symptoms"].includes(resourceType) && consultationId !== resourceId) {
    return c.json({ error: "For this resource, resource_id must equal consultation_id." }, 400);
  }

  const targetProject = patientTypes.has(resourceType) ? "patient" : "doctor";

  // Validate the exact patient/resource relationship before a request reaches
  // the approval queue. Never grant access using caller-supplied IDs alone.
  if (targetProject === "patient" && resourceType === "patient_profile") {
    if (resourceId !== patientId) {
      return c.json({ error: "A Patient profile resource ID must equal its owning patient ID." }, 400);
    }
    const rows = await ctx.clients.patient.select<{ id: string }>("patient_profiles", {
      id: `eq.${resourceId}`,
      select: "id",
      limit: "1",
    });
    if (!rows[0]) return c.json({ error: "The Patient profile does not exist." }, 404);
  } else if (targetProject === "patient" && ["patient_health_record", "patient_health_vault_record", "patient_health_vault_metadata"].includes(resourceType)) {
    const rows = await ctx.clients.patient.select<{
      id: string;
      storage_path: string | null;
      file_encrypted: boolean;
    }>("patient_health_records", {
      id: `eq.${resourceId}`,
      patient_id: `eq.${patientId}`,
      select: "id,storage_path,file_encrypted",
      limit: "1",
    });
    if (!rows[0]) return c.json({ error: "The medical record does not belong to the specified patient." }, 404);
    if (resourceType === "patient_health_record" || resourceType === "patient_health_vault_record") {
      const expectedPath = `patients/${patientId}/records/${resourceId}/encrypted.bin`;
      if (rows[0].file_encrypted !== true || rows[0].storage_path !== expectedPath) {
        return c.json({ error: "The Patient Health Vault file is not registered as an encrypted object." }, 409);
      }
    }
  } else if (targetProject === "patient" && resourceType === "carecore_ai_log") {
    const rows = await ctx.clients.patient.select<{ id: string }>("carecore_ai_logs", {
      id: `eq.${resourceId}`,
      patient_id: `eq.${patientId}`,
      select: "id",
      limit: "1",
    });
    if (!rows[0]) return c.json({ error: "The AI interaction does not belong to the specified patient." }, 404);
  } else if (targetProject === "doctor" && ["doctor_profile", "doctor_signature", "doctor_credential_metadata", "doctor_credential_file"].includes(resourceType)) {
    if (["doctor_profile", "doctor_signature"].includes(resourceType) && resourceId !== patientId) {
      return c.json({ error: "A Doctor profile resource ID must equal its owning Doctor ID." }, 400);
    }
    if (resourceType === "doctor_profile" || resourceType === "doctor_signature") {
      const rows = await ctx.clients.doctor.select<{ id: string; signature_storage_path?: string | null; signature_encrypted?: boolean }>("doctor_profiles", {
        id: `eq.${resourceId}`,
        select: "id,signature_storage_path,signature_encrypted",
        limit: "1",
      });
      const profile = rows[0];
      if (!profile) return c.json({ error: "The Doctor profile does not exist." }, 404);
      if (resourceType === "doctor_signature") {
, "i");
        if (profile.signature_encrypted !== true || !expectedPath.test(signaturePath)) {
          return c.json({ error: "This Doctor signature is not stored as a verified encrypted object." }, 409);
        }
      }
    } else {
      const rows = await ctx.clients.doctor.select<{
        id: string;
        file_encrypted?: boolean;
        storage_path?: string | null;
      }>("doctor_credentials", {
        id: `eq.${resourceId}`,
        doctor_id: `eq.${patientId}`,
        select: "id,file_encrypted,storage_path",
        limit: "1",
      });
      const credential = rows[0];
      if (!credential) return c.json({ error: "The Doctor-owned credential does not exist or does not belong to this Doctor." }, 404);
      if (resourceType === "doctor_credential_file") {
        const expected = `doctors/${patientId}/credentials/${resourceId}/encrypted.bin`;
        if (credential.file_encrypted !== true || credential.storage_path !== expected) {
          return c.json({ error: "This credential is not stored as a verified encrypted object." }, 409);
        }
      }
    }
  } else {
    const consultations = await ctx.clients.doctor.select<{ id: string; patient_id: string }>("consultation_requests", {
      id: `eq.${consultationId}`,
      patient_id: `eq.${patientId}`,
      select: "id,patient_id",
      limit: "1",
    });
    if (!consultations[0]) return c.json({ error: "The consultation does not belong to the specified patient." }, 404);

    let exists = false;
    if (resourceType === "consultation_symptoms") {
      const rows = await ctx.clients.doctor.select<{ id: string }>("consultation_requests", {
        id: `eq.${resourceId}`,
        patient_id: `eq.${patientId}`,
        select: "id",
        limit: "1",
      });
      exists = Boolean(rows[0]);
    } else if (resourceType === "clinical_note") {
      const rows = await ctx.clients.doctor.select<{ id: string }>("clinical_notes", {
        id: `eq.${resourceId}`,
        consultation_id: `eq.${consultationId}`,
        select: "id",
        limit: "1",
      });
      exists = Boolean(rows[0]);
    } else if (resourceType === "prescription" || resourceType === "prescription_pdf") {
      const rows = await ctx.clients.doctor.select<{
        id: string;
        status?: string;
        pdf_storage_path?: string | null;
        pdf_encrypted?: boolean;
        pdf_sha256?: string | null;
      }>("prescriptions", {
        id: `eq.${resourceId}`,
        consultation_id: `eq.${consultationId}`,
        patient_id: `eq.${patientId}`,
        select: "id,status,pdf_storage_path,pdf_encrypted,pdf_sha256",
        limit: "1",
      });
      const prescription = rows[0];
      if (resourceType === "prescription_pdf" && prescription) {
        const pdfSha256 = typeof prescription.pdf_sha256 === "string" ? prescription.pdf_sha256 : "";
        const envelopeRows = await ctx.clients.doctor.select<{ ciphertext_sha256: string | null }>(
          "medical_encryption_envelopes",
          {
            resource_type: "eq.prescription_pdf",
            resource_id: `eq.${resourceId}`,
            patient_id: `eq.${patientId}`,
            consultation_id: `eq.${consultationId}`,
            storage_path: prescription.pdf_storage_path
              ? `eq.${prescription.pdf_storage_path}`
              : "is.null",
            is_current: "eq.true",
            select: "ciphertext_sha256",
            limit: "1",
          },
        );
        const envelopeSha256 = envelopeRows[0]?.ciphertext_sha256;
        exists =
          prescription.status === "signed" &&
          prescription.pdf_encrypted === true &&
          typeof prescription.pdf_storage_path === "string" &&
          prescription.pdf_storage_path.startsWith(`prescriptions/${resourceId}/`) &&
          prescription.pdf_storage_path.endsWith(".pdf") &&
          isSafeR2ObjectKey(prescription.pdf_storage_path) &&
          /^[a-f0-9]{64}$/i.test(pdfSha256) &&
          typeof envelopeSha256 === "string" &&
          envelopeSha256.toLowerCase() === pdfSha256.toLowerCase();
      } else {
        exists = Boolean(prescription);
      }
    } else if (resourceType === "consultation_attachment" || resourceType === "consultation_message") {
      const rows = await ctx.clients.doctor.select<{
        id: string;
        storage_path?: string | null;
        attachment_encrypted?: boolean;
      }>("consultation_messages", {
        id: `eq.${resourceId}`,
        consultation_id: `eq.${consultationId}`,
        select: "id,storage_path,attachment_encrypted",
        limit: "1",
      });
      const message = rows[0];
      if (resourceType === "consultation_attachment") {
        const expectedPath = `consultations/${consultationId}/attachments/${resourceId}/encrypted.bin`;
        exists = Boolean(message) && message!.attachment_encrypted === true && message!.storage_path === expectedPath;
      } else {
        exists = Boolean(message);
      }
    } else if (resourceType === "transcript_segment") {
      const rows = await ctx.clients.doctor.select<{ id: string }>("consultation_transcript_segments", {
        id: `eq.${resourceId}`,
        consultation_id: `eq.${consultationId}`,
        select: "id",
        limit: "1",
      });
      exists = Boolean(rows[0]);
    } else if (resourceType === "transcript_summary") {
      const rows = await ctx.clients.doctor.select<{ consultation_id: string }>("consultation_transcript_summaries", {
        consultation_id: `eq.${resourceId}`,
        select: "consultation_id",
        limit: "1",
      });
      exists = Boolean(rows[0] && rows[0].consultation_id === consultationId);
    }
    if (!exists) return c.json({ error: "The selected clinical resource was not found in this consultation." }, 404);
  }

  const approval = await createApprovalRequest(ctx, {
    actionKey: "records.view_restricted",
    moduleKey: "medical_records",
    targetProject,
    targetId: resourceId,
    summary: `Time-limited access to ${resourceType} for patient ${patientId}`,
    reason,
    payload: {
      patient_id: patientId,
      resource_type: resourceType,
      resource_id: resourceId,
      consultation_id: consultationId,
    },
  });

  await ctx.clients.admin.insert("admin_medical_access_audit", {
    grant_id: null,
    admin_user_id: ctx.identity.admin.id,
    action: "request",
    patient_id: patientId,
    resource_type: resourceType,
    resource_id: resourceId,
    reason,
    request_id: approval.id,
    outcome: "success",
  }).catch(() => undefined);

  return c.json({
    approval_id: approval.id,
    status: approval.status,
    resource_type: resourceType,
    resource_id: resourceId,
    message: "The request is queued. The same administrator cannot approve it.",
  }, 202);
});

// The requester can poll their own approval and retrieve the short-lived
// grant ID after a separate administrator approves it.
recordsRoutes.get("/access-requests/:approvalId", async (c) => {
  const ctx = c.get("adminCtx");
  const approvalId = c.req.param("approvalId");
  await enforcePermission(ctx, "records.access_request", {
    action: "records.medical_access_request_status",
    moduleKey: "medical_records",
    targetProject: "admin",
    targetId: approvalId,
  });
  const rows = await ctx.clients.admin.select<{
    id: string;
    action_key: string;
    target_project: string;
    target_id: string;
    status: string;
    requested_by: string;
    approved_by: string | null;
    execution_result: Record<string, unknown> | null;
    expires_at: string;
    created_at: string;
    executed_at: string | null;
  }>("admin_approval_requests", {
    id: `eq.${approvalId}`,
    requested_by: `eq.${ctx.identity.admin.id}`,
    action_key: "eq.records.view_restricted",
    select: "id,action_key,target_project,target_id,status,requested_by,approved_by,execution_result,expires_at,created_at,executed_at",
    limit: "1",
  });
  const row = rows[0];
  if (!row) throw new AuthorizationError(404, "Your medical access request was not found.");
  const grantId = typeof row.execution_result?.grant_id === "string"
    ? row.execution_result.grant_id
    : null;
  return c.json({
    approval_id: row.id,
    status: row.status,
    approved_by: row.approved_by,
    grant_id: grantId,
    grant_expires_at: typeof row.execution_result?.expires_at === "string"
      ? row.execution_result.expires_at
      : null,
    created_at: row.created_at,
    executed_at: row.executed_at,
  });
});

// Reads exactly one resource after the matching approval has executed.
// The response is audited. No unfiltered PHI table reads are permitted here.
recordsRoutes.post("/access-grants/:grantId/revoke", async (c) => {
  const ctx = c.get("adminCtx");
  const grantId = c.req.param("grantId");
  await enforcePermission(ctx, "records.decrypt_approved", {
    action: "records.medical_access_revoke",
    moduleKey: "medical_records",
    targetProject: "admin",
    targetId: grantId,
  });

  const grants = await ctx.clients.admin.select<{
    id: string;
    patient_id: string;
    resource_type: string;
    resource_id: string;
    reason: string;
  }>("admin_medical_access_grants", {
    id: `eq.${grantId}`,
    status: "eq.active",
    expires_at: `gt.${new Date().toISOString()}`,
    select: "id,patient_id,resource_type,resource_id,reason",
    limit: "1",
  });
  const grant = grants[0];
  if (!grant) throw new AuthorizationError(404, "No active medical access grant was found.");

  const now = new Date().toISOString();
  const updated = await ctx.clients.admin.update("admin_medical_access_grants", {
    id: `eq.${grantId}`,
    status: "eq.active",
    expires_at: `gt.${now}`,
  }, {
    status: "revoked",
    revoked_at: now,
    revoked_by: ctx.identity.admin.id,
  });
  if (!updated.length) throw new AuthorizationError(409, "The access grant expired or was revoked by another administrator.");

  await ctx.clients.admin.insert("admin_medical_access_audit", {
    grant_id: grant.id,
    admin_user_id: ctx.identity.admin.id,
    action: "revoke",
    patient_id: grant.patient_id,
    resource_type: grant.resource_type,
    resource_id: grant.resource_id,
    reason: "Medical access grant revoked by administrator.",
    request_id: c.req.header("x-request-id") ?? null,
    outcome: "success",
  });
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "records.medical_access_revoked",
    moduleKey: "medical_records",
    targetProject: "admin",
    targetId: grantId,
    reason: "Short-lived medical access grant revoked.",
    ipAddress: ctx.ipAddress,
    result: "success",
  });
  return c.json({ revoked: true, grant_id: grantId, revoked_at: now });
});

recordsRoutes.get("/access-grants/:grantId", async (c) => {
  const ctx = c.get("adminCtx");
  const grantId = c.req.param("grantId");
  await enforcePermission(ctx, "records.decrypt_approved", {
    action: "records.medical_access_read",
    moduleKey: "medical_records",
    targetProject: "admin",
    targetId: grantId,
  });

  const grants = await ctx.clients.admin.select<{
    id: string;
    approval_request_id: string;
    requested_by: string;
    approved_by: string;
    patient_id: string;
    resource_type: string;
    resource_id: string;
    consultation_id: string | null;
    reason: string;
    status: string;
    expires_at: string;
  }>("admin_medical_access_grants", {
    id: `eq.${grantId}`,
    requested_by: `eq.${ctx.identity.admin.id}`,
    status: "eq.active",
    expires_at: `gt.${new Date().toISOString()}`,
    select: "id,approval_request_id,requested_by,approved_by,patient_id,resource_type,resource_id,consultation_id,reason,status,expires_at",
    limit: "1",
  });
  const grant = grants[0];
  if (!grant) {
    await ctx.clients.admin.insert("admin_medical_access_audit", {
      grant_id: grantId,
      admin_user_id: ctx.identity.admin.id,
      action: "denied",
      request_id: c.req.header("x-request-id") ?? null,
      outcome: "denied",
    }).catch(() => undefined);
    throw new AuthorizationError(403, "No active, matching, approved medical access grant was found.");
  }

  if (grant) {
    const approvals = await ctx.clients.admin.select<ApprovalRequestRecord>("admin_approval_requests", {
      id: `eq.${grant.approval_request_id}`,
      status: "eq.executed",
      requested_by: `eq.${grant.requested_by}`,
      approved_by: `eq.${grant.approved_by}`,
      select: "id,status,requested_by,approved_by,target_id,target_project,action_key",
      limit: "1",
    });
    const approval = approvals[0];
    if (!approval || grant.requested_by === grant.approved_by || approval.approved_by !== grant.approved_by ||
        approval.action_key !== "records.view_restricted" ||
        approval.target_id !== grant.resource_id ||
        approval.target_project !== (["patient_health_record", "patient_health_vault_record", "patient_health_vault_metadata", "carecore_ai_log", "patient_profile"].includes(grant.resource_type) ? "patient" : "doctor")) {
      throw new AuthorizationError(403, "The associated two-person approval is not executed or does not match this resource.");
    }
  }

  const idFilter = `eq.${grant.resource_id}`;
  const patientFilter = `eq.${grant.patient_id}`;
  const consultationFilter = grant.consultation_id ? `eq.${grant.consultation_id}` : undefined;
  let project: "patient" | "doctor" = "patient";
  let record: Record<string, unknown> | null = null;

  if (grant.resource_type === "doctor_profile" || grant.resource_type === "doctor_signature") {
    project = "doctor";
    const rows = await ctx.clients.doctor.select<Record<string, unknown>>("doctor_profiles", {
      id: idFilter,
      select: grant.resource_type === "doctor_signature"
        ? "id,signature_encrypted,verification_status,created_at"
        : "id,full_name,phone,bio,years_experience,registration_number,registration_council,verification_status,profile_encrypted,created_at",
      limit: "1",
    });
    record = rows[0] ?? null;
  } else if (grant.resource_type === "doctor_credential_metadata") {
    project = "doctor";
    const rows = await ctx.clients.doctor.select<Record<string, unknown>>("doctor_credentials", {
      id: idFilter,
      doctor_id: patientFilter,
      select: "id,doctor_id,credential_type,title,storage_path,review_status,reviewer_note,submitted_at,reviewed_at,metadata_encrypted",
      limit: "1",
    });
    record = rows[0] ?? null;
  } else if (grant.resource_type === "doctor_credential_file") {
    project = "doctor";
    const rows = await ctx.clients.doctor.select<Record<string, unknown>>("doctor_credentials", {
      id: idFilter,
      doctor_id: patientFilter,
      select: "id,doctor_id,file_encrypted,review_status,submitted_at,reviewed_at",
      limit: "1",
    });
    record = rows[0] ?? null;
  } else if (grant.resource_type === "patient_profile") {
    const rows = await ctx.clients.patient.select<Record<string, unknown>>("patient_profiles", {
      id: idFilter,
      select: "id,full_name,phone,date_of_birth,locality,preferred_language,profile_encrypted,created_at",
      limit: "1",
    });
    record = rows[0] ?? null;
  } else if (["patient_health_record", "patient_health_vault_record", "patient_health_vault_metadata"].includes(grant.resource_type)) {
    const rows = await ctx.clients.patient.select<Record<string, unknown>>("patient_health_records", {
      id: idFilter,
      patient_id: patientFilter,
      select: "id,patient_id,record_type,title,storage_path,mime_type,recorded_on,created_at,metadata_encrypted",
      limit: "1",
    });
    record = rows[0] ?? null;
  } else if (grant.resource_type === "carecore_ai_log") {
    const rows = await ctx.clients.patient.select<Record<string, unknown>>("carecore_ai_logs", {
      id: idFilter,
      patient_id: patientFilter,
      select: "id,patient_id,user_prompt,ai_response,detected_specialty,urgency_level,model_name,created_at",
      limit: "1",
    });
    record = rows[0] ?? null;
  } else {
    project = "doctor";
    const consultations = await ctx.clients.doctor.select<{ id: string; patient_id: string }>("consultation_requests", {
      id: consultationFilter!,
      patient_id: patientFilter,
      select: "id,patient_id",
      limit: "1",
    });
    if (!consultations[0]) {
      throw new AuthorizationError(403, "The approved consultation no longer matches this patient.");
    }
    if (grant.resource_type === "consultation_symptoms") {
      const rows = await ctx.clients.doctor.select<Record<string, unknown>>("consultation_requests", {
        id: consultationFilter!,
        patient_id: patientFilter,
        select: "id,patient_id,symptoms_summary,status,specialty,created_at",
        limit: "1",
      });
      record = rows[0] ?? null;
    } else if (grant.resource_type === "clinical_note") {
      const rows = await ctx.clients.doctor.select<Record<string, unknown>>("clinical_notes", {
        id: idFilter,
        consultation_id: consultationFilter!,
        select: "id,consultation_id,doctor_id,subjective,objective,assessment,plan,ai_draft,ai_draft_status,approved_at,created_at,updated_at",
        limit: "1",
      });
      record = rows[0] ?? null;
    } else if (grant.resource_type === "prescription" || grant.resource_type === "prescription_pdf") {
      const rows = await ctx.clients.doctor.select<Record<string, unknown>>("prescriptions", {
        id: idFilter,
        consultation_id: consultationFilter!,
        patient_id: patientFilter,
        select: "id,consultation_id,doctor_id,patient_id,diagnosis,medicines,instructions,follow_up_on,status,pdf_storage_path,signed_at,created_at",
        limit: "1",
      });
      record = rows[0] ?? null;
    } else if (grant.resource_type === "consultation_attachment" || grant.resource_type === "consultation_message") {
      const rows = await ctx.clients.doctor.select<Record<string, unknown>>("consultation_messages", {
        id: idFilter,
        consultation_id: consultationFilter!,
        select: "id,consultation_id,sender_id,message_type,body,storage_path,created_at",
        limit: "1",
      });
      record = rows[0] ?? null;
    } else if (grant.resource_type === "transcript_segment") {
      const rows = await ctx.clients.doctor.select<Record<string, unknown>>("consultation_transcript_segments", {
        id: idFilter,
        consultation_id: consultationFilter!,
        select: "id,consultation_id,seq,speaker_id,speaker_role,speaker_name,language_mode,detected_language,transcript_text,english_translation,started_at_ms,created_at",
        limit: "1",
      });
      record = rows[0] ?? null;
    } else if (grant.resource_type === "transcript_summary") {
      const rows = await ctx.clients.doctor.select<Record<string, unknown>>("consultation_transcript_summaries", {
        consultation_id: `eq.${grant.resource_id}`,
        select: "consultation_id,chief_complaint,summary_text,key_points,languages_used,segment_count,updated_at",
        limit: "1",
      });
      const summary = rows[0] ?? null;
      // The encrypted summary's resource UUID is its consultation_id. Include
      // both aliases so the client can request the exact broker envelope.
      record = summary
        ? { ...summary, id: summary.consultation_id, resource_id: summary.consultation_id }
        : null;
    }
  }

  if (!record) throw new AuthorizationError(404, "The approved medical resource was not found.");
  if (ENCRYPTED_BINARY_RESOURCE_TYPES.has(grant.resource_type)) {
    const sanitized = { ...record };
    delete sanitized.storage_path;
    delete sanitized.pdf_storage_path;
    record = { ...sanitized, encrypted_binary_available: true };
  }

  await ctx.clients.admin.insert("admin_medical_access_audit", {
    grant_id: grant.id,
    admin_user_id: ctx.identity.admin.id,
    action: "read",
    patient_id: grant.patient_id,
    resource_type: grant.resource_type,
    resource_id: grant.resource_id,
    reason: grant.reason,
    request_id: c.req.header("x-request-id") ?? null,
    outcome: "success",
  });
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "records.scoped_resource_read",
    moduleKey: "medical_records",
    targetProject: project,
    targetId: grant.resource_id,
    reason: grant.reason,
    approvalId: grant.approval_request_id,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  // This route requires fresh MFA. Mint a one-time 60-second challenge
  // so the browser can contact the key broker directly without sending the
  // plaintext DEK through this Cloudflare Worker.
  const mfaChallengeId = crypto.randomUUID();
  const challengeExpiresAt = new Date(Date.now() + 60_000).toISOString();
  await ctx.clients.admin.insert("admin_medical_decrypt_challenges", {
    id: mfaChallengeId,
    grant_id: grant.id,
    admin_user_id: ctx.identity.admin.id,
    request_id: c.req.header("x-request-id") ?? null,
    expires_at: challengeExpiresAt,
  });

  return c.json({
    grant_id: grant.id,
    expires_at: grant.expires_at,
    patient_id: grant.patient_id,
    consultation_id: grant.consultation_id,
    reason: grant.reason,
    resource_type: grant.resource_type,
    mfa_challenge_id: mfaChallengeId,
    challenge_expires_at: challengeExpiresAt,
    resource: record,
  });
});

recordsRoutes.get("/access-grants/:grantId/binary", async (c) => {
  const ctx = c.get("adminCtx");
  const grantId = c.req.param("grantId");
  await enforcePermission(ctx, "records.decrypt_approved", {
    action: "records.medical_binary_ciphertext_read",
    moduleKey: "medical_records",
    targetProject: "admin",
    targetId: grantId,
  });

  const grants = await ctx.clients.admin.select<{
    id: string;
    approval_request_id: string;
    requested_by: string;
    approved_by: string;
    patient_id: string;
    resource_type: string;
    resource_id: string;
    consultation_id: string | null;
    reason: string;
    status: string;
    expires_at: string;
  }>("admin_medical_access_grants", {
    id: "eq." + grantId,
    requested_by: "eq." + ctx.identity.admin.id,
    status: "eq.active",
    expires_at: "gt." + new Date().toISOString(),
    select: "id,approval_request_id,requested_by,approved_by,patient_id,resource_type,resource_id,consultation_id,reason,status,expires_at",
    limit: "1",
  });
  const grant = grants[0];
  if (!grant || !ENCRYPTED_BINARY_RESOURCE_TYPES.has(grant.resource_type)) {
    throw new AuthorizationError(403, "No active binary medical-file grant matches this administrator.");
  }

  const approvals = await ctx.clients.admin.select<ApprovalRequestRecord>("admin_approval_requests", {
    id: "eq." + grant.approval_request_id,
    status: "eq.executed",
    requested_by: "eq." + grant.requested_by,
    approved_by: "eq." + grant.approved_by,
    select: "id,status,requested_by,approved_by,target_id,target_project,action_key",
    limit: "1",
  });
  const approval = approvals[0];
  const targetProject = ["patient_health_record", "patient_health_vault_record"].includes(grant.resource_type) ? "patient" : "doctor";
  if (
    !approval ||
    grant.requested_by === grant.approved_by ||
    approval.action_key !== "records.view_restricted" ||
    approval.target_id !== grant.resource_id ||
    approval.target_project !== targetProject
  ) {
    throw new AuthorizationError(403, "The associated two-person approval is not executed or does not match this binary resource.");
  }

  let objectKey = "";
  let expectedPrescriptionPdfSha256: string | null = null;
  const project = targetProject;
  if (grant.resource_type === "patient_health_record" || grant.resource_type === "patient_health_vault_record") {
    const rows = await ctx.clients.patient.select<{
      id: string;
      storage_path: string | null;
      mime_type: string | null;
      file_encrypted: boolean;
    }>("patient_health_records", {
      id: "eq." + grant.resource_id,
      patient_id: "eq." + grant.patient_id,
      select: "id,storage_path,mime_type,file_encrypted",
      limit: "1",
    });
    const row = rows[0];
    const prefix = "patients/" + grant.patient_id + "/records/" + grant.resource_id + "/";
    objectKey = row?.storage_path ?? "";
    if (!row || row.file_encrypted !== true || objectKey !== prefix + "encrypted.bin" || !isSafeR2ObjectKey(objectKey)) {
      throw new AuthorizationError(409, "The Patient Health Vault object is not stored as an approved encrypted object.");
    }
  } else {
    if (!grant.consultation_id && grant.resource_type !== "doctor_credential_file") {
      throw new AuthorizationError(409, "A consultation-scoped binary resource requires its consultation ID.");
    }
    if (grant.consultation_id) {
      const consultations = await ctx.clients.doctor.select<{ id: string }>("consultation_requests", {
        id: "eq." + grant.consultation_id,
        patient_id: "eq." + grant.patient_id,
        select: "id",
        limit: "1",
      });
      if (!consultations[0]) {
        throw new AuthorizationError(403, "The approved consultation no longer matches this patient.");
      }
    }

    if (grant.resource_type === "doctor_credential_file") {
      const rows = await ctx.clients.doctor.select<{ id: string; file_encrypted: boolean; storage_path: string | null }>("doctor_credentials", {
        id: "eq." + grant.resource_id,
        doctor_id: "eq." + grant.patient_id,
        select: "id,file_encrypted,storage_path",
        limit: "1",
      });
      objectKey = rows[0]?.storage_path ?? "";
      const expected = "doctors/" + grant.patient_id + "/credentials/" + grant.resource_id + "/encrypted.bin";
      if (!rows[0] || rows[0].file_encrypted !== true || objectKey !== expected) {
        throw new AuthorizationError(409, "The Doctor credential is not marked as an encrypted object.");
      }
    } else if (grant.resource_type === "consultation_attachment") {
      const rows = await ctx.clients.doctor.select<{ id: string; storage_path: string | null; attachment_encrypted: boolean }>("consultation_messages", {
        id: "eq." + grant.resource_id,
        consultation_id: "eq." + grant.consultation_id,
        select: "id,storage_path,attachment_encrypted",
        limit: "1",
      });
      objectKey = rows[0]?.storage_path ?? "";
      const expected = "consultations/" + grant.consultation_id + "/attachments/" + grant.resource_id + "/encrypted.bin";
      if (!rows[0] || rows[0].attachment_encrypted !== true || objectKey !== expected) {
        throw new AuthorizationError(409, "The consultation attachment is not stored as an encrypted object.");
      }
    } else if (grant.resource_type === "prescription_pdf") {
      const rows = await ctx.clients.doctor.select<{
        id: string;
        status: string;
        pdf_storage_path: string | null;
        pdf_encrypted: boolean;
        pdf_sha256: string | null;
      }>("prescriptions", {
        id: "eq." + grant.resource_id,
        consultation_id: "eq." + grant.consultation_id,
        patient_id: "eq." + grant.patient_id,
        select: "id,status,pdf_storage_path,pdf_encrypted,pdf_sha256",
        limit: "1",
      });
      objectKey = rows[0]?.pdf_storage_path ?? "";
      expectedPrescriptionPdfSha256 = rows[0]?.pdf_sha256 ?? null;
      if (
        !rows[0] ||
        rows[0].status !== "signed" ||
        rows[0].pdf_encrypted !== true ||
        !objectKey.startsWith("prescriptions/" + grant.resource_id + "/") ||
        !objectKey.endsWith(".pdf") ||
        !isSafeR2ObjectKey(objectKey)
      ) {
        throw new AuthorizationError(409, "The signed prescription PDF is not available as an encrypted object.");
      }
    }
  }

  if (!isSafeR2ObjectKey(objectKey)) {
    throw new AuthorizationError(409, "The encrypted medical object path is invalid.");
  }

  const envelopeFilters: Record<string, string> = {
    resource_type: "eq." + (grant.resource_type === "patient_health_vault_record" ? "patient_health_record" : grant.resource_type),
    resource_id: "eq." + grant.resource_id,
    patient_id: "eq." + grant.patient_id,
    storage_path: "eq." + objectKey,
    is_current: "eq.true",
    select: "algorithm,envelope_version,storage_path,ciphertext_sha256,content_type,is_current",
    limit: "1",
  };
  // The Patient project envelope table is owner-scoped and has no consultation_id
  // column. The Doctor project includes it and must retain exact consultation scope.
  if (project === "doctor") {
    envelopeFilters.consultation_id = grant.consultation_id
      ? "eq." + grant.consultation_id
      : "is.null";
  }
  const envelopeRows = await (project === "patient" ? ctx.clients.patient : ctx.clients.doctor)
    .select<{
      algorithm: string;
      envelope_version: number;
      storage_path: string | null;
      ciphertext_sha256: string | null;
      content_type: string | null;
      is_current: boolean;
    }>("medical_encryption_envelopes", envelopeFilters);
  const envelope = envelopeRows[0];
  if (
    grant.resource_type === "prescription_pdf" &&
    (
      typeof expectedPrescriptionPdfSha256 !== "string" ||
      !/^[a-f0-9]{64}$/i.test(expectedPrescriptionPdfSha256) ||
      typeof envelope?.ciphertext_sha256 !== "string" ||
      envelope.ciphertext_sha256.toLowerCase() !== expectedPrescriptionPdfSha256.toLowerCase()
    )
  ) {
    throw new AuthorizationError(409, "The signed prescription checksum does not match its current encryption envelope.");
  }
  const allowedMimeTypes = new Set(["application/pdf", "image/png", "image/jpeg"]);
  if (
    !envelope ||
    envelope.algorithm !== "AES-256-GCM" ||
    envelope.envelope_version !== 1 ||
    envelope.storage_path !== objectKey ||
    !envelope.ciphertext_sha256 ||
    !/^[a-f0-9]{64}$/i.test(envelope.ciphertext_sha256) ||
    !envelope.content_type ||
    !allowedMimeTypes.has(envelope.content_type)
  ) {
    throw new AuthorizationError(409, "The encrypted binary envelope is incomplete or does not match this resource.");
  }

  const accountId = ctx.env.R2_ACCOUNT_ID?.trim() ?? "";
  const accessKeyId = ctx.env.R2_ACCESS_KEY_ID?.trim() ?? "";
  const secretAccessKey = ctx.env.R2_SECRET_ACCESS_KEY?.trim() ?? "";
  const bucket = ctx.env.R2_BUCKET_NAME?.trim() || "medlive-private-files";
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new AuthorizationError(503, "The Admin binary ciphertext reader is not configured.");
  }

  const r2 = new S3Client({
    region: "auto",
    endpoint: "https://" + accountId + ".r2.cloudflarestorage.com",
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });
  const stored = await r2.send(new GetObjectCommand({ Bucket: bucket, Key: objectKey }));
  if (stored.ContentType !== "application/octet-stream") {
    throw new AuthorizationError(409, "The R2 object is not stored as encrypted ciphertext.");
  }
  const storedLength = stored.ContentLength ?? 0;
  if (storedLength < 16 || storedLength > 20 * 1024 * 1024 + 16) {
    throw new AuthorizationError(409, "The encrypted medical object is empty or exceeds the allowed size.");
  }
  const ciphertext = await stored.Body?.transformToByteArray();
  if (!ciphertext || ciphertext.byteLength !== storedLength) {
    throw new AuthorizationError(503, "The encrypted medical object could not be read completely.");
  }
  const digest = await crypto.subtle.digest("SHA-256", ciphertext);
  const digestHex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (digestHex !== envelope.ciphertext_sha256.toLowerCase()) {
    throw new AuthorizationError(409, "The encrypted medical object failed its integrity check.");
  }

  await ctx.clients.admin.insert("admin_medical_access_audit", {
    grant_id: grant.id,
    admin_user_id: ctx.identity.admin.id,
    action: "read",
    patient_id: grant.patient_id,
    resource_type: grant.resource_type,
    resource_id: grant.resource_id,
    reason: grant.reason,
    request_id: c.req.header("x-request-id") ?? null,
    outcome: "success",
  });
  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "records.scoped_binary_ciphertext_read",
    moduleKey: "medical_records",
    targetProject: project,
    targetId: grant.resource_id,
    reason: grant.reason,
    approvalId: grant.approval_request_id,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  // The integrity check above requires one bounded ciphertext buffer. Reuse it
  // as a stream chunk instead of copying another full 20 MiB ArrayBuffer.
  const responseBody = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(ciphertext);
      controller.close();
    },
  });
  return new Response(responseBody, {
    status: 200,
    headers: {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "private, no-store, max-age=0",
      "Pragma": "no-cache",
      "X-Medlive-Ciphertext-Sha256": digestHex,
      "X-Medlive-Content-Type": envelope.content_type,
      "X-Medlive-Envelope-Version": String(envelope.envelope_version),
    },
  });
});

recordsRoutes.get("/", async (c) => {
  // Legacy unscoped medical-record batch reads are intentionally retired.
  // Restricted records must be requested one resource at a time, approved by
  // a second administrator, and opened with a fresh-MFA challenge.
  return c.json({
    error: "Unscoped medical-record batch reads are disabled. Request access to one exact resource and obtain separate approval.",
  }, 410);
});

/* ============================================================================
 * 3) CareCore AI Monitoring & Prompt Governance
 * ========================================================================== */
carecoreRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "ai.view", { action: "ai.dashboard_view", moduleKey: "carecore_ai" });

  const { patient, admin } = ctx.clients;
  const [logs, promptVersions, safetyReviews] = await Promise.all([
    patient.select<{ id: string; detected_specialty?: string; urgency_level?: string; model_name?: string; created_at: string }>(
      "carecore_ai_logs",
      {
        select: "id,detected_specialty,urgency_level,model_name,created_at",
        order: "created_at.desc",
        limit: "100",
      },
    ).catch(() => []),
    admin.select<Record<string, unknown>>("admin_ai_prompt_versions", { select: "*", order: "version_num.desc", limit: "20" }).catch(() => []),
    admin.select("admin_ai_safety_reviews", { select: "*", order: "created_at.desc", limit: "50" }).catch(() => []),
  ]);

  const byUrgency: Record<string, number> = {};
  const bySpecialty: Record<string, number> = {};
  for (const row of logs) {
    const urg = String(row.urgency_level ?? "routine");
    const spec = String(row.detected_specialty ?? "General Medicine");
    byUrgency[urg] = (byUrgency[urg] ?? 0) + 1;
    bySpecialty[spec] = (bySpecialty[spec] ?? 0) + 1;
  }

  return c.json({
    telemetry: {
      total_recent_queries: logs.length,
      by_urgency: byUrgency,
      by_specialty: bySpecialty,
      active_prompt: promptVersions.find((v: Record<string, unknown>) => Boolean(v.is_active)) ?? promptVersions[0] ?? null,
    },
    logs,
    prompt_versions: promptVersions,
    safety_reviews: safetyReviews,
  });
});

carecoreRoutes.post("/prompts/propose", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "ai.config_change", {
    action: "ai.prompt_change_request",
    moduleKey: "carecore_ai",
    targetProject: "admin",
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    model_name?: string;
    system_prompt?: string;
    rate_limit_per_hour?: number;
    is_paused?: boolean;
    rollback_version_num?: number;
    reason?: string;
  };
  const reason = (body.reason ?? "").trim();
  if (reason.length < 6) {
    return c.json({ error: "Change note (>= 6 chars) is required." }, 400);
  }

  const approval = await createApprovalRequest(ctx, {
    actionKey: "ai.config_change",
    moduleKey: "carecore_ai",
    targetProject: "admin",
    targetId: body.rollback_version_num ? `prompt_v${body.rollback_version_num}` : "carecore_ai_prompt",
    summary: body.rollback_version_num
      ? `Rollback CareCore AI prompt to v${body.rollback_version_num}`
      : `Publish CareCore AI config (${body.model_name ?? "gemini"}, paused=${Boolean(body.is_paused)})`,
    reason,
    payload: {
      model_name: body.model_name ?? "gemini-2.5-flash",
      system_prompt: body.system_prompt ?? "",
      rate_limit_per_hour: Number(body.rate_limit_per_hour ?? 30),
      is_paused: Boolean(body.is_paused),
      rollback_version_num: body.rollback_version_num ?? null,
      change_note: reason,
    },
  });

  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});

carecoreRoutes.post("/safety/:id/resolve", async (c) => {
  const ctx = c.get("adminCtx");
  const reviewId = c.req.param("id");
  await enforcePermission(ctx, "ai.config_change", {
    action: "ai.safety_resolve",
    moduleKey: "carecore_ai",
    targetProject: "admin",
    targetId: reviewId,
  });

  const body = (await c.req.json().catch(() => ({}))) as { status?: "reviewed" | "escalated" | "resolved"; note?: string };
  if (!body.status || !["reviewed", "escalated", "resolved"].includes(body.status)) {
    return c.json({ error: "Invalid review_status." }, 400);
  }

  await ctx.clients.admin.update("admin_ai_safety_reviews", { id: `eq.${reviewId}` }, {
    review_status: body.status,
    reviewer_id: ctx.identity.admin.id,
    reviewer_note: (body.note ?? "").trim() || null,
    updated_at: new Date().toISOString(),
  });

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "ai.safety_review_updated",
    moduleKey: "carecore_ai",
    targetProject: "admin",
    targetId: reviewId,
    newValue: { review_status: body.status, note: body.note },
    reason: body.note ?? null,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, id: reviewId, status: body.status });
});

/* ============================================================================
 * 4) Communications & Moderation
 * ========================================================================== */
interface RemoteNotificationMirrorEntry {
  id: string;
  title: string;
  body: string;
  notification_type: string;
  audience: string;
  target_user_id: string | null;
  deep_link: string | null;
  priority: "standard" | "urgent";
  created_at: string;
  created_at_ms: number;
}

async function appendRemoteNotificationsToDoctor(
  ctx: {
    clients: {
      doctor: {
        isConfigured: boolean;
        select: <T>(table: string, query?: Record<string, string>) => Promise<T[]>;
        upsert: <T>(table: string, payload: Record<string, unknown>, onConflict?: string) => Promise<T[]>;
      };
    };
  },
  appTargets: Array<"medlive_patient" | "medlive_doctor">,
  entry: RemoteNotificationMirrorEntry,
): Promise<{ ok: boolean; error?: string }> {
  if (!ctx.clients.doctor.isConfigured) {
    return { ok: false, error: "Doctor Supabase client is not configured" };
  }
  let mirroredAny = false;
  let lastError: string | undefined;
  for (const appTarget of appTargets) {
    try {
      const existingRows = await ctx.clients.doctor
        .select<{ config?: Record<string, unknown> }>("app_remote_configs", {
          app_target: `eq.${appTarget}`,
          select: "config",
          limit: "1",
        })
        .catch(() => []);
      const prevConfig = existingRows[0]?.config && typeof existingRows[0].config === "object"
        ? existingRows[0].config
        : {};
      const prevList = Array.isArray(prevConfig.recent_notifications)
        ? (prevConfig.recent_notifications as Array<Record<string, unknown>>)
        : [];
      const isPrivateAudience = ["single_patient", "single_doctor"].includes(entry.audience);
      const isTargeted = Boolean(entry.target_user_id);
      const publicEntry = !isPrivateAudience && !isTargeted;
      const publicHistory = prevList.filter((item) =>
        item &&
        !["single_patient", "single_doctor"].includes(String(item.audience ?? "")) &&
        !item.target_user_id &&
        String(item.id ?? "") !== entry.id
      );
      const mergedList = [
        ...(publicEntry ? [entry] : []),
        ...publicHistory,
      ].slice(0, 15);
      await ctx.clients.doctor.upsert(
        "app_remote_configs",
        {
          app_target: appTarget,
          config: {
            ...prevConfig,
            recent_notifications: mergedList,
          },
          updated_at: new Date().toISOString(),
        },
        "app_target",
      );
      mirroredAny = true;
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Could not mirror to app_remote_configs";
    }
  }
  return { ok: mirroredAny, ...(lastError && !mirroredAny ? { error: lastError } : {}) };
}

commsRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "comms.view", { action: "comms.view", moduleKey: "communication" });

  const [campaigns, reports, tokenRows] = await Promise.all([
    ctx.clients.admin.select("admin_notification_campaigns", { select: "*", order: "created_at.desc", limit: "50" }).catch(() => []),
    ctx.clients.admin.select("admin_moderation_reports", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    ctx.clients.doctor.select<{ app_target?: string }>("device_push_tokens", { select: "app_target", limit: "1000" }).catch(() => []),
  ]);

  const patientTokens = tokenRows.filter((row) => row.app_target === "medlive_patient").length;
  const doctorTokens = tokenRows.filter((row) => row.app_target === "medlive_doctor").length;

  return c.json({
    campaigns,
    moderation_reports: reports,
    push_stats: {
      fcm_configured: Boolean(ctx.env.FCM_SERVICE_ACCOUNT_JSON?.trim()),
      fcm_relay_available: Boolean(ctx.env.DOCTOR_SUPABASE_URL?.trim() && ctx.env.DOCTOR_SUPABASE_SERVICE_ROLE_KEY?.trim()),
      patient_tokens: patientTokens,
      doctor_tokens: doctorTokens,
      in_app_mirror: ctx.clients.doctor.isConfigured,
    },
  });
});

commsRoutes.get("/lookup-users", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "comms.view", { action: "comms.lookup_users", moduleKey: "communication" });

  const audience = c.req.query("audience") ?? "single_patient";
  const q = (c.req.query("q") ?? "").trim().replace(/[,%()*]/g, " ");
  const isDoctor = audience === "single_doctor";
  const client = isDoctor ? ctx.clients.doctor : ctx.clients.patient;

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  // Patient recipients may be looked up only by exact account UUID. Never
  // enumerate patient names, phone numbers, or emails from this endpoint.
  if (!isDoctor && !uuidPattern.test(q)) return c.json({ users: [] });

  const query: Record<string, string> = isDoctor
    ? {
        select: "id,full_name,verification_status,created_at",
        order: "created_at.desc",
        limit: "100",
      }
    : {
        id: `eq.${q}`,
        select: "id,preferred_language,profile_encrypted,created_at",
        limit: "1",
      };
  if (isDoctor && q.length > 0) query.full_name = `ilike.*${q}*`;
  const profiles = await client.select<{
    id: string;
    full_name?: string;
    verification_status?: string;
  }>(isDoctor ? "doctor_profiles" : "patient_profiles", query);

  const candidates = profiles.map((profile) => ({
    id: profile.id,
    full_name: isDoctor ? profile.full_name ?? null : "Patient",
    ...(isDoctor ? { verification_status: profile.verification_status ?? null } : {}),
  }));
  const filtered = candidates;
  return c.json({ users: filtered.slice(0, 20) });
});

async function dispatchCampaignPayload(
  ctx: {
    env: any;
    clients: any;
    identity: { admin: { id: string } };
  },
  params: {
    campaignId: string;
    title: string;
    body: string;
    audience: "all_patients" | "all_doctors" | "both_apps" | "single_patient" | "single_doctor" | "emergency_broadcast";
    targetUserId: string | null;
    notificationType: string;
    deepLink: string;
    priority: "standard" | "urgent";
  },
) {
  const appTarget =
    params.audience === "all_doctors" || params.audience === "single_doctor"
      ? "medlive_doctor"
      : params.audience === "both_apps" || params.audience === "emergency_broadcast"
        ? "all"
        : "medlive_patient";
  const broadcast =
    params.audience === "all_patients" ||
    params.audience === "all_doctors" ||
    params.audience === "both_apps" ||
    params.audience === "emergency_broadcast";

  let fcmError: string | undefined;
  let fcmResult = await sendAdminFcmPush(ctx.env, ctx.clients, {
    appTarget,
    broadcast,
    userIds: broadcast || !params.targetUserId ? undefined : [params.targetUserId],
    notificationType: params.notificationType,
    channel: params.priority === "urgent" ? "medlive_calls" : "medlive_updates",
    title: params.title,
    body: params.body,
    data: {
      campaign_id: params.campaignId,
      audience: params.audience,
      priority: params.priority,
      ...(params.deepLink ? { deep_link: params.deepLink } : {}),
    },
  }).catch((err: unknown) => {
    fcmError = err instanceof Error ? err.message : "FCM dispatch failed";
    return { configured: Boolean(ctx.env.FCM_SERVICE_ACCOUNT_JSON?.trim()), targets: 0, sent: 0, failed: 0 };
  });

  // If FCM_SERVICE_ACCOUNT_JSON is not duplicated on the Admin Worker, relay cleanly via Doctor Supabase push-tokens.
  const doctorBase = String(ctx.env.DOCTOR_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const doctorKey = String(ctx.env.DOCTOR_SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  if (!fcmResult.configured && doctorBase && doctorKey) {
    try {
      const relayRes = await fetch(`${doctorBase}/functions/v1/push-tokens`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: doctorKey,
          Authorization: `Bearer ${doctorKey}`,
          "x-medlive-internal-key": doctorKey,
        },
        body: JSON.stringify({
          action: "dispatch",
          app_target: appTarget,
          broadcast,
          user_ids: broadcast || !params.targetUserId ? undefined : [params.targetUserId],
          notification_type: params.notificationType,
          channel: params.priority === "urgent" ? "medlive_calls" : "medlive_updates",
          title: params.title,
          body: params.body,
          data: {
            campaign_id: params.campaignId,
            audience: params.audience,
            priority: params.priority,
            ...(params.deepLink ? { deep_link: params.deepLink } : {}),
          },
        }),
      });
      if (relayRes.ok) {
        const relayJson = (await relayRes.json().catch(() => ({}))) as {
          configured?: boolean;
          targets?: number;
          sent?: number;
          failed?: number;
        };
        fcmResult = {
          configured: Boolean(relayJson.configured),
          targets: Number(relayJson.targets ?? 0),
          sent: Number(relayJson.sent ?? 0),
          failed: Number(relayJson.failed ?? 0),
        };
        if (fcmResult.configured) {
          fcmError = undefined;
        }
      } else {
        const detail = await relayRes.text().catch(() => "");
        fcmError = `Doctor push-tokens relay HTTP ${relayRes.status}${detail ? `: ${detail.slice(0, 120)}` : ""}`;
      }
    } catch (relayErr) {
      fcmError = relayErr instanceof Error ? relayErr.message : "Doctor push-tokens relay failed";
    }
  }

  const mirrorTargets: Array<"medlive_patient" | "medlive_doctor"> =
    appTarget === "all" ? ["medlive_patient", "medlive_doctor"] : [appTarget];
  const nowIso = new Date().toISOString();
  const mirrorResult = await appendRemoteNotificationsToDoctor(ctx, mirrorTargets, {
    id: params.campaignId,
    title: params.title,
    body: params.body,
    notification_type: params.notificationType,
    audience: params.audience,
    target_user_id: params.targetUserId,
    deep_link: params.deepLink || null,
    priority: params.priority,
    created_at: nowIso,
    created_at_ms: Date.now(),
  });

  return {
    ...fcmResult,
    remote_mirror_synced: mirrorResult.ok,
    ...(mirrorResult.error ? { remote_mirror_error: mirrorResult.error } : {}),
    ...(fcmError ? { error: fcmError } : {}),
  };
}

commsRoutes.post("/campaigns", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "comms.send", { action: "comms.campaign_create", moduleKey: "communication", targetProject: "admin" });

  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    body?: string;
    audience?: "all_patients" | "all_doctors" | "both_apps" | "single_patient" | "single_doctor" | "emergency_broadcast";
    target_user_id?: string | null;
    notification_type?: string;
    custom_type_label?: string;
    deep_link?: string;
    priority?: "standard" | "urgent";
    mode?: "draft" | "send_now";
  };

  const title = (body.title ?? "").trim();
  const messageBody = (body.body ?? "").trim();
  const audience = body.audience ?? "all_patients";
  const targetUserId = (body.target_user_id ?? "").trim();
  const rawType = (body.notification_type ?? (audience === "emergency_broadcast" ? "emergency_broadcast" : "announcement")).trim().toLowerCase();
  const customType = (body.custom_type_label ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  const notificationType = rawType === "custom" && customType
    ? `custom_${customType}`
    : (rawType || "announcement").slice(0, 48);
  const priority = body.priority === "urgent" || audience === "emergency_broadcast" || notificationType === "emergency_broadcast"
    ? "urgent"
    : "standard";
  const deepLink = (body.deep_link ?? "").trim().slice(0, 64);

  if (title.length < 3 || messageBody.length < 5) {
    return c.json({ error: "Campaign title and body are required." }, 400);
  }
  if ((audience === "single_patient" || audience === "single_doctor") && !/^[0-9a-f-]{36}$/i.test(targetUserId)) {
    return c.json({ error: "A valid target user UUID is required for targeted campaigns." }, 400);
  }

  const dispatchId = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `cmp-${Date.now()}`;
  let pushDelivery: {
    configured: boolean;
    targets: number;
    sent: number;
    failed: number;
    remote_mirror_synced?: boolean;
    error?: string;
  } = { configured: false, targets: 0, sent: 0, failed: 0 };

  if (body.mode === "send_now") {
    pushDelivery = await dispatchCampaignPayload(ctx, {
      campaignId: dispatchId,
      title,
      body: messageBody,
      audience,
      targetUserId: targetUserId || null,
      notificationType,
      deepLink,
      priority,
    });
  }

  const baseRecord = {
    title,
    body: messageBody,
    audience,
    target_user_id: targetUserId || null,
    status: body.mode === "send_now" ? "sent" : "draft",
    sent_count: body.mode === "send_now" ? pushDelivery.sent : 0,
    failed_count: body.mode === "send_now" ? pushDelivery.failed : 0,
    created_by: ctx.identity.admin.id,
  };
  const inserted = await ctx.clients.admin
    .insert<{ id: string }>("admin_notification_campaigns", {
      ...baseRecord,
      notification_type: notificationType,
      deep_link: deepLink || null,
      priority,
    })
    .catch(async () => {
      const safeAudience = audience === "both_apps" ? "emergency_broadcast" : audience;
      return ctx.clients.admin.insert<{ id: string }>("admin_notification_campaigns", {
        ...baseRecord,
        audience: safeAudience,
      });
    });

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: body.mode === "send_now" ? "comms.campaign_dispatched" : "comms.campaign_drafted",
    moduleKey: "communication",
    targetProject: "admin",
    targetId: inserted[0]?.id ?? null,
    newValue: {
      title,
      audience,
      notification_type: notificationType,
      deep_link: deepLink || null,
      priority,
      mode: body.mode ?? "draft",
      push_delivery: pushDelivery,
    },
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, campaign: inserted[0] ?? null, push_delivery: pushDelivery }, 201);
});

commsRoutes.post("/campaigns/:id/resend", async (c) => {
  const ctx = c.get("adminCtx");
  const campaignId = c.req.param("id");
  await enforcePermission(ctx, "comms.send", {
    action: "comms.campaign_resend",
    moduleKey: "communication",
    targetProject: "admin",
    targetId: campaignId,
  });

  const rows = await ctx.clients.admin.select<{
    id: string;
    title: string;
    body: string;
    audience: "all_patients" | "all_doctors" | "both_apps" | "single_patient" | "single_doctor" | "emergency_broadcast";
    target_user_id: string | null;
    notification_type?: string;
    deep_link?: string | null;
    priority?: "standard" | "urgent";
  }>("admin_notification_campaigns", { id: `eq.${campaignId}`, limit: "1" });
  const existing = rows[0];
  if (!existing) {
    return c.json({ error: "Campaign not found." }, 404);
  }

  const dispatchId = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${campaignId}-${Date.now()}`;
  const pushDelivery = await dispatchCampaignPayload(ctx, {
    campaignId: dispatchId,
    title: existing.title,
    body: existing.body,
    audience: existing.audience ?? "both_apps",
    targetUserId: existing.target_user_id ?? null,
    notificationType: existing.notification_type ?? "announcement",
    deepLink: existing.deep_link ?? "",
    priority: existing.priority === "urgent" ? "urgent" : "standard",
  });

  await ctx.clients.admin
    .update("admin_notification_campaigns", { id: `eq.${campaignId}` }, {
      status: "sent",
      sent_count: pushDelivery.sent,
      failed_count: pushDelivery.failed,
    })
    .catch(() => undefined);

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "comms.campaign_dispatched",
    moduleKey: "communication",
    targetProject: "admin",
    targetId: campaignId,
    newValue: { push_delivery: pushDelivery },
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, push_delivery: pushDelivery });
});

commsRoutes.post("/moderation/:id/decide", async (c) => {
  const ctx = c.get("adminCtx");
  const reportId = c.req.param("id");
  await enforcePermission(ctx, "comms.moderate", {
    action: "comms.moderate_report",
    moduleKey: "communication",
    targetProject: "admin",
    targetId: reportId,
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    status?: "under_review" | "warned" | "blocked" | "dismissed";
    resolution_note?: string;
  };
  if (!body.status || !["under_review", "warned", "blocked", "dismissed"].includes(body.status)) {
    return c.json({ error: "Invalid moderation status." }, 400);
  }

  await ctx.clients.admin.update("admin_moderation_reports", { id: `eq.${reportId}` }, {
    status: body.status,
    handled_by: ctx.identity.admin.id,
    resolution_note: (body.resolution_note ?? "").trim() || null,
    updated_at: new Date().toISOString(),
  });

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `comms.moderation_${body.status}`,
    moduleKey: "communication",
    targetProject: "admin",
    targetId: reportId,
    newValue: { status: body.status, resolution_note: body.resolution_note },
    reason: body.resolution_note ?? null,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, id: reportId, status: body.status });
});

/* ============================================================================
 * 5) Support & Escalations
 * ========================================================================== */
supportRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "support.view", { action: "support.list", moduleKey: "support" });

  const { patient, doctor, admin } = ctx.clients;
  const safeSupportSelect = "id,user_id,category,status,created_at,updated_at";
  const [patientTickets, doctorTickets, caseNotes] = await Promise.all([
    patient.select<Record<string, unknown>>("support_requests", { select: safeSupportSelect, order: "created_at.desc", limit: "60" }).catch(() => []),
    doctor.select<Record<string, unknown>>("support_requests", { select: safeSupportSelect, order: "created_at.desc", limit: "60" }).catch(() => []),
    admin.select("admin_support_case_notes", { select: "*", order: "created_at.desc", limit: "100" }).catch(() => []),
  ]);

  const combined: Array<Record<string, unknown> & { source_project: "patient" | "doctor" }> = [
    ...patientTickets.map((t) => ({ ...t, source_project: "patient" as const })),
    ...doctorTickets.map((t) => ({ ...t, source_project: "doctor" as const })),
  ];
  const unified = combined.sort((a, b) => String(b["created_at"] ?? "").localeCompare(String(a["created_at"] ?? "")));

  return c.json({ tickets: unified, case_notes: caseNotes });
});

supportRoutes.get("/:source/:id", async (c) => {
  const ctx = c.get("adminCtx");
  const source = c.req.param("source");
  const ticketId = c.req.param("id");
  await enforcePermission(ctx, "support.view", {
    action: "support.case_detail",
    moduleKey: "support",
    targetProject: source === "doctor" ? "doctor" : "patient",
    targetId: ticketId,
  });
  if (source !== "patient" && source !== "doctor") {
    return c.json({ error: "source must be 'patient' or 'doctor'." }, 400);
  }

  const client = source === "doctor" ? ctx.clients.doctor : ctx.clients.patient;
  const ticketRows = await client
    .select<Record<string, unknown>>("support_requests", {
      id: `eq.${ticketId}`,
      select: "id,user_id,category,status,created_at,updated_at",
      limit: "1",
    })
    .catch(() => []);
  const ticket = ticketRows[0] ?? null;
  if (!ticket) {
    return c.json({ error: "Support ticket not found." }, 404);
  }

  const userId = String(ticket["user_id"] ?? "");
  const canViewFinance = ctx.identity.effectivePermissions.includes("finance.view");
  const [userProfileRows, consultations, walletTxs, caseNotes] = await Promise.all([
    userId
      ? client
          .select(
            source === "doctor" ? "doctor_profiles" : "patient_profiles",
            {
              id: `eq.${userId}`,
              select: source === "doctor"
                ? "id,full_name,verification_status,created_at"
                : "id,preferred_language,profile_encrypted,created_at",
              limit: "1",
            },
          )
          .catch(() => [])
      : Promise.resolve([]),
    userId
      ? ctx.clients.doctor
          .select("consultation_requests", {
            [source === "doctor" ? "doctor_id" : "patient_id"]: `eq.${userId}`,
            select: "id,doctor_id,specialty,request_type,status,payment_status,created_at,accepted_at,completed_at",
            order: "created_at.desc",
            limit: "10",
          })
          .catch(() => [])
      : Promise.resolve([]),
    userId && source === "patient" && canViewFinance
      ? ctx.clients.doctor
          .select("patient_wallet_transactions", {
            patient_id: `eq.${userId}`,
            select: "id,entry_type,amount_paise,balance_after_paise,currency,created_at",
            order: "created_at.desc",
            limit: "12",
          })
          .catch(() => [])
      : Promise.resolve([]),
    ctx.clients.admin
      .select("admin_support_case_notes", { support_request_id: `eq.${ticketId}`, order: "created_at.desc", limit: "40" })
      .catch(() => []),
  ]);

  return c.json({
    ticket,
    source_project: source,
    user_profile: userProfileRows[0]
      ? source === "patient"
        ? {
            ...(userProfileRows[0] as Record<string, unknown>),
            full_name: "Patient",
            phone: null,
            date_of_birth: null,
            locality: null,
          }
        : userProfileRows[0]
      : null,
    recent_consultations: consultations,
    recent_wallet_transactions: walletTxs,
    case_notes: caseNotes,
  });
});

supportRoutes.post("/:source/:id/note", async (c) => {
  const ctx = c.get("adminCtx");
  const source = c.req.param("source");
  const ticketId = c.req.param("id");
  await enforcePermission(ctx, "support.respond", {
    action: "support.add_note",
    moduleKey: "support",
    targetProject: source === "doctor" ? "doctor" : "patient",
    targetId: ticketId,
  });

  if (source !== "patient" && source !== "doctor") {
    return c.json({ error: "source must be 'patient' or 'doctor'." }, 400);
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    priority?: "low" | "normal" | "high" | "critical";
    escalation_status?: "none" | "operations" | "finance" | "clinical" | "security";
    internal_note?: string;
    ticket_status?: string;
  };
  const note = (body.internal_note ?? "").trim();
  if (note.length < 3) {
    return c.json({ error: "internal_note (>= 3 chars) is required." }, 400);
  }

  const inserted = await ctx.clients.admin.insert<{ id: string }>("admin_support_case_notes", {
    source_project: source,
    support_request_id: ticketId,
    priority: body.priority ?? "normal",
    escalation_status: body.escalation_status ?? "none",
    assigned_to: ctx.identity.admin.id,
    internal_note: note,
    created_by: ctx.identity.admin.id,
  });

  if (body.ticket_status) {
    const client = source === "doctor" ? ctx.clients.doctor : ctx.clients.patient;
    const updatedTickets = await client
      .update<{ patient_id?: string; doctor_id?: string; user_id?: string; subject?: string }>(
        "support_requests",
        { id: `eq.${ticketId}` },
        { status: body.ticket_status },
      )
      .catch(() => []);
    const row = updatedTickets[0];
    const targetUserId = row?.patient_id ?? row?.doctor_id ?? row?.user_id;
    if (targetUserId) {
      await sendAdminFcmPush(ctx.env, ctx.clients, {
        appTarget: source === "doctor" ? "medlive_doctor" : "medlive_patient",
        userIds: [String(targetUserId)],
        notificationType: "support_update",
        title: "Medlive Support Ticket Updated",
        body: `Your support request${row?.subject ? ` ("${String(row.subject).slice(0, 60)}")` : ""} is now ${body.ticket_status}.`,
        data: {
          ticket_id: ticketId,
          status: body.ticket_status,
          deep_link: source === "doctor" ? "doctor_profile" : "profile",
        },
      }).catch(() => undefined);
    }
  }

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "support.case_note_added",
    moduleKey: "support",
    targetProject: source,
    targetId: ticketId,
    newValue: { priority: body.priority, escalation_status: body.escalation_status, ticket_status: body.ticket_status },
    reason: note,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, note: inserted[0] ?? null }, 201);
});

/* ============================================================================
 * 6) Analytics & CSV/JSON Exports
 * ========================================================================== */
analyticsRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "analytics.view", { action: "analytics.view", moduleKey: "analytics" });

  const { patient, doctor } = ctx.clients;
  const [patients, doctors, consultations, prescriptions, aiLogs, walkDaily] = await Promise.all([
    patient.select<{ created_at: string }>("patient_profiles", { select: "id,created_at", order: "created_at.desc", limit: "250" }).catch(() => []),
    doctor.select<{ verification_status: string; created_at: string }>("doctor_profiles", { select: "id,verification_status,created_at", limit: "250" }).catch(() => []),
    doctor.select<{ status: string; patient_price_paise?: number; platform_fee_paise?: number; specialty?: string; created_at: string }>("consultation_requests", { select: "id,status,patient_price_paise,platform_fee_paise,specialty,created_at", order: "created_at.desc", limit: "250" }).catch(() => []),
    doctor.select<{ id: string; created_at: string }>("prescriptions", { select: "id,created_at", limit: "250" }).catch(() => []),
    patient.select<{ id: string; urgency_level?: string; created_at: string }>("carecore_ai_logs", { select: "id,urgency_level,created_at", limit: "250" }).catch(() => []),
    patient.select<{ activity_date: string; steps: number; coins_awarded: number }>("patient_walk_daily_logs", { select: "activity_date,steps,coins_awarded", order: "activity_date.desc", limit: "250" }).catch(() => []),
  ]);

  const byDay: Record<string, { date: string; consultations: number; completed: number; revenue_paise: number }> = {};
  const bySpecialty: Record<string, number> = {};
  for (const row of consultations) {
    const day = String(row.created_at ?? "").slice(0, 10) || "unknown";
    let bucket = byDay[day];
    if (!bucket) {
      bucket = { date: day, consultations: 0, completed: 0, revenue_paise: 0 };
      byDay[day] = bucket;
    }
    bucket.consultations += 1;
    if (row.status === "completed") {
      bucket.completed += 1;
      bucket.revenue_paise += Number(row.platform_fee_paise ?? row.patient_price_paise ?? 0);
    }
    const spec = String(row.specialty ?? "General Medicine");
    bySpecialty[spec] = (bySpecialty[spec] ?? 0) + 1;
  }

  return c.json({
    funnel: {
      total_patients: patients.length,
      total_doctors: doctors.length,
      verified_doctors: doctors.filter((d) => d.verification_status === "verified").length,
      total_consultations: consultations.length,
      completed_consultations: consultations.filter((r) => r.status === "completed").length,
      prescriptions_issued: prescriptions.length,
      carecore_ai_queries: aiLogs.length,
      walk_earn_steps_sampled: walkDaily.reduce((s, d) => s + Number(d.steps ?? 0), 0),
    },
    daily_series: Object.values(byDay).sort((a, b) => a.date.localeCompare(b.date)).slice(-14),
    by_specialty: bySpecialty,
  });
});

function safeCsvCell(value: unknown): string {
  let text = value == null ? "" : String(value);
  // Spreadsheet programs may execute formulas in cells beginning with these characters.
  if (/^[\u0000-\u0020\uFEFF]*[=+@-]/.test(text)) text = "'" + text;
  return `"${text.replace(/"/g, '""')}"`;
}

analyticsRoutes.get("/export", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "analytics.export", { action: "analytics.export_report", moduleKey: "analytics" });

  const format = (c.req.query("format") ?? "json").toLowerCase();
  const rows = await ctx.clients.doctor
    .select<{ id: string; status: string; request_type?: string; specialty?: string; patient_price_paise?: number; platform_fee_paise?: number; created_at: string }>(
      "consultation_requests",
      {
        select: "id,status,request_type,specialty,patient_price_paise,platform_fee_paise,created_at",
        order: "created_at.desc",
        limit: "500",
      },
    )
    .catch(() => []);

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `analytics.export_${format}`,
    moduleKey: "analytics",
    targetProject: "doctor",
    newValue: { row_count: rows.length, format },
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  if (format === "csv") {
    const columns = ["id", "status", "request_type", "specialty", "patient_price_paise", "platform_fee_paise", "created_at"];
    const header = columns.map(safeCsvCell).join(",");
    const lines = rows.map((r) => [
      r.id,
      r.status,
      r.request_type ?? "",
      r.specialty ?? "",
      r.patient_price_paise ?? 0,
      r.platform_fee_paise ?? 0,
      r.created_at,
    ].map(safeCsvCell).join(","));
    return new Response([header, ...lines].join("\n"), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="medlive-consultations-export.csv"',
      },
    });
  }

  return c.json({ exported_at: new Date().toISOString(), rows });
});

/* ============================================================================
 * 7) Versioned App Config & Feature Flags
 * ========================================================================== */
async function syncAppConfigToDoctor(
  ctx: {
    clients: {
      doctor: {
        select?: <T>(table: string, query?: Record<string, string>) => Promise<T[]>;
        upsert: <T>(table: string, payload: Record<string, unknown>, onConflict?: string) => Promise<T[]>;
      };
    };
  },
  appTarget: string,
  config: Record<string, unknown>,
): Promise<void> {
  let preservedNotifications: unknown;
  if (ctx.clients.doctor.select) {
    const existingRows = await ctx.clients.doctor
      .select<{ config?: Record<string, unknown> }>("app_remote_configs", {
        app_target: `eq.${appTarget}`,
        select: "config",
        limit: "1",
      });
    preservedNotifications = existingRows[0]?.config?.recent_notifications;
  }
  const safeNotification = (item: unknown): item is Record<string, unknown> =>
    Boolean(
      item &&
      typeof item === "object" &&
      !["single_patient", "single_doctor"].includes(String((item as Record<string, unknown>).audience ?? "")) &&
      !(item as Record<string, unknown>).target_user_id
    );
  const previousPublic = Array.isArray(preservedNotifications)
    ? preservedNotifications.filter(safeNotification)
    : [];
  const incomingPublic = Array.isArray(config.recent_notifications)
    ? config.recent_notifications.filter(safeNotification)
    : [];
  const notificationById = new Map<string, Record<string, unknown>>();
  for (const item of [...incomingPublic, ...previousPublic]) {
    const id = String(item.id ?? "");
    if (id && !notificationById.has(id)) notificationById.set(id, item);
  }
  const mergedConfig = {
    ...config,
    recent_notifications: Array.from(notificationById.values()).slice(0, 15),
  };
  await ctx.clients.doctor
    .upsert(
      "app_remote_configs",
      {
        app_target: appTarget,
        config: mergedConfig,
        updated_at: new Date().toISOString(),
      },
      "app_target",
    );
}

async function syncAppConfigOrRestore(
  ctx: {
    clients: {
      admin: {
        rpc: <T>(functionName: string, args: Record<string, unknown>) => Promise<T>;
      };
      doctor: {
        select?: <T>(table: string, query?: Record<string, string>) => Promise<T[]>;
        upsert: <T>(table: string, payload: Record<string, unknown>, onConflict?: string) => Promise<T[]>;
      };
    };
  },
  appTarget: string,
  nextVersion: number,
  nextConfig: Record<string, unknown>,
  previous: { version_num: number; config: Record<string, unknown> } | null,
): Promise<void> {
  try {
    await syncAppConfigToDoctor(ctx, appTarget, nextConfig);
    return;
  } catch (syncError) {
    if (!previous) {
      throw new Error(
        `Configuration v${nextVersion} was activated in Admin, but Doctor remote configuration sync failed and there was no previous active version to restore. Manual reconciliation is required. ${syncError instanceof Error ? syncError.message : "Unknown sync failure"}`,
      );
    }

    try {
      const restoredRaw = await ctx.clients.admin.rpc<Record<string, unknown> | Record<string, unknown>[]>(
        "admin_activate_app_config_version",
        { p_app_target: appTarget, p_version_num: previous.version_num },
      );
      const restored = Array.isArray(restoredRaw) ? restoredRaw[0] : restoredRaw;
      if (!restored || typeof restored.version_num !== "number") {
        throw new Error("The previous Admin configuration version was not restored.");
      }
    } catch (restoreError) {
      throw new Error(
        `Doctor remote configuration sync failed for v${nextVersion}, and restoring Admin's previous active version also failed. Manual reconciliation is required. ${restoreError instanceof Error ? restoreError.message : "Unknown restore failure"}`,
      );
    }

    try {
      await syncAppConfigToDoctor(ctx, appTarget, previous.config);
    } catch (restoreSyncError) {
      throw new Error(
        `Admin was rolled back to configuration v${previous.version_num}, but restoring the Doctor remote configuration also failed. Manual reconciliation is required. ${restoreSyncError instanceof Error ? restoreSyncError.message : "Unknown restore sync failure"}`,
      );
    }

    throw new Error(
      `Doctor remote configuration sync failed. Admin was restored to the previous active version v${previous.version_num}; the change was not published. ${syncError instanceof Error ? syncError.message : "Unknown sync failure"}`,
    );
  }
}

configRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "config.view", { action: "config.view", moduleKey: "app_config" });

  const versions = await ctx.clients.admin
    .select<{ app_target: string; version_num: number; is_active: boolean; [k: string]: unknown }>("admin_app_configs", {
      select: "*",
      order: "version_num.desc",
      limit: "40",
    })
    .catch(() => []);

  return c.json({
    medlive_patient: versions.filter((v) => v.app_target === "medlive_patient"),
    medlive_doctor: versions.filter((v) => v.app_target === "medlive_doctor"),
  });
});

configRoutes.post("/update", async (c) => {
  const ctx = c.get("adminCtx");
  const body = (await c.req.json().catch(() => ({}))) as {
    app_target?: "medlive_patient" | "medlive_doctor";
    config?: Record<string, unknown>;
    change_summary?: string;
    includes_pricing_change?: boolean;
  };

  if (body.app_target !== "medlive_patient" && body.app_target !== "medlive_doctor") {
    return c.json({ error: "app_target must be 'medlive_patient' or 'medlive_doctor'." }, 400);
  }
  const summary = (body.change_summary ?? "").trim();
  if (summary.length < 5 || !body.config) {
    return c.json({ error: "config object and change_summary (>= 5 chars) are required." }, 400);
  }

  const existing = await ctx.clients.admin.select<{ version_num: number; is_active: boolean; config: Record<string, unknown> }>(
    "admin_app_configs",
    { app_target: `eq.${body.app_target}`, order: "version_num.desc", limit: "5" },
  );
  const active = existing.find((r) => r.is_active) ?? existing[0];
  const touchesPricing =
    Boolean(body.includes_pricing_change) ||
    appConfigChangesPricing(active?.config, body.config);

  if (touchesPricing) {
    await enforcePermission(ctx, "config.pricing_change", {
      action: "config.pricing_change_request",
      moduleKey: "app_config",
      targetProject: "admin",
      targetId: body.app_target,
    });
    const approval = await createApprovalRequest(ctx, {
      actionKey: "config.pricing_change",
      moduleKey: "app_config",
      targetProject: "admin",
      targetId: body.app_target,
      summary: `Pricing/fee config change on ${body.app_target}: ${summary}`,
      reason: summary,
      previousState: active?.config ?? null,
      payload: { app_target: body.app_target, config: body.config, change_summary: summary },
    });
    return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
  }

  await enforcePermission(ctx, "config.update", {
    action: "config.update",
    moduleKey: "app_config",
    targetProject: "admin",
    targetId: body.app_target,
  });

  const createdRaw = await ctx.clients.admin.rpc<Record<string, unknown> | Record<string, unknown>[]>(
    "admin_create_active_app_config_version",
    {
      p_app_target: body.app_target,
      p_config: body.config,
      p_change_summary: summary,
      p_approval_id: null,
      p_created_by: ctx.identity.admin.id,
    },
  );
  const created = Array.isArray(createdRaw) ? createdRaw[0] : createdRaw;
  if (!created || !created.config || typeof created.version_num !== "number") {
    return c.json({ error: "The configuration could not be activated. The previous active version was preserved." }, 409);
  }

  await syncAppConfigOrRestore(
    ctx,
    body.app_target,
    created.version_num,
    created.config as Record<string, unknown>,
    active ? { version_num: active.version_num, config: active.config } : null,
  );

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "config.version_published",
    moduleKey: "app_config",
    targetProject: "admin",
    targetId: `${body.app_target}@v${created.version_num}`,
    previousValue: active?.config ?? null,
    newValue: created.config as Record<string, unknown>,
    reason: summary,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, version: created });
});

const PRICING_CONFIG_KEYS = [
  "consultation_fee_inr",
  "consultation_fee_paise",
  "doctor_payout_inr",
  "doctor_payout_pct",
  "platform_fee_inr",
  "platform_fee_paise",
] as const;

function appConfigChangesPricing(
  previous: Record<string, unknown> | null | undefined,
  next: Record<string, unknown> | null | undefined,
): boolean {
  return PRICING_CONFIG_KEYS.some((key) =>
    JSON.stringify(previous?.[key] ?? null) !== JSON.stringify(next?.[key] ?? null)
  );
}

configRoutes.post("/rollback", async (c) => {
  const ctx = c.get("adminCtx");
  const body = (await c.req.json().catch(() => ({}))) as {
    app_target?: "medlive_patient" | "medlive_doctor";
    version_num?: number;
    reason?: string;
  };
  const reason = (body.reason ?? "").trim();
  if (!body.app_target || !Number.isInteger(body.version_num) || Number(body.version_num) <= 0 || reason.length < 5) {
    return c.json({ error: "app_target, valid version_num and a reason of at least 5 characters are required." }, 400);
  }

  const versions = await ctx.clients.admin.select<{
    version_num: number;
    is_active: boolean;
    config: Record<string, unknown>;
  }>("admin_app_configs", {
    app_target: `eq.${body.app_target}`,
    order: "version_num.desc",
    limit: "100",
  });
  const target = versions.find((version) => version.version_num === Number(body.version_num));
  const active = versions.find((version) => version.is_active);
  if (!target || !target.config || typeof target.config !== "object") {
    return c.json({ error: "The requested configuration version was not found." }, 404);
  }

  if (appConfigChangesPricing(active?.config, target.config)) {
    await enforcePermission(ctx, "config.pricing_change", {
      action: "config.pricing_rollback_request",
      moduleKey: "app_config",
      targetProject: "admin",
      targetId: body.app_target,
    });
    const approval = await createApprovalRequest(ctx, {
      actionKey: "config.pricing_change",
      moduleKey: "app_config",
      targetProject: "admin",
      targetId: body.app_target,
      summary: `Rollback ${body.app_target} configuration to v${target.version_num}, including pricing changes`,
      reason,
      previousState: active?.config ?? null,
      payload: {
        app_target: body.app_target,
        rollback_version_num: target.version_num,
        change_summary: reason,
      },
    });
    return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
  }

  await enforcePermission(ctx, "config.update", {
    action: "config.rollback",
    moduleKey: "app_config",
    targetProject: "admin",
    targetId: body.app_target,
  });
  const activatedRaw = await ctx.clients.admin.rpc<Record<string, unknown> | Record<string, unknown>[]>(
    "admin_activate_app_config_version",
    { p_app_target: body.app_target, p_version_num: target.version_num },
  );
  const activated = Array.isArray(activatedRaw) ? activatedRaw[0] : activatedRaw;
  if (!activated || !activated.config || typeof activated.version_num !== "number") {
    return c.json({ error: "The requested configuration version could not be activated. The existing active version was preserved." }, 409);
  }
  await syncAppConfigOrRestore(
    ctx,
    body.app_target,
    activated.version_num,
    activated.config as Record<string, unknown>,
    active ? { version_num: active.version_num, config: active.config } : null,
  );

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "config.rollback_executed",
    moduleKey: "app_config",
    targetProject: "admin",
    targetId: `${body.app_target}@v${target.version_num}`,
    previousValue: active?.config ?? null,
    newValue: activated.config as Record<string, unknown>,
    reason,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, active: activated });
});

/* ============================================================================
 * 8) Infrastructure, Supabase, Cloudflare Workers & R2 Health
 * ========================================================================== */
infraRoutes.get("/health", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "infra.view", { action: "infra.health_view", moduleKey: "infrastructure" });

  const [adminHealth, patientHealth, doctorHealth, authHealth, incidents] = await Promise.all([
    ctx.clients.admin.ping(),
    ctx.clients.patient.ping(),
    ctx.clients.doctor.ping(),
    ctx.clients.admin.pingAuth(),
    ctx.clients.admin.select("admin_incidents", { select: "*", order: "created_at.desc", limit: "30" }).catch(() => []),
  ]);

  const r2Configured = Boolean(ctx.env.R2_BUCKET_NAME && ctx.env.R2_ACCOUNT_ID && ctx.env.R2_ACCESS_KEY_ID);

  return c.json({
    checked_at: new Date().toISOString(),
    environment: ctx.env.ENVIRONMENT,
    services: [
      { id: "supabase_admin", name: "Admin Control Plane Database", ...adminHealth, ok: adminHealth.healthy },
      { id: "supabase_patient", name: "Medlive Patient Database", ...patientHealth, ok: patientHealth.healthy },
      { id: "supabase_doctor", name: "Medlive Doctor Database", ...doctorHealth, ok: doctorHealth.healthy },
      { id: "supabase_auth", name: "Admin Email & Password Authentication", ...authHealth, ok: authHealth.healthy },
      {
        id: "cloudflare_access",
        name: "Cloudflare Access & Biometric MFA",
        configured: Boolean(ctx.env.CF_ACCESS_TEAM_DOMAIN && ctx.env.CF_ACCESS_AUD),
        ok: Boolean(ctx.claims.mfaVerified),
        latencyMs: null,
        detail: ctx.claims.mfaVerified ? "Signed Access assertion verified. Biometric MFA evidence present for this request." : "No verified biometric MFA evidence on this request.",
      },
      {
        id: "r2_private_files",
        name: "Cloudflare R2 Private Files",
        configured: r2Configured,
        ok: r2Configured ? null : false,
        latencyMs: null,
        detail: r2Configured ? "Credentials are configured, but a read-only bucket probe is not yet wired." : "R2 bucket, account, or access-key configuration is missing. Storage health is not verified.",
      },
    ],
    secret_readiness: [
      { key: "ADMIN_SUPABASE_SERVICE_ROLE_KEY", configured: Boolean(ctx.env.ADMIN_SUPABASE_SERVICE_ROLE_KEY) },
      { key: "PATIENT_SUPABASE_SERVICE_ROLE_KEY", configured: Boolean(ctx.env.PATIENT_SUPABASE_SERVICE_ROLE_KEY) },
      { key: "DOCTOR_SUPABASE_SERVICE_ROLE_KEY", configured: Boolean(ctx.env.DOCTOR_SUPABASE_SERVICE_ROLE_KEY) },
      { key: "CF_ACCESS_TEAM_DOMAIN", configured: Boolean(ctx.env.CF_ACCESS_TEAM_DOMAIN) },
      { key: "CF_ACCESS_AUD", configured: Boolean(ctx.env.CF_ACCESS_AUD) },
      { key: "PAYMENT_PROVIDER_WEBHOOK_SECRET", configured: Boolean(ctx.env.PAYMENT_PROVIDER_WEBHOOK_SECRET) },
    ],
    incidents,
  });
});

infraRoutes.post("/incidents", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "infra.view", { action: "infra.incident_create", moduleKey: "infrastructure", targetProject: "system" });

  const body = (await c.req.json().catch(() => ({}))) as {
    severity?: "info" | "warning" | "critical";
    component?: string;
    title?: string;
    detail?: string;
  };
  const title = (body.title ?? "").trim();
  const detail = (body.detail ?? "").trim();
  const component = (body.component ?? "").trim();
  if (!component || title.length < 4 || detail.length < 4) {
    return c.json({ error: "component, title and detail are required." }, 400);
  }

  const inserted = await ctx.clients.admin.insert("admin_incidents", {
    severity: body.severity ?? "warning",
    component,
    title,
    detail,
    status: "open",
  });

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "infra.incident_reported",
    moduleKey: "infrastructure",
    targetProject: "system",
    newValue: { severity: body.severity ?? "warning", component, title },
    reason: detail,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, incident: inserted[0] ?? null }, 201);
});

infraRoutes.post("/incidents/:id/ack", async (c) => {
  const ctx = c.get("adminCtx");
  const incidentId = c.req.param("id");
  await enforcePermission(ctx, "infra.view", { action: "infra.incident_ack", moduleKey: "infrastructure", targetId: incidentId });

  const body = (await c.req.json().catch(() => ({}))) as { status?: "acknowledged" | "resolved" };
  const nextStatus = body.status === "resolved" ? "resolved" : "acknowledged";

  await ctx.clients.admin.update("admin_incidents", { id: `eq.${incidentId}` }, {
    status: nextStatus,
    acknowledged_by: ctx.identity.admin.id,
    resolved_at: nextStatus === "resolved" ? new Date().toISOString() : null,
  });

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `infra.incident_${nextStatus}`,
    moduleKey: "infrastructure",
    targetProject: "system",
    targetId: incidentId,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, id: incidentId, status: nextStatus });
});

/* ============================================================================
 * 9) Security, Team RBAC, Sessions & Two-Person Approvals Executor
 * ========================================================================== */
securityRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  const canTeam = ctx.identity.effectivePermissions.includes("security.team_manage");
  const canApprovals = ctx.identity.effectivePermissions.includes("security.approvals_review");
  if (!canTeam && !canApprovals) {
    await enforcePermission(ctx, "security.approvals_review", { action: "security.view", moduleKey: "security" });
  }

  const { admin } = ctx.clients;
  const [users, invitations, sessions, approvals, overrides] = await Promise.all([
    admin.select("admin_users", {
      select: "id,email,full_name,role_key,status,passkey_enrolled,mfa_enforced,access_expires_at,session_revoked_at,last_login_at,last_mfa_at,created_at",
      order: "created_at.desc", limit: "100",
    }).catch(() => []),
    admin.select("admin_invitations", { select: "id,email,full_name,role_key,status,expires_at,accepted_at,created_at", order: "created_at.desc", limit: "50" }).catch(() => []),
    admin.select("admin_sessions", {
      select: "id,admin_user_id,device_label,auth_method,ip_address,mfa_verified_at,expires_at,revoked_at,created_at",
      order: "created_at.desc", limit: "100",
    }).catch(() => []),
    admin.select("admin_approval_requests", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
    admin.select("admin_user_permission_overrides", { select: "*", order: "created_at.desc", limit: "60" }).catch(() => []),
  ]);

  return c.json({
    roles: ADMIN_ROLES,
    permissions: PERMISSION_CATALOG,
    admin_users: users,
    invitations,
    sessions,
    approvals,
    overrides,
  });
});

securityRoutes.post("/invite", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "security.team_manage", { action: "security.invite_admin", moduleKey: "security", targetProject: "admin" });

  const body = (await c.req.json().catch(() => ({}))) as { email?: string; full_name?: string; role_key?: AdminRoleKey };
  const email = (body.email ?? "").trim().toLowerCase();
  const fullName = (body.full_name ?? "").trim();
  const roleKey = body.role_key;
  const selectedRole = ADMIN_ROLES.find((role) => role.key === roleKey);

  const [emailLocalPart, emailDomain] = email.split("@");
  const validEmail = Boolean(
    emailLocalPart && emailDomain && emailDomain.includes(".") && !email.includes(" "),
  );
  if (!validEmail || fullName.length < 2 || fullName.length > 120 || !selectedRole) {
    return c.json({ error: "Valid email, full name (2 to 120 characters), and an existing role are required." }, 400);
  }
  if (roleKey === "owner_root") {
    return c.json({ error: "Owner / Root Admin is reserved for the original system owner and cannot be assigned to staff." }, 403);
  }
  if (selectedRole.privileged && ctx.identity.admin.role_key !== "owner_root") {
    return c.json({ error: "Only the Owner / Root Admin can invite staff into privileged roles." }, 403);
  }

  const existingUsers = await ctx.clients.admin.select<{ id: string; status: string }>("admin_users", { email: `eq.${email}`, limit: "1" });
  if (existingUsers.length) {
    return c.json({ error: `An admin account for ${email} already exists (${existingUsers[0]?.status ?? "unknown"}). Revoke or resolve that account before sending another invitation.` }, 409);
  }

  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const rawToken = Array.from(tokenBytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawToken));
  const tokenHash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");

  const [adminUser] = await ctx.clients.admin.insert<{ id: string; status: string }>("admin_users", {
    email,
    full_name: fullName,
    role_key: roleKey,
    status: "invited",
    invited_by: ctx.identity.admin.id,
    passkey_enrolled: false,
    mfa_enforced: true,
  });
  if (!adminUser) return c.json({ error: "Could not create the invited admin record." }, 500);

  let inviteId: string | null = null;
  try {
    const [invite] = await ctx.clients.admin.insert<{ id: string }>("admin_invitations", {
      email, full_name: fullName, role_key: roleKey, token_hash: tokenHash,
      invited_by: ctx.identity.admin.id, status: "pending", expires_at: expiresAt,
    });
    inviteId = invite?.id ?? null;
    if (!inviteId) throw new Error("Could not create the one-time invitation record.");

    const redirectTo = `https://admin.medlive.tech/?invite_token=${encodeURIComponent(rawToken)}`;
    await ctx.clients.admin.inviteAuthUserByEmail(email, { full_name: fullName, role_key: roleKey }, redirectTo);
  } catch (error) {
    if (inviteId) await ctx.clients.admin.delete("admin_invitations", { id: `eq.${inviteId}` }).catch(() => undefined);
    await ctx.clients.admin.delete("admin_users", { id: `eq.${adminUser.id}` }).catch(() => undefined);
    console.error("Medlive admin invitation failed:", error);
    return c.json({ error: "The staff invitation email could not be sent. Check the Admin Supabase Auth email provider and redirect URL configuration, then try again." }, 502);
  }

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "security.admin_invited",
    moduleKey: "security",
    targetProject: "admin",
    targetId: email,
    newValue: { email, full_name: fullName, role_key: roleKey, status: "invited" },
    reason: "Staff invitation email sent through Supabase Auth",
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, invitation_sent: true, email, role_key: roleKey, expires_at: expiresAt }, 201);
});

securityRoutes.post("/invitations/accept", async (c) => {
  const ctx = c.get("adminCtx");
  if (!ctx.claims.mfaVerified || !ctx.claims.accessSub) {
    return c.json({ error: "Complete Cloudflare biometric verification before activating this admin account." }, 403);
  }
  const body = (await c.req.json().catch(() => ({}))) as { token?: string };
  const rawToken = (body.token ?? "").trim();
  if (rawToken.length < 16) {
    return c.json({ error: "A valid invitation token is required." }, 400);
  }

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawToken));
  const tokenHash = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  const nowIso = new Date().toISOString();

  // Atomically claim the pending invitation matching the authenticated CF Access identity
  const claimedInvites = await ctx.clients.admin.update<{ id: string; role_key: AdminRoleKey; full_name: string; expires_at: string }>(
    "admin_invitations",
    {
      email: `eq.${ctx.claims.email}`,
      token_hash: `eq.${tokenHash}`,
      status: "eq.pending",
      expires_at: `gt.${nowIso}`,
    },
    {
      status: "accepted",
      accepted_at: nowIso,
    },
  );
  const invite = claimedInvites[0];
  if (!invite) {
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "security.invitation_accept_denied",
      moduleKey: "security",
      targetProject: "admin",
      targetId: ctx.claims.email,
      ipAddress: ctx.ipAddress,
      result: "denied",
      errorDetail: "Invalid, expired, or mismatched invitation token",
    });
    return c.json({ error: "Invalid, expired, or mismatched invitation token." }, 403);
  }

  const activated = await ctx.clients.admin.update("admin_users", { email: `eq.${ctx.claims.email}` }, {
    role_key: invite.role_key,
    full_name: invite.full_name,
    status: "active",
    cf_access_sub: ctx.claims.accessSub,
    passkey_enrolled: ctx.claims.mfaVerified,
    mfa_enforced: true,
    last_login_at: nowIso,
    last_mfa_at: nowIso,
  });

  await recordAuditLog(ctx.clients, {
    admin: { ...ctx.identity.admin, role_key: invite.role_key },
    action: "security.invitation_accepted",
    moduleKey: "security",
    targetProject: "admin",
    targetId: ctx.claims.email,
    newValue: { status: "active", role_key: invite.role_key },
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, admin_user: activated[0] ?? null });
});

securityRoutes.post("/users/:id/role-propose", async (c) => {
  const ctx = c.get("adminCtx");
  const targetAdminId = c.req.param("id");
  await enforcePermission(ctx, "security.team_manage", {
    action: "security.role_change_request",
    moduleKey: "security",
    targetProject: "admin",
    targetId: targetAdminId,
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    new_role_key?: AdminRoleKey;
    status?: "active" | "suspended" | "revoked";
    reason?: string;
  };
  const reason = (body.reason ?? "").trim();
  const selectedRole = ADMIN_ROLES.find((role) => role.key === body.new_role_key);
  if (!selectedRole || body.new_role_key === "owner_root" || reason.length < 5) {
    return c.json({ error: "Choose an existing staff role other than owner_root and provide a reason of at least 5 characters." }, 400);
  }
  if (selectedRole.privileged && ctx.identity.admin.role_key !== "owner_root") {
    return c.json({ error: "Only Owner / Root Admin can propose assignment of a privileged administrator role." }, 403);
  }

  const approval = await createApprovalRequest(ctx, {
    actionKey: "security.team_manage",
    moduleKey: "security",
    targetProject: "admin",
    targetId: targetAdminId,
    summary: `Assign role '${body.new_role_key}' to admin ${targetAdminId.slice(0, 8)}`,
    reason,
    payload: { target_admin_id: targetAdminId, new_role_key: body.new_role_key, status: body.status ?? "active" },
  });

  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});

securityRoutes.post("/users/:id/override-propose", async (c) => {
  const ctx = c.get("adminCtx");
  const targetAdminId = c.req.param("id");
  await enforcePermission(ctx, "security.team_manage", {
    action: "security.override_request",
    moduleKey: "security",
    targetProject: "admin",
    targetId: targetAdminId,
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    permission_key?: PermissionKey;
    effect?: "allow" | "deny";
    expires_hours?: number | null;
    reason?: string;
  };
  const reason = (body.reason ?? "").trim();
  if (!body.permission_key || (body.effect !== "allow" && body.effect !== "deny") || reason.length < 4) {
    return c.json({ error: "permission_key, effect ('allow' | 'deny'), and reason are required." }, 400);
  }

  const expiresAt =
    body.expires_hours && Number(body.expires_hours) > 0
      ? new Date(Date.now() + Number(body.expires_hours) * 3600 * 1000).toISOString()
      : null;

  const approval = await createApprovalRequest(ctx, {
    actionKey: "security.override_manage",
    moduleKey: "security",
    targetProject: "admin",
    targetId: targetAdminId,
    summary: `Grant '${body.effect}' override for '${body.permission_key}' on admin ${targetAdminId.slice(0, 8)}`,
    reason,
    payload: {
      target_admin_id: targetAdminId,
      permission_key: body.permission_key,
      effect: body.effect,
      expires_at: expiresAt,
      reason,
    },
  });

  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});

securityRoutes.post("/sessions/:id/revoke", async (c) => {
  const ctx = c.get("adminCtx");
  const sessionId = c.req.param("id");
  await enforcePermission(ctx, "security.team_manage", {
    action: "security.revoke_single_session",
    moduleKey: "security",
    targetProject: "admin",
    targetId: sessionId,
  });
  const rows = await ctx.clients.admin.select<{ id: string; admin_user_id: string; revoked_at: string | null }>(
    "admin_sessions", { id: `eq.${sessionId}`, select: "id,admin_user_id,revoked_at", limit: "1" },
  );
  const session = rows[0];
  if (!session) return c.json({ error: "Administrator session not found." }, 404);
  if (session.revoked_at) return c.json({ error: "This session has already been revoked." }, 409);

  const revokedAt = new Date().toISOString();
  const updated = await ctx.clients.admin.update("admin_sessions", { id: `eq.${sessionId}`, revoked_at: "is.null" }, {
    revoked_at: revokedAt,
  });
  if (!updated.length) return c.json({ error: "Session state changed before revocation. Refresh the session list." }, 409);

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "security.single_session_revoked",
    moduleKey: "security",
    targetProject: "admin",
    targetId: sessionId,
    newValue: { admin_user_id: session.admin_user_id, revoked_at: revokedAt },
    ipAddress: ctx.ipAddress,
    result: "success",
  });
  return c.json({ ok: true, session_id: sessionId, revoked_at: revokedAt });
});

securityRoutes.post("/users/:id/revoke-sessions", async (c) => {
  const ctx = c.get("adminCtx");
  const targetAdminId = c.req.param("id");
  await enforcePermission(ctx, "security.team_manage", {
    action: "security.revoke_sessions",
    moduleKey: "security",
    targetProject: "admin",
    targetId: targetAdminId,
  });

  const nowIso = new Date().toISOString();
  await Promise.all([
    ctx.clients.admin.update("admin_users", { id: `eq.${targetAdminId}` }, { session_revoked_at: nowIso }),
    ctx.clients.admin.update("admin_sessions", { admin_user_id: `eq.${targetAdminId}`, revoked_at: "is.null" }, { revoked_at: nowIso }),
  ]);

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "security.sessions_revoked",
    moduleKey: "security",
    targetProject: "admin",
    targetId: targetAdminId,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, revoked_at: nowIso });
});

async function assertNotAdminBeneficiary(
  ctx: AdminRequestContext,
  project: "patient" | "doctor",
  beneficiaryId: string,
  actionLabel: string,
): Promise<void> {
  const adminEmail = ctx.identity.admin.email.trim().toLowerCase();
  if (beneficiaryId === ctx.identity.admin.id) {
    throw new AuthorizationError(403, `An administrator cannot approve an action that benefits their own ${actionLabel}.`);
  }
  const beneficiaryAuth = await ctx.clients[project].getAuthUser(beneficiaryId);
  const beneficiaryEmail = beneficiaryAuth?.email?.trim().toLowerCase() ?? "";
  if (!beneficiaryEmail) {
    throw new AuthorizationError(503, `Could not verify the ${actionLabel} beneficiary identity. The approval was not executed.`);
  }
  if (beneficiaryEmail === adminEmail) {
    throw new AuthorizationError(403, `An administrator cannot approve an action that benefits their own ${actionLabel}.`);
  }
}

async function executeApprovedAction(
  ctx: AdminRequestContext,
  approval: ApprovalRequestRecord,
): Promise<Record<string, unknown>> {
  const p = approval.payload;

  switch (approval.action_key) {
    case "patients.delete": {
      const pid = String(p.patient_id ?? approval.target_id);
      const pidEq = `eq.${pid}`;

      // Permanently erase all Patient Supabase linked records & profile, then delete the Supabase Auth credentials
      await ctx.clients.patient.delete("support_requests", { user_id: pidEq }).catch(() => undefined);
      await ctx.clients.patient.delete("carecore_ai_logs", { patient_id: pidEq }).catch(() => undefined);
      await ctx.clients.patient.delete("patient_walk_daily_logs", { patient_id: pidEq }).catch(() => undefined);
      await ctx.clients.patient.delete("patient_walk_transactions", { patient_id: pidEq }).catch(() => undefined);
      await ctx.clients.patient.delete("patient_walk_withdrawals", { patient_id: pidEq }).catch(() => undefined);
      await ctx.clients.patient.delete("patient_walk_balances", { patient_id: pidEq }).catch(() => undefined);
      await ctx.clients.patient.delete("patient_favorite_doctors", { patient_id: pidEq }).catch(() => undefined);
      await ctx.clients.patient.delete("patient_health_records", { patient_id: pidEq }).catch(() => undefined);
      await ctx.clients.patient.delete("patient_consent_events", { patient_id: pidEq }).catch(() => undefined);
      await ctx.clients.patient.delete("patient_profiles", { id: pidEq });
      await ctx.clients.patient.deleteAuthUser(pid);

      await ctx.clients.admin.upsert(
        "admin_account_restrictions",
        {
          target_project: "patient",
          user_id: pid,
          status: "suspended",
          reason: `Permanent account erasure (${approval.id})`,
          updated_by: ctx.identity.admin.id,
          updated_at: new Date().toISOString(),
        },
        "target_project,user_id",
      );

      return { erased_patient_id: pid, auth_deleted: true };
    }

    case "finance.ledger_adjust": {
      const ledgerType = String(p.ledger_type);
      const targetId = String(p.target_id);
      const signedPaise = Number(p.signed_amount_paise);
      if (!/^[0-9a-f-]{36}$/i.test(targetId) || !Number.isSafeInteger(signedPaise) || signedPaise === 0) {
        throw new AuthorizationError(400, "A valid target UUID and non-zero integer paise adjustment are required.");
      }
      if (ledgerType === "patient_wallet") {
        await assertNotAdminBeneficiary(ctx, "patient", targetId, "patient wallet");
        const rows = await ctx.clients.doctor.rpc<Array<{
          previous_balance_paise: number;
          balance_after_paise: number;
          transaction_id: string;
        }>>("admin_adjust_patient_wallet", {
          p_patient_id: targetId,
          p_adjustment_id: approval.id,
          p_amount_paise: signedPaise,
          p_description: `Admin adjustment (${approval.id.slice(0, 8)}): ${approval.reason}`,
        });
        const result = Array.isArray(rows) ? rows[0] : undefined;
        if (!result) throw new Error("Atomic patient wallet adjustment returned no ledger result.");
        return {
          ledger_type: "patient_wallet",
          previous_balance_paise: Number(result.previous_balance_paise),
          balance_after_paise: Number(result.balance_after_paise),
          transaction_id: result.transaction_id,
        };
      }

      if (ledgerType !== "doctor_ledger") {
        throw new AuthorizationError(400, "Unsupported ledger type.");
      }
      await assertNotAdminBeneficiary(ctx, "doctor", targetId, "doctor ledger");
      const rows = await ctx.clients.doctor.rpc<Array<{
        transaction_id: string;
        doctor_id: string;
        amount_paise: number;
      }>>("admin_adjust_doctor_ledger", {
        p_doctor_id: targetId,
        p_adjustment_id: approval.id,
        p_amount_paise: signedPaise,
        p_description: `Admin adjustment (${approval.id.slice(0, 8)}): ${approval.reason}`,
      });
      const result = Array.isArray(rows) ? rows[0] : undefined;
      if (!result) throw new Error("Idempotent doctor ledger adjustment returned no result.");
      return {
        ledger_type: "doctor_ledger",
        transaction_id: result.transaction_id,
        doctor_id: result.doctor_id,
        amount_paise: Number(result.amount_paise),
      };
    }

    case "finance.payout_approve": {
      const source = String(p.payout_source ?? "doctor_withdrawal");
      if (source !== "doctor_withdrawal" && source !== "walk_withdrawal") {
        throw new AuthorizationError(400, "Unsupported payout source.");
      }
      const payoutId = String(p.payout_id ?? approval.target_id);
      const decision = String(p.decision);
      if (!["approve", "paid", "reject"].includes(decision)) {
        throw new AuthorizationError(400, "Payout decision must be approve, paid or reject.");
      }
      const nextStatus = decision === "approve" ? "processing" : decision === "paid" ? "paid" : "rejected";
      const transferReference = String(p.transfer_reference ?? "").trim();
      if (decision === "paid" && transferReference.length < 6) {
        throw new AuthorizationError(400, "A transfer reference of at least 6 characters is required to settle a payout.");
      }

      if (source === "walk_withdrawal") {
        const payoutRows = await ctx.clients.patient.select<{
          id: string;
          patient_id: string;
          status: string;
        }>("patient_walk_withdrawals", {
          id: `eq.${payoutId}`,
          select: "id,patient_id,status",
          limit: "1",
        });
        const payout = payoutRows[0];
        if (!payout) throw new AuthorizationError(404, "Walk & Earn withdrawal was not found.");
        await assertNotAdminBeneficiary(ctx, "patient", payout.patient_id, "Walk & Earn withdrawal");

        const updatedWalk = await ctx.clients.patient.rpc<Record<string, unknown>>(
          "admin_review_patient_walk_withdrawal",
          {
            p_withdrawal_id: payoutId,
            p_decision: nextStatus,
            p_admin_note: approval.reason,
            p_transfer_reference: transferReference || null,
          },
        );
        const targetPatientId = String(updatedWalk.patient_id ?? "");
        if (targetPatientId) {
          await sendAdminFcmPush(ctx.env, ctx.clients, {
            appTarget: "medlive_patient",
            userIds: [targetPatientId],
            notificationType: "withdrawal_update",
            title: decision === "paid"
              ? "Walk & Earn Payout Settled"
              : decision === "approve"
                ? "Walk & Earn Payout Processing"
                : "Walk & Earn Payout Rejected",
            body: decision === "paid"
              ? "Your Walk & Earn payout has been marked paid."
              : decision === "approve"
                ? "Your Walk & Earn payout has entered processing."
                : `Your Walk & Earn withdrawal was rejected. ${Number(updatedWalk.coins_spent ?? 0)} coins have been returned to your Walk&Earn balance.`,
            data: { withdrawal_id: payoutId, status: nextStatus },
          }).catch(() => undefined);
        }
        return { payout_id: payoutId, status: nextStatus, coins_refunded: decision === "reject" };
      }

      const doctorPayoutRows = await ctx.clients.doctor.select<{
        id: string;
        doctor_id: string;
        status: string;
      }>("doctor_withdrawal_requests", {
        id: `eq.${payoutId}`,
        select: "id,doctor_id,status",
        limit: "1",
      });
      const doctorPayout = doctorPayoutRows[0];
      if (!doctorPayout) throw new AuthorizationError(404, "Doctor withdrawal was not found.");
      await assertNotAdminBeneficiary(ctx, "doctor", doctorPayout.doctor_id, "doctor withdrawal");

      const updatedDoc = await ctx.clients.doctor.rpc<Record<string, unknown>>(
        "admin_review_doctor_withdrawal",
        {
          p_withdrawal_id: payoutId,
          p_decision: nextStatus,
          p_admin_note: approval.reason,
          p_transfer_reference: transferReference || null,
        },
      );
      if (updatedDoc.doctor_id) {
        const amountText = updatedDoc.amount_paise
          ? `₹${(Number(updatedDoc.amount_paise) / 100).toFixed(2)} `
          : "";
        await sendAdminFcmPush(ctx.env, ctx.clients, {
          appTarget: "medlive_doctor",
          userIds: [String(updatedDoc.doctor_id)],
          notificationType: "withdrawal_update",
          title: decision === "paid"
            ? "Doctor Payout Settled"
            : decision === "approve"
              ? "Doctor Payout Processing"
              : "Withdrawal Request Declined",
          body: decision === "paid"
            ? `Your ${amountText}doctor payout has been marked paid.`
            : decision === "approve"
              ? `Your ${amountText}doctor payout has entered processing.`
              : `Your ${amountText}withdrawal request was declined: ${approval.reason}`,
          data: { withdrawal_id: payoutId, status: nextStatus },
        }).catch(() => undefined);
      }
      return { payout_id: payoutId, status: nextStatus };
    }

    case "walk.config_change": {
      const latest = await ctx.clients.admin.select<{ version_num: number }>("admin_walk_reward_configs", {
        select: "version_num",
        order: "version_num.desc",
        limit: "1",
      });
      const nextVer = (latest[0]?.version_num ?? 0) + 1;
      await ctx.clients.admin.update("admin_walk_reward_configs", { is_active: "eq.true" }, { is_active: false });
      await ctx.clients.admin.insert("admin_walk_reward_configs", {
        version_num: nextVer,
        coins_per_1000_steps: Number(p.coins_per_1000_steps ?? 20),
        paise_per_coin: Number(p.paise_per_coin ?? 10),
        daily_step_cap: Number(p.daily_step_cap ?? 30000),
        min_wallet_redeem_coins: Number(p.min_wallet_redeem_coins ?? 50),
        min_payout_withdraw_coins: Number(p.min_payout_withdraw_coins ?? 200),
        is_campaign_paused: Boolean(p.is_campaign_paused),
        is_active: true,
        change_reason: String(p.change_reason ?? approval.reason),
        approval_id: approval.id,
        created_by: approval.requested_by,
      });
      return { walk_config_version: nextVer };
    }

    case "ai.config_change": {
      const publishCareCoreRuntime = async (config: {
        version_num: number;
        model_name: string;
        system_prompt: string;
        rate_limit_per_hour: number;
        is_paused: boolean;
        change_note: string;
      }) => {
        const requestedModel = config.model_name.trim();
        const modelName = /^gemini-[a-z0-9][a-z0-9.-]{2,80}$/i.test(requestedModel)
          ? requestedModel
          : "gemini-2.5-flash";
        await ctx.clients.doctor.upsert(
          "carecore_ai_runtime_config",
          {
            singleton: true,
            version_num: config.version_num,
            model_name: modelName,
            system_prompt: config.system_prompt,
            rate_limit_per_hour: Math.max(1, Math.min(1000, Math.trunc(config.rate_limit_per_hour))),
            token_limit_per_hour: 12000,
            is_paused: config.is_paused,
            change_note: config.change_note,
            updated_at: new Date().toISOString(),
          },
          "singleton",
        );
        return modelName;
      };

      if (p.rollback_version_num !== undefined && p.rollback_version_num !== null) {
        const rollbackVersion = Number(p.rollback_version_num);
        if (!Number.isInteger(rollbackVersion) || rollbackVersion <= 0) {
          throw new AuthorizationError(400, "Invalid CareCore rollback version.");
        }
        const rows = await ctx.clients.admin.select<{
          version_num: number;
          model_name: string;
          system_prompt: string;
          rate_limit_per_hour: number;
          is_paused: boolean;
          change_note: string;
        }>("admin_ai_prompt_versions", {
          version_num: `eq.${rollbackVersion}`,
          select: "version_num,model_name,system_prompt,rate_limit_per_hour,is_paused,change_note",
          limit: "1",
        });
        const config = rows[0];
        if (!config) throw new AuthorizationError(404, "CareCore rollback version was not found.");
        await ctx.clients.admin.update("admin_ai_prompt_versions", { is_active: "eq.true" }, { is_active: false });
        await ctx.clients.admin.update("admin_ai_prompt_versions", { version_num: `eq.${rollbackVersion}` }, { is_active: true });
        const modelName = await publishCareCoreRuntime({
          ...config,
          change_note: `Approved rollback to version ${rollbackVersion}: ${approval.reason}`,
        });
        return { rolled_back_to_version: rollbackVersion, active_model: modelName, runtime_synced: true };
      }

      const latest = await ctx.clients.admin.select<{ version_num: number }>("admin_ai_prompt_versions", {
        select: "version_num",
        order: "version_num.desc",
        limit: "1",
      });
      const nextVer = (latest[0]?.version_num ?? 0) + 1;
      const config = {
        version_num: nextVer,
        model_name: String(p.model_name ?? "gemini-2.5-flash"),
        system_prompt: String(p.system_prompt ?? ""),
        rate_limit_per_hour: Number(p.rate_limit_per_hour ?? 30),
        is_paused: Boolean(p.is_paused),
        change_note: String(p.change_note ?? approval.reason),
      };
      await ctx.clients.admin.update("admin_ai_prompt_versions", { is_active: "eq.true" }, { is_active: false });
      await ctx.clients.admin.insert("admin_ai_prompt_versions", {
        ...config,
        is_active: true,
        approval_id: approval.id,
        created_by: approval.requested_by,
      });
      const activeModel = await publishCareCoreRuntime(config);
      return { ai_prompt_version: nextVer, active_model: activeModel, runtime_synced: true };
    }

    case "config.pricing_change": {
      const appTarget = String(p.app_target);
      if (appTarget !== "medlive_patient" && appTarget !== "medlive_doctor") {
        throw new AuthorizationError(400, "Unsupported app target for pricing approval.");
      }
      let config = p.config && typeof p.config === "object"
        ? p.config as Record<string, unknown>
        : null;
      let changeSummary = String(p.change_summary ?? approval.reason);
      if (p.rollback_version_num !== undefined && p.rollback_version_num !== null) {
        const rollbackVersion = Number(p.rollback_version_num);
        if (!Number.isInteger(rollbackVersion) || rollbackVersion <= 0) {
          throw new AuthorizationError(400, "Invalid approved configuration rollback version.");
        }
        const sourceRows = await ctx.clients.admin.select<{
          version_num: number;
          config: Record<string, unknown>;
        }>("admin_app_configs", {
          app_target: `eq.${appTarget}`,
          version_num: `eq.${rollbackVersion}`,
          select: "version_num,config",
          limit: "1",
        });
        if (!sourceRows[0]?.config) {
          throw new AuthorizationError(404, "The approved rollback configuration version no longer exists.");
        }
        config = sourceRows[0].config;
        changeSummary = `Approved pricing rollback to v${rollbackVersion}: ${approval.reason}`;
      }
      if (!config) throw new AuthorizationError(400, "Approved pricing configuration is missing.");

      const previousRows = await ctx.clients.admin.select<{
        version_num: number;
        config: Record<string, unknown>;
      }>("admin_app_configs", {
        app_target: `eq.${appTarget}`,
        is_active: "eq.true",
        select: "version_num,config",
        limit: "1",
      });
      const previousActive = previousRows[0] ?? null;

      const createdRaw = await ctx.clients.admin.rpc<Record<string, unknown> | Record<string, unknown>[]>(
        "admin_create_active_app_config_version",
        {
          p_app_target: appTarget,
          p_config: config,
          p_change_summary: changeSummary,
          p_approval_id: approval.id,
          p_created_by: approval.requested_by,
        },
      );
      const created = Array.isArray(createdRaw) ? createdRaw[0] : createdRaw;
      if (!created || !created.config || typeof created.version_num !== "number") {
        throw new Error("The approved configuration version was not activated.");
      }
      await syncAppConfigOrRestore(
        ctx,
        appTarget,
        created.version_num,
        created.config as Record<string, unknown>,
        previousActive,
      );
      return {
        app_target: appTarget,
        version_num: created.version_num,
        rolled_back_from_version: p.rollback_version_num ?? null,
      };
    }

    case "security.team_manage": {
      const requestedTargetId = String(p.target_admin_id ?? approval.target_id);
      const targetAdminId = approval.target_id;
      if (requestedTargetId !== targetAdminId || approval.target_project !== "admin") {
        throw new Error("Approved administrator target does not match the approval record.");
      }
      const targetRows = await ctx.clients.admin.select<{ id: string; role_key: string }>("admin_users", {
        id: `eq.${targetAdminId}`,
        select: "id,role_key",
        limit: "1",
      });
      const targetAdmin = targetRows[0];
      if (!targetAdmin) throw new Error("The target administrator no longer exists.");
      if (targetAdmin.role_key === "owner_root") {
        throw new Error("The Owner / Root Admin account is protected and cannot be demoted, suspended or revoked through staff management.");
      }
      const nextRoleKey = String(p.new_role_key);
      if (!ADMIN_ROLES.some((role) => role.key === nextRoleKey) || nextRoleKey === "owner_root") {
        throw new Error("Approved staff role is invalid. owner_root cannot be assigned through the staff role workflow.");
      }
      const nextStatus = String(p.status ?? "active");
      if (!["active", "suspended", "revoked"].includes(nextStatus)) {
        throw new Error("Approved administrator status is invalid.");
      }
      const now = new Date().toISOString();
      await ctx.clients.admin.update("admin_users", { id: `eq.${targetAdminId}` }, {
        role_key: nextRoleKey,
        status: nextStatus,
        ...(nextStatus === "active" ? {} : { session_revoked_at: now }),
        updated_at: now,
      });
      if (nextStatus !== "active") {
        await ctx.clients.admin.update(
          "admin_sessions",
          { admin_user_id: `eq.${targetAdminId}`, revoked_at: "is.null" },
          { revoked_at: now },
        );
      }
      await ctx.clients.admin.setAuthUserBan(
        targetAdminId,
        nextStatus === "active" ? "none" : "876000h",
      );
      return {
        target_admin_id: targetAdminId,
        role_key: nextRoleKey,
        status: nextStatus,
        sessions_revoked: nextStatus !== "active",
        auth_banned: nextStatus !== "active",
      };
    }

    case "security.override_manage": {
      const targetAdminId = String(p.target_admin_id ?? approval.target_id);
      await ctx.clients.admin.upsert(
        "admin_user_permission_overrides",
        {
          admin_user_id: targetAdminId,
          permission_key: String(p.permission_key),
          effect: String(p.effect),
          reason: String(p.reason ?? approval.reason),
          granted_by: ctx.identity.admin.id,
          expires_at: p.expires_at ?? null,
        },
        "admin_user_id,permission_key",
      );
      return { target_admin_id: targetAdminId, permission_key: p.permission_key, effect: p.effect, expires_at: p.expires_at ?? null };
    }

    case "records.view_restricted": {
      const resourceType = String(p.resource_type ?? "");
      const resourceId = String(p.resource_id ?? approval.target_id);
      const patientId = String(p.patient_id ?? "");
      const consultationId = p.consultation_id ? String(p.consultation_id) : null;
      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      const patientTypes = new Set(["patient_health_record", "patient_health_vault_record", "patient_health_vault_metadata", "carecore_ai_log", "patient_profile"]);
      const doctorTypes = new Set([
        "doctor_profile", "doctor_credential_metadata", "doctor_credential_file",
        "consultation_symptoms", "clinical_note", "prescription", "prescription_pdf",
        "consultation_attachment", "consultation_message", "transcript_segment", "transcript_summary",
      ]);
      const expectedProject = patientTypes.has(resourceType) ? "patient" : doctorTypes.has(resourceType) ? "doctor" : null;
      if (!expectedProject || approval.target_project !== expectedProject
        || !uuidPattern.test(patientId) || !uuidPattern.test(resourceId)
        || (doctorTypes.has(resourceType) &&
          !["doctor_profile", "doctor_credential_metadata", "doctor_credential_file"].includes(resourceType) &&
          (!consultationId || !uuidPattern.test(consultationId)))) {
        throw new AuthorizationError(400, "Approved clinical resource scope is invalid.");
      }
      if (["transcript_summary", "consultation_symptoms"].includes(resourceType) && consultationId !== resourceId) {
        throw new AuthorizationError(400, "This resource ID must equal its consultation ID.");
      }
      if (approval.requested_by === ctx.identity.admin.id) {
        throw new AuthorizationError(403, "The requesting administrator cannot approve their own clinical access request.");
      }

      const requesterRows = await ctx.clients.admin.select<{ id: string; role_key: string; status: string }>("admin_users", {
        id: `eq.${approval.requested_by}`,
        select: "id,role_key,status",
        limit: "1",
      });
      const requester = requesterRows[0];
      if (!requester || requester.status !== "active" || !["clinical_admin", "owner_root"].includes(requester.role_key)) {
        throw new AuthorizationError(403, "The requester is not an active clinical administrator.");
      }
      if (ctx.identity.admin.role_key !== "owner_root" &&
          !ctx.identity.effectivePermissions.includes("records.view_restricted")) {
        throw new AuthorizationError(403, "The approver must hold clinical-record approval authority.");
      }

      // Re-check patient/resource linkage at execution time. The record may
      // have been deleted or reassigned while waiting for approval.
      if (expectedProject === "patient" && resourceType === "patient_profile") {
        if (resourceId !== patientId) {
          throw new AuthorizationError(400, "Patient profile resource ID must equal its owning patient ID.");
        }
        const rows = await ctx.clients.patient.select<{ id: string }>("patient_profiles", {
          id: `eq.${resourceId}`, select: "id", limit: "1",
        });
        if (!rows[0]) throw new AuthorizationError(404, "The requested Patient profile no longer exists.");
      } else if (expectedProject === "patient" && ["patient_health_record", "patient_health_vault_record", "patient_health_vault_metadata"].includes(resourceType)) {
        const rows = await ctx.clients.patient.select<{
          id: string; storage_path: string | null; file_encrypted: boolean;
        }>("patient_health_records", {
          id: `eq.${resourceId}`, patient_id: `eq.${patientId}`,
          select: "id,storage_path,file_encrypted", limit: "1",
        });
        const record = rows[0];
        if (!record) throw new AuthorizationError(404, "The requested patient health record no longer exists.");
        if ((resourceType === "patient_health_record" || resourceType === "patient_health_vault_record") &&
            (record.file_encrypted !== true ||
             record.storage_path !== `patients/${patientId}/records/${resourceId}/encrypted.bin`)) {
          throw new AuthorizationError(409, "The requested Patient Health Vault file is not marked as encrypted.");
        }
      } else if (expectedProject === "patient" && resourceType === "carecore_ai_log") {
        const rows = await ctx.clients.patient.select<{ id: string }>("carecore_ai_logs", {
          id: `eq.${resourceId}`, patient_id: `eq.${patientId}`, select: "id", limit: "1",
        });
        if (!rows[0]) throw new AuthorizationError(404, "The requested CareCore AI log no longer exists.");
      } else if (expectedProject === "doctor" &&
        ["doctor_profile", "doctor_credential_metadata", "doctor_credential_file"].includes(resourceType)) {
        if (resourceType === "doctor_profile") {
          if (resourceId !== patientId) {
            throw new AuthorizationError(400, "Doctor profile resource ID must equal its owning Doctor ID.");
          }
          const profileRows = await ctx.clients.doctor.select<{ id: string }>("doctor_profiles", {
            id: `eq.${resourceId}`, select: "id", limit: "1",
          });
          if (!profileRows[0]) throw new AuthorizationError(404, "The requested Doctor profile no longer exists.");
        } else {
          const credentialRows = await ctx.clients.doctor.select<{
            id: string;
            file_encrypted?: boolean;
            storage_path?: string | null;
          }>("doctor_credentials", {
            id: `eq.${resourceId}`,
            doctor_id: `eq.${patientId}`,
            select: "id,file_encrypted,storage_path",
            limit: "1",
          });
          const credential = credentialRows[0];
          if (!credential) throw new AuthorizationError(404, "The requested Doctor credential no longer exists.");
          if (resourceType === "doctor_credential_file") {
            const expectedPath = `doctors/${patientId}/credentials/${resourceId}/encrypted.bin`;
            if (credential.file_encrypted !== true || credential.storage_path !== expectedPath) {
              throw new AuthorizationError(409, "The Doctor credential is not marked as an encrypted file.");
            }
          }
        }
      } else {
        const consultRows = await ctx.clients.doctor.select<{ id: string }>("consultation_requests", {
          id: `eq.${consultationId}`, patient_id: `eq.${patientId}`, select: "id", limit: "1",
        });
        if (!consultRows[0]) throw new AuthorizationError(403, "The consultation no longer matches the requested patient.");

        let resourceExists = false;
        if (resourceType === "consultation_symptoms") {
          resourceExists = resourceId === consultationId;
        } else if (resourceType === "clinical_note") {
          resourceExists = Boolean((await ctx.clients.doctor.select<{ id: string }>("clinical_notes", {
            id: `eq.${resourceId}`, consultation_id: `eq.${consultationId}`, select: "id", limit: "1",
          }))[0]);
        } else if (resourceType === "prescription" || resourceType === "prescription_pdf") {
          const prescriptionRows = await ctx.clients.doctor.select<{
            id: string; status: string; pdf_storage_path: string | null; pdf_encrypted: boolean;
          }>("prescriptions", {
            id: `eq.${resourceId}`, consultation_id: `eq.${consultationId}`, patient_id: `eq.${patientId}`,
            select: "id,status,pdf_storage_path,pdf_encrypted", limit: "1",
          });
          const prescription = prescriptionRows[0];
          resourceExists = Boolean(prescription) && (resourceType !== "prescription_pdf" ||
            (prescription!.status === "signed" && prescription!.pdf_encrypted === true &&
              Boolean(prescription!.pdf_storage_path?.startsWith(`prescriptions/${resourceId}/`)) &&
              Boolean(prescription!.pdf_storage_path?.endsWith(".pdf")) &&
              isSafeR2ObjectKey(prescription!.pdf_storage_path ?? "")));
        } else if (resourceType === "consultation_attachment" || resourceType === "consultation_message") {
          const messageRows = await ctx.clients.doctor.select<{ id: string; storage_path: string | null; attachment_encrypted: boolean }>("consultation_messages", {
            id: `eq.${resourceId}`, consultation_id: `eq.${consultationId}`, select: "id,storage_path,attachment_encrypted", limit: "1",
          });
          const message = messageRows[0];
          if (resourceType === "consultation_attachment") {
            const expectedPath = `consultations/${consultationId}/attachments/${resourceId}/encrypted.bin`;
            resourceExists = Boolean(message) && message!.attachment_encrypted === true && message!.storage_path === expectedPath;
          } else {
            resourceExists = Boolean(message);
          }
        } else if (resourceType === "transcript_segment") {
          resourceExists = Boolean((await ctx.clients.doctor.select<{ id: string }>("consultation_transcript_segments", {
            id: `eq.${resourceId}`, consultation_id: `eq.${consultationId}`, select: "id", limit: "1",
          }))[0]);
        } else if (resourceType === "transcript_summary") {
          resourceExists = Boolean((await ctx.clients.doctor.select<{ consultation_id: string }>("consultation_transcript_summaries", {
            consultation_id: `eq.${resourceId}`, select: "consultation_id", limit: "1",
          }))[0]);
        }
        if (!resourceExists) throw new AuthorizationError(404, "The approved clinical resource no longer exists.");
      }

      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      const inserted = await ctx.clients.admin.insert<{ id: string }>("admin_medical_access_grants", {
        approval_request_id: approval.id,
        requested_by: approval.requested_by,
        approved_by: ctx.identity.admin.id,
        patient_id: patientId,
        resource_type: resourceType,
        resource_id: resourceId,
        consultation_id: consultationId,
        reason: approval.reason,
        status: "active",
        expires_at: expiresAt,
      });
      const grant = inserted[0];
      if (!grant?.id) throw new Error("The approved clinical access grant could not be created.");

      await ctx.clients.admin.insert("admin_medical_access_audit", {
        grant_id: grant.id,
        admin_user_id: ctx.identity.admin.id,
        action: "approve",
        patient_id: patientId,
        resource_type: resourceType,
        resource_id: resourceId,
        reason: approval.reason,
        request_id: approval.id,
        outcome: "success",
      });

      return {
        grant_id: grant.id,
        patient_id: patientId,
        resource_type: resourceType,
        resource_id: resourceId,
        expires_at: expiresAt,
        approved_by: ctx.identity.admin.id,
      };
    }

    case "records.export_sensitive": {
      if (approval.target_project !== "patient" && approval.target_project !== "doctor") {
        throw new AuthorizationError(400, "Sensitive export approval target is invalid.");
      }
      return {
        export_authorized_for: { project: approval.target_project, id: approval.target_id },
        authorized_at: new Date().toISOString(),
      };
    }

    default:
      return { executed: true };
  }
}

securityRoutes.post("/approvals/:id/decide", async (c) => {
  const ctx = c.get("adminCtx");
  const approvalId = c.req.param("id");
  await enforcePermission(ctx, "security.approvals_review", {
    action: "security.approval_decide",
    moduleKey: "security",
    targetProject: "admin",
    targetId: approvalId,
  });

  const body = (await c.req.json().catch(() => ({}))) as { decision?: "approve" | "reject"; note?: string };
  if (body.decision !== "approve" && body.decision !== "reject") {
    return c.json({ error: "decision must be 'approve' or 'reject'." }, 400);
  }

  const rows = await ctx.clients.admin.select<ApprovalRequestRecord>("admin_approval_requests", {
    id: `eq.${approvalId}`,
    limit: "1",
  });
  const approval = rows[0];
  if (!approval) {
    return c.json({ error: "Approval request not found." }, 404);
  }

  if (approval.status !== "pending") {
    return c.json({ error: `This approval is no longer pending (status: ${approval.status}).` }, 409);
  }
  const expiryMs = new Date(approval.expires_at).getTime();
  if (!Number.isFinite(expiryMs) || expiryMs <= Date.now()) {
    await ctx.clients.admin.update(
      "admin_approval_requests",
      { id: `eq.${approvalId}`, status: "eq.pending" },
      { status: "expired" },
    );
    return c.json({ error: "This approval request has expired. Submit a new request." }, 410);
  }

  assertCanDecideApproval(approval, ctx.identity.admin.id);
  if (approval.target_id === ctx.identity.admin.id) {
    throw new AuthorizationError(403, "An administrator cannot decide an approval that directly targets their own account.");
  }

  const approvalPayload = approval.payload && typeof approval.payload === "object"
    ? approval.payload as Record<string, unknown>
    : {};
  const approvalTargetAdminId = typeof approvalPayload.target_admin_id === "string"
    ? approvalPayload.target_admin_id
    : approval.target_id;
  if (
    ["security.team_manage", "security.override_manage"].includes(approval.action_key) &&
    approvalTargetAdminId === ctx.identity.admin.id
  ) {
    throw new AuthorizationError(403, "An administrator cannot approve an action that changes their own account or permissions.");
  }

  // Verify the co-approver also holds domain authority if action requires specific domain permission (or is owner_root / security_admin for security).
  const actionPerm = approval.action_key as PermissionKey;
  if (approval.action_key === "security.override_manage" && ctx.identity.admin.role_key !== "owner_root") {
    throw new AuthorizationError(403, "Only Owner / Root Admin may approve administrator permission overrides.");
  }
  if (
    ctx.identity.admin.role_key !== "owner_root" &&
    !ctx.identity.effectivePermissions.includes(actionPerm) &&
    approval.action_key !== "security.team_manage"
  ) {
    // Allow dedicated security_admin to co-approve only security/platform-governance actions; finance/clinical actions require domain peer OR owner_root.
    throw new AuthorizationError(403, `Co-approver requires domain permission '${actionPerm}' or Owner / Root authority.`);
  }

  const nowIso = new Date().toISOString();
  const noteClean = (body.note ?? "").trim() || null;

  // Atomically claim the pending request in Postgres BEFORE running any privileged side effect
  const claimedRows = await ctx.clients.admin.update<ApprovalRequestRecord>(
    "admin_approval_requests",
    {
      id: `eq.${approvalId}`,
      status: "eq.pending",
      expires_at: `gt.${nowIso}`,
      requested_by: `neq.${ctx.identity.admin.id}`,
    },
    {
      status: body.decision === "approve" ? "approved" : "rejected",
      approved_by: ctx.identity.admin.id,
      decision_note: noteClean,
      decided_at: nowIso,
    },
  );
  const claimed = claimedRows[0];
  if (!claimed) {
    return c.json(
      { error: "Approval request could not be claimed: it may have already been decided concurrently or was requested by you." },
      409,
    );
  }

  if (body.decision === "reject") {
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: `${claimed.action_key}.rejected`,
      moduleKey: "security",
      targetProject: claimed.target_project,
      targetId: claimed.target_id,
      reason: noteClean,
      approvalId: claimed.id,
      ipAddress: ctx.ipAddress,
      result: "success",
    });
    return c.json({ ok: true, status: "rejected" });
  }

  // Only the single winner of the atomic pending -> approved transition executes the action
  try {
    const executionResult = await executeApprovedAction(ctx, claimed);
    await ctx.clients.admin.update("admin_approval_requests", { id: `eq.${approvalId}`, status: "eq.approved" }, {
      status: "executed",
      execution_result: executionResult,
      executed_at: new Date().toISOString(),
    });
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: `${claimed.action_key}.executed`,
      moduleKey: "security",
      targetProject: claimed.target_project,
      targetId: claimed.target_id,
      previousValue: claimed.previous_state,
      newValue: executionResult,
      reason: body.note ?? claimed.reason,
      approvalId: claimed.id,
      ipAddress: ctx.ipAddress,
      result: "success",
    });
    return c.json({ ok: true, status: "executed", execution_result: executionResult });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Execution error";
    await ctx.clients.admin.update("admin_approval_requests", { id: `eq.${approvalId}` }, {
      status: "failed",
      decision_note: msg,
    });
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: `${claimed.action_key}.execution_failed`,
      moduleKey: "security",
      targetProject: claimed.target_project,
      targetId: claimed.target_id,
      approvalId: claimed.id,
      ipAddress: ctx.ipAddress,
      result: "failed",
      errorDetail: msg,
    });
    const status = err instanceof AuthorizationError ? err.status : 500;
    return c.json({ error: msg }, status as 400 | 403 | 409 | 500);
  }
});

/* ============================================================================
 * 10) Immutable Audit & Security Logs Explorer
 * ========================================================================== */
auditRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "audit.view", { action: "audit.logs_view", moduleKey: "audit" });

  const moduleKey = (c.req.query("module_key") ?? "").trim();
  const result = (c.req.query("result") ?? "").trim();
  const query: Record<string, string> = {
    select: "*",
    order: "created_at.desc",
    limit: "150",
  };
  if (moduleKey && moduleKey !== "all") query.module_key = `eq.${moduleKey}`;
  if (result && result !== "all") query.result = `eq.${result}`;

  const logs = await ctx.clients.admin.select("admin_audit_logs", query).catch(() => []);
  return c.json({ logs });
});
