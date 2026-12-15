import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { GenerateDataKeyCommand, KMSClient } from "@aws-sdk/client-kms";
import { Pool, type PoolClient } from "pg";

type ClinicalResource =
  | "clinical_note"
  | "prescription"
  | "consultation_symptoms"
  | "transcript_segment"
  | "transcript_summary"
  | "consultation_message";

interface Candidate {
  resourceType: ClinicalResource;
  id: string;
  consultationId: string;
  patientId: string;
  doctorId: string | null;
  createdBy: string;
  payload: Record<string, unknown>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RESOURCE_TYPES: ClinicalResource[] = [
  "clinical_note",
  "prescription",
  "consultation_symptoms",
  "transcript_segment",
  "transcript_summary",
  "consultation_message",
];

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(name + " is required.");
  return value;
}

function resourceAad(type: ClinicalResource, id: string): Buffer {
  return Buffer.from("medlive:v1:doctor:" + type + ":" + id, "utf8");
}

function kmsContext(row: Candidate): Record<string, string> {
  return {
    application: "medlive",
    schema_version: "1",
    project: "doctor",
    resource_type: row.resourceType,
    resource_id: row.id,
    patient_id: row.patientId,
  };
}

function hasPayload(payload: Record<string, unknown>): boolean {
  return Object.values(payload).some((value) => {
    if (value === null || value === undefined || value === "") return false;
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length > 0;
    return true;
  });
}

function isPlaceholder(row: Candidate): boolean {
  switch (row.resourceType) {
    case "prescription":
      return row.payload.diagnosis === "[encrypted]";
    case "consultation_symptoms":
      return row.payload.symptoms_summary === "[encrypted]";
    case "transcript_segment":
      return row.payload.transcript_text === "[encrypted]";
    case "transcript_summary":
      return row.payload.summary_text === "[encrypted]";
    case "consultation_message":
      return row.payload.body === "[encrypted]";
    case "clinical_note":
      return false;
  }
}

function mapCandidate(
  resourceType: ClinicalResource,
  record: Record<string, unknown>,
): Candidate {
  const id = String(record.id ?? "");
  const consultationId = String(record.consultation_id ?? "");
  const patientId = String(record.patient_id ?? "");
  const doctorIdValue = record.doctor_id;
  const doctorId = doctorIdValue === null || doctorIdValue === undefined || doctorIdValue === ""
    ? null
    : String(doctorIdValue);
  const createdByValue = record.created_by ?? record.doctor_id ?? record.sender_id ?? patientId;
  const createdBy = String(createdByValue || patientId);

  let payload: Record<string, unknown>;
  switch (resourceType) {
    case "clinical_note":
      payload = {
        subjective: record.subjective ?? null,
        objective: record.objective ?? null,
        assessment: record.assessment ?? null,
        plan: record.plan ?? null,
        ai_draft: record.ai_draft ?? null,
      };
      break;
    case "prescription":
      payload = {
        diagnosis: record.diagnosis ?? null,
        medicines: record.medicines ?? [],
        instructions: record.instructions ?? null,
        follow_up_on: record.follow_up_on ?? null,
      };
      break;
    case "consultation_symptoms":
      payload = { symptoms_summary: record.symptoms_summary ?? null };
      break;
    case "transcript_segment":
      payload = {
        seq: record.seq ?? null,
        speaker_id: record.speaker_id ?? null,
        speaker_role: record.speaker_role ?? null,
        speaker_name: record.speaker_name ?? null,
        language_mode: record.language_mode ?? null,
        detected_language: record.detected_language ?? null,
        transcript_text: record.transcript_text ?? null,
        english_translation: record.english_translation ?? null,
        started_at_ms: record.started_at_ms ?? null,
      };
      break;
    case "transcript_summary":
      payload = {
        chief_complaint: record.chief_complaint ?? null,
        summary_text: record.summary_text ?? null,
        key_points: record.key_points ?? [],
        languages_used: record.languages_used ?? [],
        segment_count: record.segment_count ?? null,
      };
      break;
    case "consultation_message":
      payload = { body: record.body ?? null };
      break;
  }

  return { resourceType, id, consultationId, patientId, doctorId, createdBy, payload };
}

