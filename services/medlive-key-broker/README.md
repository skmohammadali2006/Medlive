# Medlive independent key broker

This service is designed to run in a separate AWS security account. It is not a Cloudflare Worker and must not share the Cloudflare Worker service-role secrets.

## What it does

- Issues a unique 256-bit data-encryption key through AWS KMS GenerateDataKey.
- Wraps the DEK under a project-specific AWS KMS key.
- Verifies the user's Supabase Auth session before key operations.
- Checks resource-level authorization against the Patient or Doctor project before issuing or unwrapping a key.
- Requires an executed, two-person Admin medical-access grant before an administrator can unwrap one exact record key.
- Stores wrapped DEKs, AES-GCM nonces and ciphertext metadata in the staged Supabase envelope tables.
- Writes append-only data-access audit events without logging medical content or key material.

The service does not store plaintext patient content. The app encrypts and decrypts content locally with the returned DEK. The API returns the DEK only to the authenticated client over TLS.

## Important trust boundary

This design protects stored data against a database or object-store dump when the AWS KMS account and broker remain secure. It does not provide end-to-end protection against compromise of a device while the app has plaintext open, or compromise of the key-broker runtime, its IAM role, or its KMS administrators.

The Admin database grant check is a second control, not a substitute for hardware-backed patient/doctor key sharing. A complete compromise of the Supabase project control plane could tamper with database-side authorization logic. For protection against that threat, production should add device-held recipient keys and patient-signed sharing grants before claiming full end-to-end encryption.

## Supabase database role provisioning

Apply the Patient, Doctor and Admin SQL files first:

- `supabase/sql/057_patient_medical_encryption_foundation.sql` to Patient.
- `supabase/sql/057_doctor_medical_encryption_foundation.sql` to Doctor.
- `supabase/admin-sql/006_admin_medical_break_glass.sql` to Admin Control Plane.

Each migration creates a restricted `NOLOGIN` role named `medlive_key_broker`. Create a database password for that role using a secure SQL session, then enable login:

```sql
alter role medlive_key_broker login password '<GENERATE_A_LONG_RANDOM_PASSWORD>';
```

Do this separately in each project. Do not put the password in the repository, GitHub Actions, Cloudflare Worker variables or mobile app. Store a dedicated Postgres connection string for each project in AWS Secrets Manager. The connection user must be `medlive_key_broker`, not `postgres`, `service_role`, or another elevated account.

The role is limited to envelope metadata, append-only audit inserts and the relevant authorization functions. It cannot read the existing clinical tables directly. Verify the connection and effective grants before deploying the Lambda.

## AWS security-account setup

1. Use an AWS account reserved for security services. Do not deploy this key broker into the account that runs public-facing Medlive application workloads.
2. Create three customer-managed symmetric KMS keys, one each for Patient, Doctor and Admin. Use key policies that allow the Lambda execution role to call only `kms:GenerateDataKey` and `kms:Decrypt`. Keep key administration separate from application administration.
3. Enable KMS key rotation. Configure CloudTrail management-event logging and alerts for unusual decrypt activity, key-policy changes and key disablement.
4. Add three Secrets Manager secrets. Each secret contains JSON with a `connectionString` property pointing to the restricted `medlive_key_broker` Postgres login for that project.
5. Deploy the SAM template with the three KMS key ARNs, three database secret ARNs, the three Supabase URLs and publishable keys, and the allowed origins.
6. Add a WAF/rate limit and an alert for anomalous key generation/decryption. Restrict network egress and API access to the required destinations where practical.

## Build and deploy

From this directory:

```bash
npm ci
npm run typecheck
npm test
npm run build
sam build
sam deploy --guided
```

Store the resulting API URL as `MEDLIVE_KEY_BROKER_URL` in the application build configuration. Do not add any KMS key ARN with administrative permissions or database credential to the mobile build.

## API contract

All POST routes require `Authorization: Bearer <Supabase access token>`.

Example scope:

```json
{
  "project": "patient",
  "actor_project": "patient",
  "actor_role": "patient",
  "resource_type": "patient_health_record",
  "resource_id": "11111111-1111-4111-8111-111111111111",
  "patient_id": "22222222-2222-4222-8222-222222222222",
  "consultation_id": null,
  "purpose": "Patient uploaded a lab report to Health Vault"
}
```

Routes:

- `POST /v1/data-keys/generate` returns one plaintext DEK to the authorised client and its KMS-wrapped form.
- `POST /v1/envelopes/register` validates the wrapped DEK against KMS, then stores the wrapped key, nonce and ciphertext pointer or inline ciphertext.
- `POST /v1/data-keys/decrypt` loads the current envelope, rechecks the resource grant, unwraps the DEK through KMS, and returns the key and ciphertext metadata.

For the AES-GCM content cipher, use `AES-256-GCM`, a fresh 12-byte nonce for every encryption, and the returned `aad_b64` as additional authenticated data. Never reuse a nonce with the same DEK.

## Current migration status

The SQL and broker service are staged. Existing Patient/Doctor clinical tables and existing R2 objects still contain legacy plaintext/original bytes until the app and edge-function integrations are completed and verified. Do not disable legacy reads or deploy a destructive migration until:

- the app encrypts new records before upload or database writes;
- the app decrypts authorised records locally;
- doctor access, patient access and admin break-glass tests pass;
- a migration job encrypts existing data and verifies every migrated record;
- backups and key recovery have been tested.
