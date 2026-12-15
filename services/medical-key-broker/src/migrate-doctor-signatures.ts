import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { GenerateDataKeyCommand, KMSClient } from "@aws-sdk/client-kms";
import { Pool } from "pg";

interface LegacySignatureRow {
  id: string;
  signature_storage_path: string;
  signature_encrypted: boolean;
}

interface SignaturePayload {
  bytes: Buffer;
  mimeType: "image/png" | "image/jpeg";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_SIGNATURE_BYTES = 2 * 1024 * 1024;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + " is required.");
  return value;
}

function signatureMimeFromPath(path: string): "image/png" | "image/jpeg" {
  if (path.endsWith("/signature.png")) return "image/png";
  if (path.endsWith("/signature.jpg")) return "image/jpeg";
  throw new Error("Unsupported legacy signature filename.");
}

function validateSignaturePath(doctorId: string, path: string): void {
  const prefix = "doctors/" + doctorId + "/signatures/";
  if (
    !UUID.test(doctorId) ||
    !path.startsWith(prefix) ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("%") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error("Legacy signature object path is outside the Doctor signature namespace.");
  }
  const parts = path.slice(prefix.length).split("/");
  if (
    parts.length !== 2 ||
    !UUID.test(parts[0] ?? "") ||
    !["signature.png", "signature.jpg"].includes(parts[1] ?? "")
  ) {
    throw new Error("Legacy signature object path is not a supported versioned signature.");
  }
}

function validateImageBytes(mimeType: "image/png" | "image/jpeg", bytes: Buffer): void {
  if (!bytes.length || bytes.length > MAX_SIGNATURE_BYTES) {
    throw new Error("Legacy signature is empty or exceeds 2 MB.");
  }
  const valid = mimeType === "image/png"
    ? bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    : bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (!valid) throw new Error("Legacy signature bytes do not match their recorded image type.");
}

function kmsEncryptionContext(doctorId: string): Record<string, string> {
  return {
    application: "medlive",
    schema_version: "1",
    project: "doctor",
    resource_type: "doctor_signature",
    resource_id: doctorId,
    patient_id: doctorId,
  };
}

function resourceAad(doctorId: string): Buffer {
  return Buffer.from("medlive:v1:doctor:doctor_signature:" + doctorId, "utf8");
}

async function readLegacySignature(
  s3: S3Client,
  bucket: string,
  row: LegacySignatureRow,
): Promise<SignaturePayload> {
  validateSignaturePath(row.id, row.signature_storage_path);
  const mimeType = signatureMimeFromPath(row.signature_storage_path);
  const response = await s3.send(new GetObjectCommand({
    Bucket: bucket,
    Key: row.signature_storage_path,
  }));
  if (response.ContentType && response.ContentType !== mimeType) {
    throw new Error("Legacy signature MIME metadata does not match its filename.");
  }
  if (typeof response.ContentLength === "number" &&
      (response.ContentLength < 1 || response.ContentLength > MAX_SIGNATURE_BYTES)) {
    throw new Error("Legacy signature object is outside the allowed size.");
  }
  if (!response.Body) throw new Error("Legacy signature object has no body.");
  const bytes = Buffer.from(await response.Body.transformToByteArray());
  validateImageBytes(mimeType, bytes);
  return { bytes, mimeType };
}

