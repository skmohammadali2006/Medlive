import { describe, expect, it } from "vitest";
import { hasPermission, ROLE_PERMISSION_MATRIX } from "@medlive/admin-shared";
import { redactSensitiveValues } from "../src/clients/supabase";
import type { Env } from "../src/env";
import { verifyCloudflareAccessAssertion } from "../src/security/cloudflareAccess";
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
    const devEnv: Env = {
      ...baseEnv,
      ENVIRONMENT: "development",
      ALLOW_DEV_ACCESS_BYPASS: "true",
    };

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
