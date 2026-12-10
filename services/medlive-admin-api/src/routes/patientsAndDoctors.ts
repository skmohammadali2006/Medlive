import { Hono } from "hono";
import type { AdminRequestContext } from "../security/rbac";
import { createApprovalRequest, enforcePermission, recordAuditLog } from "../security/rbac";
import type { Env } from "../env";
import { sendAdminFcmPush } from "../clients/fcm";

export const patientRoutes = new Hono<{
  Bindings: Env;
  Variables: { adminCtx: AdminRequestContext };
}>();

patientRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "patients.view", { action: "patients.list", moduleKey: "patients" });
  const q = (c.req.query("q") ?? "").trim();
  const locality = (c.req.query("locality") ?? "").trim();
  const language = (c.req.query("language") ?? "").trim();
  const statusFilter = (c.req.query("status") ?? "all").trim();

  const query: Record<string, string> = {
    select: "id,full_name,phone,date_of_birth,locality,preferred_language,created_at",
    order: "created_at.desc",
    limit: "150",
  };
  if (q.length >= 2) {
    const clean = q.replace(/[*(),]/g, "");
    query.or = `(full_name.ilike.*${clean}*,phone.ilike.*${clean}*,locality.ilike.*${clean}*)`;
  }
  if (locality) {
    query.locality = `ilike.*${locality.replace(/[*(),]/g, "")}*`;
  }
  if (language && language !== "all") {
    query.preferred_language = `eq.${language}`;
  }

  const [rows, restrictions] = await Promise.all([
    ctx.clients.patient.select<Record<string, unknown> & { id: string }>("patient_profiles", query),
    ctx.clients.admin
      .select<{ user_id: string; status: string; reason: string; updated_at: string }>("admin_account_restrictions", {
        target_project: "eq.patient",
        limit: "500",
      })
      ,
  ]);

  const restrictionMap = new Map(restrictions.map((r) => [r.user_id, r]));
  const enriched = rows
    .map((p) => {
      const restr = restrictionMap.get(p.id);
      return {
        ...p,
        account_status: restr?.status ?? "active",
        restriction_reason: restr?.reason ?? null,
      };
    })
    .filter((p) => statusFilter === "all" || p.account_status === statusFilter);

  return c.json({ patients: enriched });
});

