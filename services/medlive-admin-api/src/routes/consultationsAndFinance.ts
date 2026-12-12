import { Hono } from "hono";
import { sendAdminFcmPush } from "../clients/fcm";
import type { Env } from "../env";
import type { AdminRequestContext } from "../security/rbac";
import { createApprovalRequest, enforcePermission, recordAuditLog } from "../security/rbac";

type RouteContext = {
  Bindings: Env;
  Variables: { adminCtx: AdminRequestContext };
};

export const consultationRoutes = new Hono<RouteContext>();
export const financeRoutes = new Hono<RouteContext>();

const ALLOWED_INTERVENTION_TRANSITIONS: Record<string, string[]> = {
  cancel: ["payment_pending", "pending", "offered", "declined"],
  retry_match: ["pending", "offered", "declined"],
  reassign: ["pending", "offered", "declined"],
  escalate: ["payment_pending", "pending", "offered", "declined", "accepted", "in_progress"],
};

consultationRoutes.get("/", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "consultations.view", {
    action: "consultations.list",
    moduleKey: "consultations",
  });

  const status = (c.req.query("status") ?? "").trim();
  const q = (c.req.query("q") ?? "").trim();
  const query: Record<string, string> = {
    select: "id,patient_id,doctor_id,patient_display_name,specialty,request_type,status,payment_status,patient_price_paise,doctor_entitlement_paise,platform_fee_paise,offer_attempt_count,offer_expires_at,created_at,accepted_at,completed_at",
    order: "created_at.desc",
    limit: "120",
  };
  if (status && status !== "all") {
    query.status = `eq.${status}`;
  }
  if (q.length >= 2) {
    const clean = q.replace(/[*(),]/g, "");
    // Symptoms are clinical content. Search only non-clinical specialty metadata.
    query.or = `(specialty.ilike.*${clean}*)`;
  }

  const [rows, summaryRows, segMetaRows] = await Promise.all([
    ctx.clients.doctor.select<Record<string, unknown>>("consultation_requests", query).catch(() => []),
    ctx.clients.doctor
      .select<{ consultation_id?: string; segment_count?: number; languages_used?: string[] }>(
        "consultation_transcript_summaries",
        { select: "consultation_id,segment_count,languages_used", limit: "200" },
      )
      .catch(() => []),
    ctx.clients.doctor
      .select<{ consultation_id?: string; detected_language?: string }>(
        "consultation_transcript_segments",
        { select: "consultation_id,detected_language", order: "created_at.desc", limit: "500" },
      )
      .catch(() => []),
  ]);

  const countByCid = new Map<string, number>();
  const langsByCid = new Map<string, Set<string>>();
  for (const seg of segMetaRows) {
    const cid = String(seg.consultation_id ?? "");
    if (!cid) continue;
    countByCid.set(cid, (countByCid.get(cid) ?? 0) + 1);
    if (seg.detected_language) {
      if (!langsByCid.has(cid)) langsByCid.set(cid, new Set());
      langsByCid.get(cid)!.add(String(seg.detected_language).toUpperCase());
    }
  }
  for (const sum of summaryRows) {
    const cid = String(sum.consultation_id ?? "");
    if (!cid) continue;
    const sc = Number(sum.segment_count ?? 0);
    if (sc > (countByCid.get(cid) ?? 0)) countByCid.set(cid, sc);
    if (Array.isArray(sum.languages_used)) {
      if (!langsByCid.has(cid)) langsByCid.set(cid, new Set());
      for (const l of sum.languages_used) {
        if (l) langsByCid.get(cid)!.add(String(l).toUpperCase());
      }
    }
  }

  const enriched = rows.map((r) => {
    const cid = String(r.id ?? "");
    return {
      ...r,
      // Do not send identifying or clinical request details in the general list.
      patient_display_name: "Patient",
      transcript_segment_count: countByCid.get(cid) ?? 0,
      transcript_languages: Array.from(langsByCid.get(cid) ?? []),
    };
  });

  return c.json({ consultations: enriched });
});

