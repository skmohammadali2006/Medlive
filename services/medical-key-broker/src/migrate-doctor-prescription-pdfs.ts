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

interface PrescriptionPdfRow {
  id: string;
  consultation_id: string;
  patient_id: string;
  doctor_id: string;
  status: string;
  pdf_storage_path: string;
  pdf_sha256: string | null;
  pdf_encrypted: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PDF_BYTES = 20 * 1024 * 1024;

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + " is required.");
  return value;
}

function assertLegacyPdfPath(row: PrescriptionPdfRow): void {
  const path = row.pdf_storage_path;
  if (
    !UUID.test(row.id) ||
    !UUID.test(row.consultation_id) ||
    !UUID.test(row.patient_id) ||
    !UUID.test(row.doctor_id) ||
    !path.startsWith("prescriptions/" + row.id + "/") ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("%") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error("Legacy prescription PDF path or resource relationship is invalid.");
  }
  const parts = path.split("/");
  if (
    parts.length !== 3 ||
    parts[0] !== "prescriptions" ||
    parts[1] !== row.id ||
    !/^[0-9a-f-]{36}\.pdf$/i.test(parts[2] ?? "")
  ) {
    throw new Error("Legacy prescription PDF path is not a versioned R2 PDF object.");
  }
}

function kmsContext(row: PrescriptionPdfRow): Record<string, string> {
  return {
    application: "medlive",
    schema_version: "1",
    project: "doctor",
    resource_type: "prescription_pdf",
    resource_id: row.id,
    patient_id: row.patient_id,
  };
}

function resourceAad(prescriptionId: string): Buffer {
  return Buffer.from("medlive:v1:doctor:prescription_pdf:" + prescriptionId, "utf8");
}

async function readPdf(
  s3: S3Client,
  bucket: string,
  row: PrescriptionPdfRow,
): Promise<Buffer> {
  assertLegacyPdfPath(row);
  const response = await s3.send(new GetObjectCommand({
    Bucket: bucket,
    Key: row.pdf_storage_path,
  }));
  if (
    typeof response.ContentLength === "number" &&
    (response.ContentLength < 1 || response.ContentLength > MAX_PDF_BYTES)
  ) {
    throw new Error("Legacy prescription PDF is outside the allowed size.");
  }
  if (!response.Body) throw new Error("Legacy prescription PDF has no body.");
  if (response.ContentType && !["application/pdf", "binary/octet-stream", "application/octet-stream"].includes(response.ContentType)) {
    throw new Error("Legacy prescription object has an unsupported MIME type.");
  }
  const bytes = Buffer.from(await response.Body.transformToByteArray());
  if (
    bytes.length < 5 ||
    bytes.length > MAX_PDF_BYTES ||
    !bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))
  ) {
    bytes.fill(0);
    throw new Error("The source object is not a valid plaintext PDF.");
  }
  return bytes;
}

async function encryptPdf(
  kms: KMSClient,
  keyArn: string,
  row: PrescriptionPdfRow,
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
  id: string,
): Promise<PrescriptionPdfRow | null> {
  const result = await client.query<PrescriptionPdfRow>(
    "select id::text,consultation_id::text,patient_id::text,doctor_id::text,status,pdf_storage_path,pdf_sha256,pdf_encrypted " +
    "from public.prescriptions where id=$1::uuid for update",
    [id],
  );
  return result.rows[0] ?? null;
}

