import { createDecipheriv, createHash } from "node:crypto";
import { DecryptCommand, KMSClient } from "@aws-sdk/client-kms";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Pool } from "pg";

type DataProject = "patient" | "doctor";
type FailureCode =
  | "kms_key_mismatch"
  | "ciphertext_digest_mismatch"
  | "r2_object_unavailable"
  | "kms_decrypt_failed"
  | "gcm_authentication_failed"
  | "schema_invalid"
  | "file_signature_mismatch"
  | "ciphertext_missing"
  | "unsupported_envelope";

interface EnvelopeRow {
  id: string;
  resource_type: string;
  resource_id: string;
  patient_id: string;
  consultation_id: string | null;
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

interface VerifiedPayload {
  digest: string | null;
  failureCode: FailureCode | null;
}

interface MigrationStatusRow {
  resource_type: string;
  total_records: string;
  encrypted_records: string;
  legacy_records: string;
}

class VerificationFailure extends Error {
  readonly code: FailureCode;

  constructor(code: FailureCode) {
    super(code);
    this.code = code;
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function decodeBase64(value: string): Buffer {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new VerificationFailure("unsupported_envelope");
  }
  return Buffer.from(value, "base64");
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function encryptionContext(project: DataProject, row: EnvelopeRow): Record<string, string> {
  return {
    application: "medlive",
    schema_version: "1",
    project,
    resource_type: row.resource_type,
    resource_id: row.resource_id,
    patient_id: row.patient_id,
  };
}

function resourceAad(project: DataProject, row: EnvelopeRow): Buffer {
  return Buffer.from(
    `medlive:v1:${project}:${row.resource_type}:${row.resource_id}`,
    "utf8",
  );
}

function assertSafeObjectPath(project: DataProject, row: EnvelopeRow): string {
  const path = row.storage_path ?? "";
  if (!path || path.startsWith("/") || path.includes("\\") || path.includes("%") ||
      path.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new VerificationFailure("unsupported_envelope");
  }

  const patientRecord = project === "patient" &&
    row.resource_type === "patient_health_record" &&
    path === `patients/${row.patient_id}/records/${row.resource_id}/encrypted.bin`;
  const doctorCredential = project === "doctor" &&
    row.resource_type === "doctor_credential_file" &&
    path === `doctors/${row.patient_id}/credentials/${row.resource_id}/encrypted.bin`;
  const doctorSignaturePrefix = `doctors/${row.patient_id}/signatures/`;
  const doctorSignatureParts = path.startsWith(doctorSignaturePrefix)
    ? path.slice(doctorSignaturePrefix.length).split("/")
    : [];
  const doctorSignature = project === "doctor" &&
    row.resource_type === "doctor_signature" &&
    doctorSignatureParts.length === 2 &&
    typeof doctorSignatureParts[0] === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(doctorSignatureParts[0]) &&
    doctorSignatureParts[1] === "encrypted.bin";
  const uuidFileName = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.pdf$/i;
  const prescriptionPdf = project === "doctor" &&
    row.resource_type === "prescription_pdf" &&
    path.startsWith(`prescriptions/${row.resource_id}/`) &&
    path.split("/").length === 3 &&
    path.split("/")[2] !== undefined &&
    uuidFileName.test(path.split("/")[2] ?? "");
  const consultationAttachment = project === "doctor" &&
    row.resource_type === "consultation_attachment" &&
    Boolean(row.consultation_id) &&
    path === `consultations/${row.consultation_id}/attachments/${row.resource_id}/encrypted.bin`;

  if (!patientRecord && !doctorCredential && !doctorSignature && !prescriptionPdf && !consultationAttachment) {
    throw new VerificationFailure("unsupported_envelope");
  }
  return path;
}

async function readCiphertext(
  row: EnvelopeRow,
  project: DataProject,
  s3: S3Client | null,
  bucket: string | null,
): Promise<Buffer> {
  if (row.ciphertext_b64 && row.storage_path) {
    throw new VerificationFailure("unsupported_envelope");
  }
  if (row.ciphertext_b64) {
    const bytes = decodeBase64(row.ciphertext_b64);
    if (bytes.length < 16) throw new VerificationFailure("ciphertext_missing");
    return bytes;
  }
  if (!row.storage_path || !s3 || !bucket) {
    throw new VerificationFailure("ciphertext_missing");
  }

  const key = assertSafeObjectPath(project, row);
  try {
    const result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!result.Body) throw new Error("No response body.");
    const bytes = Buffer.from(await result.Body.transformToByteArray());
    if (!bytes.length) throw new Error("Empty object.");
    return bytes;
  } catch {
    throw new VerificationFailure("r2_object_unavailable");
  }
}

function verifyPlaintext(row: EnvelopeRow, plaintext: Buffer): void {
  if (!plaintext.length) throw new VerificationFailure("schema_invalid");
  const mime = row.content_type?.toLowerCase() ?? "";

  if (mime === "application/pdf") {
    if (!plaintext.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
      throw new VerificationFailure("file_signature_mismatch");
    }
    return;
  }
  if (mime === "image/jpeg") {
    if (plaintext.length < 3 ||
        !plaintext.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
      throw new VerificationFailure("file_signature_mismatch");
    }
    return;
  }
  if (mime === "image/png") {
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (plaintext.length < signature.length || !plaintext.subarray(0, 8).equals(signature)) {
      throw new VerificationFailure("file_signature_mismatch");
    }
    return;
  }

  const jsonResourceTypes = new Set([
    "patient_profile",
    "doctor_profile",
    "patient_health_vault_metadata",
    "doctor_credential_metadata",
    "consultation_location",
    "consultation_location_state",
    "audio_call_location_state",
    "carecore_ai_log",
    "consultation_symptoms",
    "clinical_note",
    "prescription",
    "transcript_segment",
    "transcript_summary",
  ]);
  if (jsonResourceTypes.has(row.resource_type) &&
      mime !== "application/json" && !mime.endsWith("+json")) {
    throw new VerificationFailure("schema_invalid");
  }
  if (
    row.resource_type === "consultation_message" &&
    mime !== "text/plain" &&
    mime !== "text/plain; charset=utf-8"
  ) {
    throw new VerificationFailure("schema_invalid");
  }
  if (
    !jsonResourceTypes.has(row.resource_type) &&
    row.resource_type !== "consultation_message" &&
    !["application/pdf", "image/png", "image/jpeg"].includes(mime)
  ) {
    throw new VerificationFailure("unsupported_envelope");
  }

  if (row.resource_type === "consultation_message") {
    try {
      const value = new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
      if (!value.trim() || value.includes("\u0000")) {
        throw new VerificationFailure("schema_invalid");
      }
    } catch (error) {
      if (error instanceof VerificationFailure) throw error;
      throw new VerificationFailure("schema_invalid");
    }
    return;
  }

  if (mime === "application/json" || mime.endsWith("+json")) {
    let value: unknown;
    try {
      value = JSON.parse(plaintext.toString("utf8")) as unknown;
    } catch {
      throw new VerificationFailure("schema_invalid");
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new VerificationFailure("schema_invalid");
    }
    const fields: Record<string, string[]> = {
      patient_profile: ["full_name", "phone", "date_of_birth", "locality"],
      doctor_profile: ["phone", "registration_number", "registration_council"],
      patient_health_vault_metadata: ["title", "record_type", "mime_type", "recorded_on"],
      doctor_credential_metadata: ["title", "credential_type"],
      carecore_ai_log: ["user_prompt", "ai_response"],
      consultation_location: ["participant_id", "participant_role", "event_stage", "latitude", "longitude", "accuracy_meters", "locality", "captured_at"],
      consultation_location_state: [
        "patient_display_name", "patient_locality", "patient_live_latitude",
        "patient_live_longitude", "patient_live_accuracy_m", "patient_location_updated_at",
        "doctor_live_latitude", "doctor_live_longitude", "doctor_live_accuracy_m",
        "doctor_location_updated_at",
      ],
      audio_call_location_state: [
        "patient_start_latitude", "patient_start_longitude",
        "doctor_start_latitude", "doctor_start_longitude",
      ],
      consultation_symptoms: ["symptoms_summary"],
      clinical_note: ["subjective", "objective", "assessment", "plan"],
      prescription: ["diagnosis", "medicines", "instructions", "follow_up_on"],
      consultation_message: ["body"],
      transcript_segment: ["transcript_text", "english_translation"],
      transcript_summary: ["summary_text"],
    };
    const required = fields[row.resource_type] ?? [];
    for (const field of required) {
      if (!(field in value)) throw new VerificationFailure("schema_invalid");
    }
  }
}

const kmsClients = new Map<string, KMSClient>();

function kmsForKeyArn(arn: string): KMSClient {
  const keyRegion = arn.split(":")[3] ?? "";
  if (!keyRegion) throw new Error("KMS key ARN must contain a region.");
  let client = kmsClients.get(keyRegion);
  if (!client) {
    client = new KMSClient({ region: keyRegion });
    kmsClients.set(keyRegion, client);
  }
  return client;
}

async function verifyEnvelope(
  row: EnvelopeRow,
  project: DataProject,
  acceptedKeyArns: readonly string[],
  kmsForKeyArn: (arn: string) => KMSClient,
  s3: S3Client | null,
  bucket: string | null,
): Promise<VerifiedPayload> {
  let ciphertext: Buffer | null = null;
  let key: Buffer | null = null;
  let plaintext: Buffer | null = null;
  let digest: string | null = null;

  try {
    if (row.envelope_version !== 1 || row.algorithm !== "AES-256-GCM") {
      throw new VerificationFailure("unsupported_envelope");
    }
    if (!acceptedKeyArns.includes(row.kms_key_id)) {
      throw new VerificationFailure("kms_key_mismatch");
    }

    ciphertext = await readCiphertext(row, project, s3, bucket);
    digest = sha256(ciphertext);
    if (!row.ciphertext_sha256 || digest !== row.ciphertext_sha256) {
      throw new VerificationFailure("ciphertext_digest_mismatch");
    }

    const wrapped = decodeBase64(row.wrapped_dek_b64);
    const nonce = decodeBase64(row.nonce_b64);
    if (wrapped.length < 32 || nonce.length !== 12 || ciphertext.length < 16) {
      throw new VerificationFailure("unsupported_envelope");
    }

    let kmsPlaintext: Uint8Array | undefined;
    try {
      const result = await kmsForKeyArn(row.kms_key_id).send(new DecryptCommand({
        KeyId: row.kms_key_id,
        CiphertextBlob: wrapped,
        EncryptionContext: encryptionContext(project, row),
      }));
      kmsPlaintext = result.Plaintext;
      if (!kmsPlaintext || kmsPlaintext.length !== 32) {
        throw new VerificationFailure("kms_decrypt_failed");
      }
      key = Buffer.from(kmsPlaintext);
    } catch (error) {
      if (error instanceof VerificationFailure) throw error;
      throw new VerificationFailure("kms_decrypt_failed");
    } finally {
      kmsPlaintext?.fill(0);
      wrapped.fill(0);
    }

    try {
      const tag = ciphertext.subarray(ciphertext.length - 16);
      const body = ciphertext.subarray(0, ciphertext.length - 16);
      const decipher = createDecipheriv("aes-256-gcm", key, nonce);
      decipher.setAAD(resourceAad(project, row));
      decipher.setAuthTag(tag);
      plaintext = Buffer.concat([decipher.update(body), decipher.final()]);
    } catch {
      throw new VerificationFailure("gcm_authentication_failed");
    }

    verifyPlaintext(row, plaintext);
    return { digest, failureCode: null };
  } catch (error) {
    const failureCode = error instanceof VerificationFailure
      ? error.code
      : "unsupported_envelope";
    return { digest: digest ?? row.ciphertext_sha256, failureCode };
  } finally {
    key?.fill(0);
    plaintext?.fill(0);
    ciphertext?.fill(0);
  }
}

async function main(): Promise<void> {
  const projectValue = requiredEnv("MEDLIVE_DATA_PROJECT");
  if (projectValue !== "patient" && projectValue !== "doctor") {
    throw new Error("MEDLIVE_DATA_PROJECT must be patient or doctor.");
  }
  const project: DataProject = projectValue;
  const lambdaRegion = requiredEnv("AWS_REGION");
  if (!/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(lambdaRegion)) {
    throw new Error("AWS_REGION is invalid.");
  }
  const expectedKeyArn = requiredEnv("EXPECTED_KMS_KEY_ARN");
  const previousKeyEnv = process.env[project.toUpperCase() + "_KMS_KEY_ARN_PREVIOUS"] ?? "";
  const acceptedKeyArns = Array.from(new Set([
    expectedKeyArn,
    ...previousKeyEnv.split(",").map((value) => value.trim()).filter(Boolean),
  ]));
  for (const arn of acceptedKeyArns) {
    const parts = arn.split(":");
    if (
      parts.length !== 6 || parts[0] !== "arn" ||
      !["aws", "aws-us-gov", "aws-cn"].includes(parts[1] ?? "") ||
      parts[2] !== "kms" || !/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(parts[3] ?? "") ||
      !/^\d{12}$/.test(parts[4] ?? "") ||
      !/^key\/[A-Za-z0-9-]+$/.test(parts[5] ?? "")
    ) {
      throw new Error(project.toUpperCase() + "_KMS_KEY_ARN_PREVIOUS contains an invalid regional KMS key ARN.");
    }
    kmsForKeyArn(arn);
  }
  const databaseUrl = requiredEnv("DATABASE_URL");
  const pageSize = Number(process.env.VERIFIER_BATCH_SIZE ?? "250");
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 5000) {
    throw new Error("VERIFIER_BATCH_SIZE must be between 1 and 5000.");
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 8000,
    ssl: { rejectUnauthorized: true },
    application_name: "medlive-medical-encryption-verifier",
  });