patientRoutes.post("/bulk-action", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "patients.suspend", {
    action: "patients.bulk_status",
    moduleKey: "patients",
    targetProject: "patient",
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    patient_ids?: string[];
    action?: "suspend" | "restrict" | "reactivate";
    reason?: string;
  };
  const ids = Array.isArray(body.patient_ids) ? body.patient_ids.filter(Boolean).slice(0, 50) : [];
  const action = body.action;
  const reason = (body.reason ?? "").trim();

  if (ids.length === 0 || !action || !["suspend", "restrict", "reactivate"].includes(action)) {
    return c.json({ error: "patient_ids array and valid action ('suspend', 'restrict', 'reactivate') are required." }, 400);
  }
  if (reason.length < 5) {
    return c.json({ error: "Operational reason (>= 5 chars) is required for bulk actions." }, 400);
  }

  const nextStatus = action === "suspend" ? "suspended" : action === "restrict" ? "restricted" : "active";
  const nowIso = new Date().toISOString();

  await Promise.all(
    ids.map(async (pid) => {
      if (nextStatus === "suspended" || nextStatus === "active") {
        await ctx.clients.patient.setAuthUserBan(pid, nextStatus === "suspended" ? "876000h" : "none");
      }
      await ctx.clients.admin.upsert(
        "admin_account_restrictions",
        {
          target_project: "patient",
          user_id: pid,
          status: nextStatus,
          reason,
          updated_by: ctx.identity.admin.id,
          updated_at: nowIso,
        },
        "target_project,user_id",
      );
      await recordAuditLog(ctx.clients, {
        admin: ctx.identity.admin,
        action: `patient.bulk_${action}`,
        moduleKey: "patients",
        targetProject: "patient",
        targetId: pid,
        newValue: { account_status: nextStatus },
        reason,
        ipAddress: ctx.ipAddress,
        result: "success",
      });
    }),
  );

  return c.json({ ok: true, count: ids.length, status: nextStatus });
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

  const { patient, doctor, admin } = ctx.clients;
  const canViewAudit = ctx.identity.effectivePermissions.includes("audit.view");
  const pidEq = `eq.${patientId}`;
  const includeRecords = c.req.query("unlock_records") === "true";
  const reason = (c.req.query("reason") ?? "").trim();

  let records: unknown[] = [];
  let prescriptions: unknown[] = [];
  if (includeRecords) {
    await enforcePermission(ctx, "records.view_restricted", {
      action: "patients.records_unlock",
      moduleKey: "medical_records",
      targetProject: "patient",
      targetId: patientId,
    });
    if (reason.length < 5) {
      return c.json({ error: "A documented clinical/support reason (>= 5 chars) is required to unlock medical records and prescriptions." }, 400);
    }
    [records, prescriptions] = await Promise.all([
      patient
        .select("patient_health_records", {
          patient_id: pidEq,
          select: "id,title,record_type,file_name,mime_type,storage_path,created_at",
          order: "created_at.desc",
          limit: "150",
        })
        .catch(() => []),
      doctor
        .select("prescriptions", {
          patient_id: pidEq,
          order: "created_at.desc",
          limit: "150",
        })
        .catch(() => []),
    ]);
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
    authUser,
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
    favorites,
    locationLogs,
    restrictions,
    auditLogs,
  ] = await Promise.all([
    patient.getAuthUser(patientId).catch(() => null),
    patient.select("patient_profiles", { id: pidEq, limit: "1" }),
    doctor.select("consultation_requests", { patient_id: pidEq, order: "created_at.desc", limit: "200" }).catch(() => []),
    doctor.select("patient_wallets", { patient_id: pidEq, limit: "1" }).catch(() => []),
    doctor.select("patient_wallet_transactions", { patient_id: pidEq, order: "created_at.desc", limit: "200" }).catch(() => []),
    patient.select("patient_walk_balances", { patient_id: pidEq, limit: "1" }).catch(() => []),
    patient.select("patient_walk_daily_logs", { patient_id: pidEq, order: "activity_date.desc", limit: "120" }).catch(() => []),
    patient.select("patient_walk_withdrawals", { patient_id: pidEq, order: "created_at.desc", limit: "100" }).catch(() => []),
    patient.select("carecore_ai_logs", { patient_id: pidEq, order: "created_at.desc", limit: "100" }).catch(() => []),
    patient.select("support_requests", { user_id: pidEq, order: "created_at.desc", limit: "100" }).catch(() => []),
    patient.select("patient_consent_events", { patient_id: pidEq, order: "created_at.desc", limit: "100" }).catch(() => []),
    patient.select("patient_favorite_doctors", { patient_id: pidEq, limit: "50" }).catch(() => []),
    doctor.select("consultation_location_logs", { participant_id: pidEq, order: "captured_at.desc", limit: "100" }).catch(() => []),
    admin.select("admin_account_restrictions", { target_project: "eq.patient", user_id: pidEq, limit: "1" }).catch(() => []),
    canViewAudit
      ? admin.select("admin_audit_logs", { target_id: pidEq, order: "created_at.desc", limit: "100" })
      : Promise.resolve([]),
  ]);

  return c.json({
    authUser,
    profile: profiles[0] ?? null,
    restriction: restrictions[0] ?? { status: "active", reason: null },
    consultations,
    prescriptions,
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
    favorites,
    locationLogs,
    auditLogs: canViewAudit ? auditLogs : [],
    records,
    recordsLocked: !includeRecords,
  });
});

