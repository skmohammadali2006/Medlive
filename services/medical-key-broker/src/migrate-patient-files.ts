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

interface PatientFileRow {
  id: string;
  patient_id: string;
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

function safeRelativePath(path: string): boolean {
  return Boolean(path) &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.includes("%") &&
    !path.split("/").some((part) => !part || part === "." || part === "..");
}

function mimeFromPath(path: string): SourceFile["mimeType"] | null {
  const leaf = path.split("/").pop() ?? "";
  const ext = leaf.toLowerCase().split(".").pop();
  if (ext === "pdf") return "application/pdf";
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  return null;
}

function normalizeMime(value: string | null | undefined, path: string): SourceFile["mimeType"] {
  const mime = (value ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const fromPath = mimeFromPath(path);
  const accepted = ["application/pdf", "image/png", "image/jpeg"].includes(mime)
    ? mime as SourceFile["mimeType"]
    : null;
  if (accepted && fromPath && accepted !== fromPath) {
    throw new Error("The legacy Patient file MIME metadata does not match its filename.");
  }
  const result = accepted ?? fromPath;
  if (!result) throw new Error("Legacy Patient file type is not PDF, PNG or JPEG.");
  return result;
}

function validateFileBytes(mimeType: SourceFile["mimeType"], bytes: Buffer): void {
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) {
    throw new Error("Legacy Patient file is empty or exceeds 20 MB.");
  }
  const valid = mimeType === "application/pdf"
    ? bytes.length >= 5 && bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))
    : mimeType === "image/png"
      ? bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      : bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (!valid) throw new Error("Legacy Patient file bytes do not match their recorded PDF/JPEG/PNG type.");
}

function sourceKind(patientId: string, path: string): "r2" | "supabase_storage" {
  if (!UUID.test(patientId) || !safeRelativePath(path)) {
    throw new Error("Legacy Patient file path or owner ID is invalid.");
  }
  const r2Prefix = "patients/" + patientId + "/records/";
  if (path.startsWith(r2Prefix)) {
    const parts = path.split("/");
    if (
      parts.length !== 5 ||
      parts[0] !== "patients" ||
      parts[1] !== patientId ||
      parts[2] !== "records" ||
      !UUID.test(parts[3] ?? "") ||
      !parts[4] ||
      parts[4] === "encrypted.bin"
    ) {
      throw new Error("Legacy R2 Patient file path is not a supported versioned source object.");
    }
    return "r2";
  }
  if (!path.startsWith(patientId + "/")) {
    throw new Error("Legacy Patient Storage path is outside the owning Patient namespace.");
  }
  return "supabase_storage";
}

function kmsContext(row: PatientFileRow): Record<string, string> {
  return {
    application: "medlive",
    schema_version: "1",
    project: "patient",
    resource_type: "patient_health_record",
    resource_id: row.id,
    patient_id: row.patient_id,
  };
}

function resourceAad(resourceId: string): Buffer {
  return Buffer.from("medlive:v1:patient:patient_health_record:" + resourceId, "utf8");
}

