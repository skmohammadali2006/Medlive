# Medlive onboarding and authentication

## Included in this milestone

- Patient welcome screen.
- Email/password registration.
- Email/password sign-in.
- Email-confirmation pending state.
- Password-reset email request.
- First-time patient profile completion.
- Patient profile read and edit.
- Local sign-out and Supabase session revocation request.
- Input validation and phone normalization.
- Immutable Terms and Privacy consent-event inserts.
- Supabase Auth and PostgREST requests through the typed Rust client in `crates/medlive-supabase`.

## Supabase project configuration

A dedicated Supabase project named Medlive was not found in the connected project list during this implementation. Do not use credentials from another application.

1. Create or select the dedicated Medlive Supabase project.
2. Open Settings / API Keys and copy the project URL and **publishable key**.
3. Copy `.env.example` to `.env` at the repository root.
4. Set:
   - `MEDLIVE_SUPABASE_URL`
   - `MEDLIVE_SUPABASE_PUBLISHABLE_KEY`
5. Rebuild the app so the build script can expose those public configuration values to the Rust application.

The mobile app must use only a publishable key. Never put a Supabase secret key or service-role key in `.env` for this app, in Rust source, or in a mobile build.

## Database setup

Open the SQL editor in the dedicated Medlive project and run:

`supabase/sql/001_patient_auth_profile.sql`

This creates two tables:

- `patient_profiles`: one row per authenticated patient, keyed by the immutable Auth user UUID.
- `patient_consent_events`: append-only Terms and Privacy acceptance evidence with policy version and server timestamp.

Both tables have RLS enabled. A patient can read and modify only their own profile. A patient can read and append only their own consent events. Consent rows have no client UPDATE or DELETE grant. No role or permission is stored in editable user metadata.

After applying the SQL, verify that both tables are visible in the Data API and run the Supabase Security Advisor. If your project's Data API settings do not automatically expose new tables, explicitly expose/grant the tables while retaining the RLS policies.

## Authentication settings

- Enable email/password authentication.
- Keep email confirmation enabled for the pilot.
- Configure a working SMTP provider before public registration. Supabase's default email delivery is not a production mail service.
- Set the Site URL and allowed redirect URLs for Medlive.
- Configure the app's email-confirmation and password-recovery deep-link scheme before claiming that email links return to the app.

The app requests password recovery using Supabase Auth's `/auth/v1/recover` endpoint. The email is sent by Supabase; the in-app recovery-link callback and final password-change screen are a separate follow-up and are not yet implemented.

## Session security limitation

This milestone keeps the current access and refresh tokens in application memory only. It refreshes an expiring access token before profile API operations. It deliberately does not write tokens to plain preferences, browser local storage, or an unencrypted file.

The app therefore requires the patient to sign in again after a full app restart. Before production, implement and verify a platform-backed session vault using Android Keystore and iOS Keychain through minimal native adapters, then test refresh-token rotation, logout, app restart, device loss and session revocation.

## Phone number limitation

The phone number is collected as contact information and normalized to E.164-style form. It is **not verified** by SMS in this milestone. Do not treat it as a verified identity or use it for password recovery until a separate phone OTP flow is implemented.

## Consent and legal documents

The UI currently records draft policy identifiers:

- `medlive-terms-draft-v1`
- `medlive-privacy-draft-v1`

These are development identifiers, not approved legal documents. Replace them with reviewed policy versions and add accessible policy text/URLs before production. Consent records are written only after the user has an authenticated session. If email confirmation is pending and the user returns later on a new app session, the profile-completion flow asks for acceptance again before recording the events.

## Validation

Run locally after configuration:

```bash
cargo fmt --all
cargo check -p medlive
cargo test -p medlive
cargo test -p medlive-supabase
```

A successful UI build is not proof that the Supabase project is configured. Test registration with email confirmation, email confirmation, wrong passwords, expired tokens, network loss, duplicate registrations, RLS isolation between two test patients, profile upsert and logout.
