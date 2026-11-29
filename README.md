# Medlive

Medlive is an India-first healthcare platform with two separate mobile applications.

- **Medlive**: patient app for doctor discovery, consultation requests, consultation chat, private health records and prescriptions.
- **Medlive Care**: doctor app for onboarding, verification status, availability, assigned requests, clinical notes, prescriptions and earnings.

The admin panel is a later phase. The two apps use Rust and Dioxus and share the Medlive design-system crate.

## Product rules

- Consultations are audio only. Video calling and camera-based calling are explicitly excluded.
- In-call chat remains separate from the audio stream.
- Standard consultation price: ₹200. Doctor gross entitlement: ₹190. Platform fee: ₹10.
- Standard requests remain payment-pending until a payment provider is integrated and verified.
- Emergency requests are not blocked by standard upfront payment.
- Only verified doctors can go online or receive new assignments.

## Architecture

- Rust application logic and typed Supabase client.
- Dioxus 0.7.4 UI for Android, iOS and web builds.
- Two Supabase projects. Medlive patient Auth/database and Medlive Doctor Auth/database.
- PostGIS for doctor service areas, distance matching, working hours and capacity constraints.
- Cloudflare R2 for new medical documents, doctor credentials, consultation attachments and generated prescription PDFs.
- Supabase Edge Functions authorize access and issue five-minute signed R2 URLs.
- Audio-only WebRTC in the Dioxus WebView, using an authenticated signalling broker and Cloudflare TURN credentials.
- Shared Astryx-inspired Rust components, semantic tokens, themes, animations and reduced-motion rules.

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

Build mobile targets explicitly from each app directory:

```bash
cd apps/medlive
dx build --platform android --release
dx build --platform ios --release
```

Repeat from `apps/medlive-care` for the doctor app. Android/iOS signing, provisioning, secure-session storage and physical-device QA remain release tasks.

## Current release boundary

The branch includes patient/doctor authentication and profiles, verified doctor discovery, PostGIS location matching, R2 file brokering, consultation chat, prescription PDF generation, support requests, shared informational pages and an audio-only WebRTC signalling/client path.

The following must still be completed or verified before production: Cloudflare R2 and TURN secrets, two-account Android/iOS call tests, payment checkout and reconciliation, FCM notifications, secure session persistence, password recovery deep-link completion, malware scanning, doctor history/allergy context, AI clinical scribe, legal e-signature, account export/deletion and the admin panel. Privacy Policy and Terms pages are explicitly pre-release drafts and require legal review.

See the complete [patient and doctor feature matrix](docs/app-feature-matrix.md). This repository branch is not yet a production-ready telehealth release.
