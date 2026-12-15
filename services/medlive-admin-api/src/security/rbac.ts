import {
  ROLE_PERMISSION_MATRIX,
  permissionMeta,
  type AdminIdentity,
  type AdminModuleKey,
  type AdminRoleKey,
  type AdminUserRecord,
  type ApprovalRequestRecord,
  type PermissionKey,
} from "@medlive/admin-shared";
import type { ProjectClients } from "../clients/supabase";
import type { Env } from "../env";
import { verifyCloudflareAccessAssertion, type VerifiedAccessClaims } from "./cloudflareAccess";

export interface AdminRequestContext {
  env: Env;
  clients: ProjectClients;
  claims: VerifiedAccessClaims;
  identity: AdminIdentity;
  ipAddress: string | null;
}

interface OverrideRow {
  permission_key: PermissionKey;
  effect: "allow" | "deny";
  expires_at: string | null;
}

export class AuthorizationError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function resolveEffectivePermissions(
  roleKey: AdminRoleKey,
  overrides: OverrideRow[],
  nowMs = Date.now(),
  grantedBasePermissions: PermissionKey[] = ROLE_PERMISSION_MATRIX[roleKey] ?? [],
): PermissionKey[] {
  // Production supplies the DB role grants. The static matrix remains a dev/test default.
  const base = new Set<PermissionKey>(grantedBasePermissions);
  for (const ov of overrides) {
    if (ov.expires_at && new Date(ov.expires_at).getTime() <= nowMs) continue;
    if (ov.effect === "allow") base.add(ov.permission_key);
    else if (ov.effect === "deny") base.delete(ov.permission_key);
  }
  return Array.from(base);
}

export async function recordAuditLog(
  clients: ProjectClients,
  params: {
    admin: { id: string | null; email: string; role_key: string } | null;
    action: string;
    moduleKey: AdminModuleKey;
    targetProject?: "patient" | "doctor" | "admin" | "cloudflare" | "system";
    targetId?: string | null;
    previousValue?: Record<string, unknown> | null;
    newValue?: Record<string, unknown> | null;
    reason?: string | null;
    approvalId?: string | null;
    ipAddress?: string | null;
    result: "success" | "denied" | "failed" | "queued_approval";
    errorDetail?: string | null;
  },
): Promise<void> {
  if (!clients.admin.isConfigured) return;
  try {
    await clients.admin.insert("admin_audit_logs", {
      admin_user_id: params.admin?.id ?? null,
      admin_email: params.admin?.email ?? "unknown",
      admin_role: params.admin?.role_key ?? "unassigned",
      action: params.action,
      module_key: params.moduleKey,
      target_project: params.targetProject ?? "admin",
      target_id: params.targetId ?? null,
      previous_value: params.previousValue ?? null,
      new_value: params.newValue ?? null,
      reason: params.reason ?? null,
      approval_id: params.approvalId ?? null,
      ip_address: params.ipAddress ?? null,
      result: params.result,
      error_detail: params.errorDetail ?? null,
    });
  } catch (err) {
    console.error("Failed to append admin audit log:", err);
  }
}

