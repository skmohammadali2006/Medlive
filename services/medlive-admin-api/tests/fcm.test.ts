import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import { createProjectClients } from "../src/clients/supabase";
import { sendAdminFcmPush } from "../src/clients/fcm";
import type { Env } from "../src/env";

async function generateEphemeralServiceAccountJson(): Promise<string> {
  const keyPair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(
    (await crypto.subtle.exportKey("pkcs8", keyPair.privateKey)) as ArrayBuffer,
  );
  let binary = "";
  for (const byte of pkcs8) {
    binary += String.fromCharCode(byte);
  }
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g)?.join("\n") ?? b64;
  return JSON.stringify({
    project_id: "medlive-test-proj",
    client_email: "fcm@medlive-test-proj.iam.gserviceaccount.com",
    private_key: `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----`,
    token_uri: "https://oauth2.googleapis.com/token",
  });
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("FCM Admin Dispatch", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("exchanges OAuth JWT, sends high-priority data messages, and prunes unregistered tokens", async () => {
    const saJson = await generateEphemeralServiceAccountJson();
    const env: Env = {
      ENVIRONMENT: "development",
      ALLOW_DEV_ACCESS_BYPASS: "true",
      ADMIN_SUPABASE_URL: "https://admin.example.supabase.co",
      ADMIN_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_admin",
      PATIENT_SUPABASE_URL: "https://patient.example.supabase.co",
      PATIENT_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_patient",
      DOCTOR_SUPABASE_URL: "https://doctor.example.supabase.co",
      DOCTOR_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_doctor",
      FCM_SERVICE_ACCOUNT_JSON: saJson,
    };

    const deletedTokens: string[] = [];
    const sentFcmTokens: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = requestUrl(input as string | URL | Request);
      if (url.startsWith("https://doctor.example.supabase.co/rest/v1/device_push_tokens")) {
        if ((init?.method ?? "GET") === "DELETE") {
          const parsed = new URL(url);
          deletedTokens.push(parsed.searchParams.get("fcm_token") ?? "");
          return new Response("", { status: 204 });
        }
        return Response.json([
          { fcm_token: "token_active_1" },
          { fcm_token: "token_stale_2" },
        ]);
      }
      if (url === "https://oauth2.googleapis.com/token") {
        return Response.json({ access_token: "oauth_access_123", expires_in: 3600 });
      }
      if (url === "https://fcm.googleapis.com/v1/projects/medlive-test-proj/messages:send") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          message?: { token?: string; android?: { priority?: string } };
        };
        const tok = body.message?.token ?? "";
        sentFcmTokens.push(tok);
        expect(body.message?.android?.priority).toBe("HIGH");
        if (tok === "token_stale_2") {
          return Response.json(
            { error: { status: "NOT_FOUND", message: "Requested entity was not found (UNREGISTERED)" } },
            { status: 404 },
          );
        }
        return Response.json({ name: "projects/medlive-test-proj/messages/1" });
      }
      return Response.json([]);
    });

    const clients = createProjectClients(env);
    const result = await sendAdminFcmPush(env, clients, {
      appTarget: "medlive_doctor",
      userIds: ["11111111-1111-4111-8111-111111111111"],
      notificationType: "incoming_offer",
      channel: "medlive_calls",
      title: "Incoming Patient Consultation",
      body: "A patient requested General Medicine.",
    });

    expect(result).toEqual({ configured: true, targets: 2, sent: 1, failed: 1 });
    expect(sentFcmTokens).toEqual(["token_active_1", "token_stale_2"]);
    expect(deletedTokens).toEqual(["eq.token_stale_2"]);
  });

  it("records real sent_count when dispatching an emergency campaign", async () => {
    const saJson = await generateEphemeralServiceAccountJson();
    const env: Env = {
      ENVIRONMENT: "development",
      ALLOW_DEV_ACCESS_BYPASS: "true",
      ADMIN_SUPABASE_URL: "https://admin.example.supabase.co",
      ADMIN_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_admin",
      PATIENT_SUPABASE_URL: "https://patient.example.supabase.co",
      PATIENT_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_patient",
      DOCTOR_SUPABASE_URL: "https://doctor.example.supabase.co",
      DOCTOR_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_doctor",
      FCM_SERVICE_ACCOUNT_JSON: saJson,
    };

    let insertedSentCount = -1;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(requestUrl(input as string | URL | Request));
      if (url.pathname === "/rest/v1/admin_users") {
        return Response.json([
          {
            id: "adm-owner",
            email: "owner@medlive.in",
            full_name: "Owner",
            role_key: "owner_root",
            status: "active",
            passkey_enrolled: true,
            mfa_enforced: true,
            access_expires_at: null,
            session_revoked_at: null,
            last_login_at: null,
            last_mfa_at: null,
            created_at: new Date().toISOString(),
          },
        ]);
      }
      if (url.pathname === "/rest/v1/admin_permissions") return Response.json([]);
      if (url.pathname === "/rest/v1/device_push_tokens") {
        return Response.json([{ fcm_token: "pat_1" }, { fcm_token: "doc_1" }]);
      }
      if (url.hostname === "oauth2.googleapis.com") {
        return Response.json({ access_token: "oauth_access_campaign", expires_in: 3600 });
      }
      if (url.hostname === "fcm.googleapis.com") {
        return Response.json({ name: "projects/medlive-test-proj/messages/ok" });
      }
      if (url.pathname === "/rest/v1/admin_notification_campaigns" && init?.method === "POST") {
        const row = JSON.parse(String(init.body ?? "{}")) as { sent_count?: number };
        insertedSentCount = Number(row.sent_count ?? -1);
        return Response.json([{ id: "camp-1", sent_count: insertedSentCount }]);
      }
      return Response.json([]);
    });

    const res = await app.fetch(
      new Request("https://localhost/api/communications/campaigns", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Medlive-Dev-Admin-Email": "owner@medlive.in",
        },
        body: JSON.stringify({
          title: "Scheduled Maintenance",
          body: "Medlive call servers upgraded cleanly.",
          audience: "emergency_broadcast",
          mode: "send_now",
        }),
      }),
      env,
    );

    expect(res.status).toBe(201);
    const payload = (await res.json()) as {
      ok: boolean;
      push_delivery?: { sent: number; targets: number };
    };
    expect(payload.ok).toBe(true);
    expect(insertedSentCount).toBe(2);
    expect(payload.push_delivery?.sent).toBe(2);
  });

  it("supports custom promotional and Walk&Earn reminder notifications with deep links across both apps", async () => {
    const saJson = await generateEphemeralServiceAccountJson();
    const env: Env = {
      ENVIRONMENT: "development",
      ALLOW_DEV_ACCESS_BYPASS: "true",
      ADMIN_SUPABASE_URL: "https://admin.example.supabase.co",
      ADMIN_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_admin",
      PATIENT_SUPABASE_URL: "https://patient.example.supabase.co",
      PATIENT_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_patient",
      DOCTOR_SUPABASE_URL: "https://doctor.example.supabase.co",
      DOCTOR_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_doctor",
      FCM_SERVICE_ACCOUNT_JSON: saJson,
    };

    const sentPayloads: Array<Record<string, string>> = [];
    const mirroredApps: string[] = [];
    let savedCampaign: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(requestUrl(input as string | URL | Request));
      if (url.pathname === "/rest/v1/admin_users") {
        return Response.json([
          {
            id: "adm-owner",
            email: "owner@medlive.in",
            full_name: "Owner",
            role_key: "owner_root",
            status: "active",
            passkey_enrolled: true,
            mfa_enforced: true,
            access_expires_at: null,
            session_revoked_at: null,
            last_login_at: null,
            last_mfa_at: null,
            created_at: new Date().toISOString(),
          },
        ]);
      }
      if (url.pathname === "/rest/v1/admin_permissions") return Response.json([]);
      if (url.pathname === "/rest/v1/device_push_tokens") {
        return Response.json([{ fcm_token: "pat_promo_1" }, { fcm_token: "doc_promo_1" }]);
      }
      if (url.pathname === "/rest/v1/app_remote_configs" && init?.method === "POST") {
        const upserted = JSON.parse(String(init.body ?? "{}")) as { app_target?: string; config?: Record<string, unknown> };
        if (upserted.app_target) mirroredApps.push(upserted.app_target);
        return Response.json([upserted]);
      }
      if (url.hostname === "oauth2.googleapis.com") {
        return Response.json({ access_token: "oauth_access_promo", expires_in: 3600 });
      }
      if (url.hostname === "fcm.googleapis.com") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { message?: { data?: Record<string, string> } };
        if (parsed.message?.data) sentPayloads.push(parsed.message.data);
        return Response.json({ name: "projects/medlive-test-proj/messages/promo" });
      }
      if (url.pathname === "/rest/v1/admin_notification_campaigns" && init?.method === "POST") {
        savedCampaign = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        return Response.json([{ id: "camp-custom-1", ...savedCampaign }]);
      }
      if (url.pathname === "/rest/v1/admin_notification_campaigns" && (init?.method ?? "GET") === "GET") {
        return Response.json([{ id: "camp-custom-1", ...(savedCampaign ?? {}), title: "Weekend Walk Challenge", body: "Walk 5,000 steps today!", audience: "both_apps", notification_type: "custom_seasonal_challenge", deep_link: "walk_earn", priority: "standard" }]);
      }
      return Response.json([]);
    });

    const res = await app.fetch(
      new Request("https://localhost/api/communications/campaigns", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Medlive-Dev-Admin-Email": "owner@medlive.in",
        },
        body: JSON.stringify({
          title: "Weekend Walk Challenge",
          body: "Walk 5,000 steps today to unlock bonus Walk & Earn coins.",
          audience: "both_apps",
          notification_type: "custom",
          custom_type_label: "Seasonal Challenge",
          deep_link: "walk_earn",
          priority: "standard",
          mode: "send_now",
        }),
      }),
      env,
    );

    expect(res.status).toBe(201);
    expect(sentPayloads).toHaveLength(2);
    expect(sentPayloads[0]?.notification_type).toBe("custom_seasonal_challenge");
    expect(sentPayloads[0]?.deep_link).toBe("walk_earn");
    expect(savedCampaign).not.toBeNull();
    expect(savedCampaign?.["audience"]).toBe("both_apps");
    expect(mirroredApps).toEqual(["medlive_patient", "medlive_doctor"]);

    const resendRes = await app.fetch(
      new Request("https://localhost/api/communications/campaigns/camp-custom-1/resend", {
        method: "POST",
        headers: { "X-Medlive-Dev-Admin-Email": "owner@medlive.in" },
      }),
      env,
    );
    expect(resendRes.status).toBe(200);
    expect(sentPayloads).toHaveLength(4);
  });

  it("relays FCM dispatch to Doctor Supabase push-tokens when Admin Worker omits FCM_SERVICE_ACCOUNT_JSON", async () => {
    const env: Env = {
      ENVIRONMENT: "development",
      ALLOW_DEV_ACCESS_BYPASS: "true",
      ADMIN_SUPABASE_URL: "https://admin.example.supabase.co",
      ADMIN_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_admin",
      PATIENT_SUPABASE_URL: "https://patient.example.supabase.co",
      PATIENT_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_patient",
      DOCTOR_SUPABASE_URL: "https://doctor.example.supabase.co",
      DOCTOR_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_doctor",
    };

    let relayPayload: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(requestUrl(input as string | URL | Request));
      if (url.pathname === "/rest/v1/admin_users") {
        return Response.json([
          {
            id: "adm-owner",
            email: "owner@medlive.in",
            full_name: "Owner",
            role_key: "owner_root",
            status: "active",
            passkey_enrolled: true,
            mfa_enforced: true,
            access_expires_at: null,
            session_revoked_at: null,
            last_login_at: null,
            last_mfa_at: null,
            created_at: new Date().toISOString(),
          },
        ]);
      }
      if (url.pathname === "/rest/v1/admin_permissions") return Response.json([]);
      if (url.pathname === "/functions/v1/push-tokens" && init?.method === "POST") {
        relayPayload = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        return Response.json({ ok: true, configured: true, targets: 3, sent: 3, failed: 0 });
      }
      if (url.pathname === "/rest/v1/app_remote_configs" && init?.method === "POST") {
        return Response.json([JSON.parse(String(init.body ?? "{}"))]);
      }
      if (url.pathname === "/rest/v1/admin_notification_campaigns" && init?.method === "POST") {
        return Response.json([{ id: "camp-relay-1" }]);
      }
      return Response.json([]);
    });

    const res = await app.fetch(
      new Request("https://localhost/api/communications/campaigns", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Medlive-Dev-Admin-Email": "owner@medlive.in",
        },
        body: JSON.stringify({
          title: "Relay Check",
          body: "Notification dispatched through Doctor push-tokens relay.",
          audience: "all_patients",
          mode: "send_now",
        }),
      }),
      env,
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      ok: boolean;
      push_delivery?: { configured: boolean; sent: number; targets: number; remote_mirror_synced?: boolean };
    };
    expect(body.ok).toBe(true);
    expect(body.push_delivery?.configured).toBe(true);
    expect(body.push_delivery?.sent).toBe(3);
    expect(body.push_delivery?.remote_mirror_synced).toBe(true);
    expect(relayPayload?.["action"]).toBe("dispatch");
    expect(relayPayload?.["app_target"]).toBe("medlive_patient");
  });
});