patientRoutes.post("/:id/dossier-export", async (c) => {
  const ctx = c.get("adminCtx");
  const patientId = c.req.param("id");
  await enforcePermission(ctx, "records.export_sensitive", {
    action: "patients.dossier_pdf_export",
    moduleKey: "medical_records",
    targetProject: "patient",
    targetId: patientId,
  });
  const body = (await c.req.json().catch(() => ({}))) as { reason?: string; approval_id?: string };
  const approvalId = (body.approval_id ?? "").trim();

  if (approvalId) {
    const approvals = await ctx.clients.admin.select<{
      id: string;
      status: string;
      action_key: string;
      target_project: string;
      target_id: string;
      reason: string;
    }>("admin_approval_requests", {
      id: `eq.${approvalId}`,
      action_key: "eq.records.export_sensitive",
      target_project: "eq.patient",
      target_id: `eq.${patientId}`,
      status: "eq.executed",
      select: "id,status,action_key,target_project,target_id,reason",
      limit: "1",
    });
    if (!approvals[0]) {
      return c.json({ error: "A completed two-person export approval for this patient is required before downloading the dossier." }, 409);
    }
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "patients.dossier_pdf_exported",
      moduleKey: "medical_records",
      targetProject: "patient",
      targetId: patientId,
      reason: approvals[0].reason,
      approvalId,
      ipAddress: ctx.ipAddress,
      result: "success",
    });
    return c.json({ authorized: true, approval_id: approvalId });
  }

  const reason = (body.reason ?? "").trim();
  if (reason.length < 6) return c.json({ error: "A documented compliance reason (>= 6 chars) is required." }, 400);
  const approval = await createApprovalRequest(ctx, {
    actionKey: "records.export_sensitive",
    moduleKey: "medical_records",
    targetProject: "patient",
    targetId: patientId,
    summary: `Authorize PDF dossier export for patient ${patientId.slice(0, 8)}`,
    reason,
    payload: { patient_id: patientId, export_format: "pdf", export_source: "patient_detail_drawer" },
  });
  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});

patientRoutes.post("/:id/status", async (c) => {
  const ctx = c.get("adminCtx");
  const patientId = c.req.param("id");
  const body = await c.req.json<{ action: "suspend" | "restrict" | "reactivate" | "delete_request"; reason: string }>();
  if (!body.reason || body.reason.trim().length < 5) {
    return c.json({ error: "Operational reason (>= 5 chars) is required." }, 400);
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

  const nextStatus = body.action === "suspend" ? "suspended" : body.action === "restrict" ? "restricted" : "active";
  if (nextStatus === "suspended" || nextStatus === "active") {
    await ctx.clients.patient.setAuthUserBan(patientId, nextStatus === "suspended" ? "876000h" : "none");
  }
  await ctx.clients.admin.upsert(
    "admin_account_restrictions",
    {
      target_project: "patient",
      user_id: patientId,
      status: nextStatus,
      reason: body.reason.trim(),
      updated_by: ctx.identity.admin.id,
      updated_at: new Date().toISOString(),
    },
    "target_project,user_id",
  );

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `patient.account_${body.action}`,
    moduleKey: "patients",
    targetProject: "patient",
    targetId: patientId,
    newValue: { account_status: nextStatus },
    reason: body.reason.trim(),
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, status: nextStatus });
});

patientRoutes.post("/:id/privacy-export", async (c) => {
  const ctx = c.get("adminCtx");
  const patientId = c.req.param("id");
  await enforcePermission(ctx, "records.export_sensitive", {
    action: "patients.privacy_export_request",
    moduleKey: "patients",
    targetProject: "patient",
    targetId: patientId,
  });

  const body = (await c.req.json().catch(() => ({}))) as { reason?: string };
  const reason = (body.reason ?? "").trim();
  if (reason.length < 6) {
    return c.json({ error: "Documented compliance reason (>= 6 chars) is required." }, 400);
  }

  const approval = await createApprovalRequest(ctx, {
    actionKey: "records.export_sensitive",
    moduleKey: "medical_records",
    targetProject: "patient",
    targetId: patientId,
    summary: `Authorize privacy/clinical data export bundle for patient ${patientId.slice(0, 8)}`,
    reason,
    payload: { patient_id: patientId },
  });

  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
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
  const onlineFilter = (c.req.query("online") ?? "all").trim();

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
    query.or = `(full_name.ilike.*${clean}*,registration_number.ilike.*${clean}*,registration_council.ilike.*${clean}*)`;
  }

  const [doctors, restrictions] = await Promise.all([
    ctx.clients.doctor
      .select<{ id: string; is_online: boolean }>("doctor_profiles", {
        ...query,
        select: "id,full_name,phone,years_experience,registration_number,registration_council,verification_status,is_online:is_accepting_requests,max_concurrent_consultations,created_at,updated_at",
      })
      ,
    ctx.clients.admin
      .select<{ user_id: string; status: string }>("admin_account_restrictions", {
        target_project: "eq.doctor",
        limit: "500",
      })
      ,
  ]);

  const restrMap = new Map(restrictions.map((r) => [r.user_id, r.status]));

  const rows = doctors
    .map((d) => ({
      ...d,
      account_status: restrMap.get(d.id) ?? "active",
    }))
    .filter((d) => {
      if (onlineFilter === "online") return d.is_online;
      if (onlineFilter === "offline") return !d.is_online;
      return true;
    });

  return c.json({ doctors: rows });
});