consultationRoutes.get("/:id", async (c) => {
  const ctx = c.get("adminCtx");
  const consultationId = c.req.param("id");
  await enforcePermission(ctx, "consultations.view", {
    action: "consultations.detail_view",
    moduleKey: "consultations",
    targetProject: "doctor",
    targetId: consultationId,
  });

  const { doctor, patient, admin } = ctx.clients;
  const canViewAudit = ctx.identity.effectivePermissions.includes("audit.view");
  const canViewFinance = ctx.identity.effectivePermissions.includes("finance.view");
  const cidEq = `eq.${consultationId}`;
  const includeClinicalRecords = c.req.query("unlock_records") === "true";
  const reason = (c.req.query("reason") ?? "").trim();
  if (includeClinicalRecords) {
    return c.json({
      error: "Bulk clinical-record access is disabled. Request a two-person grant for one exact medical resource.",
    }, 403);
  }

  let clinicalNotes: unknown[] = [];
  let prescriptions: Record<string, unknown>[] = [];
  let transcriptSegments: Record<string, unknown>[] = [];
  let transcriptSummary: Record<string, unknown> | null = null;
  if (includeClinicalRecords) {
    await enforcePermission(ctx, "records.view_restricted", {
      action: "consultations.clinical_records_unlock",
      moduleKey: "medical_records",
      targetProject: "doctor",
      targetId: consultationId,
    });
    if (reason.length < 5) {
      return c.json({ error: "A documented clinical reason (>= 5 chars) is required to unlock clinical notes and prescriptions." }, 400);
    }
    const [notesRows, rxRows, segmentRows, summaryRows] = await Promise.all([
      doctor.select("clinical_notes", { consultation_id: cidEq, select: "id,consultation_id,subjective,objective,assessment,plan,approved_at,created_at,updated_at", order: "created_at.desc", limit: "10" }).catch(() => []),
      doctor.select<Record<string, unknown>>("prescriptions", { consultation_id: cidEq, select: "id,consultation_id,diagnosis,medicines,instructions,follow_up_on,status,pdf_storage_path,signed_at,created_at", order: "created_at.desc", limit: "10" }).catch(() => []),
      doctor.select<Record<string, unknown>>("consultation_transcript_segments", { consultation_id: cidEq, select: "id,seq,speaker_role,speaker_name,language_mode,detected_language,transcript_text,english_translation,started_at_ms,created_at", order: "started_at_ms.asc,seq.asc", limit: "500" }).catch(() => []),
      doctor.select<Record<string, unknown>>("consultation_transcript_summaries", { consultation_id: cidEq, select: "consultation_id,chief_complaint,summary_text,key_points,languages_used,segment_count,updated_at", limit: "1" }).catch(() => []),
    ]);
    clinicalNotes = notesRows;
    prescriptions = rxRows;
    transcriptSegments = segmentRows;
    transcriptSummary = summaryRows[0] ?? null;
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "consultations.clinical_records_viewed",
      moduleKey: "medical_records",
      targetProject: "doctor",
      targetId: consultationId,
      reason,
      ipAddress: ctx.ipAddress,
      result: "success",
    });
  }

  const rows = await doctor
    .select<{
      id: string;
      patient_id?: string | null;
      doctor_id?: string | null;
      status: string;
      [k: string]: unknown;
    }>("consultation_requests", {
      id: cidEq,
      select: "id,patient_id,doctor_id,specialty,request_type,status,payment_status,patient_price_paise,doctor_entitlement_paise,platform_fee_paise,offer_attempt_count,offer_expires_at,created_at,accepted_at,completed_at,patient_location_updated_at,doctor_location_updated_at",
      limit: "1",
    })
    .catch(() => []);

  const request = rows[0] ?? null;
  if (!request) {
    return c.json({ error: "Consultation not found." }, 404);
  }

  const [
    patientRows,
    doctorRows,
    offers,
    ledgerEntries,
    walletTx,
    callSessions,
    callSignals,
    messages,
    locationLogs,
    doctorAreas,
    auditTrail,
  ] = await Promise.all([
    request.patient_id
      ? patient
          .select("patient_profiles", { id: `eq.${request.patient_id}`, select: "id,preferred_language,created_at", limit: "1" })
          .catch(() => [])
      : Promise.resolve([]),
    request.doctor_id
      ? doctor
          .select("doctor_profiles", { id: `eq.${request.doctor_id}`, select: "id,full_name,verification_status,is_accepting_requests,created_at", limit: "1" })
          .catch(() => [])
      : Promise.resolve([]),
    doctor.select("doctor_offer_attempts", { consultation_id: cidEq, select: "id,consultation_id,doctor_id,attempt_number,state,offered_at,expires_at,responded_at,created_at", order: "attempt_number.desc", limit: "30" }).catch(() => []),
    canViewFinance
      ? doctor.select("doctor_ledger_entries", {
          consultation_id: cidEq,
          select: "id,doctor_id,consultation_id,entry_type,amount_paise,currency,description,created_at,admin_approval_id,withdrawal_request_id",
          order: "created_at.desc",
          limit: "20",
        }).catch(() => [])
      : Promise.resolve([]),
    canViewFinance
      ? doctor.select("patient_wallet_transactions", {
          consultation_id: cidEq,
          select: "id,patient_id,consultation_id,entry_type,amount_paise,balance_after_paise,currency,description,created_at,walk_withdrawal_id,admin_approval_id",
          order: "created_at.desc",
          limit: "20",
        }).catch(() => [])
      : Promise.resolve([]),
    doctor.select<Record<string, unknown>>("audio_call_sessions", { consultation_id: cidEq, select: "id,consultation_id,patient_id,doctor_id,status,created_at,started_at,ended_at,duration_seconds", order: "created_at.desc", limit: "10" }).catch(() => []),
    doctor.select("audio_call_signals", { consultation_id: cidEq, select: "id,audio_call_session_id,room_id,consultation_id,sender_id,recipient_id,signal_type,created_at", order: "created_at.desc", limit: "50" }).catch(() => []),
    doctor.select("consultation_messages", { consultation_id: cidEq, select: "id,consultation_id,sender_id,message_type,created_at", order: "created_at.asc", limit: "100" }).catch(() => []),
    doctor.select<Record<string, unknown>>("consultation_location_logs", { consultation_id: cidEq, select: "id,consultation_id,participant_id,participant_role,event_stage,captured_at", order: "captured_at.desc", limit: "120" }).catch(() => []),
    request.doctor_id
      ? doctor.select<Record<string, unknown>>("doctor_service_areas", { doctor_id: `eq.${request.doctor_id}`, select: "id,locality,city,state,country_code,radius_km,created_at", limit: "5" }).catch(() => [])
      : Promise.resolve([]),
    canViewAudit
      ? admin.select("admin_audit_logs", { target_id: cidEq, select: "id,admin_email,admin_role,action,reason,result,created_at", order: "created_at.desc", limit: "30" })
      : Promise.resolve([]),
  ]);

  const latestPatientLog = locationLogs.find((l) => l.participant_role === "patient") ?? null;
  const latestDoctorLog = locationLogs.find((l) => l.participant_role === "doctor") ?? null;
  // Precise GPS and locality are not included in ordinary Admin consultation detail.
  const pLat: number | null = null;
  const pLng: number | null = null;
  const dLat: number | null = null;
  const dLng: number | null = null;
  const liveDistanceKm: number | null = null;
  const locationTelemetry = {
    patient_live: {
      latitude: pLat,
      longitude: pLng,
      accuracy_meters: null,
      locality: null,
      updated_at: (request.patient_location_updated_at as string | null | undefined) ?? (latestPatientLog?.captured_at as string | null | undefined) ?? null,
    },
    doctor_live: {
      latitude: dLat,
      longitude: dLng,
      accuracy_meters: null,
      updated_at: (request.doctor_location_updated_at as string | null | undefined) ?? (latestDoctorLog?.captured_at as string | null | undefined) ?? null,
    },
    doctor_clinic_area: doctorAreas[0] ?? null,
    distance_km: liveDistanceKm,
    logs: locationLogs,
  };

  const timeline = [
    { label: "Consultation Requested", timestamp: request.created_at ?? null, detail: `Status: ${request.status}` },
    ...locationLogs.slice(0, 12).map((loc) => ({
      label: `Live GPS · ${String(loc.participant_role ?? "").toUpperCase()} (${String(loc.event_stage ?? "checkpoint")})`,
      timestamp: loc.captured_at ?? null,
      detail: "Location checkpoint recorded. Precise coordinates are restricted.",
    })),
    ...callSessions.map((s: Record<string, unknown>) => ({
      label: "Audio Call Session",
      timestamp: s.started_at ?? s.created_at ?? null,
      detail: `Session ${String(s.status ?? "unknown")}`,
    })),
    ...prescriptions.map((rx: Record<string, unknown>) => ({
      label: "Prescription Issued",
      timestamp: rx.created_at ?? null,
      detail: rx.pdf_storage_path ? "Signed PDF generated" : "Draft Rx",
    })),
    ...(transcriptSummary
      ? [{
          label: "Conversation Transcript Summarized",
          timestamp: transcriptSummary.updated_at ?? null,
          detail: `${String(transcriptSummary.segment_count ?? transcriptSegments.length)} utterances saved`,
        }]
      : []),
  ];

  const restrictedRequest = {
    ...request,
    patient_display_name: "Patient",
    patient_locality: null,
    symptoms_summary: request.symptoms_summary ? "[restricted]" : null,
    patient_live_latitude: null,
    patient_live_longitude: null,
    patient_live_accuracy_m: null,
    doctor_live_latitude: null,
    doctor_live_longitude: null,
    doctor_live_accuracy_m: null,
  };

  return c.json({
    consultation: restrictedRequest,
    records_locked: true,
    tabs: {
      request: restrictedRequest,
      patient: patientRows[0] ?? null,
      doctor: doctorRows[0] ?? null,
      matching_offers: offers,
      payment: { wallet_transactions: walletTx, doctor_ledger_entries: ledgerEntries },
      call_session: { sessions: callSessions, signals: callSignals },
      location_telemetry: locationTelemetry,
      messages,
      clinical_notes: clinicalNotes,
      prescriptions,
      transcript_segments: transcriptSegments,
      transcript_summary: transcriptSummary,
      timeline,
      audit_trail: canViewAudit ? auditTrail : [],
    },
  });
});

