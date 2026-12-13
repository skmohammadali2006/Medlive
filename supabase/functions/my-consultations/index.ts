import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const MEDLIVE_URL = "https://psfbuzkgbvusqmiogrmt.supabase.co";
const MEDLIVE_PUBLISHABLE_KEY = "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const DOCTOR_PUBLISHABLE_KEY = "sb_publishable_1ziIYspoY0SIm44ka4MkEw_7XcrRh-J";
const MEDICAL_KEY_BROKER_URL = (() => {
  let url = (Deno.env.get("MEDLIVE_KEY_BROKER_URL") ?? "").trim();
  while (url.endsWith("/")) url = url.slice(0, -1);
  return url;
})();

function serverSideDecryptionAllowed(): boolean {
  const rawDeadline = (Deno.env.get("MEDLIVE_ALLOW_SERVER_SIDE_DECRYPTION_UNTIL") ?? "").trim();
  if (!rawDeadline) return false;
  const deadline = Date.parse(rawDeadline);
  return Number.isFinite(deadline) && deadline > Date.now();
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

async function decryptApprovedClinicalNote(
  note: Record<string, unknown>,
  patientId: string,
  consultationId: string,
  accessToken: string,
): Promise<Record<string, unknown>> {
  if (!MEDICAL_KEY_BROKER_URL) {
    const hasLegacyText = ["subjective", "objective", "assessment", "plan"]
      .some((key) => typeof note[key] === "string" && String(note[key]).length > 0);
    if (hasLegacyText) return note;
    throw new Error("Secure clinical-note access is not configured.");
  }

  const response = await fetch(`${MEDICAL_KEY_BROKER_URL}/v1/data-keys/unwrap`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      project: "doctor",
      auth_project: "patient",
      resource_type: "clinical_note",
      resource_id: String(note.id),
      patient_id: patientId,
      consultation_id: consultationId,
      purpose: "consultation",
    }),
    signal: AbortSignal.timeout(10_000),
  });

  const payload = await response.json().catch(() => ({})) as {
    error?: string;
    plaintext_key_b64?: string;
    algorithm?: string;
    envelope_version?: number;
    nonce_b64?: string;
    ciphertext_b64?: string | null;
  };

  if (!response.ok) {
    if (response.status === 404 && (payload.error ?? "").includes("Encrypted key envelope was not found")) {
      return note;
    }
    throw new Error(payload.error ?? "The secure note service could not authorize this record.");
  }
  if (
    payload.algorithm !== "AES-256-GCM" ||
    payload.envelope_version !== 1 ||
    !payload.plaintext_key_b64 ||
    !payload.nonce_b64 ||
    !payload.ciphertext_b64
  ) {
    throw new Error("The encrypted clinical note envelope is incomplete.");
  }

  const rawKey = decodeBase64(payload.plaintext_key_b64);
  if (rawKey.length !== 32) throw new Error("The clinical note data key has an invalid size.");
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "raw",
      toArrayBuffer(rawKey),
      "AES-GCM",
      false,
      ["decrypt"],
    );
  } finally {
    rawKey.fill(0);
  }

  const additionalData = toArrayBuffer(
    new TextEncoder().encode(
      `medlive:v1:doctor:clinical_note:${String(note.id)}`,
    ),
  );
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(decodeBase64(payload.nonce_b64)),
      additionalData,
      tagLength: 128,
    },
    key,
    toArrayBuffer(decodeBase64(payload.ciphertext_b64)),
  );

  const clear = JSON.parse(new TextDecoder().decode(plaintext)) as Record<string, unknown>;
  return {
    ...note,
    subjective: typeof clear.subjective === "string" ? clear.subjective : null,
    objective: typeof clear.objective === "string" ? clear.objective : null,
    assessment: typeof clear.assessment === "string" ? clear.assessment : null,
    plan: typeof clear.plan === "string" ? clear.plan : null,
  };
}
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-medlive-local-decryption",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Content-Type": "application/json",
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: cors });
}

