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

The KMS keys are separate for Patient and Doctor projects. Keep staging and production isolated with separate key pairs. For staging, create `alias/medlive/staging/patient-data` and `alias/medlive/staging/doctor-data`. Create a separate production pair later, `alias/medlive/prod/patient-data` and `alias/medlive/prod/doctor-data`, after staging and migration verification. Admins do not receive a third data key. Admin decryption uses the same Patient or Doctor key as the resource and requires the Admin Control Plane's exact-resource grant check.

## Database role provisioning

### Production preparation already applied

The production projects have been prepared without breaking the currently deployed Patient, Doctor, or Admin applications.

1. Doctor prerequisite `supabase/sql/047_patient_vault_mirror.sql` is applied. The vault mirror has both `metadata_encrypted` and `file_encrypted` markers. The prerequisite Doctor live-location schema migration `048_live_location_call_logging.sql` is also present.
2. Patient production preparation `supabase/sql/057a_patient_medical_encryption_production_foundation.sql` and status function `supabase/sql/058_patient_medical_encryption_migration_status.sql` are applied. The Patient finalizer hardening follow-up `supabase/sql/068_patient_medical_encryption_finalizer_hardening.sql` is applied when an existing project's installed `066` revision predates the hardened finalizer. The production Patient project has `068` recorded because its previously applied `066` revision predates the current function body. Fresh databases receive the finalizer from `057`; databases with the current hardened `066` do not need `068`.
3. Doctor production preparation `supabase/sql/057a_doctor_medical_encryption_production_foundation.sql` and status function `supabase/sql/058_doctor_medical_encryption_migration_status.sql` are applied. Every database prepared from `057a` must also apply `supabase/sql/069_doctor_medical_location_authorizer_gate.sql`; it fully replaces the authorizer and does not require `067` first. The original `057` foundation already denies the precise-location scopes, so applying `069` to a `057` database is harmless but unnecessary. The production Doctor project has both `067` and `069` recorded.
4. Admin production preparation `supabase/admin-sql/006a_admin_medical_break_glass_production_foundation.sql` is applied. The additive `supabase/admin-sql/011_admin_medical_encryption_runtime_hotfix.sql` re-applies the hardened `medlive_admin_consume_medical_decrypt_challenge` function for existing Admin databases whose earlier `006`/`006a` revision predates the `patient_health_vault_record` resource alias, and re-schedules the seven-day expired/consumed challenge retention job in `pg_cron`. It is a compatibility reapplication of the function body and an idempotent retention-job guard, not a new permission cutover.
5. Patient trigger-only helper execution was restricted by `supabase/sql/059_patient_trigger_function_execute_hardening.sql`.
6. Admin's `doctor_signature` resource grant constraint and `records.access_request` / `records.decrypt_approved` permission catalog entries were added by `supabase/admin-sql/007_admin_doctor_signature_resource_type.sql` and `supabase/admin-sql/012_admin_medical_permission_catalog.sql`. Existing restricted-record permissions remain unchanged until the Admin API cutover.
7. Doctor's payout trigger-only helper execution was restricted by `supabase/sql/060_doctor_withdrawal_trigger_function_execute_hardening.sql`.
8. Direct authenticated Doctor reads of precise consultation GPS fields were revoked by `supabase/sql/061_doctor_consultation_location_log_client_restriction.sql`. Service-role server paths continue to read precise coordinates; the authenticated path is limited to event metadata.
9. Doctor Health Vault mirror metadata is forced into generic encrypted placeholders by the broker-only `medlive_sync_patient_health_vault_mirror` function, and the Doctor inventory reports mirror metadata and file counts through `supabase/sql/062_doctor_patient_vault_mirror_encryption.sql`. The Patient row and envelope are authoritative; mirror synchronization is best-effort after Patient commit. Doctor-project outages or mirror mismatches are logged but do not fail or roll back a valid Patient upload. The mirror can temporarily lag and must never be used as proof that the Patient envelope exists.
10. Missing Doctor and Admin foreign-key indexes were added by `supabase/sql/063_doctor_medical_fk_performance_indexes.sql` and `supabase/admin-sql/008_admin_medical_fk_performance_indexes.sql`. The final audit reports zero unindexed foreign keys in all three projects.
11. Direct execution of trigger-only helper functions was revoked in Patient, Doctor and Admin by `supabase/sql/063_patient_trigger_helpers_execute_hardening.sql`, `supabase/sql/064_doctor_trigger_helpers_execute_hardening.sql` and `supabase/admin-sql/009_admin_trigger_helpers_execute_hardening.sql`. The triggers remain attached and continue to run.
12. The operator role can assume the restricted broker role for verification, while the broker remains `NOLOGIN`, through `supabase/sql/064_patient_broker_role_set_membership.sql`, `supabase/sql/065_doctor_broker_role_set_membership.sql` and `supabase/admin-sql/010_admin_broker_role_set_membership.sql`. No broker password or login has been enabled.

The Doctor `audio-call` Edge Function was deployed at version 18. It now persists call timeline markers with all precise GPS values set to null. The updated `request-consultation` Edge Function deployment was blocked by the deployment safety gate and remains at its previous deployed version. Other broker-dependent Edge Functions were not deployed because the AWS key broker endpoint is not ready.

Each project now has a restricted `medlive_key_broker` role with `NOLOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION`, and `NOBYPASSRLS`. Do not enable login or set database passwords until the AWS broker is deployed and its connections are ready.

The production-preparation migrations add envelope tables, verification results, append-only data-access audit tables, scoped authorization/finalization functions, and the Admin time-limited medical access grant/challenge tables. They preserve existing authenticated application grants. The Admin permission assignment for `records.view_restricted` is intentionally not switched to two-person approval yet.

### Deferred application cutover migrations

The incremental cutover files `075_patient_enforce_encrypted_writes_cutover.sql`, `075_doctor_enforce_encrypted_writes_cutover.sql`, and `013_admin_medical_records_strict_cutover.sql` apply the final plaintext `REVOKE` barriers and two-person permission switch cleanly on top of prepared `057a`/`006a` + `058..074`/`007..012` databases. The full cutover baselines `057_patient_medical_encryption_foundation.sql`, `057_doctor_medical_encryption_foundation.sql`, and `006_admin_medical_break_glass.sql` are for fresh databases only. Do not apply either cutover track until the compatible Patient/Doctor apps, Edge Functions, Admin API, and Key Broker are deployed and tested. Applying them early would remove existing plaintext write paths before the encrypted broker paths are live.

No legacy medical content or R2 object has been rewritten by the production-preparation migrations. The encrypted flags remain false. This is deliberate: a ciphertext cutover requires the AWS KMS keys, broker endpoint, R2 encryption/decryption code, app rollout, backup/restore validation, and a record-by-record cryptographic verification first.

### Read-only migration inventory

Run this check in Patient and Doctor after the status migrations:

```sql
select * from public.medlive_medical_encryption_migration_status()
order by resource_type;
```

It reports total, encrypted-envelope, and remaining legacy row counts without exposing patient identifiers or record contents. Patient Health Vault object status is counted in the Patient project, because the source object and its key envelope belong to that project. The Doctor project reports Doctor-owned clinical records, credentials, signatures, consultation GPS logs, request-level live coordinates, and audio-call start coordinates. Historical precise location rows and duplicated patient demographics remain in the legacy count until their encrypted migration is complete.

These are inventory counts, not proof that an encrypted object can be decrypted. A production migration must additionally fetch each ciphertext, verify its SHA-256 digest, decrypt it with the wrapped DEK, validate the original file or JSON payload, and record the verification result before any legacy plaintext is removed.



### Reconcile one Patient Health Vault mirror row

A broker warning that the Doctor mirror needs reconciliation does not mean the Patient upload failed. The Patient row, Patient-side envelope and encrypted R2 object remain authoritative. Reconcile only after confirming that the Patient project still has the current envelope and that its encrypted object exists.

First, in the **Patient** database, retrieve the current source path for the specific record:

