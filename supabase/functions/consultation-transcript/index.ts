import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const PATIENT_URL = Deno.env.get("PATIENT_SUPABASE_URL") || "https://psfbuzkgbvusqmiogrmt.supabase.co";
const PATIENT_PUBLISHABLE_KEY =
  Deno.env.get("PATIENT_SUPABASE_PUBLISHABLE_KEY") || "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const DOCTOR_PUBLISHABLE_KEY =
  Deno.env.get("DOCTOR_SUPABASE_PUBLISHABLE_KEY") || "sb_publishable_1ziIYspoY0SIm44ka4MkEw_7XcrRh-J";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-medlive-internal-key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: CORS });
}

type TranscriptBrokerScope = {
  project: "doctor";
  auth_project: "patient" | "doctor";
  resource_type: "transcript_segment" | "transcript_summary";
  resource_id: string;
  patient_id: string;
  consultation_id: string;
  purpose: "consultation";
};

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function brokerRequest<T>(
  accessToken: string,
  endpoint: string,
  payload: Record<string, unknown>,
): Promise<T> {
  let base = (Deno.env.get("MEDLIVE_KEY_BROKER_URL") ?? "").trim();
  while (base.endsWith("/")) base = base.slice(0, -1);
  if (!base || !base.startsWith("https://")) {
    throw new Error("The independent medical key broker is not configured.");
  }
  const response = await fetch(base + endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + accessToken,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof result?.error === "string" ? result.error : "Secure transcript storage is unavailable.");
  }
  return result as T;
}

async function encryptTranscriptPayload(
  accessToken: string,
  scope: TranscriptBrokerScope,
  value: Record<string, unknown>,
): Promise<void> {
  const generated = await brokerRequest<{
    plaintext_key_b64: string;
    wrapped_dek_b64: string;
    algorithm: string;
  }>(accessToken, "/v1/data-keys/generate", scope);
  if (generated.algorithm !== "AES-256-GCM") throw new Error("Unsupported transcript key algorithm.");

  const rawKey = decodeBase64(generated.plaintext_key_b64);
  if (rawKey.length !== 32) throw new Error("The transcript data key has an invalid size.");
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("raw", toArrayBuffer(rawKey), { name: "AES-GCM" }, false, ["encrypt"]);
  } finally {
    rawKey.fill(0);
  }

  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(
    "medlive:v1:doctor:" + scope.resource_type + ":" + scope.resource_id,
  );
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  let ciphertext: ArrayBuffer;
  try {
    ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad), tagLength: 128 },
      key,
      toArrayBuffer(plaintext),
    );
  } finally {
    plaintext.fill(0);
  }

  await brokerRequest(accessToken, "/v1/envelopes/register", {
    ...scope,
    wrapped_dek_b64: generated.wrapped_dek_b64,
    nonce_b64: encodeBase64(nonce),
    ciphertext_b64: encodeBase64(new Uint8Array(ciphertext)),
    content_type: "application/json",
  });
}

function adminHeaders(serviceRoleKey: string) {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };
}

