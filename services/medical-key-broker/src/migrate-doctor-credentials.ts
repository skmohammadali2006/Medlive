import { createCipheriv, createHash, randomBytes } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { GenerateDataKeyCommand, KMSClient } from "@aws-sdk/client-kms";
import { Pool, type PoolClient } from "pg";

interface LegacyCredentialRow {
  id: string;
  doctor_id: string;
  storage_path: string;
  file_encrypted: boolean;
}

interface SourceFile {
  bytes: Buffer;
  mimeType: "application/pdf" | "image/png" | "image/jpeg";
  source: "r2" | "supabase_storage";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + " is required.");
  return value;
}

function safePath(path: string): boolean {
  return Boolean(path) &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.includes("%") &&
    !path.split("/").some((part) => !part || part === "." || part === "..");
}

function extensionMime(path: string): SourceFile["mimeType"] | null {
  const ext = (path.split("/").pop() ?? "").toLowerCase().split(".").pop();
  if (ext === "pdf") return "application/pdf";
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  return null;
}

function normalizeMime(value: string | null | undefined, path: string): SourceFile["mimeType"] {
  const mime = (value ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const fromPath = extensionMime(path);
  const accepted = ["application/pdf", "image/png", "image/jpeg"].includes(mime)
    ? mime as SourceFile["mimeType"]
    : null;
  if (accepted && fromPath && accepted !== fromPath) {
    throw new Error("The legacy credential MIME metadata does not match its filename.");
  }
  const chosen = accepted ?? fromPath;
  if (!chosen) throw new Error("Legacy credential file type is not PDF, PNG or JPEG.");
  return chosen;
}

function validateFileBytes(mimeType: SourceFile["mimeType"], bytes: Buffer): void {
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) {
    throw new Error("Legacy credential file is empty or exceeds 20 MB.");
  }
  const valid = mimeType === "application/pdf"
    ? bytes.length >= 5 && bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))
    : mimeType === "image/png"
      ? bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      : bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (!valid) throw new Error("Legacy credential bytes do not match their recorded PDF/JPEG/PNG type.");
}

function kmsContext(doctorId: string, credentialId: string): Record<string, string> {
  return {
    application: "medlive",
    schema_version: "1",
    project: "doctor",
    resource_type: "doctor_credential_file",
    resource_id: credentialId,
    patient_id: doctorId,
  };
}

function resourceAad(credentialId: string): Buffer {
  return Buffer.from("medlive:v1:doctor:doctor_credential_file:" + credentialId, "utf8");
}

function validateLegacyPath(doctorId: string, credentialId: string, path: string): "r2" | "supabase_storage" {
  if (!UUID.test(doctorId) || !UUID.test(credentialId) || !safePath(path)) {
    throw new Error("Legacy credential object path or account identifier is invalid.");
  }
  const r2Prefix = "doctors/" + doctorId + "/credentials/";
  if (path.startsWith(r2Prefix)) {
    // Older R2 uploads used a separate random object-folder UUID rather than
    // the database credential UUID. Bind the source namespace to the owner,
    // then validate that legacy folder and filename structure.
    const rest = path.slice(r2Prefix.length).split("/");
    if (rest.length !== 2 || !UUID.test(rest[0] ?? "") || !rest[1] || rest[1] === "encrypted.bin") {
      throw new Error("Legacy R2 credential path is not a valid versioned source object.");
    }
    return "r2";
  }
  // Older credentials may still be stored in the private Supabase Storage
  // bucket. Restrict those paths to this Doctor's own UUID namespace.
  if (path.startsWith(doctorId + "/")) return "supabase_storage";
  throw new Error("Legacy credential path is outside the approved R2 or Supabase Storage namespaces.");
}