consultationRoutes.post("/:id/action", async (c) => {
  const ctx = c.get("adminCtx");
  const consultationId = c.req.param("id");
  await enforcePermission(ctx, "consultations.intervene", {
    action: "consultations.intervene",
    moduleKey: "consultations",
    targetProject: "doctor",
    targetId: consultationId,
  });

  const body = (await c.req.json().catch(() => ({}))) as {
    action?: "cancel" | "retry_match" | "reassign" | "escalate";
    target_doctor_id?: string;
    reason?: string;
  };
  const action = body.action;
  const reason = (body.reason ?? "").trim();

  if (!action || !(action in ALLOWED_INTERVENTION_TRANSITIONS)) {
    return c.json({ error: "Invalid consultation action. Allowed: cancel, retry_match, reassign, escalate." }, 400);
  }
  if (reason.length < 5) {
    return c.json({ error: "Reason (>= 5 chars) is required for consultation intervention." }, 400);
  }

  const rows = await ctx.clients.doctor
    .select<{ id: string; status: string; doctor_id?: string | null; patient_id?: string | null }>("consultation_requests", {
      id: `eq.${consultationId}`,
      select: "id,status,patient_id,doctor_id",
      limit: "1",
    })
    .catch(() => []);
  const current = rows[0];
  if (!current) {
    return c.json({ error: "Consultation not found." }, 404);
  }

  const currentStatus = String(current.status ?? "").toLowerCase();
  const allowedStates = ALLOWED_INTERVENTION_TRANSITIONS[action];
  if (!allowedStates || !allowedStates.includes(currentStatus)) {
    return c.json(
      { error: `Illegal state transition: cannot '${action}' consultation currently in '${current.status}' state.` },
      409,
    );
  }

  let nextStatus = current.status;
  let nextDoctorId = current.doctor_id ?? null;
  if (action === "cancel") {
    const cancellationRows = await ctx.clients.doctor.rpc<Array<{
      request_id: string;
      patient_id: string;
      doctor_id: string | null;
      request_status: string;
      payment_status: string;
      refunded: boolean;
    }>>("admin_cancel_consultation", { p_request_id: consultationId });
    const cancellation = Array.isArray(cancellationRows) ? cancellationRows[0] : undefined;
    if (!cancellation) return c.json({ error: "Cancellation service did not return a result." }, 502);

    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "consultation.cancel",
      moduleKey: "consultations",
      targetProject: "doctor",
      targetId: consultationId,
      previousValue: { status: current.status },
      newValue: {
        status: cancellation.request_status,
        payment_status: cancellation.payment_status,
        refunded: cancellation.refunded,
      },
      reason,
      ipAddress: ctx.ipAddress,
      result: "success",
    });

    await sendAdminFcmPush(ctx.env, ctx.clients, {
      appTarget: "medlive_patient",
      userIds: [cancellation.patient_id],
      notificationType: "consultation_cancelled",
      title: "Consultation cancelled",
      body: cancellation.refunded
        ? "Your consultation was cancelled and the wallet debit was refunded."
        : "Your unaccepted consultation was cancelled. No wallet refund was required.",
      data: { consultation_id: consultationId, status: "cancelled" },
    }).catch(() => undefined);

    if (cancellation.doctor_id) {
      await sendAdminFcmPush(ctx.env, ctx.clients, {
        appTarget: "medlive_doctor",
        userIds: [cancellation.doctor_id],
        notificationType: "consultation_cancelled",
        title: "Consultation withdrawn",
        body: "This consultation offer was cancelled by Medlive support.",
        data: { consultation_id: consultationId, status: "cancelled" },
      }).catch(() => undefined);
    }

    return c.json({
      ok: true,
      consultation_id: consultationId,
      previous_status: current.status,
      new_status: cancellation.request_status,
      refunded: cancellation.refunded,
      payment_status: cancellation.payment_status,
    });
  } else if (action === "retry_match") {
    const retryRows = await ctx.clients.doctor.rpc<Array<{
      request_id: string;
      assigned_doctor_id: string | null;
      request_status: string;
      attempt_number: number;
      offer_expires_at: string | null;
    }>>("offer_next_doctor", {
      p_request_id: consultationId,
      p_offer_seconds: 10,
    });
    const retry = Array.isArray(retryRows) ? retryRows[0] : undefined;
    if (!retry) return c.json({ error: "Matching service did not return a consultation offer." }, 502);

    const newOfferCreated = Boolean(
      retry.assigned_doctor_id &&
      (current.status !== "offered" || String(current.doctor_id ?? "") !== String(retry.assigned_doctor_id)),
    );
    if (newOfferCreated && retry.assigned_doctor_id) {
      await sendAdminFcmPush(ctx.env, ctx.clients, {
        appTarget: "medlive_doctor",
        userIds: [retry.assigned_doctor_id],
        notificationType: "consultation_offer",
        title: "New consultation offer",
        body: "A consultation has been returned to matching and is waiting for your response.",
        data: {
          consultation_id: consultationId,
          status: retry.request_status,
          offer_expires_at: retry.offer_expires_at ?? "",
          attempt_number: String(retry.attempt_number),
        },
      }).catch(() => undefined);
      if (current.patient_id) {
        await sendAdminFcmPush(ctx.env, ctx.clients, {
          appTarget: "medlive_patient",
          userIds: [current.patient_id],
          notificationType: "consultation_matching",
          title: "Finding your doctor",
          body: "Medlive has sent your consultation to another available doctor.",
          data: { consultation_id: consultationId, status: retry.request_status },
        }).catch(() => undefined);
      }
    }

    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "consultation.retry_match",
      moduleKey: "consultations",
      targetProject: "doctor",
      targetId: consultationId,
      previousValue: { status: current.status },
      newValue: { status: retry.request_status, doctor_id: retry.assigned_doctor_id, attempt_number: retry.attempt_number },
      reason,
      ipAddress: ctx.ipAddress,
      result: "success",
    });
    return c.json({
      ok: true,
      consultation_id: consultationId,
      previous_status: current.status,
      new_status: retry.request_status,
      assigned_doctor_id: retry.assigned_doctor_id,
      offer_expires_at: retry.offer_expires_at,
      attempt_number: retry.attempt_number,
      notified_doctor: newOfferCreated,
    });
  } else if (action === "reassign") {
    const candidateId = (body.target_doctor_id ?? "").trim();
    if (!/^[0-9a-f-]{36}$/i.test(candidateId)) {
      return c.json({ error: "A valid target_doctor_id is required to reassign a consultation." }, 400);
    }

    const assignmentRows = await ctx.clients.doctor.rpc<Array<{
      request_id: string;
      assigned_doctor_id: string;
      request_status: string;
      offer_expires_at: string;
      attempt_number: number;
      doctor_name: string;
    }>>("admin_reassign_consultation", {
      p_request_id: consultationId,
      p_doctor_id: candidateId,
      p_offer_seconds: 30,
    });
    const assignment = Array.isArray(assignmentRows) ? assignmentRows[0] : undefined;
    if (!assignment) return c.json({ error: "Reassignment service did not return an offer." }, 502);

    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "consultation.reassign",
      moduleKey: "consultations",
      targetProject: "doctor",
      targetId: consultationId,
      previousValue: { status: current.status, doctor_id: current.doctor_id ?? null },
      newValue: {
        status: assignment.request_status,
        doctor_id: assignment.assigned_doctor_id,
        attempt_number: assignment.attempt_number,
        offer_expires_at: assignment.offer_expires_at,
      },
      reason,
      ipAddress: ctx.ipAddress,
      result: "success",
    });

    await sendAdminFcmPush(ctx.env, ctx.clients, {
      appTarget: "medlive_doctor",
      userIds: [assignment.assigned_doctor_id],
      notificationType: "consultation_offer",
      title: "New consultation offer",
      body: "A Medlive support reassignment has been sent to you. Open your Doctor app to respond.",
      data: {
        consultation_id: consultationId,
        status: assignment.request_status,
        offer_expires_at: assignment.offer_expires_at,
      },
    }).catch(() => undefined);
    if (current.patient_id) {
      await sendAdminFcmPush(ctx.env, ctx.clients, {
        appTarget: "medlive_patient",
        userIds: [current.patient_id],
        notificationType: "consultation_reassigned",
        title: "Doctor reassigned",
        body: `Your consultation has been reassigned to Dr. ${assignment.doctor_name}. The new doctor has been notified.`,
        data: { consultation_id: consultationId, status: assignment.request_status },
      }).catch(() => undefined);
    }

    return c.json({
      ok: true,
      consultation_id: consultationId,
      previous_status: current.status,
      new_status: assignment.request_status,
      assigned_doctor_id: assignment.assigned_doctor_id,
      doctor_name: assignment.doctor_name,
      offer_expires_at: assignment.offer_expires_at,
      attempt_number: assignment.attempt_number,
    });
  }

  // Consultation state and doctor assignment changes are handled by dedicated
  // service-role RPCs above. Never PATCH status directly from the Admin Worker.

  if (action === "escalate") {
    await ctx.clients.admin.insert("admin_incidents", {
      severity: "warning",
      component: "consultation_matching",
      title: `Escalated consultation ${consultationId}`,
      detail: `Escalated by ${ctx.identity.admin.email}: ${reason}`,
      status: "open",
    });
  }

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `consultation.${action}`,
    moduleKey: "consultations",
    targetProject: "doctor",
    targetId: consultationId,
    previousValue: { status: current.status },
    newValue: { status: nextStatus, action },
    reason,
    ipAddress: ctx.ipAddress,
    result: "success",
  });

  return c.json({ ok: true, consultation_id: consultationId, previous_status: current.status, new_status: nextStatus });
});