function adminHeaders(serviceRoleKey: string) {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "GET") return reply(405, { error: "Method not allowed" });
  const authorization = req.headers.get("Authorization") ?? "";
  // New native clients opt in to device-side decryption. Older clients retain the
  // compatibility path while the application rollout is in progress.
  const localDecryptRequested = req.headers.get("x-medlive-local-decryption") === "v1";
  const accessToken = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!accessToken || accessToken === authorization) return reply(401, { error: "A Medlive patient session is required." });

  const authResponse = await fetch(`${MEDLIVE_URL}/auth/v1/user`, {
    headers: { apikey: MEDLIVE_PUBLISHABLE_KEY, Authorization: `Bearer ${accessToken}` },
  });
  if (!authResponse.ok) return reply(401, { error: "Patient session is invalid or expired." });
  const user = await authResponse.json();
  if (!user?.id) return reply(401, { error: "Patient identity could not be verified." });

  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceRoleKey) return reply(503, { error: "Consultation service is not configured." });

  const reqUrl = new URL(req.url);
  const consultationId = (reqUrl.searchParams.get("consultation_id") ?? "").trim();

  if (consultationId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(consultationId)) {
      return reply(400, { error: "Valid consultation_id is required." });
    }
    const headers = adminHeaders(serviceRoleKey);
    const reqLookup = await fetch(
      `${doctorUrl}/rest/v1/consultation_requests?id=eq.${encodeURIComponent(consultationId)}&patient_id=eq.${encodeURIComponent(String(user.id))}&select=id,doctor_id,specialty,request_type,status,payment_status,symptoms_summary,patient_price_paise,doctor_entitlement_paise,platform_fee_paise,offer_attempt_count,offer_expires_at,created_at,accepted_at,completed_at&limit=1`,
      { headers },
    );
    if (!reqLookup.ok) return reply(502, { error: "Consultation details are temporarily unavailable." });
    const reqRows = await reqLookup.json();
    const consultation = Array.isArray(reqRows) ? reqRows[0] : null;
    if (!consultation) return reply(404, { error: "Consultation not found for this account." });

    const doctorId = consultation.doctor_id ? String(consultation.doctor_id) : "";
    const cid = encodeURIComponent(consultationId);

    const [docRes, noteRes, rxRes, msgRes, txRes, txSumRes] = await Promise.all([
      doctorId
        ? fetch(
            `${doctorUrl}/rest/v1/doctor_profiles?id=eq.${encodeURIComponent(doctorId)}&select=id,full_name,years_experience,registration_number,registration_council&limit=1`,
            { headers },
          ).catch(() => null)
        : Promise.resolve(null),
      fetch(
        `${doctorUrl}/rest/v1/clinical_notes?consultation_id=eq.${cid}&approved_at=not.is.null&select=id,subjective,objective,assessment,plan,approved_at,created_at,updated_at&order=approved_at.desc,created_at.desc&limit=1`,
        { headers },
      ).catch(() => null),
      fetch(
        `${doctorUrl}/rest/v1/prescriptions?consultation_id=eq.${cid}&status=eq.signed&select=id,consultation_id,diagnosis,medicines,instructions,follow_up_on,status,signed_at,created_at,pdf_storage_path,pdf_sha256&order=signed_at.desc,created_at.desc&limit=10`,
        { headers },
      ).catch(() => null),
      fetch(
        `${doctorUrl}/functions/v1/consultation-chat?consultation_id=${cid}`,
        {
          headers: {
            apikey: DOCTOR_PUBLISHABLE_KEY,
            Authorization: `Bearer ${accessToken}`,
          },
        },
      ).catch(() => null),
      fetch(
        `${doctorUrl}/rest/v1/consultation_transcript_segments?consultation_id=eq.${cid}&select=id,seq,speaker_role,speaker_name,language_mode,detected_language,transcript_text,english_translation,started_at_ms,created_at&order=started_at_ms.asc,seq.asc&limit=500`,
        { headers },
      ).catch(() => null),
      fetch(
        `${doctorUrl}/rest/v1/consultation_transcript_summaries?consultation_id=eq.${cid}&select=consultation_id,chief_complaint,summary_text,key_points,languages_used,segment_count,updated_at&limit=1`,
        { headers },
      ).catch(() => null),
    ]);

    const docRows = docRes && docRes.ok ? await docRes.json() : [];
    const noteRows = noteRes && noteRes.ok ? await noteRes.json() : [];
    let clinicalNote = Array.isArray(noteRows) ? (noteRows[0] ?? null) : null;
    const clinicalNoteHasLegacyPlaintext = Boolean(clinicalNote && [
      "subjective", "objective", "assessment", "plan",
    ].some((field) => typeof (clinicalNote as Record<string, unknown>)[field] === "string" &&
      String((clinicalNote as Record<string, unknown>)[field]).trim().length > 0));
    const clinicalNoteEncrypted = Boolean(clinicalNote && !clinicalNoteHasLegacyPlaintext);

    let requiresLocalDecryption = false;
    if (clinicalNote && clinicalNoteEncrypted && !localDecryptRequested) {
      if (!serverSideDecryptionAllowed()) {
        // Preserve the consultation, prescriptions, chat and transcript for
        // older clients. Never send an encrypted shell as if it were plaintext.
        requiresLocalDecryption = true;
        clinicalNote = null;
      } else {
        try {
          // Temporary compatibility only. Set an explicit UTC ISO-8601 deadline
          // for a controlled rollout, then remove the secret to disable fallback.
          clinicalNote = await decryptApprovedClinicalNote(
            clinicalNote as Record<string, unknown>,
            String(user.id),
            consultationId,
            accessToken,
          );
        } catch {
          return reply(503, { error: "The approved clinical note is temporarily unavailable through the secure record service." });
        }
      }
    }
    const prescriptions = rxRes && rxRes.ok ? await rxRes.json() : [];
    const chatPayload = msgRes && msgRes.ok ? await msgRes.json().catch(() => null) : null;
    const messages = Array.isArray(chatPayload?.messages) ? chatPayload.messages : [];
    const transcriptSegments = txRes && txRes.ok ? await txRes.json() : [];
    const txSummaryRows = txSumRes && txSumRes.ok ? await txSumRes.json() : [];
    const patientSafePrescriptions = Array.isArray(prescriptions)
      ? prescriptions.map((row: Record<string, unknown>) => {
          const { pdf_storage_path: privateStorageKey, ...safeRow } = row;
          return {
            ...safeRow,
            has_pdf: typeof privateStorageKey === "string" && privateStorageKey.trim().length > 0,
            encrypted: row.diagnosis === "[encrypted]",
          };
        })
      : [];

    return reply(200, {
      consultation,
      doctor: Array.isArray(docRows) ? (docRows[0] ?? null) : null,
      clinical_note: clinicalNote,
      clinical_note_encrypted: clinicalNoteEncrypted,
      requires_local_decryption: requiresLocalDecryption,
      prescriptions: patientSafePrescriptions,
      messages: Array.isArray(messages) ? messages : [],
      transcript_segments: Array.isArray(transcriptSegments) ? transcriptSegments : [],
      transcript_summary: Array.isArray(txSummaryRows) ? (txSummaryRows[0] ?? null) : null,
    });
  }

  const url = new URL(`${doctorUrl}/rest/v1/consultation_requests`);
  url.searchParams.set("select", "id,doctor_id,specialty,request_type,status,payment_status,symptoms_summary,patient_price_paise,doctor_entitlement_paise,platform_fee_paise,offer_attempt_count,offer_expires_at,created_at,accepted_at,completed_at");
  url.searchParams.set("patient_id", `eq.${user.id}`);
  url.searchParams.set("order", "created_at.desc");
  url.searchParams.set("limit", "50");
  const [response, walletRes] = await Promise.all([
    fetch(url, {
      headers: adminHeaders(serviceRoleKey),
    }),
    fetch(`${doctorUrl}/rest/v1/rpc/get_patient_wallet_summary`, {
      method: "POST",
      headers: {
        ...adminHeaders(serviceRoleKey),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_patient_id: String(user.id) }),
    }).catch(() => null),
  ]);
  if (!response.ok) return reply(502, { error: "Consultation history is temporarily unavailable." });
  let walletBalancePaise: number | null = null;
  if (walletRes && walletRes.ok) {
    const walletRows = await walletRes.json();
    const row = Array.isArray(walletRows) ? walletRows[0] : walletRows;
    if (row && row.balance_paise != null) walletBalancePaise = Number(row.balance_paise);
  }
  return reply(200, { consultations: await response.json(), wallet_balance_paise: walletBalancePaise });
});
