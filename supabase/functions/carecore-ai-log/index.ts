import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const PATIENT_URL = Deno.env.get("SUPABASE_URL") ?? "https://psfbuzkgbvusqmiogrmt.supabase.co";
const PATIENT_KEY = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: CORS });
}

function clean(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });

  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token || token === authorization) {
    return reply(401, { error: "A valid Medlive Patient session is required." });
  }

  const authRes = await fetch(`${PATIENT_URL}/auth/v1/user`, {
    headers: { apikey: PATIENT_KEY, Authorization: `Bearer ${token}` },
  }).catch(() => null);
  if (!authRes?.ok) return reply(401, { error: "Your Medlive Patient session is invalid or expired." });
  const user = await authRes.json().catch(() => null);
  const patientId = typeof user?.id === "string" ? user.id : "";
  if (!/^[0-9a-f-]{36}$/i.test(patientId)) {
    return reply(401, { error: "The authenticated Patient identity could not be verified." });
  }

  let input: Record<string, unknown>;
  try {
    input = await req.json();
  } catch {
    return reply(400, { error: "Invalid request body." });
  }

  const prompt = clean(input.user_prompt, 2000);
  const responseText = clean(input.ai_response, 8000);
  const specialty = clean(input.detected_specialty, 100);
  const urgency = clean(input.urgency_level, 20);
  const model = clean(input.model_name, 100);
  if (!prompt || !responseText || !model || !["routine", "soon", "urgent"].includes(urgency)) {
    return reply(400, { error: "A complete and valid CareCore interaction is required." });
  }

  const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceRole) return reply(503, { error: "CareCore log persistence is not configured." });

  const insertRes = await fetch(`${PATIENT_URL}/rest/v1/carecore_ai_logs`, {
    method: "POST",
    headers: {
      apikey: serviceRole,
      Authorization: `Bearer ${serviceRole}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify({
      patient_id: patientId,
      user_prompt: prompt,
      ai_response: responseText,
      detected_specialty: specialty || null,
      urgency_level: urgency,
      model_name: model,
      metadata: { source: "carecore-ai-edge", server_logged: true },
    }),
  }).catch(() => null);

  if (!insertRes?.ok) {
    const detail = insertRes ? await insertRes.text().catch(() => "") : "";
    console.error("CareCore server log insert failed", detail.slice(0, 240));
    return reply(502, { error: "CareCore answered but the interaction could not be safely saved. Please retry." });
  }

  const rows = await insertRes.json().catch(() => null);
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row?.id || row.patient_id !== patientId) {
    return reply(502, { error: "CareCore interaction could not be confirmed in your history." });
  }
  return reply(201, { log: row });
});
