import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const PATIENT_URL = Deno.env.get("PATIENT_SUPABASE_URL") || "https://psfbuzkgbvusqmiogrmt.supabase.co";
const PATIENT_PUBLISHABLE_KEY =
  Deno.env.get("PATIENT_SUPABASE_PUBLISHABLE_KEY") || "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";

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

const VALID_SPECIALTIES = [
  "General Medicine",
  "Pediatrics",
  "Dermatology",
  "Cardiology",
  "Gastroenterology",
  "Orthopedics",
  "Mental Health",
  "Neurology",
  "ENT",
  "Pulmonology",
  "Gynecology",
];

function normalizeSpecialty(raw: unknown): string {
  const s = String(raw ?? "").trim().toLowerCase();
  const hit = VALID_SPECIALTIES.find((item) => item.toLowerCase() === s || s.includes(item.toLowerCase()));
  if (hit) return hit;
  if (s.includes("skin") || s.includes("rash") || s.includes("acne")) return "Dermatology";
  if (s.includes("heart") || s.includes("cardiac") || s.includes("bp")) return "Cardiology";
  if (s.includes("child") || s.includes("baby") || s.includes("pediatric")) return "Pediatrics";
  if (s.includes("stomach") || s.includes("gastro") || s.includes("acidity")) return "Gastroenterology";
  if (s.includes("bone") || s.includes("joint") || s.includes("ortho")) return "Orthopedics";
  if (s.includes("stress") || s.includes("anxiety") || s.includes("sleep") || s.includes("mental")) return "Mental Health";
  if (s.includes("ear") || s.includes("nose") || s.includes("throat") || s.includes("ent")) return "ENT";
  if (s.includes("lung") || s.includes("breath") || s.includes("cough") || s.includes("asthma")) return "Pulmonology";
  if (s.includes("headache") || s.includes("migraine") || s.includes("neuro")) return "Neurology";
  return "General Medicine";
}

function normalizeUrgency(raw: unknown): "routine" | "soon" | "urgent" {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "urgent" || s.includes("emergency")) return "urgent";
  if (s === "soon" || s.includes("today")) return "soon";
  return "routine";
}

const DOCTOR_URL = Deno.env.get("SUPABASE_URL") ?? "";
const DOCTOR_SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const DEFAULT_MODEL = "gemini-2.5-flash";
const DEFAULT_SYSTEM_PROMPT =
  "Provide safe, concise, evidence-based health education and triage guidance. Never diagnose definitively, never prescribe restricted medicines, and direct emergency red flags to India emergency number 112.";

function serviceHeaders() {
  return {
    apikey: DOCTOR_SERVICE_ROLE,
    Authorization: `Bearer ${DOCTOR_SERVICE_ROLE}`,
    "Content-Type": "application/json",
  };
}