financeRoutes.get("/summary", async (c) => {
  const ctx = c.get("adminCtx");
  await enforcePermission(ctx, "finance.view", {
    action: "finance.summary_view",
    moduleKey: "finance",
  });

  const { doctor, patient } = ctx.clients;
  const [wallets, walletTransactions, doctorLedger, doctorWithdrawals, walkWithdrawals, doctorFinanceRows, walkFinanceRows] = await Promise.all([
    doctor.select<{ patient_id: string; balance_paise: number; updated_at?: string }>("patient_wallets", {
      select: "patient_id,balance_paise,updated_at",
      order: "updated_at.desc",
      limit: "100",
    }).catch(() => []),
    doctor.select<{ id: string; patient_id: string; entry_type: string; amount_paise: number; balance_after_paise: number; consultation_id?: string | null; description?: string | null; created_at: string }>(
      "patient_wallet_transactions",
      {
        select: "id,patient_id,entry_type,amount_paise,balance_after_paise,consultation_id,walk_withdrawal_id,description,created_at",
        order: "created_at.desc",
        limit: "100",
      },
    ).catch(() => []),
    doctor.select<{ id: string; doctor_id: string; consultation_id?: string | null; entry_type?: string; amount_paise: number; created_at: string }>(
      "doctor_ledger_entries",
      {
        select: "id,doctor_id,consultation_id,entry_type,amount_paise,description,created_at",
        order: "created_at.desc",
        limit: "100",
      },
    ).catch(() => []),
    doctor.select<{ id: string; doctor_id: string; amount_paise: number; method: string; upi_id?: string; status: string; requested_at: string; processed_at?: string | null; transfer_reference?: string | null }>(
      "doctor_withdrawal_requests",
      {
        select: "id,doctor_id,amount_paise,method,upi_id,status,requested_at,reviewed_at,processed_at,admin_note,transfer_reference",
        order: "requested_at.desc",
        limit: "100",
      },
    ).catch(() => []),
    patient.select<{ id: string; patient_id: string; coins_spent: number; amount_paise: number; channel: string; destination_label?: string | null; status: string; transfer_reference?: string | null; created_at: string }>(
      "patient_walk_withdrawals",
      {
        select: "id,patient_id,coins_spent,amount_paise,channel,destination_label,status,transfer_reference,created_at",
        order: "created_at.desc",
        limit: "100",
      },
    ).catch(() => []),
    doctor.rpc<Array<{
      total_patient_wallet_liability_paise: number;
      recent_topups_paise: number;
      recent_consult_debits_paise: number;
      pending_doctor_payout_paise: number;
      doctor_wallet_count: number;
      doctor_withdrawal_count: number;
    }>>("admin_get_finance_summary", {}),
    patient.rpc<Array<{
      pending_walk_payout_paise: number;
      pending_walk_payout_count: number;
    }>>("admin_get_walk_payout_summary", {}),
  ]);

  const doctorFinance = doctorFinanceRows[0];
  const walkFinance = walkFinanceRows[0];
  if (!doctorFinance || !walkFinance) {
    throw new Error("Finance aggregate RPC returned no result. Refusing to report incomplete reconciliation totals.");
  }
  const totalPatientLiabilityPaise = Number(doctorFinance.total_patient_wallet_liability_paise);
  const totalWalletTopupsPaise = Number(doctorFinance.recent_topups_paise);
  const totalConsultDebitsPaise = Number(doctorFinance.recent_consult_debits_paise);
  const pendingDoctorPayoutPaise = Number(doctorFinance.pending_doctor_payout_paise);
  const pendingWalkPayoutPaise = Number(walkFinance.pending_walk_payout_paise);

  // Detect potential duplicate consultation debits or duplicate Walk&Earn withdrawals cleanly
  const debitCounts = new Map<string, number>();
  for (const tx of walletTransactions) {
    if (tx.consultation_id && (tx.entry_type === "consultation_debit" || tx.entry_type === "debit")) {
      const k = `${tx.patient_id}:${tx.consultation_id}`;
      debitCounts.set(k, (debitCounts.get(k) ?? 0) + 1);
    }
  }
  const duplicateAlerts: Array<{ type: string; key: string; count: number; detail: string }> = [];
  for (const [key, count] of debitCounts.entries()) {
    if (count > 1) {
      duplicateAlerts.push({
        type: "duplicate_consultation_debit",
        key,
        count,
        detail: `${count} debit ledger entries detected for patient:consultation ${key}`,
      });
    }
  }

  return c.json({
    reconciliation: {
      total_patient_wallet_liability_paise: totalPatientLiabilityPaise,
      recent_topups_paise: totalWalletTopupsPaise,
      recent_consult_debits_paise: totalConsultDebitsPaise,
      pending_doctor_payout_paise: pendingDoctorPayoutPaise,
      pending_walk_payout_paise: pendingWalkPayoutPaise,
      doctor_wallet_count: Number(doctorFinance.doctor_wallet_count),
      doctor_withdrawal_count: Number(doctorFinance.doctor_withdrawal_count),
      pending_walk_payout_count: Number(walkFinance.pending_walk_payout_count),
      list_sample_limit: 100,
    },
    duplicate_alerts: duplicateAlerts,
    patient_wallets: wallets,
    wallet_transactions: walletTransactions,
    doctor_ledger: doctorLedger,
    doctor_withdrawals: doctorWithdrawals,
    walk_withdrawals: walkWithdrawals,
  });
});

