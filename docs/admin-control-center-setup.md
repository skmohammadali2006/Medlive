# Medlive Admin Control Center — Setup & Deployment Guide

The **Medlive Admin Control Center** sits behind **Cloudflare Access (Zero-Trust + Passkeys/MFA)** and uses a dedicated **Cloudflare Worker Authorization API** (`services/medlive-admin-api`) backed by an isolated **Admin Control Plane Supabase project** (`supabase/admin-sql/`). Mobile apps (`medlive` & `medlive-care`) never hold or receive admin credentials.

---

## 1. Admin Control Plane Supabase Setup (3rd Project)

1. Create a new Supabase project dedicated strictly to platform governance (separate from Patient `psfbuzkgbvusqmiogrmt` and Doctor `tmnweivuerlpjypoddsd`).
2. Open the **SQL Editor** in the new Admin Supabase project and run:
   - `supabase/admin-sql/001_admin_control_plane.sql` (schema, two-person no-self-approve constraint, append-only audit log trigger, strict RLS revoking `anon` & `authenticated`).
   - `supabase/admin-sql/002_admin_seed_roles_and_config.sql` (all 11 roles, 34 permissions, default matrix, initial versioned remote configs, Walk&Earn v1 rules, and CareCore AI v1 prompt).
3. Bootstrap the first `owner_root` administrator row (replacing `<OWNER_EMAIL>` and `<OWNER_NAME>`):

```sql
insert into public.admin_users (email, full_name, role_key, status, passkey_enrolled, mfa_enforced)
values ('<OWNER_EMAIL>', '<OWNER_NAME>', 'owner_root', 'active', true, true);
```

---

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