async function readLegacyFile(
  s3: S3Client,
  bucket: string,
  row: LegacyCredentialRow,
  doctorSupabaseUrl: string,
  doctorServiceRoleKey: string,
): Promise<SourceFile> {
  const source = validateLegacyPath(row.doctor_id, row.id, row.storage_path);
  if (source === "r2") {
    const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: row.storage_path }));
    if (typeof response.ContentLength === "number" &&
        (response.ContentLength < 1 || response.ContentLength > MAX_FILE_BYTES)) {
      throw new Error("Legacy R2 credential is outside the allowed size.");
    }
    if (!response.Body) throw new Error("Legacy R2 credential has no body.");
    const bytes = Buffer.from(await response.Body.transformToByteArray());
    const mimeType = normalizeMime(response.ContentType, row.storage_path);
    validateFileBytes(mimeType, bytes);
    return { bytes, mimeType, source };
  }

  if (!doctorSupabaseUrl || !doctorServiceRoleKey) {
    throw new Error("A temporary Doctor Supabase Storage read credential is required for this legacy file.");
  }
  const encodedPath = row.storage_path.split("/").map((part) => encodeURIComponent(part)).join("/");
  const url = doctorSupabaseUrl.replace(/\/+$/, "") +
    "/storage/v1/object/authenticated/doctor-credentials/" + encodedPath;
  const response = await fetch(url, {
    method: "GET",
    headers: {
      apikey: doctorServiceRoleKey,
      Authorization: "Bearer " + doctorServiceRoleKey,
      Accept: "application/octet-stream",
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    throw new Error("Legacy Supabase Storage credential read failed with HTTP " + response.status + ".");
  }
  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (contentLength > MAX_FILE_BYTES) throw new Error("Legacy Supabase Storage credential exceeds 20 MB.");
  const bytes = Buffer.from(await response.arrayBuffer());
  const mimeType = normalizeMime(response.headers.get("content-type"), row.storage_path);
  validateFileBytes(mimeType, bytes);
  return { bytes, mimeType, source };
}

async function encryptFile(
  kms: KMSClient,
  keyArn: string,
  row: LegacyCredentialRow,
  source: SourceFile,
): Promise<{ wrappedDek: Buffer; nonce: Buffer; ciphertext: Buffer; digest: string }> {
  const generated = await kms.send(new GenerateDataKeyCommand({
    KeyId: keyArn,
    KeySpec: "AES_256",
    EncryptionContext: kmsContext(row.doctor_id, row.id),
  }));
  if (!generated.Plaintext || generated.Plaintext.length !== 32 || !generated.CiphertextBlob) {
    generated.Plaintext?.fill(0);
    throw new Error("AWS KMS did not return a valid AES-256 data key.");
  }
  const key = Buffer.from(generated.Plaintext);
  const wrappedDek = Buffer.from(generated.CiphertextBlob);
  generated.Plaintext.fill(0);
  const nonce = randomBytes(12);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(resourceAad(row.id));
    const body = Buffer.concat([cipher.update(source.bytes), cipher.final()]);
    const ciphertext = Buffer.concat([body, cipher.getAuthTag()]);
    return {
      wrappedDek,
      nonce,
      ciphertext,
      digest: createHash("sha256").update(ciphertext).digest("hex"),
    };
  } finally {
    key.fill(0);
  }
}