financeRoutes.post("/adjustments", async (c) => {
  const ctx = c.get("adminCtx");
  const body = (await c.req.json().catch(() => ({}))) as {
    ledger_type?: "patient_wallet" | "doctor_ledger";
    target_id?: string;
    direction?: "credit" | "debit";
    amount_paise?: number;
    reason?: string;
  };

  const ledgerType = body.ledger_type;
  const targetId = (body.target_id ?? "").trim();
  const direction = body.direction;
  const amountPaise = Math.trunc(Number(body.amount_paise ?? 0));
  const reason = (body.reason ?? "").trim();

  await enforcePermission(ctx, "finance.ledger_adjust", {
    action: "finance.ledger_adjust_request",
    moduleKey: "finance",
    targetProject: "doctor",
    targetId,
  });

  if (ledgerType !== "patient_wallet" && ledgerType !== "doctor_ledger") {
    return c.json({ error: "ledger_type must be 'patient_wallet' or 'doctor_ledger'." }, 400);
  }
  if (!targetId) {
    return c.json({ error: "target_id (patient_id or doctor_id) is required." }, 400);
  }
  if (direction !== "credit" && direction !== "debit") {
    return c.json({ error: "direction must be 'credit' or 'debit'." }, 400);
  }
  if (!Number.isFinite(amountPaise) || amountPaise <= 0 || amountPaise > 10_000_000) {
    return c.json({ error: "amount_paise must be between 1 and 10,000,000 paise." }, 400);
  }
  if (reason.length < 8) {
    return c.json({ error: "A clear audit reason (>= 8 chars) is required for ledger adjustments." }, 400);
  }

  const signedAmount = direction === "credit" ? amountPaise : -amountPaise;
  const approval = await createApprovalRequest(ctx, {
    actionKey: "finance.ledger_adjust",
    moduleKey: "finance",
    targetProject: "doctor",
    targetId,
    summary: `Recorded ${direction} of ₹${(amountPaise / 100).toFixed(2)} on ${ledgerType} (${targetId.slice(0, 8)})`,
    reason,
    payload: { ledger_type: ledgerType, target_id: targetId, direction, amount_paise: amountPaise, signed_amount_paise: signedAmount },
  });

  return c.json(
    {
      queued_for_approval: true,
      approval_id: approval.id,
      status: approval.status,
      message: "Ledger adjustment queued for two-person co-approval. Direct wallet overwrites are disabled.",
    },
    202,
  );
});

