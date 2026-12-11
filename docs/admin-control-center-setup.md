# Medlive Admin Control Center — Setup & Deployment Guide

The **Medlive Admin Control Center** sits behind **Cloudflare Access (Zero-Trust + Passkeys/MFA)** and uses a dedicated **Cloudflare Worker Authorization API** (`services/medlive-admin-api`) backed by an isolated **Admin Control Plane Supabase project** (`supabase/admin-sql/`). Mobile apps (`medlive` & `medlive-care`) never hold or receive admin credentials.

---

## 1. Admin Control Plane Supabase Setup (3rd Project)

1. Create a new Supabase project dedicated strictly to platform governance (separate from Patient `psfbuzkgbvusqmiogrmt` and Doctor `tmnweivuerlpjypoddsd`).
2. Open the **SQL Editor** in the new Admin Supabase project and run these files in order:
   - `supabase/admin-sql/001_admin_control_plane.sql` (schema, two-person no-self-approve constraint, append-only audit log trigger, strict RLS revoking `anon` & `authenticated`).
   - `supabase/admin-sql/002_admin_seed_roles_and_config.sql` (all 11 roles, 34 permissions, default matrix, initial versioned remote configs, Walk&Earn v1 rules, and CareCore AI v1 prompt).
   - `supabase/admin-sql/003_admin_auth_security_hardening.sql` (Admin Auth and session hardening).
   - `supabase/admin-sql/004_admin_atomic_config_activation.sql` (transaction-locked configuration version publish and rollback RPCs. Required by the updated Admin API Worker before configuration changes or rollbacks can run).
3. Bootstrap the first `owner_root` administrator row (replacing `<OWNER_EMAIL>` and `<OWNER_NAME>`):

```sql
insert into public.admin_users (email, full_name, role_key, status, passkey_enrolled, mfa_enforced)
values ('<OWNER_EMAIL>', '<OWNER_NAME>', 'owner_root', 'active', true, true);
```

---

## 1A. Doctor Supabase hardening migrations required by current workflows

Apply these migrations to the dedicated **Medlive Doctor Supabase project**, after the existing migrations through `050_doctor_consultation_admin_finance_hardening.sql`, in numeric order:

- `051_public_config_and_declined_refund_guard.sql` removes targeted notifications from anonymously readable remote configuration and expires stale declined prepaid consultations so the existing idempotent refund trigger can return the exact debit.
- `052_community_qa_view_rate_limit.sql` changes Community Q&A view counting to authenticated, once-per-user-per-question-per-day increments.
- `053_filter_deactivated_doctors_from_search.sql` excludes deactivated doctor accounts from nearby patient search.

These migrations are source files in the repository. A GitHub commit does not apply them to the hosted Supabase project. Run them in the Doctor project's SQL Editor, inspect the results, and verify the affected RPCs before deploying the updated Worker or mobile apps.

## 2. Cloudflare Access & Passkey Policy

1. In Cloudflare Zero Trust -> **Access** -> **Applications**, add a Self-hosted / SaaS application for the admin dashboard origin (e.g. `https://admin.medlive.in`).
2. Create an **Allow** policy restricted explicitly to approved Medlive corporate emails / Access groups (no open or public self-registration).
3. Under **Authentication / Device Policies**, enforce:
   - **WebAuthn / FIDO2 Passkey** or hardware-backed MFA
   - Session duration: short (e.g. `1h`–`4h`, while high-risk API actions additionally enforce fresh MFA age `<= 15m` via token claims).
4. Record your **Team Domain** (`<team>.cloudflareaccess.com`) and Application **AUD tag**.

---

## 3. Worker API Deployment (`services/medlive-admin-api`)

1. Configure non-secret variables in `services/medlive-admin-api/wrangler.toml` (`ENVIRONMENT = "production"`, `ALLOW_DEV_ACCESS_BYPASS = "false"`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `ALLOWED_ADMIN_ORIGINS`).
2. Attach Cloudflare Secrets cleanly via `wrangler secret put`:
   - `ADMIN_SUPABASE_URL` & `ADMIN_SUPABASE_SERVICE_ROLE_KEY`
   - `PATIENT_SUPABASE_URL` & `PATIENT_SUPABASE_SERVICE_ROLE_KEY`
   - `DOCTOR_SUPABASE_URL` & `DOCTOR_SUPABASE_SERVICE_ROLE_KEY`
3. Deploy the Worker:

```bash
pnpm --filter @medlive/admin-api deploy
```

---

## 4. Admin Web UI (`apps/medlive-admin`)

1. Build the production static bundle (`apps/medlive-admin/dist`):

```bash
VITE_ADMIN_API_BASE_URL=https://admin-api.medlive.in pnpm --filter @medlive/admin-web build
```

2. Deploy `apps/medlive-admin/dist` to Cloudflare Pages behind the same Cloudflare Access Zero-Trust gate.


---

## 5. Mandatory Staff Login Policy (Email + Password + Biometric MFA)

The production admin sign-in uses two separate controls:

1. The Medlive Admin sign-in form verifies the staff member's email and password against the dedicated Admin Supabase Auth project.
2. Cloudflare Access protects the admin origin and requires its **biometrics-only** independent MFA method. The production Worker validates the signed Cloudflare Access JWT before it serves any administrator API data.

The Cloudflare Access application and its reusable Allow policy must both have:

- Allowed authenticators: **Biometrics only**
- MFA disabled: **Off**
- Admin application session: **15 minutes**
- MFA session duration: **0 minutes**, so the independent biometric challenge is not kept alive as a long reusable MFA session.
- Policy decision: **Allow**
- Policy Include list: exact approved email addresses only.