async function encryptSignature(
  kms: KMSClient,
  keyArn: string,
  doctorId: string,
  payload: SignaturePayload,
): Promise<{ wrappedDekB64: string; nonce: Buffer; ciphertext: Buffer; digest: string }> {
  const generated = await kms.send(new GenerateDataKeyCommand({
    KeyId: keyArn,
    KeySpec: "AES_256",
    EncryptionContext: kmsEncryptionContext(doctorId),
  }));
  if (!generated.Plaintext || generated.Plaintext.length !== 32 || !generated.CiphertextBlob) {
    generated.Plaintext?.fill(0);
    throw new Error("AWS KMS did not return a valid AES-256 data key.");
  }

  const key = Buffer.from(generated.Plaintext);
  const wrapped = Buffer.from(generated.CiphertextBlob);
  generated.Plaintext.fill(0);
  const nonce = randomBytes(12);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(resourceAad(doctorId));
    const encryptedBody = Buffer.concat([cipher.update(payload.bytes), cipher.final()]);
    const ciphertext = Buffer.concat([encryptedBody, cipher.getAuthTag()]);
    return {
      wrappedDekB64: wrapped.toString("base64"),
      nonce,
      ciphertext,
      digest: createHash("sha256").update(ciphertext).digest("hex"),
    };
  } finally {
    key.fill(0);
    wrapped.fill(0);
  }
}

async function migrateOne(
  pool: Pool,
  s3: S3Client,
  kms: KMSClient,
  bucket: string,
  keyArn: string,
  row: LegacySignatureRow,
): Promise<"migrated" | "changed"> {
  const payload = await readLegacySignature(s3, bucket, row);
  let encrypted: Awaited<ReturnType<typeof encryptSignature>> | null = null;
  let newObjectKey = "";
  let objectUploaded = false;
  try {
    encrypted = await encryptSignature(kms, keyArn, row.id, payload);
    newObjectKey = "doctors/" + row.id + "/signatures/" + randomUUID() + "/encrypted.bin";

    await s3.send(new PutObjectCommand({
      Bucket: bucket,
      Key: newObjectKey,
      Body: encrypted.ciphertext,
      ContentType: "application/octet-stream",
      CacheControl: "private, no-store",
      Metadata: { sha256: encrypted.digest, encrypted: "true" },
    }));
    objectUploaded = true;

    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(
        "select pg_advisory_xact_lock(hashtext($1), hashtext($2))",
        ["doctor_signature", row.id],
      );
      const current = await client.query<{
        signature_storage_path: string | null;
        signature_encrypted: boolean;
      }>(
        "select signature_storage_path, signature_encrypted " +
        "from public.doctor_profiles where id = $1::uuid for update",
        [row.id],
      );
      const currentProfile = current.rows[0];
      if (
        !currentProfile ||
        currentProfile.signature_encrypted !== false ||
        currentProfile.signature_storage_path !== row.signature_storage_path
      ) {
        await client.query("rollback");
        return "changed";
      }

      await client.query(
        "update public.medical_encryption_envelopes set is_current = false " +
        "where resource_type = 'doctor_signature' and resource_id = $1::uuid and is_current = true",
        [row.id],
      );
      await client.query(
        "insert into public.medical_encryption_envelopes " +
        "(resource_type,resource_id,consultation_id,patient_id,doctor_id,envelope_version,algorithm,kms_key_id," +
        "wrapped_dek_b64,nonce_b64,ciphertext_b64,storage_path,ciphertext_sha256,content_type,is_current,created_by) " +
        "values ('doctor_signature',$1::uuid,null,$1::uuid,$1::uuid,1,'AES-256-GCM',$2,$3,$4,null,$5,$6,$7,true,$1::uuid)",
        [
          row.id,
          keyArn,
          encrypted.wrappedDekB64,
          encrypted.nonce.toString("base64"),
          newObjectKey,
          encrypted.digest,
          payload.mimeType,
        ],
      );
      const finalized = await client.query<{ finalized: boolean }>(
        "select public.medlive_finalize_medical_encryption('doctor_signature',$1::uuid,null,$1::uuid) as finalized",
        [row.id],
      );
      if (finalized.rows[0]?.finalized !== true) {
        throw new Error("The Doctor signature profile pointer could not be finalized.");
      }
      await client.query("commit");
      objectUploaded = false;
      return "migrated";
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } finally {
    payload.bytes.fill(0);
    encrypted?.ciphertext.fill(0);
    encrypted?.nonce.fill(0);
    if (objectUploaded && newObjectKey) {
      try {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: newObjectKey }));
      } catch {
        throw new Error("Migration did not commit and the staged ciphertext object could not be cleaned up. Inspect the R2 orphan inventory before retrying.");
      }
    }
  }
}

