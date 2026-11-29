# Medlive

Medlive is an India-first healthcare platform with two cross-platform mobile applications:

- **Medlive** — patient application for doctor discovery, consultation requests, text/attachment chat, private health records and consultation history. Live audio calling and wellness sensors remain outstanding.
- **Medlive Care** — doctor application for clinician onboarding, verification status, schedule management, assigned requests, text/attachment chat, clinical notes, prescription drafts and earnings. Live audio calling and AI clinical scribe remain outstanding.

The web administration panel is a later phase. It will connect to the same backend after the two mobile applications and their core workflows have been implemented and integrated.

## Product scope

### Applications
1. Medlive (Android and iOS)
2. Medlive Care (Android and iOS)
3. Web administration panel (later phase)

### Consultation model
- **Audio calls only.** Video calling and camera-based video-call controls are deliberately out of scope.
- The database has audio-session metadata. The WebRTC audio media/call lifecycle is not implemented yet.
- Consultation chat supports text and PDF/JPEG/PNG attachments through a participant-validated server broker. Messages require manual refresh. Realtime delivery is not implemented yet.
- Call state and chat state are persisted independently.
- Doctors can save structured clinical notes and prescription drafts. There is no AI-generated clinical documentation service. The prescription approval timestamp is not a legally validated digital signature.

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
- Planned: audio-only WebRTC media, authenticated signalling, and TURN fallback.
- Supabase Storage for private patient health records, doctor credentials and consultation attachments.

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

Medlive is a healthcare product. The current app does not generate AI clinical output. Prescription approval is an app-level status and is not a legally validated e-signature. Live audio calling is not implemented. Audio/video recording is not enabled. Clinical records, consent records, document storage and financial ledger entries need formal clinical, privacy and retention review before pilot use.


## Supabase projects and app connection

The repository is configured for two separate Supabase projects:

- **Medlive patient project:** psfbuzkgbvusqmiogrmt
- **Medlive Doctor project:** tmnweivuerlpjypoddsd

Copy .env.example to .env, then replace both placeholder publishable keys with the keys from the matching projects. The patient app reads MEDLIVE_SUPABASE_*. Medlive Care reads MEDLIVE_DOCTOR_SUPABASE_*. Each app is compiled against its own project. Do not put a secret or service-role key in either app.

The patient and doctor database schema and security policies are in supabase/sql/. The patient project supports profiles, consent, private health-record metadata and saved doctors. The doctor project supports doctor onboarding and verification state, specialities, service areas, schedules, assigned requests, audio-session metadata, private consultation messaging, clinical notes, prescriptions and the doctor earnings ledger. Private storage buckets are configured in both projects.

The doctor app uses the doctor project's Auth, profiles, requests, schedules, clinical notes, prescriptions and ledger. Doctor verification is admin-controlled. Doctors cannot mark themselves verified and cannot accept requests until verified. The patient app communicates across the separate databases through Edge Functions that validate patient/doctor identity and consultation membership.

Only publishable keys belong in shipped apps. Never put a Supabase secret or service-role key in a client. See docs/onboarding-auth.md for patient auth setup and security boundaries. Both apps currently keep active sessions in memory, so native Keychain/Keystore persistence remains outstanding.


## App feature scope and current integration

See [docs/app-feature-matrix.md](docs/app-feature-matrix.md) for the complete patient, doctor and later admin feature list with implementation status. See [docs/supabase-integration.md](docs/supabase-integration.md) for the two connected projects, applied migrations, Edge Functions and deployment settings.

The patient app reads verified doctors, persists favourites, submits urgent requests, records standard requests as payment-pending, reads consultation history, uploads/opens/deletes private medical documents, and exchanges text messages and PDF/JPEG/PNG attachments during active consultations. Medlive Care handles doctor onboarding, credential uploads, profile editing, weekly schedule management, assigned requests, clinical notes, prescription drafts and app-level approval, earnings, and consultation text/attachment exchange.

The WebRTC audio media and microphone permissions, live Realtime subscriptions, standard checkout/payment confirmation, refunds/payout automation, push notifications, native secure session storage, service-area editing, admin verification UI, legal e-signature and AI clinical scribe are not yet implemented. Attachments and patient/credential document uploads are connected, but there is no antivirus scanning yet. The apps must not be treated as production-ready until those systems and end-to-end clinical/security tests are complete.
