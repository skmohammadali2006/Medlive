import { Hono } from "hono";
import type { AdminRequestContext } from "../security/rbac";
import { enforcePermission } from "../security/rbac";
import type { Env } from "../env";

export const overviewRoutes = new Hono<{
  Bindings: Env;
  Variables: { adminCtx: AdminRequestContext };
}>();

overviewRoutes.get("/me", async (c) => {
  const ctx = c.get("adminCtx");
  return c.json(ctx.identity);
});

overviewRoutes.get("/overview", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "overview.view", { action: "overview.view", moduleKey: "overview" });

  const { patient, doctor, admin } = ctx.clients;
  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const trendWindowStart = new Date(todayStart);
  trendWindowStart.setUTCDate(trendWindowStart.getUTCDate() - 13);
  const trendWindowEnd = new Date(todayStart);
  trendWindowEnd.setUTCDate(trendWindowEnd.getUTCDate() + 1);
  const trendFrom = trendWindowStart.toISOString();
  const trendTo = trendWindowEnd.toISOString();

  const [
    patientMetricsRows,
    patientRegistrationRows,
    doctorMetricsRows,
    doctorTrendRows,
    distributionRows,
    adminMetricsRows,
    activeConsultations,
    activeCalls,
    incidents,
  ] = await Promise.all([
    patient.rpc<Array<{
      total_patients: number;
      walk_coins_issued: number;
      walk_coins_balance: number;
      carecore_ai_requests: number;
      carecore_urgent_alerts: number;
      pending_walk_withdrawals_count: number;
    }>>("admin_get_overview_metrics", {}),
    patient.rpc<Array<{ day: string; patient_registrations: number }>>(
      "admin_get_overview_daily_registrations",
      { p_from: trendFrom, p_to: trendTo },
    ),
    doctor.rpc<Array<{
      total_doctors: number;
      verified_doctors: number;
      pending_doctors: number;
      rejected_doctors: number;
      online_doctors: number;
      consultations_requested: number;
      consultations_accepted: number;
      consultations_completed: number;
      consultations_cancelled: number;
      consultations_expired: number;
      active_audio_calls: number;
      successful_payments: number;
      failed_or_refunded_payments: number;
      daily_active_estimate: number;
      patient_wallet_liability_paise: number;
      doctor_available_earnings_paise: number;
      total_platform_revenue_paise: number;
      gross_transaction_volume_paise: number;
      pending_doctor_withdrawals_count: number;
    }>>("admin_get_overview_metrics", {}),
    doctor.rpc<Array<{
      day: string;
      consultation_requests: number;
      completed_consultations: number;
      revenue_paise: number;
      gtv_paise: number;
    }>>(
      "admin_get_overview_daily_consultations",
      { p_from: trendFrom, p_to: trendTo },
    ),
    doctor.rpc<Array<{ dimension: string; label: string; value: number }>>(
      "admin_get_overview_distributions",
      {},
    ),
    admin.rpc<Array<{
      pending_approvals_count: number;
      open_incidents_count: number;
    }>>("admin_get_overview_metrics", {}),
    doctor.select<Record<string, unknown>>("consultation_requests", {
      status: "in.(pending,offered,accepted,in_progress)",
      select: "id,patient_id,doctor_id,status,payment_status,request_type,specialty,created_at",
      order: "created_at.desc",
      limit: "12",
    }),
    doctor.select<{ id: string; consultation_id: string; status: string; started_at: string | null }>("audio_call_sessions", {
      status: "in.(ringing,connected)",
      select: "id,consultation_id,status,started_at",
      order: "created_at.desc",
      limit: "10",
    }),
    admin.select<{ id: string; severity: string; component: string; title: string; status: string; created_at: string }>("admin_incidents", {
      status: "eq.open",
      order: "created_at.desc",
      limit: "20",
    }),
  ]);

  const patientMetrics = patientMetricsRows[0];
  const doctorMetrics = doctorMetricsRows[0];
  const adminMetrics = adminMetricsRows[0];
  if (!patientMetrics || !doctorMetrics || !adminMetrics) {
    throw new Error("One or more overview aggregate RPCs returned no result. Refusing to show sampled or incomplete totals.");
  }

  const trendByDate = new Map<string, {
    date: string;
    patientRegistrations: number;
    consultationRequests: number;
    completedConsultations: number;
    revenuePaise: number;
    gtvPaise: number;
  }>();
  for (let offset = 0; offset < 14; offset += 1) {
    const day = new Date(trendWindowStart);
    day.setUTCDate(day.getUTCDate() + offset);
    const key = day.toISOString().slice(0, 10);
    trendByDate.set(key, {
      date: key,
      patientRegistrations: 0,
      consultationRequests: 0,
      completedConsultations: 0,
      revenuePaise: 0,
      gtvPaise: 0,
    });
  }

  for (const row of patientRegistrationRows) {
    const point = trendByDate.get(String(row.day).slice(0, 10));
    if (point) point.patientRegistrations = Number(row.patient_registrations ?? 0);
  }
  for (const row of doctorTrendRows) {
    const point = trendByDate.get(String(row.day).slice(0, 10));
    if (!point) continue;
    point.consultationRequests = Number(row.consultation_requests ?? 0);
    point.completedConsultations = Number(row.completed_consultations ?? 0);
    point.revenuePaise = Number(row.revenue_paise ?? 0);
    point.gtvPaise = Number(row.gtv_paise ?? 0);
  }

  const distributionFor = (dimension: string) =>
    distributionRows
      .filter((row) => row.dimension === dimension)
      .map((row) => ({ label: String(row.label ?? "unknown"), value: Number(row.value ?? 0) }))
      .sort((a, b) => b.value - a.value);

  return c.json({
    dataSources: {
      adminConfigured: admin.isConfigured,
      patientConfigured: patient.isConfigured,
      doctorConfigured: doctor.isConfigured,
    },
    stats: {
      totalPatients: Number(patientMetrics.total_patients),
      dailyActiveEstimate: Number(doctorMetrics.daily_active_estimate),
      totalDoctors: Number(doctorMetrics.total_doctors),
      verifiedDoctors: Number(doctorMetrics.verified_doctors),
      pendingDoctors: Number(doctorMetrics.pending_doctors),
      rejectedDoctors: Number(doctorMetrics.rejected_doctors),
      onlineDoctors: Number(doctorMetrics.online_doctors),
      offlineDoctors: Math.max(0, Number(doctorMetrics.total_doctors) - Number(doctorMetrics.online_doctors)),
      consultationsRequested: Number(doctorMetrics.consultations_requested),
      consultationsAccepted: Number(doctorMetrics.consultations_accepted),
      consultationsCompleted: Number(doctorMetrics.consultations_completed),
      consultationsCancelled: Number(doctorMetrics.consultations_cancelled),
      consultationsExpired: Number(doctorMetrics.consultations_expired),
      activeAudioCalls: Number(doctorMetrics.active_audio_calls),
      successfulPayments: Number(doctorMetrics.successful_payments),
      failedOrRefundedPayments: Number(doctorMetrics.failed_or_refunded_payments),
      patientWalletLiabilityPaise: Number(doctorMetrics.patient_wallet_liability_paise),
      doctorAvailableEarningsPaise: Number(doctorMetrics.doctor_available_earnings_paise),
      pendingDoctorWithdrawalsCount: Number(doctorMetrics.pending_doctor_withdrawals_count),
      pendingWalkWithdrawalsCount: Number(patientMetrics.pending_walk_withdrawals_count),
      totalPlatformRevenuePaise: Number(doctorMetrics.total_platform_revenue_paise),
      grossTransactionVolumePaise: Number(doctorMetrics.gross_transaction_volume_paise),
      walkCoinsIssued: Number(patientMetrics.walk_coins_issued),
      walkCoinsRedeemed: Math.max(0, Number(patientMetrics.walk_coins_issued) - Number(patientMetrics.walk_coins_balance)),
      carecoreAiRequests: Number(patientMetrics.carecore_ai_requests),
      carecoreUrgentAlerts: Number(patientMetrics.carecore_urgent_alerts),
      pendingApprovalsCount: Number(adminMetrics.pending_approvals_count),
      openIncidentsCount: Number(adminMetrics.open_incidents_count),
    },
    trends: {
      windowDays: 14,
      sourceSampleLimits: null,
      daily: Array.from(trendByDate.values()),
    },
    distributions: {
      doctorVerification: distributionFor("doctor_verification"),
      consultationStatus: distributionFor("consultation_status"),
      paymentStatus: distributionFor("payment_status"),
    },
    queues: {
      activeConsultations,
      activeCalls,
      openIncidents: incidents,
    },
  });
});