export async function authenticateAdminRequest(
  req: Request,
  env: Env,
  clients: ProjectClients,
  opts: { allowInvitedUser?: boolean } = {},
): Promise<AdminRequestContext> {
  const ipAddress =
    req.headers.get("CF-Connecting-IP") ??
    req.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ??
    null;

  const isProd = (env.ENVIRONMENT ?? "production").toLowerCase() === "production";
  const bearer = req.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";

  let claims: VerifiedAccessClaims;
  let verifiedCloudflareEmail: string | null = null;
  let authUserLastSignInAt: string | null = null;
  if (!bearer && !isProd && env.ALLOW_DEV_ACCESS_BYPASS === "true") {
    const devEmail = req.headers.get("X-Medlive-Dev-Admin-Email")?.trim().toLowerCase() ?? "";
    if (!devEmail || !devEmail.includes("@")) {
      throw new AuthorizationError(401, "Sign in with your Medlive admin account.");
    }
    claims = {
      email: devEmail,
      sub: `dev-${devEmail}`,
      // Match verifyCloudflareAccessAssertion's explicitly local-only dev fixture.
      // This bypass is impossible in production because isProd must be false.
      accessSub: `dev-${devEmail}`,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      authMethod: "passkey_webauthn",
      mfaVerified: true,
      mfaAgeSeconds: 12,
      country: "IN",
      jwtId: "local-dev-assertion",
    };
  } else {
    let accessClaims: VerifiedAccessClaims | null = null;
    const accessAssertion = req.headers.get("Cf-Access-Jwt-Assertion")?.trim() ?? "";
    if (isProd || accessAssertion) {
      try {
        accessClaims = await verifyCloudflareAccessAssertion(req, env);
      verifiedCloudflareEmail = accessClaims.email.trim().toLowerCase();
      } catch {
        throw new AuthorizationError(401, "Cloudflare Access authentication or MFA verification failed. Sign in again.");
      }
    }
    if (!bearer) throw new AuthorizationError(401, "A valid Medlive admin session is required.");
    if (!env.ADMIN_SUPABASE_URL || !env.ADMIN_SUPABASE_SERVICE_ROLE_KEY) {
      throw new AuthorizationError(503, "Medlive Admin authentication is not configured.");
    }

    const userResponse = await fetch(`${env.ADMIN_SUPABASE_URL.replace(/\/+$/, "")}/auth/v1/user`, {
      headers: {
        apikey: env.ADMIN_SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${bearer}`,
        Accept: "application/json",
      },
    });
    if (!userResponse.ok) {
      throw new AuthorizationError(401, "Your Medlive session is invalid or expired. Sign in again.");
    }
    const authUser = (await userResponse.json()) as { id?: string; email?: string; last_sign_in_at?: string | null };
    authUserLastSignInAt = authUser.last_sign_in_at ?? null;
    const email = (authUser.email ?? "").trim().toLowerCase();
    if (!authUser.id || !email) {
      throw new AuthorizationError(401, "The authenticated account does not have a verified email.");
    }
    const cloudflareIdentityEmail = (env.CF_ACCESS_IDENTITY_EMAIL_SECRET ?? "").trim().toLowerCase();
    const medliveAdminIdentityEmail = (env.ADMIN_IDENTITY_EMAIL_SECRET ?? "").trim().toLowerCase();
    const explicitlyMappedIdentity =
      Boolean(cloudflareIdentityEmail && medliveAdminIdentityEmail) &&
      accessClaims?.email === cloudflareIdentityEmail &&
      email === medliveAdminIdentityEmail;

    // Permit only the configured one-to-one Cloudflare-to-Medlive identity pair.
    // All other cross-email combinations remain denied.
    if (accessClaims && accessClaims.email !== email && !explicitlyMappedIdentity) {
      throw new AuthorizationError(403, "Your Cloudflare Access identity does not match your Medlive admin account.");
    }
    claims = accessClaims
      ? { ...accessClaims, email, sub: authUser.id }
      : {
          email,
          sub: authUser.id,
              accessSub: "",
          issuedAt: "",
          expiresAt: "",
          authMethod: "email_password",
          mfaVerified: false,
          mfaAgeSeconds: null,
          country: req.headers.get("CF-IPCountry") ?? null,
          jwtId: null,
        };
  }

  if (!clients.admin.isConfigured) {
    if (!isProd && env.ALLOW_DEV_ACCESS_BYPASS === "true") {
      const roleKey: AdminRoleKey = "owner_root";
      const demoAdmin: AdminUserRecord = {
        id: "00000000-0000-0000-0000-000000000001",
        email: claims.email,
        full_name: "Medlive Owner (Local Dev)",
        role_key: roleKey,
        status: "active",
        passkey_enrolled: false,
        mfa_enforced: false,
        access_expires_at: null,
        session_revoked_at: null,
        last_login_at: new Date().toISOString(),
        last_mfa_at: null,
        created_at: new Date().toISOString(),
      };
      return {
        env, clients, claims, ipAddress,
        identity: {
          admin: demoAdmin,
          effectivePermissions: [...ROLE_PERMISSION_MATRIX[roleKey]],
          cfAccess: {
            authenticated: true,
            email: claims.email,
            authMethod: claims.authMethod,
            mfaVerified: claims.mfaVerified,
            mfaAgeSeconds: claims.mfaAgeSeconds,
            country: claims.country,
          },
          pendingApprovalsCount: 0,
        },
      };
    }
    throw new AuthorizationError(503, "Admin Control Plane database is not configured.");
  }

  const users = await clients.admin.select<AdminUserRecord>("admin_users", {
    email: `eq.${claims.email}`,
    limit: "1",
  });
  const admin = users[0];
  if (!admin) {
    await recordAuditLog(clients, {
      admin: { id: null, email: claims.email, role_key: "uninvited" },
      action: "admin.login_denied_uninvited",
      moduleKey: "security",
      targetProject: "admin",
      targetId: claims.email,
      ipAddress,
      result: "denied",
      errorDetail: "Email is not present in invited admin_users directory",
    });
    throw new AuthorizationError(403, "This email is not registered as a Medlive administrator.");
  }

  const nowMs = Date.now();
  if (admin.access_expires_at && new Date(admin.access_expires_at).getTime() <= nowMs) {
    throw new AuthorizationError(403, "Temporary administrator access has expired.");
  }
  if (isProd && admin.session_revoked_at) {
    const revokedAtMs = new Date(admin.session_revoked_at).getTime();
    const passwordSignInMs = authUserLastSignInAt ? new Date(authUserLastSignInAt).getTime() : 0;
    const biometricSignInMs = new Date(claims.issuedAt).getTime();
    if (
      !Number.isFinite(revokedAtMs) ||
      !Number.isFinite(passwordSignInMs) ||
      !Number.isFinite(biometricSignInMs) ||
      passwordSignInMs <= revokedAtMs ||
      biometricSignInMs <= revokedAtMs
    ) {
      throw new AuthorizationError(401, "All previous sessions were revoked. Sign in again with your Medlive password and biometric verification.");
    }
  }

  if (admin.status !== "active") {
    if (admin.status === "invited" && opts.allowInvitedUser) {
      return {
        env, clients, claims, ipAddress,
        identity: {
          admin,
          effectivePermissions: [],
          cfAccess: {
            authenticated: true,
            email: claims.email,
            authMethod: claims.authMethod,
            mfaVerified: claims.mfaVerified,
            mfaAgeSeconds: claims.mfaAgeSeconds,
            country: claims.country,
          },
          pendingApprovalsCount: 0,
        },
      };
    }
    if (admin.status === "invited") {
      throw new AuthorizationError(
        403,
        "Administrator invitation is pending acceptance.",
        "INVITATION_PENDING",
      );
    }
    throw new AuthorizationError(403, `Administrator account status is '${admin.status}'.`);
  }

  if (isProd) {
    if (!claims.mfaVerified || !claims.jwtId || !claims.accessSub || !claims.issuedAt || !claims.expiresAt) {
      throw new AuthorizationError(401, "A fresh Cloudflare biometric session is required. Sign in again.");
    }

    let shouldBindCloudflareSubject = false;
    if (admin.cf_access_sub) {
      if (admin.cf_access_sub !== claims.accessSub) {
        throw new AuthorizationError(403, "This Cloudflare identity is not bound to the assigned Medlive staff account.");
      }
    } else {
      const configuredAccessEmail = (env.CF_ACCESS_IDENTITY_EMAIL_SECRET ?? "").trim().toLowerCase();
      const configuredAdminEmail = (env.ADMIN_IDENTITY_EMAIL_SECRET ?? "").trim().toLowerCase();
      const configuredAccessSubject = (env.CF_ACCESS_IDENTITY_SUB_SECRET ?? "").trim();
      const explicitlyPinnedOwner =
        admin.role_key === "owner_root" &&
        Boolean(configuredAccessEmail && configuredAdminEmail && configuredAccessSubject) &&
        verifiedCloudflareEmail === configuredAccessEmail &&
        admin.email.toLowerCase() === configuredAdminEmail &&
        claims.accessSub === configuredAccessSubject;
      if (!explicitlyPinnedOwner) {
        throw new AuthorizationError(403, "This administrator has no trusted Cloudflare identity binding. Configure the exact Cloudflare subject before access is enabled.");
      }
      shouldBindCloudflareSubject = true;
    }

    let newSessionRegistered = false;
    const existingSessions = await clients.admin.select<{
      id: string;
      expires_at: string;
      revoked_at: string | null;
    }>("admin_sessions", {
      cf_access_jwt_id: `eq.${claims.jwtId}`,
      select: "id,expires_at,revoked_at",
      limit: "1",
    });

    const activeSession = existingSessions[0];
    if (activeSession) {
      if (activeSession.revoked_at) {
        throw new AuthorizationError(401, "This administrator device session has been revoked. Sign in again.");
      }
      if (new Date(activeSession.expires_at).getTime() <= nowMs) {
        throw new AuthorizationError(401, "This administrator device session has expired. Sign in again.");
      }
    } else {
      const sessionRecord = {
        admin_user_id: admin.id,
        cf_access_jwt_id: claims.jwtId,
        device_label: (req.headers.get("User-Agent") ?? "Unknown browser/device").slice(0, 240),
        auth_method: claims.authMethod,
        ip_address: ipAddress,
        mfa_verified_at: claims.issuedAt,
        expires_at: claims.expiresAt,
      };
      try {
        await clients.admin.insert("admin_sessions", sessionRecord);
        newSessionRegistered = true;
      } catch {
        // A parallel first request may have inserted this same unique Cloudflare JWT.
        const racedSession = await clients.admin.select<{ id: string; expires_at: string; revoked_at: string | null }>(
          "admin_sessions",
          { cf_access_jwt_id: `eq.${claims.jwtId}`, select: "id,expires_at,revoked_at", limit: "1" },
        );
        if (!racedSession[0] || racedSession[0].revoked_at || new Date(racedSession[0].expires_at).getTime() <= nowMs) {
          throw new AuthorizationError(401, "The administrator device session could not be registered. Sign in again.");
        }
      }
    }

    if (shouldBindCloudflareSubject || newSessionRegistered || !admin.passkey_enrolled || !admin.last_mfa_at) {
      await clients.admin.update("admin_users", { id: `eq.${admin.id}` }, {
        ...(shouldBindCloudflareSubject ? { cf_access_sub: claims.accessSub } : {}),
        passkey_enrolled: true,
        last_mfa_at: claims.issuedAt,
        last_login_at: authUserLastSignInAt ?? new Date(nowMs).toISOString(),
      });
    }
  }

  const [rolePermissionRows, overrides, pendingApprovals] = await Promise.all([
    clients.admin.select<{ permission_key: PermissionKey }>("admin_role_permissions", {
      role_key: `eq.${admin.role_key}`,
      select: "permission_key",
    }),
    clients.admin.select<OverrideRow>("admin_user_permission_overrides", {
      admin_user_id: `eq.${admin.id}`,
      select: "permission_key,effect,expires_at",
    }),
    clients.admin.select<{ id: string }>("admin_approval_requests", {
      status: "eq.pending",
      select: "id",
      limit: "50",
    }),
  ]);

  const databaseRoleGrants = rolePermissionRows.map((row) => row.permission_key);
  const baseRoleGrants = databaseRoleGrants.length > 0
    ? databaseRoleGrants
    : (!isProd ? (ROLE_PERMISSION_MATRIX[admin.role_key] ?? []) : []);
  const effectivePermissions = resolveEffectivePermissions(
    admin.role_key,
    overrides,
    nowMs,
    baseRoleGrants,
  );
  return {
    env, clients, claims, ipAddress,
    identity: {
      admin,
      effectivePermissions,
      cfAccess: {
        authenticated: true,
        email: claims.email,
        authMethod: claims.authMethod,
        mfaVerified: claims.mfaVerified,
        mfaAgeSeconds: claims.mfaAgeSeconds,
        country: claims.country,
      },
      pendingApprovalsCount: pendingApprovals.length,
    },
  };
}

export async function enforcePermission(
  ctx: AdminRequestContext,
  permission: PermissionKey,
  opts?: {
    action?: string;
    moduleKey?: AdminModuleKey;
    targetProject?: "patient" | "doctor" | "admin" | "cloudflare" | "system";
    targetId?: string;
  },
): Promise<void> {
  const allowed = ctx.identity.effectivePermissions.includes(permission);
  const meta = permissionMeta(permission);

  if (!allowed) {
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: opts?.action ?? `access_denied.${permission}`,
      moduleKey: opts?.moduleKey ?? meta?.module ?? "security",
      targetProject: opts?.targetProject ?? "admin",
      targetId: opts?.targetId ?? null,
      ipAddress: ctx.ipAddress,
      result: "denied",
      errorDetail: `Missing permission '${permission}' for role '${ctx.identity.admin.role_key}'`,
    });
    throw new AuthorizationError(403, `Permission denied: requires '${permission}'.`);
  }

  if (permission === "records.view_restricted") {
    await recordAuditLog(ctx.clients, {
      admin: ctx.identity.admin,
      action: "records.unscoped_access_blocked",
      moduleKey: "medical_records",
      targetProject: "admin",
      ipAddress: ctx.ipAddress,
      result: "denied",
      errorDetail: "Unscoped medical-record reads are disabled. Use an exact-resource request and two-person approval.",
    });
    throw new AuthorizationError(
      428,
      "Medical records require an exact-resource access request and separate approval. Broad record-list access is disabled.",
    );
  }

  if (meta?.requiresFreshMfa) {
    const mfaAge = ctx.claims.mfaAgeSeconds;
    if (!ctx.claims.mfaVerified || (mfaAge !== null && mfaAge > 900)) {
      await recordAuditLog(ctx.clients, {
        admin: ctx.identity.admin,
        action: opts?.action ?? `mfa_stepup_required.${permission}`,
        moduleKey: opts?.moduleKey ?? meta.module,
        targetProject: opts?.targetProject ?? "admin",
        targetId: opts?.targetId ?? null,
        ipAddress: ctx.ipAddress,
        result: "denied",
        errorDetail: "Fresh passkey / MFA reauthentication required (session older than 15 minutes)",
      });
      throw new AuthorizationError(
        428,
        "Fresh passkey / MFA verification is required before performing this privileged action.",
      );
    }
  }
}

export function assertCanDecideApproval(
  approval: Pick<ApprovalRequestRecord, "requested_by" | "status">,
  deciderAdminId: string,
): void {
  if (approval.status !== "pending") {
    throw new AuthorizationError(409, `Approval request is already '${approval.status}'.`);
  }
  if (approval.requested_by === deciderAdminId) {
    throw new AuthorizationError(
      403,
      "Two-person approval rule: the requesting administrator cannot approve their own high-risk action.",
    );
  }
}

export async function createApprovalRequest(
  ctx: AdminRequestContext,
  params: {
    actionKey: string;
    moduleKey: AdminModuleKey;
    targetProject: "patient" | "doctor" | "admin" | "cloudflare";
    targetId: string;
    summary: string;
    reason: string;
    payload: Record<string, unknown>;
    previousState?: Record<string, unknown> | null;
  },
): Promise<ApprovalRequestRecord> {
  if (!params.reason || params.reason.trim().length < 5) {
    throw new AuthorizationError(400, "A clear operational reason (at least 5 characters) is required.");
  }
  const inserted = await ctx.clients.admin.insert<ApprovalRequestRecord>("admin_approval_requests", {
    action_key: params.actionKey,
    target_project: params.targetProject,
    target_id: params.targetId,
    summary: params.summary,
    reason: params.reason.trim(),
    payload: params.payload,
    previous_state: params.previousState ?? null,
    requested_by: ctx.identity.admin.id,
    status: "pending",
  });
  const row = inserted[0];
  if (!row) {
    throw new Error("Failed to enqueue two-person approval request.");
  }

  await recordAuditLog(ctx.clients, {
    admin: ctx.identity.admin,
    action: `${params.actionKey}.requested`,
    moduleKey: params.moduleKey,
    targetProject: params.targetProject,
    targetId: params.targetId,
    previousValue: params.previousState ?? null,
    newValue: params.payload,
    reason: params.reason.trim(),
    approvalId: row.id,
    ipAddress: ctx.ipAddress,
    result: "queued_approval",
  });
  return row;
}