async function readLegacyFile(
  s3: S3Client,
  bucket: string,
  row: PatientFileRow,
  patientSupabaseUrl: string,
  patientServiceRoleKey: string,
): Promise<SourceFile> {
  const source = sourceKind(row.patient_id, row.storage_path);
  if (source === "r2") {
    const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: row.storage_path }));
    if (typeof response.ContentLength === "number" &&
        (response.ContentLength < 1 || response.ContentLength > MAX_FILE_BYTES)) {
      throw new Error("Legacy R2 Patient file is outside the allowed size.");
    }
    if (!response.Body) throw new Error("Legacy R2 Patient file has no body.");
    const bytes = Buffer.from(await response.Body.transformToByteArray());
    const mimeType = normalizeMime(response.ContentType, row.storage_path);
    validateFileBytes(mimeType, bytes);
    return { bytes, mimeType, source };
  }

  if (!patientSupabaseUrl || !patientServiceRoleKey) {
    throw new Error("A temporary Patient Supabase Storage read credential is required for this legacy file.");
  }
  const encodedPath = row.storage_path.split("/").map((part) => encodeURIComponent(part)).join("/");
  const url = patientSupabaseUrl.replace(/\/+$/, "") +
    "/storage/v1/object/authenticated/patient-health-records/" + encodedPath;
  const response = await fetch(url, {
    method: "GET",
    headers: {
      apikey: patientServiceRoleKey,
      Authorization: "Bearer " + patientServiceRoleKey,
      Accept: "application/octet-stream",
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error("Legacy Patient Supabase Storage read failed with HTTP " + response.status + ".");
  }
  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (contentLength > MAX_FILE_BYTES) throw new Error("Legacy Patient Storage file exceeds 20 MB.");
  const bytes = Buffer.from(await response.arrayBuffer());
  const mimeType = normalizeMime(response.headers.get("content-type"), row.storage_path);
  validateFileBytes(mimeType, bytes);
  return { bytes, mimeType, source };
}

async function encryptFile(
  kms: KMSClient,
  keyArn: string,
  row: PatientFileRow,
  source: SourceFile,
): Promise<{ wrappedDek: Buffer; nonce: Buffer; ciphertext: Buffer; digest: string }> {
  const generated = await kms.send(new GenerateDataKeyCommand({
    KeyId: keyArn,
    KeySpec: "AES_256",
    EncryptionContext: kmsContext(row),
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

async function currentFileForUpdate(
  client: PoolClient,
  resourceId: string,
): Promise<PatientFileRow | null> {
  const result = await client.query<PatientFileRow>(
    "select id::text,patient_id::text,storage_path,file_encrypted " +
    "from public.patient_health_records where id=$1::uuid for update",
    [resourceId],
  );
  return result.rows[0] ?? null;
}

async function migrateOne(
  pool: Pool,
  s3: S3Client,
  kms: KMSClient,
  bucket: string,
  keyArn: string,
  patientSupabaseUrl: string,
  patientServiceRoleKey: string,
  candidate: PatientFileRow,
): Promise<"migrated" | "changed"> {
  const client = await pool.connect();
  let source: SourceFile | null = null;
  let encrypted: Awaited<ReturnType<typeof encryptFile>> | null = null;
  let objectKey = "";
  let uploaded = false;

  try {
    await client.query("begin");
    await client.query(
      "select pg_advisory_xact_lock(hashtext($1),hashtext($2))",
      ["patient_health_record", candidate.id],
    );
    const row = await currentFileForUpdate(client, candidate.id);
    if (
      !row ||
      row.patient_id !== candidate.patient_id ||
      row.file_encrypted !== false ||
      row.storage_path !== candidate.storage_path
    ) {
      await client.query("rollback");
      return "changed";
    }

    source = await readLegacyFile(s3, bucket, row, patientSupabaseUrl, patientServiceRoleKey);
    encrypted = await encryptFile(kms, keyArn, row, source);
    objectKey = "patients/" + row.patient_id + "/records/" + row.id + "/encrypted.bin";

    try {
      await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }));
      throw new Error("The destination encrypted Patient file already exists. Inspect the orphan before retrying.");
    } catch (error) {
      const candidateError = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (
        candidateError.name !== "NotFound" &&
        candidateError.name !== "NoSuchKey" &&
        candidateError.$metadata?.httpStatusCode !== 404
      ) {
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
      "where resource_type='patient_health_record' and resource_id=$1::uuid and is_current=true",
      [row.id],
    );
    await client.query(
      "insert into public.medical_encryption_envelopes " +
      "(resource_type,resource_id,patient_id,envelope_version,algorithm,kms_key_id," +
      "wrapped_dek_b64,nonce_b64,ciphertext_b64,storage_path,ciphertext_sha256,content_type,is_current,created_by) " +
      "values ('patient_health_record',$1::uuid,$2::uuid,1,'AES-256-GCM',$3,$4,$5,null,$6,$7,$8,true,$2::uuid)",
      [
        row.id,
        row.patient_id,
        keyArn,
        encrypted.wrappedDek.toString("base64"),
        encrypted.nonce.toString("base64"),
        objectKey,
        encrypted.digest,
        source.mimeType,
      ],
    );
    const finalized = await client.query<{ finalized: boolean }>(
      "select public.medlive_finalize_medical_encryption('patient_health_record',$1::uuid,$2::uuid) as finalized",
      [row.id, row.patient_id],
    );
    if (finalized.rows[0]?.finalized !== true) {
      throw new Error("The Patient Health Vault SQL finalizer rejected the resource or its envelope.");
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
        throw new Error("Patient file migration did not commit and the staged ciphertext could not be cleaned up. Inspect the R2 orphan inventory.");
      }
    }
    client.release();
  }
}

async function syncDoctorHealthVaultMirror(patientPool: Pool, doctorPool: Pool): Promise<number> {
  const result = await patientPool.query<{
    id: string; patient_id: string; storage_path: string;
    file_encrypted: boolean; created_at: string;
  }>(
    "select id::text,patient_id::text,storage_path,file_encrypted,created_at::text " +
    "from public.patient_health_records " +
    "where metadata_encrypted=true and storage_path is not null " +
    "order by created_at asc",
  );
  let synced = 0;
  for (const record of result.rows) {
    const mirror = await doctorPool.query<{ synced: boolean }>(
      "select public.medlive_sync_patient_health_vault_mirror(" +
      "$1::uuid,$2::uuid,$3::text,$4::boolean,$5::timestamptz) as synced",
      [record.patient_id, record.id, record.storage_path, record.file_encrypted, record.created_at],
    );
    if (mirror.rows[0]?.synced !== true) {
      throw new Error("Doctor Health Vault mirror rejected Patient record " + record.id + ".");
    }
    synced += 1;
  }
  return synced;
}

async function main(): Promise<void> {
  if (process.env.MEDLIVE_DATA_PROJECT?.trim() !== "patient") {
    throw new Error("MEDLIVE_DATA_PROJECT must be patient.");
  }
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const limitArg = args.find((arg) => arg.startsWith("--limit="));
  const afterArg = args.find((arg) => arg.startsWith("--after="));
  const limit = limitArg ? Number(limitArg.slice("--limit=".length)) : 50;
  const afterId = afterArg ? afterArg.slice("--after=".length).trim() : null;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("--limit must be between 1 and 500.");
  if (afterId && !UUID.test(afterId)) throw new Error("--after must be a Patient record UUID.");

  let region = "";
  let keyArn = "";
  if (apply) {
    region = requiredEnv("AWS_REGION");
    keyArn = requiredEnv("EXPECTED_KMS_KEY_ARN");
    const parts = keyArn.split(":");
    if (
      parts.length !== 6 || parts[0] !== "arn" || parts[2] !== "kms" ||
      parts[3] !== region || !/^\d{12}$/.test(parts[4] ?? "") ||
      !/^key\/[a-z0-9-]+$/i.test(parts[5] ?? "")
    ) {
      throw new Error("EXPECTED_KMS_KEY_ARN must be a full Patient KMS key ARN in AWS_REGION.");
    }
  }

  const databaseUrl = requiredEnv("DATABASE_URL");
  if (!databaseUrl.startsWith("postgresql://")) throw new Error("DATABASE_URL must be a PostgreSQL TLS connection URI.");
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
    application_name: "medlive-patient-file-migrator",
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
  const patientSupabaseUrl = (process.env.PATIENT_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const patientServiceRoleKey = (process.env.PATIENT_SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  const doctorPool = apply ? new Pool({
    connectionString: requiredEnv("DOCTOR_DATABASE_URL"),
    max: 1,
    connectionTimeoutMillis: 8000,
    ssl: { rejectUnauthorized: true },
    application_name: "medlive-patient-file-doctor-mirror-sync",
  }) : null;
  let doctorMirrorSynced = 0;

  let candidates = 0;
  let validated = 0;
  let migrated = 0;
  let changed = 0;
  let invalid = 0;
  let failed = 0;

  try {
    const result = await pool.query<PatientFileRow>(
      "select r.id::text,r.patient_id::text,r.storage_path,r.file_encrypted " +
      "from public.patient_health_records r " +
      "where r.storage_path is not null and r.file_encrypted=false " +
      "and ($1::uuid is null or r.id>$1::uuid) " +
      "and not exists (select 1 from public.medical_encryption_envelopes e " +
      "where e.resource_type='patient_health_record' and e.resource_id=r.id " +
      "and e.patient_id=r.patient_id and e.is_current=true) " +
      "order by r.id asc limit $2",
      [afterId, limit],
    );
    candidates = result.rows.length;

    for (const row of result.rows) {
      try {
        if (!UUID.test(row.id) || !UUID.test(row.patient_id)) throw new Error("Patient file row contains an invalid UUID.");
        sourceKind(row.patient_id, row.storage_path);
        if (apply) {
          if (!kms) throw new Error("KMS client is unavailable in apply mode.");
          const outcome = await migrateOne(
            pool, s3, kms, bucket, keyArn, patientSupabaseUrl, patientServiceRoleKey, row,
          );
          if (outcome === "migrated") migrated += 1;
          else changed += 1;
        } else {
          const file = await readLegacyFile(s3, bucket, row, patientSupabaseUrl, patientServiceRoleKey);
          file.bytes.fill(0);
          validated += 1;
        }
      } catch {
        invalid += 1;
        if (apply) failed += 1;
      }
    }
    if (apply && doctorPool) doctorMirrorSynced = await syncDoctorHealthVaultMirror(pool, doctorPool);
  } finally {
    await pool.end();
    await doctorPool?.end();
    s3.destroy();
    kms?.destroy();
  }

  process.stdout.write(JSON.stringify({
    project: "patient",
    mode: apply ? "apply" : "dry_run",
    limit,
    after_id_supplied: Boolean(afterId),
    candidates,
    validated,
    migrated,
    changed_during_migration: changed,
    invalid,
    failed,
    doctor_health_vault_mirror_synced: doctorMirrorSynced,
    plaintext_objects_deleted: 0,
  }) + "\n");
  if (invalid > 0 || failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown Patient file migration failure.";
  process.stderr.write("Patient file migration stopped: " + message + "\n");
  process.exitCode = 1;
});
