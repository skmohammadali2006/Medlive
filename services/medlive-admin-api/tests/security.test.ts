import { afterEach, describe, expect, it, vi } from "vitest";
import { hasPermission, ROLE_PERMISSION_MATRIX } from "@medlive/admin-shared";
import app from "../src/index";
import { redactSensitiveValues } from "../src/clients/supabase";
import type { Env } from "../src/env";
import { createAccessSessionId, hasBiometricMfaEvidence, verifyCloudflareAccessAssertion } from "../src/security/cloudflareAccess";
import {
  AuthorizationError,
  assertCanDecideApproval,
  resolveEffectivePermissions,
} from "../src/security/rbac";

const baseEnv: Env = {
  ENVIRONMENT: "production",
  ADMIN_SUPABASE_URL: "https://admin.example.supabase.co",
  ADMIN_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_admin",
  PATIENT_SUPABASE_URL: "https://patient.example.supabase.co",
  PATIENT_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_patient",
  DOCTOR_SUPABASE_URL: "https://doctor.example.supabase.co",
  DOCTOR_SUPABASE_SERVICE_ROLE_KEY: "sb_secret_doctor",
  CF_ACCESS_TEAM_DOMAIN: "medlive.cloudflareaccess.com",
  CF_ACCESS_AUD: "aud-tag-123",
  ALLOW_DEV_ACCESS_BYPASS: "false",
};

const devEnv: Env = {
  ...baseEnv,
  ENVIRONMENT: "development",
  ALLOW_DEV_ACCESS_BYPASS: "true",
};

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Medlive Admin Security & RBAC", () => {
  it("enforces least-privilege defaults across roles", () => {
    expect(hasPermission(ROLE_PERMISSION_MATRIX.patient_support, "patients.view")).toBe(true);
    expect(hasPermission(ROLE_PERMISSION_MATRIX.patient_support, "finance.payout_approve")).toBe(false);
    expect(hasPermission(ROLE_PERMISSION_MATRIX.patient_support, "security.team_manage")).toBe(false);
    expect(hasPermission(ROLE_PERMISSION_MATRIX.finance_admin, "finance.payout_approve")).toBe(true);
    expect(hasPermission(ROLE_PERMISSION_MATRIX.finance_admin, "ai.config_change")).toBe(false);
    expect(hasPermission(ROLE_PERMISSION_MATRIX.owner_root, "security.team_manage")).toBe(true);
    expect(ROLE_PERMISSION_MATRIX.analyst).not.toContain("records.view_restricted");
  });

  it("derives a stable opaque session ID when Cloudflare omits the optional jti claim", async () => {
    const token = "header.payload.signature";
    const first = await createAccessSessionId(token);
    const second = await createAccessSessionId(token);
    const other = await createAccessSessionId("different.header.signature");

    expect(first).toMatch(/^cf-jwt-sha256:[a-f0-9]{64}$/);
    expect(first).toBe(second);
    expect(first).not.toBe(other);
    expect(await createAccessSessionId(token, "cloudflare-jti-123")).toBe("cloudflare-jti-123");
  });

  it("recognizes only documented biometric identity-provider AMR values", () => {
    for (const method of ["face", "fpt", "iris", "retina", "vbm"]) {
      expect(hasBiometricMfaEvidence([method])).toBe(true);
    }
    for (const method of ["otp", "swk", "hwk", "mfa", "webauthn", "fido"]) {
      expect(hasBiometricMfaEvidence([method])).toBe(false);
    }
    expect(hasBiometricMfaEvidence([])).toBe(false);
  });

  it("applies active allow/deny overrides and ignores expired overrides", () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 60_000).toISOString();

    const perms = resolveEffectivePermissions("patient_support", [
      { permission_key: "patients.suspend", effect: "allow", expires_at: future },
      { permission_key: "patients.view", effect: "deny", expires_at: future },
      { permission_key: "finance.view", effect: "allow", expires_at: past },
    ]);

    expect(perms).toContain("patients.suspend");
    expect(perms).not.toContain("patients.view");
    expect(perms).not.toContain("finance.view");
  });

  it("blocks requester from self-approving high-risk two-person actions", () => {
    expect(() =>
      assertCanDecideApproval({ requested_by: "admin-1", status: "pending" }, "admin-1"),
    ).toThrowError(AuthorizationError);

    expect(() =>
      assertCanDecideApproval({ requested_by: "admin-1", status: "pending" }, "admin-2"),
    ).not.toThrow();

    expect(() =>
      assertCanDecideApproval({ requested_by: "admin-1", status: "executed" }, "admin-2"),
    ).toThrowError(AuthorizationError);
  });

  it("never allows dev access bypass when ENVIRONMENT is production", async () => {
    const req = new Request("https://admin.medlive.in/api/me", {
      headers: { "X-Medlive-Dev-Admin-Email": "attacker@medlive.in" },
    });
    const prodBypassAttempt: Env = {
      ...baseEnv,
      ENVIRONMENT: "production",
      ALLOW_DEV_ACCESS_BYPASS: "true",
    };

    await expect(verifyCloudflareAccessAssertion(req, prodBypassAttempt)).rejects.toThrow(
      /Cloudflare Access token is required/,
    );
  });

  it("permits dev access bypass ONLY in non-production environments when explicitly enabled", async () => {
    const req = new Request("https://localhost:8787/api/me", {
      headers: { "X-Medlive-Dev-Admin-Email": "owner@medlive.in" },
    });

    const claims = await verifyCloudflareAccessAssertion(req, devEnv);
    expect(claims.email).toBe("owner@medlive.in");
    expect(claims.mfaVerified).toBe(true);
  });

  it("redacts sensitive secret/key fields from nested API payloads", () => {
    const cleaned = redactSensitiveValues({
      ok: true,
      service_role_key: "sb_secret_should_never_leak",
      nested: {
        token_hash: "abc123",
        safe_label: "Doctor Supabase",
      },
    });
    expect(cleaned.service_role_key).toBe("[REDACTED]");
    expect(cleaned.nested.token_hash).toBe("[REDACTED]");
    expect(cleaned.nested.safe_label).toBe("Doctor Supabase");
  });
});

