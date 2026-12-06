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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });

  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token) return reply(401, { error: "Patient session required." });

  const authRes = await fetch(`${PATIENT_URL}/auth/v1/user`, {
    headers: { apikey: PATIENT_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
  });
  if (!authRes.ok) return reply(401, { error: "Invalid or expired patient session." });
  const user = await authRes.json();
  if (!user?.id) return reply(401, { error: "Unable to verify patient account." });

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
  const appLanguage = typeof input.language === "string" ? input.language.trim() : "en";
  const history = Array.isArray(input.history) ? input.history.slice(0, 6) : [];

  const apiKey = Deno.env.get("GEMINI_API_KEY")?.trim();
  if (!apiKey) {
    return reply(200, {
      configured: false,
      model: "carecore-ai-triage-v1",
    });
  }

  const model = Deno.env.get("GEMINI_TRANSCRIBE_MODEL")?.trim() || "gemini-2.5-flash";
  const historyBlock = history
    .map((h: unknown) => {
      const item = (h ?? {}) as Record<string, unknown>;
      const q = String(item.user_prompt ?? "").slice(0, 300);
      const a = String(item.ai_response ?? "").slice(0, 400);
      return q && a ? `Patient asked: ${q}\nCareCore answered: ${a}` : "";
    })
    .filter(Boolean)
    .join("\n---\n");

  const systemPrompt = [
    "You are CareCore AI, Medlive's warm, medically accurate clinical triage health assistant in India.",
    "Guidelines:",
    "- Answer the user's specific question directly and clearly in simple patient-friendly language.",
    "- Respond in the SAME language the user typed in (English, বাংলা / Bengali, or हिन्दी / Hindi); if unclear, use language code hint: " + appLanguage + ".",
    "- Give practical safe home-care guidance, ask 1-2 helpful clarifying things to notice, and clearly list red-flag symptoms (calling 112 immediately if life-threatening like chest pain, stroke signs, or severe breathing difficulty).",
    "- NEVER prescribe schedule-H/restricted prescription medicines or replace a doctor.",
    `- Pick the best specialty strictly from: ${VALID_SPECIALTIES.join(", ")}.`,
    "- Return strict JSON matching: {\"response\": string, \"specialty\": string, \"urgency\": \"routine\"|\"soon\"|\"urgent\"}.",
    "- Keep response concise (3-6 sentences, easy to read on mobile).",
  ].join("\n");

  const userContent = historyBlock
    ? `Recent conversation context:\n${historyBlock}\n\nNew patient question: ${prompt}`
    : `Patient question: ${prompt}`;

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: `${systemPrompt}\n\n${userContent}` }] }],
          generationConfig: { temperature: 0.3, responseMimeType: "application/json" },
        }),
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.error("CareCore Gemini HTTP error:", res.status, detail.slice(0, 200));
      return reply(200, { configured: true, fallback: true, model });
    }
    const payload = await res.json();
    const raw = payload?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    const parsed = JSON.parse(raw) as {
      response?: string;
      specialty?: string;
      urgency?: string;
    };
    const answer = String(parsed.response ?? "").trim();
    if (!answer) {
      return reply(200, { configured: true, fallback: true, model });
    }
    return reply(200, {
      configured: true,
      response: answer.slice(0, 3500),
      specialty: normalizeSpecialty(parsed.specialty),
      urgency: normalizeUrgency(parsed.urgency),
      model,
    });
  } catch (err) {
    console.error("CareCore AI error:", err);
    return reply(200, { configured: true, fallback: true, model });
  }
});
