import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { GenerateDataKeyCommand, KMSClient } from "@aws-sdk/client-kms";
import { Pool, type PoolClient } from "pg";

type LocationResource =
  | "consultation_location"
  | "consultation_location_state"
  | "audio_call_location_state";

interface Candidate {
  id: string;
  resource_type: LocationResource;
  consultation_id: string;
  patient_id: string;
  doctor_id: string | null;
  marker_encrypted: boolean;
  payload: Record<string, unknown>;
}

interface MigratedRow {
  id: string;
  consultation_id: string;
  patient_id: string;
  doctor_id: string | null;
  marker_encrypted: boolean;
  payload: Record<string, unknown>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RESOURCE_TYPES: LocationResource[] = [
  "consultation_location",
  "consultation_location_state",
  "audio_call_location_state",
];

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + " is required.");
  return value;
}

function validNullableUuid(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const id = String(value);
  if (!UUID.test(id)) throw new Error("A location row contains an invalid linked UUID.");
  return id;
}

function resourceAad(resourceType: LocationResource, resourceId: string): Buffer {
  return Buffer.from("medlive:v1:doctor:" + resourceType + ":" + resourceId, "utf8");
}

function kmsContext(
  resourceType: LocationResource,
  resourceId: string,
  patientId: string,
): Record<string, string> {
  return {
    application: "medlive",
    schema_version: "1",
    project: "doctor",
    resource_type: resourceType,
    resource_id: resourceId,
    patient_id: patientId,
  };
}

function hasSensitiveValues(value: Record<string, unknown>): boolean {
  return Object.values(value).some((item) => item !== null && item !== undefined && item !== "");
}

