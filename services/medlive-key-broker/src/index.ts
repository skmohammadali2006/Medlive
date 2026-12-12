import {
  DecryptCommand,
  GenerateDataKeyCommand,
  KMSClient,
} from "@aws-sdk/client-kms";
import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { Pool, type PoolClient } from "pg";
import {
  aesGcmAad,
  encryptionContext,
  validateActor,
  validateBase64,
  validateScope,
  validateStoragePath,
  type AccessScope,
  type Actor,
  type ActorProject,
  type Operation,
  type ResourceProject,
} from "./security.js";

const region = process.env.AWS_REGION ?? "ap-south-1";
const kms = new KMSClient({ region });
const secrets = new SecretsManagerClient({ region });

const projectConfig = {
  patient: {
    url: requiredEnv("PATIENT_SUPABASE_URL"),
    publishableKey: requiredEnv("PATIENT_SUPABASE_PUBLISHABLE_KEY"),
    dbSecretArn: requiredEnv("PATIENT_DATABASE_SECRET_ARN"),
    kmsKeyArn: requiredEnv("PATIENT_KMS_KEY_ARN"),
  },
  doctor: {
    url: requiredEnv("DOCTOR_SUPABASE_URL"),
    publishableKey: requiredEnv("DOCTOR_SUPABASE_PUBLISHABLE_KEY"),
    dbSecretArn: requiredEnv("DOCTOR_DATABASE_SECRET_ARN"),
    kmsKeyArn: requiredEnv("DOCTOR_KMS_KEY_ARN"),
  },
  admin: {
    url: requiredEnv("ADMIN_SUPABASE_URL"),
    publishableKey: requiredEnv("ADMIN_SUPABASE_PUBLISHABLE_KEY"),
    dbSecretArn: requiredEnv("ADMIN_DATABASE_SECRET_ARN"),
    kmsKeyArn: requiredEnv("ADMIN_KMS_KEY_ARN"),
  },
} satisfies Record<ActorProject, {
  url: string;
  publishableKey: string;
  dbSecretArn: string;
  kmsKeyArn: string;
}>;

const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS ?? "https://medlive.tech,https://admin.medlive.tech")
    .split(",").map((value) => value.trim()).filter(Boolean),
);

const pools = new Map<ActorProject, Pool>();
const dbSecrets = new Map<string, string>();

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment setting: ${name}`);
  return value;
}

async function databasePool(project: ActorProject): Promise<Pool> {
  const existing = pools.get(project);
  if (existing) return existing;

  const secretArn = projectConfig[project].dbSecretArn;
  let connectionString = dbSecrets.get(secretArn);
  if (!connectionString) {
    const response = await secrets.send(new GetSecretValueCommand({ SecretId: secretArn }));
    const secretText = response.SecretString;
    if (!secretText) throw new Error("Database credential secret is empty.");
    let parsed: unknown;
    try {
      parsed = JSON.parse(secretText);
    } catch {
      parsed = secretText;
    }
    connectionString =
      typeof parsed === "string"
        ? parsed
        : parsed && typeof parsed === "object" && "connectionString" in parsed &&
            typeof parsed.connectionString === "string"
          ? parsed.connectionString
          : "";
    if (!connectionString.startsWith("postgres://") && !connectionString.startsWith("postgresql://")) {
      throw new Error("Database secret does not contain a valid Postgres connection string.");
    }
    dbSecrets.set(secretArn, connectionString);
  }

  const pool = new Pool({
    connectionString,
    ssl: { rejectUnauthorized: true },
    max: 2,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 4_000,
    application_name: "medlive-key-broker",
  });
  pools.set(project, pool);
  return pool;
}

async function verifySupabaseUser(actorProject: ActorProject, bearer: string): Promise<string> {
  const config = projectConfig[actorProject];
  const response = await fetch(`${config.url.replace(/\/+$/, "")}/auth/v1/user`, {
    method: "GET",
    headers: {
      apikey: config.publishableKey,
      Authorization: `Bearer ${bearer}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new HttpError(401, "The Medlive session is invalid or expired.");
  const body = await response.json() as { id?: unknown };
  if (typeof body.id !== "string" || !/^[0-9a-f-]{36}$/i.test(body.id)) {
    throw new HttpError(401, "The authenticated user identity is invalid.");
  }
  return body.id;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function parseBearer(event: APIGatewayProxyEventV2): string {
  const header = event.headers.authorization ?? event.headers.Authorization ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match?.[1]) throw new HttpError(401, "A Medlive access token is required.");
  return match[1].trim();
}