async function readCandidates(
  pool: Pool,
  resourceType: ClinicalResource,
  limit: number,
  afterId: string | null,
): Promise<Candidate[]> {
  let result;
  switch (resourceType) {
    case "clinical_note":
      result = await pool.query<Record<string, unknown>>(
        "select n.id::text,n.consultation_id::text,r.patient_id::text,r.doctor_id::text," +
        "n.doctor_id as created_by,n.subjective,n.objective,n.assessment,n.plan,n.ai_draft " +
        "from public.clinical_notes n join public.consultation_requests r on r.id=n.consultation_id " +
        "where (n.subjective is not null or n.objective is not null or n.assessment is not null " +
        "or n.plan is not null or n.ai_draft is not null) " +
        "and ($2::uuid is null or n.id>$2::uuid) " +
        "and not exists (select 1 from public.medical_encryption_envelopes e " +
        "where e.resource_type='clinical_note' and e.resource_id=n.id " +
        "and e.patient_id=r.patient_id and e.consultation_id=n.consultation_id and e.is_current=true) " +
        "order by n.id asc limit $1",
        [limit, afterId],
      );
      break;
    case "prescription":
      result = await pool.query<Record<string, unknown>>(
        "select p.id::text,p.consultation_id::text,p.patient_id::text,p.doctor_id::text," +
        "p.doctor_id as created_by,p.diagnosis,p.medicines,p.instructions,p.follow_up_on " +
        "from public.prescriptions p " +
        "where (p.diagnosis is not null or p.medicines <> '[]'::jsonb or p.instructions is not null or p.follow_up_on is not null) " +
        "and ($2::uuid is null or p.id>$2::uuid) " +
        "and not exists (select 1 from public.medical_encryption_envelopes e " +
        "where e.resource_type='prescription' and e.resource_id=p.id " +
        "and e.patient_id=p.patient_id and e.consultation_id=p.consultation_id and e.is_current=true) " +
        "order by p.id asc limit $1",
        [limit, afterId],
      );
      break;
    case "consultation_symptoms":
      result = await pool.query<Record<string, unknown>>(
        "select r.id::text as id,r.id::text as consultation_id,r.patient_id::text,r.doctor_id::text," +
        "r.doctor_id as created_by,r.symptoms_summary " +
        "from public.consultation_requests r " +
        "where r.symptoms_summary is not null and ($2::uuid is null or r.id>$2::uuid) " +
        "and not exists (select 1 from public.medical_encryption_envelopes e " +
        "where e.resource_type='consultation_symptoms' and e.resource_id=r.id " +
        "and e.patient_id=r.patient_id and e.consultation_id=r.id and e.is_current=true) " +
        "order by r.id asc limit $1",
        [limit, afterId],
      );
      break;
    case "transcript_segment":
      result = await pool.query<Record<string, unknown>>(
        "select t.id::text,t.consultation_id::text,r.patient_id::text,r.doctor_id::text," +
        "r.doctor_id as created_by,t.seq,t.speaker_id::text,t.speaker_role,t.speaker_name," +
        "t.language_mode,t.detected_language,t.transcript_text,t.english_translation,t.started_at_ms " +
        "from public.consultation_transcript_segments t " +
        "join public.consultation_requests r on r.id=t.consultation_id " +
        "where (t.transcript_text is not null or t.english_translation is not null or t.speaker_name is not null) " +
        "and ($2::uuid is null or t.id>$2::uuid) " +
        "and not exists (select 1 from public.medical_encryption_envelopes e " +
        "where e.resource_type='transcript_segment' and e.resource_id=t.id " +
        "and e.patient_id=r.patient_id and e.consultation_id=t.consultation_id and e.is_current=true) " +
        "order by t.id asc limit $1",
        [limit, afterId],
      );
      break;
    case "transcript_summary":
      result = await pool.query<Record<string, unknown>>(
        "select s.consultation_id::text as id,s.consultation_id::text as consultation_id," +
        "r.patient_id::text,r.doctor_id::text,r.doctor_id as created_by," +
        "s.chief_complaint,s.summary_text,s.key_points,s.languages_used,s.segment_count " +
        "from public.consultation_transcript_summaries s " +
        "join public.consultation_requests r on r.id=s.consultation_id " +
        "where (s.chief_complaint is not null or s.summary_text is not null or s.key_points <> '[]'::jsonb) " +
        "and ($2::uuid is null or s.consultation_id>$2::uuid) " +
        "and not exists (select 1 from public.medical_encryption_envelopes e " +
        "where e.resource_type='transcript_summary' and e.resource_id=s.consultation_id " +
        "and e.patient_id=r.patient_id and e.consultation_id=s.consultation_id and e.is_current=true) " +
        "order by s.consultation_id asc limit $1",
        [limit, afterId],
      );
      break;
    case "consultation_message":
      result = await pool.query<Record<string, unknown>>(
        "select m.id::text,m.consultation_id::text,r.patient_id::text,r.doctor_id::text," +
        "m.sender_id::text as sender_id,m.sender_id::text as created_by,m.body " +
        "from public.consultation_messages m " +
        "join public.consultation_requests r on r.id=m.consultation_id " +
        "where m.message_type='text' and m.body is not null " +
        "and ($2::uuid is null or m.id>$2::uuid) " +
        "and not exists (select 1 from public.medical_encryption_envelopes e " +
        "where e.resource_type='consultation_message' and e.resource_id=m.id " +
        "and e.patient_id=r.patient_id and e.consultation_id=m.consultation_id and e.is_current=true) " +
        "order by m.id asc limit $1",
        [limit, afterId],
      );
      break;
  }
  return result.rows.map((record) => mapCandidate(resourceType, record));
}

