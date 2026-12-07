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
      ? "Output spoken_text in natural Bengali script (বাংলা) and also give a concise English translation in english_translation."
      : languageMode === "hi"
        ? "Output spoken_text in natural Hindi Devanagari script (हिन्दी) and also give a concise English translation in english_translation."
        : languageMode === "en"
          ? "Output spoken_text in clear medical English (translate neatly to English if spoken in Bengali or Hindi). Set english_translation to null."
          : "Detect whether the speaker used English ('en'), Bengali ('bn'), or Hindi ('hi'). Transcribe spoken_text faithfully in its native script (English / বাংলা / हिन्दी). If 'bn' or 'hi', also provide a concise English translation in english_translation; if 'en', set english_translation to null.";

  const prompt = [
    `You are transcribing a short real-time speech clip from a telehealth ${speakerRole} in India.`,
    modeInstruction,
    "Rules:",
    "- Ignore silence, background noise, coughs, or static without inventing words. If there is no clear speech, return {\"spoken_text\":\"\",\"detected_language\":\"en\",\"english_translation\":null}.",
    "- Preserve medical terms, symptoms, dosages, and numbers accurately.",
    "- Return strict JSON matching: {\"spoken_text\": string, \"detected_language\": \"en\"|\"bn\"|\"hi\", \"english_translation\": string|null}.",
  ].join("\n");

  const model = Deno.env.get("GEMINI_TRANSCRIBE_MODEL")?.trim() || "gemini-2.5-flash";
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const callGemini = async (includeThinkingBudget: boolean) => {
    const generationConfig: Record<string, unknown> = {
      temperature: 0.1,
      responseMimeType: "application/json",
    };
    if (includeThinkingBudget) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    return await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              { text: prompt },
              { inlineData: { mimeType, data: audioBase64 } },
            ],
          },
        ],
        generationConfig,
      }),
      signal: AbortSignal.timeout(25000),
    });
  };

  let res = await callGemini(true);
  if (res.status === 400) {
    const firstErr = await res.text().catch(() => "");
    if (/thinking/i.test(firstErr)) {
      res = await callGemini(false);
    } else {
      console.error("Gemini transcribe error:", res.status, firstErr.slice(0, 240));
      let detail = firstErr.slice(0, 120);
      try {
        const parsedErr = JSON.parse(firstErr);
        detail = String(parsedErr?.error?.message ?? detail).slice(0, 120);
      } catch {}
      return {
        configured: true,
        spokenText: "",
        detectedLanguage: "en",
        englishTranslation: null,
        errorReason: `Gemini ${res.status}${detail ? `: ${detail}` : ""}`,
      };
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.error("Gemini transcribe error:", res.status, errText.slice(0, 240));
    let detail = errText.slice(0, 120);
    try {
      const parsedErr = JSON.parse(errText);
      detail = String(parsedErr?.error?.message ?? detail).slice(0, 120);
    } catch {}
    return {
      configured: true,
      spokenText: "",
      detectedLanguage: "en",
      englishTranslation: null,
      errorReason: `Gemini ${res.status}${detail ? `: ${detail}` : ""}`,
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
    if (!spoken || /^\[(silence|noise|inaudible|music).*\]$/i.test(spoken)) {
      return { configured: true, spokenText: "", detectedLanguage: "en", englishTranslation: null };
    }
    const lang = normalizeLanguageCode(parsed.detected_language ?? (languageMode === "auto" ? "en" : languageMode));
    const trans = parsed.english_translation ? String(parsed.english_translation).trim() : null;
    return {
      configured: true,
      spokenText: spoken.slice(0, 3900),
      detectedLanguage: lang,
      englishTranslation: lang === "en" ? null : (trans && trans !== spoken ? trans.slice(0, 3900) : null),
    };
  } catch {
    if (/^\[(silence|noise|inaudible|music).*\]$/i.test(stripped)) {
      return { configured: true, spokenText: "", detectedLanguage: "en", englishTranslation: null };
    }
    const textFieldMatch = stripped.match(/"spoken_text"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    const extracted = textFieldMatch
      ? textFieldMatch[1].replace(/\\"/g, "\"").replace(/\\n/g, " ").trim()
      : (stripped.startsWith("{") ? "" : stripped);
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
) {
  const segUrl = new URL(`${doctorUrl}/rest/v1/consultation_transcript_segments`);
  segUrl.searchParams.set(
    "select",
    "id,seq,speaker_role,speaker_name,language_mode,detected_language,transcript_text,english_translation,started_at_ms,created_at",
  );
  segUrl.searchParams.set("consultation_id", `eq.${consultationId}`);
  segUrl.searchParams.set("order", "started_at_ms.asc,seq.asc");
  segUrl.searchParams.set("limit", "500");

  const [segRes, noteRes, rxRes] = await Promise.all([
    fetch(segUrl, { headers: adminHeaders(serviceRoleKey) }),
    fetch(
      `${doctorUrl}/rest/v1/clinical_notes?consultation_id=eq.${encodeURIComponent(consultationId)}&select=subjective,assessment,plan&limit=1`,
      { headers: adminHeaders(serviceRoleKey) },
    ).catch(() => null),
    fetch(
      `${doctorUrl}/rest/v1/prescriptions?consultation_id=eq.${encodeURIComponent(consultationId)}&select=diagnosis,medicines,instructions,follow_up_on,status&order=created_at.desc&limit=1`,
      { headers: adminHeaders(serviceRoleKey) },
    ).catch(() => null),
  ]);

  if (!segRes.ok) {
    throw new Error("Could not read consultation transcript segments.");
  }
  const segments = (await segRes.json()) as TranscriptSegmentRow[];
  if (!Array.isArray(segments) || segments.length === 0) {
    return null;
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

  const noteRows = noteRes && noteRes.ok ? await noteRes.json() : [];
  const rxRows = rxRes && rxRes.ok ? await rxRes.json() : [];
  const note = Array.isArray(noteRows) ? noteRows[0] : null;
  const rx = Array.isArray(rxRows) ? rxRows[0] : null;

  let chiefComplaint = note?.subjective ? String(note.subjective).slice(0, 240) : "";
  let summaryText = "";
  let keyPoints: string[] = [];
  let generatedBy = "structured-digest";

  const apiKey = Deno.env.get("GEMINI_API_KEY")?.trim();
  if (apiKey) {
    try {
      const model = Deno.env.get("GEMINI_TRANSCRIBE_MODEL")?.trim() || "gemini-2.5-flash";
      const prompt = [
        "Summarize this telehealth consultation conversation between the Doctor and Patient for clinical documentation & admin audit.",
        "Dialogue:",
        dialogue.slice(0, 24000),
        rx ? `Prescription context: ${JSON.stringify(rx).slice(0, 1200)}` : "",
        note ? `SOAP context: ${JSON.stringify(note).slice(0, 1200)}` : "",
        "Return strict JSON matching: {\"chief_complaint\": string, \"summary_text\": string, \"key_points\": string[] }.",
        "Keep summary_text clear (2-4 concise sentences) and key_points (3-6 factual bullets covering symptoms, assessment, advice, and prescribed treatment).",
      ].filter(Boolean).join("\n\n");

      const gemRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.2, responseMimeType: "application/json" },
          }),
          signal: AbortSignal.timeout(15000),
        },
      );
      if (gemRes.ok) {
        const gemJson = await gemRes.json();
        const raw = gemJson?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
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
      }
    } catch (err) {
      console.error("Gemini summary fallback triggered:", err);
    }
  }

  if (!summaryText) {
    const patientLines = segments.filter((s) => s.speaker_role === "patient").map((s) => s.english_translation || s.transcript_text);
    const doctorLines = segments.filter((s) => s.speaker_role === "doctor").map((s) => s.english_translation || s.transcript_text);
    if (!chiefComplaint) {
      chiefComplaint = patientLines[0]?.slice(0, 180) || "General teleconsultation";
    }
    summaryText = [
      `Discussion included ${segments.length} transcribed turns (${patientLines.length} patient, ${doctorLines.length} doctor).`,
      patientLines[0] ? `Patient reported: ${patientLines[0].slice(0, 220)}.` : "",
      doctorLines[doctorLines.length - 1] ? `Clinician guidance: ${doctorLines[doctorLines.length - 1].slice(0, 220)}.` : "",
      rx?.diagnosis ? `Recorded diagnosis: ${String(rx.diagnosis)}.` : "",
    ].filter(Boolean).join(" ");
    keyPoints = [
      ...patientLines.slice(0, 2).map((line) => `Patient: ${line.slice(0, 160)}`),
      ...doctorLines.slice(-2).map((line) => `Doctor: ${line.slice(0, 160)}`),
    ];
  }

  const upsertUrl = new URL(`${doctorUrl}/rest/v1/consultation_transcript_summaries`);
  upsertUrl.searchParams.set("on_conflict", "consultation_id");
  const upsertRes = await fetch(upsertUrl, {
    method: "POST",
    headers: {
      ...adminHeaders(serviceRoleKey),
      Prefer: "resolution=merge-duplicates,return=representation",
    },
    body: JSON.stringify({
      consultation_id: consultationId,
      chief_complaint: chiefComplaint || null,
      summary_text: summaryText,
      key_points: keyPoints,
      languages_used: languagesUsed,
      segment_count: segments.length,
      generated_by: generatedBy,
      updated_at: new Date().toISOString(),
    }),
  });
  if (!upsertRes.ok) {
    const detail = await upsertRes.text().catch(() => "");
    throw new Error(`Could not save transcript summary: ${detail.slice(0, 200)}`);
  }
  const savedRows = await upsertRes.json();
  return Array.isArray(savedRows) ? savedRows[0] : savedRows;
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

  if (action === "summarize" && isInternal) {
    try {
      const summary = await generateConversationSummary(doctorUrl, serviceRoleKey, consultationId);
      return reply(200, { ok: true, summary });
    } catch (err) {
      return reply(502, { error: err instanceof Error ? err.message : "Could not generate summary." });
    }
  }

  if (!token) return reply(401, { error: "A Medlive patient or doctor session is required." });
  const participant = await resolveParticipant(token, doctorUrl);
  if (!participant) return reply(401, { error: "Your session is invalid or expired." });

  const cRes = await fetch(
    `${doctorUrl}/rest/v1/consultation_requests?id=eq.${encodeURIComponent(consultationId)}&select=id,patient_id,doctor_id,patient_display_name,status&limit=1`,
    { headers: adminHeaders(serviceRoleKey) },
  );
  const cRows = cRes.ok ? await cRes.json() : [];
  const consultation = cRows?.[0];
  if (!consultation) return reply(404, { error: "Consultation not found." });
  const isMember =
    (participant.role === "patient" && consultation.patient_id === participant.id) ||
    (participant.role === "doctor" && consultation.doctor_id === participant.id);
  if (!isMember) return reply(403, { error: "You are not a participant in this consultation." });

  if (action === "summarize") {
    try {
      const summary = await generateConversationSummary(doctorUrl, serviceRoleKey, consultationId);
      return reply(200, { ok: true, summary });
    } catch (err) {
      return reply(502, { error: err instanceof Error ? err.message : "Could not generate summary." });
    }
  }

  if (action === "transcribe-chunk" || action === "ingest-text") {
    if (!["in_progress", "accepted", "completed", "active"].includes(String(consultation.status))) {
      return reply(409, { error: "Live transcription is only active for started consultations." });
    }

    const languageMode =
      input.language_mode === "en" || input.language_mode === "bn" || input.language_mode === "hi"
        ? input.language_mode
        : "auto";
    const callSessionId = typeof input.call_session_id === "string" && /^[0-9a-f-]{36}$/i.test(input.call_session_id)
      ? input.call_session_id
      : null;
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

    let spokenText = "";
    let detectedLanguage: "en" | "bn" | "hi" = languageMode === "auto" ? "en" : languageMode;
    let englishTranslation: string | null = null;
    let configured = true;
    let errorReason: string | undefined;

    if (action === "ingest-text") {
      spokenText = typeof input.text === "string" ? input.text.trim().slice(0, 3900) : "";
      if (!spokenText) return reply(200, { skipped: true, segment: null });
    } else {
      const audioBase64 = typeof input.audio_base64 === "string" ? input.audio_base64.trim() : "";
      if (audioBase64.length < 100 || audioBase64.length > 2_500_000) {
        return reply(200, { skipped: true, segment: null });
      }
      const mimeType = sanitizeAudioMime(input.mime_type);
      const tx = await transcribeWithGemini(audioBase64, mimeType, languageMode, participant.role);
      configured = tx.configured;
      spokenText = tx.spokenText;
      detectedLanguage = tx.detectedLanguage;
      englishTranslation = tx.englishTranslation;
      errorReason = tx.errorReason;
      if (!spokenText) {
        return reply(200, { configured, skipped: true, segment: null, error_reason: errorReason ?? null });
      }
    }

    const insertRes = await fetch(`${doctorUrl}/rest/v1/consultation_transcript_segments`, {
      method: "POST",
      headers: {
        ...adminHeaders(serviceRoleKey),
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        consultation_id: consultationId,
        audio_call_session_id: callSessionId,
        speaker_id: participant.id,
        speaker_role: participant.role,
        speaker_name: speakerName,
        language_mode: languageMode,
        detected_language: detectedLanguage,
        transcript_text: spokenText,
        english_translation: englishTranslation,
        started_at_ms: startedAtMs,
      }),
    });
    if (!insertRes.ok) {
      const detail = await insertRes.text().catch(() => "");
      console.error("Failed to save transcript segment:", detail.slice(0, 220));
      return reply(502, { error: "Could not save live transcript." });
    }
    const inserted = await insertRes.json();
    const segment = Array.isArray(inserted) ? inserted[0] : inserted;
    return reply(201, { configured, segment });
  }

  return reply(400, { error: "Unsupported transcript action." });
});
