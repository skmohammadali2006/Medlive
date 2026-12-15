import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const MEDLIVE_URL = Deno.env.get("MEDLIVE_PATIENT_SUPABASE_URL") ?? "https://psfbuzkgbvusqmiogrmt.supabase.co";
const MEDLIVE_PUBLISHABLE_KEY = Deno.env.get("MEDLIVE_PATIENT_SUPABASE_PUBLISHABLE_KEY") ?? "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const OFFER_LEASE_SECONDS = 30;
const MAX_OFFER_ATTEMPTS = 10;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};

type ConsultationRow = {
  id: string;
  patient_id: string;
  doctor_id: string | null;
  specialty: string | null;
  request_type: string;
  status: string;
  payment_status: string;
  symptoms_summary: string | null;
  patient_price_paise: number;
  doctor_entitlement_paise: number;
  platform_fee_paise: number;
  offer_attempt_count: number;
  offer_expires_at: string | null;
  created_at: string | null;
  accepted_at: string | null;
  completed_at: string | null;
};

type MatchedDoctorSummary = {
  id: string;
  full_name: string;
  specialty: string;
  locality: string | null;
  city: string | null;
  distance_km: number | null;
  years_experience: number | null;
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: cors });
}

function adminHeaders(serviceRoleKey: string) {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };
}

async function readConsultation(doctorUrl: string, serviceRoleKey: string, requestId: string) {
  const url = new URL(`${doctorUrl}/rest/v1/consultation_requests`);
  url.searchParams.set(
    "select",
    "id,patient_id,doctor_id,patient_display_name,patient_locality,specialty,request_type,status,payment_status,symptoms_summary,patient_price_paise,doctor_entitlement_paise,platform_fee_paise,offer_attempt_count,offer_expires_at,created_at,accepted_at,completed_at",
  );
  url.searchParams.set("id", `eq.${requestId}`);
  url.searchParams.set("limit", "1");
  const response = await fetch(url, { headers: adminHeaders(serviceRoleKey) });
  if (!response.ok) throw new Error("Could not read consultation request state.");
  const rows = await response.json() as ConsultationRow[];
  return rows[0] ?? null;
}

async function readLatestActivePatientConsultation(doctorUrl: string, serviceRoleKey: string, patientId: string) {
  const url = new URL(`${doctorUrl}/rest/v1/consultation_requests`);
  url.searchParams.set(
    "select",
    "id,patient_id,doctor_id,patient_display_name,patient_locality,specialty,request_type,status,payment_status,symptoms_summary,patient_price_paise,doctor_entitlement_paise,platform_fee_paise,offer_attempt_count,offer_expires_at,created_at,accepted_at,completed_at",
  );
  url.searchParams.set("patient_id", `eq.${patientId}`);
  url.searchParams.set("status", "in.(payment_pending,pending,offered,accepted,in_progress)");
  url.searchParams.set("order", "created_at.desc");
  url.searchParams.set("limit", "1");
  const response = await fetch(url, { headers: adminHeaders(serviceRoleKey) });
  if (!response.ok) return null;
  const rows = await response.json() as ConsultationRow[];
  return rows[0] ?? null;
}

