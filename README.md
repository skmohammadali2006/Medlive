# Medlive

Medlive is an India-first healthcare platform with two separate mobile applications.

- **Medlive**: patient app for doctor discovery, consultation requests, consultation chat, private health records and prescriptions.
- **Medlive Care**: doctor app for onboarding, verification status, availability, assigned requests, clinical notes, prescriptions and earnings.

The admin panel is a later phase. The two apps use Rust and Dioxus and share the Medlive design-system crate.

## Product rules

- Consultations are audio only. Video calling and camera-based calling are explicitly excluded.
- In-call chat remains separate from the audio stream.
- Standard consultation price: ₹200. Doctor gross entitlement: ₹190. Platform fee: ₹10.
- Standard consultations use a ₹200 UPI QR. The patient submits the UTR and a Medlive operator verifies the actual credit before doctor matching starts.
- Emergency requests are not blocked by standard upfront payment. The ₹200 charge is deferred until after care and can then be settled by UPI.
- Only verified doctors can go online or receive new assignments.
- Doctor earnings use the ₹190 gross entitlement and ₹10 platform fee split for a ₹200 standard consultation.
- Doctor withdrawals support UPI ID or offline bank details. Payouts are manually executed and reconciled by the Medlive payout operator.

## Architecture

- Rust application logic and typed Supabase client.
- Dioxus 0.7.4 UI for Android, iOS and web builds.
- Two Supabase projects. Medlive patient Auth/database and Medlive Doctor Auth/database.
- PostGIS for doctor service areas, distance matching, working hours and capacity constraints.
- Cloudflare R2 for new medical documents, doctor credentials, consultation attachments and generated prescription PDFs.
- Supabase Edge Functions authorize access and issue five-minute signed R2 URLs.
- Audio-only WebRTC in the Dioxus WebView, using an authenticated signalling broker and Cloudflare TURN credentials.
- Shared Astryx-inspired Rust components, semantic tokens, themes, animations and reduced-motion rules.

## Medical encryption rollout boundaries

The Patient Health Vault binary finalizer is included in `057_patient_medical_encryption_foundation.sql`. It validates the Patient-owned envelope path, ciphertext SHA-256 and MIME type, then sets the record's `storage_path` and `file_encrypted` values in the same database transaction as envelope registration. The additive `066` runtime hotfix adds column-limited Admin envelope reads, stricter metadata shape checks and profile/record envelope cleanup. Migration `068_patient_medical_encryption_finalizer_hardening.sql` re-applies the hardened finalizer for existing databases whose installed `066` revision predates the explicit Health Vault binary and CareCore branches. Fresh installs receive the finalizer through `057`; databases already running the hardened `066` finalizer do not need `068`.

Precise consultation location encryption is not yet a live mobile-app write path. The current apps still use the existing location logging call and do not submit `consultation_location`, `consultation_location_state` or `audio_call_location_state` encrypted scopes. The production-preparation Doctor foundation (`057a`) includes app-facing authorization branches for these scopes. The original `057` foundation already denies the precise-location scopes and does not contain those app-facing branches. Migration `069_doctor_medical_location_authorizer_gate.sql` replaces the authorizer and disables the `057a` branches until both mobile writers are updated and verified together. The SQL finalizers remain available for controlled migration work. Do not describe live location writes as encrypted or enable enforcement for those fields before that work is complete.

Apply `069_doctor_medical_location_authorizer_gate.sql` to every Doctor database prepared with `057a_doctor_medical_encryption_production_foundation.sql`. A database prepared with the original `057_doctor_medical_encryption_foundation.sql` already denies these precise-location scopes, so applying `069` there is harmless but unnecessary. The migration is a complete replacement of the Doctor authorization function and can be applied directly after `057a`; `067_doctor_medical_encryption_runtime_hotfix.sql` is not a prerequisite. It updates only the authorization function. It does not encrypt or delete existing GPS history.

