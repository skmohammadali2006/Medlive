import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { GenerateDataKeyCommand, KMSClient } from "@aws-sdk/client-kms";
import { Pool, type PoolClient } from "pg";

type MetadataResource = "patient_profile" | "patient_health_vault_metadata" | "carecore_ai_log";

interface Candidate {
  id: string;
  patient_id: string;
  marker_encrypted: boolean;
  payload: Record<string, unknown>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RESOURCE_TYPES: MetadataResource[] = [
  "patient_profile",
  "patient_health_vault_metadata",
  "carecore_ai_log",
];

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + " is required.");
  return value;
}

function resourceAad(resourceType: MetadataResource, resourceId: string): Buffer {
  return Buffer.from("medlive:v1:patient:" + resourceType + ":" + resourceId, "utf8");
}

function kmsContext(
  resourceType: MetadataResource,
  resourceId: string,
  patientId: string,
): Record<string, string> {
  return {
    application: "medlive",
    schema_version: "1",
    project: "patient",
    resource_type: resourceType,
    resource_id: resourceId,
    patient_id: patientId,
  };
}

function hasPayload(payload: Record<string, unknown>): boolean {
  return Object.values(payload).some((value) => value !== undefined && value !== null && value !== "");
}

function hasOrphanedRedaction(row: Candidate, resourceType: MetadataResource): boolean {
  if (row.marker_encrypted) return true;
  if (resourceType === "patient_profile") {
    return row.payload.full_name === "Encrypted profile";
  }
  if (resourceType === "patient_health_vault_metadata") {
    return row.payload.title === "[encrypted]" || row.payload.mime_type === "application/octet-stream";
  }
  return row.payload.user_prompt === "[encrypted]" || row.payload.ai_response === "[encrypted]";
}

async function readCandidates(
  pool: Pool,
  resourceType: MetadataResource,
  limit: number,
  afterId: string | null,
): Promise<Candidate[]> {
  if (resourceType === "patient_profile") {
    const result = await pool.query<{
      id: string;
      full_name: string;
      phone: string | null;
      date_of_birth: string | null;
      locality: string | null;
      profile_encrypted: boolean;
    }>(
      "select p.id::text,p.full_name,p.phone,p.date_of_birth::text,p.locality,p.profile_encrypted " +
      "from public.patient_profiles p " +
      "where (p.profile_encrypted=false or not exists (" +
      "select 1 from public.medical_encryption_envelopes e where e.resource_type='patient_profile' " +
      "and e.resource_id=p.id and e.patient_id=p.id and e.is_current=true)) " +
      "and ($2::uuid is null or p.id>$2::uuid) " +
      "order by p.id asc limit $1",
      [limit, afterId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      patient_id: row.id,
      marker_encrypted: row.profile_encrypted,
      payload: {
        full_name: row.full_name,
        phone: row.phone,
        date_of_birth: row.date_of_birth,
        locality: row.locality,
      },
    }));
  }

  if (resourceType === "patient_health_vault_metadata") {
    const result = await pool.query<{
      id: string;
      patient_id: string;
      title: string;
      record_type: string;
      mime_type: string | null;
      recorded_on: string | null;
      metadata_encrypted: boolean;
    }>(
      "select r.id::text,r.patient_id::text,r.title,r.record_type,r.mime_type,r.recorded_on::text,r.metadata_encrypted " +
      "from public.patient_health_records r " +
      "where (r.metadata_encrypted=false or not exists (" +
      "select 1 from public.medical_encryption_envelopes e where e.resource_type='patient_health_vault_metadata' " +
      "and e.resource_id=r.id and e.patient_id=r.patient_id and e.is_current=true)) " +
      "and ($2::uuid is null or r.id>$2::uuid) " +
      "order by r.id asc limit $1",
      [limit, afterId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      patient_id: row.patient_id,
      marker_encrypted: row.metadata_encrypted,
      payload: {
        title: row.title,
        record_type: row.record_type,
        mime_type: row.mime_type,
        recorded_on: row.recorded_on,
      },
    }));
  }

  const result = await pool.query<{
    id: string;
    patient_id: string;
    user_prompt: string;
    ai_response: string;
    content_encrypted: boolean;
  }>(
    "select l.id::text,l.patient_id::text,l.user_prompt,l.ai_response,l.content_encrypted " +
    "from public.carecore_ai_logs l " +
    "where (l.content_encrypted=false or not exists (" +
    "select 1 from public.medical_encryption_envelopes e where e.resource_type='carecore_ai_log' " +
    "and e.resource_id=l.id and e.patient_id=l.patient_id and e.is_current=true)) " +
    "and ($2::uuid is null or l.id>$2::uuid) " +
    "order by l.id asc limit $1",
    [limit, afterId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    patient_id: row.patient_id,
    marker_encrypted: row.content_encrypted,
    payload: { user_prompt: row.user_prompt, ai_response: row.ai_response },
  }));
}

