# Medlive medical key broker

This is the single key-broker service for Medlive. Deploy it in a separate AWS security account, not in the Cloudflare Worker runtime and not in the public-facing email/application workloads account.

## Responsibilities

- Ask AWS KMS for a fresh 256-bit data-encryption key for each medical resource.
- Wrap each DEK with a Patient-specific or Doctor-specific KMS key.
- Verify Patient, Doctor or Admin Supabase sessions.
- Authorise each key operation against the record owner, consultation membership or an executed Admin two-person medical-access grant.
- Store wrapped DEKs, nonces and ciphertext pointers in the new envelope tables.
- Write append-only access events without logging clinical text or plaintext keys.
- Return a plaintext DEK only to the authenticated client over TLS. The client must encrypt/decrypt locally with AES-256-GCM.

The KMS keys are separate for Patient and Doctor projects. Admins do not receive a third data key. Admin decryption uses the same Patient or Doctor key as the resource and requires the Admin Control Plane's exact-resource grant check.

## Database role provisioning

Apply these migrations first:

- `supabase/sql/057_patient_medical_encryption_foundation.sql` to the Patient project.
- `supabase/sql/057_doctor_medical_encryption_foundation.sql` to the Doctor project.
- `supabase/admin-sql/006_admin_medical_break_glass.sql` to the Admin Control Plane project.

- `supabase/sql/058_patient_medical_encryption_migration_status.sql` to the Patient project.
- `supabase/sql/058_doctor_medical_encryption_migration_status.sql` to the Doctor project.

After both status migrations, run this read-only aggregate check in each project:

```sql
select * from public.medlive_medical_encryption_migration_status()
order by resource_type;
```

It reports total, encrypted-envelope, and remaining legacy row counts without exposing patient identifiers or record contents. Patient Health Vault object status is counted in the Patient project, because the source object and its key envelope belong to that project. The Doctor project reports Doctor-owned clinical records only.
These are inventory counts, not proof that each encrypted object can be decrypted. A production migration must additionally fetch each ciphertext, verify its SHA-256 digest, decrypt it with the wrapped DEK, validate the original file or JSON payload, and record the verification result before any legacy plaintext is removed.

Each migration creates a restricted `NOLOGIN` role named `medlive_key_broker`. In a secure SQL session for each Supabase project, assign a long random password and enable login:

```sql
alter role medlive_key_broker login password '<GENERATE_A_LONG_RANDOM_PASSWORD>';
```

The broker connection must authenticate as `medlive_key_broker`, not `postgres` or `service_role`. This role can access envelope metadata and append-only audit tables and invoke the narrow authorisation functions. It must not be given `BYPASSRLS`, superuser, create-role, or general clinical-table privileges.

Create one AWS Secrets Manager secret containing the three dedicated Postgres connection strings:

```json
{
  "PATIENT_DATABASE_URL": "postgresql://medlive_key_broker:<password>@<patient-pooler-host>:6543/postgres?sslmode=require",
  "DOCTOR_DATABASE_URL": "postgresql://medlive_key_broker:<password>@<doctor-pooler-host>:6543/postgres?sslmode=require",
  "ADMIN_DATABASE_URL": "postgresql://medlive_key_broker:<password>@<admin-pooler-host>:6543/postgres?sslmode=require"
}
```

Use the actual pooler hosts and region-specific ports shown by each Supabase project. Do not commit the secret values.

## AWS setup

1. Create two symmetric customer-managed KMS keys, one for Patient envelopes and one for Doctor envelopes, in a dedicated AWS security account.
2. Set key policies so only the broker Lambda execution role can call `kms:GenerateDataKey` and `kms:Decrypt`. Keep KMS key administrators separate from Medlive Cloudflare and Supabase administrators.
3. Enable KMS automatic rotation. Enable CloudTrail management events and alerts for decrypt volume, key-policy changes, disablement and scheduled deletion.
4. Add the Secrets Manager secret above. Grant the Lambda execution role `secretsmanager:GetSecretValue` only for that secret.
5. Deploy the SAM template with the two key ARNs, secret ARN, the three Supabase URLs and their publishable keys, and the allowed origins.
6. Apply API Gateway throttling and AWS WAF rules before production traffic is allowed.