```sql
select patient_id, resource_id, storage_path
from public.medical_encryption_envelopes
where resource_type = 'patient_health_record'
  and patient_id = '<PATIENT_UUID>'::uuid
  and resource_id = '<RECORD_UUID>'::uuid
  and is_current = true
  and storage_path is not null;
```

Then, in the **Doctor** database, use an approved operator SQL session that is permitted to `SET ROLE medlive_key_broker`. Pass the exact `patient_id`, `resource_id` and `storage_path` returned by the Patient query. Do not reconstruct the path from user input.

```sql
begin;
set local role medlive_key_broker;

select public.medlive_sync_patient_health_vault_mirror(
  '<PATIENT_UUID>'::uuid,
  '<RECORD_UUID>'::uuid,
  'patients/<PATIENT_UUID>/records/<RECORD_UUID>/encrypted.bin',
  true,
  null
) as synced;

-- Commit only when the result is true. Otherwise roll back and investigate.
```

If `synced` is true, commit the transaction. If it is false, roll back and investigate the source identifiers, path, Doctor mirror row ownership and role permissions. Do not grant this function to `authenticated`, `service_role` or `public` to make reconciliation easier. It is a narrow broker-only operation.

### Record-by-record verifier

The staging verifier is a separate operator-run command. It is not part of the Lambda request path and it does not delete or rewrite source records.

It scans every current envelope in one project. It fetches inline ciphertext or reads the corresponding private R2 object, requires an existing SHA-256 checksum, unwraps the DEK with the project's KMS key, authenticates AES-256-GCM using the same resource-bound AAD, and validates JSON object structure or PDF/JPEG/PNG signatures. It then writes an append-only result row to `medical_encryption_verification_results`. It prints aggregate counts only.

Run it from a secured operator workstation after applying that project's 057 and 058 migrations and provisioning the staging KMS key, restricted database role and R2 read-only token:

```bash
cd services/medical-key-broker
npm install
npm run typecheck

# Select the Patient project first. Use a secure shell/secret manager to inject
# the values. Do not put passwords or R2 secrets in shell history or source files.
export MEDLIVE_DATA_PROJECT=patient
export AWS_REGION="ap-southeast-2" # or the actual AWS region of the Patient KMS key
export EXPECTED_KMS_KEY_ARN="<full Patient staging KMS key ARN>"
export DATABASE_URL="<Patient medlive_key_broker connection URI>"
export MEDLIVE_R2_ENDPOINT="https://<Cloudflare account id>.r2.cloudflarestorage.com"
export MEDLIVE_R2_ACCESS_KEY_ID="<read-only R2 token access key>"
export MEDLIVE_R2_SECRET_ACCESS_KEY="<read-only R2 token secret>"
export MEDLIVE_R2_BUCKET="<private Patient R2 bucket>"
npm run verify:migrations

# Repeat with the Doctor project's restricted database URI, Doctor KMS key ARN,
# and the private R2 bucket that stores the Doctor project's encrypted objects.
export MEDLIVE_DATA_PROJECT=doctor
export AWS_REGION="ap-northeast-1" # or the actual AWS region of the Doctor KMS key
export EXPECTED_KMS_KEY_ARN="<full Doctor staging KMS key ARN>"
export DATABASE_URL="<Doctor medlive_key_broker connection URI>"
export MEDLIVE_R2_BUCKET="<private Doctor R2 bucket>"
npm run verify:migrations
```

Authenticate to AWS with an IAM Identity Center/SSO profile or a short-lived role session that has only `kms:Decrypt` on the relevant staging key. The verifier needs no AWS IAM user access key. Create the Cloudflare R2 token with **Object Read Only** permission, scoped to the exact private bucket. Do not use a token that can write or delete objects. The R2 access key and secret are used only by this operator-run verifier and must not be added to the Lambda, mobile apps, Cloudflare Workers, or GitHub repository.

The command exits non-zero when a current envelope fails checksum/KMS/GCM/content validation or when the aggregate migration inventory still reports legacy records. Review the append-only per-envelope failures and repair/re-run verification. A successful run is necessary but not sufficient for production approval. Backups, restore tests, role checks, app access tests and a coordinated rollout are still required. The command never removes plaintext.

To review the latest result for each current envelope in the same project:

```sql
with latest as (
  select distinct on (envelope_id)
    envelope_id, verification_status, failure_code, verified_at
  from public.medical_encryption_verification_results
  order by envelope_id, verified_at desc
)
select
  e.resource_type,
  count(*) as current_envelopes,
  count(*) filter (where v.verification_status = 'verified') as verified,
  count(*) filter (where v.verification_status = 'failed') as failed,
  count(*) filter (where v.envelope_id is null) as not_checked
from public.medical_encryption_envelopes e
left join latest v on v.envelope_id = e.id
where e.is_current = true
group by e.resource_type
order by e.resource_type;
```


Each migration creates a restricted `NOLOGIN` role named `medlive_key_broker`. Keep it `NOLOGIN` until the broker endpoint is deployed and its network path is ready. Then, in a secure SQL session for each Supabase project, assign a unique random password and enable login:

```sql
alter role medlive_key_broker login password '<GENERATE_A_LONG_RANDOM_PASSWORD>';
```

After the broker endpoint and network path are deployed, enable login for the restricted role. The broker connects directly as `medlive_key_broker.<project-ref>`, not as `postgres` or `service_role`. Do not use `options=-c role=medlive_key_broker`; Supavisor transaction pooling does not provide a reliable session-role boundary. The role can access only envelope metadata, append-only audit tables, and the narrow authorisation functions. It must not receive `BYPASSRLS`, superuser, create-role, or general clinical-table privileges.

Create one AWS Secrets Manager secret containing the three dedicated Postgres connection strings:

```json
{
  "PATIENT_DATABASE_URL": "postgresql://medlive_key_broker.<patient-project-ref>:<patient-password>@<patient-pooler-host>:6543/postgres?sslmode=require",
  "DOCTOR_DATABASE_URL": "postgresql://medlive_key_broker.<doctor-project-ref>:<doctor-password>@<doctor-pooler-host>:6543/postgres?sslmode=require",
  "ADMIN_DATABASE_URL": "postgresql://medlive_key_broker.<admin-project-ref>:<admin-password>@<admin-pooler-host>:6543/postgres?sslmode=require"
}
```

Use the actual shared transaction-pooler host and port shown in each project's **Connect** dialog, normally port `6543`. For shared Supavisor pooler connections, use `medlive_key_broker.<project-ref>` as the username. Do not append a session `SET ROLE` option. Copy the host and port from the dashboard. Do not commit secret values.

### Staging preflight

The production-preparation migrations have already been applied directly to the existing Patient, Doctor and Admin production projects. No Supabase development branches were created. This repository's `preflight:staging` command is only for a separate staging Supabase environment if one is intentionally provisioned later. Do not point staging KMS keys or staging database credentials at production medical records. For the production rollout, create production KMS keys and production Secrets Manager values, enable the restricted broker login only after the broker endpoint is ready, and then run an appropriately scoped production preflight against the existing production projects before migrating records.

Use an AWS IAM Identity Center/SSO session or a short-lived role that has `kms:GenerateDataKey` and `kms:Decrypt` on the two staging keys plus `secretsmanager:GetSecretValue` on the staging database secret. Network access to the three staging Supabase poolers must also be available. The operator session needs these preflight permissions only on the named staging resources. The Lambda execution role is created separately by SAM and must not use the operator's credentials.

```bash
aws sso login --profile medlive-security
cd services/medical-key-broker
npm install

export AWS_PROFILE=medlive-security
export MEDLIVE_ENVIRONMENT=staging
export AWS_REGION="<region containing the staging Secrets Manager secret and broker>"
export MEDLIVE_DATABASE_SECRET_ARN="<full staging Secrets Manager secret ARN>"
export PATIENT_KMS_KEY_ARN="<full Patient staging KMS key ARN>"
export DOCTOR_KMS_KEY_ARN="<full Doctor staging KMS key ARN>"

npm run preflight:staging
```

