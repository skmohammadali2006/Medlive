import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { GenerateDataKeyCommand, KMSClient } from "@aws-sdk/client-kms";
import { Pool, type PoolClient } from "pg";

type MetadataResource = "doctor_profile" | "doctor_credential_metadata";

interface Candidate {
  id: string;
  doctor_id: string;
  marker_encrypted: boolean;
  payload: Record<string, unknown>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RESOURCE_TYPES: MetadataResource[] = ["doctor_profile", "doctor_credential_metadata"];

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + " is required.");
  return value;
}

function aad(resourceType: MetadataResource, id: string): Buffer {
  return Buffer.from("medlive:v1:doctor:" + resourceType + ":" + id, "utf8");
}

function kmsContext(resourceType: MetadataResource, id: string, doctorId: string): Record<string, string> {
  return {
    application: "medlive",
    schema_version: "1",
    project: "doctor",
    resource_type: resourceType,
    resource_id: id,
    patient_id: doctorId,
  };
}

function hasPayload(payload: Record<string, unknown>): boolean {
  return Object.values(payload).some((value) =>
    value !== undefined && value !== null && value !== ""
  );
}

function hasOrphanedRedaction(row: Candidate, resourceType: MetadataResource): boolean {
  if (row.marker_encrypted) return true;
  if (resourceType === "doctor_credential_metadata") {
    return row.payload.title === "[encrypted]";
  }
  return Object.values(row.payload).some((value) => value === "[encrypted]" || value === "Encrypted profile");
}

async function readCandidates(
  pool: Pool,
  resourceType: MetadataResource,
  limit: number,
  afterId: string | null,
): Promise<Candidate[]> {
  if (resourceType === "doctor_profile") {
    const result = await pool.query<{
      id: string;
      phone: string | null;
      registration_number: string | null;
      registration_council: string | null;
      profile_encrypted: boolean;
    }>(
      "select p.id::text,p.phone,p.registration_number,p.registration_council,p.profile_encrypted " +
      "from public.doctor_profiles p " +
      "where (p.profile_encrypted=false or not exists (" +
      "select 1 from public.medical_encryption_envelopes e where e.resource_type='doctor_profile' " +
      "and e.resource_id=p.id and e.patient_id=p.id and e.doctor_id=p.id and e.consultation_id is null and e.is_current=true)) " +
      "and ($2::uuid is null or p.id>$2::uuid) " +
      "order by p.id asc limit $1",
      [limit, afterId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      doctor_id: row.id,
      marker_encrypted: row.profile_encrypted,
      payload: {
        phone: row.phone,
        registration_number: row.registration_number,
        registration_council: row.registration_council,
      },
    }));
  }

  const result = await pool.query<{
    id: string;
    doctor_id: string;
    credential_type: string | null;
    title: string | null;
    metadata_encrypted: boolean;
  }>(
    "select c.id::text,c.doctor_id::text,c.credential_type,c.title,c.metadata_encrypted " +
    "from public.doctor_credentials c " +
    "where (c.metadata_encrypted=false or not exists (" +
    "select 1 from public.medical_encryption_envelopes e where e.resource_type='doctor_credential_metadata' " +
    "and e.resource_id=c.id and e.patient_id=c.doctor_id and e.doctor_id=c.doctor_id " +
    "and e.consultation_id is null and e.is_current=true)) " +
    "and ($2::uuid is null or c.id>$2::uuid) " +
    "order by c.id asc limit $1",
    [limit, afterId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    doctor_id: row.doctor_id,
    marker_encrypted: row.metadata_encrypted,
    payload: { title: row.title, credential_type: row.credential_type },
  }));
}

