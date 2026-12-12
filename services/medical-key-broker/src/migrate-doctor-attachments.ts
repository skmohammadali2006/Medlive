import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { GenerateDataKeyCommand, KMSClient } from "@aws-sdk/client-kms";
import { Pool, type PoolClient } from "pg";

interface AttachmentRow {
  id: string;
  consultation_id: string;
  patient_id: string;
  doctor_id: string | null;
  sender_id: string;
  message_type: "image" | "document";
  body: string;
  storage_path: string;
  attachment_encrypted: boolean;
}

interface SourceFile {
  bytes: Buffer;
  mimeType: "application/pdf" | "image/png" | "image/jpeg";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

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
  const extension = (path.split("/").pop() ?? "").toLowerCase().split(".").pop();
  if (extension === "pdf") return "application/pdf";
  if (extension === "png") return "image/png";
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  return null;
}

function normalizeMime(value: string | null | undefined, path: string): SourceFile["mimeType"] {
  const mime = (value ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const fromPath = mimeFromPath(path);
  const known = ["application/pdf", "image/png", "image/jpeg"].includes(mime)
    ? mime as SourceFile["mimeType"]
    : null;
  if (known && fromPath && known !== fromPath) {
    throw new Error("Legacy attachment MIME metadata does not match its filename.");
  }
  const result = known ?? fromPath;
  if (!result) throw new Error("Legacy attachment type is not PDF, PNG or JPEG.");
  return result;
}

function validateAttachmentBytes(mimeType: SourceFile["mimeType"], bytes: Buffer): void {
  if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES) {
    throw new Error("Legacy consultation attachment is empty or exceeds 15 MB.");
  }
  const valid = mimeType === "application/pdf"
    ? bytes.length >= 5 && bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))
    : mimeType === "image/png"
      ? bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      : bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (!valid) throw new Error("Legacy attachment bytes do not match their PDF/JPEG/PNG type.");
}

function validateSourcePath(row: AttachmentRow): "r2" | "supabase_storage" {
  if (
    !UUID.test(row.id) ||
    !UUID.test(row.consultation_id) ||
    !UUID.test(row.patient_id) ||
    !UUID.test(row.sender_id) ||
    !safeRelativePath(row.storage_path)
  ) {
    throw new Error("Legacy consultation attachment path or resource relationship is invalid.");
  }
  const r2Prefix = "consultations/" + row.consultation_id + "/attachments/";
  if (row.storage_path.startsWith(r2Prefix)) {
    const rest = row.storage_path.slice(r2Prefix.length).split("/");
    if (
      rest.length !== 2 ||
      !UUID.test(rest[0] ?? "") ||
      !rest[1] ||
      row.storage_path === r2Prefix + row.id + "/encrypted.bin"
    ) {
      throw new Error("Legacy R2 attachment path is not a supported source object.");
    }
    return "r2";
  }
  if (!row.storage_path.startsWith(row.consultation_id + "/")) {
    throw new Error("Legacy Storage attachment path is outside its consultation namespace.");
  }
  return "supabase_storage";
}

function kmsContext(row: AttachmentRow): Record<string, string> {
  return {
    application: "medlive",
    schema_version: "1",
    project: "doctor",
    resource_type: "consultation_attachment",
    resource_id: row.id,
    patient_id: row.patient_id,
  };
}

function resourceAad(messageId: string): Buffer {
  return Buffer.from("medlive:v1:doctor:consultation_attachment:" + messageId, "utf8");
}

