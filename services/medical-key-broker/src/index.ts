import {
  DecryptCommand,
  GenerateDataKeyCommand,
  KMSClient,
} from "@aws-sdk/client-kms";
import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
} from "aws-lambda";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";

type Project = "patient" | "doctor";
type AuthProject = "patient" | "doctor" | "admin";
type Purpose =
  | "patient_vault_upload"
  | "patient_vault_view"
  | "doctor_clinical_document"
  | "admin_medical_review"
  | "consultation"
  | "ai_clinical_processing"
  | "patient_profile_management"
  | "doctor_profile_management"
  | "doctor_credential_management"
  | "migration"
  | "key_rotation";

interface Actor {
  id: string;
  role: AuthProject;
}

interface BatchResourceBody {
  resource_type?: string;
  resource_id?: string;
  patient_id?: string;
  consultation_id?: string | null;
}

interface RequestBody {
  project?: Project;
  auth_project?: AuthProject;
  resources?: BatchResourceBody[];
  resource_type?: string;
  resource_id?: string;
  patient_id?: string;
  consultation_id?: string | null;
  purpose?: Purpose;
  mfa_challenge_id?: string;
  wrapped_dek_b64?: string;
  nonce_b64?: string;
  ciphertext_b64?: string | null;
  storage_path?: string | null;
  ciphertext_sha256?: string | null;
  content_type?: string | null;
}

interface DatabaseSecrets {
  PATIENT_DATABASE_URL?: string;
  DOCTOR_DATABASE_URL?: string;
  ADMIN_DATABASE_URL?: string;
}

interface BrokerEnv {
  AWS_REGION?: string;
  MEDLIVE_DATABASE_SECRET_ARN?: string;
  PATIENT_KMS_KEY_ARN?: string;
  DOCTOR_KMS_KEY_ARN?: string;
  PATIENT_KMS_KEY_ARN_PREVIOUS?: string;
  DOCTOR_KMS_KEY_ARN_PREVIOUS?: string;
  PATIENT_SUPABASE_URL?: string;
  PATIENT_SUPABASE_PUBLISHABLE_KEY?: string;
  DOCTOR_SUPABASE_URL?: string;
  DOCTOR_SUPABASE_PUBLISHABLE_KEY?: string;
  ADMIN_SUPABASE_URL?: string;
  ADMIN_SUPABASE_PUBLISHABLE_KEY?: string;
  MEDLIVE_ALLOWED_ORIGINS?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const ALLOWED_PURPOSES = new Set<Purpose>([
  "patient_vault_upload",
  "patient_vault_view",
  "doctor_clinical_document",
  "admin_medical_review",
  "consultation",
  "ai_clinical_processing",
  "patient_profile_management",
  "doctor_profile_management",
  "doctor_credential_management",
  "migration",
  "key_rotation",
]);
const PATIENT_RESOURCES = new Set([
  "patient_health_record",
  "patient_health_vault_metadata",
  "patient_profile",
  "carecore_ai_log",
]);
const DOCTOR_RESOURCES = new Set([
  "patient_health_vault_record",
  "doctor_profile",
  "doctor_credential_metadata",
  "doctor_credential_file",
  "doctor_signature",
  "consultation_symptoms",
  "clinical_note",
  "prescription",
  "prescription_pdf",
  "consultation_message",
  "consultation_attachment",
  "consultation_location",
  "consultation_location_state",
  "audio_call_location_state",
  "transcript_segment",
  "transcript_summary",
]);

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const env = process.env as BrokerEnv;
const region = env.AWS_REGION?.trim() || "";
if (!region) throw new Error("AWS_REGION must be supplied by the Lambda runtime.");
// Patient and Doctor data live in different Supabase regions. Resolve each KMS
// client from that project's key ARN instead of forcing both keys into the
// Lambda region. The database secret remains in the Lambda region.
const kmsClients = new Map<string, KMSClient>();
const secrets = new SecretsManagerClient({ region });

function kmsClientForKeyArn(arn: string): KMSClient {
  const parts = arn.split(":");
  const keyRegion = parts[3] ?? "";
  if (
    parts.length !== 6 ||
    parts[0] !== "arn" ||
    !["aws", "aws-us-gov", "aws-cn"].includes(parts[1] ?? "") ||
    parts[2] !== "kms" ||
    !/^[a-z0-9-]+$/.test(keyRegion) ||
    !/^\d{12}$/.test(parts[4] ?? "") ||
    !/^key\/[a-z0-9-]+$/i.test(parts[5] ?? "")
  ) {
    throw new Error("KMS key configuration must be a full regional key ARN.");
  }
  let client = kmsClients.get(keyRegion);
  if (!client) {
    client = new KMSClient({ region: keyRegion });
    kmsClients.set(keyRegion, client);
  }
  return client;
}
const pools = new Map<Project | "admin", Pool>();
const actorCache = new Map<string, { actor: Actor; expiresAt: number }>();
// Transcript polling is incremental and batched. Cache only the verified
// identity for a short window so repeated resource unwraps do not call
// Supabase Auth on every broker request. SQL authorization still runs per
// resource, and the cache is bounded.
const ACTOR_CACHE_TTL_MS = 2_000;
const ACTOR_CACHE_MAX_ENTRIES = 500;
let secretCache: DatabaseSecrets | null = null;
let secretLoad: Promise<DatabaseSecrets> | null = null;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  map: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Math.min(items.length, Math.max(1, Math.floor(concurrency)));
  await Promise.all(Array.from({ length: workers }, async () => {
    for (;;) {
      const index = nextIndex++;
      if (index >= items.length) return;
      const item = items[index];
      if (item === undefined) continue;
      results[index] = await map(item, index);
    }
  }));
  return results;
}

