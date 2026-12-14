import {
  DecryptCommand,
  GenerateDataKeyCommand,
  KMSClient,
} from "@aws-sdk/client-kms";
import {
  GetSecretValueCommand,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { Pool } from "pg";

type Project = "patient" | "doctor" | "admin";
type DataProject = "patient" | "doctor";

interface DatabaseSecrets {
  PATIENT_DATABASE_URL?: string;
  DOCTOR_DATABASE_URL?: string;
  ADMIN_DATABASE_URL?: string;
}

interface Result {
  check: string;
  status: "passed" | "failed" | "skipped";
  code?: string;
}

class CheckFailure extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const results: Result[] = [];

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new CheckFailure("missing_" + name.toLowerCase());
  return value;
}

function kmsArn(value: string, project: DataProject): { arn: string; region: string } {
  const parts = value.split(":");
  if (
    parts.length !== 6 ||
    parts[0] !== "arn" ||
    parts[2] !== "kms" ||
    !parts[3] ||
    !/^\d{12}$/.test(parts[4] ?? "") ||
    !/^key\/[A-Za-z0-9-]+$/.test(parts[5] ?? "")
  ) {
    throw new CheckFailure(project + "_kms_key_arn_invalid_use_full_key_arn");
  }
  return { arn: value, region: parts[3] };
}

async function checkKms(project: DataProject, arn: string, region: string): Promise<void> {
  const client = new KMSClient({ region });
  let generatedPlaintext: Uint8Array | undefined;
  let generatedCiphertext: Uint8Array | undefined;
  let original: Buffer | undefined;
  let decrypted: Buffer | undefined;

  try {
    const context = {
      application: "medlive",
      schema_version: "1",
      project,
      resource_type: "staging_preflight",
      resource_id: randomUUID(),
      patient_id: randomUUID(),
    };
    const generated = await client.send(new GenerateDataKeyCommand({
      KeyId: arn,
      KeySpec: "AES_256",
      EncryptionContext: context,
    }));
    generatedPlaintext = generated.Plaintext;
    generatedCiphertext = generated.CiphertextBlob;

    if (!generatedPlaintext || generatedPlaintext.length !== 32 || !generatedCiphertext) {
      throw new CheckFailure(project + "_kms_generate_data_key_invalid");
    }
    original = Buffer.from(generatedPlaintext);

    const unwrapped = await client.send(new DecryptCommand({
      KeyId: arn,
      CiphertextBlob: generatedCiphertext,
      EncryptionContext: context,
    }));
    if (!unwrapped.Plaintext || unwrapped.Plaintext.length !== 32) {
      unwrapped.Plaintext?.fill(0);
      throw new CheckFailure(project + "_kms_decrypt_invalid");
    }
    decrypted = Buffer.from(unwrapped.Plaintext);
    unwrapped.Plaintext.fill(0);

    if (!timingSafeEqual(original, decrypted)) {
      throw new CheckFailure(project + "_kms_round_trip_mismatch");
    }
  } finally {
    original?.fill(0);
    decrypted?.fill(0);
    generatedPlaintext?.fill(0);
    generatedCiphertext?.fill(0);
    client.destroy();
  }
}

