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
  functions: string[];
  privileges: Array<[string, string]>;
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
    functions: [
      "public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,text)",
      "public.medlive_medical_encryption_migration_status()",
    ],
    privileges: [
      ["public.medical_encryption_envelopes", "SELECT"],
      ["public.medical_encryption_envelopes", "INSERT"],
      ["public.medical_encryption_verification_results", "SELECT"],
      ["public.medical_encryption_verification_results", "INSERT"],
      ["public.medical_data_access_audit", "INSERT"],
    ],
  },
  doctor: {
    tables: [
      "public.medical_encryption_envelopes",
      "public.medical_encryption_verification_results",
      "public.medical_data_access_audit",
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
    functions: [
      "public.medlive_authorize_medical_access(uuid,text,text,uuid,uuid,uuid,text)",
      "public.medlive_medical_encryption_migration_status()",
    ],
    privileges: [
      ["public.medical_encryption_envelopes", "SELECT"],
      ["public.medical_encryption_envelopes", "INSERT"],
      ["public.medical_encryption_verification_results", "SELECT"],
      ["public.medical_encryption_verification_results", "INSERT"],
      ["public.medical_data_access_audit", "INSERT"],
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
    functions: [
      "public.medlive_admin_consume_medical_decrypt_challenge(uuid,uuid,uuid,text,uuid,uuid)",
    ],
    privileges: [
      ["public.admin_medical_access_grants", "SELECT"],
      ["public.admin_medical_access_audit", "INSERT"],
    ],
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
    const roleResult = await pool.query<{
      role_name: string;
      superuser: boolean;
      createdb: boolean;
      createrole: boolean;
      bypassrls: boolean;
      canlogin: boolean;
    }>(
      "select current_user as role_name, r.rolsuper as superuser, " +
      "r.rolcreatedb as createdb, r.rolcreaterole as createrole, " +
      "r.rolbypassrls as bypassrls, r.rolcanlogin as canlogin " +
      "from pg_roles r where r.rolname = current_user",
    );
    const role = roleResult.rows[0];
    if (
      !role ||
      role.role_name !== "medlive_key_broker" ||
      role.superuser ||
      role.createdb ||
      role.createrole ||
      role.bypassrls ||
      !role.canlogin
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