The template grants no KMS key administration permissions to the Lambda. If the KMS keys are in a separate account, their key policies must explicitly allow the broker execution role from that account. Keep the role ARN in the key policy and review it before deploying.

## Build and deploy

From this directory:

```bash
npm install
npm run typecheck
npm run build
sam build
sam deploy --guided
```

Store the deployed API URL as `MEDLIVE_KEY_BROKER_URL` in the application configuration. Never put database credentials, KMS key material or key-administration credentials in a mobile build, GitHub source, or Cloudflare Worker secret.

### Client and function configuration

Set the deployed HTTPS API base URL only after AWS deployment:

- Patient and Doctor mobile builds: `MEDLIVE_KEY_BROKER_URL` at build time.
- Admin web build: `VITE_MEDLIVE_KEY_BROKER_URL`.
- Patient Supabase Edge Function `my-consultations`: `MEDLIVE_KEY_BROKER_URL` using Supabase function secrets.
- API Gateway allowed origins: exact Admin and web application origins only. Do not use wildcard origins.

These values are endpoint URLs, not keys. Do not copy KMS ARNs with administrative access, database URLs, database passwords, or AWS credentials into mobile or browser builds.

## API

All calls require `Authorization: Bearer <Supabase access token>`.

Routes:

- `POST /v1/data-keys/generate` returns a one-time plaintext DEK and its wrapped KMS envelope.
- `POST /v1/envelopes/register` validates the wrapped key and stores the nonce, ciphertext or private R2 path.
- `POST /v1/data-keys/unwrap` re-checks the caller's record scope, unwraps the current DEK, and returns the encryption metadata.

The request must identify the data project, authentication project, resource type, resource UUID, patient UUID, consultation UUID where relevant, and a short purpose code. The purpose must not contain symptoms or any other PHI.

The client cipher is AES-256-GCM. Use a fresh 12-byte nonce for every operation. Bind the ciphertext to the same KMS encryption context and application AAD:

`medlive:v1:<project>:<resource_type>:<resource_id>`

Never reuse a nonce with a given DEK. Fail closed if authentication, authorisation, KMS or audit writes fail.

## Current activation status

This pull request contains source-level integrations for:

- New Patient Health Vault uploads encrypted on the client before upload to private R2. Patient and assigned Doctor download paths decrypt locally after broker authorisation.
- Doctor clinical SOAP notes encrypted on the Doctor client. The broker registers the envelope and clears the legacy SOAP columns in the same Doctor database transaction.
- Patient-approved SOAP note reads through the Patient `my-consultations` Edge Function. That function asks the broker to authorise the patient and decrypts the note in the Edge Function runtime before returning it. It is not yet client-side decryption on the Patient device.
- Admin exact-resource access requests, two-person approval, ten-minute grants, one-time fresh-MFA challenges, audit events, grant revocation, and browser-side decryption of approved SOAP notes.

The following are still plaintext or not yet converted: prescription diagnosis and medicine data, consultation messages, transcript segments, transcript summaries, CareCore AI prompts and responses, patient profile fields, and other clinical metadata. Admin decryption UI for those resource types is not complete.

No KMS key, AWS Lambda, Secrets Manager value or database broker-role password has been provisioned from this change. No SQL migration has been applied to any Supabase project. No production Cloudflare Worker or R2 setting has been changed. Existing plaintext database rows and legacy R2 objects have not been migrated. The migration-status SQL reports envelope counts only; a separate per-record decrypt, checksum and schema verification job is required.

New encrypted Health Vault uploads and new SOAP note saves fail closed when the broker URL is not configured. Legacy files and legacy notes remain readable during the migration window. Do not merge or deploy this draft until the AWS security boundary is deployed, the SQL files are applied to reviewed development branches, all remaining clinical resource types are converted, and end-to-end migration, backup, recovery, revocation and audit tests pass.

This architecture protects a database or R2 data dump when the separate AWS security account and broker remain secure. It does not protect plaintext while a device or authorised server process is actively using it, and it is not full end-to-end encryption against compromise of the client runtime or the key-broker IAM/KMS boundary. Patient-held recipient keys and signed doctor-sharing grants remain a stronger future boundary.
