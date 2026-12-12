const API_BASE = (import.meta.env.VITE_ADMIN_API_BASE_URL?.trim() || "").replace(/\/+$/, "");
const SUPABASE_URL = (import.meta.env.VITE_ADMIN_SUPABASE_URL ?? "").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = import.meta.env.VITE_ADMIN_SUPABASE_ANON_KEY ?? "";
const MEDICAL_KEY_BROKER_URL = (() => {
  let url = (import.meta.env.VITE_MEDLIVE_KEY_BROKER_URL ?? "").trim();
  while (url.endsWith("/")) url = url.slice(0, -1);
  return url;
})();
const SESSION_KEY = "medlive_admin_auth_session";
const LEGACY_SESSION_KEY = SESSION_KEY;

// Admin credentials must not survive a browser restart or be stored in persistent localStorage.
try { localStorage.removeItem(LEGACY_SESSION_KEY); } catch { /* storage may be unavailable */ }

type AuthSession = {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  token_type: string;
  user?: { id: string; email?: string };
};

let devAdminEmail = localStorage.getItem("medlive_dev_admin_email") || "owner@medlive.in";
let refreshInFlight: Promise<string | null> | null = null;
export const DEV_SWITCHER_ENABLED = import.meta.env.VITE_ENABLE_DEV_SWITCHER === "true";

export function getDevAdminEmail(): string { return devAdminEmail; }
export function setDevAdminEmail(email: string): void {
  devAdminEmail = email;
  localStorage.setItem("medlive_dev_admin_email", email);
}

function readSession(): AuthSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) as AuthSession : null;
  } catch { return null; }
}
function saveSession(session: AuthSession): void {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}
export function clearAuthSession(): void {
  try { sessionStorage.removeItem(SESSION_KEY); } catch { /* storage may be unavailable */ }
  try { localStorage.removeItem(LEGACY_SESSION_KEY); } catch { /* storage may be unavailable */ }
}

/**
 * Capture the one-time Supabase invitation callback before the React app checks /api/me.
 * Supabase places the verified invite session in the URL fragment. Keep it tab-scoped and
 * remove credentials from the visible URL immediately.
 */
export function captureAuthRedirect(): string {
  const search = new URLSearchParams(window.location.search);
  const invitationToken = search.get("invite_token") ?? "";
  if (invitationToken) {
    search.delete("invite_token");
  }

  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  if (accessToken && refreshToken) {
    const expiresIn = Number(params.get("expires_in") ?? 3600);
    saveSession({
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: params.get("token_type") ?? "bearer",
      expires_at: Math.floor(Date.now() / 1000) + Math.max(60, expiresIn) - 45,
    });
  }

  if (invitationToken || accessToken || refreshToken) {
    const query = search.toString();
    window.history.replaceState(
      {},
      document.title,
      `${window.location.pathname}${query ? `?${query}` : ""}`,
    );
  }

  return invitationToken;
}

export async function setPasswordForInvite(password: string): Promise<void> {
  const token = await getAccessToken();
  if (!token || !SUPABASE_URL || !SUPABASE_ANON_KEY) {
    throw new Error("Open the secure invitation link again before setting your password.");
  }
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    method: "PUT",
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ password }),
  });
  const data = await res.json().catch(() => ({})) as { msg?: string; message?: string; error_description?: string };
  if (!res.ok) {
    throw new Error(data.msg || data.message || data.error_description || "Could not set your Medlive password.");
  }
}

export async function signInWithPassword(email: string, password: string): Promise<void> {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    throw new Error("Medlive login is not configured. Contact the system administrator.");
  }
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
  });
  const data = await res.json().catch(() => ({})) as AuthSession & { msg?: string; message?: string; error_description?: string };
  if (!res.ok || !data.access_token || !data.refresh_token) {
    throw new Error(data.msg || data.message || data.error_description || "Incorrect email or password.");
  }
  saveSession({ ...data, expires_at: Math.floor(Date.now() / 1000) + Number((data as any).expires_in ?? 3600) - 45 });
}

export async function getAccessToken(): Promise<string | null> {
  const session = readSession();
  if (!session?.access_token || !session.refresh_token) return null;
  if (session.expires_at > Math.floor(Date.now() / 1000)) return session.access_token;
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) { clearAuthSession(); return null; }

  if (!refreshInFlight) {
    const refreshToken = session.refresh_token;
    refreshInFlight = (async () => {
      // Another request may already have rotated the session before this
      // request reaches the refresh endpoint.
      const latest = readSession();
      if (!latest?.access_token || !latest.refresh_token) return null;
      if (latest.refresh_token !== refreshToken) return latest.access_token;
      if (latest.expires_at > Math.floor(Date.now() / 1000)) return latest.access_token;

      const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      const data = await res.json().catch(() => ({})) as AuthSession & { expires_in?: number };
      if (!res.ok || !data.access_token || !data.refresh_token) {
        // Do not erase a replacement session installed by sign-in or a newer
        // refresh while this request was in flight.
        if (readSession()?.refresh_token === refreshToken) clearAuthSession();
        return null;
      }
      const next = { ...data, expires_at: Math.floor(Date.now() / 1000) + Number(data.expires_in ?? 3600) - 45 };
      saveSession(next);
      return next.access_token;
    })().finally(() => { refreshInFlight = null; });
  }
  return refreshInFlight;
}