financeRoutes.post("/payouts/:id/decision", async (c) => {
  const ctx = c.get("adminCtx");
  const payoutId = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as {
    payout_source?: "doctor_withdrawal" | "walk_withdrawal";
    decision?: "approve" | "paid" | "reject";
    transfer_reference?: string;
    reason?: string;
  };

  await enforcePermission(ctx, "finance.payout_approve", {
    action: "finance.payout_decision_request",
    moduleKey: "finance",
    targetProject: body.payout_source === "walk_withdrawal" ? "patient" : "doctor",
    targetId: payoutId,
  });

  const payoutSource = body.payout_source ?? "doctor_withdrawal";
  if (payoutSource !== "doctor_withdrawal" && payoutSource !== "walk_withdrawal") {
    return c.json({ error: "Unsupported payout source." }, 400);
  }
  const decision = body.decision;
  const reason = (body.reason ?? "").trim();
  if (decision !== "approve" && decision !== "paid" && decision !== "reject") {
    return c.json({ error: "decision must be 'approve', 'paid' or 'reject'." }, 400);
  }
  const transferReference = (body.transfer_reference ?? "").trim();
  if (decision === "paid" && (payoutSource === "doctor_withdrawal" || payoutSource === "walk_withdrawal") && transferReference.length < 6) {
    return c.json({ error: "A transfer reference of at least 6 characters is required to mark a payout paid." }, 400);
  }
  if (reason.length < 6) {
    return c.json({ error: "Reason (>= 6 chars) is required." }, 400);
  }

  const approval = await createApprovalRequest(ctx, {
    actionKey: "finance.payout_approve",
    moduleKey: "finance",
    targetProject: payoutSource === "walk_withdrawal" ? "patient" : "doctor",
    targetId: payoutId,
    summary: `${decision === "approve" ? "Approve" : decision === "paid" ? "Mark Paid" : "Reject"} ${payoutSource} (${payoutId.slice(0, 8)})`,
    reason,
    payload: {
      payout_source: payoutSource,
      payout_id: payoutId,
      decision,
      transfer_reference: (body.transfer_reference ?? "").trim() || null,
    },
  });

  return c.json({ queued_for_approval: true, approval_id: approval.id, status: approval.status }, 202);
});
