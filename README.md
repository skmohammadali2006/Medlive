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


## Patient onboarding and Supabase setup

The Medlive patient app includes email/password registration and sign-in, email-confirmation state, password-reset email requests, profile completion, profile editing and sign-out.

Before connecting it to a real backend:

1. Create a dedicated Supabase project for Medlive.
2. Copy `.env.example` to `.env` and add the Medlive project URL and publishable key.
3. Run `supabase/sql/001_patient_auth_profile.sql` in that project's SQL editor.
4. Configure email confirmation, SMTP, the Site URL and redirect URLs.

Only the publishable key belongs in the shipped app. Never place a Supabase secret or service-role key in the client.

See [docs/onboarding-auth.md](docs/onboarding-auth.md) for the setup, security boundaries, RLS model and items that remain before production. The app currently keeps the active session in memory and requires sign-in again after a full app restart until native secure storage is added.