export async function signOut(): Promise<void> {
  const token = await getAccessToken();
  if (token && SUPABASE_URL && SUPABASE_ANON_KEY) {
    await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
      method: "POST",
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
    }).catch(() => undefined);
  }
  clearAuthSession();
}

export class ApiError extends Error {
  readonly status: number;
  readonly requiresFreshMfa: boolean;
  readonly invitationPending: boolean;
  constructor(status: number, message: string, requiresFreshMfa = false, invitationPending = false) {
    super(message);
    this.status = status;
    this.requiresFreshMfa = requiresFreshMfa;
    this.invitationPending = invitationPending;
  }
}

/** Direct, browser-to-broker request for scoped medical key operations.
 * The Admin Cloudflare Worker never receives the unwrapped DEK.
 */
export async function medicalKeyBrokerRequest<T>(
  path: string,
  payload: Record<string, unknown>,
): Promise<T> {
  if (!MEDICAL_KEY_BROKER_URL) {
    throw new Error("The independent medical key broker is not configured for this Admin build.");
  }
  const token = await getAccessToken();
  if (!token) throw new ApiError(401, "Sign in again before accessing an approved medical record.");
  const response = await fetch(`${MEDICAL_KEY_BROKER_URL}${path.startsWith("/") ? path : `/${path}`}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  const body = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) {
    throw new ApiError(response.status, body.error ?? "The secure medical key service rejected this request.");
  }
  return body as T;
}

export async function apiRequestBinary(path: string): Promise<{ bytes: ArrayBuffer; headers: Headers }> {
  const token = await getAccessToken();
  if (!token) throw new ApiError(401, "Sign in again before accessing an approved medical file.");
  const headers = new Headers({
    Authorization: `Bearer ${token}`,
    Accept: "application/octet-stream",
  });
  if (DEV_SWITCHER_ENABLED) headers.set("X-Medlive-Dev-Admin-Email", devAdminEmail);
  const response = await fetch(`${API_BASE}${path.startsWith("/") ? path : `/${path}`}`, {
    method: "GET",
    headers,
    credentials: "include",
    cache: "no-store",
  });
  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({})) as { error?: string };
    if (response.status === 401 && readSession()?.access_token === token) clearAuthSession();
    throw new ApiError(response.status, errorBody.error ?? `Binary file request failed (${response.status}).`);
  }
  if (!(response.headers.get("Content-Type") ?? "").toLowerCase().includes("application/octet-stream")) {
    throw new ApiError(502, "The secure file service returned an unexpected content type.");
  }
  return { bytes: await response.arrayBuffer(), headers: response.headers };
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && init.body) headers.set("Content-Type", "application/json");
  const token = await getAccessToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (DEV_SWITCHER_ENABLED) headers.set("X-Medlive-Dev-Admin-Email", devAdminEmail);

  const res = await fetch(`${API_BASE}${path}`, { ...init, headers, credentials: "include" });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({})) as {
      error?: string; requires_fresh_mfa?: boolean; invitation_pending?: boolean;
    };
    if (res.status === 401 && readSession()?.access_token === token) clearAuthSession();
    throw new ApiError(res.status, errBody.error ?? `Request failed (${res.status})`,
      Boolean(errBody.requires_fresh_mfa), Boolean(errBody.invitation_pending));
  }
  const ct = res.headers.get("Content-Type") ?? "";
  if (ct.includes("text/csv")) return (await res.text()) as unknown as T;
  return (await res.json()) as T;
}

export function formatInr(paise: number | null | undefined): string {
  const value = Number(paise ?? 0) / 100;
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
export function shortId(id: string | null | undefined): string {
  if (!id) return "—";
  return id.length > 10 ? `${id.slice(0, 8)}…` : id;
}
export function badgeTone(status: string | null | undefined): "success" | "warning" | "danger" | "info" | "neutral" {
  const s = (status ?? "").toLowerCase();
  if (["verified", "completed", "approved", "executed", "active", "sent", "resolved", "cleared", "success", "true"].includes(s)) return "success";
  if (["pending", "under_review", "requested", "offered", "searching", "scheduled", "acknowledged", "in_progress"].includes(s)) return "warning";
  if (["rejected", "failed", "suspended", "revoked", "blocked", "critical", "frozen", "denied", "expired", "cancelled"].includes(s)) return "danger";
  if (["queued_approval", "accepted", "warned", "draft"].includes(s)) return "info";
  return "neutral";
}
