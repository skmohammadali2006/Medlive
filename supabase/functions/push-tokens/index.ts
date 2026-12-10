import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const PATIENT_URL = Deno.env.get("PATIENT_SUPABASE_URL") || "https://psfbuzkgbvusqmiogrmt.supabase.co";
const PATIENT_PUBLISHABLE_KEY =
  Deno.env.get("PATIENT_SUPABASE_PUBLISHABLE_KEY") || "sb_publishable_cKvKJ7_DTKNjQ_xkngcEZA_HlS1roZW";
const DOCTOR_PUBLISHABLE_KEY =
  Deno.env.get("DOCTOR_SUPABASE_PUBLISHABLE_KEY") || "sb_publishable_1ziIYspoY0SIm44ka4MkEw_7XcrRh-J";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-medlive-internal-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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

interface ServiceAccount {
  client_email: string;
  private_key: string;
  project_id: string;
  token_uri?: string;
}

let cachedAccessToken: { token: string; expiresAtMs: number; projectId: string } | null = null;
let importedSigningKey: { pem: string; key: CryptoKey } | null = null;

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const normalized = pem
    .replace(/\\n/g, "\n")
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function loadServiceAccount(): ServiceAccount | null {
  const raw = Deno.env.get("FCM_SERVICE_ACCOUNT_JSON");
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ServiceAccount>;
    if (!parsed.client_email || !parsed.private_key || !parsed.project_id) {
      return null;
    }
    return parsed as ServiceAccount;
  } catch (err) {
    console.error("Invalid FCM_SERVICE_ACCOUNT_JSON:", err);
    return null;
  }
}

async function getFcmAccessToken(sa: ServiceAccount): Promise<string> {
  const nowMs = Date.now();
  if (
    cachedAccessToken &&
    cachedAccessToken.projectId === sa.project_id &&
    cachedAccessToken.expiresAtMs > nowMs + 60_000
  ) {
    return cachedAccessToken.token;
  }

  if (!importedSigningKey || importedSigningKey.pem !== sa.private_key) {
    const key = await crypto.subtle.importKey(
      "pkcs8",
      pemToArrayBuffer(sa.private_key),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
    importedSigningKey = { pem: sa.private_key, key };
  }

  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const nowSec = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      sub: sa.client_email,
      aud: tokenUri,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const unsigned = `${header}.${claim}`;
  const sigBytes = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    importedSigningKey.key,
    new TextEncoder().encode(unsigned),
  );
  const assertion = `${unsigned}.${base64UrlEncode(new Uint8Array(sigBytes))}`;

  const tokenRes = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });
  if (!tokenRes.ok) {
    const detail = await tokenRes.text().catch(() => "");
    throw new Error(`Google OAuth token exchange failed (${tokenRes.status}): ${detail.slice(0, 240)}`);
  }
  const tokenJson = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
  if (!tokenJson.access_token) {
    throw new Error("Google OAuth token exchange returned no access_token.");
  }
  cachedAccessToken = {
    token: tokenJson.access_token,
    projectId: sa.project_id,
    expiresAtMs: nowMs + Math.max(300, Number(tokenJson.expires_in ?? 3600)) * 1000,
  };
  return tokenJson.access_token;
}

function isUnregisteredFcmError(status: number, bodyText: string): boolean {
  if (status === 404) return true;
  return (
    bodyText.includes("UNREGISTERED") ||
    bodyText.includes("Requested entity was not found") ||
    bodyText.includes("registration-token-not-registered")
  );
}

async function pruneStaleToken(doctorUrl: string, serviceRoleKey: string, token: string) {
  try {
    const url = new URL(`${doctorUrl}/rest/v1/device_push_tokens`);
    url.searchParams.set("fcm_token", `eq.${token}`);
    await fetch(url, { method: "DELETE", headers: adminHeaders(serviceRoleKey) });
  } catch {
    // Non-fatal cleanup error.
  }
}

interface PushDispatchInput {
  appTarget?: "medlive_patient" | "medlive_doctor" | "all";
  userIds?: string[];
  broadcast?: boolean;
  notificationType: string;
  title: string;
  body: string;
  channel?: "medlive_calls" | "medlive_updates";
  ttlSeconds?: number;
  data?: Record<string, string>;
  offset?: number;
}

