import type { ProjectClients } from "../clients/supabase";
import type { Env } from "../env";

interface FirebaseServiceAccount {
  client_email: string;
  private_key: string;
  project_id: string;
  token_uri?: string;
}

export interface AdminPushInput {
  appTarget: "medlive_patient" | "medlive_doctor" | "all";
  userIds?: string[];
  broadcast?: boolean;
  notificationType: string;
  title: string;
  body: string;
  channel?: "medlive_calls" | "medlive_updates";
  data?: Record<string, string>;
  offset?: number;
}

export interface AdminPushResult {
  configured: boolean;
  targets: number;
  sent: number;
  failed: number;
  truncated?: boolean;
  nextOffset?: number | null;
}

let cachedToken: { token: string; expiresAtMs: number; projectId: string } | null = null;

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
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

function parseServiceAccount(raw?: string): FirebaseServiceAccount | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FirebaseServiceAccount>;
    if (!parsed.client_email || !parsed.private_key || !parsed.project_id) {
      return null;
    }
    return parsed as FirebaseServiceAccount;
  } catch {
    return null;
  }
}

async function getOAuthAccessToken(sa: FirebaseServiceAccount): Promise<string> {
  const nowMs = Date.now();
  if (cachedToken && cachedToken.projectId === sa.project_id && cachedToken.expiresAtMs > nowMs + 60_000) {
    return cachedToken.token;
  }

  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const nowSec = Math.floor(nowMs / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      sub: sa.client_email,
      aud: tokenUri,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const unsigned = `${header}.${claims}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsigned),
  );
  const assertion = `${unsigned}.${base64UrlEncode(new Uint8Array(signature))}`;

  const tokenRes = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });
  if (!tokenRes.ok) {
    throw new Error(`FCM OAuth token exchange failed (${tokenRes.status}).`);
  }
  const json = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) {
    throw new Error("FCM OAuth exchange returned no access token.");
  }
  cachedToken = {
    token: json.access_token,
    projectId: sa.project_id,
    expiresAtMs: nowMs + Math.max(300, Number(json.expires_in ?? 3600)) * 1000,
  };
  return json.access_token;
}

export async function sendAdminFcmPush(
  env: Env,
  clients: ProjectClients,
  input: AdminPushInput,
): Promise<AdminPushResult> {
  const sa = parseServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON);
  if (!sa || !clients.doctor.isConfigured) {
    return { configured: Boolean(sa), targets: 0, sent: 0, failed: 0 };
  }

  const pageLimit = 700;
  const pageOffset = Number.isSafeInteger(input.offset) && Number(input.offset) >= 0
    ? Math.min(Number(input.offset), 10_000_000)
    : 0;
  const query: Record<string, string> = {
    select: "fcm_token",
    limit: String(pageLimit),
    offset: String(pageOffset),
  };
  if (input.appTarget !== "all") {
    query.app_target = `eq.${input.appTarget}`;
  }
  if (!input.broadcast) {
    const cleanIds = Array.from(
      new Set((input.userIds ?? []).filter((id) => /^[0-9a-f-]{36}$/i.test(id))),
    );
    if (cleanIds.length === 0) {
      return { configured: true, targets: 0, sent: 0, failed: 0 };
    }
    query.user_id = `in.(${cleanIds.join(",")})`;
  }

  const rows = await clients.doctor.select<{ fcm_token: string }>("device_push_tokens", query);
  let moreRecipients = false;
  if (rows.length === pageLimit) {
    const probe = await clients.doctor.select<{ fcm_token: string }>("device_push_tokens", {
      ...query,
      limit: "1",
      offset: String(pageOffset + rows.length),
    });
    moreRecipients = probe.length > 0;
  }
  const tokens = Array.from(new Set(rows.map((r) => r.fcm_token).filter(Boolean)));
  if (tokens.length === 0) {
    return {
      configured: true, targets: 0, sent: 0, failed: 0,
      truncated: moreRecipients,
      nextOffset: moreRecipients ? pageOffset + rows.length : null,
    };
  }

  const accessToken = await getOAuthAccessToken(sa);
  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
  const channel = input.channel ||
    (input.notificationType === "emergency_broadcast" ? "medlive_calls" : "medlive_updates");
  const stringData: Record<string, string> = {
    notification_type: input.notificationType,
    channel,
    title: input.title.slice(0, 140),
    body: input.body.slice(0, 500),
    sent_at: new Date().toISOString(),
  };
  if (input.data) {
    for (const [k, v] of Object.entries(input.data)) {
      if (v) stringData[k] = String(v).slice(0, 500);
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
                  ttl: channel === "medlive_calls" ? "300s" : "86400s",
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
          if (
            res.status === 404 ||
            errText.includes("UNREGISTERED") ||
            errText.includes("Requested entity was not found") ||
            errText.includes("registration-token-not-registered")
          ) {
            await clients.doctor.delete("device_push_tokens", { fcm_token: `eq.${fcmToken}` }).catch(() => undefined);
          } else {
            console.error("Admin FCM v1 send rejected", res.status, errText.slice(0, 220));
          }
        } catch {
          failed += 1;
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
    nextOffset: moreRecipients ? pageOffset + rows.length : null,
  };
}