async function migrateOne(
  pool: Pool,
  s3: S3Client,
  kms: KMSClient,
  bucket: string,
  keyArn: string,
  doctorSupabaseUrl: string,
  doctorServiceRoleKey: string,
  candidate: LegacyCredentialRow,
): Promise<"migrated" | "changed"> {
  const client = await pool.connect();
  let source: SourceFile | null = null;
  let encrypted: Awaited<ReturnType<typeof encryptFile>> | null = null;
  let objectKey = "";
  let uploaded = false;

  try {
    await client.query("begin");
    await client.query(
      "select pg_advisory_xact_lock(hashtext($1), hashtext($2))",
      ["doctor_credential_file", candidate.id],
    );
    const current = await client.query<LegacyCredentialRow>(
      "select id::text,doctor_id::text,storage_path,file_encrypted " +
      "from public.doctor_credentials where id=$1::uuid for update",
      [candidate.id],
    );
    const row = current.rows[0];
    if (
      !row ||
      row.doctor_id !== candidate.doctor_id ||
      row.file_encrypted !== false ||
      row.storage_path !== candidate.storage_path
    ) {
      await client.query("rollback");
      return "changed";
    }

    source = await readLegacyFile(s3, bucket, row, doctorSupabaseUrl, doctorServiceRoleKey);
    encrypted = await encryptFile(kms, keyArn, row, source);
    objectKey = "doctors/" + row.doctor_id + "/credentials/" + row.id + "/encrypted.bin";

    // Do not overwrite a previous orphaned object. Investigate it first.
    try {
      await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }));
      throw new Error("The destination encrypted credential object already exists. Inspect the orphan before retrying.");
    } catch (error) {
      const candidate = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (candidate.name !== "NotFound" && candidate.name !== "NoSuchKey" && candidate.$metadata?.httpStatusCode !== 404) {
        throw error;
      }
    }

    await s3.send(new PutObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      Body: encrypted.ciphertext,
      ContentType: "application/octet-stream",
      CacheControl: "private, no-store",
      Metadata: { sha256: encrypted.digest, encrypted: "true" },
    }));
    uploaded = true;

    await client.query(
      "update public.medical_encryption_envelopes set is_current=false " +
      "where resource_type='doctor_credential_file' and resource_id=$1::uuid and is_current=true",
      [row.id],
    );
    await client.query(
      "insert into public.medical_encryption_envelopes " +
      "(resource_type,resource_id,consultation_id,patient_id,doctor_id,envelope_version,algorithm,kms_key_id," +
      "wrapped_dek_b64,nonce_b64,ciphertext_b64,storage_path,ciphertext_sha256,content_type,is_current,created_by) " +
      "values ('doctor_credential_file',$1::uuid,null,$2::uuid,$2::uuid,1,'AES-256-GCM',$3,$4,$5,null,$6,$7,$8,true,$2::uuid)",
      [
        row.id,
        row.doctor_id,
        keyArn,
        encrypted.wrappedDek.toString("base64"),
        encrypted.nonce.toString("base64"),
        objectKey,
        encrypted.digest,
        source.mimeType,
      ],
    );
    const finalizer = await client.query<{ finalized: boolean }>(
      "select public.medlive_finalize_medical_encryption('doctor_credential_file',$1::uuid,null,$2::uuid) as finalized",
      [row.id, row.doctor_id],
    );
    if (finalizer.rows[0]?.finalized !== true) {
      throw new Error("The Doctor credential file pointer could not be finalized.");
    }
    await client.query("commit");
    uploaded = false;
    return "migrated";
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    source?.bytes.fill(0);
    encrypted?.wrappedDek.fill(0);
    encrypted?.nonce.fill(0);
    encrypted?.ciphertext.fill(0);
    if (uploaded && objectKey) {
      try {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
      } catch {
        throw new Error("Credential migration did not commit and the staged ciphertext could not be cleaned up. Inspect the R2 orphan inventory.");
      }
    }
    client.release();
  }
}