function assertArnRegion(value: string, service: "kms" | "secretsmanager", label: string): void {
  const parts = value.split(":");
  if (
    parts.length < 6 ||
    parts[0] !== "arn" ||
    parts[2] !== service ||
    parts[3] !== region ||
    !/^\d{12}$/.test(parts[4] ?? "") ||
    !parts.slice(5).join(":")
  ) {
    throw new Error(label + " must be a full " + service + " ARN in the Lambda AWS_REGION.");
  }
}

function envString(value: string | undefined, name: string, max = 512): string {
  const clean = (value || "").trim();
  if (!clean || clean.length > max) throw new Error(name + " is missing or invalid.");
  return clean;
}

function json(
  statusCode: number,
  body: Record<string, unknown>,
  origin?: string,
): APIGatewayProxyStructuredResultV2 {
  const allowed = new Set(
    (env.MEDLIVE_ALLOWED_ORIGINS || "").split(",").map((v) => v.trim()).filter(Boolean),
  );
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store, max-age=0",
    pragma: "no-cache",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    vary: "Origin",
  };
  if (origin && allowed.has(origin)) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-headers"] = "authorization,content-type";
    headers["access-control-allow-methods"] = "POST,OPTIONS";
  }
  return { statusCode, headers, body: JSON.stringify(body) };
}

function parseBody(event: APIGatewayProxyEventV2): RequestBody {
  if (!event.body) throw new HttpError(400, "A JSON request body is required.");
  const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
  if (Buffer.byteLength(raw, "utf8") > 512 * 1024) {
    throw new HttpError(413, "Request body is too large. Store encrypted file bytes in private R2.");
  }
  try {
    const value = JSON.parse(raw) as RequestBody;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid");
    return value;
  } catch {
    throw new HttpError(400, "The request body must be a JSON object.");
  }
}

function required(value: string | undefined, label: string, max = 200): string {
  const clean = (value || "").trim();
  if (!clean || clean.length > max) throw new HttpError(400, label + " is missing or invalid.");
  return clean;
}

function requireUuid(value: string | undefined, label: string): string {
  const clean = required(value, label, 36);
  if (!UUID.test(clean)) throw new HttpError(400, label + " must be a UUID.");
  return clean.toLowerCase();
}

function base64(value: string | undefined, label: string, minBytes: number, maxBytes: number): Buffer {
  const encoded = required(value, label, Math.ceil(maxBytes * 4 / 3) + 8);
  if (!BASE64.test(encoded)) throw new HttpError(400, label + " must be base64 encoded.");
  const decoded = Buffer.from(encoded, "base64");
  if (decoded.length < minBytes || decoded.length > maxBytes) {
    throw new HttpError(400, label + " has an invalid length.");
  }
  return decoded;
}

export function validateRequest(body: RequestBody) {
  const project = body.project;
  const authProject = body.auth_project;
  if (project !== "patient" && project !== "doctor") throw new HttpError(400, "Invalid data project.");
  if (authProject !== "patient" && authProject !== "doctor" && authProject !== "admin") {
    throw new HttpError(400, "Invalid authentication project.");
  }
  const resourceType = required(body.resource_type, "resource_type", 80);
  const adminPatientVaultAlias =
    project === "patient" &&
    authProject === "admin" &&
    resourceType === "patient_health_vault_record";
  if (project === "patient" && !PATIENT_RESOURCES.has(resourceType) && !adminPatientVaultAlias) {
    throw new HttpError(400, "Resource type does not belong to the Patient project.");
  }
  if (project === "doctor" && !DOCTOR_RESOURCES.has(resourceType)) {
    throw new HttpError(400, "Resource type does not belong to the Doctor project.");
  }
  const resourceId = requireUuid(body.resource_id, "resource_id");
  const patientId = requireUuid(body.patient_id, "patient_id");
  const consultationId = body.consultation_id ? requireUuid(body.consultation_id, "consultation_id") : null;
  const selfDoctorResource = ["doctor_profile", "doctor_credential_metadata", "doctor_credential_file", "doctor_signature"].includes(resourceType);
  if (project === "doctor" && !selfDoctorResource && !consultationId) {
    throw new HttpError(400, "consultation_id is required for consultation-scoped Doctor resources.");
  }
  if (selfDoctorResource && (project !== "doctor" || (authProject !== "doctor" && authProject !== "admin") || consultationId)) {
    throw new HttpError(400, "Doctor-owned resources require a self-owned or separately approved Admin request.");
  }
  if (project === "patient" && authProject === "doctor" && !consultationId) {
    throw new HttpError(400, "Doctor access to a Patient Vault record requires an active consultation.");
  }
  // Caller purpose is an optional legacy annotation only. It is validated for
  // compatibility, never trusted or written to the audit trail.
  if (body.purpose && !ALLOWED_PURPOSES.has(body.purpose)) {
    throw new HttpError(400, "Unsupported purpose annotation.");
  }
  if (
    resourceType === "doctor_signature" &&
    (project !== "doctor" || (authProject !== "doctor" && authProject !== "admin") || resourceId !== patientId || consultationId !== null)
  ) {
    throw new HttpError(400, "Doctor signatures require the owner's profile-only encryption scope.");
  }
  return {
    project,
    authProject,
    resourceType,
    resourceId,
    patientId,
    consultationId,
    purpose: "consultation",
  };
}

async function loadSecrets(): Promise<DatabaseSecrets> {
  if (secretCache) return secretCache;
  if (!secretLoad) {
    secretLoad = (async () => {
      const secretId = envString(env.MEDLIVE_DATABASE_SECRET_ARN, "MEDLIVE_DATABASE_SECRET_ARN");
      assertArnRegion(secretId, "secretsmanager", "MEDLIVE_DATABASE_SECRET_ARN");
      const result = await secrets.send(new GetSecretValueCommand({ SecretId: secretId }));
      if (!result.SecretString) throw new Error("Database secret has no text payload.");
      secretCache = JSON.parse(result.SecretString) as DatabaseSecrets;
      return secretCache;
    })().catch((error) => {
      secretLoad = null;
      throw error;
    });
  }
  return secretLoad;
}