The command exits non-zero if a key, secret, restricted role, schema object, function grant or required table privilege fails. Its output contains check names and safe error codes only. Do not paste the ARNs, database URLs, passwords, secret JSON or AWS credentials into ChatGPT or commit them. Fix failed checks before proceeding to SAM deployment.

## Exact AWS Console setup

### Before opening the AWS Console

Use a dedicated AWS account for Medlive security infrastructure, separate from the account that hosts BillionMail or public application workloads.

Do not create an IAM user access key for the Lambda. For a human operator, use AWS IAM Identity Center (SSO) so the CLI receives temporary credentials. On the secured computer where you will run SAM:

```bash
aws --version
sam --version
aws configure sso
aws sso login --profile medlive-security
aws sts get-caller-identity --profile medlive-security
```

During `aws configure sso`, enter the Start URL and SSO Region provided by your AWS administrator, select the dedicated Medlive security account and the deployment permission set, and name the profile `medlive-security`. Do not paste your AWS console password, MFA code, SSO token or temporary credentials into a source file, SAM parameter, GitHub secret, Supabase setting or this repository. They stay in the local AWS CLI SSO cache. AWS's recommended SSO profile flow is documented at [Configuring IAM Identity Center authentication with the AWS CLI](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html).

The human deployment permission set must be able to create the staging KMS keys and alias, create/read the Secrets Manager secret, deploy the CloudFormation/SAM stack, create the Lambda execution role and its inline policy, create the Lambda and HTTP API, and create/read CloudWatch log groups. Restrict this permission set to the Medlive security account and staging deployment work. The deployed Lambda role is a different identity from your human SSO profile. For the one-time staging preflight, the human SSO permission set also needs `kms:GenerateDataKey` and `kms:Decrypt` on only the two staging key ARNs and `secretsmanager:GetSecretValue` on only the staging database secret. Remove those preflight permissions from the human role when no longer needed. The runtime Lambda role remains limited by the SAM policy in this template.

Choose the broker deployment region only after checking Medlive's health-data residency and contractual requirements. The current Supabase locations are Patient Sydney (`ap-southeast-2`) and Doctor/Admin Tokyo (`ap-northeast-1`). The single broker Lambda briefly handles plaintext DEKs in its own region, even though it calls each regional KMS endpoint using that key's ARN. If policy does not permit that cross-region processing boundary, stop and design separate regional brokers before deploying. Do not pick Mumbai purely because the operator is in India.

### Credential placement at a glance

| Credential or identifier | Where it belongs | Never put it here |
|---|---|---|
| Human AWS access | IAM Identity Center SSO profile on the secured operator computer | Lambda env vars, mobile apps, Cloudflare, GitHub |
| Patient and Doctor KMS key ARNs | SAM parameters `PatientKmsKeyArn` and `DoctorKmsKeyArn` | Mobile apps, browser bundles, Supabase secrets |
| Patient/Doctor/Admin Postgres connection URLs and broker-role passwords | One staging AWS Secrets Manager secret, fields `PATIENT_DATABASE_URL`, `DOCTOR_DATABASE_URL`, `ADMIN_DATABASE_URL` | SAM parameters, repository, GitHub, mobile apps |
| Patient/Doctor/Admin Supabase URLs and publishable API keys | SAM parameters, stored as Lambda environment settings | Database secret, repository secrets, mobile apps for broker use |
| Lambda AWS permissions | Auto-created SAM Lambda execution role | IAM user access keys or manually created static Lambda credentials |
| Broker HTTPS URL | `MEDLIVE_KEY_BROKER_URL` in staging Patient/Doctor builds and Patient/Doctor Edge Function secrets; `VITE_MEDLIVE_KEY_BROKER_URL` in staging Admin build | KMS key fields or database secret |
| R2 S3 access key and secret | Cloudflare R2 token, only in the relevant operator environment or Admin Worker secrets | AWS KMS, Supabase, mobile apps, GitHub |
| Rollout switch | Supabase Edge Function secret `MEDLIVE_REQUIRE_MEDICAL_ENCRYPTION` in Patient and Doctor, only after tested app rollout | AWS KMS or database secret |
| Temporary server-side note compatibility | `MEDLIVE_ALLOW_SERVER_SIDE_DECRYPTION_UNTIL` as an ISO-8601 UTC deadline in the Patient `my-consultations` Edge Function secrets only | Mobile apps, browser bundles, Admin Worker, GitHub |

The database secret contains PostgreSQL connection URIs, not Supabase service-role keys. The Lambda does not need the Supabase service-role keys, R2 credentials, or AWS access keys.

Use a dedicated AWS account for Medlive security infrastructure, separate from the account that hosts BillionMail or public application workloads. The connected Supabase project metadata currently reports Patient in Sydney (`ap-southeast-2`) and Doctor plus Admin in Tokyo (`ap-northeast-1`). The broker creates a regional KMS client from each full key ARN, so the Patient and Doctor keys can stay in their respective approved regions. The Secrets Manager database secret and the Lambda/API remain in one chosen broker region (`AWS_REGION`). The broker may therefore call the other project's regional KMS endpoint. This does not make the Lambda itself region-isolated: it briefly handles plaintext data keys when generating or unwrapping them. Review that processing boundary against Medlive's data-residency and contractual requirements. If policy prohibits cross-region processing of plaintext data keys, deploy separate regional broker instances instead. Do not select Mumbai only because the operator is in India.

### Device-side decryption and the temporary compatibility window

New Patient app builds must send `x-medlive-local-decryption: v1` and decrypt encrypted clinical-note payloads on the device. The Patient `my-consultations` Edge Function does not decrypt encrypted notes by default. Without the header, it returns HTTP 426 for encrypted notes unless the operator has deliberately set `MEDLIVE_ALLOW_SERVER_SIDE_DECRYPTION_UNTIL` to a future ISO-8601 UTC timestamp, for example `2026-12-20T00:00:00Z`.

This variable is an emergency transition control, not a permanent setting. Leave it unset for normal operation. Use the shortest approved deadline, deploy compatible clients, then remove the secret. An invalid, expired or empty value disables server-side decryption. Do not set this variable in Doctor, Admin, mobile, web or broker environments. The AI transcript summariser now skips encrypted transcript segments. It does not call the key broker to decrypt source segments inside the Edge runtime.

### Profile deletion and signature-object retention

Deleting a Patient or Doctor profile deletes its database envelope rows, including wrapped DEKs. Doctor profile deletion also removes the signature envelope, so the R2 signature object becomes ciphertext with no remaining database key envelope. PostgreSQL triggers cannot delete an R2 object. No immediate R2 object deletion is performed by this migration. The orphaned signature object is intentionally retained as ciphertext-only storage and must be removed under the separately managed R2 retention policy. Do not describe envelope deletion as immediate physical object deletion.

### 1. Create the two KMS keys

In the AWS Console:

1. Select the security AWS account.
2. Switch the AWS Console Region to Sydney (`ap-southeast-2`) or the legally approved Patient data region.
3. Open **Key Management Service (KMS) → Customer managed keys → Create key**.
4. Select **Symmetric** for Key type and **Encrypt and decrypt** for Key usage.
5. Create the Patient key with alias `alias/medlive/staging/patient-data` and description `Medlive Patient data encryption key`.
6. Switch the AWS Console Region to Tokyo (`ap-northeast-1`) or the legally approved Doctor data region.
7. Create the Doctor key with alias `alias/medlive/staging/doctor-data` and description `Medlive Doctor data encryption key`.
8. For both keys, keep key material origin as **AWS KMS**. Do not import your own key material.
9. Give key administration only to named security administrators. Do not add Cloudflare, Supabase, application users or the Lambda function as key administrators.
10. Enable automatic key rotation for both keys. Keep them enabled. Never schedule deletion while any envelope may reference a key.