async function readLegacyAttachment(
  s3: S3Client,
  bucket: string,
  row: AttachmentRow,
  doctorSupabaseUrl: string,
  doctorServiceRoleKey: string,
): Promise<SourceFile> {
  const sourceKind = validateSourcePath(row);
  let bytes: Buffer;
  let sourceMime: string | null | undefined;

  if (sourceKind === "r2") {
    const response = await s3.send(new GetObjectCommand({
      Bucket: bucket,
      Key: row.storage_path,
    }));
    if (
      typeof response.ContentLength === "number" &&
      (response.ContentLength < 1 || response.ContentLength > MAX_ATTACHMENT_BYTES)
    ) {
      throw new Error("Legacy R2 attachment is outside the allowed size.");
    }
    if (!response.Body) throw new Error("Legacy R2 attachment has no body.");
    bytes = Buffer.from(await response.Body.transformToByteArray());
    sourceMime = response.ContentType;
  } else {
    if (!doctorSupabaseUrl || !doctorServiceRoleKey) {
      throw new Error("A temporary Doctor Supabase Storage read credential is required for this legacy attachment.");
    }
    const encodedPath = row.storage_path.split("/").map((part) => encodeURIComponent(part)).join("/");
    const url = doctorSupabaseUrl.replace(/\/+$/, "") +
      "/storage/v1/object/authenticated/consultation-attachments/" + encodedPath;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        apikey: doctorServiceRoleKey,
        Authorization: "Bearer " + doctorServiceRoleKey,
        Accept: "application/octet-stream",
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error("Legacy consultation Storage read failed with HTTP " + response.status + ".");
    }
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > MAX_ATTACHMENT_BYTES) throw new Error("Legacy Storage attachment exceeds 15 MB.");
    bytes = Buffer.from(await response.arrayBuffer());
    sourceMime = response.headers.get("content-type");
  }

  const mimeType = normalizeMime(sourceMime, row.storage_path);
  if ((row.message_type === "image") !== mimeType.startsWith("image/")) {
    bytes.fill(0);
    throw new Error("The stored attachment type does not match its consultation message category.");
  }
  validateAttachmentBytes(mimeType, bytes);
  return { bytes, mimeType };
}