async function pool(project: Project | "admin"): Promise<Pool> {
  const current = pools.get(project);
  if (current) return current;
  const values = await loadSecrets();
  const connection =
    project === "patient" ? values.PATIENT_DATABASE_URL :
    project === "doctor" ? values.DOCTOR_DATABASE_URL :
    values.ADMIN_DATABASE_URL;
  if (!connection || !connection.startsWith("postgresql://")) {
    throw new Error("Database connection is not configured for " + project + ".");
  }
  const created = new Pool({
    connectionString: connection,
    max: 4,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 8000,
    ssl: { rejectUnauthorized: true },
    // Supavisor transaction pooling must authenticate directly as the
    // restricted broker login. Session startup SET ROLE options are unreliable
    // on the shared :6543 transaction pooler.
    application_name: "medlive-medical-key-broker",
  });
  pools.set(project, created);
  return created;
}

function accessTokenExpiresAt(token: string): number | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { exp?: unknown };
    const exp = Number(claims.exp);
    return Number.isFinite(exp) && exp > 0 ? exp * 1000 : null;
  } catch {
    return null;
  }
}

async function authenticate(authProject: AuthProject, token: string): Promise<Actor> {
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const cacheKey = authProject + ":" + tokenHash;
  const now = Date.now();
  // A cache hit may reduce the Supabase Auth request rate, but must never
  // extend acceptance beyond the signed access-token expiry.
  const tokenExpiresAt = accessTokenExpiresAt(token);
  const cached = actorCache.get(cacheKey);
  if (tokenExpiresAt !== null && tokenExpiresAt > now && cached && cached.expiresAt > now) {
    return cached.actor;
  }
  if (cached) actorCache.delete(cacheKey);

  const base =
    authProject === "patient" ? env.PATIENT_SUPABASE_URL :
    authProject === "doctor" ? env.DOCTOR_SUPABASE_URL :
    env.ADMIN_SUPABASE_URL;
  const apiKey =
    authProject === "patient" ? env.PATIENT_SUPABASE_PUBLISHABLE_KEY :
    authProject === "doctor" ? env.DOCTOR_SUPABASE_PUBLISHABLE_KEY :
    env.ADMIN_SUPABASE_PUBLISHABLE_KEY;
  const url = envString(base, authProject + "_SUPABASE_URL").replace(/\/+$/, "");
  const key = envString(apiKey, authProject + "_SUPABASE_PUBLISHABLE_KEY");
  const response = await fetch(url + "/auth/v1/user", {
    method: "GET",
    headers: { apikey: key, authorization: "Bearer " + token, accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new HttpError(401, "The Medlive session is invalid or expired.");
  const value = await response.json() as { id?: string };
  if (!value.id || !UUID.test(value.id)) throw new HttpError(401, "Session identity is invalid.");
  const actor = { id: value.id.toLowerCase(), role: authProject };
  if (tokenExpiresAt !== null && tokenExpiresAt > now) {
    actorCache.set(cacheKey, {
      actor,
      expiresAt: Math.min(now + ACTOR_CACHE_TTL_MS, tokenExpiresAt),
    });
  }
  while (actorCache.size > ACTOR_CACHE_MAX_ENTRIES) {
    const oldest = actorCache.keys().next().value;
    if (!oldest) break;
    actorCache.delete(oldest);
  }
  return actor;
}

function kmsKeyArn(project: Project): string {
  const arn = envString(
    project === "patient" ? env.PATIENT_KMS_KEY_ARN : env.DOCTOR_KMS_KEY_ARN,
    project.toUpperCase() + "_KMS_KEY_ARN",
  );
  // KMS is regional. The ARN determines which regional endpoint serves this
  // project's key, allowing Patient and Doctor residency regions to differ.
  kmsClientForKeyArn(arn);
  return arn;
}

function kmsKeyArns(project: Project): string[] {
  const current = kmsKeyArn(project);
  const previousValue = project === "patient"
    ? env.PATIENT_KMS_KEY_ARN_PREVIOUS
    : env.DOCTOR_KMS_KEY_ARN_PREVIOUS;
  const previous = (previousValue || "").split(",").map((value) => value.trim()).filter(Boolean);
  const accepted = Array.from(new Set([current, ...previous]));
  for (const arn of accepted) {
    if (!/^arn:[^:]+:kms:[^:]+:\d{12}:key\/[A-Za-z0-9-]+$/.test(arn)) {
      throw new Error("A previous KMS key ARN is invalid.");
    }
    kmsClientForKeyArn(arn);
  }
  return accepted;
}

function deriveAuditPurpose(
  input: ReturnType<typeof validateRequest>,
  actor: Actor,
  operation: "encrypt" | "decrypt",
): Purpose {
  if (actor.role === "admin") return "admin_medical_review";
  if (input.project === "patient") {
    if (input.resourceType === "patient_profile") return "patient_profile_management";
    if (input.resourceType === "carecore_ai_log") return "ai_clinical_processing";
    return operation === "encrypt" ? "patient_vault_upload" : "patient_vault_view";
  }
  if (input.resourceType === "doctor_profile" || input.resourceType === "doctor_signature") {
    return "doctor_profile_management";
  }
  if (input.resourceType === "doctor_credential_metadata" || input.resourceType === "doctor_credential_file") {
    return "doctor_credential_management";
  }
  if (["clinical_note", "prescription", "prescription_pdf"].includes(input.resourceType)) {
    return "doctor_clinical_document";
  }
  return "consultation";
}

function envelopeResourceType(input: ReturnType<typeof validateRequest>): string {
  // Admin grants use the Doctor-side mirror type, but the actual encrypted file
  // and KMS context live in the Patient project's patient_health_record row.
  if (input.project === "patient" && input.resourceType === "patient_health_vault_record") {
    return "patient_health_record";
  }
  return input.resourceType;
}

function kmsContext(input: ReturnType<typeof validateRequest>): Record<string, string> {
  return {
    application: "medlive",
    schema_version: "1",
    project: input.project,
    resource_type: envelopeResourceType(input),
    resource_id: input.resourceId,
    patient_id: input.patientId,
  };
}

async function authorize(
  input: ReturnType<typeof validateRequest>,
  actor: Actor,
  operation: "encrypt" | "decrypt",
  mfaChallengeId?: string,
): Promise<string | null> {
  if (actor.role === "admin") {
    if (operation !== "decrypt") throw new HttpError(403, "Administrators cannot create medical data keys.");
    if (!mfaChallengeId || !UUID.test(mfaChallengeId)) {
      throw new HttpError(403, "A fresh-MFA challenge from the Admin API is required for medical decryption.");
    }
    const result = await (await pool("admin")).query<{ grant_id: string | null }>(
      "select public.medlive_admin_consume_medical_decrypt_challenge($1,$2,$3,$4,$5,$6) as grant_id",
      [
        actor.id,
        mfaChallengeId,
        input.patientId,
        input.resourceType,
        input.resourceId,
        input.consultationId,
      ],
    );
    const grantId = result.rows[0] && result.rows[0].grant_id;
    if (!grantId) throw new HttpError(403, "The fresh-MFA challenge is invalid, expired, already used, or does not match the approved resource.");
    return grantId;
  }

  if (input.project === "patient" && actor.role === "patient") {
    const result = await (await pool("patient")).query<{ allowed: boolean }>(
      "select public.medlive_authorize_medical_access($1,$2,$3,$4,$5,$6) as allowed",
      [actor.id, "patient", input.resourceType, input.resourceId, input.patientId, operation],
    );
    if (!result.rows[0] || result.rows[0].allowed !== true) {
      throw new HttpError(403, "Patient may only access their own record.");
    }
    return null;
  }

  const mappedType =
    input.project === "patient" && input.resourceType === "patient_health_record"
      ? "patient_health_vault_record"
      : input.resourceType;
  const result = await (await pool("doctor")).query<{ allowed: boolean }>(
    "select public.medlive_authorize_medical_access($1,$2,$3,$4,$5,$6,$7) as allowed",
    [
      actor.id,
      actor.role,
      mappedType,
      input.resourceId,
      input.patientId,
      input.consultationId,
      operation,
    ],
  );
  if (!result.rows[0] || result.rows[0].allowed !== true) {
    throw new HttpError(403, "The resource is outside the authenticated consultation scope.");
  }
  return null;
}

async function writeAudit(
  input: ReturnType<typeof validateRequest>,
  actor: Actor,
  action: string,
  requestId: string,
  outcome: "success" | "denied" | "failed",
  grantId: string | null,
): Promise<void> {
  await (await pool(input.project)).query(
    "insert into public.medical_data_access_audit " +
    "(actor_id,actor_role,action,resource_type,resource_id,consultation_id,purpose,approval_id,request_id,outcome) " +
    "values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    [
      actor.id, actor.role, action, input.resourceType, input.resourceId,
      input.consultationId, input.purpose, grantId, requestId, outcome,
    ],
  );
}

async function writeAdminAudit(
  grantId: string | null,
  actor: Actor,
  input: ReturnType<typeof validateRequest>,
  requestId: string,
  action: "decrypt" | "denied",
  outcome: "success" | "denied" | "failed",
): Promise<void> {
  await (await pool("admin")).query(
    "insert into public.admin_medical_access_audit " +
    "(grant_id,admin_user_id,action,patient_id,resource_type,resource_id,reason,request_id,outcome) " +
    "values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [grantId, actor.id, action, input.patientId, input.resourceType, input.resourceId, input.purpose, requestId, outcome],
  );
}

async function generateDataKey(input: ReturnType<typeof validateRequest>) {
  const keyId = kmsKeyArn(input.project);
  const result = await kmsClientForKeyArn(keyId).send(new GenerateDataKeyCommand({
    KeyId: keyId,
    KeySpec: "AES_256",
    EncryptionContext: kmsContext(input),
  }));
  if (!result.Plaintext || !result.CiphertextBlob || result.Plaintext.length !== 32) {
    throw new Error("AWS KMS returned an invalid AES-256 data key.");
  }
  const plaintext = Buffer.from(result.Plaintext);
  const wrapped = Buffer.from(result.CiphertextBlob);
  const responseKey = plaintext.toString("base64");
  plaintext.fill(0);
  result.Plaintext.fill(0);
  return { responseKey, wrapped };
}

async function unwrapDataKey(
  wrapped: Buffer,
  input: ReturnType<typeof validateRequest>,
  keyId: string,
): Promise<string> {
  if (!kmsKeyArns(input.project).includes(keyId)) {
    throw new HttpError(409, "The resource encryption envelope uses an untrusted KMS key.");
  }
  const result = await kmsClientForKeyArn(keyId).send(new DecryptCommand({
    KeyId: keyId,
    CiphertextBlob: wrapped,
    EncryptionContext: kmsContext(input),
  }));
  if (!result.Plaintext || result.Plaintext.length !== 32) throw new Error("AWS KMS returned an invalid data key.");
  const plaintext = Buffer.from(result.Plaintext);
  const encoded = plaintext.toString("base64");
  plaintext.fill(0);
  result.Plaintext.fill(0);
  return encoded;
}

export function auditActionForFailure(
  path: string,
  denied: boolean,
): "access_denied" | "data_key_generate" | "envelope_register" | "data_key_unwrap" {
  if (denied) return "access_denied";
  if (path.endsWith("/v1/data-keys/generate")) return "data_key_generate";
  if (path.endsWith("/v1/envelopes/register")) return "envelope_register";
  return "data_key_unwrap";
}

async function verifyWrappedDataKey(
  wrapped: Buffer,
  input: ReturnType<typeof validateRequest>,
): Promise<string> {
  let verifiedKeyArn: string | null = null;
  for (const keyArn of kmsKeyArns(input.project)) {
    let plaintext: Uint8Array | undefined;
    try {
      const result = await kmsClientForKeyArn(keyArn).send(new DecryptCommand({
        KeyId: keyArn,
        CiphertextBlob: wrapped,
        EncryptionContext: kmsContext(input),
      }));
      plaintext = result.Plaintext;
      if (plaintext && plaintext.length === 32) {
        verifiedKeyArn = keyArn;
        break;
      }
    } catch {
      // A previous regional key may be needed for a resource created before rotation.
    } finally {
      plaintext?.fill(0);
    }
  }
  if (!verifiedKeyArn) {
    throw new HttpError(400, "The wrapped data key is invalid for this resource.");
  }
  return verifiedKeyArn;
}

interface EnvelopeRow {
  id: string;
  envelope_version: number;
  algorithm: string;
  kms_key_id: string;
  wrapped_dek_b64: string;
  nonce_b64: string;
  ciphertext_b64: string | null;
  storage_path: string | null;
  ciphertext_sha256: string | null;
  content_type: string | null;
}

async function readEnvelope(input: ReturnType<typeof validateRequest>): Promise<EnvelopeRow> {
  const storedResourceType = envelopeResourceType(input);
  const result = input.project === "patient"
    ? await (await pool("patient")).query<EnvelopeRow>(
      "select id,envelope_version,algorithm,kms_key_id,wrapped_dek_b64,nonce_b64," +
      "ciphertext_b64,storage_path,ciphertext_sha256,content_type " +
      "from public.medical_encryption_envelopes " +
      "where resource_type=$1 and resource_id=$2 and patient_id=$3 and is_current=true limit 1",
      [storedResourceType, input.resourceId, input.patientId],
    )
    : await (await pool("doctor")).query<EnvelopeRow>(
      "select id,envelope_version,algorithm,kms_key_id,wrapped_dek_b64,nonce_b64," +
      "ciphertext_b64,storage_path,ciphertext_sha256,content_type " +
      "from public.medical_encryption_envelopes " +
      "where resource_type=$1 and resource_id=$2 and consultation_id is not distinct from $3 and patient_id=$4 and is_current=true limit 1",
      [storedResourceType, input.resourceId, input.consultationId, input.patientId],
    );
  const envelope = result.rows[0];
  if (!envelope || !BASE64.test(envelope.wrapped_dek_b64)) {
    throw new HttpError(404, "Encrypted key envelope was not found.");
  }
  if (!kmsKeyArns(input.project).includes(envelope.kms_key_id) || envelope.algorithm !== "AES-256-GCM" || envelope.envelope_version !== 1) {
    throw new HttpError(409, "The resource encryption envelope uses an unsupported key or version.");
  }
  return envelope;
}

async function registerEnvelope(
  input: ReturnType<typeof validateRequest>,
  actor: Actor,
  body: RequestBody,
  wrappedKey: Buffer,
  verifiedKeyArn: string,
): Promise<string> {
  const nonce = base64(body.nonce_b64, "nonce_b64", 12, 12);
  const ciphertextB64 = (body.ciphertext_b64 || "").trim() || null;
  const storagePath = (body.storage_path || "").trim() || null;
  if (Boolean(ciphertextB64) === Boolean(storagePath)) {
    throw new HttpError(400, "Provide exactly one of ciphertext_b64 or storage_path.");
  }

  const contentType = (body.content_type || "").trim().toLowerCase();
  const inlineJsonResources = new Set([
    "patient_health_vault_metadata", "patient_profile", "doctor_profile",
    "doctor_credential_metadata", "carecore_ai_log", "clinical_note",
    "prescription", "consultation_symptoms", "consultation_location",
    "consultation_location_state", "audio_call_location_state",
    "transcript_segment", "transcript_summary",
  ]);
  const binaryResources = new Set([
    "patient_health_record", "patient_health_vault_record",
    "doctor_credential_file", "doctor_signature", "prescription_pdf",
    "consultation_attachment",
  ]);
  if (inlineJsonResources.has(input.resourceType)) {
    if (!ciphertextB64 || storagePath || contentType !== "application/json") {
      throw new HttpError(400, "This medical metadata resource requires inline JSON ciphertext.");
    }
  } else if (input.resourceType === "consultation_message") {
    if (!ciphertextB64 || storagePath || !contentType.startsWith("text/plain")) {
      throw new HttpError(400, "Consultation messages require inline text/plain ciphertext.");
    }
  } else if (binaryResources.has(input.resourceType)) {
    if (ciphertextB64 || !storagePath) {
      throw new HttpError(400, "This medical file resource requires an encrypted R2 object path.");
    }
    const allowedMimeTypes = input.resourceType === "prescription_pdf"
      ? new Set(["application/pdf"])
      : input.resourceType === "doctor_signature"
        ? new Set(["image/png", "image/jpeg"])
        : new Set(["application/pdf", "image/png", "image/jpeg"]);
    if (!allowedMimeTypes.has(contentType)) {
      throw new HttpError(400, "The encrypted medical file content type is not allowed for this resource.");
    }
  } else {
    throw new HttpError(400, "The broker does not support this envelope resource shape.");
  }
  if (
    input.resourceType === "doctor_signature" &&
    (
      input.project !== "doctor" ||
      actor.role !== "doctor" ||
      actor.id !== input.resourceId ||
      input.patientId !== actor.id ||
      input.consultationId !== null ||
      !storagePath ||
      ciphertextB64 !== null ||
      !["image/png", "image/jpeg"].includes(contentType)
    )
  ) {
    throw new HttpError(400, "Doctor signature envelopes require the owner's PNG/JPEG object and profile-only scope.");
  }

  let digest = (body.ciphertext_sha256 || "").trim().toLowerCase() || null;
  if (ciphertextB64) {
    const bytes = base64(ciphertextB64, "ciphertext_b64", 16, 384 * 1024);
    digest = createHash("sha256").update(bytes).digest("hex");
  } else {
    if (!digest || !/^[a-f0-9]{64}$/.test(digest)) throw new HttpError(400, "Encrypted R2 objects require a SHA-256 digest.");
    const prescriptionParts = (storagePath || "").split("/");
    const prescriptionPdfPathValid =
      prescriptionParts.length === 3 &&
      prescriptionParts[0] === "prescriptions" &&
      prescriptionParts[1] === input.resourceId &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.pdf$/i.test(prescriptionParts[2] ?? "");
    const allowedPath =
      (input.resourceType === "patient_health_record" || input.resourceType === "patient_health_vault_record")
        ? storagePath === "patients/" + input.patientId + "/records/" + input.resourceId + "/encrypted.bin"
        : input.resourceType === "prescription_pdf"
          ? prescriptionPdfPathValid && contentType === "application/pdf"
          : input.resourceType === "doctor_credential_file"
            ? storagePath === "doctors/" + input.patientId + "/credentials/" + input.resourceId + "/encrypted.bin"
            : input.resourceType === "doctor_signature"
              ? /^doctors\/[0-9a-f-]{36}\/signatures\/[0-9a-f-]{36}\/encrypted\.bin$/i.test(storagePath || "") &&
                storagePath?.startsWith("doctors/" + input.patientId + "/signatures/")
              : input.resourceType === "consultation_attachment"
                ? Boolean(input.consultationId &&
                    storagePath === "consultations/" + input.consultationId + "/attachments/" + input.resourceId + "/encrypted.bin")
                : false;
    if (!allowedPath || !storagePath || storagePath.includes("..") || storagePath.startsWith("/") ||
        storagePath.includes("%") || storagePath.includes("\\")) {
      throw new HttpError(400, "Encrypted object path is outside the authorised private namespace.");
    }
  }

  const keyId = verifiedKeyArn;
  const poolClient = await (await pool(input.project)).connect();
  try {
    await poolClient.query("begin");
    await poolClient.query("select pg_advisory_xact_lock(hashtext($1),hashtext($2))", [input.resourceType, input.resourceId]);
    await poolClient.query(
      "update public.medical_encryption_envelopes set is_current=false " +
      "where resource_type=$1 and resource_id=$2 and is_current=true",
      [input.resourceType, input.resourceId],
    );

    let rows;
    if (input.project === "patient") {
      rows = await poolClient.query<{ id: string }>(
        "insert into public.medical_encryption_envelopes " +
        "(resource_type,resource_id,patient_id,envelope_version,algorithm,kms_key_id,wrapped_dek_b64,nonce_b64," +
        "ciphertext_b64,storage_path,ciphertext_sha256,content_type,is_current,created_by) " +
        "values ($1,$2,$3,1,'AES-256-GCM',$4,$5,$6,$7,$8,$9,$10,true,$11) returning id",
        [
          input.resourceType, input.resourceId, input.patientId, keyId, wrappedKey.toString("base64"),
          nonce.toString("base64"), ciphertextB64, storagePath, digest, contentType || null, actor.id,
        ],
      );
    } else {
      rows = await poolClient.query<{ id: string }>(
        "insert into public.medical_encryption_envelopes " +
        "(resource_type,resource_id,consultation_id,patient_id,doctor_id,envelope_version,algorithm,kms_key_id," +
        "wrapped_dek_b64,nonce_b64,ciphertext_b64,storage_path,ciphertext_sha256,content_type,is_current,created_by) " +
        "values ($1,$2,$3,$4,$5,1,'AES-256-GCM',$6,$7,$8,$9,$10,$11,$12,true,$13) returning id",
        [
          input.resourceType, input.resourceId, input.consultationId, input.patientId,
          actor.role === "doctor" ? actor.id : null, keyId, wrappedKey.toString("base64"),
          nonce.toString("base64"), ciphertextB64, storagePath, digest, contentType || null, actor.id,
        ],
      );
    }
    if (
      input.project === "doctor" &&
      ["doctor_profile", "doctor_credential_metadata", "doctor_credential_file", "doctor_signature", "consultation_location", "consultation_location_state", "audio_call_location_state", "consultation_attachment", "consultation_message", "clinical_note", "prescription", "transcript_segment", "transcript_summary", "consultation_symptoms"].includes(input.resourceType)
    ) {
      const finalized = await poolClient.query<{ finalized: boolean }>(
        "select public.medlive_finalize_medical_encryption($1,$2::uuid,$3::uuid,$4::uuid) as finalized",
        [input.resourceType, input.resourceId, input.consultationId, input.patientId],
      );
      if (finalized.rows[0]?.finalized !== true) {
        throw new Error(input.resourceType === "doctor_profile"
          ? "Doctor profile private fields could not be cleared after envelope registration."
          : input.resourceType === "doctor_signature"
            ? "Doctor signature profile pointer could not be updated after envelope registration."
            : input.resourceType === "doctor_credential_file"
              ? "Doctor credential file pointer could not be updated after envelope registration."
              : input.resourceType === "consultation_attachment"
                ? "The encrypted consultation attachment pointer could not be finalised."
                : input.resourceType === "consultation_message"
                  ? "The encrypted consultation message marker could not be finalised."
                  : input.resourceType.includes("location")
                  ? "Legacy Doctor location values could not be cleared after envelope registration."
                  : "Clinical or transcript plaintext could not be cleared after envelope registration.");
      }
    }
    if (
      input.project === "patient" &&
      ["carecore_ai_log", "patient_profile", "patient_health_vault_metadata", "patient_health_record"].includes(input.resourceType)
    ) {
      const finalized = await poolClient.query<{ finalized: boolean }>(
        "select public.medlive_finalize_medical_encryption($1,$2::uuid,$3::uuid) as finalized",
        [input.resourceType, input.resourceId, input.patientId],
      );
      if (finalized.rows[0]?.finalized !== true) {
        throw new Error(
          input.resourceType === "patient_profile"
            ? "Patient profile data could not be cleared after envelope registration."
            : input.resourceType === "patient_health_vault_metadata"
              ? "Patient Health Vault metadata could not be cleared after envelope registration."
              : input.resourceType === "patient_health_record"
                ? "Patient Health Vault file pointer could not be finalised after envelope registration."
                : "CareCore prompt/response plaintext could not be cleared after envelope registration.",
        );
      }
    }
    await poolClient.query("commit");

    // The Patient commit is authoritative. The Doctor mirror is a read index,
    // not part of the Patient upload's success contract. A cross-project outage
    // or stale mirror must never cause clients to delete a valid Patient upload.
    if (
      input.project === "patient" &&
      input.resourceType === "patient_health_record" &&
      storagePath
    ) {
      let synced = false;
      let lastErrorName = "NotConfirmed";
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const mirror = await (await pool("doctor")).query<{ synced: boolean }>(
            "select public.medlive_sync_patient_health_vault_mirror($1::uuid,$2::uuid,$3,$4,$5::timestamptz) as synced",
            [input.patientId, input.resourceId, storagePath, true, null],
          );
          if (mirror.rows[0]?.synced === true) {
            synced = true;
            break;
          }
          lastErrorName = "NotConfirmed";
        } catch (mirrorError) {
          lastErrorName = mirrorError instanceof Error ? mirrorError.name : "UnknownError";
        }
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 100));
      }
      if (!synced) {
        // Patient upload is already committed. Do not report failure or rerun
        // that write; emit a structured signal for mirror reconciliation.
        console.error("Doctor Health Vault mirror sync requires reconciliation.", {
          attempts: 3,
          errorName: lastErrorName,
          resourceType: input.resourceType,
        });
      }
    }

    return rows.rows[0] ? rows.rows[0].id : "";
  } catch (error) {
    await poolClient.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    poolClient.release();
  }
}

