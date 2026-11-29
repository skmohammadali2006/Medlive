import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const MEDLIVE_URL = "https://psfbuzkgbvusqmiogrmt.supabase.co";
const MEDLIVE_PUBLISHABLE_KEY = "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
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
  status: string;
  payment_status: string;
  offer_expires_at: string | null;
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: cors });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
  url.searchParams.set("select", "id,patient_id,doctor_id,status,payment_status,offer_expires_at");
  url.searchParams.set("id", `eq.${requestId}`);
  url.searchParams.set("limit", "1");
  const response = await fetch(url, { headers: adminHeaders(serviceRoleKey) });
  if (!response.ok) throw new Error("Could not read consultation request state.");
  const rows = await response.json() as ConsultationRow[];
  return rows[0] ?? null;
}

async function offerNextDoctor(doctorUrl: string, serviceRoleKey: string, requestId: string) {
  const response = await fetch(`${doctorUrl}/rest/v1/rpc/offer_next_doctor`, {
    method: "POST",
    headers: adminHeaders(serviceRoleKey),
    body: JSON.stringify({ p_request_id: requestId, p_offer_seconds: 10 }),
  });
  if (!response.ok) {
    const detail = await response.text();
    console.error("offer_next_doctor failed", detail.slice(0, 500));
    throw new Error("The next doctor could not be selected.");
  }
  const rows = await response.json();
  return Array.isArray(rows) ? rows[0] : rows;
}

// Runs after the patient has received the request ID. The first doctor gets a
// strict 10-second lease. Declines advance immediately; silence expires the lease.
// The loop is bounded so one Edge Runtime invocation cannot run indefinitely.
async function dispatchOfferRotation(doctorUrl: string, serviceRoleKey: string, requestId: string) {
  try {
    for (let attempt = 0; attempt < 12; attempt++) {
      const offer = await offerNextDoctor(doctorUrl, serviceRoleKey, requestId);
      if (!offer?.assigned_doctor_id) return;
      const assignedDoctorId = String(offer.assigned_doctor_id);
      const expiresAt = Date.parse(String(offer.offer_expires_at ?? ""));
      const deadline = Number.isFinite(expiresAt) ? expiresAt : Date.now() + 10_000;

      while (Date.now() < deadline + 250) {
        const current = await readConsultation(doctorUrl, serviceRoleKey, requestId);
        if (!current) return;
        if (["accepted", "in_progress", "completed", "cancelled", "expired"].includes(current.status)) {
          return;
        }
        if (current.status === "declined" || current.doctor_id !== assignedDoctorId) {
          break;
        }
        await sleep(Math.min(1000, Math.max(150, deadline - Date.now())));
      }
      // The next RPC call atomically marks an expired attempt and selects the next
      // eligible verified doctor. If there are no more online doctors it returns pending.
    }
  } catch (error) {
    console.error("Offer rotation stopped", error instanceof Error ? error.message : error);
  }
}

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

  if (input.action === "resume") {
    const requestId = typeof input.request_id === "string" ? input.request_id : "";
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) return reply(400, { error: "A valid consultation request ID is required." });
    const current = await readConsultation(doctorUrl, serviceRoleKey, requestId);
    if (!current || current.patient_id !== user.id) return reply(404, { error: "Consultation request not found." });
    if (!["pending", "offered", "declined"].includes(current.status) || !["paid", "deferred"].includes(current.payment_status)) {
      return reply(409, { error: "This consultation is not ready for doctor matching." });
    }
    EdgeRuntime.waitUntil(dispatchOfferRotation(doctorUrl, serviceRoleKey, requestId));
    return reply(202, { request: current, dispatch_started: true });
  }

  const profileResponse = await fetch(
    `${MEDLIVE_URL}/rest/v1/patient_profiles?select=full_name,locality,phone&id=eq.${encodeURIComponent(user.id)}`,
    { headers: { apikey: MEDLIVE_PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` } },
  );
  if (!profileResponse.ok) return reply(403, { error: "Complete your patient profile before requesting a consultation." });
  const profiles = await profileResponse.json();
  const profile = profiles?.[0];
  if (!profile?.full_name) return reply(403, { error: "Complete your patient profile before requesting a consultation." });

  const requestType = input.request_type === "emergency" ? "emergency" : "standard";
  const specialty = typeof input.specialty === "string" ? input.specialty.trim().slice(0, 80) : "";
  const symptoms = typeof input.symptoms_summary === "string" ? input.symptoms_summary.trim().slice(0, 4000) : "";
  const latitude = input.patient_latitude == null ? null : Number(input.patient_latitude);
  const longitude = input.patient_longitude == null ? null : Number(input.patient_longitude);
  if ((latitude === null) !== (longitude === null) ||
      (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude! < -180 || longitude! > 180))) {
    return reply(400, { error: "The shared location coordinates are invalid." });
  }

  const rpcResponse = await fetch(`${doctorUrl}/rest/v1/rpc/create_matched_consultation_request`, {
    method: "POST",
    headers: adminHeaders(serviceRoleKey),
    body: JSON.stringify({
      p_patient_id: user.id,
      p_patient_display_name: profile.full_name,
      p_specialty: specialty || null,
      p_patient_locality: profile.locality ?? null,
      p_request_type: requestType,
      p_symptoms_summary: symptoms || null,
      p_patient_latitude: latitude,
      p_patient_longitude: longitude,
    }),
  });
  if (!rpcResponse.ok) {
    const details = await rpcResponse.text();
    if (details.includes("active consultation request")) return reply(409, { error: "You already have an active consultation request." });
    console.error("create_matched_consultation_request failed", details.slice(0, 500));
    return reply(502, { error: "The consultation request could not be created." });
  }
  const result = await rpcResponse.json();
  const request = Array.isArray(result) ? result[0] : result;
  if (!request?.request_id) return reply(502, { error: "The consultation request ID was not returned." });

  if (requestType === "emergency") {
    EdgeRuntime.waitUntil(dispatchOfferRotation(doctorUrl, serviceRoleKey, String(request.request_id)));
  }
  return reply(200, { request, dispatch_started: requestType === "emergency" });
});