function parseBody(event: APIGatewayProxyEventV2): Record<string, unknown> {
  if (!event.body) throw new HttpError(400, "A JSON request body is required.");
  if (event.body.length > 1_500_000) throw new HttpError(413, "The request body is too large.");
  try {
    const value = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "The request body must be valid JSON.");
  }
}

function getRoute(event: APIGatewayProxyEventV2): string {
  return event.rawPath.replace(/\/+$/, "") || "/";
}

function corsHeaders(origin?: string): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  };
  if (origin && allowedOrigins.has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Headers"] = "Authorization,Content-Type";
    headers["Access-Control-Allow-Methods"] = "GET,POST,OPTIONS";
  }
  return headers;
}

function reply(
  statusCode: number,
  body: Record<string, unknown>,
  origin?: string,
): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: corsHeaders(origin),
    body: JSON.stringify(body),
  };
}

function assertProjectAndActor(scope: AccessScope, actor: Actor, operation: Operation): void {
  if (actor.project === "admin") {
    if (actor.role !== "admin" || operation !== "decrypt") {
      throw new HttpError(403, "Administrators may only decrypt an exact resource covered by an active approval.");
    }
    return;
  }
  if (scope.project === "patient") {
    if (actor.project === "patient" && actor.role === "patient" && actor.id === scope.patient_id) {
      return;
    }
    // A treating doctor may decrypt a Health Vault object only through the
    // Doctor project's live-consultation authorization. Doctors cannot create
    // or replace a patient's encryption envelope.
    if (
      actor.project === "doctor" &&
      actor.role === "doctor" &&
      scope.resource_type === "patient_health_record" &&
      operation === "decrypt" &&
      scope.consultation_id
    ) {
      return;
    }
    throw new HttpError(403, "Patient records can only be accessed by their owner or an assigned doctor during an active consultation.");
  }
  if (
    (actor.project === "patient" && actor.role !== "patient") ||
    (actor.project === "doctor" && actor.role !== "doctor")
  ) {
    throw new HttpError(403, "The actor role does not match its authenticated project.");
  }
}

async function authorize(
  scope: AccessScope,
  actor: Actor,
  operation: Operation,
): Promise<{ projectPool: Pool; adminGrantId?: string }> {
  assertProjectAndActor(scope, actor, operation);

  if (actor.project === "admin") {
    const adminPool = await databasePool("admin");
    const grant = await adminPool.query<{ grant_id: string | null }>(
      "select public.medlive_admin_has_medical_grant($1::uuid,$2::uuid,$3::text,$4::uuid,$5::uuid) as grant_id",
      [actor.id, scope.patient_id, scope.resource_type, scope.resource_id, scope.consultation_id],
    );
    const grantId = grant.rows[0]?.grant_id;
    if (!grantId) throw new HttpError(403, "No active, matching two-person medical access grant exists.");
    const resourcePool = await databasePool(scope.project);
    return { projectPool: resourcePool, adminGrantId: grantId };
  }

  if (scope.project === "patient") {
    if (actor.project === "doctor") {
      const doctorPool = await databasePool("doctor");
      const result = await doctorPool.query<{ allowed: boolean }>(
        "select public.medlive_authorize_medical_access($1::uuid,$2::text,$3::text,$4::uuid,$5::uuid,$6::uuid,$7::text) as allowed",
        [
          actor.id,
          "doctor",
          "patient_health_vault_record",
          scope.resource_id,
          scope.patient_id,
          scope.consultation_id,
          operation,
        ],
      );
      if (result.rows[0]?.allowed !== true) {
        throw new HttpError(403, "The assigned doctor does not have an active consultation grant for this Health Vault record.");
      }
      return { projectPool: await databasePool("patient") };
    }

    const patientPool = await databasePool("patient");
    const result = await patientPool.query<{ allowed: boolean }>(
      "select public.medlive_authorize_medical_access($1::uuid,$2::text,$3::text,$4::uuid,$5::uuid,$6::text) as allowed",
      [actor.id, actor.role, scope.resource_type, scope.resource_id, scope.patient_id, operation],
    );
    if (result.rows[0]?.allowed !== true) throw new HttpError(403, "The patient does not own or have access to this medical resource.");
    return { projectPool: patientPool };
  }

  const doctorPool = await databasePool("doctor");
  const resourceType = scope.resource_type === "patient_health_record"
    ? "patient_health_vault_record"
    : scope.resource_type;
  const result = await doctorPool.query<{ allowed: boolean }>(
    "select public.medlive_authorize_medical_access($1::uuid,$2::text,$3::text,$4::uuid,$5::uuid,$6::uuid,$7::text) as allowed",
    [
      actor.id,
      actor.role,
      resourceType,
      scope.resource_id,
      scope.patient_id,
      scope.consultation_id,
      operation,
    ],
  );
  if (result.rows[0]?.allowed !== true) {
    throw new HttpError(403, "The consultation does not grant access to this medical resource.");
  }
  return { projectPool: doctorPool };
}

