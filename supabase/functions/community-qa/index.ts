import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const PATIENT_URL = "https://psfbuzkgbvusqmiogrmt.supabase.co";
const PATIENT_KEY = "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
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

function cleanText(value: unknown, max: number) {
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

  let input: Record<string, unknown>;
  try {
    input = await req.json();
  } catch {
    return reply(400, { error: "Invalid request body." });
  }

  const question = cleanText(input.question, 600);
  const authorLabel = cleanText(input.author_label, 80) || "Anonymous Patient";
  const specialty = cleanText(input.specialty, 80) || "General Medicine";
  if (question.length < 10) {
    return reply(400, { error: "Question must be between 10 and 600 characters." });
  }
  if (specialty.length < 2) {
    return reply(400, { error: "Choose a valid medical specialty." });
  }

  // Validate the Patient JWT against Patient Auth, never against Doctor Auth.
  const patientAuth = await fetch(`${PATIENT_URL}/auth/v1/user`, {
    headers: { apikey: PATIENT_KEY, Authorization: `Bearer ${token}` },
  }).catch(() => null);
  if (!patientAuth?.ok) {
    return reply(401, { error: "Your Medlive Patient session is invalid or expired." });
  }
  const patientUser = await patientAuth.json().catch(() => null);
  const patientId = typeof patientUser?.id === "string" ? patientUser.id : "";
  if (!/^[0-9a-f-]{36}$/i.test(patientId)) {
    return reply(401, { error: "The authenticated Patient identity could not be verified." });
  }

  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceKey) {
    return reply(503, { error: "Community Q&A is temporarily unavailable." });
  }

  const result = await fetch(`${doctorUrl}/rest/v1/rpc/submit_community_question_for_patient`, {
    method: "POST",
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      p_patient_id: patientId,
      p_author_label: authorLabel,
      p_specialty: specialty,
      p_question: question,
    }),
  }).catch(() => null);

  if (!result?.ok) {
    const detail = result ? await result.text().catch(() => "") : "";
    console.error("Community Q&A insert failed:", detail.slice(0, 300));
    if (result?.status === 429) return reply(429, { error: "You have reached the question submission limit. Try again later." });
    return reply(result?.status === 400 ? 400 : 502, {
      error: result?.status === 400 ? "This question could not be accepted." : "Your question could not be submitted. Try again shortly.",
    });
  }

  const questionRow = await result.json().catch(() => null);
  if (!questionRow || typeof questionRow.id !== "string") {
    return reply(502, { error: "The question was submitted but its record could not be confirmed." });
  }
  return reply(201, { question: questionRow });
});
