import type { Env } from "../env";

export interface SupabaseTargetConfig {
  name: "admin" | "patient" | "doctor";
  url?: string;
  serviceRoleKey?: string;
}

export class SupabaseProjectClient {
  private readonly url: string | null;
  private readonly key: string | null;
  readonly name: "admin" | "patient" | "doctor";

  constructor(config: SupabaseTargetConfig) {
    this.name = config.name;
    this.url = config.url?.trim().replace(/\/+$/, "") || null;
    this.key = config.serviceRoleKey?.trim() || null;
  }

  get isConfigured(): boolean {
    return Boolean(this.url && this.key);
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    if (!this.key) {
      throw new Error(`${this.name} Supabase service-role credential is not configured.`);
    }
    return {
      apikey: this.key,
      Authorization: `Bearer ${this.key}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...extra,
    };
  }

  async select<T>(
    table: string,
    query: Record<string, string> = {},
  ): Promise<T[]> {
    if (!this.url || !this.key) return [];
    const target = new URL(`${this.url}/rest/v1/${table}`);
    for (const [k, v] of Object.entries(query)) {
      target.searchParams.set(k, v);
    }
    const res = await fetch(target.toString(), { headers: this.headers() });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} query ${table} failed (${res.status}): ${text.slice(0, 180)}`);
    }
    return (await res.json()) as T[];
  }

  async insert<T>(
    table: string,
    payload: Record<string, unknown> | Record<string, unknown>[],
  ): Promise<T[]> {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const res = await fetch(`${this.url}/rest/v1/${table}`, {
      method: "POST",
      headers: this.headers({ Prefer: "return=representation" }),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} insert ${table} failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return (await res.json()) as T[];
  }

  async update<T>(
    table: string,
    filters: Record<string, string>,
    patch: Record<string, unknown>,
  ): Promise<T[]> {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const target = new URL(`${this.url}/rest/v1/${table}`);
    for (const [k, v] of Object.entries(filters)) {
      target.searchParams.set(k, v);
    }
    const res = await fetch(target.toString(), {
      method: "PATCH",
      headers: this.headers({ Prefer: "return=representation" }),
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} update ${table} failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return (await res.json()) as T[];
  }

  async upsert<T>(
    table: string,
    payload: Record<string, unknown> | Record<string, unknown>[],
    onConflict?: string,
  ): Promise<T[]> {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const target = new URL(`${this.url}/rest/v1/${table}`);
    if (onConflict) {
      target.searchParams.set("on_conflict", onConflict);
    }
    const res = await fetch(target.toString(), {
      method: "POST",
      headers: this.headers({ Prefer: "resolution=merge-duplicates,return=representation" }),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} upsert ${table} failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return (await res.json()) as T[];
  }

  async delete(table: string, filters: Record<string, string>): Promise<void> {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const target = new URL(`${this.url}/rest/v1/${table}`);
    for (const [k, v] of Object.entries(filters)) {
      target.searchParams.set(k, v);
    }
    const res = await fetch(target.toString(), {
      method: "DELETE",
      headers: this.headers(),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} delete ${table} failed (${res.status}): ${text.slice(0, 200)}`);
    }
  }

  async inviteAuthUserByEmail(
    email: string,
    metadata: Record<string, unknown>,
    redirectTo: string,
  ): Promise<{ id: string; email: string | null }> {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const target = new URL(`${this.url}/auth/v1/invite`);
    target.searchParams.set("redirect_to", redirectTo);
    const res = await fetch(target.toString(), {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ email, data: metadata }),
    });
    const body = await res.json().catch(() => ({})) as {
      id?: string; email?: string | null; msg?: string; message?: string; error_description?: string;
    };
    if (!res.ok || !body.id) {
      throw new Error(body.msg || body.message || body.error_description || `${this.name} Auth invitation failed (${res.status}).`);
    }
    return { id: body.id, email: body.email ?? email };
  }

  async pingAuth(): Promise<{ configured: boolean; healthy: boolean; latencyMs: number | null; detail: string }> {
    if (!this.url || !this.key) {
      return { configured: false, healthy: false, latencyMs: null, detail: "Missing project URL or service-role secret" };
    }
    const start = Date.now();
    try {
      const res = await fetch(`${this.url}/auth/v1/admin/users?page=1&per_page=1`, {
        method: "GET",
        headers: { apikey: this.key, Authorization: `Bearer ${this.key}`, Accept: "application/json" },
      });
      return {
        configured: true,
        healthy: res.ok,
        latencyMs: Date.now() - start,
        detail: res.ok ? "Supabase Auth Admin API responding" : `Auth API HTTP ${res.status}`,
      };
    } catch {
      return { configured: true, healthy: false, latencyMs: Date.now() - start, detail: "Auth API unreachable" };
    }
  }
  async getAuthUser(userId: string): Promise<{
    id: string;
    email: string | null;
    phone: string | null;
    created_at: string | null;
    email_confirmed_at: string | null;
    phone_confirmed_at: string | null;
    last_sign_in_at: string | null;
    banned_until: string | null;
  } | null> {
    if (!this.url || !this.key) return null;
    try {
      const res = await fetch(`${this.url}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: "GET",
        headers: this.headers(),
      });
      if (!res.ok) return null;
      const u = (await res.json()) as Record<string, unknown>;
      return {
        id: String(u.id ?? userId),
        email: u.email ? String(u.email) : null,
        phone: u.phone ? String(u.phone) : null,
        created_at: u.created_at ? String(u.created_at) : null,
        email_confirmed_at: u.email_confirmed_at ? String(u.email_confirmed_at) : null,
        phone_confirmed_at: u.phone_confirmed_at ? String(u.phone_confirmed_at) : null,
        last_sign_in_at: u.last_sign_in_at ? String(u.last_sign_in_at) : null,
        banned_until: u.banned_until ? String(u.banned_until) : null,
      };
    } catch {
      return null;
    }
  }

  async setAuthUserBan(userId: string, banDuration: "876000h" | "none"): Promise<void> {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const res = await fetch(`${this.url}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: "PUT",
      headers: this.headers(),
      body: JSON.stringify({ ban_duration: banDuration }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} auth ban update failed (${res.status}): ${text.slice(0, 200)}`);
    }
    if (banDuration !== "none") {
      // Best-effort session revocation on GoTrue alongside the active ban
      await fetch(`${this.url}/auth/v1/admin/users/${encodeURIComponent(userId)}/logout`, {
        method: "POST",
        headers: this.headers(),
      }).catch(() => undefined);
    }
  }

  async deleteAuthUser(userId: string): Promise<void> {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const res = await fetch(`${this.url}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: "DELETE",
      headers: this.headers(),
    });
    if (!res.ok && res.status !== 404) {
      const text = await res.text();
      throw new Error(`${this.name} auth user deletion failed (${res.status}): ${text.slice(0, 200)}`);
    }
  }

  async rpc<T>(fnName: string, args: Record<string, unknown> = {}): Promise<T> {
    if (!this.url || !this.key) {
      throw new Error(`${this.name} Supabase is not configured.`);
    }
    const res = await fetch(`${this.url}/rest/v1/rpc/${fnName}`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(args),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${this.name} rpc ${fnName} failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return (await res.json()) as T;
  }

  async ping(): Promise<{ configured: boolean; healthy: boolean; latencyMs: number | null; detail: string }> {
    if (!this.url || !this.key) {
      return {
        configured: false,
        healthy: false,
        latencyMs: null,
        detail: "Missing project URL or service-role secret",
      };
    }
    const start = Date.now();
    try {
      const res = await fetch(`${this.url}/rest/v1/`, {
        method: "GET",
        headers: { apikey: this.key, Authorization: `Bearer ${this.key}` },
      });
      return {
        configured: true,
        healthy: res.ok,
        latencyMs: Date.now() - start,
        detail: res.ok ? "Connected" : `HTTP ${res.status}`,
      };
    } catch {
      return {
        configured: true,
        healthy: false,
        latencyMs: Date.now() - start,
        detail: "Network unreachable",
      };
    }
  }
}

export interface ProjectClients {
  admin: SupabaseProjectClient;
  patient: SupabaseProjectClient;
  doctor: SupabaseProjectClient;
}

export function createProjectClients(env: Env): ProjectClients {
  return {
    admin: new SupabaseProjectClient({
      name: "admin",
      url: env.ADMIN_SUPABASE_URL,
      serviceRoleKey: env.ADMIN_SUPABASE_SERVICE_ROLE_KEY,
    }),
    patient: new SupabaseProjectClient({
      name: "patient",
      url: env.PATIENT_SUPABASE_URL,
      serviceRoleKey: env.PATIENT_SUPABASE_SERVICE_ROLE_KEY,
    }),
    doctor: new SupabaseProjectClient({
      name: "doctor",
      url: env.DOCTOR_SUPABASE_URL,
      serviceRoleKey: env.DOCTOR_SUPABASE_SERVICE_ROLE_KEY,
    }),
  };
}

const REDACTED_KEYS = new Set([
  "service_role_key",
  "serviceRoleKey",
  "access_token",
  "refresh_token",
  "password",
  "token_hash",
  "secret",
]);

export function redactSensitiveValues<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveValues(item)) as unknown as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitiveValues(v);
      }
    }
    return out as T;
  }
  return value;
}
