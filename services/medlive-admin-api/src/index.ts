import { Hono } from "hono";
import { createProjectClients, redactSensitiveValues } from "./clients/supabase";
import type { Env } from "./env";
import {
  AuthorizationError,
  authenticateAdminRequest,
  type AdminRequestContext,
} from "./security/rbac";
import { overviewRoutes } from "./routes/overviewAndSearch";
import { doctorRoutes, patientRoutes } from "./routes/patientsAndDoctors";
import { consultationRoutes, financeRoutes } from "./routes/consultationsAndFinance";
import {
  analyticsRoutes,
  auditRoutes,
  carecoreRoutes,
  commsRoutes,
  configRoutes,
  infraRoutes,
  recordsRoutes,
  securityRoutes,
  supportRoutes,
  walkEarnRoutes,
} from "./routes/operationsAndGovernance";

type AppEnv = {
  Bindings: Env;
  Variables: { adminCtx: AdminRequestContext };
};

const app = new Hono<AppEnv>();

function resolveAllowedOrigin(reqOrigin: string | undefined, env: Env): string | null {
  if (!reqOrigin) return null;
  const configured = (env.ALLOWED_ADMIN_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (configured.includes(reqOrigin)) {
    return reqOrigin;
  }

  const isProd = (env.ENVIRONMENT ?? "production").toLowerCase() === "production";
  if (!isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(reqOrigin)) {
    return reqOrigin;
  }
  return null;
}

app.use("*", async (c, next) => {
  const origin = resolveAllowedOrigin(c.req.header("Origin"), c.env);
  if (c.req.method === "OPTIONS") {
    const headers: Record<string, string> = {
      "Access-Control-Allow-Methods": "GET,POST,PATCH,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Medlive-Dev-Admin-Email",
      "Access-Control-Expose-Headers": "X-Medlive-Ciphertext-Sha256, X-Medlive-Content-Type, X-Medlive-Envelope-Version",
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    };
    if (origin) {
      headers["Access-Control-Allow-Origin"] = origin;
      headers["Access-Control-Allow-Credentials"] = "true";
    }
    return new Response(null, { status: 204, headers });
  }

  await next();

  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Cache-Control", "no-store");
  c.header("Access-Control-Expose-Headers", "X-Medlive-Ciphertext-Sha256, X-Medlive-Content-Type, X-Medlive-Envelope-Version");
  if (origin) {
    c.header("Access-Control-Allow-Origin", origin);
    c.header("Access-Control-Allow-Credentials", "true");
    c.header("Vary", "Origin");
  }

  // Defense-in-depth redaction of any sensitive key in JSON payloads
  const ct = c.res.headers.get("Content-Type") ?? "";
  if (ct.includes("application/json")) {
    try {
      const cloned = c.res.clone();
      const rawJson = await cloned.json();
      const redacted = redactSensitiveValues(rawJson);
      const nextHeaders = new Headers(c.res.headers);
      nextHeaders.delete("Content-Length");
      c.res = new Response(JSON.stringify(redacted), {
        status: c.res.status,
        headers: nextHeaders,
      });
    } catch {
      // Non-parseable body; leave untouched
    }
  }
});

app.get("/health", (c) => {
  return c.json({
    ok: true,
    service: "medlive-admin-api",
    environment: c.env.ENVIRONMENT ?? "production",
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/*", async (c, next) => {
  const clients = createProjectClients(c.env);
  const adminCtx = await authenticateAdminRequest(c.req.raw, c.env, clients, {
    allowInvitedUser: c.req.path === "/api/security/invitations/accept",
  });
  c.set("adminCtx", adminCtx);
  await next();
});

app.route("/api", overviewRoutes);
app.route("/api/patients", patientRoutes);
app.route("/api/doctors", doctorRoutes);
app.route("/api/consultations", consultationRoutes);
app.route("/api/finance", financeRoutes);
app.route("/api/walk-earn", walkEarnRoutes);
app.route("/api/records", recordsRoutes);
app.route("/api/carecore-ai", carecoreRoutes);
app.route("/api/communications", commsRoutes);
app.route("/api/support", supportRoutes);
app.route("/api/analytics", analyticsRoutes);
app.route("/api/config", configRoutes);
app.route("/api/infrastructure", infraRoutes);
app.route("/api/security", securityRoutes);
app.route("/api/audit", auditRoutes);

app.onError((err, c) => {
  const requestId = (c.req.header("x-request-id") ?? c.req.header("cf-ray") ?? crypto.randomUUID()).slice(0, 128);
  c.header("X-Request-ID", requestId);
  const isProd = (c.env.ENVIRONMENT ?? "production").toLowerCase() === "production";

  if (err instanceof AuthorizationError) {
    console.warn(JSON.stringify({
      event: "admin_api_authorization_error",
      request_id: requestId,
      method: c.req.method,
      path: c.req.path,
      status: err.status,
      error_code: err.code ?? "AUTHORIZATION_DENIED",
    }));
    return c.json(
      {
        error: err.message,
        requires_fresh_mfa: err.status === 428,
        invitation_pending: err.code === "INVITATION_PENDING",
        request_id: requestId,
      },
      err.status as 400 | 401 | 403 | 409 | 428 | 503,
    );
  }

  console.error(JSON.stringify({
    event: "admin_api_unhandled_error",
    request_id: requestId,
    method: c.req.method,
    path: c.req.path,
    error_name: err instanceof Error ? err.name : "UnknownError",
    error_message: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
  }));
  const detail = isProd
    ? "Internal admin authorization service error."
    : err instanceof Error ? err.message : String(err);
  return c.json({ error: detail, request_id: requestId }, 500);
});

app.notFound((c) => c.json({ error: "Admin API endpoint not found." }, 404));

export default app;