async function readDoctorSummary(
  doctorUrl: string,
  serviceRoleKey: string,
  doctorId: string,
  fallbackName?: string | null,
  fallbackSpecialty?: string | null,
  distanceKm?: number | null,
): Promise<MatchedDoctorSummary | null> {
  const profileUrl = new URL(`${doctorUrl}/rest/v1/doctor_profiles`);
  profileUrl.searchParams.set("select", "id,full_name,years_experience");
  profileUrl.searchParams.set("id", `eq.${doctorId}`);
  profileUrl.searchParams.set("limit", "1");

  const areaUrl = new URL(`${doctorUrl}/rest/v1/doctor_service_areas`);
  areaUrl.searchParams.set("select", "locality,city");
  areaUrl.searchParams.set("doctor_id", `eq.${doctorId}`);
  areaUrl.searchParams.set("limit", "1");

  const specUrl = new URL(`${doctorUrl}/rest/v1/doctor_specialties`);
  specUrl.searchParams.set("select", "specialty");
  specUrl.searchParams.set("doctor_id", `eq.${doctorId}`);
  specUrl.searchParams.set("limit", "1");

  const headers = adminHeaders(serviceRoleKey);
  const [profileRes, areaRes, specRes] = await Promise.all([
    fetch(profileUrl, { headers }),
    fetch(areaUrl, { headers }),
    fetch(specUrl, { headers }),
  ]);

  const profileRows = profileRes.ok ? await profileRes.json() : [];
  const areaRows = areaRes.ok ? await areaRes.json() : [];
  const specRows = specRes.ok ? await specRes.json() : [];
  const profile = profileRows?.[0];
  const fullName = profile?.full_name ?? fallbackName ?? "Verified doctor";
  const specialty = fallbackSpecialty ?? specRows?.[0]?.specialty ?? "Medical consultation";

  return {
    id: doctorId,
    full_name: String(fullName),
    specialty: String(specialty),
    locality: areaRows?.[0]?.locality ?? null,
    city: areaRows?.[0]?.city ?? null,
    distance_km: typeof distanceKm === "number" && Number.isFinite(distanceKm) ? distanceKm : null,
    years_experience: typeof profile?.years_experience === "number" ? profile.years_experience : null,
  };
}

async function readActiveAudioCall(doctorUrl: string, serviceRoleKey: string, consultationId: string) {
  const url = new URL(`${doctorUrl}/rest/v1/audio_call_sessions`);
  url.searchParams.set(
    "select",
    "id,consultation_id,doctor_id,patient_id,status,room_id,started_at,ended_at,initiated_by",
  );
  url.searchParams.set("consultation_id", `eq.${consultationId}`);
  url.searchParams.set("status", "in.(ringing,connected)");
  url.searchParams.set("limit", "1");
  const response = await fetch(url, { headers: adminHeaders(serviceRoleKey) });
  if (!response.ok) return null;
  const rows = await response.json();
  return rows?.[0] ?? null;
}

async function readWalletBalancePaise(doctorUrl: string, serviceRoleKey: string, patientId: string): Promise<number | null> {
  try {
    const res = await fetch(`${doctorUrl}/rest/v1/rpc/get_patient_wallet_summary`, {
      method: "POST",
      headers: adminHeaders(serviceRoleKey),
      body: JSON.stringify({ p_patient_id: patientId }),
    });
    if (!res.ok) return null;
    const rows = await res.json();
    const row = Array.isArray(rows) ? rows[0] : rows;
    return typeof row?.balance_paise === "number" ? row.balance_paise : Number(row?.balance_paise ?? null);
  } catch {
    return null;
  }
}

async function anyOnlineVerifiedDoctorExists(doctorUrl: string, serviceRoleKey: string) {
  const url = new URL(`${doctorUrl}/rest/v1/doctor_profiles`);
  url.searchParams.set("select", "id");
  url.searchParams.set("verification_status", "eq.verified");
  url.searchParams.set("is_accepting_requests", "eq.true");
  url.searchParams.set("limit", "1");
  const response = await fetch(url, { headers: adminHeaders(serviceRoleKey) });
  if (!response.ok) return false;
  const rows = await response.json();
  return Array.isArray(rows) && rows.length > 0;
}