const requirements: Record<Project, {
  tables: string[];
  columns: Array<[string, string]>;
  functions: string[];
  privileges: Array<[string, string]>;
  columnPrivileges: Array<[string, string, string]>;
}> = {
  patient: {
    tables: [
      "public.medical_encryption_envelopes",
      "public.medical_encryption_verification_results",
      "public.medical_data_access_audit",
      "public.patient_profiles",
      "public.patient_health_records",
      "public.carecore_ai_logs",
    ],
    columns: [],
    functions: [
      "public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text)",
      "public.medlive_finalize_medical_encryption(text,uuid,uuid)",
      "public.medlive_medical_encryption_migration_status()",
    ],
    privileges: [
      ["public.medical_encryption_envelopes", "SELECT"],
      ["public.medical_encryption_envelopes", "INSERT"],
      ["public.medical_encryption_verification_results", "SELECT"],
      ["public.medical_encryption_verification_results", "INSERT"],
      ["public.medical_data_access_audit", "INSERT"],
    ],
    columnPrivileges: [
      ["public.medical_encryption_envelopes", "is_current", "UPDATE"],
      ["public.patient_health_records", "id", "SELECT"],
      ["public.patient_health_records", "patient_id", "SELECT"],
      ["public.patient_health_records", "record_type", "SELECT"],
      ["public.patient_health_records", "title", "SELECT"],
      ["public.patient_health_records", "storage_path", "SELECT"],
      ["public.patient_health_records", "mime_type", "SELECT"],
      ["public.patient_health_records", "recorded_on", "SELECT"],
      ["public.patient_health_records", "created_at", "SELECT"],
      ["public.patient_health_records", "metadata_encrypted", "SELECT"],
      ["public.patient_health_records", "file_encrypted", "SELECT"],
      ["public.patient_health_records", "storage_path", "UPDATE"],
      ["public.patient_health_records", "metadata_encrypted", "UPDATE"],
      ["public.patient_health_records", "file_encrypted", "UPDATE"],
      ["public.patient_profiles", "id", "SELECT"],
      ["public.patient_profiles", "full_name", "SELECT"],
      ["public.patient_profiles", "phone", "SELECT"],
      ["public.patient_profiles", "date_of_birth", "SELECT"],
      ["public.patient_profiles", "locality", "SELECT"],
      ["public.patient_profiles", "profile_encrypted", "SELECT"],
      ["public.patient_profiles", "profile_encrypted", "UPDATE"],
      ["public.carecore_ai_logs", "id", "SELECT"],
      ["public.carecore_ai_logs", "patient_id", "SELECT"],
      ["public.carecore_ai_logs", "user_prompt", "SELECT"],
      ["public.carecore_ai_logs", "ai_response", "SELECT"],
      ["public.carecore_ai_logs", "content_encrypted", "SELECT"],
      ["public.carecore_ai_logs", "content_encrypted", "UPDATE"],
    ],
  },
  doctor: {
    tables: [
      "public.medical_encryption_envelopes",
      "public.medical_encryption_verification_results",
      "public.medical_data_access_audit",
      "public.patient_health_vault_index",
      "public.doctor_profiles",
      "public.doctor_credentials",
      "public.consultation_requests",
      "public.consultation_messages",
      "public.prescriptions",
      "public.consultation_transcript_segments",
      "public.consultation_transcript_summaries",
      "public.consultation_location_logs",
      "public.audio_call_sessions",
    ],
    columns: [
      ["patient_health_vault_index", "metadata_encrypted"],
      ["patient_health_vault_index", "file_encrypted"],
    ],
    functions: [
      "public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text)",
      "public.medlive_finalize_medical_encryption(text,uuid,uuid,uuid)",
      "public.medlive_medical_encryption_migration_status()",
    ],
    privileges: [
      ["public.medical_encryption_envelopes", "SELECT"],
      ["public.medical_encryption_envelopes", "INSERT"],
      ["public.medical_encryption_verification_results", "SELECT"],
      ["public.medical_encryption_verification_results", "INSERT"],
      ["public.medical_data_access_audit", "INSERT"],
    ],
    columnPrivileges: [
      ["public.medical_encryption_envelopes", "is_current", "UPDATE"],
      ["public.doctor_profiles", "id", "SELECT"],
      ["public.doctor_profiles", "phone", "SELECT"],
      ["public.doctor_profiles", "registration_number", "SELECT"],
      ["public.doctor_profiles", "registration_council", "SELECT"],
      ["public.doctor_profiles", "profile_encrypted", "SELECT"],
      ["public.doctor_profiles", "signature_storage_path", "SELECT"],
      ["public.doctor_profiles", "signature_encrypted", "SELECT"],
      ["public.doctor_profiles", "profile_encrypted", "UPDATE"],
      ["public.doctor_profiles", "signature_encrypted", "UPDATE"],
      ["public.doctor_credentials", "id", "SELECT"],
      ["public.doctor_credentials", "doctor_id", "SELECT"],
      ["public.doctor_credentials", "credential_type", "SELECT"],
      ["public.doctor_credentials", "title", "SELECT"],
      ["public.doctor_credentials", "metadata_encrypted", "SELECT"],
      ["public.doctor_credentials", "storage_path", "SELECT"],
      ["public.doctor_credentials", "file_encrypted", "SELECT"],
      ["public.doctor_credentials", "metadata_encrypted", "UPDATE"],
      ["public.doctor_credentials", "file_encrypted", "UPDATE"],
      ["public.consultation_requests", "id", "SELECT"],
      ["public.consultation_requests", "patient_id", "SELECT"],
      ["public.consultation_requests", "doctor_id", "SELECT"],
      ["public.consultation_requests", "symptoms_summary", "SELECT"],
      ["public.consultation_requests", "patient_display_name", "SELECT"],
      ["public.consultation_requests", "patient_locality", "SELECT"],
      ["public.consultation_requests", "patient_live_latitude", "SELECT"],
      ["public.consultation_requests", "patient_live_longitude", "SELECT"],
      ["public.consultation_requests", "patient_live_accuracy_m", "SELECT"],
      ["public.consultation_requests", "patient_location_updated_at", "SELECT"],
      ["public.consultation_requests", "doctor_live_latitude", "SELECT"],
      ["public.consultation_requests", "doctor_live_longitude", "SELECT"],
      ["public.consultation_requests", "doctor_live_accuracy_m", "SELECT"],
      ["public.consultation_requests", "doctor_location_updated_at", "SELECT"],
      ["public.consultation_requests", "live_location_encrypted", "SELECT"],
      ["public.consultation_requests", "live_location_encrypted", "UPDATE"],
      ["public.audio_call_sessions", "id", "SELECT"],
      ["public.audio_call_sessions", "consultation_id", "SELECT"],
      ["public.audio_call_sessions", "patient_id", "SELECT"],
      ["public.audio_call_sessions", "doctor_id", "SELECT"],
      ["public.audio_call_sessions", "patient_start_latitude", "SELECT"],
      ["public.audio_call_sessions", "patient_start_longitude", "SELECT"],
      ["public.audio_call_sessions", "doctor_start_latitude", "SELECT"],
      ["public.audio_call_sessions", "doctor_start_longitude", "SELECT"],
      ["public.audio_call_sessions", "location_encrypted", "SELECT"],
      ["public.audio_call_sessions", "location_encrypted", "UPDATE"],
      ["public.consultation_location_logs", "id", "SELECT"],
      ["public.consultation_location_logs", "consultation_id", "SELECT"],
      ["public.consultation_location_logs", "audio_call_session_id", "SELECT"],
      ["public.consultation_location_logs", "participant_id", "SELECT"],
      ["public.consultation_location_logs", "participant_role", "SELECT"],
      ["public.consultation_location_logs", "event_stage", "SELECT"],
      ["public.consultation_location_logs", "latitude", "SELECT"],
      ["public.consultation_location_logs", "longitude", "SELECT"],
      ["public.consultation_location_logs", "accuracy_meters", "SELECT"],
      ["public.consultation_location_logs", "locality", "SELECT"],
      ["public.consultation_location_logs", "captured_at", "SELECT"],
      ["public.consultation_location_logs", "location_encrypted", "SELECT"],
      ["public.consultation_location_logs", "location_encrypted", "UPDATE"],
      ["public.consultation_messages", "id", "SELECT"],
      ["public.consultation_messages", "consultation_id", "SELECT"],
      ["public.consultation_messages", "sender_id", "SELECT"],
      ["public.consultation_messages", "message_type", "SELECT"],
      ["public.consultation_messages", "body", "SELECT"],
      ["public.consultation_messages", "storage_path", "SELECT"],
      ["public.consultation_messages", "attachment_encrypted", "SELECT"],
      ["public.consultation_messages", "created_at", "SELECT"],
      ["public.consultation_messages", "body", "UPDATE"],
      ["public.consultation_messages", "storage_path", "UPDATE"],
      ["public.consultation_messages", "attachment_encrypted", "UPDATE"],
      ["public.prescriptions", "id", "SELECT"],
      ["public.prescriptions", "consultation_id", "SELECT"],
      ["public.prescriptions", "doctor_id", "SELECT"],
      ["public.prescriptions", "patient_id", "SELECT"],
      ["public.prescriptions", "diagnosis", "SELECT"],
      ["public.prescriptions", "medicines", "SELECT"],
      ["public.prescriptions", "instructions", "SELECT"],
      ["public.prescriptions", "follow_up_on", "SELECT"],
      ["public.prescriptions", "status", "SELECT"],
      ["public.prescriptions", "pdf_storage_path", "SELECT"],
      ["public.prescriptions", "pdf_sha256", "SELECT"],
      ["public.prescriptions", "pdf_encrypted", "SELECT"],
      ["public.prescriptions", "pdf_storage_path", "UPDATE"],
      ["public.prescriptions", "pdf_sha256", "UPDATE"],
      ["public.prescriptions", "pdf_encrypted", "UPDATE"],
      ["public.clinical_notes", "id", "SELECT"],
      ["public.clinical_notes", "consultation_id", "SELECT"],
      ["public.clinical_notes", "doctor_id", "SELECT"],
      ["public.clinical_notes", "subjective", "SELECT"],
      ["public.clinical_notes", "objective", "SELECT"],
      ["public.clinical_notes", "assessment", "SELECT"],
      ["public.clinical_notes", "plan", "SELECT"],
      ["public.clinical_notes", "ai_draft", "SELECT"],
      ["public.clinical_notes", "ai_draft_status", "SELECT"],
      ["public.clinical_notes", "approved_at", "SELECT"],
      ["public.clinical_notes", "created_at", "SELECT"],
      ["public.clinical_notes", "updated_at", "SELECT"],
      ["public.clinical_notes", "updated_at", "UPDATE"],
      ["public.consultation_transcript_segments", "id", "SELECT"],
      ["public.consultation_transcript_segments", "consultation_id", "SELECT"],
      ["public.consultation_transcript_segments", "audio_call_session_id", "SELECT"],
      ["public.consultation_transcript_segments", "seq", "SELECT"],
      ["public.consultation_transcript_segments", "speaker_id", "SELECT"],
      ["public.consultation_transcript_segments", "speaker_role", "SELECT"],
      ["public.consultation_transcript_segments", "speaker_name", "SELECT"],
      ["public.consultation_transcript_segments", "language_mode", "SELECT"],
      ["public.consultation_transcript_segments", "detected_language", "SELECT"],
      ["public.consultation_transcript_segments", "transcript_text", "SELECT"],
      ["public.consultation_transcript_segments", "english_translation", "SELECT"],
      ["public.consultation_transcript_segments", "started_at_ms", "SELECT"],
      ["public.consultation_transcript_segments", "created_at", "SELECT"],
      ["public.consultation_transcript_segments", "created_at", "UPDATE"],
      ["public.consultation_transcript_summaries", "consultation_id", "SELECT"],
      ["public.consultation_transcript_summaries", "chief_complaint", "SELECT"],
      ["public.consultation_transcript_summaries", "summary_text", "SELECT"],
      ["public.consultation_transcript_summaries", "key_points", "SELECT"],
      ["public.consultation_transcript_summaries", "languages_used", "SELECT"],
      ["public.consultation_transcript_summaries", "segment_count", "SELECT"],
      ["public.consultation_transcript_summaries", "updated_at", "SELECT"],
      ["public.consultation_transcript_summaries", "updated_at", "UPDATE"],
    ],
  },
  admin: {
    tables: [
      "public.admin_users",
      "public.admin_approval_requests",
      "public.admin_medical_access_grants",
      "public.admin_medical_access_audit",
      "public.admin_medical_decrypt_challenges",
    ],
    columns: [],
    functions: [
      "public.medlive_admin_consume_medical_decrypt_challenge(uuid,uuid,uuid,text,uuid,uuid)",
    ],
    privileges: [
      ["public.admin_medical_access_grants", "SELECT"],
      ["public.admin_medical_access_audit", "INSERT"],
    ],
    columnPrivileges: [],
  },
};