  const endpoint = process.env.MEDLIVE_R2_ENDPOINT?.trim() || "";
  const accessKeyId = process.env.MEDLIVE_R2_ACCESS_KEY_ID?.trim() || "";
  const secretAccessKey = process.env.MEDLIVE_R2_SECRET_ACCESS_KEY?.trim() || "";
  const bucket = process.env.MEDLIVE_R2_BUCKET?.trim() || null;
  const hasR2Config = Boolean(endpoint && accessKeyId && secretAccessKey && bucket);
  const s3 = hasR2Config
    ? new S3Client({
        region: "auto",
        endpoint,
        forcePathStyle: true,
        credentials: { accessKeyId, secretAccessKey },
      })
    : null;

  let lastId: string | null = null;
  let total = 0;
  let verified = 0;
  let failed = 0;
  let inventory: MigrationStatusRow[] = [];
  let legacyRecords = 0n;

  try {
    const inventoryResult = await pool.query<MigrationStatusRow>(
      `select resource_type, total_records::text, encrypted_records::text, legacy_records::text
       from public.medlive_medical_encryption_migration_status()
       order by resource_type`,
    );
    inventory = inventoryResult.rows;
    legacyRecords = inventory.reduce((sum, row) => sum + BigInt(row.legacy_records), 0n);

    const consultationSelect = project === "doctor"
      ? "consultation_id::text as consultation_id"
      : "null::text as consultation_id";

    for (;;) {
      const batch: { rows: EnvelopeRow[] } = await pool.query<EnvelopeRow>(
        `select
           id, resource_type, resource_id, patient_id, ${consultationSelect},
           envelope_version, algorithm, kms_key_id, wrapped_dek_b64,
           nonce_b64, ciphertext_b64, storage_path, ciphertext_sha256, content_type
         from public.medical_encryption_envelopes
         where is_current = true
           and ($1::uuid is null or id > $1::uuid)
         order by id asc
         limit $2`,
        [lastId, pageSize],
      );
      if (!batch.rows.length) break;

      for (const row of batch.rows) {
        total += 1;
        const result = await verifyEnvelope(row, project, acceptedKeyArns, kmsForKeyArn, s3, bucket);
        const status = result.failureCode ? "failed" : "verified";
        await pool.query(
          `insert into public.medical_encryption_verification_results
             (envelope_id, resource_type, resource_id, patient_id, ciphertext_sha256, verification_status, failure_code)
           values ($1,$2,$3,$4,$5,$6,$7)`,
          [
            row.id,
            row.resource_type,
            row.resource_id,
            row.patient_id,
            result.digest,
            status,
            result.failureCode,
          ],
        );
        if (result.failureCode) failed += 1;
        else verified += 1;
      }

      lastId = batch.rows[batch.rows.length - 1]?.id ?? lastId;
      if (batch.rows.length < pageSize) break;
    }
  } finally {
    await pool.end();
    for (const client of kmsClients.values()) client.destroy();
    s3?.destroy();
  }

  // Aggregate inventory only. No clinical text, filenames, IDs, key material or URLs are printed.
  process.stdout.write(JSON.stringify({
    project,
    inventory,
    envelopes_scanned: total,
    verified,
    failed,
    remaining_legacy_records: legacyRecords.toString(),
  }) + "\n");
  if (failed > 0 || legacyRecords > 0n) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown verifier failure.";
  process.stderr.write(`Medical encryption verification stopped: ${message}\n`);
  process.exitCode = 1;
});