async function updateTerminalRequestState(
  doctorUrl: string,
  serviceRoleKey: string,
  requestId: string,
  targetStatus: "cancelled" | "expired",
) {
  const now = new Date().toISOString();
  const attemptUrl = new URL(`${doctorUrl}/rest/v1/doctor_offer_attempts`);
  attemptUrl.searchParams.set("consultation_id", `eq.${requestId}`);
  attemptUrl.searchParams.set("state", "eq.offered");
  const attemptResponse = await fetch(attemptUrl, {
    method: "PATCH",
    headers: { ...adminHeaders(serviceRoleKey), Prefer: "return=minimal" },
    body: JSON.stringify({ state: targetStatus, responded_at: now }),
  });
  if (!attemptResponse.ok) {
    throw new Error(`Could not close the outstanding doctor offer (HTTP ${attemptResponse.status}).`);
  }

  const url = new URL(`${doctorUrl}/rest/v1/consultation_requests`);
  url.searchParams.set("id", `eq.${requestId}`);
  url.searchParams.set("status", "in.(payment_pending,pending,offered,declined)");
  const terminalResponse = await fetch(url, {
    method: "PATCH",
    headers: { ...adminHeaders(serviceRoleKey), Prefer: "return=representation" },
    body: JSON.stringify({ status: targetStatus, offer_expires_at: null }),
  });
  if (!terminalResponse.ok) {
    const detail = await terminalResponse.text().catch(() => "");
    throw new Error(`Consultation ${targetStatus} transition failed (HTTP ${terminalResponse.status})${detail ? `: ${detail.slice(0, 160)}` : ""}.`);
  }
  const transitionedRows = await terminalResponse.json().catch(() => []);
  if (!Array.isArray(transitionedRows) || transitionedRows.length === 0) {
    const latest = await readConsultation(doctorUrl, serviceRoleKey, requestId);
    if (!latest || latest.status !== targetStatus) {
      throw new Error("Consultation state changed before the cancellation or expiry could be applied. Refresh the request and check its payment status.");
    }
  }

  if (targetStatus === "expired") {
    const expiredRow = await readConsultation(doctorUrl, serviceRoleKey, requestId);
    if (expiredRow?.patient_id) {
      await sendPushNotification(doctorUrl, serviceRoleKey, {
        app_target: "medlive_patient",
        user_ids: [String(expiredRow.patient_id)],
        notification_type: "consultation_expired",
        channel: "medlive_updates",
        title: "No doctor available right now",
        body: expiredRow.payment_status === "refunded"
          ? `Your ${expiredRow.specialty || "consultation"} request expired. The prepaid amount has been refunded to your Medlive Wallet.`
          : expiredRow.payment_status === "deferred"
            ? `Your ${expiredRow.specialty || "consultation"} request expired before a doctor accepted. No upfront wallet debit was taken for this deferred consultation.`
            : `Your ${expiredRow.specialty || "consultation"} request expired before a doctor accepted. Check your Medlive Wallet for the final payment status.`,
        data: { consultation_id: requestId, status: "expired" },
      });
    }
  }
}

async function sendPushNotification(
  doctorUrl: string,
  serviceRoleKey: string,
  payload: Record<string, unknown>,
) {
  try {
    await fetch(`${doctorUrl}/functions/v1/push-tokens`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": serviceRoleKey,
        "Authorization": `Bearer ${serviceRoleKey}`,
        "x-medlive-internal-key": serviceRoleKey,
      },
      body: JSON.stringify({ action: "dispatch", ...payload }),
      signal: AbortSignal.timeout(2500),
    });
  } catch (err) {
    console.error("Consultation push dispatch warning:", err);
  }
}

async function notifyDoctorIncomingOffer(
  doctorUrl: string,
  serviceRoleKey: string,
  requestId: string,
  assignedDoctorId: string,
  offer?: Record<string, unknown> | null,
) {
  const row = await readConsultation(doctorUrl, serviceRoleKey, requestId);
  const specialty = String(offer?.matched_doctor_specialty ?? row?.specialty ?? "General Medicine");
  // Patient identity and locality are not placed in generic push previews.
  const locality: string | null = null;
  const patientName = "A Medlive patient";
  const expiresAt = typeof offer?.offer_expires_at === "string" ? offer.offer_expires_at : "";

  await sendPushNotification(doctorUrl, serviceRoleKey, {
    app_target: "medlive_doctor",
    user_ids: [assignedDoctorId],
    notification_type: "incoming_offer",
    channel: "medlive_calls",
    ttl_seconds: 45,
    title: "Incoming Patient Consultation",
    body: locality
      ? `${patientName} requested ${specialty} (${locality}). Tap to accept.`
      : `${patientName} requested ${specialty}. Tap to accept.`,
    data: {
      consultation_id: requestId,
      specialty,
      request_type: String(row?.request_type ?? "instant_call"),
      expires_at: expiresAt,
    },
  });
}

