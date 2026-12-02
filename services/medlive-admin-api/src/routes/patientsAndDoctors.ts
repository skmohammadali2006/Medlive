import { Hono } from "hono";
import type { AdminRequestContext } from "../security/rbac";
import { createApprovalRequest, enforcePermission, recordAuditLog } from "../security/rbac";
import type { Env } from "../env";

export const patientRoutes = new Hono<{
  Bindings: Env;
  Variables: { adminCtx: AdminRequestContext };
}>();

patientRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "patients.view", { action: "patients.list", moduleKey: "patients" });
  const q = (c.req.query("q") ?? "").trim();
  const query: Record<string, string> = {
    select: "id,full_name,phone,date_of_birth,locality,preferred_language,created_at,updated_at",
    order: "created_at.desc",
    limit: "100",
  };
  if (q.length >= 2) {
    const clean = q.replace(/[*(),]/g, "");
    query.or = `(full_name.ilike.*${clean}*,phone.ilike.*${clean}*,locality.ilike.*${clean}*)`;
  }
  const rows = await ctx.clients.patient.select("patient_profiles", query);
  return c.json({ patients: rows });
});

patientRoutes.get("/:id", async (c) => {
  const ctx = c.get("adminCtx");
  const patientId = c.req.param("id");
  await enforcePermission(ctx, "patients.view", {
    action: "patients.detail_view",
    moduleKey: "patients",
    targetProject: "patient",
    targetId: patientId,
  });

  const { patient, doctor } = ctx.clients;
  const pidEq = `eq.${patientId}`;
  const includeRecords = c.req.query("unlock_records") === "true";
  const reason = (c.req.query("reason") ?? "").trim();

  let records: unknown[] = [];
  if (includeRecords) {
    await enforcePermission(ctx, "records.view_restricted", {
      action: "patients.records_unlock",
      moduleKey: "medical_records",
      targetProject: "patient",
      targetId: patientId,
    });
    if (reason.length < 5) {
      return c.json({ error: "A documented clinical/support reason (>= 5 chars) is required to unlock medical records." }, 400);
    }
    records = await patient.select("patient_health_records", {
      patient_id: pidEq,
      select: "id,title,record_type,file_name,mime_type,storage_path,created_at",
      order: "created_at.desc",
      limit: "50",
    }).catch(() => []);
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "patients.medical_records_viewed",
      moduleKey: "medical_records",
      targetProject: "patient",
      targetId: patientId,
      reason,
      ipAddress: ctx.ipAddress,
      result: "success",
    });
  }

  const [
    profiles,
    consultations,
    walletRows,
    walletTxs,
    walkBalance,
    walkLogs,
    walkWithdrawals,
    aiLogs,
    supportTickets,
    consents,
  ] = await Promise.all([
    patient.select("patient_profiles", { id: pidEq, limit: "1" }),
    doctor.select("consultation_requests", { patient_id: pidEq, order: "created_at.desc", limit: "30" }).catch(() => []),
    doctor.select("patient_wallets", { patient_id: pidEq, limit: "1" }).catch(() => []),
    doctor.select("patient_wallet_transactions", { patient_id: pidEq, order: "created_at.desc", limit: "40" }).catch(() => []),
    patient.select("patient_walk_balances", { patient_id: pidEq, limit: "1" }).catch(() => []),
    patient.select("patient_walk_daily_logs", { patient_id: pidEq, order: "activity_date.desc", limit: "30" }).catch(() => []),
    patient.select("patient_walk_withdrawals", { patient_id: pidEq, order: "created_at.desc", limit: "20" }).catch(() => []),
    patient.select("carecore_ai_logs", { patient_id: pidEq, order: "created_at.desc", limit: "25" }).catch(() => []),
    patient.select("support_requests", { user_id: pidEq, order: "created_at.desc", limit: "20" }).catch(() => []),
    patient.select("patient_consent_events", { patient_id: pidEq, order: "created_at.desc", limit: "20" }).catch(() => []),
  ]);

  return c.json({
    profile: profiles[0] ?? null,
    consultations,
    wallet: walletRows[0] ?? null,
    walletTransactions: walletTxs,
    walkEarn: {
      balance: walkBalance[0] ?? null,
      dailyLogs: walkLogs,
      withdrawals: walkWithdrawals,
    },
    aiLogs,
    supportTickets,
    consents,
    records,
    recordsLocked: !includeRecords,
  });
});

patientRoutes.post("/:id/status", async (c) => {
  const ctx = c.get("adminCtx");
  const patientId = c.req.param("id");
  const body = await c.req.json<{ action: "suspend" | "reactivate" | "delete_request"; reason: string }>();
  if (!body.reason || body.reason.trim().length < 5) {
    return c.json({ error: "Operational reason is required." }, 400);
  }

  if (body.action === "delete_request") {
    await enforcePermission(ctx, "patients.delete", {
      action: "patients.delete",
      moduleKey: "patients",
      targetProject: "patient",
      targetId: patientId,
    });
    const approval = await createApprovalRequest(ctx, {
      actionKey: "patients.delete",
      moduleKey: "patients",
      targetProject: "patient",
      targetId: patientId,
      summary: `Permanent erasure of patient account ${patientId}`,
      reason: body.reason,
      payload: { patient_id: patientId },
    });
    return c.json({ queuedApproval: approval }, 202);
  }

  await enforcePermission(ctx, "patients.suspend", {
    action: `patients.${body.action}`,
    moduleKey: "patients",
    targetProject: "patient",
    targetId: patientId,
  });

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `patient.account_${body.action}`,
    moduleKey: "patients",
    targetProject: "patient",
    targetId: patientId,
    newValue: { status: body.action === "suspend" ? "suspended" : "active" },
    reason: body.reason.trim(),
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, status: body.action === "suspend" ? "suspended" : "active" });
});

