import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const MEDLIVE_URL = "https://psfbuzkgbvusqmiogrmt.supabase.co";
const MEDLIVE_PUBLISHABLE_KEY = "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: cors });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed" });

  const authorization = req.headers.get("Authorization") ?? "";
  const accessToken = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!accessToken || accessToken === authorization) {
    return reply(401, { error: "A Medlive patient session is required." });
  }

  // The gateway JWT check is disabled because this function receives a token
  // from the separate Medlive project. Validate it against Medlive Auth here.
  const authResponse = await fetch(`${MEDLIVE_URL}/auth/v1/user`, {
    headers: { apikey: MEDLIVE_PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` },
  });
  if (!authResponse.ok) return reply(401, { error: "Patient session is invalid or expired." });
  const user = await authResponse.json();
  if (!user?.id) return reply(401, { error: "Patient identity could not be verified." });

  const profileResponse = await fetch(
    `${MEDLIVE_URL}/rest/v1/patient_profiles?select=full_name,locality&id=eq.${encodeURIComponent(user.id)}`,
    { headers: { apikey: MEDLIVE_PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` } },
  );
  if (!profileResponse.ok) return reply(403, { error: "Complete your patient profile before requesting a consultation." });
  const profiles = await profileResponse.json();
  const profile = profiles?.[0];
  if (!profile?.full_name) return reply(403, { error: "Complete your patient profile before requesting a consultation." });

  let input: Record<string, unknown>;
  try { input = await req.json(); } catch { return reply(400, { error: "Invalid request body." }); }

  const requestType = input.request_type === "emergency" ? "emergency" : "standard";
  const specialty = typeof input.specialty === "string" ? input.specialty.trim().slice(0, 80) : "";
  const symptoms = typeof input.symptoms_summary === "string" ? input.symptoms_summary.trim().slice(0, 4000) : "";

  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceRoleKey) return reply(503, { error: "Consultation service is not configured." });

  const rpcResponse = await fetch(`${doctorUrl}/rest/v1/rpc/create_matched_consultation_request`, {
    method: "POST",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
    },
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
    return reply(502, { error: "The consultation request could not be assigned." });
  }
  const result = await rpcResponse.json();
  return reply(200, { request: Array.isArray(result) ? result[0] : result });
});