async function hasCurrentSymptomsEnvelope(
  doctorUrl: string,
  serviceRoleKey: string,
  requestId: string,
  patientId: string,
): Promise<boolean> {
  const url = new URL(`${doctorUrl}/rest/v1/medical_encryption_envelopes`);
  url.searchParams.set("select", "id");
  url.searchParams.set("resource_type", "eq.consultation_symptoms");
  url.searchParams.set("resource_id", `eq.${requestId}`);
  url.searchParams.set("consultation_id", `eq.${requestId}`);
  url.searchParams.set("patient_id", `eq.${patientId}`);
  url.searchParams.set("is_current", "eq.true");
  url.searchParams.set("limit", "1");
  const response = await fetch(url, { headers: adminHeaders(serviceRoleKey) }).catch(() => null);
  if (!response?.ok) return false;
  const rows = await response.json().catch(() => []);
  return Array.isArray(rows) && rows.length === 1 && typeof rows[0]?.id === "string";
}

async function offerNextDoctor(
  doctorUrl: string,
  serviceRoleKey: string,
  requestId: string,
  offerSeconds = OFFER_LEASE_SECONDS,
) {
  const response = await fetch(`${doctorUrl}/rest/v1/rpc/offer_next_doctor`, {
    method: "POST",
    headers: adminHeaders(serviceRoleKey),
    body: JSON.stringify({ p_request_id: requestId, p_offer_seconds: offerSeconds }),
  });
  if (!response.ok) {
    const detail = await response.text();
    console.error("offer_next_doctor failed", detail.slice(0, 500));
    throw new Error("The next doctor could not be selected.");
  }
  const rows = await response.json();
  return Array.isArray(rows) ? rows[0] : rows;
}