function databaseUrl(value: string, project: Project): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new CheckFailure(project + "_database_url_invalid");
  }

  if (
    (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") ||
    !parsed.hostname ||
    !parsed.username ||
    !parsed.password ||
    !["require", "verify-ca", "verify-full"].includes(parsed.searchParams.get("sslmode") ?? "")
  ) {
    throw new CheckFailure(project + "_database_url_must_use_tls");
  }
  return value;
}

async function checkDatabase(project: Project, connectionString: string): Promise<void> {
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 10000,
    ssl: { rejectUnauthorized: true },
    application_name: "medlive-medical-encryption-staging-preflight",
  });

  try {
    // The broker role is intentionally NOLOGIN. The database connection uses
    // its owner credential and must assume the restricted role before checks.
    await pool.query("SET ROLE medlive_key_broker");
    const roleResult = await pool.query<{
      role_name: string;
      login_role: string;
      superuser: boolean;
      createdb: boolean;
      createrole: boolean;
      bypassrls: boolean;
      canlogin: boolean;
      has_role_membership: boolean;
    }>(
      "select current_user as role_name, session_user as login_role, r.rolsuper as superuser, " +
      "r.rolcreatedb as createdb, r.rolcreaterole as createrole, " +
      "r.rolbypassrls as bypassrls, r.rolcanlogin as canlogin, " +
      "exists (select 1 from pg_auth_members am where am.member = r.oid) as has_role_membership " +
      "from pg_roles r where r.rolname = current_user",
    );
    const role = roleResult.rows[0];
    if (
      !role ||
      role.role_name !== "medlive_key_broker" ||
      role.login_role === "medlive_key_broker" ||
      role.superuser ||
      role.createdb ||
      role.createrole ||
      role.bypassrls ||
      role.canlogin ||
      role.has_role_membership
    ) {
      throw new CheckFailure(project + "_database_role_not_restricted");
    }

    const expected = requirements[project];
    const tables = await pool.query<{ present: boolean }>(
      "select to_regclass(name) is not null as present from unnest($1::text[]) t(name)",
      [expected.tables],
    );
    if (tables.rows.length !== expected.tables.length || tables.rows.some((r) => !r.present)) {
      throw new CheckFailure(project + "_database_tables_missing_apply_required_migrations");
    }
    for (const [table, column] of expected.columns) {
      const columnResult = await pool.query<{ present: boolean }>(
        "select exists (select 1 from information_schema.columns " +
        "where table_schema = 'public' and table_name = $1 and column_name = $2) as present",
        [table, column],
      );
      if (columnResult.rows[0]?.present !== true) {
        throw new CheckFailure(project + "_database_required_columns_missing_apply_prerequisite_migration");
      }
    }

    const functions = await pool.query<{ present: boolean; executable: boolean }>(
      "select to_regprocedure(signature) is not null as present, " +
      "case when to_regprocedure(signature) is null then false " +
      "else has_function_privilege(current_user, to_regprocedure(signature), 'EXECUTE') end as executable " +
      "from unnest($1::text[]) f(signature)",
      [expected.functions],
    );
    if (
      functions.rows.length !== expected.functions.length ||
      functions.rows.some((r) => !r.present || !r.executable)
    ) {
      throw new CheckFailure(project + "_database_functions_missing_or_not_granted");
    }

    for (const [table, privilege] of expected.privileges) {
      const access = await pool.query<{ allowed: boolean }>(
        "select has_table_privilege(current_user, $1, $2) as allowed",
        [table, privilege],
      );
      if (access.rows[0]?.allowed !== true) {
        throw new CheckFailure(project + "_database_privileges_incomplete");
      }
    }
    for (const [table, column, privilege] of expected.columnPrivileges) {
      const access = await pool.query<{ allowed: boolean }>(
        "select has_column_privilege(current_user, $1, $2, $3) as allowed",
        [table, column, privilege],
      );
      if (access.rows[0]?.allowed !== true) {
        throw new CheckFailure(project + "_database_column_privileges_incomplete");
      }
    }
  } catch (error) {
    if (error instanceof CheckFailure) throw error;
    throw new CheckFailure(project + "_database_connection_or_schema_check_failed");
  } finally {
    await pool.end();
  }
}