function keyArn(project: ResourceProject): string {
  return projectConfig[project].kmsKeyArn;
}

function contextFor(scope: AccessScope): Record<string, string> {
  return encryptionContext(scope);
}

async function audit(
  pool: Pool,
  actor: Actor,
  scope: AccessScope,
  action: "data_key_generate" | "envelope_register" | "data_key_unwrap" | "access_denied" | "key_rotation",
  outcome: "success" | "denied" | "failed",
  requestId?: string,
): Promise<void> {
  await pool.query(
    `insert into public.medical_data_access_audit
      (actor_id,actor_role,action,resource_type,resource_id,consultation_id,purpose,request_id,outcome)
     values ($1::uuid,$2,$3,$4,$5::uuid,$6::uuid,$7,$8,$9)`,
    [
      actor.id,
      actor.role,
      action,
      scope.resource_type,
      scope.resource_id,
      scope.consultation_id,
      scope.purpose,
      requestId ?? null,
      outcome,
    ],
  );

}

async function generateDataKey(
  scope: AccessScope,
  actor: Actor,
  requestId?: string,
): Promise<Record<string, unknown>> {
  const { projectPool } = await authorize(scope, actor, "encrypt");
  const result = await kms.send(new GenerateDataKeyCommand({
    KeyId: keyArn(scope.project),
    KeySpec: "AES_256",
    EncryptionContext: contextFor(scope),
  }));
  if (!result.Plaintext || !result.CiphertextBlob) {
    throw new Error("AWS KMS did not return a complete envelope data key.");
  }
  const plaintext = Buffer.from(result.Plaintext);
  const plaintextKeyB64 = plaintext.toString("base64");
  plaintext.fill(0);

  await audit(projectPool, actor, scope, "data_key_generate", "success", requestId);
  return {
    envelope_version: 1,
    algorithm: "AES-256-GCM",
    kms_key_id: keyArn(scope.project),
    wrapped_dek_b64: Buffer.from(result.CiphertextBlob).toString("base64"),
    plaintext_dek_b64: plaintextKeyB64,
    encryption_context: contextFor(scope),
    aad_b64: Buffer.from(aesGcmAad(scope)).toString("base64"),
  };
}