async function resolveParticipant(token: string, doctorUrl: string) {
  const patientRes = await fetch(`${PATIENT_URL}/auth/v1/user`, {
    headers: { apikey: PATIENT_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
  });
  if (patientRes.ok) {
    const patient = await patientRes.json();
    if (patient?.id) return { id: String(patient.id), role: "patient" as const };
  }
  const doctorRes = await fetch(`${doctorUrl}/auth/v1/user`, {
    headers: { apikey: DOCTOR_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
  });
  if (doctorRes.ok) {
    const doctor = await doctorRes.json();
    if (doctor?.id) return { id: String(doctor.id), role: "doctor" as const };
  }
  return null;
}

type TranscriptSegmentRow = {
  id: string;
  seq: number;
  speaker_role: "doctor" | "patient";
  speaker_name: string;
  language_mode: string;
  detected_language: string;
  transcript_text: string;
  english_translation: string | null;
  started_at_ms: number;
  created_at: string;
};

async function loadAndDecryptConversationSegments(
  doctorUrl: string,
  serviceRoleKey: string,
  consultationId: string,
  accessToken: string,
  authProject: "patient" | "doctor",
  patientId: string,
): Promise<TranscriptSegmentRow[]> {
  const segUrl = new URL(`${doctorUrl}/rest/v1/consultation_transcript_segments`);
  segUrl.searchParams.set(
    "select",
    "id,seq,speaker_role,speaker_name,language_mode,detected_language,transcript_text,english_translation,started_at_ms,created_at",
  );
  segUrl.searchParams.set("consultation_id", `eq.${consultationId}`);
  segUrl.searchParams.set("audio_call_session_id", "not.is.null");
  segUrl.searchParams.set("order", "started_at_ms.asc,seq.asc");
  segUrl.searchParams.set("limit", "500");

  const response = await fetch(segUrl, { headers: adminHeaders(serviceRoleKey) });
  if (!response.ok) throw new Error("Could not read verified call transcript segments.");
  const segments = await response.json() as TranscriptSegmentRow[];
  if (!Array.isArray(segments) || segments.length === 0) return [];

  const encryptedSegments = segments.filter((segment) => segment.transcript_text === "[encrypted]");
  const envelopes = new Map<string, {
    envelope_version?: number;
    algorithm?: string;
    plaintext_key_b64?: string;
    nonce_b64?: string;
    ciphertext_b64?: string | null;
    ciphertext_sha256?: string | null;
    error?: string;
  }>();
  for (let offset = 0; offset < encryptedSegments.length; offset += 20) {
    const chunk = encryptedSegments.slice(offset, offset + 20);
    const batch = await brokerRequest<{
      results?: Array<{
        resource_type: string;
        resource_id: string;
        envelope_version?: number;
        algorithm?: string;
        plaintext_key_b64?: string;
        nonce_b64?: string;
        ciphertext_b64?: string | null;
        ciphertext_sha256?: string | null;
        error?: string;
      }>;
    }>(accessToken, "/v1/data-keys/unwrap-batch", {
      project: "doctor",
      auth_project: authProject,
      purpose: "consultation",
      resources: chunk.map((segment) => ({
        resource_type: "transcript_segment",
        resource_id: segment.id,
        patient_id: patientId,
        consultation_id: consultationId,
      })),
    });
    for (const item of batch.results ?? []) {
      if (item.resource_type === "transcript_segment") envelopes.set(item.resource_id, item);
    }
  }

  for (const segment of encryptedSegments) {
    const envelope = envelopes.get(segment.id);
    if (!envelope || envelope.error || envelope.envelope_version !== 1 ||
      envelope.algorithm !== "AES-256-GCM" || !envelope.ciphertext_b64) {
      throw new Error("A transcript segment has no valid encryption envelope.");
    }

    const ciphertext = decodeBase64(envelope.ciphertext_b64);
    if (envelope.ciphertext_sha256) {
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", toArrayBuffer(ciphertext)));
      const digestHex = Array.from(digest).map((byte) => byte.toString(16).padStart(2, "0")).join("");
      if (digestHex.toLowerCase() !== envelope.ciphertext_sha256.toLowerCase()) {
        ciphertext.fill(0);
        throw new Error("A transcript segment failed its integrity check.");
      }
    }

    const rawKey = decodeBase64(envelope.plaintext_key_b64!);
    if (rawKey.length !== 32) throw new Error("A transcript data key has an invalid size.");
    let key: CryptoKey;
    try {
      key = await crypto.subtle.importKey("raw", toArrayBuffer(rawKey), { name: "AES-GCM" }, false, ["decrypt"]);
    } finally {
      rawKey.fill(0);
    }

    const aad = new TextEncoder().encode(
      "medlive:v1:doctor:transcript_segment:" + segment.id,
    );
    let plaintext: ArrayBuffer;
    try {
      plaintext = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: toArrayBuffer(decodeBase64(envelope.nonce_b64!)),
          additionalData: toArrayBuffer(aad),
          tagLength: 128,
        },
        key,
        toArrayBuffer(ciphertext),
      );
    } catch {
      throw new Error("A transcript segment failed authenticated decryption.");
    } finally {
      ciphertext.fill(0);
    }

    const clearBytes = new Uint8Array(plaintext);
    let clear: Record<string, unknown>;
    try {
      clear = JSON.parse(new TextDecoder().decode(clearBytes)) as Record<string, unknown>;
    } finally {
      clearBytes.fill(0);
    }
    segment.speaker_name = typeof clear.speaker_name === "string" ? clear.speaker_name : segment.speaker_name;
    segment.transcript_text = typeof clear.transcript_text === "string" ? clear.transcript_text : "";
    segment.english_translation = typeof clear.english_translation === "string"
      ? clear.english_translation
      : null;
  }
  return segments;
}

function formatDoctorSpeakerName(name?: string | null): string {
  const clean = (name ?? "").trim();
  if (!clean) return "Doctor";
  return /^dr\.?\s/i.test(clean) ? clean : `Dr. ${clean}`;
}

function sanitizeAudioMime(mime: unknown): string {
  const raw = typeof mime === "string" ? mime.split(";")[0].trim().toLowerCase() : "";
  if (raw === "audio/mp4" || raw === "audio/ogg" || raw === "audio/wav" || raw === "audio/mpeg" || raw === "audio/webm" || raw === "audio/aac" || raw === "audio/flac" || raw === "audio/3gpp") {
    return raw;
  }
  if (raw === "audio/x-matroska" || raw === "video/webm") {
    return "audio/webm";
  }
  return "audio/webm";
}

function normalizeLanguageCode(val: unknown): "en" | "bn" | "hi" {
  const s = String(val ?? "").toLowerCase();
  if (s.startsWith("bn") || s.includes("bengali") || s.includes("bangla")) return "bn";
  if (s.startsWith("hi") || s.includes("hindi")) return "hi";
  return "en";
}