async function readCandidateBatch(
  pool: Pool,
  resourceType: LocationResource,
  limit: number,
  afterId: string | null,
): Promise<Candidate[]> {
  if (resourceType === "consultation_location") {
    const result = await pool.query<{
      id: string;
      consultation_id: string;
      patient_id: string;
      doctor_id: string | null;
      audio_call_session_id: string | null;
      participant_id: string;
      participant_role: string;
      event_stage: string;
      latitude: number | null;
      longitude: number | null;
      accuracy_meters: number | null;
      locality: string | null;
      captured_at: string;
      location_encrypted: boolean;
    }>(
      "select l.id::text,l.consultation_id::text,r.patient_id::text,r.doctor_id::text," +
      "l.audio_call_session_id::text,l.participant_id::text,l.participant_role,l.event_stage," +
      "l.latitude,l.longitude,l.accuracy_meters,l.locality,l.captured_at,l.location_encrypted " +
      "from public.consultation_location_logs l " +
      "join public.consultation_requests r on r.id=l.consultation_id " +
      "where (l.latitude is not null or l.longitude is not null or l.accuracy_meters is not null " +
      "or l.locality is not null or l.location_encrypted=true) " +
      "and ($2::uuid is null or l.id>$2::uuid) " +
      "and not exists (select 1 from public.medical_encryption_envelopes e " +
      "where e.resource_type='consultation_location' and e.resource_id=l.id " +
      "and e.patient_id=r.patient_id and e.consultation_id=l.consultation_id and e.is_current=true) " +
      "order by l.id asc limit $1",
      [limit, afterId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      resource_type: resourceType,
      consultation_id: row.consultation_id,
      patient_id: row.patient_id,
      doctor_id: row.doctor_id,
      marker_encrypted: row.location_encrypted ?? row.live_location_encrypted,
      payload: {
        audio_call_session_id: row.audio_call_session_id,
        participant_id: row.participant_id,
        participant_role: row.participant_role,
        event_stage: row.event_stage,
        latitude: row.latitude,
        longitude: row.longitude,
        accuracy_meters: row.accuracy_meters,
        locality: row.locality,
        captured_at: row.captured_at,
      },
    }));
  }

  if (resourceType === "consultation_location_state") {
    const result = await pool.query<{
      id: string;
      patient_id: string;
      doctor_id: string | null;
      patient_display_name: string | null;
      patient_locality: string | null;
      patient_live_latitude: number | null;
      patient_live_longitude: number | null;
      patient_live_accuracy_m: number | null;
      patient_location_updated_at: string | null;
      doctor_live_latitude: number | null;
      doctor_live_longitude: number | null;
      doctor_live_accuracy_m: number | null;
      doctor_location_updated_at: string | null;
      live_location_encrypted: boolean;
    }>(
      "select r.id::text,r.patient_id::text,r.doctor_id::text,r.patient_display_name,r.patient_locality," +
      "r.patient_live_latitude,r.patient_live_longitude,r.patient_live_accuracy_m,r.patient_location_updated_at," +
      "r.doctor_live_latitude,r.doctor_live_longitude,r.doctor_live_accuracy_m,r.doctor_location_updated_at,r.live_location_encrypted " +
      "from public.consultation_requests r " +
      "where (r.patient_live_latitude is not null or r.patient_live_longitude is not null " +
      "or r.patient_live_accuracy_m is not null or r.doctor_live_latitude is not null " +
      "or r.doctor_live_longitude is not null or r.doctor_live_accuracy_m is not null " +
      "or r.patient_location_updated_at is not null or r.doctor_location_updated_at is not null " +
      "or nullif(btrim(r.patient_locality),'') is not null " +
      "or lower(btrim(coalesce(r.patient_display_name,'Patient')))<>'patient' or r.live_location_encrypted=true) " +
      "and ($2::uuid is null or r.id>$2::uuid) " +
      "and not exists (select 1 from public.medical_encryption_envelopes e " +
      "where e.resource_type='consultation_location_state' and e.resource_id=r.id " +
      "and e.patient_id=r.patient_id and e.consultation_id=r.id and e.is_current=true) " +
      "order by r.id asc limit $1",
      [limit, afterId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      resource_type: resourceType,
      consultation_id: row.id,
      patient_id: row.patient_id,
      doctor_id: row.doctor_id,
      marker_encrypted: row.location_encrypted ?? row.live_location_encrypted,
      payload: {
        patient_display_name: row.patient_display_name,
        patient_locality: row.patient_locality,
        patient_live_latitude: row.patient_live_latitude,
        patient_live_longitude: row.patient_live_longitude,
        patient_live_accuracy_m: row.patient_live_accuracy_m,
        patient_location_updated_at: row.patient_location_updated_at,
        doctor_live_latitude: row.doctor_live_latitude,
        doctor_live_longitude: row.doctor_live_longitude,
        doctor_live_accuracy_m: row.doctor_live_accuracy_m,
        doctor_location_updated_at: row.doctor_location_updated_at,
      },
    }));
  }

  const result = await pool.query<{
    id: string;
    consultation_id: string;
    patient_id: string;
    doctor_id: string | null;
    patient_start_latitude: number | null;
    patient_start_longitude: number | null;
    doctor_start_latitude: number | null;
    doctor_start_longitude: number | null;
    location_encrypted: boolean;
  }>(
    "select a.id::text,a.consultation_id::text,a.patient_id::text,a.doctor_id::text," +
    "a.patient_start_latitude,a.patient_start_longitude,a.doctor_start_latitude,a.doctor_start_longitude,a.location_encrypted " +
    "from public.audio_call_sessions a " +
    "where (a.patient_start_latitude is not null or a.patient_start_longitude is not null " +
    "or a.doctor_start_latitude is not null or a.doctor_start_longitude is not null or a.location_encrypted=true) " +
    "and ($2::uuid is null or a.id>$2::uuid) " +
    "and not exists (select 1 from public.medical_encryption_envelopes e " +
    "where e.resource_type='audio_call_location_state' and e.resource_id=a.id " +
    "and e.patient_id=a.patient_id and e.consultation_id=a.consultation_id and e.is_current=true) " +
    "order by a.id asc limit $1",
    [limit, afterId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    resource_type: resourceType,
    consultation_id: row.consultation_id,
    patient_id: row.patient_id,
    doctor_id: row.doctor_id,
    marker_encrypted: row.location_encrypted ?? row.live_location_encrypted,
    payload: {
      patient_start_latitude: row.patient_start_latitude,
      patient_start_longitude: row.patient_start_longitude,
      doctor_start_latitude: row.doctor_start_latitude,
      doctor_start_longitude: row.doctor_start_longitude,
    },
  }));
}