async function main(): Promise<void> {
  if (process.env.MEDLIVE_DATA_PROJECT?.trim() !== "doctor") {
    throw new Error("MEDLIVE_DATA_PROJECT must be doctor.");
  }
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const limitArg = args.find((arg) => arg.startsWith("--limit="));
  const afterArg = args.find((arg) => arg.startsWith("--after="));
  const limit = limitArg ? Number(limitArg.slice("--limit=".length)) : 50;
  const afterId = afterArg ? afterArg.slice("--after=".length).trim() : null;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new Error("--limit must be between 1 and 500.");
  }
  if (afterId && !UUID.test(afterId)) throw new Error("--after must be a credential UUID.");

  let region = "";
  let keyArn = "";
  if (apply) {
    region = requiredEnv("AWS_REGION");
    keyArn = requiredEnv("EXPECTED_KMS_KEY_ARN");
    const parts = keyArn.split(":");
    if (
      parts.length !== 6 ||
      parts[0] !== "arn" ||
      parts[2] !== "kms" ||
      parts[3] !== region ||
      !/^\d{12}$/.test(parts[4] ?? "") ||
      !/^key\/[a-z0-9-]+$/i.test(parts[5] ?? "")
    ) {
      throw new Error("EXPECTED_KMS_KEY_ARN must be a full Doctor KMS key ARN in AWS_REGION.");
    }
  }

  const databaseUrl = requiredEnv("DATABASE_URL");
  if (!databaseUrl.startsWith("postgresql://")) {
    throw new Error("DATABASE_URL must be a PostgreSQL TLS connection URI.");
  }
  const endpoint = requiredEnv("MEDLIVE_R2_ENDPOINT");
  const endpointUrl = new URL(endpoint);
  if (endpointUrl.protocol !== "https:" || !endpointUrl.hostname.endsWith(".r2.cloudflarestorage.com")) {
    throw new Error("MEDLIVE_R2_ENDPOINT must be the HTTPS Cloudflare R2 S3 endpoint.");
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 8000,
    ssl: { rejectUnauthorized: true },
    application_name: "medlive-doctor-credential-migrator",
  });
  const s3 = new S3Client({
    region: "auto",
    endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: requiredEnv("MEDLIVE_R2_ACCESS_KEY_ID"),
      secretAccessKey: requiredEnv("MEDLIVE_R2_SECRET_ACCESS_KEY"),
    },
  });
  const kms = apply ? new KMSClient({ region }) : null;
  const bucket = requiredEnv("MEDLIVE_R2_BUCKET");
  const doctorSupabaseUrl = (process.env.DOCTOR_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const doctorServiceRoleKey = (process.env.DOCTOR_SUPABASE_SERVICE_ROLE_KEY ?? "").trim();

  let candidates = 0;
  let validated = 0;
  let migrated = 0;
  let changed = 0;
  let invalid = 0;
  let failed = 0;

  try {
    const result = await pool.query<LegacyCredentialRow>(
      "select id::text,doctor_id::text,storage_path,file_encrypted " +
      "from public.doctor_credentials " +
      "where storage_path is not null and file_encrypted=false " +
      "and ($1::uuid is null or id>$1::uuid) " +
      "order by id asc limit $2",
      [afterId, limit],
    );
    candidates = result.rows.length;

    for (const row of result.rows) {
      try {
        if (!UUID.test(row.id) || !UUID.test(row.doctor_id)) {
          throw new Error("Credential row contains an invalid Doctor or credential UUID.");
        }
        validateLegacyPath(row.doctor_id, row.id, row.storage_path);
        if (apply) {
          if (!kms) throw new Error("KMS client is unavailable in apply mode.");
          const outcome = await migrateOne(
            pool, s3, kms, bucket, keyArn, doctorSupabaseUrl, doctorServiceRoleKey, row,
          );
          if (outcome === "migrated") migrated += 1;
          else changed += 1;
        } else {
          const file = await readLegacyFile(s3, bucket, row, doctorSupabaseUrl, doctorServiceRoleKey);
          file.bytes.fill(0);
          validated += 1;
        }
      } catch {
        invalid += 1;
        if (apply) failed += 1;
      }
    }
  } finally {
    await pool.end();
    s3.destroy();
    kms?.destroy();
  }

  process.stdout.write(JSON.stringify({
    project: "doctor",
    mode: apply ? "apply" : "dry_run",
    limit,
    after_id_supplied: Boolean(afterId),
    candidates,
    validated,
    migrated,
    changed_during_migration: changed,
    invalid,
    failed,
    plaintext_objects_deleted: 0,
  }) + "\n");

  if (invalid > 0 || failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown credential migration failure.";
  process.stderr.write("Doctor credential migration stopped: " + message + "\n");
  process.exitCode = 1;
});