async function main(): Promise<void> {
  if (process.env.MEDLIVE_DATA_PROJECT?.trim() !== "doctor") {
    throw new Error("MEDLIVE_DATA_PROJECT must be doctor.");
  }
  const apply = process.argv.slice(2).includes("--apply");
  const args = process.argv.slice(2);
  const limitArg = args.find((arg) => arg.startsWith("--limit="));
  const afterArg = args.find((arg) => arg.startsWith("--after="));
  const limit = limitArg ? Number(limitArg.slice("--limit=".length)) : 50;
  const afterId = afterArg ? afterArg.slice("--after=".length).trim() : null;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new Error("--limit must be between 1 and 500.");
  }
  if (afterId && !UUID.test(afterId)) {
    throw new Error("--after must be a Doctor UUID.");
  }

  let region = "";
  let keyArn = "";
  if (apply) {
    region = requiredEnv("AWS_REGION");
    keyArn = requiredEnv("EXPECTED_KMS_KEY_ARN");
    const arnParts = keyArn.split(":");
    if (
      arnParts.length !== 6 ||
      arnParts[0] !== "arn" ||
      arnParts[2] !== "kms" ||
      arnParts[3] !== region ||
      !/^\d{12}$/.test(arnParts[4] ?? "") ||
      !/^key\/[a-z0-9-]+$/i.test(arnParts[5] ?? "")
    ) {
      throw new Error("EXPECTED_KMS_KEY_ARN must be a full regional KMS key ARN in AWS_REGION.");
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
  const accessKeyId = requiredEnv("MEDLIVE_R2_ACCESS_KEY_ID");
  const secretAccessKey = requiredEnv("MEDLIVE_R2_SECRET_ACCESS_KEY");
  const bucket = requiredEnv("MEDLIVE_R2_BUCKET");
  const pageSize = limit;

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 8000,
    ssl: { rejectUnauthorized: true },
    application_name: "medlive-doctor-signature-migrator",
  });
  const s3 = new S3Client({
    region: "auto",
    endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
  });
  const kms = apply ? new KMSClient({ region }) : null;

  let candidates = 0;
  let validated = 0;
  let invalid = 0;
  let migrated = 0;
  let changed = 0;
  let failed = 0;

  try {
    const result = await pool.query<LegacySignatureRow>(
      "select id::text, signature_storage_path, signature_encrypted " +
      "from public.doctor_profiles " +
      "where signature_storage_path is not null and signature_encrypted = false " +
      "and ($2::uuid is null or id > $2::uuid) " +
      "order by id asc limit $1",
      [pageSize, afterId],
    );
    candidates = result.rows.length;

    for (const row of result.rows) {
      try {
        if (!UUID.test(row.id)) throw new Error("Invalid Doctor profile ID.");
        if (apply) {
          if (!kms) throw new Error("KMS client is unavailable in apply mode.");
          const outcome = await migrateOne(pool, s3, kms, bucket, keyArn, row);
          if (outcome === "migrated") migrated += 1;
          else changed += 1;
        } else {
          const payload = await readLegacySignature(s3, bucket, row);
          payload.bytes.fill(0);
          validated += 1;
        }
      } catch {
        invalid += 1;
        failed += apply ? 1 : 0;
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
    candidates,
    validated,
    invalid,
    migrated,
    changed_during_migration: changed,
    failed,
    plaintext_objects_deleted: 0,
  }) + "\n");

  if (invalid > 0 || failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown signature migration failure.";
  process.stderr.write("Doctor signature migration stopped: " + message + "\n");
  process.exitCode = 1;
});