// Runs after the patient has received the request ID. Each online doctor gets a
// strict lease window. Declines advance immediately; silence expires the lease.
// The loop is bounded so one Edge Runtime invocation cannot run indefinitely.

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });

  const authorization = req.headers.get("Authorization") ?? "";
  const accessToken = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!accessToken || accessToken === authorization) {
    return reply(401, { error: "A Medlive patient session is required." });
  }

  const authResponse = await fetch(`${MEDLIVE_URL}/auth/v1/user`, {
    headers: { apikey: MEDLIVE_PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` },
  });
  if (!authResponse.ok) return reply(401, { error: "Patient session is invalid or expired." });
  const user = await authResponse.json();
  if (!user?.id) return reply(401, { error: "Patient identity could not be verified." });

  let input: Record<string, unknown>;
  try { input = await req.json(); } catch { return reply(400, { error: "Invalid request body." }); }

  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceRoleKey) return reply(503, { error: "Consultation service is not configured." });

  const action = typeof input.action === "string" ? input.action : "create";

  if (action === "cancel") {
    const requestId = typeof input.request_id === "string" ? input.request_id : "";
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) return reply(400, { error: "A valid consultation request ID is required." });
    const current = await readConsultation(doctorUrl, serviceRoleKey, requestId);
    if (!current || current.patient_id !== user.id) return reply(404, { error: "Consultation request not found." });
    if (["accepted", "in_progress", "completed"].includes(current.status)) {
      return reply(409, { error: "This consultation has already been accepted by a doctor." });
    }
    await updateTerminalRequestState(doctorUrl, serviceRoleKey, requestId, "cancelled");
    const walletBalancePaise = await readWalletBalancePaise(doctorUrl, serviceRoleKey, String(user.id));
    return reply(200, { cancelled: true, request_id: requestId, wallet_balance_paise: walletBalancePaise });
  }

  if (action === "call_status") {
    const requestId = typeof input.request_id === "string" ? input.request_id : "";
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) return reply(400, { error: "A valid consultation request ID is required." });
    let current = await readConsultation(doctorUrl, serviceRoleKey, requestId);
    if (!current || current.patient_id !== user.id) return reply(404, { error: "Consultation request not found." });

    let offeredDistanceKm: number | null = null;
    let offeredName: string | null = null;
    let offeredSpecialty: string | null = null;

    const offerExpired = current.status === "offered"
      && (!current.offer_expires_at || Date.parse(current.offer_expires_at) <= Date.now() - 1000);
    const needsRotation = current.status === "declined"
      || offerExpired
      || (current.status === "pending" && ["paid", "deferred"].includes(current.payment_status));

    if (needsRotation) {
      if (current.offer_attempt_count < MAX_OFFER_ATTEMPTS) {
        const nextOffer = await offerNextDoctor(doctorUrl, serviceRoleKey, requestId, OFFER_LEASE_SECONDS);
        if (!nextOffer?.assigned_doctor_id) {
          await updateTerminalRequestState(doctorUrl, serviceRoleKey, requestId, "expired");
        } else {
          offeredName = nextOffer.matched_doctor_name ?? null;
          offeredSpecialty = nextOffer.matched_doctor_specialty ?? null;
          offeredDistanceKm = typeof nextOffer.matched_distance_km === "number" ? nextOffer.matched_distance_km : null;
          if (String(nextOffer.assigned_doctor_id) !== String(current.doctor_id ?? "")) {
            await notifyDoctorIncomingOffer(
              doctorUrl,
              serviceRoleKey,
              requestId,
              String(nextOffer.assigned_doctor_id),
              nextOffer,
            );
          }
        }
      } else {
        await updateTerminalRequestState(doctorUrl, serviceRoleKey, requestId, "expired");
      }
      current = (await readConsultation(doctorUrl, serviceRoleKey, requestId)) ?? current;
    }

    const [matchedDoctor, activeCall, walletBalancePaise] = await Promise.all([
      current.doctor_id
        ? readDoctorSummary(
            doctorUrl,
            serviceRoleKey,
            current.doctor_id,
            offeredName,
            offeredSpecialty ?? current.specialty,
            offeredDistanceKm,
          )
        : Promise.resolve(null),
      current.status === "in_progress" ? readActiveAudioCall(doctorUrl, serviceRoleKey, requestId) : Promise.resolve(null),
      readWalletBalancePaise(doctorUrl, serviceRoleKey, String(user.id)),
    ]);

    return reply(200, {
      request: current,
      matched_doctor: matchedDoctor,
      active_call: activeCall,
      wallet_balance_paise: walletBalancePaise,
    });
  }

  if (action === "resume") {
    const requestId = typeof input.request_id === "string" ? input.request_id : "";
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) return reply(400, { error: "A valid consultation request ID is required." });
    const current = await readConsultation(doctorUrl, serviceRoleKey, requestId);
    if (!current || current.patient_id !== user.id) return reply(404, { error: "Consultation request not found." });
    if (current.symptoms_summary === "[encrypted]") {
      const envelopeReady = await hasCurrentSymptomsEnvelope(
        doctorUrl,
        serviceRoleKey,
        requestId,
        String(user.id),
      );
      if (!envelopeReady) {
        return reply(409, {
          error: "Secure consultation details are not ready yet. The request has not been sent to a doctor.",
          code: "SECURE_SYMPTOMS_NOT_REGISTERED",
        });
      }
    }
    if (!["pending", "offered", "declined"].includes(current.status) || !["paid", "deferred"].includes(current.payment_status)) {
      return reply(409, { error: "This consultation is not ready for doctor matching." });
    }
    const offer = await offerNextDoctor(doctorUrl, serviceRoleKey, requestId, OFFER_LEASE_SECONDS);
    if (!offer?.assigned_doctor_id) {
      // No eligible Doctor remains. Expire the request through the shared terminal
      // transition so the paid consultation is refunded exactly once.
      await updateTerminalRequestState(doctorUrl, serviceRoleKey, requestId, "expired");
      const expired = (await readConsultation(doctorUrl, serviceRoleKey, requestId)) ?? current;
      const walletBalancePaise = await readWalletBalancePaise(doctorUrl, serviceRoleKey, String(user.id));
      return reply(200, {
        request: expired,
        matched_doctor: null,
        dispatch_started: false,
        wallet_balance_paise: walletBalancePaise,
      });
    }
    const assignedId = String(offer.assigned_doctor_id);
    await notifyDoctorIncomingOffer(doctorUrl, serviceRoleKey, requestId, assignedId, offer);
    const updated = (await readConsultation(doctorUrl, serviceRoleKey, requestId)) ?? current;
    const matchedDoctor = updated.doctor_id
      ? await readDoctorSummary(
          doctorUrl,
          serviceRoleKey,
          updated.doctor_id,
          offer?.matched_doctor_name ?? null,
          offer?.matched_doctor_specialty ?? updated.specialty,
          typeof offer?.matched_distance_km === "number" ? offer.matched_distance_km : null,
        )
      : null;
    return reply(202, { request: updated, matched_doctor: matchedDoctor, dispatch_started: Boolean(offer?.assigned_doctor_id) });
  }

  const profileResponse = await fetch(
    `${MEDLIVE_URL}/rest/v1/patient_profiles?select=id,profile_encrypted,full_name,locality&id=eq.${encodeURIComponent(user.id)}`,
    { headers: { apikey: MEDLIVE_PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` } },
  );
  if (!profileResponse.ok) return reply(403, { error: "Complete your patient profile before requesting a consultation." });
  const profiles = await profileResponse.json();
  const profile = profiles?.[0];
  if (!profile?.id || (!profile.profile_encrypted && !profile.full_name)) {
    return reply(403, { error: "Complete your patient profile before requesting a consultation." });
  }
  // Do not duplicate a patient's name into the consultation record.
  // A legacy city/locality may still be used as a coarse matching fallback
  // until the owner's profile is encrypted; the migration inventory tracks it.
  const patientDisplayName = "Patient";
  const patientLocality = profile.profile_encrypted === true ? null : profile.locality ?? null;

  const rawRequestType = typeof input.request_type === "string"
    ? input.request_type.trim().toLowerCase()
    : typeof input.requestType === "string"
      ? input.requestType.trim().toLowerCase()
      : "standard";
  if (rawRequestType !== "standard" && rawRequestType !== "emergency") {
    return reply(400, { error: "Choose a valid consultation type.", code: "INVALID_REQUEST_TYPE" });
  }
  const requestType = rawRequestType;
  const immediateDispatch = input.immediate_dispatch !== false;
  // Specialty fallback is opt-in. The database keeps it within coverage and general-medicine scope.
  const allowSpecialtyFallback = input.allow_specialty_fallback === true;
  const specialty = typeof input.specialty === "string" ? input.specialty.trim().slice(0, 80) : "";
  const symptomsPresent = input.symptoms_present === true;
  const legacySymptoms = typeof input.symptoms_summary === "string"
    ? input.symptoms_summary.trim().slice(0, 4000)
    : "";
  const requireMedicalEncryption = Deno.env.get("MEDLIVE_REQUIRE_MEDICAL_ENCRYPTION") === "true";
  if (requireMedicalEncryption && legacySymptoms && !symptomsPresent) {
    return reply(426, {
      error: "This app version cannot submit clinical symptoms securely. Update Medlive and try again.",
      code: "MEDICAL_ENCRYPTION_REQUIRED",
    });
  }
  const symptoms = symptomsPresent ? "[encrypted]" : legacySymptoms;
  const dispatchAfterSecureWrite = immediateDispatch && !symptomsPresent;
  const latitude = input.patient_latitude == null ? null : Number(input.patient_latitude);
  const longitude = input.patient_longitude == null ? null : Number(input.patient_longitude);
  if ((latitude === null) !== (longitude === null) ||
      (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude! < -180 || longitude! > 180))) {
    return reply(400, { error: "The shared location coordinates are invalid." });
  }

  const existingActive = await readLatestActivePatientConsultation(doctorUrl, serviceRoleKey, String(user.id));
  if (existingActive) {
    const expiredOffer = existingActive.status === "offered"
      && (!existingActive.offer_expires_at || Date.parse(existingActive.offer_expires_at) <= Date.now());
    const replaceable = immediateDispatch && (
      existingActive.status === "pending"
      || expiredOffer
      || (existingActive.status === "payment_pending" && ["pending", "failed"].includes(existingActive.payment_status))
    );
    if (replaceable) {
      await updateTerminalRequestState(doctorUrl, serviceRoleKey, existingActive.id, "cancelled");
    } else if (["offered", "accepted", "in_progress"].includes(existingActive.status)) {
      const matchedDoctor = existingActive.doctor_id
        ? await readDoctorSummary(doctorUrl, serviceRoleKey, existingActive.doctor_id, null, existingActive.specialty, null)
        : null;
      return reply(200, {
        request: {
          request_id: existingActive.id,
          assigned_doctor_id: existingActive.doctor_id,
          request_status: existingActive.status,
          payment_status: existingActive.payment_status,
          offer_expires_at: existingActive.offer_expires_at,
          matched_doctor: matchedDoctor,
          online_doctor_found: true,
          reused_active: true,
          message: existingActive.status === "in_progress"
            ? "Reconnecting your active consultation call."
            : "Continuing your active doctor request.",
        },
        dispatch_started: false,
      });
    }
  }

  const declinedSweepResponse = await fetch(`${doctorUrl}/rest/v1/rpc/expire_stale_declined_consultations`, {
    method: "POST",
    headers: adminHeaders(serviceRoleKey),
    body: JSON.stringify({ p_patient_id: user.id, p_stale_minutes: 10 }),
  });
  if (!declinedSweepResponse.ok) {
    const detail = await declinedSweepResponse.text().catch(() => "");
    console.error("declined consultation refund sweep failed", detail.slice(0, 300));
    return reply(503, {
      error: "Consultation billing safety checks are temporarily unavailable. Please try again shortly.",
    });
  }

  const rpcResponse = await fetch(`${doctorUrl}/rest/v1/rpc/create_matched_consultation_request`, {
    method: "POST",
    headers: adminHeaders(serviceRoleKey),
    body: JSON.stringify({
      p_patient_id: user.id,
      p_patient_display_name: patientDisplayName,
      p_specialty: specialty || null,
      p_patient_locality: patientLocality,
      p_request_type: requestType,
      p_symptoms_summary: symptoms || null,
      p_patient_latitude: latitude,
      p_patient_longitude: longitude,
      p_immediate_dispatch: dispatchAfterSecureWrite,
      p_allow_specialty_fallback: allowSpecialtyFallback,
    }),
  });
  if (!rpcResponse.ok) {
    const details = await rpcResponse.text();
    if (details.includes("Insufficient wallet balance")) {
      return reply(402, {
        error: "Insufficient wallet balance. Add at least ₹200 to your MedLive Wallet before placing a call.",
        code: "INSUFFICIENT_WALLET_BALANCE",
      });
    }
    if (
      details.includes("active consultation request") ||
      details.includes("consultation_requests_one_active_per_patient_idx") ||
      (details.includes("23505") && details.includes("consultation_requests"))
    ) {
      return reply(409, {
        error: "You already have an active consultation request. Resume or finish it before creating another.",
        code: "ACTIVE_CONSULTATION_EXISTS",
      });
    }
    console.error("create_matched_consultation_request failed", details.slice(0, 500));
    return reply(502, { error: "The consultation request could not be created." });
  }
  const result = await rpcResponse.json();
  const created = Array.isArray(result) ? result[0] : result;
  if (!created?.request_id) return reply(502, { error: "The consultation request ID was not returned." });

  // Precise coordinates were already used by the transactional matching RPC,
  // which places them in the restricted, short-lived PostGIS match table.
  // Keep only a non-sensitive event marker in the long-lived timeline.
  if (latitude !== null && longitude !== null) {
    await fetch(`${doctorUrl}/rest/v1/consultation_location_logs`, {
      method: "POST",
      headers: { ...adminHeaders(serviceRoleKey), "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify({
        consultation_id: String(created.request_id),
        participant_id: user.id,
        participant_role: "patient",
        event_stage: "request_created",
        latitude: null,
        longitude: null,
        accuracy_meters: null,
        locality: null,
        captured_at: new Date().toISOString(),
      }),
    }).catch(() => undefined);
  }


  if (symptomsPresent || !immediateDispatch) {
    const walletBalancePaise = await readWalletBalancePaise(doctorUrl, serviceRoleKey, String(user.id));
    return reply(200, {
      request: { ...created, wallet_balance_paise: walletBalancePaise },
      dispatch_started: false,
      secure_symptoms_pending_dispatch: symptomsPresent,
    });
  }

  const firstOffer = await offerNextDoctor(
    doctorUrl,
    serviceRoleKey,
    String(created.request_id),
    OFFER_LEASE_SECONDS,
  );

  if (!firstOffer?.assigned_doctor_id) {
    await updateTerminalRequestState(doctorUrl, serviceRoleKey, String(created.request_id), "expired");
    const [anyOnline, walletBalancePaise] = await Promise.all([
      anyOnlineVerifiedDoctorExists(doctorUrl, serviceRoleKey),
      readWalletBalancePaise(doctorUrl, serviceRoleKey, String(user.id)),
    ]);
    const paidAndRefunded = created.payment_status === "paid";
    const message = paidAndRefunded
      ? (anyOnline
        ? "No verified online doctor is currently covering your area right now. Your ₹200 wallet debit has been refunded."
        : "No verified doctor is currently online right now. Your ₹200 wallet debit has been refunded.")
      : (anyOnline
        ? "No verified online doctor is currently covering your area right now. No wallet debit was taken for this emergency request."
        : "No verified doctor is currently online right now. No wallet debit was taken for this emergency request.");
    return reply(200, {
      request: {
        request_id: created.request_id,
        assigned_doctor_id: null,
        request_status: "expired",
        payment_status: paidAndRefunded ? "refunded" : String(created.payment_status ?? "deferred"),
        offer_expires_at: null,
        matched_doctor: null,
        online_doctor_found: false,
        reused_active: false,
        wallet_balance_paise: walletBalancePaise,
        message,
      },
      dispatch_started: false,
    });
  }

  const assignedFirstDoctorId = String(firstOffer.assigned_doctor_id);
  await notifyDoctorIncomingOffer(
    doctorUrl,
    serviceRoleKey,
    String(created.request_id),
    assignedFirstDoctorId,
    firstOffer,
  );

  const [matchedDoctor, walletBalancePaise] = await Promise.all([
    readDoctorSummary(
      doctorUrl,
      serviceRoleKey,
      assignedFirstDoctorId,
      firstOffer.matched_doctor_name ?? null,
      firstOffer.matched_doctor_specialty ?? (specialty || null),
      typeof firstOffer.matched_distance_km === "number" ? firstOffer.matched_distance_km : null,
    ),
    readWalletBalancePaise(doctorUrl, serviceRoleKey, String(user.id)),
  ]);

  return reply(200, {
    request: {
      request_id: created.request_id,
      assigned_doctor_id: firstOffer.assigned_doctor_id,
      request_status: firstOffer.request_status ?? "offered",
      payment_status: created.payment_status,
      offer_expires_at: firstOffer.offer_expires_at ?? null,
      matched_doctor: matchedDoctor,
      online_doctor_found: true,
      reused_active: false,
      wallet_balance_paise: walletBalancePaise,
      message: null,
    },
    dispatch_started: true,
  });
});