After creating each key, open its details page and copy the value shown as **Key ARN**. It has the form `arn:aws:kms:<region>:<12-digit-account-id>:key/<key-id>`. The broker needs the full key ARN, not the alias text and not an alias ARN. Keep a small secure operator record of the Patient alias-to-ARN and Doctor alias-to-ARN mapping; these ARNs are identifiers, not cryptographic secrets.

For each key, check **Key rotation** and confirm automatic rotation is enabled. This is available for symmetric encryption keys whose key material origin is AWS KMS. Rotating key material does not require rewriting existing KMS-wrapped data keys. See [Enable automatic key rotation](https://docs.aws.amazon.com/kms/latest/developerguide/rotating-keys-enable.html).

**Key-use permissions:** the SAM stack creates the Lambda execution role and grants it only `kms:GenerateDataKey` and `kms:Decrypt` on the two key ARNs. Because the role does not exist until deployment, do not invent a Lambda role ARN or create a long-lived AWS access key. Keep a key policy that allows this AWS account to use IAM policies to delegate key usage. Do not add broad KMS permissions to the Lambda role. After deployment, verify that the generated `MedliveMedicalKeyBrokerFunctionRole` is the only application role with these cryptographic permissions.

Copy both **Key ARNs** from the KMS key details page. The aliases are labels; the SAM parameters require the full ARNs.

### 2. Create the broker database secret

Open **AWS Secrets Manager → Store a new secret → Other type of secret → Plaintext**. Store one JSON secret with this exact structure and these exact property names:

```json
{
  "PATIENT_DATABASE_URL": "postgresql://medlive_key_broker.<PATIENT_DEV_BRANCH_PROJECT_REF>:<PATIENT_DB_PASSWORD>@<PATIENT_DEV_BRANCH_POOLER_HOST>:6543/postgres?sslmode=require",
  "DOCTOR_DATABASE_URL": "postgresql://medlive_key_broker.<DOCTOR_DEV_BRANCH_PROJECT_REF>:<DOCTOR_DB_PASSWORD>@<DOCTOR_DEV_BRANCH_POOLER_HOST>:6543/postgres?sslmode=require",
  "ADMIN_DATABASE_URL": "postgresql://medlive_key_broker.<ADMIN_DEV_BRANCH_PROJECT_REF>:<ADMIN_DB_PASSWORD>@<ADMIN_DEV_BRANCH_POOLER_HOST>:6543/postgres?sslmode=require"
}
```

For the first deployment, name the staging secret `medlive/medical-key-broker/staging/database-connections`. Create a separate `medlive/medical-key-broker/prod/database-connections` secret only after staging validation and production migration approval. Use the actual transaction-pooler host shown by each project's **Connect** dialog. The shared Supabase pooler requires the custom-role username format `medlive_key_broker.<project-ref>`, as shown above. Do not invent the pooler hostname from the project region. Use the actual host and port copied from the Dashboard. Do not use a Supabase service-role key or the `postgres` database owner for these connections.

In AWS Secrets Manager, select **Plaintext** and paste the complete JSON object. Do not paste a screenshot or send the JSON to anyone. Select the same AWS Region you will use for the broker deployment. After saving, copy the secret's **ARN** from its details page. SAM needs that ARN, not the secret value. Limit secret read access to the SAM-created Lambda execution role and named security operators. Do not enable automatic rotation until a tested rotation procedure exists for all three Supabase broker-role passwords and the Lambda connection pools.

The three `medlive_key_broker` roles must be created by applying and reviewing the corresponding SQL migrations in each project first. Then, in a secure SQL session for each project, enable login and set a unique long random password:

```sql
alter role medlive_key_broker login password 'REPLACE_WITH_A_UNIQUE_RANDOM_PASSWORD';
```

Generate a different password for Patient, Doctor and Admin. Put each connection string into the matching JSON field. URL-encode any reserved characters in a password before placing it in a PostgreSQL URI. Do not send these passwords to ChatGPT, commit them, or add them to mobile, browser, Cloudflare Worker, or GitHub variables.

### 3. Deploy the Lambda and HTTP API

Before running deployment, make sure the code is on the reviewed PR branch and that the staging Supabase branches, schema migrations, login-enabled broker roles, both staging KMS keys and database secret already exist. Do not deploy against the live Patient, Doctor or Admin project while the branch migration rehearsal is outstanding.

From `services/medical-key-broker/`, install the dependencies and build the package:

```bash
npm install
npm run typecheck
npm run build
sam build

# Use the local SSO profile. Select the region that hosts the broker Lambda
# and the Secrets Manager secret. KMS keys may be in different regions.
aws sso login --profile medlive-security
sam deploy --guided --profile medlive-security --region <BROKER_REGION>
```

When the guided wizard asks whether to save values to `samconfig.toml`, save only if that file is excluded from Git and reviewed locally. It will contain environment identifiers and Supabase URL/publishable-key values. The database passwords and database connection URLs must never be entered into SAM. Those remain inside Secrets Manager. If you prefer not to persist configuration, answer no and provide the parameters on the next guided deployment as prompted.

When SAM prompts for parameters, use the following mapping:

| SAM parameter | Value to supply |
|---|---|
| `Environment` | `staging` |
| `PatientKmsKeyArn` | Full **key ARN** of the Patient KMS key created with alias `alias/medlive/staging/patient-data`. Do not supply the alias ARN. |
| `DoctorKmsKeyArn` | Full **key ARN** of the Doctor KMS key created with alias `alias/medlive/staging/doctor-data`. Do not supply the alias ARN. |
| `DatabaseSecretArn` | ARN of `medlive/medical-key-broker/staging/database-connections` |
| `PatientSupabaseUrl` | Patient development branch URL from that branch's Settings/API page |
| `PatientSupabasePublishableKey` | Patient development branch publishable key |
| `DoctorSupabaseUrl` | Doctor development branch URL from that branch's Settings/API page |
| `DoctorSupabasePublishableKey` | Doctor development branch publishable key |
| `AdminSupabaseUrl` | Admin development branch URL from that branch's Settings/API page |
| `AdminSupabasePublishableKey` | Admin development branch publishable key |
| `AllowedOrigins` | Exact browser origins that call the broker, comma-separated. Include the real Admin origin, not a guessed domain. |

For the first deployment, use stack name `medlive-medical-key-broker-staging` and the `Environment=staging` parameter. The template creates a matching staging API stage and Lambda function name. Test it before creating or switching production resources. Keep SAM's configuration file private if it stores parameter values. Do not save database passwords, AWS access keys, secret values or plaintext data keys in a SAM config file.

After SAM reports success, verify the deployed identity and stack:

```bash
aws sts get-caller-identity --profile medlive-security
aws cloudformation describe-stacks \
  --stack-name medlive-medical-key-broker-staging \
  --region <BROKER_REGION> \
  --profile medlive-security \
  --query 'Stacks[0].StackStatus'
```

The stack status should be `CREATE_COMPLETE` on the first deployment or `UPDATE_COMPLETE` on later updates. If it fails or rolls back, inspect the CloudFormation Events and Lambda log group. Do not paste logs that contain tokens, database URLs or medical identifiers into public tickets.

After deployment, open **CloudFormation → Stacks → Outputs**. Record:

- `KeyBrokerBaseUrl`: the HTTPS API Gateway URL. This is the broker endpoint, not a secret.
- `BrokerExecutionRoleArn`: the IAM role created for the Lambda. This is an identifier, not an access key.

There is no separate static **Lambda key** to create. Lambda uses its automatically generated execution role for AWS permissions. API requests authenticate with the user's Supabase access token. Do not create an IAM user access key for the Lambda, and do not put AWS credentials in the app.

### 4. Configure the application only after a successful staging test

Use the deployed staging `KeyBrokerBaseUrl` as the value for staging app builds and the staging Patient Edge Function only. Never set the staging broker URL in production apps. For a future production deployment, use `Environment=prod`, the separate production KMS key pair, production Supabase URLs/keys and the production Secrets Manager secret. Use its production `KeyBrokerBaseUrl` in production app configuration.

- Patient and Doctor mobile build configuration: `MEDLIVE_KEY_BROKER_URL`.
- Admin web build configuration: `VITE_MEDLIVE_KEY_BROKER_URL`.
- Patient Supabase Edge Function secret: `MEDLIVE_KEY_BROKER_URL`.

#### Encrypted-write rollout gate

After the new Patient and Doctor builds contain the broker URL and have passed staging end-to-end tests, set this Supabase Edge Function secret in **both Patient and Doctor projects**:

```text
MEDLIVE_REQUIRE_MEDICAL_ENCRYPTION=true
```

This flag rejects new plaintext Patient Health Vault uploads, consultation attachments and consultation chat messages. It also retires the old `consultation-attachment` plaintext upload endpoint. Existing legacy records remain readable during migration. Do not enable the flag until the new mobile builds and broker are deployed, otherwise older apps will receive HTTP 426 or 410 and will need an update.

Set the Edge Function secrets in the Patient and Doctor Supabase projects. Do not put KMS key ARNs, database URLs, database passwords, or Lambda execution role credentials into mobile or browser settings. The KMS ARNs and database secret ARN belong only in the SAM deployment parameters.

Before production use, verify that the Lambda role can access the two intended KMS keys and the one Secrets Manager secret, and has no `kms:CreateKey`, `kms:PutKeyPolicy`, `kms:ScheduleKeyDeletion`, `secretsmanager:PutSecretValue`, or broad database-owner privileges. Enable CloudTrail management-event logging and alert on KMS decrypt activity, key-policy changes, key disablement and deletion scheduling. Apply API throttling and an AWS WAF policy before production traffic.

### Admin encrypted binary-file viewer

The Admin API Worker reads encrypted medical files from the private R2 bucket only after the current two-person grant is revalidated. It sends ciphertext to the Admin browser, not a plaintext file or a data key. The browser gets the one-time DEK directly from the independent key broker and performs SHA-256 validation and AES-256-GCM decryption locally.

The current production Worker configuration points to the production bucket `medlive-private-files`. Do not point a staging Worker or staging migration command at that bucket. Create a separate Cloudflare R2 bucket named `medlive-private-files-staging` and configure the staging Worker with `R2_BUCKET_NAME=medlive-private-files-staging`. Create a separate R2 S3 token with **Object Read Only** permission scoped only to that staging bucket for the Admin Worker. Do not reuse the production token, mobile upload token or an account-wide token. Staging migration dry-runs use a separate staging-bucket Object Read Only token; staging apply batches use a temporary staging-bucket Object Read & Write token.

The repository now has a separate Wrangler environment named `staging` and a separate Worker name, `medlive-admin-api-staging`. The staging environment uses `medlive-private-files-staging` and does not inherit the production Supabase URLs or production R2 bucket. Before deploying it, fill the commented staging-only values in `services/medlive-admin-api/wrangler.toml`: the staging Cloudflare Access application AUD, the exact staging Admin origin, and the Patient, Doctor and Admin staging Supabase branch URLs.

Create an R2 S3 token with **Object Read Only** permission scoped only to `medlive-private-files-staging`. Once the staging branch URLs, Access AUD and exact Admin origin are filled in `wrangler.toml`, create the isolated staging Worker. Do not route public traffic to it until the secrets below are configured. Each `secret put` command prompts for the value and immediately deploys an updated Worker version, so do not put credentials in command arguments:

```bash
cd services/medlive-admin-api

# Create the separate staging Worker. Never omit --env here.
wrangler deploy --env staging

wrangler secret put R2_ACCESS_KEY_ID --env staging
wrangler secret put R2_SECRET_ACCESS_KEY --env staging

# Staging-only service secrets from the three staging Supabase branches.
wrangler secret put ADMIN_SUPABASE_SERVICE_ROLE_KEY --env staging
wrangler secret put PATIENT_SUPABASE_SERVICE_ROLE_KEY --env staging
wrangler secret put DOCTOR_SUPABASE_SERVICE_ROLE_KEY --env staging

# Staging Cloudflare Access identity secrets.
wrangler secret put CF_ACCESS_IDENTITY_EMAIL_SECRET --env staging
wrangler secret put ADMIN_IDENTITY_EMAIL_SECRET --env staging
wrangler secret put CF_ACCESS_IDENTITY_SUB_SECRET --env staging

```

Do not set the production R2 token as a staging secret. The staging Admin Worker needs R2 read-only access only. Do not give it R2 write or delete permission. Use a separate temporary staging-bucket Object Read & Write token for migration apply commands, and revoke that token after the staging migration rehearsal. Keep production Worker secrets and the production `medlive-private-files` bucket unchanged.

The binary viewer currently supports encrypted Patient Health Vault files, Doctor credential files, consultation attachments and signed prescription PDFs. It does not accept legacy plaintext objects. Those remain available through existing Patient/Doctor-authorized flows until separately migrated or retired.

### Legacy Patient Health Vault file migration

The Patient file migrator converts existing Patient Health Vault PDFs, JPEGs and PNGs into the same owner-bound AES-256-GCM R2 envelope format used by new uploads. It supports the existing private R2 namespace `patients/<patient-uuid>/records/<legacy-folder-uuid>/<filename>` and the older private Supabase Storage bucket `patient-health-records`, where the object key must begin with the owning Patient UUID.

Prerequisites:

- Apply `057_patient_medical_encryption_foundation.sql` and `058_patient_medical_encryption_migration_status.sql` to the Patient development project.
- Provision the Patient staging KMS key and the restricted `medlive_key_broker` database connection.
- Use a temporary R2 token scoped only to `medlive-private-files-staging`. Dry-run needs Object Read Only. Apply needs Object Read & Write because the command writes the new encrypted object and removes that new object if its database transaction fails.
- When migrating legacy Supabase Storage objects, provide a temporary Patient project service-role key through a secure environment variable store. R2-only batches do not need this optional key.

From a secured operator workstation:

```bash
cd services/medical-key-broker
npm install

export MEDLIVE_DATA_PROJECT=patient
export DATABASE_URL="<Patient medlive_key_broker staging connection URI>"
# Required only for --apply, to write the Doctor-side Health Vault mirror.
export DOCTOR_DATABASE_URL="<Doctor medlive_key_broker staging connection URI>"
export MEDLIVE_R2_ENDPOINT="https://<Cloudflare account id>.r2.cloudflarestorage.com"
export MEDLIVE_R2_ACCESS_KEY_ID="<temporary bucket-scoped R2 access key>"
export MEDLIVE_R2_SECRET_ACCESS_KEY="<temporary bucket-scoped R2 secret>"
export MEDLIVE_R2_BUCKET="medlive-private-files-staging"

# Read-only validation. KMS is not used.
npm run migrate:patient-files -- --limit=50

# Apply only after reviewing the dry-run.
export AWS_REGION="ap-south-1"
export EXPECTED_KMS_KEY_ARN="<full Patient staging KMS key ARN>"
npm run migrate:patient-files -- --apply --limit=10

# For legacy Supabase Storage source objects only, set these securely.
export PATIENT_SUPABASE_URL="<Patient development project URL>"
export PATIENT_SUPABASE_SERVICE_ROLE_KEY="<temporary staging Storage read key>"
```

The migrator writes each ciphertext object to `patients/<patient-uuid>/records/<record-uuid>/encrypted.bin`. It records the DEK envelope and updates the Patient record pointer/marker in one transaction. It validates MIME metadata and PDF/JPEG/PNG magic bytes before encryption. Existing plaintext objects are never deleted by this command.

### Legacy Patient profile, Health Vault metadata and CareCore migration

The Patient metadata migrator handles the four private fields in the Patient profile, Health Vault labels/type/MIME/date metadata, and historical CareCore prompts/responses. Each source row is locked, encrypted as JSON with a fresh Patient KMS data key and resource-bound AAD, and redacted only after its exact envelope is registered in the same database transaction.

```bash
cd services/medical-key-broker
export MEDLIVE_DATA_PROJECT=patient
export DATABASE_URL="<Patient medlive_key_broker staging connection URI>"
# Required only for --apply, to reconcile the Doctor-side Health Vault mirror.
export DOCTOR_DATABASE_URL="<Doctor medlive_key_broker staging connection URI>"
export AWS_REGION="ap-south-1"
export EXPECTED_KMS_KEY_ARN="<full Patient staging KMS key ARN>"

# Dry-run all three metadata resource types. No KMS key is used.
npm run migrate:patient-metadata -- --limit=100

# Apply after reviewing the report.
npm run migrate:patient-metadata -- --apply --limit=100

# Or run categories independently.
npm run migrate:patient-metadata -- --apply --only=patient_profile --limit=100
npm run migrate:patient-metadata -- --apply --only=patient_health_vault_metadata --limit=100
npm run migrate:patient-metadata -- --apply --only=carecore_ai_log --limit=100
```

These commands report aggregate counts only. They never print Patient IDs, prompts, responses, profile fields, filenames, key material or decrypted payloads. Use a secured SQL session to obtain a later UUID cursor for additional batches and pass it as `--after=<uuid>`. After each staging batch, run `npm run verify:migrations` with the matching Patient KMS key and R2 credentials. No plaintext cleanup is included in these migrators.

### Legacy Doctor prescription-signature migration

The operator-run signature migrator converts historical plaintext Doctor signature images into the existing `doctor_signature` envelope format. It is intentionally separate from Lambda and mobile request paths. It has a dry-run default and never deletes the original plaintext object.

Prerequisites:

- Apply `047_patient_vault_mirror.sql` and `048_live_location_call_logging.sql` to the Doctor development project, then apply `057_doctor_medical_encryption_foundation.sql`.
- Provision the Doctor staging KMS key and the restricted `medlive_key_broker` database connection.
- Create a temporary R2 S3 token with **Object Read Only** permission for dry-run. For `--apply`, use a separate temporary token with **Object Read & Write** permission, scoped only to `medlive-private-files-staging`, because the command writes a new ciphertext object and removes that new object if the database transaction fails.
- Use the approved Doctor KMS ARN and region. Never put secrets into the repository, a SAM config file or a shell history file.

From a secured operator workstation:

```bash
cd services/medical-key-broker
npm install

export MEDLIVE_DATA_PROJECT=doctor
export DATABASE_URL="<Doctor medlive_key_broker staging connection URI>"
export MEDLIVE_R2_ENDPOINT="https://<Cloudflare account id>.r2.cloudflarestorage.com"
export MEDLIVE_R2_ACCESS_KEY_ID="<temporary bucket-scoped R2 access key>"
export MEDLIVE_R2_SECRET_ACCESS_KEY="<temporary bucket-scoped R2 secret>"
export MEDLIVE_R2_BUCKET="medlive-private-files-staging"

# Read-only dry-run. No KMS key is used and no records or objects are changed.
npm run migrate:doctor-signatures -- --limit=50

# Apply only after reviewing the dry-run output and confirming the staging KMS key.
export AWS_REGION="ap-northeast-1"
export EXPECTED_KMS_KEY_ARN="<full Doctor staging KMS key ARN>"
npm run migrate:doctor-signatures -- --apply --limit=10

# Continue a later page only when needed, using the last reviewed Doctor UUID.
npm run migrate:doctor-signatures -- --apply --limit=10 --after="<Doctor UUID>"
```

The command reports aggregate counts only. It rechecks each Doctor profile under a database row lock, uploads a new encrypted object with a random versioned path, inserts the envelope, and calls the SQL finalizer inside one database transaction. A changed profile is skipped. A failed transaction triggers deletion of the newly staged ciphertext object, while the original plaintext signature remains untouched. The `--apply` mode requires an explicit flag; never point it at production as part of this PR's staging work.

After migration, run `npm run verify:migrations` against the same Doctor staging database, KMS key and R2 bucket. The verifier validates checksums, KMS unwrap, AES-GCM authentication and image signatures. Do not delete any old plaintext signature object until verification passes, retention/rollback requirements are reviewed, and a separate cleanup operation is approved.

### Legacy Doctor credential-file migration

The Doctor credential-file migrator encrypts legacy PDF/JPEG/PNG credential objects into the private R2 bucket and commits the matching `doctor_credential_file` envelope and profile pointer in one transaction. It has a dry-run default and never deletes the original plaintext object.

The migrator supports legacy R2 keys under `doctors/<doctor-uuid>/credentials/<legacy-folder-uuid>/<filename>` and older private Supabase Storage objects under the owning Doctor UUID namespace in the `doctor-credentials` bucket. The latter source requires an optional temporary Doctor Supabase Storage read credential. Do not place a service-role key in source code or a checked-in config file. Use a dedicated staging project and a secured operator environment, then rotate the temporary key immediately after the migration.

Prerequisites:

- Apply `047_patient_vault_mirror.sql`, `048_live_location_call_logging.sql`, and `057_doctor_medical_encryption_foundation.sql` to the Doctor development project.
- Provision the Doctor staging KMS key and the restricted `medlive_key_broker` database role.
- Use an R2 S3 token scoped only to `medlive-private-files-staging`. Dry-run needs Object Read Only. Apply needs Object Read & Write because it writes the encrypted object and removes the new object if its database transaction fails.
- When migrating objects from the legacy Supabase Storage bucket, provide `DOCTOR_SUPABASE_URL` and a temporary storage-read credential through a secure environment variable store. The credential is not needed for R2-only batches.

From a secured operator workstation:

```bash
cd services/medical-key-broker
npm install

export MEDLIVE_DATA_PROJECT=doctor
export DATABASE_URL="<Doctor medlive_key_broker staging connection URI>"
export MEDLIVE_R2_ENDPOINT="https://<Cloudflare account id>.r2.cloudflarestorage.com"
export MEDLIVE_R2_ACCESS_KEY_ID="<temporary bucket-scoped R2 access key>"
export MEDLIVE_R2_SECRET_ACCESS_KEY="<temporary bucket-scoped R2 secret>"
export MEDLIVE_R2_BUCKET="medlive-private-files-staging"

# Read-only validation.
npm run migrate:doctor-credentials -- --limit=50

# Apply only after reviewing the dry-run and confirming the staging KMS key.
export AWS_REGION="ap-northeast-1"
export EXPECTED_KMS_KEY_ARN="<full Doctor staging KMS key ARN>"
npm run migrate:doctor-credentials -- --apply --limit=10

# For legacy Supabase Storage source objects only, also set these securely.
export DOCTOR_SUPABASE_URL="<Doctor development project URL>"
export DOCTOR_SUPABASE_SERVICE_ROLE_KEY="<temporary staging storage-read key>"
```

The script validates the source file's MIME type and magic bytes, encrypts with a fresh KMS data key, writes to `doctors/<doctor-uuid>/credentials/<credential-uuid>/encrypted.bin`, and commits the envelope with the Doctor database marker. If the destination already exists, it stops instead of overwriting an unknown object. The original plaintext object is retained for verification and rollback. The temporary Supabase key, when used, must be rotated after the staging batch.

### Legacy signed prescription PDF migration

The prescription PDF migrator handles historical signed prescription PDFs stored as plaintext R2 objects under `prescriptions/<prescription-uuid>/<version-uuid>.pdf`. It reads only signed prescription rows, validates the PDF file signature, encrypts with the Doctor KMS key, writes a new versioned ciphertext object, and updates the signed prescription path/checksum in the same database transaction as the envelope registration. The old plaintext PDF remains in R2 for rollback and verification.

Prerequisites:

- Apply `057_doctor_medical_encryption_foundation.sql` to the Doctor development project.
- Provision the Doctor staging KMS key and the restricted `medlive_key_broker` database role.
- Use an R2 S3 token scoped only to `medlive-private-files-staging`. Dry-run requires Object Read Only. Apply requires Object Read & Write.

```bash
cd services/medical-key-broker
export MEDLIVE_DATA_PROJECT=doctor
export DATABASE_URL="<Doctor medlive_key_broker staging connection URI>"
export MEDLIVE_R2_ENDPOINT="https://<Cloudflare account id>.r2.cloudflarestorage.com"
export MEDLIVE_R2_ACCESS_KEY_ID="<temporary bucket-scoped R2 access key>"
export MEDLIVE_R2_SECRET_ACCESS_KEY="<temporary bucket-scoped R2 secret>"
export MEDLIVE_R2_BUCKET="medlive-private-files-staging"

# Dry-run. Reads and validates legacy PDFs without KMS or database writes.
npm run migrate:doctor-prescription-pdfs -- --limit=50

# Apply after reviewing the dry-run and confirming the Doctor staging key.
export AWS_REGION="ap-southeast-1"
export EXPECTED_KMS_KEY_ARN="<full Doctor staging KMS key ARN>"
npm run migrate:doctor-prescription-pdfs -- --apply --limit=10
```

The script updates only signed rows whose PDF path has not changed and whose current `prescription_pdf` envelope is missing. It never deletes the original PDF object.

### Legacy consultation attachment migration

The attachment migrator encrypts old PDF/JPEG/PNG consultation attachments referenced by `consultation_messages`. It supports old R2 paths under `consultations/<consultation-uuid>/attachments/<folder-uuid>/<filename>` and the older private Supabase Storage bucket `consultation-attachments`, where the object key must begin with the owning consultation UUID.

It creates a new object at `consultations/<consultation-uuid>/attachments/<message-uuid>/encrypted.bin`, registers the matching `consultation_attachment` envelope, and changes the message row to the generic `Secure attachment` marker only after the exact current envelope is present. The source attachment remains untouched.

```bash
cd services/medical-key-broker
export MEDLIVE_DATA_PROJECT=doctor
export DATABASE_URL="<Doctor medlive_key_broker staging connection URI>"
export MEDLIVE_R2_ENDPOINT="https://<Cloudflare account id>.r2.cloudflarestorage.com"
export MEDLIVE_R2_ACCESS_KEY_ID="<temporary bucket-scoped R2 access key>"
export MEDLIVE_R2_SECRET_ACCESS_KEY="<temporary bucket-scoped R2 secret>"
export MEDLIVE_R2_BUCKET="medlive-private-files-staging"

# Dry-run R2-only files. Supabase Storage sources also need the optional key below.
npm run migrate:doctor-attachments -- --limit=50

# Apply after reviewing the dry-run.
export AWS_REGION="ap-southeast-1"
export EXPECTED_KMS_KEY_ARN="<full Doctor staging KMS key ARN>"
npm run migrate:doctor-attachments -- --apply --limit=10

# For legacy Supabase Storage objects, set these securely in the operator environment.
export DOCTOR_SUPABASE_URL="<Doctor development project URL>"
export DOCTOR_SUPABASE_SERVICE_ROLE_KEY="<temporary staging Storage read key>"
```

Use Object Read Only for dry-run and a separate Object Read & Write token for apply, both scoped only to `medlive-private-files-staging`. The optional Supabase service-role key is used only to read legacy objects from the Doctor development Storage bucket. Rotate it immediately after the batch. No old attachment objects are deleted by this command.

### Legacy Doctor profile and credential metadata migration

The metadata migrator handles old Doctor private profile fields and credential titles/types. It stores the original JSON in an inline AES-256-GCM envelope and clears the source columns only in the same transaction after verifying the exact current envelope.

```bash
cd services/medical-key-broker
export MEDLIVE_DATA_PROJECT=doctor
export DATABASE_URL="<Doctor medlive_key_broker staging connection URI>"

# Dry-run both categories.
npm run migrate:doctor-metadata -- --limit=100

# Apply both categories using the Doctor staging key.
export AWS_REGION="ap-northeast-1"
export EXPECTED_KMS_KEY_ARN="<full Doctor staging KMS key ARN>"
npm run migrate:doctor-metadata -- --apply --limit=100

# Or process one category at a time.
npm run migrate:doctor-metadata -- --apply --only=doctor_profile --limit=100
npm run migrate:doctor-metadata -- --apply --only=doctor_credential_metadata --limit=100
```

### Legacy Doctor clinical text migration

The clinical-data migrator handles historical SOAP notes, prescriptions, consultation symptoms, transcript segments, transcript summaries and text chat messages. It stores each payload in an inline AES-256-GCM envelope with a fresh Doctor KMS data key and resource-bound AAD. The SQL finalizer replaces the source text with the encrypted marker only after the matching envelope has been inserted and checked in the same transaction.

The migrator does not process binary files. Use the separate attachment and prescription-PDF commands for those. It also refuses to re-encrypt a redaction marker when its original envelope is missing. Those records require manual data-integrity review.

```bash
cd services/medical-key-broker
export MEDLIVE_DATA_PROJECT=doctor
export DATABASE_URL="<Doctor medlive_key_broker staging connection URI>"

# Dry-run all supported clinical text categories. No KMS calls or writes.
npm run migrate:doctor-clinical-data -- --limit=100

# Apply only after reviewing the dry-run and confirming the Doctor staging KMS key.
export AWS_REGION="ap-northeast-1"
export EXPECTED_KMS_KEY_ARN="<full Doctor staging KMS key ARN>"
npm run migrate:doctor-clinical-data -- --apply --limit=25

# Process one resource type at a time.
npm run migrate:doctor-clinical-data -- --apply --only=clinical_note --limit=25
npm run migrate:doctor-clinical-data -- --apply --only=prescription --limit=25
npm run migrate:doctor-clinical-data -- --apply --only=consultation_symptoms --limit=25
npm run migrate:doctor-clinical-data -- --apply --only=transcript_segment --limit=25
npm run migrate:doctor-clinical-data -- --apply --only=transcript_summary --limit=25
npm run migrate:doctor-clinical-data -- --apply --only=consultation_message --limit=25
```

The command locks the exact source row and consultation, verifies the patient relationship, writes the encrypted envelope and invokes the resource-specific SQL finalizer before committing. It reports aggregate counts only. It does not print clinical content or identifiers. Run `npm run verify:migrations` after each staging batch. No plaintext backup cleanup is part of this migration command.

### Legacy Doctor GPS and location migration

> **Client-path limitation:** the current mobile apps do not submit `consultation_location`, `consultation_location_state` or `audio_call_location_state` envelopes. The Doctor app still uses the legacy location-log path, which writes coordinates directly. The commands in this section are migration tools for existing records, not proof that ongoing live location writes are encrypted. Keep the broker authorization scopes disabled until both app writers encrypt and register each location payload before any database write, with regression tests confirming that no plaintext coordinates reach the database.

The location migrator converts precise coordinates and location context from three source tables into inline JSON envelopes: `consultation_location` for history log rows, `consultation_location_state` for consultation request snapshots (including old locality/display-name duplicates), and `audio_call_location_state` for call-start snapshots.

It locks each source row, encrypts the exact payload with a fresh data key and resource-bound AAD, inserts the envelope, and invokes the SQL finalizer in the same transaction. The finalizer clears the source coordinates and locality only after the matching envelope exists. The consultation display name is normalised to the generic value `Patient`. The migrator does not write to the short-lived matching table and does not change current matching behavior.

```bash
cd services/medical-key-broker
export MEDLIVE_DATA_PROJECT=doctor
export DATABASE_URL="<Doctor medlive_key_broker staging connection URI>"

# Dry-run the three resource types.
npm run migrate:doctor-locations -- --limit=500

# Apply with the Doctor staging KMS key.
export AWS_REGION="ap-northeast-1"
export EXPECTED_KMS_KEY_ARN="<full Doctor staging KMS key ARN>"
npm run migrate:doctor-locations -- --apply --limit=500

# A single resource type can be staged or applied independently.
npm run migrate:doctor-locations -- --only=consultation_location --limit=500
npm run migrate:doctor-locations -- --apply --only=consultation_location_state --limit=500
npm run migrate:doctor-locations -- --apply --only=audio_call_location_state --limit=500
```

All three commands print aggregate counts only. They never print medical payloads or patient/Doctor identifiers. Use a secured SQL session to obtain a later UUID cursor when a resource type contains more than one batch; pass it as `--after=<uuid>`. Run `npm run verify:migrations` after each staging batch. Keep the original R2 credential/signature objects until all envelope checksums, KMS unwraps, AES-GCM tags and file signatures pass. No plaintext cleanup is included in these migrators.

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

- Patient profile name, phone, date of birth and locality are encrypted on the Patient device using a separate AES-256-GCM envelope. The profile row is redacted after broker registration. Authenticated users can read their own marker row and update only the non-sensitive language preference; direct profile INSERT/UPDATE is revoked.
- Doctor phone, medical registration number and registration council are encrypted locally under a Doctor-owned profile envelope. Public directory fields remain readable. Direct authenticated writes to the encrypted fields are revoked; the broker redacts them after envelope registration.
- Doctor prescription signature images are encrypted on the Doctor device with a Doctor-owned envelope, stored as private R2 ciphertext, integrity-checked before use, and decrypted only inside the prescription PDF issuance path. Historic plaintext signatures remain migration items until replaced or safely cleared.
- Doctor credential titles and types are encrypted locally under per-credential metadata envelopes. The Doctor database stores marker values only, and authenticated direct inserts are revoked. New credential PDFs/images are encrypted on the Doctor device, uploaded to private R2 as `encrypted.bin`, and decrypted only on the Doctor device after a ciphertext SHA-256 check. Existing legacy credential files remain plaintext until migrated.
- Patient Health Vault file uploads and descriptive metadata are encrypted on the Patient device with separate AES-256-GCM data keys before the file is uploaded to private R2. Patient and assigned Doctor clients unwrap and decrypt both locally after broker authorisation. Patient and Doctor database rows and the cross-project mirror retain only generic metadata markers. New encrypted objects use the generic `encrypted.bin` filename.
- Direct authenticated INSERT/UPDATE on consultation message rows is revoked. Patient/Doctor chat writes pass through the participant-checked Edge Function, which inserts via the service role and enforces the rollout encryption gate.
- Doctor SOAP notes encrypted on the Doctor client. The broker registers the envelope and clears the legacy narrative columns in the same Doctor database transaction. Updated Patient clients receive only the encrypted SOAP shell and decrypt it on the Patient device. Device-side decryption is required for new builds. Older encrypted-note clients receive HTTP 426 unless a temporary server-side compatibility deadline is explicitly configured and still valid.
- CareCore AI prompt and response history encrypted before persistence. The Patient Edge Function creates a marker-only metadata row, encrypts the prompt/response payload with a fresh AES-256-GCM key, registers the wrapped key with the broker, and removes the marker-only row if registration fails. Patient history reads decrypt locally. Legacy CareCore entries remain readable during migration.
- Consultation text messages encrypted on the sending device. The chat Edge Function stores only a marker row, notifications use a generic message preview, and Patient/Doctor chat history decrypts locally. Orphan marker rows without an envelope are omitted.
- Consultation file attachments (PDF, JPEG, PNG) encrypted on the sending device before upload to private R2. Chat history signs the private ciphertext object, verifies the resource-specific envelope and checksum, then decrypts on the Patient or Doctor device. The upload flow removes the R2 object and marker row if finalization or envelope registration fails.
- Live transcript segments and consultation summaries encrypted using per-resource envelopes. The transcript function stores marker-only rows, and Patient/Doctor clients unwrap and decrypt them locally. Transcript summary generation requires the assigned Doctor. The Edge runtime never decrypts encrypted transcript segments for AI summarisation; summary generation is skipped when source segments are encrypted until a separately reviewed processing flow is deployed.
- Prescription diagnosis, medicines, instructions and follow-up dates encrypted on the Doctor device. The broker finalizes the Doctor row to marker-only fields after envelope registration. Patient and Doctor clients decrypt the prescription data locally.
- Prescription PDFs encrypted separately before private R2 storage. The PDF has its own envelope and ciphertext checksum. Patient and Doctor download paths unwrap and decrypt locally after authorisation.
- Admin exact-resource access requests, two-person approval, ten-minute grants, one-time fresh-MFA challenges, audit events, grant revocation, and browser-side decryption of approved structured resources, including Patient profile, Health Vault metadata, CareCore logs, consultation symptoms/messages, SOAP notes, prescriptions, and transcript content.
- Standard Admin Doctor directory, search, detail and consultation views omit private registration/contact fields and credential object paths. Credential metadata and Patient/Doctor private profiles are returned only through the exact-resource two-person approval flow. The standard Doctor dossier export lists credential status only and does not expose private file paths.
- The Admin Medical Records page now has an exact-grant ciphertext-only binary reader for Patient Health Vault files, Doctor credential files, consultation attachments and signed prescription PDFs. The Admin Worker verifies the matching current envelope and ciphertext SHA-256, and retrieves only the encrypted R2 object using a bucket-scoped Object Read Only token. The browser consumes the existing one-time Admin key-unwrapping challenge, rechecks the digest, and decrypts AES-256-GCM locally for a temporary in-page preview. The Worker never receives or returns a plaintext data key or decrypted medical file.

The following remain plaintext or are not fully converted: historic Doctor signature images, historic consultation GPS logs and session snapshots, legacy Doctor credential files, legacy consultation localities, and other legacy database/R2 records that have not been migrated. New consultation rows use the generic display name `Patient`. These historic GPS and signature categories are included in the Doctor migration inventory and keep the verifier in a non-clean state until encrypted or safely cleared. New requests use precise GPS only in the service-role-only PostGIS matching table, which has a 30-minute expiry and is deleted after a successful doctor match. New audio-call location events retain only role, event stage and timestamp. The exact matching point remains plaintext while matching runs, so this is short-lived minimisation, not application-level encryption. Admin exact-resource review supports Doctor private profile and credential metadata. Admin binary medical-file viewing is implemented for approved Patient Health Vault files, Doctor credential files, consultation attachments and signed prescription PDFs. The Admin Worker returns ciphertext only; the browser obtains the one-time key directly from the broker, checks the ciphertext digest and decrypts locally. This capability remains unavailable until the staging broker, Supabase migrations and bucket-scoped Object Read Only R2 Worker secrets are configured and end-to-end tested. Legacy index aliases remain disabled. Existing plaintext database rows and legacy R2 objects remain in the migration backlog.

No KMS key, AWS Lambda, Secrets Manager value or database broker-role password has been provisioned. Production-preparation SQL has been applied directly to the existing Patient, Doctor and Admin projects and verified. No development branches were created. No production Cloudflare Worker secret or R2 setting has been changed. Existing plaintext database rows and legacy R2 objects have not been migrated, every encryption marker remains false, and no enforcement flag has been enabled. Doctor-side Patient Health Vault mirror counts are not proof that the Patient project retains the matching envelope. Require the Patient project's 058 status report to be green alongside the Doctor 062 mirror report. Neither report substitutes for a per-record checksum, decrypt, and schema-validation job.

New encrypted flows require the independently deployed key broker and corresponding Supabase migrations. Legacy files, notes, CareCore entries, Patient profiles, Doctor profiles and location history remain migration items until the Patient and Doctor dry-run/apply commands and the per-record verifier both pass. The Admin binary viewer requires the Admin Worker R2 secrets to be configured with a bucket-scoped Object Read Only token before it can be used. Do not merge or deploy this draft until AWS production KMS/broker infrastructure is provisioned, the production broker preflight and restricted database logins pass, compatible apps and Edge Functions are deployed, legacy medical data is migrated and cryptographically verified, and Patient/Doctor/Admin end-to-end access tests pass.

This architecture protects a database or R2 data dump when the separate AWS security account and broker remain secure. It does not protect plaintext while a device or authorised server process is actively using it, and it is not full end-to-end encryption against compromise of the client runtime or the key-broker IAM/KMS boundary. Patient-held recipient keys and signed doctor-sharing grants remain a stronger future boundary.