overviewRoutes.get("/search", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "overview.view", { action: "global.search", moduleKey: "overview" });

  const q = (c.req.query("q") ?? "").trim();
  if (q.length < 2) {
    return c.json({ patients: [], doctors: [], consultations: [], transactions: [], tickets: [] });
  }
  const ilike = `ilike.*${q.replace(/[*(),]/g, "")}*`;
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const exactUserId = uuidPattern.test(q);
  const { patient, doctor } = ctx.clients;
  const canPatients = ctx.identity.effectivePermissions.includes("patients.view");
  const canDoctors = ctx.identity.effectivePermissions.includes("doctors.view");
  const canConsults = ctx.identity.effectivePermissions.includes("consultations.view");
  const canFinance = ctx.identity.effectivePermissions.includes("finance.view");
  const canSupport = ctx.identity.effectivePermissions.includes("support.view");

  const [patients, doctors, consultations, walletTxs, supportTickets] = await Promise.all([
    canPatients && exactUserId
      ? patient.select("patient_profiles", { id: `eq.${q}`, select: "id,preferred_language,created_at", limit: "1" }).catch(() => [])
      : Promise.resolve([]),
    canDoctors
      ? doctor.select("doctor_profiles", { full_name: ilike, select: "id,full_name,verification_status", limit: "8" }).catch(() => [])
      : Promise.resolve([]),
    canConsults
      ? doctor.select("consultation_requests", { specialty: ilike, select: "id,specialty,status,request_type,created_at", limit: "8" }).catch(() => [])
      : Promise.resolve([]),
    canFinance
      ? doctor.select("patient_wallet_transactions", { description: ilike, select: "id,patient_id,entry_type,amount_paise,description,created_at", limit: "8" }).catch(() => [])
      : Promise.resolve([]),
    canSupport
      ? patient.select("support_requests", { subject: ilike, select: "id,subject,category,status,created_at", limit: "8" }).catch(() => [])
      : Promise.resolve([]),
  ]);

  return c.json({ patients, doctors, consultations, transactions: walletTxs, tickets: supportTickets });
});