async function readCurrentRowForUpdate(
  client: PoolClient,
  resourceType: LocationResource,
  resourceId: string,
): Promise<MigratedRow | null> {
  if (resourceType === "consultation_location") {
    const result = await client.query<{
      id: string;
      consultation_id: string;
      patient_id: string;
      doctor_id: string | null;
      audio_call_session_id: string | null;
      participant_id: string;
      participant_role: string;
      event_stage: string;
      latitude: number | null;
      longitude: number | null;
      accuracy_meters: number | null;
      locality: string | null;
      captured_at: string;
      location_encrypted: boolean;
    }>(
      "select l.id::text,l.consultation_id::text,r.patient_id::text,r.doctor_id::text," +
      "l.audio_call_session_id::text,l.participant_id::text,l.participant_role,l.event_stage," +
      "l.latitude,l.longitude,l.accuracy_meters,l.locality,l.captured_at,l.location_encrypted " +
      "from public.consultation_location_logs l " +
      "join public.consultation_requests r on r.id=l.consultation_id " +
      "where l.id=$1::uuid for update of l",
      [resourceId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      consultation_id: row.consultation_id,
      patient_id: row.patient_id,
      doctor_id: row.doctor_id,
      marker_encrypted: row.location_encrypted ?? row.live_location_encrypted,
      payload: {
        audio_call_session_id: row.audio_call_session_id,
        participant_id: row.participant_id,
        participant_role: row.participant_role,
        event_stage: row.event_stage,
        latitude: row.latitude,
        longitude: row.longitude,
        accuracy_meters: row.accuracy_meters,
        locality: row.locality,
        captured_at: row.captured_at,
      },
    };
  }

  if (resourceType === "consultation_location_state") {
    const result = await client.query<{
      id: string;
      patient_id: string;
      doctor_id: string | null;
      patient_display_name: string | null;
      patient_locality: string | null;
      patient_live_latitude: number | null;
      patient_live_longitude: number | null;
      patient_live_accuracy_m: number | null;
      patient_location_updated_at: string | null;
      doctor_live_latitude: number | null;
      doctor_live_longitude: number | null;
      doctor_live_accuracy_m: number | null;
      doctor_location_updated_at: string | null;
      live_location_encrypted: boolean;
    }>(
      "select r.id::text,r.patient_id::text,r.doctor_id::text,r.patient_display_name,r.patient_locality," +
      "r.patient_live_latitude,r.patient_live_longitude,r.patient_live_accuracy_m,r.patient_location_updated_at," +
      "r.doctor_live_latitude,r.doctor_live_longitude,r.doctor_live_accuracy_m,r.doctor_location_updated_at,r.live_location_encrypted " +
      "from public.consultation_requests r where r.id=$1::uuid for update",
      [resourceId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      consultation_id: row.id,
      patient_id: row.patient_id,
      doctor_id: row.doctor_id,
      marker_encrypted: row.location_encrypted ?? row.live_location_encrypted,
      payload: {
        patient_display_name: row.patient_display_name,
        patient_locality: row.patient_locality,
        patient_live_latitude: row.patient_live_latitude,
        patient_live_longitude: row.patient_live_longitude,
        patient_live_accuracy_m: row.patient_live_accuracy_m,
        patient_location_updated_at: row.patient_location_updated_at,
        doctor_live_latitude: row.doctor_live_latitude,
        doctor_live_longitude: row.doctor_live_longitude,
        doctor_live_accuracy_m: row.doctor_live_accuracy_m,
        doctor_location_updated_at: row.doctor_location_updated_at,
      },
    };
  }

  const result = await client.query<{
    id: string;
    consultation_id: string;
    patient_id: string;
    doctor_id: string | null;
    patient_start_latitude: number | null;
    patient_start_longitude: number | null;
    doctor_start_latitude: number | null;
    doctor_start_longitude: number | null;
    location_encrypted: boolean;
  }>(
    "select a.id::text,a.consultation_id::text,a.patient_id::text,a.doctor_id::text," +
    "a.patient_start_latitude,a.patient_start_longitude,a.doctor_start_latitude,a.doctor_start_longitude,a.location_encrypted " +
    "from public.audio_call_sessions a where a.id=$1::uuid for update",
    [resourceId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    consultation_id: row.consultation_id,
    patient_id: row.patient_id,
    doctor_id: row.doctor_id,
    marker_encrypted: row.location_encrypted ?? row.live_location_encrypted,
    payload: {
      patient_start_latitude: row.patient_start_latitude,
      patient_start_longitude: row.patient_start_longitude,
      doctor_start_latitude: row.doctor_start_latitude,
      doctor_start_longitude: row.doctor_start_longitude,
    },
  };
}

async function encryptLocation(
  kms: KMSClient,
  keyArn: string,
  row: MigratedRow,
  resourceType: LocationResource,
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
    const plainBytes = Buffer.from(JSON.stringify(row.payload), "utf8");
    const encryptedBody = Buffer.concat([cipher.update(plainBytes), cipher.final()]);
    plainBytes.fill(0);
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
  candidate: Candidate,
): Promise<"migrated" | "changed" | "empty"> {
  const client = await pool.connect();
  let encrypted: Awaited<ReturnType<typeof encryptLocation>> | null = null;
  try {
    await client.query("begin");
    await client.query(
      "select pg_advisory_xact_lock(hashtext($1), hashtext($2))",
      [candidate.resource_type, candidate.id],
    );
    const current = await readCurrentRowForUpdate(client, candidate.resource_type, candidate.id);
    if (!current || current.marker_encrypted || !hasSensitiveValues(current.payload)) {
      await client.query("rollback");
      return "empty";
    }
    const existing = await client.query(
      "select id from public.medical_encryption_envelopes " +
      "where resource_type=$1 and resource_id=$2::uuid and is_current=true limit 1",
      [candidate.resource_type, candidate.id],
    );
    if (existing.rows[0]) {
      await client.query("rollback");
      return "changed";
    }

    encrypted = await encryptLocation(kms, keyArn, current, candidate.resource_type);
    await client.query(
      "update public.medical_encryption_envelopes set is_current=false " +
      "where resource_type=$1 and resource_id=$2::uuid and is_current=true",
      [candidate.resource_type, candidate.id],
    );
    await client.query(
      "insert into public.medical_encryption_envelopes " +
      "(resource_type,resource_id,consultation_id,patient_id,doctor_id,envelope_version,algorithm,kms_key_id," +
      "wrapped_dek_b64,nonce_b64,ciphertext_b64,storage_path,ciphertext_sha256,content_type,is_current,created_by) " +
      "values ($1,$2::uuid,$3::uuid,$4::uuid,$5::uuid,1,'AES-256-GCM',$6,$7,$8,$9,null,$10,'application/json',true,$4::uuid)",
      [
        candidate.resource_type,
        current.id,
        current.consultation_id,
        current.patient_id,
        current.doctor_id,
        keyArn,
        encrypted.wrappedDek.toString("base64"),
        encrypted.nonce.toString("base64"),
        encrypted.ciphertext.toString("base64"),
        encrypted.digest,
      ],
    );

    const finalizer = await client.query<{ finalized: boolean }>(
      "select public.medlive_finalize_medical_encryption($1,$2::uuid,$3::uuid,$4::uuid) as finalized",
      [candidate.resource_type, current.id, current.consultation_id, current.patient_id],
    );
    if (finalizer.rows[0]?.finalized !== true) {
      throw new Error("The Doctor location SQL finalizer rejected the resource or its envelope.");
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
  const only = onlyArg ? onlyArg.slice("--only=".length).trim() as LocationResource : null;

  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error("--limit must be between 1 and 1000.");
  }
  if (afterId && !UUID.test(afterId)) throw new Error("--after must be a resource UUID.");
  if (only && !RESOURCE_TYPES.includes(only)) throw new Error("--only must be one of the supported location resource types.");

  let region = "";
  let keyArn = "";
  let kms: KMSClient | null = null;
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
    kms = new KMSClient({ region });
  }

  const databaseUrl = requiredEnv("DATABASE_URL");
  if (!databaseUrl.startsWith("postgresql://")) {
    throw new Error("DATABASE_URL must be a PostgreSQL TLS connection URI.");
  }
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 8000,
    ssl: { rejectUnauthorized: true },
    application_name: "medlive-doctor-location-migrator",
  });

  const types = only ? [only] : RESOURCE_TYPES;
  const summary: Record<string, Record<string, number>> = {};
  let invalid = 0;
  let failed = 0;
  try {
    for (const resourceType of types) {
      const candidates = await readCandidateBatch(pool, resourceType, limit, afterId);
      const current = { candidates: candidates.length, validated: 0, migrated: 0, changed: 0, invalid: 0 };
      for (const candidate of candidates) {
        try {
          if (!UUID.test(candidate.id) || !UUID.test(candidate.consultation_id) || !UUID.test(candidate.patient_id) ||
              (candidate.doctor_id !== null && !UUID.test(candidate.doctor_id)) ||
              candidate.marker_encrypted ||
              !hasSensitiveValues(candidate.payload)) {
            current.invalid += 1;
            invalid += 1;
            continue;
          }
          if (apply) {
            if (!kms) throw new Error("KMS client is unavailable in apply mode.");
            const outcome = await migrateOne(pool, kms, keyArn, candidate);
            if (outcome === "migrated") current.migrated += 1;
            else current.changed += 1;
          } else {
            current.validated += 1;
          }
        } catch {
          current.invalid += 1;
          invalid += 1;
          if (apply) failed += 1;
        }
      }
      summary[resourceType] = current;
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
    plaintext_location_values_deleted: apply ? "only after successful per-row envelope commit" : 0,
  }) + "\n");

  if (invalid > 0 || failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown location migration failure.";
  process.stderr.write("Doctor location migration stopped: " + message + "\n");
  process.exitCode = 1;
});