Do not re-enable TOTP or security-key alternatives for the Medlive admin application. Do not create an Everyone rule or public bypass policy.

### One-time Supabase Auth configuration

In the dedicated **Medlive Admin Supabase** project:

1. Open **Authentication → URL Configuration**.
2. Set the Site URL to https://admin.medlive.tech.
3. Add https://admin.medlive.tech/** to Redirect URLs. Keep the redirect allow-list narrow. Do not add a wildcard for every domain.
4. Open **Authentication → Providers → Email** and ensure email invitations are enabled.
5. Configure a production SMTP provider and sender identity. Do not rely on the default test mailer for real staff onboarding.
6. In the Email provider's password settings, set the minimum password length to at least 12 characters and require mixed character classes (uppercase, lowercase, numbers and symbols). The invitation form also rejects passwords shorter than 12 characters.
7. **Leaked Password Protection is not available on the current Free plan.** The Admin Supabase organization is confirmed as Free. This HaveIBeenPwned check is a Pro-plan-and-above feature, so the existing Auth linter warning will remain unless the organization upgrades. Do not treat this warning as evidence that a password has already leaked. The 12-character minimum and character-class requirement are the available Free-plan mitigations.

Supabase Auth invitation emails use a one-time, verified link and then allow the invited user to create their own password. The redirect URL must be on the project's allow-list or Supabase can use the configured Site URL instead.

### Add a staff member

Use **Medlive Admin → Security, RBAC & Two-Person Approvals → Team Directory & Invitations**.

1. Before sending the invite, open **Cloudflare Zero Trust → Access → Applications → admin → Invited Medlive Admins Only**.
2. Add the staff member's exact work email to that policy's Include list. Do not replace the existing owner emails, and do not use an email-domain-wide rule unless the whole domain is approved.
3. Return to Medlive Admin. Enter the staff member's name and the same email address.
4. Select the least-privileged role that covers the actual work. Do not give someone owner_root.
5. Click **Send Admin Invitation**. The Worker creates the invited staff directory record and sends the Supabase Auth invitation email. The one-time Medlive invitation token is never returned to the browser.
6. The staff member opens the invitation email on the device they will use for work. They complete the Cloudflare Access sign-in and biometric challenge. They then create and confirm a password of at least 12 characters in the Medlive invitation screen.
7. After the invitation is accepted, the staff account becomes active. On the next sign-in, the staff member must enter their Medlive email and password and complete the Cloudflare biometric challenge.
8. Verify the account in Team Directory. Check that Status is active and Passkey/MFA is Enrolled.
9. Ask the staff member to sign out and sign in again once, then confirm they can open only the modules granted to their selected role.

### Role selection guide

Choose a role, not a collection of unrelated permissions, for normal staff onboarding.

| Role | Typical work | Access principle |
| --- | --- | --- |
| patient_support | Patient queries and support cases | Patient support only, no finance payout or system controls |
| doctor_ops | Doctor onboarding, verification and availability operations | Doctor operations only |
| operations_admin | Consultation and day-to-day operational queues | Operational workflows, no root/security governance |
| moderator | Reports, moderation and platform safety queues | Moderation workflows only |
| analyst | Reporting and trend analysis | Read-only / redacted analytics |
| finance_admin | Wallet, payment, payout and finance administration | Privileged. Only the Owner / Root Admin can invite this role |
| clinical_admin | Clinical governance and clinical workflow oversight | Privileged. Only the Owner / Root Admin can invite this role |
| ai_admin | CareCore AI configuration and AI safety governance | Privileged. Only the Owner / Root Admin can invite this role |
| infra_admin | Infrastructure and deployment operations | Privileged. Only the Owner / Root Admin can invite this role |
| security_admin | Staff access governance, role control and approvals | Privileged. Only the Owner / Root Admin can invite this role |
| owner_root | Full system ownership | Reserved for the original system owner. Do not assign to staff |

The live ROLE_PERMISSION_MATRIX is the source of truth for the exact permission list. The role names above are a workflow guide, not a substitute for reviewing that matrix. High-risk role changes and temporary permission overrides go through the existing two-person approval process. The requester cannot approve their own request.

### Sessions, lost devices and offboarding

- Use **Security → Sessions & Role Matrix → Remove Device** to revoke one device/browser session.
- Use **Team Directory → Revoke Sessions** to revoke all sessions for one staff account. The staff member must sign in again with their password and biometric challenge.
- For a staff member who leaves the organisation, also remove their email from the Cloudflare Access Include list. That blocks a new Access session. Then suspend/revoke the Medlive admin account through the approved governance process.
- Browser authentication tokens are held in tab-scoped session storage, not persistent local storage. A new browser session requires a fresh sign-in. Refreshing the current tab does not discard a valid session.

### Infrastructure health interpretation

- The Admin, Patient and Doctor database cards perform live REST connectivity checks and show measured latency.
- The Admin Auth card performs a live Supabase Auth Admin API check.
- The Cloudflare Access card reflects successful verification of the signed Access assertion on the current request. Biometric-only enforcement is configured at both the Access application and its reusable policy.
- R2 currently has no bucket binding or R2 credentials on the Worker. It must show **Not configured**, not Healthy. After R2 credentials and a bucket binding are provisioned, add a read-only bucket probe before treating storage as Healthy.
- Supabase may report the 19 admin tables with RLS enabled and no user policies. This is intentional: the admin tables are private and accessed through the Worker using its server-side service-role secret. Never add broad anon or authenticated policies to clear that informational lint finding.