async function migrateOne(
  pool: Pool,
  s3: S3Client,
  kms: KMSClient,
  bucket: string,
  keyArn: string,
  candidate: PrescriptionPdfRow,
): Promise<"migrated" | "changed"> {
  const client = await pool.connect();
  let plaintext: Buffer | null = null;
  let encrypted: Awaited<ReturnType<typeof encryptPdf>> | null = null;
  let objectKey = "";
  let uploaded = false;
  try {
    await client.query("begin");
    await client.query(
      "select pg_advisory_xact_lock(hashtext($1),hashtext($2))",
      ["prescription_pdf", candidate.id],
    );
    const row = await readCurrentForUpdate(client, candidate.id);
    if (
      !row ||
      row.status !== "signed" ||
      row.consultation_id !== candidate.consultation_id ||
      row.patient_id !== candidate.patient_id ||
      row.doctor_id !== candidate.doctor_id ||
      row.pdf_storage_path !== candidate.pdf_storage_path ||
      row.pdf_encrypted !== false
    ) {
      await client.query("rollback");
      return "changed";
    }

    const currentEnvelope = await client.query(
      "select id from public.medical_encryption_envelopes " +
      "where resource_type='prescription_pdf' and resource_id=$1::uuid " +
      "and patient_id=$2::uuid and consultation_id=$3::uuid and is_current=true limit 1",
      [row.id, row.patient_id, row.consultation_id],
    );
    if (currentEnvelope.rows[0]) {
      await client.query("rollback");
      return "changed";
    }

    plaintext = await readPdf(s3, bucket, row);
    encrypted = await encryptPdf(kms, keyArn, row, plaintext);
    objectKey = "prescriptions/" + row.id + "/" + randomUUID() + ".pdf";

    try {
      await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }));
      throw new Error("The destination prescription object already exists. Inspect the R2 orphan before retrying.");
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
      Metadata: {
        sha256: encrypted.digest,
        encrypted: "true",
        consultation_id: row.consultation_id,
      },
    }));
    uploaded = true;

    await client.query(
      "update public.medical_encryption_envelopes set is_current=false " +
      "where resource_type='prescription_pdf' and resource_id=$1::uuid and is_current=true",
      [row.id],
    );
    await client.query(
      "insert into public.medical_encryption_envelopes " +
      "(resource_type,resource_id,consultation_id,patient_id,doctor_id,envelope_version,algorithm,kms_key_id," +
      "wrapped_dek_b64,nonce_b64,ciphertext_b64,storage_path,ciphertext_sha256,content_type,is_current,created_by) " +
      "values ('prescription_pdf',$1::uuid,$2::uuid,$3::uuid,$4::uuid,1,'AES-256-GCM',$5,$6,$7,null,$8,$9,'application/pdf',true,$4::uuid)",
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
      ],
    );
    const updated = await client.query(
      "update public.prescriptions set pdf_storage_path=$2,pdf_sha256=$3,pdf_encrypted=true " +
      "where id=$1::uuid and status='signed' and pdf_storage_path=$4",
      [row.id, objectKey, encrypted.digest, row.pdf_storage_path],
    );
    if (updated.rowCount !== 1) {
      throw new Error("The signed prescription path changed while its encrypted PDF was being registered.");
    }

    await client.query("commit");
    uploaded = false;
    return "migrated";
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    plaintext?.fill(0);
    encrypted?.wrappedDek.fill(0);
    encrypted?.nonce.fill(0);
    encrypted?.ciphertext.fill(0);
    if (uploaded && objectKey) {
      try {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }));
      } catch {
        throw new Error("Prescription PDF migration did not commit and its staged ciphertext could not be cleaned up. Inspect the R2 orphan inventory.");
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
  if (afterId && !UUID.test(afterId)) throw new Error("--after must be a prescription UUID.");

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
    application_name: "medlive-doctor-prescription-pdf-migrator",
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

  let candidates = 0;
  let validated = 0;
  let migrated = 0;
  let changed = 0;
  let invalid = 0;
  let failed = 0;

  try {
    const result = await pool.query<PrescriptionPdfRow>(
      "select p.id::text,p.consultation_id::text,p.patient_id::text,p.doctor_id::text," +
      "p.status,p.pdf_storage_path,p.pdf_sha256,p.pdf_encrypted " +
      "from public.prescriptions p " +
      "where p.status='signed' and p.pdf_storage_path is not null and p.pdf_encrypted=false " +
      "and ($1::uuid is null or p.id>$1::uuid) " +
      "and not exists (select 1 from public.medical_encryption_envelopes e " +
      "where e.resource_type='prescription_pdf' and e.resource_id=p.id " +
      "and e.patient_id=p.patient_id and e.consultation_id=p.consultation_id and e.is_current=true) " +
      "order by p.id asc limit $2",
      [afterId, limit],
    );
    candidates = result.rows.length;

    for (const row of result.rows) {
      try {
        assertLegacyPdfPath(row);
        if (apply) {
          if (!kms) throw new Error("KMS client is unavailable in apply mode.");
          const outcome = await migrateOne(pool, s3, kms, bucket, keyArn, row);
          if (outcome === "migrated") migrated += 1;
          else changed += 1;
        } else {
          const bytes = await readPdf(s3, bucket, row);
          bytes.fill(0);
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
  const message = error instanceof Error ? error.message : "Unknown prescription PDF migration failure.";
  process.stderr.write("Prescription PDF migration stopped: " + message + "\n");
  process.exitCode = 1;
});
