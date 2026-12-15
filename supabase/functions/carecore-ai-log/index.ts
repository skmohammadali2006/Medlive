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

async function brokerPost<T>(
  token: string,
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
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(typeof result?.error === "string" ? result.error : "Secure medical storage is unavailable.");
  }
  return result as T;
}

async function persistEncryptedCareCoreLog(
  token: string,
  patientId: string,
  resourceId: string,
  prompt: string,
  responseText: string,
): Promise<void> {
  const scope = {
    project: "patient",
    auth_project: "patient",
    resource_type: "carecore_ai_log",
    resource_id: resourceId,
    patient_id: patientId,
    purpose: "ai_clinical_processing",
  };
  const generated = await brokerPost<{
    plaintext_key_b64: string;
    wrapped_dek_b64: string;
    algorithm: string;
  }>(token, "/v1/data-keys/generate", scope);
  if (generated.algorithm !== "AES-256-GCM") throw new Error("Unsupported data-key algorithm.");

  const rawKey = decodeBase64(generated.plaintext_key_b64);
  if (rawKey.length !== 32) throw new Error("The medical data key has an invalid size.");
  let cryptoKey: CryptoKey;
  try {
    cryptoKey = await crypto.subtle.importKey("raw", toArrayBuffer(rawKey), { name: "AES-GCM" }, false, ["encrypt"]);
  } finally {
    rawKey.fill(0);
  }

  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode("medlive:v1:patient:carecore_ai_log:" + resourceId);
  const plaintext = new TextEncoder().encode(JSON.stringify({
    user_prompt: prompt,
    ai_response: responseText,
  }));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad), tagLength: 128 },
    cryptoKey,
    toArrayBuffer(plaintext),
  );
  plaintext.fill(0);

  await brokerPost(token, "/v1/envelopes/register", {
    ...scope,
    wrapped_dek_b64: generated.wrapped_dek_b64,
    nonce_b64: encodeBase64(nonce),
    ciphertext_b64: encodeBase64(new Uint8Array(ciphertext)),
    content_type: "application/json",
  });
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

  const resourceId = crypto.randomUUID();
  const insertRes = await fetch(PATIENT_URL + "/rest/v1/carecore_ai_logs", {
    method: "POST",
    headers: {
      apikey: serviceRole,
      Authorization: "Bearer " + serviceRole,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify({
      id: resourceId,
      patient_id: patientId,
      // Keep only non-clinical markers in the database row.
      user_prompt: "[encrypted]",
      ai_response: "[encrypted]",
      detected_specialty: specialty || null,
      urgency_level: urgency,
      model_name: model,
      metadata: { source: "carecore-ai-edge", server_logged: true, envelope_version: 1 },
    }),
  }).catch(() => null);

  if (!insertRes?.ok) {
    const detail = insertRes ? await insertRes.text().catch(() => "") : "";
    console.error("CareCore metadata insert failed", detail.slice(0, 240));
    return reply(502, { error: "CareCore answered but the interaction could not be safely saved. Please retry." });
  }

  const rows = await insertRes.json().catch(() => null);
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row?.id || row.patient_id !== patientId || row.id !== resourceId) {
    return reply(502, { error: "CareCore interaction metadata could not be confirmed." });
  }

  try {
    await persistEncryptedCareCoreLog(token, patientId, resourceId, prompt, responseText);
  } catch (error) {
    // Remove the marker-only row if broker registration fails. It contains no PHI.
    await fetch(
      PATIENT_URL + "/rest/v1/carecore_ai_logs?id=eq." + encodeURIComponent(resourceId) +
      "&patient_id=eq." + encodeURIComponent(patientId),
      {
        method: "DELETE",
        headers: { apikey: serviceRole, Authorization: "Bearer " + serviceRole },
      },
    ).catch(() => null);
    console.error("CareCore envelope registration failed", error instanceof Error ? error.name : "UnknownError");
    return reply(503, { error: "CareCore history encryption is unavailable. Please retry." });
  }

  return reply(201, {
    log: {
      ...row,
      user_prompt: prompt,
      ai_response: responseText,
    },
  });
});