function bearerToken(event: APIGatewayProxyEventV2): string {
  const header = event.headers.authorization || event.headers.Authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) throw new HttpError(401, "A valid Medlive bearer token is required.");
  return match[1].trim();
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  const origin = event.headers.origin;
  const allowed = new Set((env.MEDLIVE_ALLOWED_ORIGINS || "").split(",").map((v) => v.trim()).filter(Boolean));
  if (origin && !allowed.has(origin)) return json(403, { error: "Origin is not allowed." });

  if (event.requestContext.http.method === "OPTIONS") return json(204, {}, origin);
  if (event.requestContext.http.method !== "POST") return json(405, { error: "Method not allowed." }, origin);

  const requestId = event.requestContext.requestId || randomUUID();
  const path = event.rawPath.replace(/\/+$/, "");
  let actor: Actor | null = null;
  let input: ReturnType<typeof validateRequest> | null = null;
  try {
    const body = parseBody(event);

    if (path.endsWith("/v1/data-keys/unwrap-batch")) {
      if (body.project !== "patient" && body.project !== "doctor") {
        throw new HttpError(400, "Invalid batch data project.");
      }
      if (body.auth_project !== "patient" && body.auth_project !== "doctor") {
        throw new HttpError(400, "Batch unwrap requires an authenticated Patient or Doctor session.");
      }
      const batchProject: Project = body.project;
      const batchAuthProject: AuthProject = body.auth_project;
      if (!Array.isArray(body.resources) || body.resources.length < 1 || body.resources.length > 20) {
        throw new HttpError(400, "Batch unwrap accepts between 1 and 20 resources.");
      }
      actor = await authenticate(batchAuthProject, bearerToken(event));
      if (actor.role !== batchAuthProject) {
        throw new HttpError(401, "The batch session does not match its declared project.");
      }
      const seen = new Set<string>();
      const results = (await mapWithConcurrency(body.resources, 3, async (item, index): Promise<Record<string, unknown> | null> => {
        let itemInput: ReturnType<typeof validateRequest> | null = null;
        let itemResourceType = "";
        let itemResourceId = "";
        try {
          if (!item || typeof item !== "object") {
            throw new HttpError(400, "Each batch resource must be a JSON object.");
          }
          itemResourceType = required(item.resource_type, "resource_type", 80);
          itemResourceId = required(item.resource_id, "resource_id", 36);
          itemInput = validateRequest({
            project: batchProject,
            auth_project: batchAuthProject,
            resource_type: itemResourceType,
            resource_id: itemResourceId,
            patient_id: required(item.patient_id, "patient_id", 36),
            ...(item.consultation_id === undefined ? {} : { consultation_id: item.consultation_id }),
            ...(body.purpose === undefined ? {} : { purpose: body.purpose }),
          });
          const batchTypeAllowed = itemInput.project === "doctor"
            ? (
                [
                  "consultation_symptoms", "clinical_note", "prescription", "prescription_pdf",
                  "consultation_message", "consultation_attachment", "transcript_segment", "transcript_summary",
                ].includes(itemInput.resourceType) ||
                (actor!.role === "doctor" && itemInput.resourceType === "doctor_credential_metadata")
              )
            : itemInput.project === "patient"
              && (
                (actor!.role === "doctor" &&
                  ["patient_profile", "patient_health_vault_metadata"].includes(itemInput.resourceType)) ||
                (actor!.role === "patient" &&
                  ["patient_profile", "patient_health_vault_metadata", "carecore_ai_log"].includes(itemInput.resourceType))
              );
          if (!batchTypeAllowed) {
            throw new HttpError(400, "This resource type is not supported by batch unwrap.");
          }

          const uniqueKey = [
            itemInput.project,
            itemInput.resourceType,
            itemInput.resourceId,
            itemInput.patientId,
            itemInput.consultationId || "",
          ].join(":");
          if (seen.has(uniqueKey)) return null;
          seen.add(uniqueKey);

          itemInput.purpose = deriveAuditPurpose(itemInput, actor!, "decrypt");
          const grantId = await authorize(itemInput, actor!, "decrypt");
          const envelope = await readEnvelope(itemInput);
          const encoded = await unwrapDataKey(
            Buffer.from(envelope.wrapped_dek_b64, "base64"),
            itemInput,
            envelope.kms_key_id,
          );
          await writeAudit(itemInput, actor!, "data_key_unwrap", requestId + ":" + index, "success", grantId);
          return {
            resource_type: itemInput.resourceType,
            resource_id: itemInput.resourceId,
            envelope_id: envelope.id,
            envelope_version: envelope.envelope_version,
            algorithm: envelope.algorithm,
            nonce_b64: envelope.nonce_b64,
            ciphertext_b64: envelope.ciphertext_b64,
            storage_path: envelope.storage_path,
            ciphertext_sha256: envelope.ciphertext_sha256,
            content_type: envelope.content_type,
            plaintext_key_b64: encoded,
          };
        } catch (itemError) {
          const status = itemError instanceof HttpError ? itemError.status : 500;
          const errorCode = status === 404
            ? "not_found"
            : status === 403
              ? "access_denied"
              : status === 409
                ? "conflict"
                : status >= 500
                  ? "temporarily_unavailable"
                  : "invalid_resource";
          if (itemInput && actor) {
            await writeAudit(
              itemInput,
              actor,
              status === 403 || status === 404 ? "access_denied" : "data_key_unwrap",
              requestId + ":" + index,
              status === 403 || status === 404 ? "denied" : "failed",
              null,
            ).catch(() => undefined);
          }
          return {
            resource_type: itemResourceType,
            resource_id: itemResourceId,
            error: errorCode,
          };
        }
      })).filter((item): item is Record<string, unknown> => item !== null);
      return json(200, { results, request_id: requestId }, origin);
    }

    input = validateRequest(body);
    actor = await authenticate(input.authProject, bearerToken(event));
    const operation = path.endsWith("/v1/data-keys/generate") || path.endsWith("/v1/envelopes/register")
      ? "encrypt"
      : path.endsWith("/v1/data-keys/unwrap")
        ? "decrypt"
        : null;
    if (!operation) return json(404, { error: "Unknown key-broker endpoint.", request_id: requestId }, origin);

    input.purpose = deriveAuditPurpose(input, actor, operation);
    const grantId = await authorize(input, actor, operation, body.mfa_challenge_id);

    if (path.endsWith("/v1/data-keys/generate")) {
      const generated = await generateDataKey(input);
      await writeAudit(input, actor, "data_key_generate", requestId, "success", grantId);
      return json(200, {
        plaintext_key_b64: generated.responseKey,
        wrapped_dek_b64: generated.wrapped.toString("base64"),
        algorithm: "AES-256-GCM",
        key_bytes: 32,
        nonce_bytes: 12,
        request_id: requestId,
      }, origin);
    }

    if (path.endsWith("/v1/envelopes/register")) {
      const wrapped = base64(body.wrapped_dek_b64, "wrapped_dek_b64", 32, 8192);
      const verifiedKeyArn = await verifyWrappedDataKey(wrapped, input);
      const envelopeId = await registerEnvelope(input, actor, body, wrapped, verifiedKeyArn);
      await writeAudit(input, actor, "envelope_register", requestId, "success", grantId);
      return json(201, { envelope_id: envelopeId, registered: true, request_id: requestId }, origin);
    }

    if (path.endsWith("/v1/data-keys/unwrap")) {
      const envelope = await readEnvelope(input);
      const encoded = await unwrapDataKey(Buffer.from(envelope.wrapped_dek_b64, "base64"), input, envelope.kms_key_id);
      await writeAudit(input, actor, "data_key_unwrap", requestId, "success", grantId);
      if (actor.role === "admin" && grantId) await writeAdminAudit(grantId, actor, input, requestId, "decrypt", "success");
      return json(200, {
        envelope_id: envelope.id,
        envelope_version: envelope.envelope_version,
        algorithm: envelope.algorithm,
        nonce_b64: envelope.nonce_b64,
        ciphertext_b64: envelope.ciphertext_b64,
        storage_path: envelope.storage_path,
        ciphertext_sha256: envelope.ciphertext_sha256,
        content_type: envelope.content_type,
        plaintext_key_b64: encoded,
        request_id: requestId,
      }, origin);
    }

    return json(404, { error: "Unknown key-broker endpoint.", request_id: requestId }, origin);
  } catch (error) {
    if (actor && input) {
      const denied = error instanceof HttpError && error.status >= 400 && error.status < 500;
      await writeAudit(
        input,
        actor,
        auditActionForFailure(path, denied),
        requestId,
        denied ? "denied" : "failed",
        null,
      ).catch(() => undefined);
      if (actor.role === "admin") {
        await writeAdminAudit(
          null,
          actor,
          input,
          requestId,
          denied ? "denied" : "decrypt",
          denied ? "denied" : "failed",
        ).catch(() => undefined);
      }
    }
    if (error instanceof HttpError) return json(error.status, { error: error.message, request_id: requestId }, origin);
    console.error("Medical key broker request failed", {
      requestId,
      name: error instanceof Error ? error.name : "UnknownError",
    });
    return json(500, { error: "Medical key service is temporarily unavailable.", request_id: requestId }, origin);
  }
}
