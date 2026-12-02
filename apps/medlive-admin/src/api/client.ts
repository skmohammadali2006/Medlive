const API_BASE = (import.meta.env.VITE_ADMIN_API_BASE_URL ?? "").replace(/\/+$/, "");

let devAdminEmail = localStorage.getItem("medlive_dev_admin_email") || "owner@medlive.in";

export const DEV_SWITCHER_ENABLED = import.meta.env.VITE_ENABLE_DEV_SWITCHER === "true";

export function getDevAdminEmail(): string {
  return devAdminEmail;
}

export function setDevAdminEmail(email: string): void {
  devAdminEmail = email;
  localStorage.setItem("medlive_dev_admin_email", email);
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

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }
  if (DEV_SWITCHER_ENABLED) {
    headers.set("X-Medlive-Dev-Admin-Email", devAdminEmail);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as {
      error?: string;
      requires_fresh_mfa?: boolean;
      invitation_pending?: boolean;
    };
    throw new ApiError(
      res.status,
      errBody.error ?? `Request failed (${res.status})`,
      Boolean(errBody.requires_fresh_mfa),
      Boolean(errBody.invitation_pending),
    );
  }

  const ct = res.headers.get("Content-Type") ?? "";
  if (ct.includes("text/csv")) {
    return (await res.text()) as unknown as T;
  }
  return (await res.json()) as T;
}

export function formatInr(paise: number | null | undefined): string {
  const value = Number(paise ?? 0) / 100;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function shortId(id: string | null | undefined): string {
  if (!id) return "—";
  return id.length > 10 ? `${id.slice(0, 8)}…` : id;
}

export function badgeTone(status: string | null | undefined): "success" | "warning" | "danger" | "info" | "neutral" {
  const s = (status ?? "").toLowerCase();
  if (["verified", "completed", "approved", "executed", "active", "sent", "resolved", "cleared", "success", "true"].includes(s)) {
    return "success";
  }
  if (["pending", "under_review", "requested", "offered", "searching", "scheduled", "acknowledged", "in_progress"].includes(s)) {
    return "warning";
  }
  if (["rejected", "failed", "suspended", "revoked", "blocked", "critical", "frozen", "denied", "expired", "cancelled"].includes(s)) {
    return "danger";
  }
  if (["queued_approval", "accepted", "warned", "draft"].includes(s)) {
    return "info";
  }
  return "neutral";
}