describe("Medlive Admin Route Security & Operational Enforcement", () => {
  it("gates consultation clinical notes & prescriptions on records.view_restricted", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("/rest/v1/admin_users")) {
        return Response.json([
          {
            id: "sup-1",
            email: "support@medlive.in",
            full_name: "Support User",
            role_key: "patient_support",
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
      if (url.includes("/rest/v1/consultation_requests")) {
        return Response.json([{ id: "c-1", patient_id: "p-1", doctor_id: "d-1", status: "completed" }]);
      }
      if (
        url.includes("/rest/v1/clinical_notes") ||
        url.includes("/rest/v1/prescriptions") ||
        url.includes("/rest/v1/consultation_transcript_segments") ||
        url.includes("/rest/v1/consultation_transcript_summaries")
      ) {
        throw new Error("Unexpected unrestricted clinical fetch!");
      }
      return Response.json([]);
    });

    const lockedRes = await app.fetch(
      new Request("https://localhost/api/consultations/c-1", {
        headers: { "X-Medlive-Dev-Admin-Email": "support@medlive.in" },
      }),
      devEnv,
    );
    expect(lockedRes.status).toBe(200);
    const lockedBody = (await lockedRes.json()) as {
      records_locked: boolean;
      tabs: {
        clinical_notes: unknown[];
        prescriptions: unknown[];
        transcript_segments: unknown[];
        transcript_summary: unknown;
      };
    };
    expect(lockedBody.records_locked).toBe(true);
    expect(lockedBody.tabs.clinical_notes).toEqual([]);
    expect(lockedBody.tabs.prescriptions).toEqual([]);
    expect(lockedBody.tabs.transcript_segments).toEqual([]);
    expect(lockedBody.tabs.transcript_summary).toBeNull();

    const deniedUnlockRes = await app.fetch(
      new Request("https://localhost/api/consultations/c-1?unlock_records=true&reason=investigating+ticket", {
        headers: { "X-Medlive-Dev-Admin-Email": "support@medlive.in" },
      }),
      devEnv,
    );
    expect(deniedUnlockRes.status).toBe(403);
  });

  it("unlocks consultation transcript segments, summary, SOAP notes, and prescriptions for clinical_admin", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = requestUrl(input);
      if (url.includes("/rest/v1/admin_users")) {
        return Response.json([
          {
            id: "clin-1",
            email: "clinical@medlive.in",
            full_name: "Clinical Reviewer",
            role_key: "clinical_admin",
            status: "active",
            passkey_enrolled: true,
            mfa_enforced: true,
            access_expires_at: null,
            session_revoked_at: null,
            last_login_at: null,
            last_mfa_at: new Date().toISOString(),
            created_at: new Date().toISOString(),
          },
        ]);
      }
      if (url.includes("/rest/v1/consultation_requests")) {
        return Response.json([{ id: "c-2", patient_id: "p-2", doctor_id: "d-2", status: "completed" }]);
      }
      if (url.includes("/rest/v1/clinical_notes")) {
        expect(url).toContain("subjective");
        expect(url).toContain("objective");
        return Response.json([{ id: "n-1", subjective: "Fever", assessment: "Viral URI", plan: "Rest & fluids" }]);
      }
      if (url.includes("/rest/v1/prescriptions")) {
        expect(url).toContain("medicines");
        return Response.json([{ id: "rx-1", diagnosis: "Viral URI", medicines: [{ name: "Paracetamol" }], status: "signed" }]);
      }
      if (url.includes("/rest/v1/consultation_transcript_segments")) {
        return Response.json([
          {
            id: "seg-1",
            seq: 1,
            speaker_role: "doctor",
            speaker_name: "Dr. Sen",
            detected_language: "bn",
            transcript_text: "আপনার কতদিন ধরে জ্বর?",
            english_translation: "How long have you had a fever?",
          },
          {
            id: "seg-2",
            seq: 2,
            speaker_role: "patient",
            speaker_name: "Patient",
            detected_language: "hi",
            transcript_text: "दो दिन से हल्का बुखार है।",
            english_translation: "I have had mild fever for two days.",
          },
        ]);
      }
      if (url.includes("/rest/v1/consultation_transcript_summaries")) {
        return Response.json([
          {
            consultation_id: "c-2",
            chief_complaint: "2-day mild fever",
            summary_text: "Doctor and patient discussed 2-day fever across Bengali and Hindi.",
            key_points: ["Fever for 2 days"],
            segment_count: 2,
          },
        ]);
      }
      return Response.json([]);
    });

    const res = await app.fetch(
      new Request("https://localhost/api/consultations/c-2?unlock_records=true&reason=quality+audit", {
        headers: { "X-Medlive-Dev-Admin-Email": "clinical@medlive.in" },
      }),
      devEnv,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      records_locked: boolean;
      tabs: {
        clinical_notes: Array<{ assessment: string }>;
        prescriptions: Array<{ diagnosis: string }>;
        transcript_segments: Array<{ speaker_role: string; detected_language: string }>;
        transcript_summary: { summary_text: string } | null;
      };
    };
    expect(body.records_locked).toBe(false);
    expect(body.tabs.clinical_notes[0]?.assessment).toBe("Viral URI");
    expect(body.tabs.prescriptions[0]?.diagnosis).toBe("Viral URI");
    expect(body.tabs.transcript_segments.map((s) => `${s.speaker_role}:${s.detected_language}`)).toEqual([
      "doctor:bn",
      "patient:hi",
    ]);
    expect(body.tabs.transcript_summary?.summary_text).toContain("Bengali and Hindi");
  });

  it("atomically claims pending approvals so concurrent co-approvers cannot double-execute", async () => {
    let approvalStatus = "pending";
    let doctorLedgerInsertCount = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = requestUrl(input);
      const method = init?.method ?? "GET";

      if (url.includes("/auth/v1/admin/users/11111111-1111-4111-8111-111111111111")) {
        return Response.json({
          id: "11111111-1111-4111-8111-111111111111",
          email: "doctor-beneficiary@medlive.in",
          phone: null,
          created_at: new Date().toISOString(),
          email_confirmed_at: new Date().toISOString(),
          phone_confirmed_at: null,
          last_sign_in_at: null,
          banned_until: null,
        });
      }

      if (url.includes("/rest/v1/admin_users")) {
        return Response.json([
          {
            id: "approver-2",
            email: "finance2@medlive.in",
            full_name: "Finance CoApprover",
            role_key: "finance_admin",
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

      if (url.includes("/rest/v1/admin_approval_requests") && method === "GET") {
        return Response.json([
          {
            id: "appr-1",
            action_key: "finance.ledger_adjust",
            target_project: "doctor",
            target_id: "11111111-1111-4111-8111-111111111111",
            summary: "Adjust doctor ledger",
            reason: "Missing call payout correction",
            payload: {
              ledger_type: "doctor_ledger",
              target_id: "11111111-1111-4111-8111-111111111111",
              signed_amount_paise: 15000,
            },
            previous_state: null,
            requested_by: "requester-1",
            approved_by: null,
            status: approvalStatus,
            decision_note: null,
            expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            created_at: new Date().toISOString(),
            decided_at: null,
            executed_at: null,
          },
        ]);
      }

      if (url.includes("/rest/v1/admin_approval_requests") && method === "PATCH") {
        if (url.includes("status=eq.pending")) {
          if (approvalStatus !== "pending") {
            return Response.json([]);
          }
          approvalStatus = "approved";
          return Response.json([
            {
              id: "appr-1",
              action_key: "finance.ledger_adjust",
              target_project: "doctor",
              target_id: "11111111-1111-4111-8111-111111111111",
              summary: "Adjust doctor ledger",
              reason: "Missing call payout correction",
              payload: {
                ledger_type: "doctor_ledger",
                target_id: "11111111-1111-4111-8111-111111111111",
                signed_amount_paise: 15000,
              },
              previous_state: null,
              requested_by: "requester-1",
              approved_by: "approver-2",
              status: "approved",
              decision_note: null,
              created_at: new Date().toISOString(),
              decided_at: new Date().toISOString(),
              executed_at: null,
            },
          ]);
        }
        approvalStatus = "executed";
        return Response.json([{ id: "appr-1", status: "executed" }]);
      }

      if (url.includes("/rest/v1/rpc/admin_adjust_doctor_ledger") && method === "POST") {
        doctorLedgerInsertCount += 1;
        return Response.json([{
          transaction_id: `led-${doctorLedgerInsertCount}`,
          doctor_id: "11111111-1111-4111-8111-111111111111",
          amount_paise: 15000,
        }]);
      }

      return Response.json([]);
    });

    const reqInit: RequestInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Medlive-Dev-Admin-Email": "finance2@medlive.in",
      },
      body: JSON.stringify({ decision: "approve", note: "Verified invoice" }),
    };

    const [resA, resB] = await Promise.all([
      app.fetch(new Request("https://localhost/api/security/approvals/appr-1/decide", reqInit), devEnv),
      app.fetch(new Request("https://localhost/api/security/approvals/appr-1/decide", reqInit), devEnv),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual([200, 409]);
    expect(doctorLedgerInsertCount).toBe(1);
  });

  it("bans/unbans patient Supabase Auth account on suspend & reactivate, and erases full PII + Auth user on approved delete", async () => {
    const authCalls: string[] = [];
    const deletedTables: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = requestUrl(input);
      const method = init?.method ?? "GET";

      if (url.includes("/rest/v1/admin_users")) {
        return Response.json([
          {
            id: "owner-2",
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

      if (url.includes("/auth/v1/admin/users/")) {
        authCalls.push(`${method} ${url} ${typeof init?.body === "string" ? init.body : ""}`);
        return Response.json({ ok: true });
      }

      if (url.includes("patient.example.supabase.co/rest/v1/") && method === "DELETE") {
        deletedTables.push(new URL(url).pathname.split("/").pop() ?? "");
        return new Response(null, { status: 204 });
      }

      if (url.includes("/rest/v1/admin_approval_requests") && method === "GET") {
        return Response.json([
          {
            id: "del-1",
            action_key: "patients.delete",
            target_project: "patient",
            target_id: "pat-99",
            summary: "Erase pat-99",
            reason: "Verified user GDPR/DPDP erasure request",
            payload: { patient_id: "pat-99" },
            previous_state: null,
            requested_by: "requester-1",
            approved_by: null,
            status: "pending",
            decision_note: null,
            expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            created_at: new Date().toISOString(),
            decided_at: null,
            executed_at: null,
          },
        ]);
      }

      if (url.includes("/rest/v1/admin_approval_requests") && method === "PATCH") {
        return Response.json([
          {
            id: "del-1",
            action_key: "patients.delete",
            target_project: "patient",
            target_id: "pat-99",
            summary: "Erase pat-99",
            reason: "Verified user GDPR/DPDP erasure request",
            payload: { patient_id: "pat-99" },
            previous_state: null,
            requested_by: "requester-1",
            approved_by: "owner-2",
            status: "approved",
            decision_note: null,
            created_at: new Date().toISOString(),
            decided_at: new Date().toISOString(),
            executed_at: null,
          },
        ]);
      }

      return Response.json([]);
    });

    const suspendRes = await app.fetch(
      new Request("https://localhost/api/patients/pat-99/status", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Medlive-Dev-Admin-Email": "owner@medlive.in" },
        body: JSON.stringify({ action: "suspend", reason: "Abuse investigation hold" }),
      }),
      devEnv,
    );
    expect(suspendRes.status).toBe(200);
    expect(authCalls.some((c) => c.includes("PUT https://patient.example.supabase.co/auth/v1/admin/users/pat-99") && c.includes("876000h"))).toBe(true);

    const reactivateRes = await app.fetch(
      new Request("https://localhost/api/patients/pat-99/status", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Medlive-Dev-Admin-Email": "owner@medlive.in" },
        body: JSON.stringify({ action: "reactivate", reason: "Cleared verification" }),
      }),
      devEnv,
    );
    expect(reactivateRes.status).toBe(200);
    expect(authCalls.some((c) => c.includes("PUT https://patient.example.supabase.co/auth/v1/admin/users/pat-99") && c.includes('"none"'))).toBe(true);

    const deleteRes = await app.fetch(
      new Request("https://localhost/api/security/approvals/del-1/decide", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Medlive-Dev-Admin-Email": "owner@medlive.in" },
        body: JSON.stringify({ decision: "approve", note: "Approved erasure" }),
      }),
      devEnv,
    );
    expect(deleteRes.status).toBe(200);
    expect(deletedTables).toContain("patient_profiles");
    expect(deletedTables).toContain("patient_health_records");
    expect(deletedTables).toContain("support_requests");
    expect(authCalls.some((c) => c.startsWith("DELETE https://patient.example.supabase.co/auth/v1/admin/users/pat-99"))).toBe(true);
  });

  it("provisions invited admin_users row and allows token acceptance to activate access", async () => {
    const adminUsers: Record<string, Record<string, unknown>> = {
      "owner@medlive.in": {
        id: "owner-1",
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
    };
    const invitations: Array<Record<string, unknown>> = [];
    let issuedToken = "";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(requestUrl(input));
      const method = init?.method ?? "GET";
      const bodyObj = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};

      if (url.pathname === "/rest/v1/admin_users") {
        if (method === "GET") {
          const emailFilter = url.searchParams.get("email")?.replace(/^eq\./, "") ?? "";
          return Response.json(adminUsers[emailFilter] ? [adminUsers[emailFilter]] : []);
        }
        if (method === "POST") {
          const email = String(bodyObj.email);
          const created = { id: "new-admin-1", ...bodyObj, created_at: new Date().toISOString() };
          adminUsers[email] = created;
          return Response.json([created]);
        }
        if (method === "PATCH") {
          const emailFilter = url.searchParams.get("email")?.replace(/^eq\./, "") ?? "";
          if (adminUsers[emailFilter]) {
            Object.assign(adminUsers[emailFilter], bodyObj);
            return Response.json([adminUsers[emailFilter]]);
          }
          return Response.json([]);
        }
      }

      if (url.pathname === "/auth/v1/invite" && method === "POST") {
        const redirect = url.searchParams.get("redirect_to") ?? "";
        issuedToken = new URL(redirect).searchParams.get("invite_token") ?? "";
        return Response.json({ id: "auth-invited-1", email: "newops@medlive.in" });
      }

      if (url.pathname === "/rest/v1/admin_invitations") {
        if (method === "POST") {
          const row = { id: "inv-1", expires_at: new Date(Date.now() + 3600_000).toISOString(), ...bodyObj };
          invitations.push(row);
          return Response.json([row]);
        }
        if (method === "PATCH") {
          const email = url.searchParams.get("email")?.replace(/^eq\./, "");
          const hash = url.searchParams.get("token_hash")?.replace(/^eq\./, "");
          const match = invitations.find((i) => i.email === email && i.token_hash === hash && i.status === "pending");
          if (!match) return Response.json([]);
          Object.assign(match, bodyObj);
          return Response.json([match]);
        }
      }

      return Response.json([]);
    });

    const inviteRes = await app.fetch(
      new Request("https://localhost/api/security/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Medlive-Dev-Admin-Email": "owner@medlive.in" },
        body: JSON.stringify({ email: "newops@medlive.in", full_name: "New Ops", role_key: "operations_admin" }),
      }),
      devEnv,
    );
    expect(inviteRes.status).toBe(201);
    const invitePayload = (await inviteRes.json()) as { invitation_sent: boolean; email: string; role_key: string };
    expect(invitePayload.invitation_sent).toBe(true);
    expect(invitePayload.email).toBe("newops@medlive.in");
    expect(invitePayload.role_key).toBe("operations_admin");
    expect("invite_token" in invitePayload).toBe(false);
    expect(issuedToken.length).toBeGreaterThanOrEqual(32);
    expect(adminUsers["newops@medlive.in"]?.status).toBe("invited");

    // Before acceptance, /api/me returns invitation_pending: true
    const preMe = await app.fetch(
      new Request("https://localhost/api/me", {
        headers: { "X-Medlive-Dev-Admin-Email": "newops@medlive.in" },
      }),
      devEnv,
    );
    expect(preMe.status).toBe(403);
    expect((await preMe.json() as { invitation_pending?: boolean }).invitation_pending).toBe(true);

    // Accepting with the issued token activates the account
    const acceptRes = await app.fetch(
      new Request("https://localhost/api/security/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Medlive-Dev-Admin-Email": "newops@medlive.in" },
        body: JSON.stringify({ token: issuedToken }),
      }),
      devEnv,
    );
    expect(acceptRes.status).toBe(200);
    expect(adminUsers["newops@medlive.in"]?.status).toBe("active");

    // Now /api/me succeeds
    const postMe = await app.fetch(
      new Request("https://localhost/api/me", {
        headers: { "X-Medlive-Dev-Admin-Email": "newops@medlive.in" },
      }),
      devEnv,
    );
    expect(postMe.status).toBe(200);
  });

  it("publishes config updates with live_banners and mirrors them to doctor app_remote_configs", async () => {
    const captured: {
      adminConfig?: Record<string, unknown>;
      remoteConfig?: Record<string, unknown>;
    } = {};

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(requestUrl(input));
      const method = init?.method ?? "GET";
      const bodyText = typeof init?.body === "string" ? init.body : "";
      const bodyObj = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};

      if (url.pathname === "/rest/v1/admin_users") {
        return Response.json([
          {
            id: "owner-1",
            email: "owner@medlive.in",
            full_name: "Owner",
            role_key: "owner_root",
            status: "active",
            passkey_enrolled: true,
            mfa_enforced: true,
            access_expires_at: null,
            session_revoked_at: null,
            last_login_at: null,
            last_mfa_at: new Date().toISOString(),
            created_at: new Date().toISOString(),
          },
        ]);
      }

      if (url.pathname === "/rest/v1/admin_app_configs" && method === "GET") {
        return Response.json([
          {
            version_num: 1,
            is_active: true,
            config: {
              consultation_fee_paise: 20000,
              doctor_payout_pct: 80,
              live_banners: [],
            },
          },
        ]);
      }

      if (url.pathname === "/rest/v1/rpc/admin_create_active_app_config_version" && method === "POST") {
        captured.adminConfig = bodyObj;
        return Response.json({
          id: "cfg-2",
          app_target: bodyObj.p_app_target,
          version_num: 2,
          is_active: true,
          config: bodyObj.p_config,
          change_summary: bodyObj.p_change_summary,
          approval_id: bodyObj.p_approval_id,
          created_by: bodyObj.p_created_by,
        });
      }

      if (url.pathname === "/rest/v1/app_remote_configs" && method === "POST") {
        captured.remoteConfig = bodyObj;
        return Response.json([bodyObj]);
      }

      return Response.json([]);
    });

    const banners = [
      {
        title: "Monsoon Fever Clinic",
        cta_label: "Consult Now",
        cta_action: "call_doctor",
        footer: "Instant audio doctor in 30s",
        tone: "teal",
        is_live: true,
        live_label: "LIVE",
      },
    ];

    const res = await app.fetch(
      new Request("https://localhost/api/config/update", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Medlive-Dev-Admin-Email": "owner@medlive.in" },
        body: JSON.stringify({
          app_target: "medlive_patient",
          change_summary: "Update home live banner",
          config: {
            maintenance_mode: false,
            emergency_banner: "",
            min_supported_version: "1.0.0",
            carecore_ai_enabled: true,
            walk_and_earn_enabled: true,
            consultation_fee_paise: 20000,
            doctor_payout_pct: 80,
            live_banners: banners,
          },
        }),
      }),
      devEnv,
    );

    expect(res.status).toBe(200);
    expect(captured.adminConfig?.p_app_target).toBe("medlive_patient");
    expect((captured.adminConfig?.p_config as { live_banners?: unknown })?.live_banners).toEqual(banners);
    expect(captured.remoteConfig?.app_target).toBe("medlive_patient");
    expect((captured.remoteConfig?.config as { live_banners?: unknown })?.live_banners).toEqual(banners);
  });
});