function extractJson(raw: string) {
  const stripped = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = stripped.indexOf("{");
  const end = stripped.lastIndexOf("}");
  return start >= 0 && end > start ? stripped.slice(start, end + 1) : stripped;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });

  const authorization = req.headers.get("Authorization") ?? "";
  const patientToken = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!patientToken || patientToken === authorization) {
    return reply(401, { error: "Patient session required." });
  }

  const authRes = await fetch(`${PATIENT_URL}/auth/v1/user`, {
    headers: { apikey: PATIENT_PUBLISHABLE_KEY, Authorization: `Bearer ${patientToken}` },
  }).catch(() => null);
  if (!authRes?.ok) return reply(401, { error: "Invalid or expired patient session." });
  const user = await authRes.json().catch(() => null);
  const patientId = typeof user?.id === "string" ? user.id : "";
  if (!/^[0-9a-f-]{36}$/i.test(patientId)) {
    return reply(401, { error: "Unable to verify patient account." });
  }

  let input: Record<string, unknown>;
  try {
    input = await req.json();
  } catch {
    return reply(400, { error: "Invalid request JSON." });
  }

  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt || prompt.length > 2000) {
    return reply(400, { error: "Enter a health question up to 2000 characters." });
  }
  const appLanguage = typeof input.language === "string" ? input.language.trim().slice(0, 12) : "en";
  const history = Array.isArray(input.history) ? input.history.slice(0, 6) : [];

  if (!DOCTOR_URL || !DOCTOR_SERVICE_ROLE) {
    return reply(503, { configured: false, error: "CareCore quota service is not configured." });
  }
  const configUrl = new URL(`${DOCTOR_URL}/rest/v1/carecore_ai_runtime_config`);
  configUrl.searchParams.set("singleton", "eq.true");
  configUrl.searchParams.set("select", "version_num,model_name,system_prompt,rate_limit_per_hour,token_limit_per_hour,is_paused");
  configUrl.searchParams.set("limit", "1");
  const configRes = await fetch(configUrl, { headers: serviceHeaders() }).catch(() => null);
  if (!configRes?.ok) {
    console.error("CareCore runtime config query failed", configRes?.status ?? "network");
    return reply(503, { configured: false, error: "CareCore governance settings could not be loaded." });
  }
  const configRows = await configRes.json().catch(() => []);
  const runtime = Array.isArray(configRows) ? configRows[0] : null;
  if (!runtime) return reply(503, { configured: false, error: "CareCore runtime configuration is missing." });
  if (runtime.is_paused === true) {
    return reply(503, { configured: false, paused: true, error: "CareCore AI is temporarily paused by Medlive administrators." });
  }

  const configuredModel = String(runtime.model_name ?? DEFAULT_MODEL).trim();
  const model = configuredModel === "carecore-ai-triage-v1"
    ? DEFAULT_MODEL
    : (/^gemini-[a-z0-9][a-z0-9.-]{2,80}$/i.test(configuredModel) ? configuredModel : DEFAULT_MODEL);
  const apiKey = Deno.env.get("GEMINI_API_KEY")?.trim();
  if (!apiKey) {
    return reply(503, {
      configured: false,
      error: "CareCore AI is not configured. Contact the Medlive administrator.",
      model,
    });
  }

  const customPrompt = typeof runtime.system_prompt === "string" ? runtime.system_prompt.trim().slice(0, 6000) : "";
  const systemPrompt = [
    customPrompt || DEFAULT_SYSTEM_PROMPT,
    "Mandatory clinical safety rules:",
    "- Provide education and triage support, not a definitive diagnosis.",
    "- Never prescribe schedule-H, controlled or restricted medicines.",
    "- Do not claim certainty when information is incomplete.",
    "- Tell the patient to call 112 immediately for life-threatening symptoms such as chest pain, stroke signs or severe breathing difficulty.",
    "- Respond in the same language the patient used (English, Bengali or Hindi). Language hint: " + appLanguage + ".",
    `Choose the most appropriate specialty only from: ${VALID_SPECIALTIES.join(", ")}.`,
    "Return strict JSON: {\"response\": string, \"specialty\": string, \"urgency\": \"routine\"|\"soon\"|\"urgent\"}.",
    "Keep the answer focused, practical and understandable on a mobile screen.",
  ].join("\n");

  const historyBlock = history
    .map((raw: unknown) => {
      const item = (raw ?? {}) as Record<string, unknown>;
      const question = String(item.user_prompt ?? "").trim().slice(0, 300);
      const answer = String(item.ai_response ?? "").trim().slice(0, 500);
      return question && answer ? `Patient asked: ${question}\nCareCore answered: ${answer}` : "";
    })
    .filter(Boolean)
    .join("\n---\n");
  const userContent = historyBlock
    ? `Recent conversation context:\n${historyBlock}\n\nNew patient question: ${prompt}`
    : `Patient question: ${prompt}`;

  const estimatedInputTokens = Math.max(1, Math.ceil((systemPrompt.length + userContent.length) / 4));
  const quotaRes = await fetch(`${DOCTOR_URL}/rest/v1/rpc/consume_carecore_ai_quota`, {
    method: "POST",
    headers: serviceHeaders(),
    body: JSON.stringify({
      p_patient_id: patientId,
      p_request_tokens: estimatedInputTokens,
      p_reserved_output_tokens: 900,
      p_model_name: model,
    }),
  }).catch(() => null);
  if (!quotaRes?.ok) {
    console.error("CareCore quota RPC failed", quotaRes?.status ?? "network");
    return reply(503, { configured: true, error: "CareCore usage limits could not be verified. Try again shortly.", model });
  }
  const quotaRows = await quotaRes.json().catch(() => []);
  const quota = Array.isArray(quotaRows) ? quotaRows[0] : null;
  if (!quota?.allowed || typeof quota.usage_event_id !== "string") {
    if (quota?.reason === "paused") {
      return reply(503, { configured: false, paused: true, error: "CareCore AI is temporarily paused by Medlive administrators.", model });
    }
    return reply(429, {
      configured: true,
      error: quota?.reason === "token_limit"
        ? "Your CareCore hourly usage allowance has been reached. Try again later."
        : "You have reached the CareCore hourly request limit. Try again later.",
      model,
      requests_remaining: quota?.requests_remaining ?? 0,
      tokens_remaining: quota?.tokens_remaining ?? 0,
    });
  }

  const finalizeUsage = async (responseTokens: number) => {
    const finalizeRes = await fetch(`${DOCTOR_URL}/rest/v1/rpc/finalize_carecore_ai_usage`, {
      method: "POST",
      headers: serviceHeaders(),
      body: JSON.stringify({
        p_usage_event_id: quota.usage_event_id,
        p_response_tokens: Math.max(0, Math.min(100000, Math.trunc(responseTokens))),
      }),
    }).catch(() => null);
    return Boolean(finalizeRes?.ok);
  };

  const releaseUsage = async () => {
    const releaseRes = await fetch(`${DOCTOR_URL}/rest/v1/rpc/release_carecore_ai_usage`, {
      method: "POST",
      headers: serviceHeaders(),
      body: JSON.stringify({ p_usage_event_id: quota.usage_event_id }),
    }).catch(() => null);
    if (!releaseRes?.ok) {
      console.error("CareCore quota release failed after history persistence failure", releaseRes?.status ?? "network");
      return false;
    }
    return (await releaseRes.json().catch(() => false)) === true;
  };

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  let geminiRes: Response;
  try {
    geminiRes = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: `${systemPrompt}\n\n${userContent}` }] }],
        generationConfig: {
          temperature: 0.35,
          responseMimeType: "application/json",
          maxOutputTokens: 900,
        },
      }),
      signal: AbortSignal.timeout(25000),
    });
  } catch {
    await finalizeUsage(0);
    return reply(502, { configured: true, error: "CareCore is temporarily unavailable. Please try again.", model });
  }

  if (!geminiRes.ok) {
    await finalizeUsage(0);
    const detail = await geminiRes.text().catch(() => "");
    console.error("CareCore Gemini HTTP error", geminiRes.status, detail.slice(0, 240));
    return reply(502, {
      configured: true,
      error: geminiRes.status === 429
        ? "CareCore is temporarily rate-limited by its AI provider. Try again shortly."
        : "CareCore is temporarily unavailable. Please try again.",
      model,
    });
  }

  const payload = await geminiRes.json().catch(() => null);
  const parts = Array.isArray(payload?.candidates?.[0]?.content?.parts)
    ? payload.candidates[0].content.parts
    : [];
  const raw = parts
    .filter((part: Record<string, unknown>) => !part?.thought && typeof part?.text === "string")
    .map((part: Record<string, unknown>) => String(part.text))
    .join("\n")
    .trim();
  if (!raw) {
    await finalizeUsage(0);
    return reply(502, { configured: true, error: "Gemini returned an empty response.", model });
  }

  let parsed: { response?: string; answer?: string; reply?: string; specialty?: string; urgency?: string };
  try {
    parsed = JSON.parse(extractJson(raw));
  } catch {
    await finalizeUsage(0);
    console.error("CareCore Gemini response was not valid JSON");
    return reply(502, { configured: true, error: "CareCore returned an unreadable response. Please try again.", model });
  }

  const answer = String(parsed.response ?? parsed.answer ?? parsed.reply ?? "").trim();
  if (!answer) {
    await finalizeUsage(0);
    return reply(502, { configured: true, error: "Gemini returned an empty answer.", model });
  }
  const specialty = normalizeSpecialty(parsed.specialty ?? input.specialty_hint);
  const urgency = normalizeUrgency(parsed.urgency);
  const usage = payload?.usageMetadata ?? {};
  const actualOutputTokens = Number(usage.candidatesTokenCount ?? Math.ceil(answer.length / 4));
  const responseTokens = Number.isFinite(actualOutputTokens)
    ? Math.max(0, Math.min(100000, Math.trunc(actualOutputTokens)))
    : Math.ceil(answer.length / 4);

  const logRes = await fetch(`${PATIENT_URL}/functions/v1/carecore-ai-log`, {
    method: "POST",
    headers: {
      apikey: PATIENT_PUBLISHABLE_KEY,
      Authorization: `Bearer ${patientToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      user_prompt: prompt,
      ai_response: answer,
      detected_specialty: specialty,
      urgency_level: urgency,
      model_name: model,
    }),
    signal: AbortSignal.timeout(12000),
  }).catch(() => null);
  if (!logRes?.ok) {
    const detail = logRes ? await logRes.text().catch(() => "") : "";
    console.error("CareCore Patient history write failed", detail.slice(0, 220));
    await releaseUsage();
    return reply(502, { configured: true, error: "CareCore answered but the interaction could not be saved to your history. The usage reservation was released. Please retry.", model });
  }
  const logPayload = await logRes.json().catch(() => null);
  if (!logPayload?.log?.id || logPayload.log.patient_id !== patientId) {
    await releaseUsage();
    return reply(502, { configured: true, error: "CareCore interaction could not be verified in your history. The usage reservation was released.", model });
  }

  // Finalize quota only after the encrypted Patient history write succeeds.
  const finalized = await finalizeUsage(responseTokens);
  if (!finalized) {
    console.error("CareCore usage finalization failed after history persistence");
    return reply(503, { configured: true, error: "CareCore history was saved, but usage could not be reconciled. Contact support before retrying.", model });
  }

  return reply(200, {
    configured: true,
    response: answer.slice(0, 3500),
    specialty,
    urgency,
    model,
    log: logPayload.log,
    requests_remaining: quota.requests_remaining,
    tokens_remaining: quota.tokens_remaining,
  });
});
