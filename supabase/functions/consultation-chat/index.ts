import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  GetObjectCommand,
  S3Client,
} from "npm:@aws-sdk/client-s3@3.850.0";
import { getSignedUrl } from "npm:@aws-sdk/s3-request-presigner@3.850.0";

const PATIENT_URL = "https://psfbuzkgbvusqmiogrmt.supabase.co";
const PATIENT_PUBLISHABLE_KEY = "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const DOCTOR_PUBLISHABLE_KEY = "sb_publishable_1ziIYspoY0SIm44ka4MkEw_7XcrRh-J";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json",
};

function getR2() {
  const accountId = Deno.env.get("R2_ACCOUNT_ID");
  const accessKeyId = Deno.env.get("R2_ACCESS_KEY_ID");
  const secretAccessKey = Deno.env.get("R2_SECRET_ACCESS_KEY");
  const bucket = Deno.env.get("R2_BUCKET_NAME") || "medlive-private-files";
  if (!accountId || !accessKeyId || !secretAccessKey) return null;
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey },
  });
  return { client, bucket };
}

async function signR2Object(key: string) {
  const r2 = getR2();
  if (!r2) return null;
  return await getSignedUrl(
    r2.client,
    new GetObjectCommand({
      Bucket: r2.bucket,
      Key: key,
      ResponseCacheControl: "private, no-store",
    }),
    { expiresIn: 300 },
  );
}

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: cors });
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
  if (req.method !== "GET" && req.method !== "POST") return reply(405, { error: "Method not allowed" });

  const authorization = req.headers.get("Authorization") ?? "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token || token === authorization) return reply(401, { error: "A Medlive patient or doctor session is required." });

  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceRoleKey) return reply(503, { error: "Consultation chat is not configured." });

  const participant = await resolveParticipant(token, doctorUrl);
  if (!participant) return reply(401, { error: "Your session is invalid or expired." });

  let consultationId = "";
  let messageBody = "";
  let rollbackMessageId = "";
  let rollbackEncryptedMessage = false;
  let notifyEncryptedMessage = false;
  let notifyMessageId = "";
  let input: Record<string, unknown> = {};
  if (req.method === "GET") {
    consultationId = new URL(req.url).searchParams.get("consultation_id") ?? "";
  } else {
    try { input = await req.json(); } catch { return reply(400, { error: "Invalid message request." }); }
    consultationId = typeof input.consultation_id === "string" ? input.consultation_id : "";
    rollbackEncryptedMessage = input.action === "rollback_encrypted_message";
    notifyEncryptedMessage = input.action === "notify_encrypted_message";
    if (rollbackEncryptedMessage) {
      rollbackMessageId = typeof input.message_id === "string" ? input.message_id.trim() : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rollbackMessageId)) {
        return reply(400, { error: "A valid message ID is required for secure message rollback." });
      }
    } else if (notifyEncryptedMessage) {
      notifyMessageId = typeof input.message_id === "string" ? input.message_id.trim() : "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(notifyMessageId)) {
        return reply(400, { error: "A valid message ID is required for secure message notification." });
      }
    } else {
      const requireEncryptedWrites = Deno.env.get("MEDLIVE_REQUIRE_MEDICAL_ENCRYPTION") === "true";
      if (requireEncryptedWrites && input.encrypted !== true) {
        return reply(426, { error: "This Medlive version requires encrypted consultation messages. Update the app." });
      }
      const encryptedMessage = input.encrypted === true;
      messageBody = typeof input.body === "string" ? input.body.trim() : "";
      if (encryptedMessage) {
        if (messageBody !== "[encrypted]" || typeof input.resource_id !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.resource_id)) {
          return reply(400, { error: "A valid encrypted message resource is required." });
        }
      } else if (!messageBody || [...messageBody].length > 4000) {
        return reply(400, { error: "Messages must contain 1 to 4,000 characters." });
      }
    }
  }
  if (!/^[0-9a-f-]{36}$/i.test(consultationId)) return reply(400, { error: "A valid consultation ID is required." });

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

  const canReadHistory = req.method === "GET" && (
    consultation.status === "completed" ||
    consultation.status === "in_progress" ||
    consultation.status === "accepted"
  );
  const canSendMessage = req.method === "POST" && consultation.status === "in_progress";
  if (!canReadHistory && !canSendMessage) {
    return reply(409, {
      error: req.method === "GET"
        ? "Consultation chat history is available only for active or completed consultations."
        : "New messages are available only while the consultation is in progress.",
    });
  }

  if (rollbackEncryptedMessage) {
    const existingEnvelopeUrl = new URL(`${doctorUrl}/rest/v1/medical_encryption_envelopes`);
    existingEnvelopeUrl.searchParams.set("select", "id");
    existingEnvelopeUrl.searchParams.set("resource_type", "eq.consultation_message");
    existingEnvelopeUrl.searchParams.set("resource_id", `eq.${rollbackMessageId}`);
    existingEnvelopeUrl.searchParams.set("is_current", "eq.true");
    existingEnvelopeUrl.searchParams.set("limit", "1");
    const envelopeCheck = await fetch(existingEnvelopeUrl, {
      headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
    });
    if (!envelopeCheck.ok) {
      return reply(502, { error: "Could not verify encrypted message state for rollback." });
    }
    const existingEnvelopes = await envelopeCheck.json();
    if (Array.isArray(existingEnvelopes) && existingEnvelopes.length > 0) {
      return reply(409, { error: "Registered encrypted messages cannot be rolled back." });
    }
    const rollbackUrl = new URL(`${doctorUrl}/rest/v1/consultation_messages`);
    rollbackUrl.searchParams.set("id", `eq.${rollbackMessageId}`);
    rollbackUrl.searchParams.set("consultation_id", `eq.${consultationId}`);
    rollbackUrl.searchParams.set("sender_id", `eq.${participant.id}`);
    rollbackUrl.searchParams.set("body", "eq.[encrypted]");
    rollbackUrl.searchParams.set("storage_path", "is.null");
    rollbackUrl.searchParams.set("message_type", "eq.text");
    const rollbackResponse = await fetch(rollbackUrl, {
      method: "DELETE",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        Prefer: "return=minimal",
      },
    });
    if (!rollbackResponse.ok) return reply(502, { error: "The incomplete secure message could not be removed." });
    return reply(200, { rolled_back: true });
  }

  if (notifyEncryptedMessage) {
    const checkMsgUrl = new URL(`${doctorUrl}/rest/v1/consultation_messages`);
    checkMsgUrl.searchParams.set("select", "id");
    checkMsgUrl.searchParams.set("id", `eq.${notifyMessageId}`);
    checkMsgUrl.searchParams.set("consultation_id", `eq.${consultationId}`);
    checkMsgUrl.searchParams.set("sender_id", `eq.${participant.id}`);
    checkMsgUrl.searchParams.set("limit", "1");
    const checkEnvUrl = new URL(`${doctorUrl}/rest/v1/medical_encryption_envelopes`);
    checkEnvUrl.searchParams.set("select", "id");
    checkEnvUrl.searchParams.set("resource_type", "eq.consultation_message");
    checkEnvUrl.searchParams.set("resource_id", `eq.${notifyMessageId}`);
    checkEnvUrl.searchParams.set("consultation_id", `eq.${consultationId}`);
    checkEnvUrl.searchParams.set("is_current", "eq.true");
    checkEnvUrl.searchParams.set("limit", "1");
    const [msgCheckRes, envCheckRes] = await Promise.all([
      fetch(checkMsgUrl, { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }),
      fetch(checkEnvUrl, { headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` } }),
    ]);
    const msgRows = msgCheckRes.ok ? await msgCheckRes.json() : [];
    const envRows = envCheckRes.ok ? await envCheckRes.json() : [];
    if (!Array.isArray(msgRows) || msgRows.length === 0 || !Array.isArray(envRows) || envRows.length === 0) {
      return reply(409, { error: "The encrypted message envelope is not registered yet." });
    }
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
          notification_type: "chat_message",
          channel: "medlive_updates",
          title: recipientIsDoctor ? "New message from patient" : "New message from your doctor",
          body: "New secure consultation message",
          data: { consultation_id: consultationId, message_id: notifyMessageId },
        }),
        signal: AbortSignal.timeout(2500),
      }).catch((err) => console.error("Chat push dispatch warning:", err));
    }
    return reply(200, { notified: true });
  }

  const afterCreatedAt = req.method === "GET"
    ? (new URL(req.url).searchParams.get("after_created_at") ?? "").trim()
    : "";
  const messagesUrl = new URL(`${doctorUrl}/rest/v1/consultation_messages`);
  messagesUrl.searchParams.set("select", "id,consultation_id,sender_id,message_type,body,storage_path,attachment_encrypted,created_at");
  messagesUrl.searchParams.set("consultation_id", `eq.${consultationId}`);
  if (afterCreatedAt && !Number.isNaN(Date.parse(afterCreatedAt))) {
    messagesUrl.searchParams.set("created_at", `gt.${afterCreatedAt}`);
  }
  messagesUrl.searchParams.set("order", "created_at.asc");
  messagesUrl.searchParams.set("limit", "200");

  if (req.method === "GET") {
    const response = await fetch(messagesUrl, {
      headers: { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` },
    });
    if (!response.ok) return reply(502, { error: "Messages are temporarily unavailable." });
    const rows = await response.json();
    const messages = await Promise.all(rows.map(async (message: Record<string, unknown>) => {
      const objectPath = typeof message.storage_path === "string" ? message.storage_path : "";
      if (!objectPath) return { ...message, attachment_url: null };
      const r2Prefix = `consultations/${consultationId}/attachments/`;
      const encrypted = message.attachment_encrypted === true;
      const expectedEncryptedPath = `consultations/${consultationId}/attachments/${String(message.id)}/encrypted.bin`;
      if (encrypted && objectPath !== expectedEncryptedPath) {
        return { ...message, attachment_url: null };
      }
      if (!encrypted && objectPath.endsWith("/encrypted.bin")) {
        return { ...message, attachment_url: null };
      }
      if (encrypted) {
        // Never expose a presigned URL to the encrypted .bin object in chat
        // payloads. The app requests ciphertext internally through r2-files
        // and decrypts it locally via the medical key broker.
        return { ...message, attachment_url: null };
      }
      if (objectPath.startsWith(r2Prefix)) {
        try {
          const signedURL = await signR2Object(objectPath);
          return { ...message, attachment_url: signedURL };
        } catch {
          return { ...message, attachment_url: null };
        }
      }

      // Legacy-only fallback for objects uploaded before the R2 migration.
      if (!objectPath.startsWith(`${consultationId}/`)) return { ...message, attachment_url: null };
      const signedResponse = await fetch(
        `${doctorUrl}/storage/v1/object/sign/consultation-attachments/${objectPath}`,
        {
          method: "POST",
          headers: {
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ expiresIn: 300 }),
        },
      );
      if (!signedResponse.ok) return { ...message, attachment_url: null };
      const signed = await signedResponse.json();
      const signedURL = typeof signed?.signedURL === "string"
        ? (signed.signedURL.startsWith("http") ? signed.signedURL : `${doctorUrl}/storage/v1${signed.signedURL}`)
        : null;
      return { ...message, attachment_url: signedURL };
    }));
    return reply(200, { messages, patient_id: String(consultation.patient_id) });
  }

  const insertResponse = await fetch(`${doctorUrl}/rest/v1/consultation_messages`, {
    method: "POST",
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify({
      ...(input.encrypted === true ? { id: String(input.resource_id) } : {}),
      consultation_id: consultationId,
      sender_id: participant.id,
      message_type: "text",
      body: messageBody,
    }),
  });
  if (!insertResponse.ok) return reply(502, { error: "The message could not be sent." });
  const inserted = await insertResponse.json();
  const message = Array.isArray(inserted) ? inserted[0] : inserted;
  if (input.encrypted !== true) {
    try {
      const recipientIsDoctor = participant.role === "patient";
      const recipientId = recipientIsDoctor ? consultation.doctor_id : consultation.patient_id;
      if (recipientId) {
        const preview = messageBody.length > 90 ? messageBody.slice(0, 87) + "..." : messageBody;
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
            notification_type: "chat_message",
            channel: "medlive_updates",
            title: recipientIsDoctor ? "New message from patient" : "New message from your doctor",
            body: preview,
            data: { consultation_id: consultationId, message_id: String(message?.id ?? "") },
          }),
          signal: AbortSignal.timeout(2500),
        });
      }
    } catch (err) {
      console.error("Chat push dispatch warning:", err);
    }
  }
  return reply(201, {
    message: { ...message, attachment_url: null },
    patient_id: String(consultation.patient_id),
  });
});