The Patient row and envelope are authoritative. Updating the Doctor Health Vault mirror is best-effort after the Patient commit; a Doctor-project outage or mirror mismatch must not fail a valid Patient upload. The mirror may temporarily lag and is not proof that the Patient project's source envelope still exists. The Doctor migration report labels its mirror rows with `requires_patient_signoff`. Operators must independently run the Patient project's `058_patient_medical_encryption_migration_status.sql` and verify the Patient-side counts before declaring Health Vault migration complete.

Meta Astryx is a design reference, not a direct React component dependency. Its documented React/StyleX components are adapted into Rust/Dioxus components and CSS tokens.

## Repository map

- `apps/medlive`: patient app.
- `apps/medlive-care`: doctor app.
- `crates/medlive-design-system`: shared UI components, tokens, CSS and motion.
- `crates/medlive-supabase`: typed Auth, database, R2 broker, consultation and call APIs.
- `crates/medlive-location`: native Android/iOS one-shot location permission and GPS bridge.
- `crates/medlive-audio`: shared audio-only WebRTC client and Dioxus event bridge.
- `supabase/sql`: database schema and security migrations.
- `supabase/functions`: authenticated cross-project brokers.
- `docs/app-feature-matrix.md`: current implementation tracker.
- `docs/storage-and-calls-setup.md`: R2, TURN, deployment and device-test setup.
- `docs/upi-and-doctor-payouts-setup.md`: UPI QR, UTR verification, migrations, admin review and doctor payout operations.
- `supabase/sql/024_atomic_doctor_offer_response.sql`: records each 10-second doctor offer accept/decline atomically with request state.
- `docs/android-apk-testing-termux.md`: build both Android APKs from a Linux host controlled by Termux, install them on a test phone and run the device QA checklist.

## Configuration

Copy `.env.example` to `.env` in the repository root. The apps use only publishable Supabase keys. Never put Supabase service-role keys, Cloudflare R2 keys or TURN API tokens in an app, an `.env` compiled into a client, or Git.

The Doctor Supabase Edge Functions require server-side secrets for Cloudflare R2 and TURN. See [storage and calls setup](docs/storage-and-calls-setup.md).

## Build and test

Install the pinned Rust toolchain and Dioxus CLI 0.7.4, then run from the repository root:

```bash
cargo fmt --all --check
cargo check --workspace
cargo test --workspace
```

Build Android APK bundles explicitly from each app directory, with the Android SDK/NDK and Rust Android target installed:

```bash
cd apps/medlive
dx bundle --android --release --package-types apk --target aarch64-linux-android

cd ../medlive-care
dx bundle --android --release --package-types apk --target aarch64-linux-android
```

See [Android APK build and testing](docs/android-apk-testing-termux.md) for the Termux-to-Linux workflow, APK signing, installation and the full two-app QA checklist. Direct Dioxus bundling inside Termux is experimental; use a Linux build host for reliable APK builds. Android signing, secure session storage and physical-device QA remain release tasks.

## Current release boundary

The branch includes patient/doctor authentication and profiles, verified doctor discovery, PostGIS location matching, R2 file brokering, consultation chat, prescription PDF generation, support requests, shared informational pages and an audio-only WebRTC signalling/client path.

The patient app now includes English, Hindi and Bengali language selection and persistent preference storage. Standard consultation UPI QR checkout, UTR submission, manual payment review, ten-second doctor offer rotation, prescription refresh/details and patient matching retry are implemented in this branch. Doctor UPI/bank withdrawal requests and manual payout reconciliation are also implemented. These changes still require the corresponding SQL migrations, Edge Function deployment, server secrets and live end-to-end testing. Remaining work includes automatic payment verification and automatic payouts through a provider, FCM notifications, secure session persistence, password-recovery deep-link completion, malware scanning, doctor history/allergy context, AI clinical scribe, legally validated e-signature, account export/deletion and the admin panel. Privacy Policy and Terms pages are explicitly pre-release drafts and require legal review.

See the complete [patient and doctor feature matrix](docs/app-feature-matrix.md). This repository branch is not yet a production-ready telehealth release.