async function encryptAttachment(
  kms: KMSClient,
  keyArn: string,
  row: AttachmentRow,
  plaintext: Buffer,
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
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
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

async function readCurrentForUpdate(
  client: PoolClient,
  messageId: string,
): Promise<AttachmentRow | null> {
  const result = await client.query<AttachmentRow>(
    "select m.id::text,m.consultation_id::text,r.patient_id::text,r.doctor_id::text," +
    "m.sender_id::text,m.message_type,m.body,m.storage_path,m.attachment_encrypted " +
    "from public.consultation_messages m " +
    "join public.consultation_requests r on r.id=m.consultation_id " +
    "where m.id=$1::uuid for update of m,r",
    [messageId],
  );
  return result.rows[0] ?? null;
}

async function migrateOne(
  pool: Pool,
  s3: S3Client,
  kms: KMSClient,
  bucket: string,
  keyArn: string,
  doctorSupabaseUrl: string,
  doctorServiceRoleKey: string,
  candidate: AttachmentRow,
): Promise<"migrated" | "changed"> {
  const client = await pool.connect();
  let source: SourceFile | null = null;
  let encrypted: Awaited<ReturnType<typeof encryptAttachment>> | null = null;
  let objectKey = "";
  let uploaded = false;
  try {
    await client.query("begin");
    await client.query(
      "select pg_advisory_xact_lock(hashtext($1),hashtext($2))",
      ["consultation_attachment", candidate.id],
    );

    const row = await readCurrentForUpdate(client, candidate.id);
    if (
      !row ||
      row.consultation_id !== candidate.consultation_id ||
      row.patient_id !== candidate.patient_id ||
      row.sender_id !== candidate.sender_id ||
      row.storage_path !== candidate.storage_path ||
      row.attachment_encrypted === true
    ) {
      await client.query("rollback");
      return "changed";
    }

    const existing = await client.query(
      "select id from public.medical_encryption_envelopes " +
      "where resource_type='consultation_attachment' and resource_id=$1::uuid " +
      "and patient_id=$2::uuid and consultation_id=$3::uuid and is_current=true limit 1",
      [row.id, row.patient_id, row.consultation_id],
    );
    if (existing.rows[0]) {
      await client.query("rollback");
      return "changed";
    }

    source = await readLegacyAttachment(s3, bucket, row, doctorSupabaseUrl, doctorServiceRoleKey);
    encrypted = await encryptAttachment(kms, keyArn, row, source.bytes);
    objectKey = "consultations/" + row.consultation_id + "/attachments/" + row.id + "/encrypted.bin";

    try {
      await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }));
      throw new Error("The destination encrypted attachment already exists. Inspect the R2 orphan before retrying.");
    } catch (error) {
      const details = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (
        details.name !== "NotFound" &&
        details.name !== "NoSuchKey" &&
        details.$metadata?.httpStatusCode !== 404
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
      "where resource_type='consultation_attachment' and resource_id=$1::uuid and is_current=true",
      [row.id],
    );
    await client.query(
      "insert into public.medical_encryption_envelopes " +
      "(resource_type,resource_id,consultation_id,patient_id,doctor_id,envelope_version,algorithm,kms_key_id," +
      "wrapped_dek_b64,nonce_b64,ciphertext_b64,storage_path,ciphertext_sha256,content_type,is_current,created_by) " +
      "values ('consultation_attachment',$1::uuid,$2::uuid,$3::uuid,$4::uuid,1,'AES-256-GCM',$5,$6,$7,null,$8,$9,$10,true,$11::uuid)",
      [
        row.id,
        row.consultation_id,
        row.patient_id,
        row.doctor_id,
        keyArn,
        encrypted.wrappedDek.toString("base64"),
        encrypted.nonce.toString("base64"),
        objectKey,
        encrypted.digest,
        source.mimeType,
        row.sender_id,
      ],
    );
    const finalizer = await client.query<{ finalized: boolean }>(
      "select public.medlive_finalize_medical_encryption('consultation_attachment',$1::uuid,$2::uuid,$3::uuid) as finalized",
      [row.id, row.consultation_id, row.patient_id],
    );
    if (finalizer.rows[0]?.finalized !== true) {
      throw new Error("The consultation attachment SQL finalizer rejected the resource or its envelope.");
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
        throw new Error("Attachment migration did not commit and its staged ciphertext could not be cleaned up. Inspect the R2 orphan inventory.");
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
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("--limit must be between 1 and 500.");
  if (afterId && !UUID.test(afterId)) throw new Error("--after must be a consultation message UUID.");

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
      throw new Error("EXPECTED_KMS_KEY_ARN must be a full Doctor KMS key ARN in AWS_REGION.");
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
    application_name: "medlive-doctor-attachment-migrator",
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
    const result = await pool.query<AttachmentRow>(
      "select m.id::text,m.consultation_id::text,r.patient_id::text,r.doctor_id::text," +
      "m.sender_id::text,m.message_type,m.body,m.storage_path,m.attachment_encrypted " +
      "from public.consultation_messages m " +
      "join public.consultation_requests r on r.id=m.consultation_id " +
      "where m.storage_path is not null and m.message_type in ('image','document') " +
      "and m.attachment_encrypted=false " +
      "and ($1::uuid is null or m.id>$1::uuid) " +
      "and not exists (select 1 from public.medical_encryption_envelopes e " +
      "where e.resource_type='consultation_attachment' and e.resource_id=m.id " +
      "and e.patient_id=r.patient_id and e.consultation_id=m.consultation_id and e.is_current=true) " +
      "order by m.id asc limit $2",
      [afterId, limit],
    );
    candidates = result.rows.length;

    for (const row of result.rows) {
      try {
        validateSourcePath(row);
        if (apply) {
          if (!kms) throw new Error("KMS client is unavailable in apply mode.");
          const outcome = await migrateOne(
            pool, s3, kms, bucket, keyArn, doctorSupabaseUrl, doctorServiceRoleKey, row,
          );
          if (outcome === "migrated") migrated += 1;
          else changed += 1;
        } else {
          const file = await readLegacyAttachment(s3, bucket, row, doctorSupabaseUrl, doctorServiceRoleKey);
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
  const message = error instanceof Error ? error.message : "Unknown consultation attachment migration failure.";
  process.stderr.write("Consultation attachment migration stopped: " + message + "\n");
  process.exitCode = 1;
});
