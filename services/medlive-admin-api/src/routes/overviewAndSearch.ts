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

  const [
    patientProfiles,
    walkBalances,
    aiLogs,
    doctorProfiles,
    doctorAvail,
    consultations,
    activeCalls,
    wallets,
    doctorLedger,
    doctorWithdrawals,
    walkWithdrawals,
    incidents,
    pendingApprovals,
  ] = await Promise.all([
    patient.select<{ id: string; created_at: string }>("patient_profiles", { select: "id,created_at", limit: "1000" }),
    patient.select<{ coin_balance: number; lifetime_coins_earned: number }>("patient_walk_balances", { select: "coin_balance,lifetime_coins_earned", limit: "1000" }).catch(() => []),
    patient.select<{ id: string; created_at: string; urgency_level: string }>("carecore_ai_logs", { select: "id,created_at,urgency_level", limit: "500" }).catch(() => []),
    doctor.select<{ id: string; verification_status: string; is_accepting_requests: boolean }>("doctor_profiles", { select: "id,verification_status,is_accepting_requests", limit: "1000" }),
    doctor.select<{ doctor_id: string; is_online: boolean }>("doctor_availability", { select: "doctor_id,is_online", limit: "1000" }).catch(() => []),
    doctor.select<{ id: string; status: string; payment_status: string; patient_price_paise: number; platform_fee_paise: number; request_type: string; specialty: string | null; created_at: string }>("consultation_requests", {
      select: "id,status,payment_status,patient_price_paise,platform_fee_paise,request_type,specialty,created_at",
      order: "created_at.desc",
      limit: "500",
    }),
    doctor.select<{ id: string; consultation_id: string; status: string; started_at: string | null }>("audio_call_sessions", {
      select: "id,consultation_id,status,started_at",
      order: "created_at.desc",
      limit: "100",
    }).catch(() => []),
    doctor.select<{ balance_paise: number }>("patient_wallets", { select: "balance_paise", limit: "1000" }).catch(() => []),
    doctor.select<{ entry_type: string; amount_paise: number }>("doctor_ledger_entries", { select: "entry_type,amount_paise", limit: "1000" }).catch(() => []),
    doctor.select<{ id: string; status: string; amount_paise: number }>("doctor_withdrawal_requests", { select: "id,status,amount_paise", limit: "200" }).catch(() => []),
    patient.select<{ id: string; status: string; coins_spent: number }>("patient_walk_withdrawals", { select: "id,status,coins_spent", limit: "200" }).catch(() => []),
    admin.select<{ id: string; severity: string; component: string; title: string; status: string; created_at: string }>("admin_incidents", {
      status: "eq.open",
      order: "created_at.desc",
      limit: "20",
    }).catch(() => []),
    admin.select<{ id: string }>("admin_approval_requests", { status: "eq.pending", select: "id", limit: "100" }).catch(() => []),
  ]);

  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const activeTodayPatients = new Set(
    consultations.filter((x) => now - new Date(x.created_at).getTime() <= dayMs).map((x) => x.id),
  ).size;

  const onlineDoctorIds = new Set(doctorAvail.filter((d) => d.is_online).map((d) => d.doctor_id));
  const verifiedDoctors = doctorProfiles.filter((d) => d.verification_status === "verified").length;
  const pendingDoctors = doctorProfiles.filter((d) => d.verification_status === "pending" || d.verification_status === "under_review").length;
  const rejectedDoctors = doctorProfiles.filter((d) => d.verification_status === "rejected").length;

  const totalPatientWalletPaise = wallets.reduce((acc, w) => acc + Number(w.balance_paise ?? 0), 0);
  const completedConsults = consultations.filter((c) => c.status === "completed");
  const totalRevenuePaise = completedConsults.reduce((acc, c) => acc + Number(c.platform_fee_paise ?? 0), 0);
  const grossConsultationPaise = completedConsults.reduce((acc, c) => acc + Number(c.patient_price_paise ?? 0), 0);
  const doctorEarnedPaise = doctorLedger.filter((l) => l.amount_paise > 0).reduce((a, b) => a + b.amount_paise, 0);
  const doctorPaidOutPaise = doctorLedger.filter((l) => l.amount_paise < 0).reduce((a, b) => a + Math.abs(b.amount_paise), 0);

  const coinsIssued = walkBalances.reduce((a, w) => a + Number(w.lifetime_coins_earned ?? 0), 0);
  const coinsBalance = walkBalances.reduce((a, w) => a + Number(w.coin_balance ?? 0), 0);

  return c.json({
    dataSources: {
      adminConfigured: admin.isConfigured,
      patientConfigured: patient.isConfigured,
      doctorConfigured: doctor.isConfigured,
    },
    stats: {
      totalPatients: patientProfiles.length,
      dailyActiveEstimate: activeTodayPatients + walkBalances.length,
      totalDoctors: doctorProfiles.length,
      verifiedDoctors,
      pendingDoctors,
      rejectedDoctors,
      onlineDoctors: onlineDoctorIds.size,
      offlineDoctors: Math.max(0, doctorProfiles.length - onlineDoctorIds.size),
      consultationsRequested: consultations.length,
      consultationsAccepted: consultations.filter((c) => c.status === "accepted" || c.status === "in_progress").length,
      consultationsCompleted: completedConsults.length,
      consultationsCancelled: consultations.filter((c) => c.status === "cancelled").length,
      consultationsExpired: consultations.filter((c) => c.status === "expired").length,
      activeAudioCalls: activeCalls.filter((call) => ["ringing", "connecting", "connected", "reconnecting"].includes(call.status)).length,
      successfulPayments: consultations.filter((c) => c.payment_status === "paid").length,
      failedOrRefundedPayments: consultations.filter((c) => c.payment_status === "refunded" || c.payment_status === "failed").length,
      patientWalletLiabilityPaise: totalPatientWalletPaise,
      doctorAvailableEarningsPaise: Math.max(0, doctorEarnedPaise - doctorPaidOutPaise),
      pendingDoctorWithdrawalsCount: doctorWithdrawals.filter((w) => w.status === "pending" || w.status === "under_review").length,
      pendingWalkWithdrawalsCount: walkWithdrawals.filter((w) => w.status === "pending_review").length,
      totalPlatformRevenuePaise: totalRevenuePaise,
      grossTransactionVolumePaise: grossConsultationPaise,
      walkCoinsIssued: coinsIssued,
      walkCoinsRedeemed: Math.max(0, coinsIssued - coinsBalance),
      carecoreAiRequests: aiLogs.length,
      carecoreUrgentAlerts: aiLogs.filter((l) => l.urgency_level === "urgent").length,
      pendingApprovalsCount: pendingApprovals.length,
    },
    queues: {
      activeConsultations: consultations.filter((c) => ["pending", "offered", "accepted", "in_progress"].includes(c.status)).slice(0, 12),
      activeCalls: activeCalls.slice(0, 10),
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
  const { patient, doctor } = ctx.clients;
  const canPatients = ctx.identity.effectivePermissions.includes("patients.view");
  const canDoctors = ctx.identity.effectivePermissions.includes("doctors.view");
  const canConsults = ctx.identity.effectivePermissions.includes("consultations.view");
  const canFinance = ctx.identity.effectivePermissions.includes("finance.view");
  const canSupport = ctx.identity.effectivePermissions.includes("support.view");

  const [patients, doctors, consultations, walletTxs, supportTickets] = await Promise.all([
    canPatients
      ? patient.select("patient_profiles", { or: `(full_name.${ilike},phone.${ilike},locality.${ilike})`, select: "id,full_name,phone,locality,created_at", limit: "8" }).catch(() => [])
      : Promise.resolve([]),
    canDoctors
      ? doctor.select("doctor_profiles", { or: `(full_name.${ilike},registration_number.${ilike})`, select: "id,full_name,verification_status,registration_number", limit: "8" }).catch(() => [])
      : Promise.resolve([]),
    canConsults
      ? doctor.select("consultation_requests", { or: `(specialty.${ilike},symptoms_summary.${ilike})`, select: "id,specialty,status,request_type,created_at", limit: "8" }).catch(() => [])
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
