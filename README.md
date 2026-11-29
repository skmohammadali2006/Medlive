# Medlive

Medlive is an India-first healthcare platform with two cross-platform mobile applications:

- **Medlive** — patient application for emergency coordination, doctor discovery, audio consultation, secure in-call chat and photo sharing, prescriptions, health records, and wellness features.
- **Medlive Care** — doctor application for verified clinician onboarding, availability, consultation handling, audio calls, in-call chat, AI-assisted clinical documentation, prescriptions, and earnings.

The web administration panel is a later phase. It will connect to the same backend after the two mobile applications and their core workflows have been implemented and integrated.

## Product scope

### Applications
1. Medlive (Android and iOS)
2. Medlive Care (Android and iOS)
3. Web administration panel (later phase)

### Consultation model
- **Audio calls only.** Video calling and camera-based video-call controls are deliberately out of scope.
- Each consultation has an authenticated audio session.
- A separate in-call chat supports text messages and patient photo/document attachments.
- Call state and chat state are persisted independently.
- A doctor reviews all AI-generated clinical documentation and signs every prescription.

### Initial commercial rules
- Standard paid consultation price: ₹200.
- Doctor gross entitlement: ₹190.
- Platform gross commission: ₹10.
- The backend is authoritative for payment verification, allocation, refunds, and settlement records.
- Emergency escalation must never be blocked behind the standard consultation payment flow.

## Technology direction

- Rust application and domain logic.
- Dioxus 0.7.4 for Android, iOS, and web UI.
- Axum and Tokio for the later backend integration.
- SQLx and Supabase PostgreSQL/PostGIS for persistence and geospatial matching.
- Firebase Cloud Messaging for push notifications.
- WebRTC audio media, authenticated WebSocket signalling, and TURN fallback.
- Supabase Storage for private, authorised chat attachments and medical documents.

Native operating-system integrations will be kept minimal and limited to capabilities such as audio permissions, photo/document picker, push registration, secure storage, and platform build configuration. Business logic remains in Rust.

## Design system

The interface is implemented in Rust/Dioxus using a shared Medlive design-system crate.

The design layer is an **Astryx-inspired translation**, not a direct dependency on Astryx React components. Meta Astryx currently documents React 19+ and StyleX for its primary component library. Its Apple-native work is SwiftUI-specific, and does not provide a matching Android native component package. We therefore translate the relevant public design foundations into reusable Rust components and shared tokens so the Android and iOS experiences remain consistent.

Reference: https://github.com/meta/astryx

Design principles to carry across:
- Semantic colour, typography, spacing, radius, size, shadow, and motion tokens.
- Consistent component variants and composition.
- Light and dark themes.
- Responsive layouts and touch-friendly interaction.
- Accessible labels, focus/selection states, sufficient contrast, and reduced motion.
- Explicit loading, empty, error, disabled, and success states.

See `docs/design-system.md` and `docs/product-scope.md` as the implementation grows.

## Development order

1. Medlive user application.
2. Medlive Care doctor application.
3. Integrate both mobile applications with the shared Rust backend and Supabase.
4. Build the web admin panel.
5. Complete three-way integration, security testing, clinical workflow validation, and controlled pilot readiness.

## Safety and privacy

Medlive is a healthcare product. AI output is draft documentation only. It cannot diagnose, prescribe, or sign on behalf of a registered medical practitioner. Audio/video recording is not assumed or enabled by default. Operational audit events, clinical records, consent records, and financial ledger entries have distinct access and retention rules.


## Supabase projects and app connection

The repository is configured for two separate Supabase projects:

- **Medlive patient project:** psfbuzkgbvusqmiogrmt
- **Medlive Doctor project:** tmnweivuerlpjypoddsd

Copy .env.example to .env, then replace both placeholder publishable keys with the keys from the matching projects. The patient app reads MEDLIVE_SUPABASE_*. Medlive Care reads MEDLIVE_DOCTOR_SUPABASE_*. Each app is compiled against its own project. Do not put a secret or service-role key in either app.

The patient and doctor database migrations are in supabase/sql/. The patient foundation covers profiles, consent, private health-record metadata and saved doctor IDs. The doctor foundation covers doctor onboarding and verification state, specialties, service areas, schedules, assigned requests, audio session metadata, in-call message metadata, clinical notes, prescriptions and a doctor earnings ledger.

The doctor app uses the doctor project's Auth and profile/request/ledger APIs. Doctor verification is admin-controlled. Doctors cannot mark themselves verified, and cannot accept requests until verified. The patient and doctor projects are separate databases, so consultation request creation and patient-to-doctor chat still require the server-side cross-project broker before end-to-end production use.

Only publishable keys belong in shipped apps. Never put a Supabase secret or service-role key in a client. See docs/onboarding-auth.md for patient auth setup and security boundaries. Both apps currently keep active sessions in memory, so native Keychain/Keystore persistence remains outstanding.


## App feature scope and current integration

See [docs/app-feature-matrix.md](docs/app-feature-matrix.md) for the complete patient, doctor and later admin feature list with implementation status. See [docs/supabase-integration.md](docs/supabase-integration.md) for the two connected projects, applied migrations, Edge Functions and deployment settings.

The patient app now reads the verified doctor directory from Medlive Doctor, submits urgent requests through a server-side cross-project broker, records standard requests as payment-pending without assigning a doctor or taking payment, and reads its own consultation history. Medlive Care now signs doctors in against the dedicated doctor project, creates pending professional profiles, records speciality and service locality, controls verified availability, processes assigned request decisions and reads the doctor ledger.

The audio media layer, realtime chat delivery, secure medical file uploads, admin verification UI, standard consultation checkout and payment confirmation, push notifications and native secure session storage are not yet implemented. The apps must not be treated as production-ready until those systems and end-to-end clinical/security tests are complete.