doctorRoutes.post("/:id/dossier-export", async (c) => {
  const ctx = c.get("adminCtx");
  const doctorId = c.req.param("id");
  await enforcePermission(ctx, "records.export_sensitive", {
    action: "doctors.dossier_pdf_export",
    moduleKey: "medical_records",
    targetProject: "doctor",
    targetId: doctorId,
  });
  const body = (await c.req.json().catch(() => ({}))) as { reason?: string; approval_id?: string };
  const approvalId = (body.approval_id ?? "").trim();

  if (approvalId) {
    const approvals = await ctx.clients.admin.select<{
      id: string;
      status: string;
      action_key: string;
      target_project: string;
      target_id: string;
      reason: string;
    }>("admin_approval_requests", {
      id: `eq.${approvalId}`,
      action_key: "eq.records.export_sensitive",
      target_project: "eq.doctor",
      target_id: `eq.${doctorId}`,
      status: "eq.executed",
      select: "id,status,action_key,target_project,target_id,reason",
      limit: "1",
    });
    if (!approvals[0]) {
      return c.json({ error: "A completed two-person export approval for this doctor is required before downloading the dossier." }, 409);
    }
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "doctors.dossier_pdf_exported",
      moduleKey: "medical_records",
      targetProject: "doctor",
      targetId: doctorId,
      reason: approvals[0].reason,
      approvalId,
      ipAddress: ctx.ipAddress,
      result: "success",
    });
    return c.json({ authorized: true, approval_id: approvalId });
  }

  const reason = (body.reason ?? "").trim();
  if (reason.length < 6) return c.json({ error: "A documented compliance reason (>= 6 chars) is required." }, 400);
  const approval = await createApprovalRequest(ctx, {
    actionKey: "records.export_sensitive",
    moduleKey: "medical_records",
    targetProject: "doctor",
    targetId: doctorId,
    summary: `Authorize PDF dossier export for doctor ${doctorId.slice(0, 8)}`,
    reason,
    payload: { doctor_id: doctorId, export_format: "pdf", export_source: "doctor_detail_drawer" },
  });
  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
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

  const { doctor, admin } = ctx.clients;
  const canViewAudit = ctx.identity.effectivePermissions.includes("audit.view");
  const didEq = `eq.${doctorId}`;
  const includeRecords = c.req.query("unlock_records") === "true";
  const reason = (c.req.query("reason") ?? "").trim();

  let clinicalNotes: unknown[] = [];
  let prescriptions: unknown[] = [];
  if (includeRecords) {
    await enforcePermission(ctx, "records.view_restricted", {
      action: "doctors.clinical_records_unlock",
      moduleKey: "medical_records",
      targetProject: "doctor",
      targetId: doctorId,
    });
    if (reason.length < 5) {
      return c.json({ error: "A documented clinical reason (>= 5 chars) is required to unlock clinical notes and prescriptions." }, 400);
    }
    [clinicalNotes, prescriptions] = await Promise.all([
      doctor.select("clinical_notes", { doctor_id: didEq, order: "created_at.desc", limit: "150" }).catch(() => []),
      doctor.select("prescriptions", { doctor_id: didEq, order: "created_at.desc", limit: "150" }).catch(() => []),
    ]);
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "doctors.clinical_records_viewed",
      moduleKey: "medical_records",
      targetProject: "doctor",
      targetId: doctorId,
      reason,
      ipAddress: ctx.ipAddress,
      result: "success",
    });
  }

  const [
    authUser,
    profiles,
    specialties,
    serviceAreas,
    availability,
    credentials,
    consultations,
    ledger,
    withdrawals,
    bankDetails,
    supportTickets,
    locationLogs,
    moderationReports,
    restrictions,
    auditLogs,
  ] = await Promise.all([
    doctor.getAuthUser(doctorId).catch(() => null),
    doctor.select("doctor_profiles", { id: didEq, limit: "1" }),
    doctor.select("doctor_specialties", { doctor_id: didEq }),
    doctor.select("doctor_service_areas", { doctor_id: didEq }),
    doctor.select("doctor_availability", { doctor_id: didEq, order: "weekday.asc", limit: "21" }).catch(() => []),
    doctor.select("doctor_credentials", { doctor_id: didEq, order: "submitted_at.desc" }).catch(() => []),
    doctor.select<{ id: string; status: string }>("consultation_requests", { doctor_id: didEq, order: "created_at.desc", limit: "200" }).catch(() => []),
    doctor.select<Record<string, unknown>>("doctor_ledger_entries", { doctor_id: didEq, order: "created_at.desc", limit: "200" }).catch(() => []),
    doctor.select<Record<string, unknown>>("doctor_withdrawal_requests", { doctor_id: didEq, order: "requested_at.desc", limit: "100" }).catch(() => []),
    doctor.select<Record<string, unknown>>("doctor_withdrawal_requests", {
      doctor_id: didEq,
      select: "id,method,upi_id,bank_beneficiary_name,bank_name,bank_account_number,bank_ifsc_code,created_at,amount_paise,status",
      order: "created_at.desc",
      limit: "1",
    }).catch(() => []),
    doctor.select("support_requests", { user_id: didEq, order: "created_at.desc", limit: "50" }).catch(() => []),
    doctor.select("consultation_location_logs", { participant_id: didEq, order: "captured_at.desc", limit: "100" }).catch(() => []),
    admin.select("admin_moderation_reports", { target_user_id: didEq, order: "created_at.desc", limit: "50" }).catch(() => []),
    admin.select("admin_account_restrictions", { target_project: "eq.doctor", user_id: didEq, limit: "1" }).catch(() => []),
    canViewAudit
      ? admin.select("admin_audit_logs", { target_id: didEq, order: "created_at.desc", limit: "100" })
      : Promise.resolve([]),
  ]);

  const rawBank = bankDetails[0] ?? null;
  const accountNumber = typeof rawBank?.bank_account_number === "string" ? rawBank.bank_account_number : "";
  const maskedBank = rawBank
    ? {
        beneficiary_name: rawBank.bank_beneficiary_name ?? null,
        bank_name: rawBank.bank_name ?? null,
        ifsc_code: rawBank.bank_ifsc_code ?? null,
        upi_id: rawBank.upi_id ?? null,
        method: rawBank.method ?? null,
        account_number_masked: accountNumber.length >= 4
          ? `****${accountNumber.slice(-4)}`
          : null,
        updated_at: rawBank.created_at ?? null,
      }
    : null;
  const totalEarnedPaise = ledger
    .filter((l) => l.entry_type === "consultation_credit")
    .reduce((sum, l) => sum + Number(l.amount_paise ?? 0), 0);
  const totalWithdrawnOrPendingPaise = withdrawals
    .filter((w) => ["requested", "processing", "paid"].includes(String(w.status ?? "")))
    .reduce((sum, w) => sum + Number(w.amount_paise ?? 0), 0);

  const completed = consultations.filter((x) => x.status === "completed").length;
  const declinedOrExpired = consultations.filter((x) => x.status === "declined" || x.status === "expired").length;
  const totalOffered = completed + declinedOrExpired + consultations.filter((x) => x.status === "in_progress").length;

  return c.json({
    authUser,
    profile: profiles[0] ?? null,
    restriction: restrictions[0] ?? { status: "active", reason: null },
    recordsLocked: !includeRecords,
    specialties,
    serviceAreas,
    availability: availability[0] ?? null,
    availabilitySlots: availability,
    credentials,
    consultations,
    clinicalNotes,
    prescriptions,
    ledger,
    withdrawals,
    payoutBankDetails: maskedBank,
    walletSummary: {
      total_earned_paise: totalEarnedPaise,
      withdrawn_or_pending_paise: totalWithdrawnOrPendingPaise,
      available_estimated_paise: Math.max(0, totalEarnedPaise - totalWithdrawnOrPendingPaise),
    },
    supportTickets,
    locationLogs,
    moderationReports,
    auditLogs: canViewAudit ? auditLogs : [],
    performance: {
      completedCount: completed,
      acceptanceRatePct: totalOffered > 0 ? Math.round(((totalOffered - declinedOrExpired) / totalOffered) * 100) : 100,
      cancellationCount: consultations.filter((x) => x.status === "cancelled").length,
    },
  });
});