async function readCurrentForUpdate(
  client: PoolClient,
  candidate: Candidate,
): Promise<Candidate | null> {
  let result;
  switch (candidate.resourceType) {
    case "clinical_note":
      result = await client.query<Record<string, unknown>>(
        "select n.id::text,n.consultation_id::text,r.patient_id::text,r.doctor_id::text," +
        "n.doctor_id as created_by,n.subjective,n.objective,n.assessment,n.plan,n.ai_draft " +
        "from public.clinical_notes n join public.consultation_requests r on r.id=n.consultation_id " +
        "where n.id=$1::uuid for update of n,r",
        [candidate.id],
      );
      break;
    case "prescription":
      result = await client.query<Record<string, unknown>>(
        "select p.id::text,p.consultation_id::text,p.patient_id::text,p.doctor_id::text," +
        "p.doctor_id as created_by,p.diagnosis,p.medicines,p.instructions,p.follow_up_on " +
        "from public.prescriptions p where p.id=$1::uuid for update",
        [candidate.id],
      );
      break;
    case "consultation_symptoms":
      result = await client.query<Record<string, unknown>>(
        "select r.id::text as id,r.id::text as consultation_id,r.patient_id::text,r.doctor_id::text," +
        "r.doctor_id as created_by,r.symptoms_summary " +
        "from public.consultation_requests r where r.id=$1::uuid for update",
        [candidate.id],
      );
      break;
    case "transcript_segment":
      result = await client.query<Record<string, unknown>>(
        "select t.id::text,t.consultation_id::text,r.patient_id::text,r.doctor_id::text," +
        "r.doctor_id as created_by,t.seq,t.speaker_id::text,t.speaker_role,t.speaker_name," +
        "t.language_mode,t.detected_language,t.transcript_text,t.english_translation,t.started_at_ms " +
        "from public.consultation_transcript_segments t " +
        "join public.consultation_requests r on r.id=t.consultation_id " +
        "where t.id=$1::uuid for update of t,r",
        [candidate.id],
      );
      break;
    case "transcript_summary":
      result = await client.query<Record<string, unknown>>(
        "select s.consultation_id::text as id,s.consultation_id::text as consultation_id," +
        "r.patient_id::text,r.doctor_id::text,r.doctor_id as created_by," +
        "s.chief_complaint,s.summary_text,s.key_points,s.languages_used,s.segment_count " +
        "from public.consultation_transcript_summaries s " +
        "join public.consultation_requests r on r.id=s.consultation_id " +
        "where s.consultation_id=$1::uuid for update of s,r",
        [candidate.id],
      );
      break;
    case "consultation_message":
      result = await client.query<Record<string, unknown>>(
        "select m.id::text,m.consultation_id::text,r.patient_id::text,r.doctor_id::text," +
        "m.sender_id::text as sender_id,m.sender_id::text as created_by,m.body " +
        "from public.consultation_messages m " +
        "join public.consultation_requests r on r.id=m.consultation_id " +
        "where m.id=$1::uuid for update of m,r",
        [candidate.id],
      );
      break;
  }
  const row = result.rows[0];
  return row ? mapCandidate(candidate.resourceType, row) : null;
}

async function encryptCandidate(
  kms: KMSClient,
  keyArn: string,
  row: Candidate,
): Promise<{ wrappedDek: Buffer; nonce: Buffer; ciphertext: Buffer; digest: string; contentType: string }> {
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
  let ciphertext: Buffer;
  const contentType = row.resourceType === "consultation_message" ? "text/plain; charset=utf-8" : "application/json";
  const plaintext = row.resourceType === "consultation_message"
    ? Buffer.from(String(row.payload.body ?? ""), "utf8")
    : Buffer.from(JSON.stringify(row.payload), "utf8");
  try {
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(resourceAad(row.resourceType, row.id));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    ciphertext = Buffer.concat([body, cipher.getAuthTag()]);
  } finally {
    key.fill(0);
    plaintext.fill(0);
  }
  return {
    wrappedDek,
    nonce,
    ciphertext,
    digest: createHash("sha256").update(ciphertext).digest("hex"),
    contentType,
  };
}