async function registerEnvelope(
  scope: AccessScope,
  actor: Actor,
  body: Record<string, unknown>,
  requestId?: string,
): Promise<Record<string, unknown>> {
  if (actor.project === "admin") throw new HttpError(403, "Administrators cannot register or replace medical encryption envelopes.");

  const { projectPool } = await authorize(scope, actor, "encrypt");
  const keyId = typeof body.kms_key_id === "string" ? body.kms_key_id : "";
  if (keyId !== keyArn(scope.project)) throw new HttpError(400, "The KMS key does not match this medical data project.");

  const wrappedB64 = typeof body.wrapped_dek_b64 === "string" ? body.wrapped_dek_b64 : "";
  const nonceB64 = typeof body.nonce_b64 === "string" ? body.nonce_b64 : "";
  const wrappedKey = validateBase64(wrappedB64, 32, 16_384);
  const nonce = validateBase64(nonceB64, 12, 12);
  if (nonce.length !== 12) throw new HttpError(400, "AES-GCM nonce must contain 12 bytes.");

  const inlineCiphertext = typeof body.ciphertext_b64 === "string" ? body.ciphertext_b64 : "";
  const storagePath = typeof body.storage_path === "string" ? body.storage_path : "";
  if (Boolean(inlineCiphertext) === Boolean(storagePath)) {
    throw new HttpError(400, "Provide exactly one of ciphertext_b64 or storage_path.");
  }
  if (inlineCiphertext && (inlineCiphertext.length > 1_400_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(inlineCiphertext))) {
    throw new HttpError(413, "The encrypted field payload is too large or invalid.");
  }
  if (storagePath) validateStoragePath(scope, storagePath);

  const sha256 = typeof body.ciphertext_sha256 === "string" ? body.ciphertext_sha256 : null;
  if (sha256 && !/^[a-f0-9]{64}$/i.test(sha256)) throw new HttpError(400, "Invalid ciphertext SHA-256 digest.");
  const contentType = typeof body.content_type === "string" ? body.content_type : null;
  if (contentType && contentType.length > 120) throw new HttpError(400, "The source content type is invalid.");

  // Verify that the wrapped DEK really belongs to this KMS key and this exact
  // resource context before the broker persists it.
  const validatedKey = await kms.send(new DecryptCommand({
    KeyId: keyArn(scope.project),
    CiphertextBlob: wrappedKey,
    EncryptionContext: contextFor(scope),
  }));
  const keyBytes = validatedKey.Plaintext ? Buffer.from(validatedKey.Plaintext) : null;
  if (!keyBytes || keyBytes.length !== 32) throw new HttpError(400, "The wrapped data key is invalid for this resource.");
  keyBytes.fill(0);

  const client: PoolClient = await projectPool.connect();
  let envelopeId = "";
  try {
    await client.query("begin");
    await client.query(
      `update public.medical_encryption_envelopes
         set is_current = false
       where resource_type = $1 and resource_id = $2::uuid and is_current = true`,
      [scope.resource_type, scope.resource_id],
    );

    if (scope.project === "patient") {
      const inserted = await client.query<{ id: string }>(
        `insert into public.medical_encryption_envelopes
          (resource_type,resource_id,patient_id,envelope_version,algorithm,kms_key_id,
           wrapped_dek_b64,nonce_b64,ciphertext_b64,storage_path,ciphertext_sha256,
           content_type,is_current,created_by)
         values ($1,$2::uuid,$3::uuid,1,'AES-256-GCM',$4,$5,$6,$7,$8,$9,$10,true,$11::uuid)
         returning id`,
        [
          scope.resource_type, scope.resource_id, scope.patient_id, keyId, wrappedB64,
          nonceB64, inlineCiphertext || null, storagePath || null, sha256, contentType, actor.id,
        ],
      );
      envelopeId = inserted.rows[0]?.id ?? "";
    } else {
      const inserted = await client.query<{ id: string }>(
        `insert into public.medical_encryption_envelopes
          (resource_type,resource_id,consultation_id,patient_id,doctor_id,envelope_version,
           algorithm,kms_key_id,wrapped_dek_b64,nonce_b64,ciphertext_b64,storage_path,
           ciphertext_sha256,content_type,is_current,created_by)
         values ($1,$2::uuid,$3::uuid,$4::uuid,$5::uuid,1,'AES-256-GCM',$6,$7,$8,$9,$10,$11,$12,true,$13::uuid)
         returning id`,
        [
          scope.resource_type, scope.resource_id, scope.consultation_id, scope.patient_id,
          actor.role === "doctor" ? actor.id : null, keyId, wrappedB64, nonceB64,
          inlineCiphertext || null, storagePath || null, sha256, contentType, actor.id,
        ],
      );
      envelopeId = inserted.rows[0]?.id ?? "";
    }
    if (!envelopeId) throw new Error("The encryption envelope was not created.");
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  await audit(projectPool, actor, scope, "envelope_register", "success", requestId);
  return { registered: true, envelope_id: envelopeId, resource_id: scope.resource_id };
}

async function decryptDataKey(
  scope: AccessScope,
  actor: Actor,
  requestId?: string,
): Promise<Record<string, unknown>> {
  const { projectPool, adminGrantId } = await authorize(scope, actor, "decrypt");
  const result = await projectPool.query<{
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
  }>(
    `select id,envelope_version,algorithm,kms_key_id,wrapped_dek_b64,nonce_b64,
            ciphertext_b64,storage_path,ciphertext_sha256,content_type
       from public.medical_encryption_envelopes
      where resource_type = $1 and resource_id = $2::uuid
        and patient_id = $3::uuid
        and is_current = true
        ${scope.project === "doctor" ? "and consultation_id = $4::uuid" : ""}
      limit 1`,
    scope.project === "doctor"
      ? [scope.resource_type, scope.resource_id, scope.patient_id, scope.consultation_id]
      : [scope.resource_type, scope.resource_id, scope.patient_id],
  );
  const envelope = result.rows[0];
  if (!envelope) throw new HttpError(404, "No active encryption envelope exists for this resource.");
  if (envelope.kms_key_id !== keyArn(scope.project) || envelope.algorithm !== "AES-256-GCM" || envelope.envelope_version !== 1) {
    throw new HttpError(409, "The stored encryption envelope uses an unsupported key or version.");
  }

  const decryptResult = await kms.send(new DecryptCommand({
    KeyId: keyArn(scope.project),
    CiphertextBlob: validateBase64(envelope.wrapped_dek_b64, 32, 16_384),
    EncryptionContext: contextFor(scope),
  }));
  if (!decryptResult.Plaintext || decryptResult.Plaintext.length !== 32) {
    throw new Error("KMS returned an invalid data key.");
  }
  const plaintext = Buffer.from(decryptResult.Plaintext);
  const plaintextKeyB64 = plaintext.toString("base64");
  plaintext.fill(0);

  await audit(projectPool, actor, scope, "data_key_unwrap", "success", requestId);
  if (adminGrantId) {
    const adminPool = await databasePool("admin");
    await adminPool.query(
      `insert into public.admin_medical_access_audit
        (grant_id,admin_user_id,action,patient_id,resource_type,resource_id,reason,request_id,outcome)
       values ($1::uuid,$2::uuid,'decrypt',$3::uuid,$4,$5::uuid,$6,$7,'success')`,
      [adminGrantId, actor.id, scope.patient_id, scope.resource_type, scope.resource_id, scope.purpose, requestId ?? null],
    );
  }

  return {
    envelope_id: envelope.id,
    envelope_version: envelope.envelope_version,
    algorithm: envelope.algorithm,
    nonce_b64: envelope.nonce_b64,
    ciphertext_b64: envelope.ciphertext_b64,
    storage_path: envelope.storage_path,
    ciphertext_sha256: envelope.ciphertext_sha256,
    content_type: envelope.content_type,
    plaintext_dek_b64: plaintextKeyB64,
    aad_b64: Buffer.from(aesGcmAad(scope)).toString("base64"),
  };
}

function makeActor(actorProject: ActorProject, actorRole: Actor["role"], id: string): Actor {
  return { project: actorProject, role: actorRole, id };
}

export async function handler(
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyStructuredResultV2> {
  const origin = event.headers.origin ?? event.headers.Origin;
  const requestId = event.requestContext.requestId;
  if (event.requestContext.http.method === "OPTIONS") {
    return reply(204, {}, origin);
  }

  const route = getRoute(event);
  if (event.requestContext.http.method === "GET" && route === "/health") {
    return reply(200, { ok: true, service: "medlive-key-broker", version: 1 }, origin);
  }

  try {
    if (event.requestContext.http.method !== "POST") throw new HttpError(405, "Method not allowed.");
    const body = parseBody(event);
    const bearer = parseBearer(event);
    const scope = validateScope(body);
    const actorInput = validateActor(body);
    assertProjectAndActor(scope, { ...actorInput, id: "pending" }, route.endsWith("/decrypt") ? "decrypt" : "encrypt");

    const actorId = await verifySupabaseUser(actorInput.project, bearer);
    const actor = makeActor(actorInput.project, actorInput.role, actorId);

    if (route === "/v1/data-keys/generate") {
      if (actor.project === "admin") throw new HttpError(403, "Administrator identities cannot generate data keys.");
      const generated = await generateDataKey(scope, actor, requestId);
      return reply(200, generated, origin);
    }
    if (route === "/v1/envelopes/register") {
      const registered = await registerEnvelope(scope, actor, body, requestId);
      return reply(201, registered, origin);
    }
    if (route === "/v1/data-keys/decrypt") {
      const decrypted = await decryptDataKey(scope, actor, requestId);
      return reply(200, decrypted, origin);
    }
    throw new HttpError(404, "The requested key-broker route does not exist.");
  } catch (error) {
    if (error instanceof HttpError) return reply(error.status, { error: error.message }, origin);
    const name = error instanceof Error ? error.name : "UnknownError";
    console.error("Medlive key broker request failed", {
      requestId,
      errorName: name,
      route,
    });
    return reply(500, { error: "The secure key service could not complete this request." }, origin);
  }
}