doctorRoutes.patch("/:id", async (c) => {
  const ctx = c.get("adminCtx");
  const doctorId = c.req.param("id");
  await enforcePermission(ctx, "doctors.verify", {
    action: "doctors.profile_edit",
    moduleKey: "doctors",
    targetProject: "doctor",
    targetId: doctorId,
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    full_name?: string;
    years_experience?: number;
    max_concurrent_consultations?: number;
    is_accepting_requests?: boolean;
    is_online?: boolean;
    bio?: string;
    reason?: string;
  };
  const reason = (body.reason ?? "").trim();
  if (reason.length < 5) {
    return c.json({ error: "Audit reason (>= 5 chars) is required to update doctor operations settings." }, 400);
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof body.full_name === "string" && body.full_name.trim().length >= 2) patch.full_name = body.full_name.trim();
  if (body.years_experience !== undefined) patch.years_experience = Math.max(0, Math.min(80, Number(body.years_experience)));
  if (body.max_concurrent_consultations !== undefined) {
    patch.max_concurrent_consultations = Math.max(1, Math.min(20, Number(body.max_concurrent_consultations)));
  }
  if (typeof body.is_accepting_requests === "boolean") patch.is_accepting_requests = body.is_accepting_requests;
  if (typeof body.is_online === "boolean") patch.is_accepting_requests = body.is_online;
  if (typeof body.bio === "string") patch.bio = body.bio.trim();

  const updated = await ctx.clients.doctor.update("doctor_profiles", { id: `eq.${doctorId}` }, patch);

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: "doctor.profile_updated",
    moduleKey: "doctors",
    targetProject: "doctor",
    targetId: doctorId,
    newValue: { ...patch, is_online: body.is_online },
    reason,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, doctor: updated[0] ?? null });
});