async function runCheck(name: string, action: () => Promise<void>): Promise<boolean> {
  try {
    await action();
    results.push({ check: name, status: "passed" });
    return true;
  } catch (error) {
    results.push({
      check: name,
      status: "failed",
      code: error instanceof CheckFailure ? error.code : name + "_failed",
    });
    return false;
  }
}

async function main(): Promise<void> {
  if (required("MEDLIVE_ENVIRONMENT") !== "staging") {
    throw new CheckFailure("this_preflight_only_allows_staging");
  }

  const brokerRegion = required("AWS_REGION");
  const patientKey = kmsArn(required("PATIENT_KMS_KEY_ARN"), "patient");
  const doctorKey = kmsArn(required("DOCTOR_KMS_KEY_ARN"), "doctor");
  if (patientKey.arn === doctorKey.arn) {
    throw new CheckFailure("patient_and_doctor_kms_keys_must_be_separate");
  }

  const secretArn = required("MEDLIVE_DATABASE_SECRET_ARN");
  const secretParts = secretArn.split(":");
  if (
    secretParts.length < 7 ||
    secretParts[0] !== "arn" ||
    secretParts[2] !== "secretsmanager" ||
    secretParts[3] !== brokerRegion ||
    secretParts[5] !== "secret"
  ) {
    throw new CheckFailure("database_secret_arn_invalid_or_wrong_region");
  }

  await runCheck("patient_kms_generate_decrypt_round_trip", () =>
    checkKms("patient", patientKey.arn, patientKey.region));
  await runCheck("doctor_kms_generate_decrypt_round_trip", () =>
    checkKms("doctor", doctorKey.arn, doctorKey.region));

  const secretsClient = new SecretsManagerClient({ region: brokerRegion });
  let secretValues: DatabaseSecrets | null = null;
  const secretReadable = await runCheck("database_secret_read_and_shape", async () => {
    const response = await secretsClient.send(
      new GetSecretValueCommand({ SecretId: secretArn }),
    );
    if (!response.SecretString) throw new CheckFailure("database_secret_must_be_json_text");

    let parsed: unknown;
    try {
      parsed = JSON.parse(response.SecretString) as unknown;
    } catch {
      throw new CheckFailure("database_secret_json_invalid");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new CheckFailure("database_secret_json_invalid");
    }

    const values = parsed as DatabaseSecrets;
    for (const project of ["patient", "doctor", "admin"] as const) {
      const field = (project.toUpperCase() + "_DATABASE_URL") as keyof DatabaseSecrets;
      if (typeof values[field] !== "string" || !values[field]?.trim()) {
        throw new CheckFailure("database_secret_missing_" + field.toLowerCase());
      }
    }
    secretValues = values;
  });
  secretsClient.destroy();

  if (secretReadable && secretValues) {
    const values = secretValues as DatabaseSecrets;
    for (const project of ["patient", "doctor", "admin"] as const) {
      await runCheck(project + "_database_role_and_schema", async () => {
        const field = (project.toUpperCase() + "_DATABASE_URL") as keyof DatabaseSecrets;
        const url = databaseUrl(values[field] ?? "", project);
        await checkDatabase(project, url);
      });
    }
  } else {
    for (const project of ["patient", "doctor", "admin"] as const) {
      results.push({
        check: project + "_database_role_and_schema",
        status: "skipped",
        code: "database_secret_unavailable",
      });
    }
  }

  const failed = results.filter((item) => item.status === "failed").length;
  const skipped = results.filter((item) => item.status === "skipped").length;
  process.stdout.write(JSON.stringify({
    environment: "staging",
    results,
    passed: results.filter((item) => item.status === "passed").length,
    failed,
    skipped,
  }, null, 2) + "\n");

  if (failed > 0 || skipped > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const code = error instanceof CheckFailure ? error.code : "preflight_configuration_invalid";
  process.stderr.write("Medical encryption staging preflight stopped: " + code + "\n");
  process.exitCode = 1;
});