export const doctorRoutes = new Hono<{
  Bindings: Env;
  Variables: { adminCtx: AdminRequestContext };
}>();

doctorRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "doctors.view", { action: "doctors.list", moduleKey: "doctors" });
  const q = (c.req.query("q") ?? "").trim();
  const status = (c.req.query("status") ?? "").trim();

  const query: Record<string, string> = {
    select: "id,full_name,phone,years_experience,registration_number,registration_council,verification_status,is_accepting_requests,max_concurrent_consultations,created_at,updated_at",
    order: "created_at.desc",
    limit: "150",
  };
  if (status && status !== "all") {
    query.verification_status = `eq.${status}`;
  }
  if (q.length >= 2) {
    const clean = q.replace(/[*(),]/g, "");
    query.or = `(full_name.ilike.*${clean}*,registration_number.ilike.*${clean}*,phone.ilike.*${clean}*)`;
  }
  const [doctors, availability] = await Promise.all([
    ctx.clients.doctor.select<{ id: string }>("doctor_profiles", query),
    ctx.clients.doctor.select<{ doctor_id: string; is_online: boolean }>("doctor_availability", { select: "doctor_id,is_online", limit: "500" }).catch(() => []),
  ]);
  const onlineSet = new Set(availability.filter((a) => a.is_online).map((a) => a.doctor_id));
  return c.json({
    doctors: doctors.map((d) => ({ ...d, is_online: onlineSet.has(d.id) })),
  });
});

doctorRoutes.get("/:id", async (c) => {
  const ctx = c.get("adminCtx");
  const doctorId = c.req.param("id");
  await enforcePermission(ctx, "doctors.view", {
    action: "doctors.detail_view",
    moduleKey: "doctors",
    targetProject: "doctor",
    targetId: doctorId,
  });

  const { doctor } = ctx.clients;
  const didEq = `eq.${doctorId}`;
  const [
    profiles,
    specialties,
    serviceAreas,
    availability,
    credentials,
    consultations,
    prescriptions,
    ledger,
    withdrawals,
  ] = await Promise.all([
    doctor.select("doctor_profiles", { id: didEq, limit: "1" }),
    doctor.select("doctor_specialties", { doctor_id: didEq }),
    doctor.select("doctor_service_areas", { doctor_id: didEq }),
    doctor.select("doctor_availability", { doctor_id: didEq, limit: "1" }).catch(() => []),
    doctor.select("doctor_credentials", { doctor_id: didEq, order: "created_at.desc" }).catch(() => []),
    doctor.select<{ id: string; status: string }>("consultation_requests", { doctor_id: didEq, order: "created_at.desc", limit: "50" }).catch(() => []),
    doctor.select("prescriptions", { doctor_id: didEq, order: "created_at.desc", limit: "25" }).catch(() => []),
    doctor.select("doctor_ledger_entries", { doctor_id: didEq, order: "created_at.desc", limit: "50" }).catch(() => []),
    doctor.select("doctor_withdrawal_requests", { doctor_id: didEq, order: "requested_at.desc", limit: "25" }).catch(() => []),
  ]);

  const completed = consultations.filter((x) => x.status === "completed").length;
  const declinedOrExpired = consultations.filter((x) => x.status === "declined" || x.status === "expired").length;
  const totalOffered = completed + declinedOrExpired + consultations.filter((x) => x.status === "in_progress").length;

  return c.json({
    profile: profiles[0] ?? null,
    specialties,
    serviceAreas,
    availability: availability[0] ?? null,
    credentials,
    consultations,
    prescriptions,
    ledger,
    withdrawals,
    performance: {
      completedCount: completed,
      acceptanceRatePct: totalOffered > 0 ? Math.round(((totalOffered - declinedOrExpired) / totalOffered) * 100) : 100,
      cancellationCount: consultations.filter((x) => x.status === "cancelled").length,
    },
  });
});

doctorRoutes.post("/:id/verify", async (c) => {
  const ctx = c.get("adminCtx");
  const doctorId = c.req.param("id");
  await enforcePermission(ctx, "doctors.verify", {
    action: "doctors.verify",
    moduleKey: "doctors",
    targetProject: "doctor",
    targetId: doctorId,
  });

  const body = await c.req.json<{ status: "verified" | "rejected" | "under_review" | "suspended"; reason: string }>();
  if (!["verified", "rejected", "under_review", "suspended"].includes(body.status)) {
    return c.json({ error: "Invalid verification status." }, 400);
  }
  if (!body.reason || body.reason.trim().length < 5) {
    return c.json({ error: "Reason for verification decision is required." }, 400);
  }

  const prev = await ctx.clients.doctor.select<{ verification_status: string }>("doctor_profiles", {
    id: `eq.${doctorId}`,
    select: "verification_status",
    limit: "1",
  });
  const updated = await ctx.clients.doctor.update("doctor_profiles", { id: `eq.${doctorId}` }, {
    verification_status: body.status,
    is_accepting_requests: body.status === "verified",
    updated_at: new Date().toISOString(),
  });

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `doctor.verification_${body.status}`,
    moduleKey: "doctors",
    targetProject: "doctor",
    targetId: doctorId,
    previousValue: prev[0] ?? null,
    newValue: { verification_status: body.status },
    reason: body.reason.trim(),
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ doctor: updated[0] ?? null });
});