doctorRoutes.post("/:id/verify", async (c) => {
  const ctx = c.get("adminCtx");
  const doctorId = c.req.param("id");
  const body = await c.req.json<{ status: "verified" | "rejected" | "under_review" | "suspended"; reason: string }>();

  const requiredPerm = body.status === "suspended" ? "doctors.suspend" : "doctors.verify";
  await enforcePermission(ctx, requiredPerm, {
    action: `doctors.${body.status}`,
    moduleKey: "doctors",
    targetProject: "doctor",
    targetId: doctorId,
  });

  if (!["verified", "rejected", "under_review", "suspended"].includes(body.status)) {
    return c.json({ error: "Invalid verification status." }, 400);
  }
  if (!body.reason || body.reason.trim().length < 5) {
    return c.json({ error: "Reason for verification decision (>= 5 chars) is required." }, 400);
  }

  const prev = await ctx.clients.doctor.select<{ verification_status: string }>("doctor_profiles", {
    id: `eq.${doctorId}`,
    select: "verification_status",
    limit: "1",
  });
  if (body.status === "suspended") {
    await ctx.clients.doctor.setAuthUserBan(doctorId, "876000h");
    await ctx.clients.doctor.update("doctor_profiles", { id: `eq.${doctorId}` }, { is_accepting_requests: false }).catch(() => undefined);
  } else if (body.status === "verified") {
    await ctx.clients.doctor.setAuthUserBan(doctorId, "none");
  }
  const updated = await ctx.clients.doctor.update("doctor_profiles", { id: `eq.${doctorId}` }, {
    verification_status: body.status,
    is_accepting_requests: body.status === "verified",
    updated_at: new Date().toISOString(),
  });

  await ctx.clients.admin.upsert(
    "admin_account_restrictions",
    {
      target_project: "doctor",
      user_id: doctorId,
      status: body.status === "suspended" ? "suspended" : "active",
      reason: body.reason.trim(),
      updated_by: ctx.identity.admin.id,
      updated_at: new Date().toISOString(),
    },
    "target_project,user_id",
  );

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

  const verificationTitle =
    body.status === "verified"
      ? "Medlive Doctor Profile Verified"
      : body.status === "suspended"
        ? "Doctor Account Suspended"
        : body.status === "rejected"
          ? "Verification Application Update"
          : "Profile Under Review";
  const verificationBody =
    body.status === "verified"
      ? "Congratulations! Your clinical profile is verified. Go online to receive instant consultations."
      : body.reason.trim();
  await sendAdminFcmPush(ctx.env, ctx.clients, {
    appTarget: "medlive_doctor",
    userIds: [doctorId],
    notificationType: "doctor_verification",
    title: verificationTitle,
    body: verificationBody,
    data: { verification_status: body.status },
  }).catch(() => undefined);

  return c.json({ doctor: updated[0] ?? null });
});
