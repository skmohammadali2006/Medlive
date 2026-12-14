import type { Env } from "../env";

export interface VerifiedAccessClaims {
  email: string;
  sub: string;
  accessSub: string;
  issuedAt: string;
  expiresAt: string;
  authMethod: string;
  mfaVerified: boolean;
  mfaAgeSeconds: number | null;
  country: string | null;
  jwtId: string | null;
}

interface JwkCacheEntry {
  fetchedAt: number;
  keys: JsonWebKeyWithKid[];
}

interface JsonWebKeyWithKid extends JsonWebKey {
  kid?: string;
}

let jwksCache: JwkCacheEntry | null = null;
const JWKS_TTL_MS = 5 * 60 * 1000;

export function hasBiometricMfaEvidence(amr: string[]): boolean {
  const methods = amr.map((method) => method.trim().toLowerCase());
  // Cloudflare's documented biometric AMR values are face, fpt, iris, retina and vbm.
  // "mfa", "otp", "hwk" and "swk" are not biometric evidence.
  return methods.some((method) => ["face", "fpt", "iris", "retina", "vbm"].includes(method));
}

export function isMfaVerified(amr: string[], accessPolicyMfaEnforced: boolean): boolean {
  return hasBiometricMfaEvidence(amr) || accessPolicyMfaEnforced;
}

export async function createAccessSessionId(assertion: string, tokenId?: string | null): Promise<string> {
  const providedId = tokenId?.trim();
  if (providedId) return providedId;

  // Cloudflare Access application JWTs do not always include the optional jti claim.
  // Fingerprint the exact signed token so session tracking does not depend on jti.
  // The JWT itself is never stored in the Admin database.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(assertion));
  const fingerprint = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `cf-jwt-sha256:${fingerprint}`;
}