async function readCurrentForUpdate(
  client: PoolClient,
  resourceType: MetadataResource,
  resourceId: string,
): Promise<Candidate | null> {
  if (resourceType === "patient_profile") {
    const result = await client.query<{
      id: string;
      full_name: string;
      phone: string | null;
      date_of_birth: string | null;
      locality: string | null;
      profile_encrypted: boolean;
    }>(
      "select id::text,full_name,phone,date_of_birth::text,locality,profile_encrypted " +
      "from public.patient_profiles where id=$1::uuid for update",
      [resourceId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      patient_id: row.id,
      marker_encrypted: row.profile_encrypted,
      payload: {
        full_name: row.full_name,
        phone: row.phone,
        date_of_birth: row.date_of_birth,
        locality: row.locality,
      },
    };
  }

  if (resourceType === "patient_health_vault_metadata") {
    const result = await client.query<{
      id: string;
      patient_id: string;
      title: string;
      record_type: string;
      mime_type: string | null;
      recorded_on: string | null;
      metadata_encrypted: boolean;
    }>(
      "select id::text,patient_id::text,title,record_type,mime_type,recorded_on::text,metadata_encrypted " +
      "from public.patient_health_records where id=$1::uuid for update",
      [resourceId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      patient_id: row.patient_id,
      marker_encrypted: row.metadata_encrypted,
      payload: {
        title: row.title,
        record_type: row.record_type,
        mime_type: row.mime_type,
        recorded_on: row.recorded_on,
      },
    };
  }

  const result = await client.query<{
    id: string;
    patient_id: string;
    user_prompt: string;
    ai_response: string;
    content_encrypted: boolean;
  }>(
    "select id::text,patient_id::text,user_prompt,ai_response,content_encrypted " +
    "from public.carecore_ai_logs where id=$1::uuid for update",
    [resourceId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    patient_id: row.patient_id,
    marker_encrypted: row.content_encrypted,
    payload: { user_prompt: row.user_prompt, ai_response: row.ai_response },
  };
}

async function encryptPayload(
  kms: KMSClient,
  keyArn: string,
  resourceType: MetadataResource,
  row: Candidate,
): Promise<{ wrappedDek: Buffer; nonce: Buffer; ciphertext: Buffer; digest: string }> {
  const generated = await kms.send(new GenerateDataKeyCommand({
    KeyId: keyArn,
    KeySpec: "AES_256",
    EncryptionContext: kmsContext(resourceType, row.id, row.patient_id),
  }));
  if (!generated.Plaintext || generated.Plaintext.length !== 32 || !generated.CiphertextBlob) {
    generated.Plaintext?.fill(0);
    throw new Error("AWS KMS did not return a valid AES-256 data key.");
  }

  const key = Buffer.from(generated.Plaintext);
  const wrappedDek = Buffer.from(generated.CiphertextBlob);
  generated.Plaintext.fill(0);
  const nonce = randomBytes(12);
  let ciphertext: Buffer;
  try {
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(resourceAad(resourceType, row.id));
    const plaintext = Buffer.from(JSON.stringify(row.payload), "utf8");
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    plaintext.fill(0);
    ciphertext = Buffer.concat([body, cipher.getAuthTag()]);
  } finally {
    key.fill(0);
  }

  return {
    wrappedDek,
    nonce,
    ciphertext,
    digest: createHash("sha256").update(ciphertext).digest("hex"),
  };
}

async function migrateOne(
  pool: Pool,
  kms: KMSClient,
  keyArn: string,
  resourceType: MetadataResource,
  candidate: Candidate,
): Promise<"migrated" | "changed" | "empty"> {
  const client = await pool.connect();
  let encrypted: Awaited<ReturnType<typeof encryptPayload>> | null = null;
  try {
    await client.query("begin");
    await client.query(
      "select pg_advisory_xact_lock(hashtext($1),hashtext($2))",
      [resourceType, candidate.id],
    );
    const row = await readCurrentForUpdate(client, resourceType, candidate.id);
    if (
      !row ||
      row.patient_id !== candidate.patient_id ||
      row.marker_encrypted ||
      hasOrphanedRedaction(row, resourceType) ||
      !hasPayload(row.payload)
    ) {
      await client.query("rollback");
      return "empty";
    }
    const existing = await client.query(
      "select id from public.medical_encryption_envelopes " +
      "where resource_type=$1 and resource_id=$2::uuid and patient_id=$3::uuid and is_current=true limit 1",
      [resourceType, candidate.id, candidate.patient_id],
    );
    if (existing.rows[0]) {
      await client.query("rollback");
      return "changed";
    }

    encrypted = await encryptPayload(kms, keyArn, resourceType, row);
    await client.query(
      "update public.medical_encryption_envelopes set is_current=false " +
      "where resource_type=$1 and resource_id=$2::uuid and is_current=true",
      [resourceType, row.id],
    );
    await client.query(
      "insert into public.medical_encryption_envelopes " +
      "(resource_type,resource_id,patient_id,envelope_version,algorithm,kms_key_id," +
      "wrapped_dek_b64,nonce_b64,ciphertext_b64,storage_path,ciphertext_sha256,content_type,is_current,created_by) " +
      "values ($1,$2::uuid,$3::uuid,1,'AES-256-GCM',$4,$5,$6,$7,null,$8,'application/json',true,$3::uuid)",
      [
        resourceType,
        row.id,
        row.patient_id,
        keyArn,
        encrypted.wrappedDek.toString("base64"),
        encrypted.nonce.toString("base64"),
        encrypted.ciphertext.toString("base64"),
        encrypted.digest,
      ],
    );
    const finalized = await client.query<{ finalized: boolean }>(
      "select public.medlive_finalize_medical_encryption($1,$2::uuid,$3::uuid) as finalized",
      [resourceType, row.id, row.patient_id],
    );
    if (finalized.rows[0]?.finalized !== true) {
      throw new Error("The Patient metadata SQL finalizer rejected the resource or its envelope.");
    }
    await client.query("commit");
    return "migrated";
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    encrypted?.wrappedDek.fill(0);
    encrypted?.nonce.fill(0);
    encrypted?.ciphertext.fill(0);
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
  const onlyArg = args.find((arg) => arg.startsWith("--only="));
  const limit = limitArg ? Number(limitArg.slice("--limit=".length)) : 100;
  const afterId = afterArg ? afterArg.slice("--after=".length).trim() : null;
  const only = onlyArg ? onlyArg.slice("--only=".length).trim() as MetadataResource : null;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error("--limit must be between 1 and 1000.");
  if (afterId && !UUID.test(afterId)) throw new Error("--after must be a resource UUID.");
  if (afterId && !only) {
    throw new Error("--after requires --only so a single UUID cursor is not reused across multiple tables.");
  }
  if (only && !RESOURCE_TYPES.includes(only)) {
    throw new Error("--only must be patient_profile, patient_health_vault_metadata or carecore_ai_log.");
  }

  let region = "";
  let keyArn = "";
  let kms: KMSClient | null = null;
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
    kms = new KMSClient({ region });
  }

  const databaseUrl = requiredEnv("DATABASE_URL");
  if (!databaseUrl.startsWith("postgresql://")) throw new Error("DATABASE_URL must be a PostgreSQL TLS connection URI.");
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 8000,
    ssl: { rejectUnauthorized: true },
    application_name: "medlive-patient-metadata-migrator",
  });
  const doctorPool = apply ? new Pool({
    connectionString: requiredEnv("DOCTOR_DATABASE_URL"),
    max: 1,
    connectionTimeoutMillis: 8000,
    ssl: { rejectUnauthorized: true },
    application_name: "medlive-patient-metadata-doctor-mirror-sync",
  }) : null;
  let doctorMirrorSynced = 0;

  const summary: Record<string, Record<string, number>> = {};
  let invalid = 0;
  let failed = 0;
  try {
    for (const resourceType of (only ? [only] : RESOURCE_TYPES)) {
      const rows = await readCandidates(pool, resourceType, limit, afterId);
      const totals = { candidates: rows.length, validated: 0, migrated: 0, changed: 0, empty: 0, invalid: 0 };
      for (const candidate of rows) {
        try {
          if (
            !UUID.test(candidate.id) ||
            !UUID.test(candidate.patient_id) ||
            candidate.marker_encrypted ||
            hasOrphanedRedaction(candidate, resourceType)
          ) {
            totals.invalid += 1;
            invalid += 1;
            continue;
          }
          if (!hasPayload(candidate.payload)) {
            totals.empty += 1;
            continue;
          }
          if (apply) {
            if (!kms) throw new Error("KMS client is unavailable in apply mode.");
            const outcome = await migrateOne(pool, kms, keyArn, resourceType, candidate);
            if (outcome === "migrated") totals.migrated += 1;
            else totals.changed += 1;
          } else {
            totals.validated += 1;
          }
        } catch {
          totals.invalid += 1;
          invalid += 1;
          if (apply) failed += 1;
        }
      }
      summary[resourceType] = totals;
    }
    if (apply && doctorPool) doctorMirrorSynced = await syncDoctorHealthVaultMirror(pool, doctorPool);
  } finally {
    await pool.end();
    await doctorPool?.end();
    kms?.destroy();
  }

  process.stdout.write(JSON.stringify({
    project: "patient",
    mode: apply ? "apply" : "dry_run",
    limit_per_resource_type: limit,
    after_id_supplied: Boolean(afterId),
    resources: summary,
    doctor_health_vault_mirror_synced: doctorMirrorSynced,
    invalid,
    failed,
    plaintext_metadata_deleted: apply ? "only after successful per-row envelope commit" : 0,
  }) + "\n");
  if (invalid > 0 || failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown Patient metadata migration failure.";
  process.stderr.write("Patient metadata migration stopped: " + message + "\n");
  process.exitCode = 1;
});