async function migrateOne(
  pool: Pool,
  kms: KMSClient,
  keyArn: string,
  candidate: Candidate,
): Promise<"migrated" | "changed" | "empty"> {
  const client = await pool.connect();
  let encrypted: Awaited<ReturnType<typeof encryptCandidate>> | null = null;
  try {
    await client.query("begin");
    await client.query(
      "select pg_advisory_xact_lock(hashtext($1),hashtext($2))",
      [candidate.resourceType, candidate.id],
    );
    const row = await readCurrentForUpdate(client, candidate);
    if (
      !row ||
      row.consultationId !== candidate.consultationId ||
      row.patientId !== candidate.patientId ||
      !hasPayload(row.payload)
    ) {
      await client.query("rollback");
      return "empty";
    }
    if (isPlaceholder(row)) {
      throw new Error("A plaintext marker exists without an envelope. Manual data-integrity review is required.");
    }

    const currentEnvelope = await client.query(
      "select id from public.medical_encryption_envelopes " +
      "where resource_type=$1 and resource_id=$2::uuid and patient_id=$3::uuid " +
      "and consultation_id=$4::uuid and is_current=true limit 1",
      [row.resourceType, row.id, row.patientId, row.consultationId],
    );
    if (currentEnvelope.rows[0]) {
      await client.query("rollback");
      return "changed";
    }

    encrypted = await encryptCandidate(kms, keyArn, row);
    await client.query(
      "update public.medical_encryption_envelopes set is_current=false " +
      "where resource_type=$1 and resource_id=$2::uuid and is_current=true",
      [row.resourceType, row.id],
    );
    await client.query(
      "insert into public.medical_encryption_envelopes " +
      "(resource_type,resource_id,consultation_id,patient_id,doctor_id,envelope_version,algorithm,kms_key_id," +
      "wrapped_dek_b64,nonce_b64,ciphertext_b64,storage_path,ciphertext_sha256,content_type,is_current,created_by) " +
      "values ($1,$2::uuid,$3::uuid,$4::uuid,$5::uuid,1,'AES-256-GCM',$6,$7,$8,$9,null,$10,$11,true,$12::uuid)",
      [
        row.resourceType,
        row.id,
        row.consultationId,
        row.patientId,
        row.doctorId,
        keyArn,
        encrypted.wrappedDek.toString("base64"),
        encrypted.nonce.toString("base64"),
        encrypted.ciphertext.toString("base64"),
        encrypted.digest,
        encrypted.contentType,
        row.createdBy,
      ],
    );
    const finalized = await client.query<{ finalized: boolean }>(
      "select public.medlive_finalize_medical_encryption($1,$2::uuid,$3::uuid,$4::uuid) as finalized",
      [row.resourceType, row.id, row.consultationId, row.patientId],
    );
    if (finalized.rows[0]?.finalized !== true) {
      throw new Error("The Doctor clinical-data SQL finalizer rejected the resource or its envelope.");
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
  const only = onlyArg ? onlyArg.slice("--only=".length).trim() as ClinicalResource : null;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error("--limit must be between 1 and 1000.");
  }
  if (afterId && !UUID.test(afterId)) throw new Error("--after must be a resource UUID.");
  if (afterId && !only) {
    throw new Error("--after requires --only so a single UUID cursor is not reused across multiple tables.");
  }
  if (only && !RESOURCE_TYPES.includes(only)) {
    throw new Error("--only must be one of the supported Doctor clinical resource types.");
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
    application_name: "medlive-doctor-clinical-data-migrator",
  });

  const summary: Record<string, Record<string, number>> = {};
  let invalid = 0;
  let failed = 0;
  try {
    for (const resourceType of (only ? [only] : RESOURCE_TYPES)) {
      const candidates = await readCandidates(pool, resourceType, limit, afterId);
      const totals = { candidates: candidates.length, validated: 0, migrated: 0, changed: 0, invalid: 0 };
      for (const candidate of candidates) {
        try {
          if (
            !UUID.test(candidate.id) ||
            !UUID.test(candidate.consultationId) ||
            !UUID.test(candidate.patientId) ||
            (candidate.doctorId !== null && !UUID.test(candidate.doctorId)) ||
            !UUID.test(candidate.createdBy) ||
            !hasPayload(candidate.payload)
          ) {
            throw new Error("The clinical resource contains an invalid relationship or empty payload.");
          }
          if (
            ["clinical_note", "prescription"].includes(candidate.resourceType) &&
            (!candidate.doctorId || candidate.createdBy !== candidate.doctorId)
          ) {
            throw new Error("The clinical resource author does not match the consultation's assigned Doctor.");
          }
          if (isPlaceholder(candidate)) {
            throw new Error("A plaintext marker exists without an envelope. Manual data-integrity review is required.");
          }
          if (apply) {
            if (!kms) throw new Error("KMS client is unavailable in apply mode.");
            const outcome = await migrateOne(pool, kms, keyArn, candidate);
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
    plaintext_clinical_fields_deleted: apply ? "only after successful per-row envelope commit" : 0,
  }) + "\n");
  if (invalid > 0 || failed > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown Doctor clinical-data migration failure.";
  process.stderr.write("Doctor clinical-data migration stopped: " + message + "\n");
  process.exitCode = 1;
});
