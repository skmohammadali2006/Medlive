import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const PATIENT_URL = "https://psfbuzkgbvusqmiogrmt.supabase.co";
const PATIENT_PUBLISHABLE_KEY = "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const DOCTOR_PUBLISHABLE_KEY = "sb_publishable_1ziIYspoY0SIm44ka4MkEw_7XcrRh-J";
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-consultation-id, x-file-name",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: cors });
}

function fileNameSafe(value: string) {
  const base = value.split(/[\\/]/).pop() ?? "attachment";
  const clean = base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  return clean || "attachment";
}

async function readBodyWithLimit(req: Request, limit: number): Promise<Uint8Array | null> {
  const declaredLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > limit) return null;
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function validSignature(mimeType: string, bytes: Uint8Array) {
  if (mimeType === "application/pdf") {
    return bytes.length >= 5 && new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-";
  }
  if (mimeType === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === "image/png") {
    return bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  return false;
}

async function resolveParticipant(token: string, doctorUrl: string) {
  const patientResponse = await fetch(`${PATIENT_URL}/auth/v1/user`, {
    headers: { apikey: PATIENT_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
  });
  if (patientResponse.ok) {
    const patient = await patientResponse.json();
    if (patient?.id) return { id: String(patient.id), role: "patient" as const };
  }
  const doctorResponse = await fetch(`${doctorUrl}/auth/v1/user`, {
    headers: { apikey: DOCTOR_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
  });
  if (doctorResponse.ok) {
    const doctor = await doctorResponse.json();
    if (doctor?.id) return { id: String(doctor.id), role: "doctor" as const };
  }
  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed" });
  if (Deno.env.get("MEDLIVE_REQUIRE_MEDICAL_ENCRYPTION") === "true") {
    return reply(410, { error: "Plaintext consultation attachments are retired. Use the secure R2 attachment flow." });
  }

  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token || token === authorization) return reply(401, { error: "A Medlive patient or doctor session is required." });

  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceRoleKey) return reply(503, { error: "Attachment service is not configured." });

  const participant = await resolveParticipant(token, doctorUrl);
  if (!participant) return reply(401, { error: "Your session is invalid or expired." });

  const consultationId = req.headers.get("x-consultation-id") ?? "";
  const fileName = fileNameSafe(req.headers.get("x-file-name") ?? "attachment");
  const mimeType = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!/^[0-9a-f-]{36}$/i.test(consultationId)) return reply(400, { error: "A valid consultation ID is required." });
  if (!["application/pdf", "image/jpeg", "image/png"].includes(mimeType)) {
    return reply(400, { error: "Only PDF, JPEG and PNG attachments are accepted." });
  }

  const consultationUrl = new URL(`${doctorUrl}/rest/v1/consultation_requests`);
  consultationUrl.searchParams.set("select", "id,patient_id,doctor_id,status");
  consultationUrl.searchParams.set("id", `eq.${consultationId}`);
  const consultationResponse = await fetch(consultationUrl, {
    headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
  });
  if (!consultationResponse.ok) return reply(502, { error: "Consultation details are temporarily unavailable." });
  const consultations = await consultationResponse.json();
  const consultation = consultations?.[0];
  if (!consultation) return reply(404, { error: "Consultation not found." });

  const isPatient = participant.role === "patient" && consultation.patient_id === participant.id;
  const isDoctor = participant.role === "doctor" && consultation.doctor_id === participant.id;
  if (!isPatient && !isDoctor) return reply(403, { error: "You are not a participant in this consultation." });
  if (consultation.status !== "in_progress") return reply(409, { error: "Attachments are only available during an active consultation." });

  const bytes = await readBodyWithLimit(req, MAX_FILE_BYTES);
  if (!bytes) return reply(413, { error: "Attachments must be smaller than 15 MB." });
  if (bytes.length === 0) return reply(400, { error: "The attachment file is empty." });
  if (!validSignature(mimeType, bytes)) return reply(415, { error: "The file contents do not match the selected type." });

  const objectPath = `${consultationId}/${participant.id}/${Date.now()}-${fileName}`;
  const uploadResponse = await fetch(`${doctorUrl}/storage/v1/object/consultation-attachments/${objectPath}`, {
    method: "POST",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": mimeType,
      "x-upsert": "false",
      "cache-control": "max-age=0",
    },
    body: toArrayBuffer(bytes),
  });
  if (!uploadResponse.ok) return reply(502, { error: "The attachment could not be uploaded." });

  const messageType = mimeType.startsWith("image/") ? "image" : "document";
  const insertResponse = await fetch(`${doctorUrl}/rest/v1/consultation_messages`, {
    method: "POST",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify({
      consultation_id: consultationId,
      sender_id: participant.id,
      message_type: messageType,
      body: fileName,
      storage_path: objectPath,
    }),
  });
  if (!insertResponse.ok) {
    await fetch(`${doctorUrl}/storage/v1/object/consultation-attachments`, {
      method: "DELETE",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prefixes: [objectPath] }),
    });
    return reply(502, { error: "The attachment message could not be saved." });
  }

  const inserted = await insertResponse.json();
  const message = Array.isArray(inserted) ? inserted[0] : inserted;
  try {
    const recipientIsDoctor = participant.role === "patient";
    const recipientId = recipientIsDoctor ? consultation.doctor_id : consultation.patient_id;
    if (recipientId) {
      await fetch(`${doctorUrl}/functions/v1/push-tokens`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": serviceRoleKey,
          "Authorization": `Bearer ${serviceRoleKey}`,
          "x-medlive-internal-key": serviceRoleKey,
        },
        body: JSON.stringify({
          action: "dispatch",
          app_target: recipientIsDoctor ? "medlive_doctor" : "medlive_patient",
          user_ids: [String(recipientId)],
          notification_type: "chat_attachment",
          channel: "medlive_updates",
          title: recipientIsDoctor ? "New medical attachment from patient" : "New attachment from your doctor",
          body: `Shared ${fileName}`,
          data: { consultation_id: consultationId, message_id: String(message?.id ?? "") },
        }),
        signal: AbortSignal.timeout(2500),
      });
    }
  } catch (err) {
    console.error("Attachment push dispatch warning:", err);
  }
  const signedResponse = await fetch(`${doctorUrl}/storage/v1/object/sign/consultation-attachments/${objectPath}`, {
    method: "POST",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ expiresIn: 300 }),
  });
  let attachmentUrl: string | null = null;
  if (signedResponse.ok) {
    const signed = await signedResponse.json();
    if (typeof signed?.signedURL === "string") {
      attachmentUrl = signed.signedURL.startsWith("http") ? signed.signedURL : `${doctorUrl}/storage/v1${signed.signedURL}`;
    }
  }
  return reply(201, { message: { ...message, attachment_url: attachmentUrl } });
});