function isLikelySilenceHallucination(text: string): boolean {
  const clean = text.trim();
  if (!clean) return true;
  if (/^[\s.,!?;:\-–—'"()[\]…]*$/.test(clean)) return true;
  if (/^\[?(silence|noise|inaudible|music|background\s*noise|static|no\s*speech|empty|blank)[\].!]?$/i.test(clean)) {
    return true;
  }
  const normalized = clean.toLowerCase().replace(/[.!?,]+$/g, "").trim();
  return [
    "thank you",
    "thank you.",
    "thanks",
    "thanks for watching",
    "thank you for watching",
    "please subscribe",
    "you",
    "bye",
    "bye-bye",
    "subtitles by",
  ].includes(normalized);
}

async function transcribeWithGemini(
  audioBase64: string,
  mimeType: string,
  languageMode: "auto" | "en" | "bn" | "hi",
  speakerRole: "doctor" | "patient",
): Promise<{
  configured: boolean;
  spokenText: string;
  detectedLanguage: "en" | "bn" | "hi";
  englishTranslation: string | null;
  errorReason?: string;
}> {
  const apiKey = Deno.env.get("GEMINI_API_KEY")?.trim();
  if (!apiKey) {
    return { configured: false, spokenText: "", detectedLanguage: "en", englishTranslation: null };
  }

  const modeInstruction =
    languageMode === "bn"
      ? "Output spoken_text in natural Bengali script (বাংলা). If spoken in Hindi or English, translate into Bengali for spoken_text. Always provide a concise English translation in english_translation."
      : languageMode === "hi"
        ? "Output spoken_text in natural Hindi Devanagari script (हिन्दी). If spoken in Bengali or English, translate into Hindi for spoken_text. Always provide a concise English translation in english_translation."
        : languageMode === "en"
          ? "Output spoken_text in clear medical English (translate neatly to English if spoken in Bengali or Hindi). Set english_translation to null."
          : "Detect whether the speaker used English ('en'), Bengali ('bn'), or Hindi ('hi'). Transcribe spoken_text faithfully in its native script (English / বাংলা / हिन्दी). If 'bn' or 'hi', also provide a concise English translation in english_translation; if 'en', set english_translation to null.";

  const prompt = [
    `You are transcribing and translating a short real-time speech clip from a telehealth ${speakerRole} in India.`,
    modeInstruction,
    "Strict accuracy rules:",
    "- ONLY transcribe clearly audible, intelligible human speech.",
    "- If the clip is silent, quiet room noise, static, breathing, clicks, coughs, or unclear/cutoff noise, you MUST return {\"spoken_text\":\"\",\"detected_language\":\"en\",\"english_translation\":null}.",
    "- NEVER guess or invent words (never output filler like 'Thank you', 'Hello', or 'Okay' when nobody clearly spoke those exact words).",
    "- Preserve medical terms, symptoms, dosages, and numbers accurately.",
    "- Return strict JSON matching: {\"spoken_text\": string, \"detected_language\": \"en\"|\"bn\"|\"hi\", \"english_translation\": string|null}.",
  ].join("\n");

  const configuredModel = Deno.env.get("GEMINI_TRANSCRIBE_MODEL")?.trim() || "";
  const candidateModels = Array.from(
    new Set(
      [
        configuredModel,
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
        "gemini-3.5-flash-lite",
        "gemini-2.0-flash",
      ].filter((m) => m.length > 0),
    ),
  );

  const callGeminiModel = async (
    modelName: string,
    mode: "json_with_thinking" | "json_only" | "defaults",
  ) => {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
    const requestBody: Record<string, unknown> = {
      contents: [
        {
          role: "user",
          parts: [
            { text: prompt },
            { inlineData: { mimeType, data: audioBase64 } },
          ],
        },
      ],
    };
    if (mode !== "defaults") {
      const generationConfig: Record<string, unknown> = {
        temperature: 0.0,
        responseMimeType: "application/json",
      };
      if (mode === "json_with_thinking") {
        generationConfig.thinkingConfig = { thinkingBudget: 0 };
      }
      requestBody.generationConfig = generationConfig;
    }
    return await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(25000),
    });
  };

  let res: Response | null = null;
  let lastStatus = 0;
  let lastDetail = "";
  for (const modelName of candidateModels) {
    const preferThinking = modelName.includes("2.5") || modelName.includes("3.");
    let attempt = await callGeminiModel(modelName, preferThinking ? "json_with_thinking" : "json_only");
    if (attempt.status === 400) {
      const firstErr = await attempt.text().catch(() => "");
      lastStatus = 400;
      lastDetail = firstErr;
      if (/thinking/i.test(firstErr)) {
        attempt = await callGeminiModel(modelName, "json_only");
      }
      if (attempt.status === 400) {
        const secondErr = await attempt.text().catch(() => "");
        lastDetail = secondErr || lastDetail;
        attempt = await callGeminiModel(modelName, "defaults");
      }
      if (attempt.status === 400) {
        const thirdErr = await attempt.text().catch(() => "");
        console.error(`Gemini transcribe ${modelName} error:`, 400, (thirdErr || lastDetail).slice(0, 240));
        continue;
      }
    }
    if (attempt.ok) {
      res = attempt;
      break;
    }
    lastStatus = attempt.status;
    lastDetail = await attempt.text().catch(() => "");
    console.error(`Gemini transcribe ${modelName} error:`, attempt.status, lastDetail.slice(0, 240));
    if (attempt.status === 401 || attempt.status === 403) {
      break;
    }
  }

  if (!res || !res.ok) {
    const reason =
      lastStatus === 401 || lastStatus === 403
        ? `Gemini API key rejected (${lastStatus}).`
        : lastStatus === 429
          ? "Gemini quota reached (429) — retrying."
          : lastStatus === 400
            ? `Audio clip format rejected (400).`
            : lastStatus > 0
              ? `Transcription provider error (${lastStatus}).`
              : "The transcription provider is temporarily unavailable.";
    return {
      configured: true,
      spokenText: "",
      detectedLanguage: "en",
      englishTranslation: null,
      errorReason: reason,
    };
  }

  const payload = await res.json();
  const parts = Array.isArray(payload?.candidates?.[0]?.content?.parts)
    ? payload.candidates[0].content.parts
    : [];
  const rawText = parts
    .filter((p: Record<string, unknown>) => !p?.thought && typeof p?.text === "string")
    .map((p: Record<string, unknown>) => String(p.text))
    .join("\n")
    .trim();

  const stripped = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const jsonStart = stripped.indexOf("{");
  const jsonEnd = stripped.lastIndexOf("}");
  const jsonSlice = jsonStart >= 0 && jsonEnd > jsonStart ? stripped.slice(jsonStart, jsonEnd + 1) : stripped;

  try {
    const parsed = JSON.parse(jsonSlice) as {
      spoken_text?: string;
      detected_language?: string;
      english_translation?: string | null;
    };
    const spoken = String(parsed.spoken_text ?? "").trim();
    if (isLikelySilenceHallucination(spoken)) {
      return { configured: true, spokenText: "", detectedLanguage: "en", englishTranslation: null };
    }
    const lang = normalizeLanguageCode(parsed.detected_language ?? (languageMode === "auto" ? "en" : languageMode));
    const trans = parsed.english_translation ? String(parsed.english_translation).trim() : null;
    return {
      configured: true,
      spokenText: spoken.slice(0, 3900),
      detectedLanguage: lang,
      englishTranslation:
        lang === "en" && languageMode !== "bn" && languageMode !== "hi"
          ? null
          : (trans && trans !== spoken ? trans.slice(0, 3900) : null),
    };
  } catch {
    const textFieldMatch = stripped.match(/"spoken_text"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    const extracted = textFieldMatch
      ? textFieldMatch[1].replace(/\\"/g, "\"").replace(/\\n/g, " ").trim()
      : (stripped.startsWith("{") ? "" : stripped);
    if (isLikelySilenceHallucination(extracted)) {
      return { configured: true, spokenText: "", detectedLanguage: "en", englishTranslation: null };
    }
    return {
      configured: true,
      spokenText: extracted.slice(0, 3900),
      detectedLanguage: languageMode === "auto" ? "en" : languageMode,
      englishTranslation: null,
    };
  }
}

async function generateConversationSummary(
  doctorUrl: string,
  serviceRoleKey: string,
  consultationId: string,
  accessToken: string,
  authProject: "patient" | "doctor",
  patientId: string,
  segments: TranscriptSegmentRow[],
) {
  if (!Array.isArray(segments) || segments.length === 0) return null;
  if (segments.some((segment) => segment.transcript_text === "[encrypted]")) {
    throw new Error("A transcript segment remains encrypted after the unwrap pass.");
  }

  const languagesUsed = Array.from(new Set(segments.map((s) => s.detected_language).filter(Boolean)));
  const dialogue = segments
    .map((s) => {
      const text = s.english_translation
        ? `${s.transcript_text} (EN: ${s.english_translation})`
        : s.transcript_text;
      return `[${s.speaker_role === "doctor" ? s.speaker_name : `Patient (${s.speaker_name})`}]: ${text}`;
    })
    .join("\n");

  const patientLines = segments
    .filter((s) => s.speaker_role === "patient")
    .map((s) => s.english_translation || s.transcript_text);
  const doctorLines = segments
    .filter((s) => s.speaker_role === "doctor")
    .map((s) => s.english_translation || s.transcript_text);

  let chiefComplaint = patientLines[0]?.slice(0, 240) || "General teleconsultation";
  let summaryText = "";
  let keyPoints: string[] = [];
  let generatedBy = "structured-transcript-digest";

  const apiKey = Deno.env.get("GEMINI_API_KEY")?.trim();
  if (apiKey) {
    try {
      const configuredModel = Deno.env.get("GEMINI_TRANSCRIBE_MODEL")?.trim() || "";
      const summaryCandidates = Array.from(
        new Set(
          [configuredModel, "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3.5-flash-lite", "gemini-2.0-flash"].filter(
            (m) => m.length > 0,
          ),
        ),
      );
      let model = summaryCandidates[0] || "gemini-2.5-flash";
      const prompt = [
        "Create a factual summary from the verified audio transcript of this telehealth consultation.",
        "Use only information explicitly present in the transcript. Do not add a diagnosis, medication, clinical note, or treatment that was not spoken.",
        "Mark unclear or conflicting details as unclear. Do not infer missing medical facts.",
        "Dialogue:",
        dialogue.slice(0, 24000),
        "Return strict JSON matching: {\"chief_complaint\": string, \"summary_text\": string, \"key_points\": string[] }.",
        "Keep summary_text to 2-4 concise sentences and key_points to 3-6 factual bullets.",
      ].join("\n\n");

      let gemRes: Response | null = null;
      for (const candidate of summaryCandidates) {
        const attempt = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidate)}:generateContent`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: prompt }] }],
              generationConfig: { temperature: 0.2, responseMimeType: "application/json" },
            }),
            signal: AbortSignal.timeout(15000),
          },
        );
        if (attempt.ok) {
          gemRes = attempt;
          model = candidate;
          break;
        }
        console.error(`Gemini summary ${candidate} failed`, attempt.status);
        if (attempt.status === 401 || attempt.status === 403) break;
      }
      if (gemRes && gemRes.ok) {
        const gemJson = await gemRes.json();
        const raw = String(gemJson?.candidates?.[0]?.content?.parts?.[0]?.text ?? "")
          .trim()
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```$/, "");
        const parsed = JSON.parse(raw) as {
          chief_complaint?: string;
          summary_text?: string;
          key_points?: unknown[];
        };
        if (parsed.summary_text && String(parsed.summary_text).trim().length > 10) {
          chiefComplaint = String(parsed.chief_complaint ?? chiefComplaint).trim().slice(0, 240);
          summaryText = String(parsed.summary_text).trim().slice(0, 2400);
          keyPoints = Array.isArray(parsed.key_points)
            ? parsed.key_points.map((x) => String(x).trim()).filter(Boolean).slice(0, 8)
            : [];
          generatedBy = model;
        }
      } else if (gemRes) {
        console.error("Gemini summary generation failed", gemRes.status);
      }
    } catch (err) {
      console.error("Gemini summary fallback", err instanceof Error ? err.name : "UnknownError");
    }
  }

  if (!summaryText) {
    summaryText = [
      `Discussion included ${segments.length} transcribed turns (${patientLines.length} patient, ${doctorLines.length} doctor).`,
      patientLines[0] ? `Patient reported: ${patientLines[0].slice(0, 220)}.` : "",
      doctorLines[doctorLines.length - 1] ? `Clinician stated: ${doctorLines[doctorLines.length - 1].slice(0, 220)}.` : "",
    ].filter(Boolean).join(" ");
    keyPoints = [
      ...patientLines.slice(0, 2).map((line) => `Patient: ${line.slice(0, 160)}`),
      ...doctorLines.slice(-2).map((line) => `Doctor: ${line.slice(0, 160)}`),
    ];
  }

  const upsertUrl = new URL(doctorUrl + "/rest/v1/consultation_transcript_summaries");
  upsertUrl.searchParams.set("on_conflict", "consultation_id");
  const upsertRes = await fetch(upsertUrl, {
    method: "POST",
    headers: {
      ...adminHeaders(serviceRoleKey),
      // Insert a placeholder only for a first summary. Existing summaries stay
      // intact until the broker commits the replacement envelope and finalizer.
      Prefer: "resolution=ignore-duplicates,return=minimal",
    },
    body: JSON.stringify({
      consultation_id: consultationId,
      chief_complaint: null,
      summary_text: "[encrypted]",
      key_points: [],
      languages_used: languagesUsed,
      segment_count: segments.length,
      generated_by: "encrypted",
      updated_at: new Date().toISOString(),
    }),
  });
  if (!upsertRes.ok) {
    const detail = await upsertRes.text().catch(() => "");
    throw new Error("Could not create transcript summary metadata: " + detail.slice(0, 200));
  }

  const scope: TranscriptBrokerScope = {
    project: "doctor",
    auth_project: authProject,
    resource_type: "transcript_summary",
    resource_id: consultationId,
    patient_id: patientId,
    consultation_id: consultationId,
    purpose: "consultation",
  };
  const clearSummary = {
    chief_complaint: chiefComplaint || null,
    summary_text: summaryText,
    key_points: keyPoints,
    languages_used: languagesUsed,
    segment_count: segments.length,
    generated_by: generatedBy,
  };
  await encryptTranscriptPayload(accessToken, scope, clearSummary);
  const updatedAt = new Date().toISOString();
  const metaPatchRes = await fetch(
    `${doctorUrl}/rest/v1/consultation_transcript_summaries?consultation_id=eq.${encodeURIComponent(consultationId)}`,
    {
      method: "PATCH",
      headers: {
        ...adminHeaders(serviceRoleKey),
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        languages_used: languagesUsed,
        segment_count: segments.length,
        updated_at: updatedAt,
      }),
    },
  );
  if (!metaPatchRes.ok) {
    console.warn("Could not refresh transcript summary metadata counts", metaPatchRes.status);
  }
  return {
    consultation_id: consultationId,
    ...clearSummary,
    updated_at: updatedAt,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "GET" && req.method !== "POST") return reply(405, { error: "Method not allowed." });

  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceRoleKey) {
    return reply(503, { error: "Transcript service is not configured." });
  }

  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  const internalKey = req.headers.get("x-medlive-internal-key") ?? "";
  const isInternal = (internalKey && internalKey === serviceRoleKey) || (token && token === serviceRoleKey);

  if (req.method === "GET") {
    if (!token) return reply(401, { error: "A Medlive patient or doctor session is required." });
    const participant = await resolveParticipant(token, doctorUrl);
    if (!participant) return reply(401, { error: "Your session is invalid or expired." });

    const reqUrl = new URL(req.url);
    const consultationId = (reqUrl.searchParams.get("consultation_id") ?? "").trim();
    const afterSeq = Number(reqUrl.searchParams.get("after_seq") ?? "0");
    if (!/^[0-9a-f-]{36}$/i.test(consultationId)) {
      return reply(400, { error: "A valid consultation_id is required." });
    }

    const cRes = await fetch(
      `${doctorUrl}/rest/v1/consultation_requests?id=eq.${encodeURIComponent(consultationId)}&select=id,patient_id,doctor_id,status&limit=1`,
      { headers: adminHeaders(serviceRoleKey) },
    );
    const cRows = cRes.ok ? await cRes.json() : [];
    const consultation = cRows?.[0];
    if (!consultation) return reply(404, { error: "Consultation not found." });
    const isMember =
      (participant.role === "patient" && consultation.patient_id === participant.id) ||
      (participant.role === "doctor" && consultation.doctor_id === participant.id);
    if (!isMember) return reply(403, { error: "You are not a participant in this consultation." });

    const segUrl = new URL(`${doctorUrl}/rest/v1/consultation_transcript_segments`);
    segUrl.searchParams.set(
      "select",
      "id,seq,speaker_role,speaker_name,language_mode,detected_language,transcript_text,english_translation,started_at_ms,created_at",
    );
    segUrl.searchParams.set("consultation_id", `eq.${consultationId}`);
    if (Number.isSafeInteger(afterSeq) && afterSeq > 0) {
      segUrl.searchParams.set("seq", `gt.${afterSeq}`);
    }
    segUrl.searchParams.set("order", "started_at_ms.asc,seq.asc");
    segUrl.searchParams.set("limit", "400");

    const sumUrl = new URL(`${doctorUrl}/rest/v1/consultation_transcript_summaries`);
    sumUrl.searchParams.set(
      "select",
      "consultation_id,chief_complaint,summary_text,key_points,languages_used,segment_count,generated_by,updated_at",
    );
    sumUrl.searchParams.set("consultation_id", `eq.${consultationId}`);
    sumUrl.searchParams.set("limit", "1");

    const [segRes, sumRes] = await Promise.all([
      fetch(segUrl, { headers: adminHeaders(serviceRoleKey) }),
      fetch(sumUrl, { headers: adminHeaders(serviceRoleKey) }),
    ]);
    if (!segRes.ok) return reply(502, { error: "Transcript segments are temporarily unavailable." });
    const segments = await segRes.json();
    const sumRows = sumRes.ok ? await sumRes.json() : [];
    return reply(200, {
      patient_id: String(consultation.patient_id),
      segments: Array.isArray(segments) ? segments : [],
      summary: Array.isArray(sumRows) ? (sumRows[0] ?? null) : null,
    });
  }

  let input: Record<string, unknown>;
  try {
    input = await req.json();
  } catch {
    return reply(400, { error: "Invalid transcript request body." });
  }

  const action = typeof input.action === "string" ? input.action : "transcribe-chunk";
  const consultationId = typeof input.consultation_id === "string" ? input.consultation_id.trim() : "";
  if (!/^[0-9a-f-]{36}$/i.test(consultationId)) {
    return reply(400, { error: "A valid consultation_id is required." });
  }

  if (!token && !isInternal) {
    return reply(401, { error: "A Medlive patient or doctor session is required." });
  }

  let participant: { id: string; role: "patient" | "doctor" } | null = null;
  if (!isInternal) {
    participant = await resolveParticipant(token, doctorUrl);
    if (!participant) return reply(401, { error: "Your session is invalid or expired." });
  }

  const cRes = await fetch(
    `${doctorUrl}/rest/v1/consultation_requests?id=eq.${encodeURIComponent(consultationId)}&select=id,patient_id,doctor_id,patient_display_name,status&limit=1`,
    { headers: adminHeaders(serviceRoleKey) },
  );
  const cRows = cRes.ok ? await cRes.json() : [];
  const consultation = cRows?.[0];
  if (!consultation) return reply(404, { error: "Consultation not found." });

  const isMember = participant && (
    (participant.role === "patient" && consultation.patient_id === participant.id) ||
    (participant.role === "doctor" && consultation.doctor_id === participant.id)
  );
  if (!isInternal && !isMember) {
    return reply(403, { error: "You are not a participant in this consultation." });
  }

  if (action === "summarize") {
    if (!participant || !isMember) {
      return reply(403, { error: "A signed-in Patient or Doctor who belongs to this consultation is required to generate its summary." });
    }
    if (!["in_progress", "completed"].includes(String(consultation.status))) {
      return reply(409, { error: "A summary is available only for a started consultation." });
    }

    const sessionUrl = new URL(`${doctorUrl}/rest/v1/audio_call_sessions`);
    sessionUrl.searchParams.set("select", "id");
    sessionUrl.searchParams.set("consultation_id", `eq.${consultationId}`);
    sessionUrl.searchParams.set("doctor_id", `eq.${consultation.doctor_id}`);
    sessionUrl.searchParams.set("patient_id", `eq.${consultation.patient_id}`);
    sessionUrl.searchParams.set("status", "in.(connected,ended)");
    sessionUrl.searchParams.set("started_at", "not.is.null");
    sessionUrl.searchParams.set("limit", "1");
    const sessionRes = await fetch(sessionUrl, { headers: adminHeaders(serviceRoleKey) });
    const sessionRows = sessionRes.ok ? await sessionRes.json() : [];
    if (!Array.isArray(sessionRows) || sessionRows.length === 0) {
      return reply(409, { error: "A verified audio call session is required before summarizing." });
    }

    // Decrypt first. Missing envelopes, invalid scopes and empty transcripts
    // must not consume the user's summary allowance.
    let segments: TranscriptSegmentRow[];
    try {
      segments = await loadAndDecryptConversationSegments(
        doctorUrl,
        serviceRoleKey,
        consultationId,
        token,
        participant.role,
        String(consultation.patient_id),
      );
    } catch (err) {
      console.error("Transcript segment unwrap failed", err instanceof Error ? err.name : "UnknownError");
      return reply(502, { error: "The encrypted transcript could not be prepared for summarization." });
    }
    if (segments.length === 0) {
      return reply(200, { ok: true, summary: null, reason: "No verified transcript segments are available." });
    }

    const actorId = participant.id;
    const quotaReservationId = crypto.randomUUID();
    let quotaAllowed = false;
    try {
      const quotaRes = await fetch(`${doctorUrl}/rest/v1/rpc/consume_consultation_transcript_quota`, {
        method: "POST",
        headers: adminHeaders(serviceRoleKey),
        body: JSON.stringify({
          p_consultation_id: consultationId,
          p_user_id: actorId,
          p_action: "summarize",
          p_reservation_id: quotaReservationId,
        }),
      });
      if (!quotaRes.ok) {
        console.error("Transcript summary quota check failed", quotaRes.status);
        return reply(503, { error: "Summary generation is temporarily unavailable." });
      }
      quotaAllowed = (await quotaRes.json()) === true;
    } catch {
      return reply(503, { error: "Summary generation is temporarily unavailable." });
    }
    if (!quotaAllowed) {
      return reply(429, { error: "Summary limit reached. Try again later." });
    }

    try {
      const summary = await generateConversationSummary(
        doctorUrl,
        serviceRoleKey,
        consultationId,
        token,
        participant.role,
        String(consultation.patient_id),
        segments,
      );
      return reply(200, { ok: true, summary });
    } catch (err) {
      console.error("Consultation summary failed", err instanceof Error ? err.name : "UnknownError");
      try {
        const releaseRes = await fetch(`${doctorUrl}/rest/v1/rpc/release_consultation_transcript_quota`, {
          method: "POST",
          headers: adminHeaders(serviceRoleKey),
          body: JSON.stringify({ p_reservation_id: quotaReservationId }),
          signal: AbortSignal.timeout(5000),
        });
        if (!releaseRes.ok) console.error("Transcript summary quota reservation could not be released", releaseRes.status);
      } catch {
        console.error("Transcript summary quota release request failed.");
      }
      return reply(502, { error: "The consultation summary could not be generated." });
    }
  }

  if (action === "ingest-text") {
    return reply(403, { error: "Client-submitted transcript text is disabled. Live transcripts must come from a verified audio call." });
  }
  if (action !== "transcribe-chunk") {
    return reply(400, { error: "Unsupported transcript action." });
  }
  if (isInternal || !participant) {
    return reply(403, { error: "A patient or doctor session is required for live transcription." });
  }
  if (consultation.status !== "in_progress") {
    return reply(409, { error: "Live transcription is available only during an active consultation call." });
  }

  const callSessionId = typeof input.call_session_id === "string" && /^[0-9a-f-]{36}$/i.test(input.call_session_id)
    ? input.call_session_id
    : "";
  if (!callSessionId) {
    return reply(400, { error: "A verified audio call session ID is required." });
  }

  const sessionUrl = new URL(`${doctorUrl}/rest/v1/audio_call_sessions`);
  sessionUrl.searchParams.set("select", "id,status,started_at,ended_at,last_activity_at");
  sessionUrl.searchParams.set("id", `eq.${callSessionId}`);
  sessionUrl.searchParams.set("consultation_id", `eq.${consultationId}`);
  sessionUrl.searchParams.set("doctor_id", `eq.${consultation.doctor_id}`);
  sessionUrl.searchParams.set("patient_id", `eq.${consultation.patient_id}`);
  sessionUrl.searchParams.set("status", "eq.connected");
  sessionUrl.searchParams.set("ended_at", "is.null");
  sessionUrl.searchParams.set("last_activity_at", `gte.${new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()}`);
  sessionUrl.searchParams.set("limit", "1");
  const sessionRes = await fetch(sessionUrl, { headers: adminHeaders(serviceRoleKey) });
  const sessionRows = sessionRes.ok ? await sessionRes.json() : [];
  if (!Array.isArray(sessionRows) || sessionRows.length === 0) {
    return reply(409, { error: "The audio call session is not active or does not belong to this consultation." });
  }

  const audioBase64 = typeof input.audio_base64 === "string" ? input.audio_base64.trim() : "";
  if (audioBase64.length < 1600 || audioBase64.length > 2_500_000) {
    return reply(200, { configured: true, skipped: true, segment: null });
  }

  const quotaReservationId = crypto.randomUUID();
  let quotaAllowed = false;
  try {
    const quotaRes = await fetch(`${doctorUrl}/rest/v1/rpc/consume_consultation_transcript_quota`, {
      method: "POST",
      headers: adminHeaders(serviceRoleKey),
      body: JSON.stringify({
        p_consultation_id: consultationId,
        p_user_id: participant.id,
        p_action: "transcribe-chunk",
        p_reservation_id: quotaReservationId,
      }),
    });
    if (!quotaRes.ok) {
      console.error("Transcript quota reservation failed", quotaRes.status);
      return reply(503, { error: "Live transcription quota could not be verified. Try again shortly." });
    }
    quotaAllowed = (await quotaRes.json()) === true;
  } catch {
    return reply(503, { error: "Live transcription is temporarily unavailable." });
  }
  if (!quotaAllowed) {
    return reply(429, { error: "Live transcription limit reached for this call. Try again shortly." });
  }

  const releaseQuota = async (): Promise<void> => {
    try {
      const releaseRes = await fetch(`${doctorUrl}/rest/v1/rpc/release_consultation_transcript_quota`, {
        method: "POST",
        headers: adminHeaders(serviceRoleKey),
        body: JSON.stringify({ p_reservation_id: quotaReservationId }),
      });
      if (!releaseRes.ok) {
        console.error("Transcript quota reservation release failed", releaseRes.status);
      }
    } catch (error) {
      console.error("Transcript quota reservation release failed", error instanceof Error ? error.name : "UnknownError");
    }
  };

  const languageMode =
    input.language_mode === "en" || input.language_mode === "bn" || input.language_mode === "hi"
      ? input.language_mode
      : "auto";
  const rawStarted = Number(input.started_at_ms);
  const startedAtMs = Number.isFinite(rawStarted) && rawStarted > 1_600_000_000_000
    ? Math.round(rawStarted)
    : Date.now();

  let speakerName = participant.role === "patient"
    ? (String(consultation.patient_display_name ?? "").trim() || "Patient")
    : "Doctor";
  if (participant.role === "doctor") {
    const dRes = await fetch(
      `${doctorUrl}/rest/v1/doctor_profiles?id=eq.${encodeURIComponent(participant.id)}&select=full_name&limit=1`,
      { headers: adminHeaders(serviceRoleKey) },
    ).catch(() => null);
    if (dRes && dRes.ok) {
      const dRows = await dRes.json();
      speakerName = formatDoctorSpeakerName(dRows?.[0]?.full_name);
    }
  }

  const mimeType = sanitizeAudioMime(input.mime_type);
  let tx: Awaited<ReturnType<typeof transcribeWithGemini>>;
  try {
    tx = await transcribeWithGemini(audioBase64, mimeType, languageMode, participant.role);
  } catch (error) {
    await releaseQuota();
    console.error("Live transcription provider failed", error instanceof Error ? error.name : "UnknownError");
    return reply(503, { error: "Live transcription is temporarily unavailable." });
  }
  if (!tx.spokenText) {
    await releaseQuota();
    return reply(200, {
      configured: tx.configured,
      skipped: true,
      segment: null,
      error_reason: tx.errorReason ?? null,
    });
  }

  const segmentId = crypto.randomUUID();
  const safeSpeakerName = participant.role === "doctor" ? "Doctor" : "Patient";
  const insertRes = await fetch(doctorUrl + "/rest/v1/consultation_transcript_segments", {
    method: "POST",
    headers: {
      ...adminHeaders(serviceRoleKey),
      Prefer: "return=representation",
    },
    body: JSON.stringify({
      id: segmentId,
      consultation_id: consultationId,
      audio_call_session_id: callSessionId,
      speaker_id: participant.id,
      speaker_role: participant.role,
      speaker_name: safeSpeakerName,
      language_mode: languageMode,
      detected_language: tx.detectedLanguage,
      transcript_text: "[encrypted]",
      english_translation: null,
      started_at_ms: startedAtMs,
    }),
  }).catch((error) => {
    console.error("Transcript metadata insert request failed", error instanceof Error ? error.name : "UnknownError");
    return null;
  });
  if (!insertRes?.ok) {
    await fetch(doctorUrl + "/rest/v1/consultation_transcript_segments?id=eq." + encodeURIComponent(segmentId), {
      method: "DELETE",
      headers: adminHeaders(serviceRoleKey),
    }).catch(() => null);
    await releaseQuota();
    console.error("Failed to save transcript metadata", insertRes?.status ?? "NetworkError");
    return reply(502, { error: "Could not save live transcript." });
  }
  const inserted = await insertRes.json().catch(() => null);
  const segment = Array.isArray(inserted) ? inserted[0] : inserted;
  if (!segment?.id || String(segment.id) !== segmentId) {
    await fetch(doctorUrl + "/rest/v1/consultation_transcript_segments?id=eq." + encodeURIComponent(segmentId), {
      method: "DELETE", headers: adminHeaders(serviceRoleKey),
    }).catch(() => null);
    await releaseQuota();
    return reply(502, { error: "Transcript metadata could not be confirmed." });
  }

  try {
    await encryptTranscriptPayload(token, {
      project: "doctor",
      auth_project: participant.role,
      resource_type: "transcript_segment",
      resource_id: segmentId,
      patient_id: String(consultation.patient_id),
      consultation_id: consultationId,
      purpose: "consultation",
    }, {
      speaker_name: speakerName,
      transcript_text: tx.spokenText,
      english_translation: tx.englishTranslation,
    });
  } catch (error) {
    await fetch(doctorUrl + "/rest/v1/consultation_transcript_segments?id=eq." + encodeURIComponent(segmentId), {
      method: "DELETE",
      headers: adminHeaders(serviceRoleKey),
    }).catch(() => null);
    await releaseQuota();
    console.error("Transcript envelope registration failed", error instanceof Error ? error.name : "UnknownError");
    return reply(503, { error: "Secure transcript storage is temporarily unavailable." });
  }

  return reply(201, {
    configured: tx.configured,
    segment: {
      ...segment,
      speaker_name: speakerName,
      transcript_text: tx.spokenText,
      english_translation: tx.englishTranslation,
    },
  });
});