async function dispatchFcmMessages(
  doctorUrl: string,
  serviceRoleKey: string,
  input: PushDispatchInput,
) {
  const sa = loadServiceAccount();
  if (!sa) {
    return { configured: false, targets: 0, sent: 0, failed: 0 };
  }

  const query = new URL(`${doctorUrl}/rest/v1/device_push_tokens`);
  query.searchParams.set("select", "fcm_token,app_target,user_id");
  if (input.appTarget && input.appTarget !== "all") {
    query.searchParams.set("app_target", `eq.${input.appTarget}`);
  }
  if (!input.broadcast) {
    const cleanIds = Array.from(
      new Set((input.userIds ?? []).filter((id) => /^[0-9a-f-]{36}$/i.test(id))),
    );
    if (cleanIds.length === 0) {
      return { configured: true, targets: 0, sent: 0, failed: 0 };
    }
    query.searchParams.set("user_id", `in.(${cleanIds.join(",")})`);
  }
  const pageLimit = 700;
  const pageOffset = Number.isSafeInteger(input.offset) && Number(input.offset) >= 0
    ? Math.min(Number(input.offset), 10_000_000)
    : 0;
  query.searchParams.set("limit", String(pageLimit));
  query.searchParams.set("offset", String(pageOffset));

  const tokensRes = await fetch(query, { headers: adminHeaders(serviceRoleKey) });
  if (!tokensRes.ok) {
    throw new Error("Could not query registered device push tokens.");
  }
  const rows = (await tokensRes.json()) as Array<{ fcm_token: string }>;
  const probeUrl = new URL(query);
  probeUrl.searchParams.set("limit", "1");
  probeUrl.searchParams.set("offset", String(pageOffset + rows.length));
  const probeRes = rows.length === pageLimit
    ? await fetch(probeUrl, { headers: adminHeaders(serviceRoleKey) })
    : null;
  if (probeRes && !probeRes.ok) throw new Error("Could not determine whether more push recipients remain.");
  const moreRecipients = Boolean(probeRes && ((await probeRes.json()) as unknown[]).length > 0);
  const tokens = Array.from(new Set(rows.map((r) => r.fcm_token).filter(Boolean)));
  if (tokens.length === 0) {
    return {
      configured: true, targets: 0, sent: 0, failed: 0,
      truncated: moreRecipients, next_offset: moreRecipients ? pageOffset + rows.length : null,
    };
  }

  const accessToken = await getFcmAccessToken(sa);
  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
  const channel = input.channel ||
    (["incoming_call", "incoming_offer", "emergency_broadcast"].includes(input.notificationType)
      ? "medlive_calls"
      : "medlive_updates");
  const ttl = `${Math.max(10, Math.min(86400, Number(input.ttlSeconds ?? (channel === "medlive_calls" ? 45 : 86400))))}s`;

  const stringData: Record<string, string> = {
    notification_type: input.notificationType,
    channel,
    title: String(input.title || "Medlive").slice(0, 140),
    body: String(input.body || "").slice(0, 500),
    sent_at: new Date().toISOString(),
  };
  if (input.data) {
    for (const [k, v] of Object.entries(input.data)) {
      if (v !== undefined && v !== null && String(v).length > 0) {
        stringData[k] = String(v).slice(0, 500);
      }
    }
  }

  let sent = 0;
  let failed = 0;
  const chunkSize = 15;
  for (let i = 0; i < tokens.length; i += chunkSize) {
    const chunk = tokens.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map(async (fcmToken) => {
        try {
          const res = await fetch(endpoint, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              message: {
                token: fcmToken,
                data: stringData,
                android: {
                  priority: "HIGH",
                  ttl,
                },
              },
            }),
          });
          if (res.ok) {
            sent += 1;
            return;
          }
          failed += 1;
          const errText = await res.text().catch(() => "");
          if (isUnregisteredFcmError(res.status, errText)) {
            await pruneStaleToken(doctorUrl, serviceRoleKey, fcmToken);
          } else {
            console.error("FCM v1 send rejected", res.status, errText.slice(0, 220));
          }
        } catch (err) {
          failed += 1;
          console.error("FCM v1 send network failure", err);
        }
      }),
    );
  }

  return {
    configured: true,
    targets: tokens.length,
    sent,
    failed,
    truncated: moreRecipients,
    next_offset: moreRecipients ? pageOffset + rows.length : null,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });

  const doctorUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!doctorUrl || !serviceRoleKey) {
    return reply(503, { error: "Push notification service is not configured." });
  }

  let input: Record<string, unknown>;
  try {
    input = await req.json();
  } catch {
    return reply(400, { error: "Invalid push request body." });
  }

  const action = typeof input.action === "string" ? input.action : "register";

  // Server-to-server internal dispatch from Doctor Supabase Edge Functions
  if (action === "dispatch") {
    const internalKey = req.headers.get("x-medlive-internal-key") ?? "";
    const bearer = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    if (internalKey !== serviceRoleKey && bearer !== serviceRoleKey) {
      return reply(401, { error: "Internal dispatch credentials required." });
    }
    try {
      const result = await dispatchFcmMessages(doctorUrl, serviceRoleKey, {
        appTarget:
          input.app_target === "medlive_doctor" ||
          input.app_target === "medlive_patient" ||
          input.app_target === "all"
            ? input.app_target
            : undefined,
        userIds: Array.isArray(input.user_ids) ? input.user_ids.map(String) : undefined,
        broadcast: Boolean(input.broadcast),
        notificationType: typeof input.notification_type === "string" ? input.notification_type : "general",
        title: typeof input.title === "string" ? input.title : "Medlive",
        body: typeof input.body === "string" ? input.body : "",
        channel:
          input.channel === "medlive_calls" || input.channel === "medlive_updates"
            ? input.channel
            : undefined,
        ttlSeconds: typeof input.ttl_seconds === "number" ? input.ttl_seconds : undefined,
        offset: typeof input.page_offset === "number" ? input.page_offset : 0,
        data:
          input.data && typeof input.data === "object"
            ? Object.fromEntries(Object.entries(input.data as Record<string, unknown>).map(([k, v]) => [k, String(v ?? "")]))
            : undefined,
      });
      return reply(200, { ok: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Dispatch failed.";
      return reply(502, { error: msg });
    }
  }

  const authorization = req.headers.get("Authorization") ?? "";
  const jwt = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!jwt || jwt === authorization) {
    return reply(401, { error: "A Medlive patient or doctor session is required." });
  }

  const participant = await resolveParticipant(jwt, doctorUrl);
  if (!participant) {
    return reply(401, { error: "Your session is invalid or expired." });
  }
  const appTarget = participant.role === "doctor" ? "medlive_doctor" : "medlive_patient";

  if (action === "register") {
    const fcmToken = typeof input.fcm_token === "string" ? input.fcm_token.trim() : "";
    const platform =
      input.platform === "android" || input.platform === "ios" || input.platform === "web"
        ? input.platform
        : "android";
    const deviceLabel = typeof input.device_label === "string" ? input.device_label.trim().slice(0, 80) : null;
    if (fcmToken.length < 16 || fcmToken.length > 4096) {
      return reply(400, { error: "A valid FCM device token is required." });
    }

    // FCM tokens are unique credentials. Never merge a caller-supplied token
    // into a row owned by a different user or app target.
    const tokenLookup = new URL(`${doctorUrl}/rest/v1/device_push_tokens`);
    tokenLookup.searchParams.set("select", "id,user_id,app_target");
    tokenLookup.searchParams.set("fcm_token", `eq.${fcmToken}`);
    tokenLookup.searchParams.set("limit", "1");
    const existingRes = await fetch(tokenLookup, { headers: adminHeaders(serviceRoleKey) });
    if (!existingRes.ok) {
      return reply(502, { error: "Push notification registration could not be verified." });
    }
    const existingRows = await existingRes.json() as Array<{id:string;user_id:string;app_target:string}>;
    const existing = existingRows[0];
    if (existing && (existing.user_id !== participant.id || existing.app_target !== appTarget)) {
      return reply(409, {
        error: "This device token is already registered to another account. Unregister it from that account before moving this device.",
      });
    }

    let res: Response;
    if (existing) {
      const updateUrl = new URL(`${doctorUrl}/rest/v1/device_push_tokens`);
      updateUrl.searchParams.set("id", `eq.${existing.id}`);
      updateUrl.searchParams.set("user_id", `eq.${participant.id}`);
      updateUrl.searchParams.set("app_target", `eq.${appTarget}`);
      res = await fetch(updateUrl, {
        method: "PATCH",
        headers: { ...adminHeaders(serviceRoleKey), Prefer: "return=representation" },
        body: JSON.stringify({
          platform,
          device_label: deviceLabel,
          updated_at: new Date().toISOString(),
        }),
      });
    } else {
      const insertUrl = new URL(`${doctorUrl}/rest/v1/device_push_tokens`);
      insertUrl.searchParams.set("on_conflict", "fcm_token");
      res = await fetch(insertUrl, {
        method: "POST",
        headers: {
          ...adminHeaders(serviceRoleKey),
          Prefer: "resolution=ignore-duplicates,return=representation",
        },
        body: JSON.stringify({
          user_id: participant.id,
          app_target: appTarget,
          fcm_token: fcmToken,
          platform,
          device_label: deviceLabel,
          updated_at: new Date().toISOString(),
        }),
      });
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.error("Failed to save push token:", detail.slice(0, 240));
      return reply(502, { error: "Push notification registration failed." });
    }

    // Re-read after insert to catch a concurrent registration race. Ignore-duplicate
    // on conflict prevents a second caller from replacing the original owner.
    const verifyRes = await fetch(tokenLookup, { headers: adminHeaders(serviceRoleKey) });
    if (!verifyRes.ok) return reply(502, { error: "Push registration ownership could not be verified." });
    const verifiedRows = await verifyRes.json() as Array<{user_id:string;app_target:string}>;
    const verified = verifiedRows[0];
    if (!verified || verified.user_id !== participant.id || verified.app_target !== appTarget) {
      return reply(409, { error: "This device token is already registered to another account." });
    }
    return reply(200, { ok: true, registered: true, app_target: appTarget });
  }

  if (action === "unregister") {
    const fcmToken = typeof input.fcm_token === "string" ? input.fcm_token.trim() : "";
    const delUrl = new URL(`${doctorUrl}/rest/v1/device_push_tokens`);
    delUrl.searchParams.set("user_id", `eq.${participant.id}`);
    delUrl.searchParams.set("app_target", `eq.${appTarget}`);
    if (fcmToken) {
      delUrl.searchParams.set("fcm_token", `eq.${fcmToken}`);
    }
    const res = await fetch(delUrl, {
      method: "DELETE",
      headers: adminHeaders(serviceRoleKey),
    });
    if (!res.ok) {
      return reply(502, { error: "Could not unregister push token." });
    }
    return reply(200, { ok: true, unregistered: true });
  }

  if (action === "consultation_status") {
    if (participant.role !== "doctor") {
      return reply(403, { error: "Only the assigned doctor can send consultation status alerts." });
    }
    const consultationId = typeof input.consultation_id === "string" ? input.consultation_id : "";
    if (!/^[0-9a-f-]{36}$/i.test(consultationId)) {
      return reply(400, { error: "A valid consultation ID is required." });
    }

    const reqUrl = new URL(`${doctorUrl}/rest/v1/consultation_requests`);
    reqUrl.searchParams.set("select", "id,patient_id,doctor_id,specialty,status");
    reqUrl.searchParams.set("id", `eq.${consultationId}`);
    reqUrl.searchParams.set("limit", "1");
    const reqRes = await fetch(reqUrl, { headers: adminHeaders(serviceRoleKey) });
    if (!reqRes.ok) return reply(502, { error: "Consultation details could not be loaded." });
    const rows = (await reqRes.json()) as Array<{
      id: string;
      patient_id: string;
      doctor_id: string | null;
      specialty: string;
      status: string;
    }>;
    const consultation = rows?.[0];
    if (!consultation || consultation.doctor_id !== participant.id) {
      return reply(403, { error: "You are not assigned to this consultation." });
    }

    const docUrl = new URL(`${doctorUrl}/rest/v1/doctor_profiles`);
    docUrl.searchParams.set("select", "full_name");
    docUrl.searchParams.set("id", `eq.${participant.id}`);
    docUrl.searchParams.set("limit", "1");
    const docRes = await fetch(docUrl, { headers: adminHeaders(serviceRoleKey) });
    const docs = docRes.ok ? ((await docRes.json()) as Array<{ full_name?: string }>) : [];
    const doctorName = docs?.[0]?.full_name?.trim() || "your Medlive doctor";

    if (consultation.status === "accepted" || consultation.status === "in_progress") {
      const result = await dispatchFcmMessages(doctorUrl, serviceRoleKey, {
        appTarget: "medlive_patient",
        userIds: [consultation.patient_id],
        notificationType: "consultation_accepted",
        channel: "medlive_updates",
        title: `Dr. ${doctorName} joined your consultation`,
        body: `Your ${consultation.specialty} consultation is active. Tap to chat or join the audio call.`,
        data: { consultation_id: consultation.id, status: consultation.status },
      });
      return reply(200, { ok: true, ...result });
    }

    if (consultation.status === "completed") {
      const result = await dispatchFcmMessages(doctorUrl, serviceRoleKey, {
        appTarget: "medlive_patient",
        userIds: [consultation.patient_id],
        notificationType: "consultation_completed",
        channel: "medlive_updates",
        title: "Consultation completed",
        body: `Dr. ${doctorName} completed your ${consultation.specialty} consultation. Open Medlive to view summary & notes.`,
        data: { consultation_id: consultation.id, status: "completed" },
      });
      return reply(200, { ok: true, ...result });
    }

    return reply(200, { ok: true, skipped: true });
  }

  if (action === "community_qa_reply") {
    if (participant.role !== "doctor") {
      return reply(403, { error: "Only verified doctors can dispatch Q&A answer alerts." });
    }
    const questionId = typeof input.question_id === "string" ? input.question_id.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(questionId)) {
      return reply(400, { error: "A valid question_id is required." });
    }

    const ansUrl = new URL(`${doctorUrl}/rest/v1/community_qa_answers`);
    ansUrl.searchParams.set("select", "id,doctor_name,question_id");
    ansUrl.searchParams.set("question_id", `eq.${questionId}`);
    ansUrl.searchParams.set("doctor_id", `eq.${participant.id}`);
    ansUrl.searchParams.set("order", "created_at.desc");
    ansUrl.searchParams.set("limit", "1");
    const ansRes = await fetch(ansUrl, { headers: adminHeaders(serviceRoleKey) });
    const ansRows = ansRes.ok ? ((await ansRes.json()) as Array<{ doctor_name?: string }>) : [];
    if (!ansRows?.[0]) {
      return reply(403, { error: "No Q&A reply found from your doctor profile." });
    }

    const qUrl = new URL(`${doctorUrl}/rest/v1/community_qa_questions`);
    qUrl.searchParams.set("select", "id,patient_id,specialty,question");
    qUrl.searchParams.set("id", `eq.${questionId}`);
    qUrl.searchParams.set("limit", "1");
    const qRes = await fetch(qUrl, { headers: adminHeaders(serviceRoleKey) });
    const qRows = qRes.ok
      ? ((await qRes.json()) as Array<{ id: string; patient_id?: string | null; specialty?: string; question?: string }>)
      : [];
    const qRow = qRows?.[0];
    if (!qRow?.patient_id) {
      return reply(200, { ok: true, skipped: true, reason: "anonymous_question" });
    }
    const doctorName = ansRows[0].doctor_name?.trim() || "A Medlive Doctor";
    const result = await dispatchFcmMessages(doctorUrl, serviceRoleKey, {
      appTarget: "medlive_patient",
      userIds: [String(qRow.patient_id)],
      notificationType: "community_qa_reply",
      channel: "medlive_updates",
      title: `Dr. ${doctorName} answered your question`,
      body: `Tap to read the clinical response to your ${qRow.specialty || "health"} question.`,
      data: { question_id: questionId, deep_link: "qa" },
    });
    return reply(200, { ok: true, ...result });
  }

  return reply(400, { error: "Unsupported push token action." });
});