function base64UrlToUint8Array(input: string): Uint8Array {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJwtPart<T>(part: string): T {
  const bytes = base64UrlToUint8Array(part);
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

async function fetchCloudflareAccessJwks(teamDomain: string, forceRefresh = false): Promise<JsonWebKeyWithKid[]> {
  const now = Date.now();
  if (!forceRefresh && jwksCache && now - jwksCache.fetchedAt < JWKS_TTL_MS) return jwksCache.keys;
  const cleanDomain = teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const res = await fetch(`https://${cleanDomain}/cdn-cgi/access/certs`, {
    headers: { Accept: "application/json", ...(forceRefresh ? { "Cache-Control": "no-cache" } : {}) },
  });
  if (!res.ok) throw new Error(`Unable to fetch Cloudflare Access JWKS (${res.status}).`);
  const body = (await res.json()) as { keys?: JsonWebKeyWithKid[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  if (!keys.length) throw new Error("Cloudflare Access JWKS response contained no signing keys.");
  jwksCache = { fetchedAt: now, keys };
  return keys;
}

export async function verifyCloudflareAccessAssertion(
  req: Request,
  env: Env,
): Promise<VerifiedAccessClaims> {
  const isProd = (env.ENVIRONMENT ?? "production").toLowerCase() === "production";
  const allowDevBypass = !isProd && env.ALLOW_DEV_ACCESS_BYPASS === "true";
  const assertion = req.headers.get("Cf-Access-Jwt-Assertion")?.trim() ?? "";

  if (!assertion && allowDevBypass) {
    const devEmail = req.headers.get("X-Medlive-Dev-Admin-Email")?.trim().toLowerCase() ?? "";
    if (!devEmail || !devEmail.includes("@")) {
      throw new Error("Missing Cloudflare Access assertion header.");
    }
    return {
      email: devEmail,
      sub: `dev-${devEmail}`,
      accessSub: `dev-${devEmail}`,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      authMethod: "passkey_webauthn",
      mfaVerified: true,
      mfaAgeSeconds: 12,
      country: "IN",
      jwtId: "local-dev-assertion",
    };
  }

  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const expectedAud = env.CF_ACCESS_AUD?.trim();
  if (!teamDomain || !expectedAud) {
    throw new Error("Cloudflare Access verification is not configured on the Worker.");
  }
  if (!assertion) {
    throw new Error("Cloudflare Access token is required.");
  }

  const parts = assertion.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error("Malformed Cloudflare Access token.");
  }

  const header = decodeJwtPart<{ alg?: string; kid?: string }>(parts[0]);
  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Unsupported Cloudflare Access token algorithm.");
  }

  const payload = decodeJwtPart<{
    aud?: string[] | string;
    email?: string;
    sub?: string;
    iss?: string;
    exp?: number;
    nbf?: number;
    iat?: number;
    jti?: string;
    country?: string;
    amr?: string[];
  }>(parts[1]);

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw new Error("Cloudflare Access session has expired.");
  }
  if (typeof payload.iat !== "number" || payload.iat > nowSec + 30) {
    throw new Error("Cloudflare Access token has an invalid issued-at time.");
  }
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + 30) {
    throw new Error("Cloudflare Access token is not valid yet.");
  }

  const audList = Array.isArray(payload.aud)
    ? payload.aud
    : typeof payload.aud === "string"
      ? [payload.aud]
      : [];
  if (!audList.includes(expectedAud)) {
    throw new Error("Cloudflare Access audience mismatch.");
  }

  const cleanDomain = teamDomain.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const expectedIssuer = `https://${cleanDomain}`;
  if (typeof payload.iss !== "string" || payload.iss.replace(/\/+$/, "") !== expectedIssuer) {
    throw new Error("Cloudflare Access issuer mismatch.");
  }

  let keys = await fetchCloudflareAccessJwks(cleanDomain);
  let matchingKey = keys.find((k) => k.kid === header.kid);
  if (!matchingKey) {
    // Access rotates signing keys, so refresh a cache that does not contain the token's kid.
    keys = await fetchCloudflareAccessJwks(cleanDomain, true);
    matchingKey = keys.find((k) => k.kid === header.kid);
  }
  if (!matchingKey) throw new Error("Cloudflare Access signing key not found after refreshing JWKS.");

  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    matchingKey,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signatureBytes = base64UrlToUint8Array(parts[2]);
  const validSig = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    signatureBytes,
    signingInput,
  );
  if (!validSig) {
    throw new Error("Invalid Cloudflare Access token signature.");
  }

  const email = (payload.email ?? "").trim().toLowerCase();
  const accessSub = (payload.sub ?? "").trim();
  const jwtId = await createAccessSessionId(assertion, payload.jti);
  if (!email || !accessSub) {
    throw new Error("Cloudflare Access token is missing the verified email or subject.");
  }

  const amr = Array.isArray(payload.amr) ? payload.amr.map((v) => String(v).toLowerCase()) : [];
  const identityProviderUsedBiometrics = hasBiometricMfaEvidence(amr);
  const cloudflareIndependentMfaEnforced = env.CF_ACCESS_MFA_ENFORCED === "true";

  // A verified JWT AMR biometric value is sufficient evidence when the IdP
  // performed biometric MFA. Some IdPs do not expose AMR for their independent
  // Access prompt, so the production policy assertion remains the fallback
  // for Cloudflare-enforced biometrics.
  if (isProd && !identityProviderUsedBiometrics && !cloudflareIndependentMfaEnforced) {
    throw new Error("Cloudflare Access biometric MFA is not evidenced by the verified JWT or the enforced Access policy.");
  }

  const mfaVerified = isMfaVerified(amr, cloudflareIndependentMfaEnforced);
  const mfaAgeSeconds = Math.max(0, nowSec - payload.iat);
  const authMethod = identityProviderUsedBiometrics
    ? "identity_provider_biometric_mfa"
    : "cloudflare_access_biometric";

  return {
    email,
    sub: accessSub,
    accessSub,
    issuedAt: new Date(payload.iat * 1000).toISOString(),
    expiresAt: new Date(payload.exp * 1000).toISOString(),
    authMethod,
    mfaVerified,
    mfaAgeSeconds,
    country: payload.country ?? null,
    jwtId,
  };
}