async function readCurrentForUpdate(
  client: PoolClient,
  resourceType: MetadataResource,
  resourceId: string,
): Promise<Candidate | null> {
  if (resourceType === "doctor_profile") {
    const result = await client.query<{
      id: string;
      phone: string | null;
      registration_number: string | null;
      registration_council: string | null;
      profile_encrypted: boolean;
    }>(
      "select id::text,phone,registration_number,registration_council,profile_encrypted " +
      "from public.doctor_profiles where id=$1::uuid for update",
      [resourceId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      doctor_id: row.id,
      marker_encrypted: row.profile_encrypted,
      payload: {
        phone: row.phone,
        registration_number: row.registration_number,
        registration_council: row.registration_council,
      },
    };
  }

  const result = await client.query<{
    id: string;
    doctor_id: string;
    credential_type: string | null;
    title: string | null;
    metadata_encrypted: boolean;
  }>(
    "select id::text,doctor_id::text,credential_type,title,metadata_encrypted " +
    "from public.doctor_credentials where id=$1::uuid for update",
    [resourceId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    doctor_id: row.doctor_id,
    marker_encrypted: row.metadata_encrypted,
    payload: { title: row.title, credential_type: row.credential_type },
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
    EncryptionContext: kmsContext(resourceType, row.id, row.doctor_id),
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
    cipher.setAAD(aad(resourceType, row.id));
    const plaintext = Buffer.from(JSON.stringify(row.payload), "utf8");
    const encryptedBody = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    plaintext.fill(0);
    ciphertext = Buffer.concat([encryptedBody, cipher.getAuthTag()]);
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
      row.doctor_id !== candidate.doctor_id ||
      row.marker_encrypted ||
      hasOrphanedRedaction(row, resourceType) ||
      !hasPayload(row.payload)
    ) {
      await client.query("rollback");
      return "empty";
    }
    const existing = await client.query(
      "select id from public.medical_encryption_envelopes " +
      "where resource_type=$1 and resource_id=$2::uuid and is_current=true limit 1",
      [resourceType, candidate.id],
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
      "(resource_type,resource_id,consultation_id,patient_id,doctor_id,envelope_version,algorithm,kms_key_id," +
      "wrapped_dek_b64,nonce_b64,ciphertext_b64,storage_path,ciphertext_sha256,content_type,is_current,created_by) " +
      "values ($1,$2::uuid,null,$3::uuid,$3::uuid,1,'AES-256-GCM',$4,$5,$6,$7,null,$8,'application/json',true,$3::uuid)",
      [
        resourceType,
        row.id,
        row.doctor_id,
        keyArn,
        encrypted.wrappedDek.toString("base64"),
        encrypted.nonce.toString("base64"),
        encrypted.ciphertext.toString("base64"),
        encrypted.digest,
      ],
    );
    const finalizer = await client.query<{ finalized: boolean }>(
      "select public.medlive_finalize_medical_encryption($1,$2::uuid,null,$3::uuid) as finalized",
      [resourceType, row.id, row.doctor_id],
    );
    if (finalizer.rows[0]?.finalized !== true) {
      throw new Error("The Doctor metadata SQL finalizer rejected the resource or its envelope.");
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

async function main(): Promise<void> {
  if (process.env.MEDLIVE_DATA_PROJECT?.trim() !== "doctor") {
    throw new Error("MEDLIVE_DATA_PROJECT must be doctor.");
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
  if (only && !RESOURCE_TYPES.includes(only)) throw new Error("--only must be doctor_profile or doctor_credential_metadata.");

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
    ) throw new Error("EXPECTED_KMS_KEY_ARN must be a full Doctor KMS key ARN in AWS_REGION.");
    kms = new KMSClient({ region });
  }

  const databaseUrl = requiredEnv("DATABASE_URL");
  if (!databaseUrl.startsWith("postgresql://")) throw new Error("DATABASE_URL must be a PostgreSQL TLS connection URI.");
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 8000,
    ssl: { rejectUnauthorized: true },
    application_name: "medlive-doctor-metadata-migrator",
  });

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
            !UUID.test(candidate.doctor_id) ||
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
  } finally {
    await pool.end();
    kms?.destroy();
  }

  process.stdout.write(JSON.stringify({
    project: "doctor",
    mode: apply ? "apply" : "dry_run",
    limit_per_resource_type: limit,
    after_id_supplied: Boolean(afterId),
    resources: summary,
    invalid,
    failed,
    plaintext_metadata_deleted: apply ? "only after successful per-row envelope commit" : 0,
  }) + "\n");
  if (invalid > 0 || failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown Doctor metadata migration failure.";
  process.stderr.write("Doctor metadata migration stopped: " + message + "\n");
  process.exitCode = 1;
});
