# Medlive application feature matrix

This tracker separates code implemented in the repository from features that are verified in a live Android/iOS release. The admin panel remains a later phase.

## Product rules

- Medlive and Medlive Care are separate Android/iOS apps built with Rust and Dioxus.
- Consultations are audio only. Video calling, camera calling and video recording are out of scope.
- Consultation chat supports text and private PDF/JPEG/PNG attachments. Chat state is separate from audio-call state.
- Standard consultation price: ₹200. Doctor gross entitlement: ₹190. Platform gross fee: ₹10.
- Emergency requests do not require the standard upfront payment.
- Only verified doctors can go online or receive new assignments.
- AI clinical scribe is not implemented. Future AI output must remain a draft for doctor review.
- An app approval timestamp is not a legally validated digital signature.

## Patient app: Medlive

| Area | Feature | Current status |
|---|---|---|
| Account | Email/password sign-up and sign-in | Implemented against the dedicated Medlive Auth project |
| Account | Email confirmation and password recovery | Confirmation state and recovery email request implemented. Deep-link completion and new-password screen remain |
| Account | Patient profile, phone, DOB, locality, preferred language, edit and sign-out | Implemented and connected. English, Hindi and Bengali preference is saved to the patient profile. Static patient-facing copy in the core onboarding, discovery, payment, consultation, health and prescription screens is wired through the translation table. Dynamic server errors and device-specific rendering still need language QA |
| Consent | Versioned terms/privacy acceptance events | Patient consent write path is implemented. Current legal pages are still pre-release drafts |
| Discovery | Verified doctor directory, name/speciality/city search | Implemented from the Doctor project read view |
| Discovery | Favourites | Add, remove and list are persisted |
| Discovery | Nearby doctor search | Native Android/iOS location bridge, optional permission request, PostGIS distance search and radius selector implemented. Real-device location QA remains |
| Requests | Standard request | Creates a payment-pending request and displays a ₹200 UPI QR. Patient submits the UTR. The request is not matched until an operator verifies the actual UPI credit |
| Requests | Emergency request | Cross-project broker and distance/service-area matching implemented. No upfront payment. ₹200 is deferred until after care and can then be settled through the UPI QR and UTR review flow |
| Requests | Patient consultation history/status | Implemented through the authenticated patient-to-doctor broker |
| Health locker | New PDF/JPEG/PNG uploads | Rust client now uploads to private Cloudflare R2 through the Doctor Supabase broker. R2 credentials must be configured before live uploads work |
| Health locker | Existing documents | Legacy private Supabase Storage download/delete fallback is retained during the R2 migration |
| Health locker | Listing and metadata | Patient-owned metadata is stored in the Medlive patient database with owner RLS |
| Prescriptions | Doctor-issued PDF | Server-side PDF generation and R2 metadata path are implemented. R2 credentials and two-account end-to-end testing remain |
| Audio | Audio-only WebRTC client | Shared Dioxus/WebView client requests microphone audio only and explicitly sets `video: false`. No camera track is created |
| Audio | Call lifecycle and signalling | Authenticated call broker, room IDs, participant checks, offer/answer/ICE signalling, accept/end states and bounded ICE restart are implemented |
| Audio | ICE relay | Cloudflare TURN credential generation is wired. TURN API key secrets must be configured in the Doctor project before reliable relay fallback is available |
| Audio | Live call verification | Not yet verified on two physical devices with separate patient and doctor accounts. Do not treat calls as production-ready until this test passes |
| Audio | Incoming-call notifications | No FCM/background push yet. Patient joins from Activity. Doctor can refresh call status in the active clinical workspace |
| Chat | Consultation text | Authenticated patient/doctor text path implemented. Manual refresh only, no Supabase Realtime subscription |
| Chat | Attachments | New PDF/JPEG/PNG attachments use R2 presigned uploads and participant-checked signed downloads. Existing chat files retain legacy fallback |
| Payments | Patient UPI QR checkout and UTR submission | Implemented in the patient UI and Edge Functions. Manual operator verification is required. No automatic bank API verification, refund automation or card checkout is included |
| Notifications | FCM request alerts, call alerts and reminders | Not implemented |
| Wellness | Health Connect/HealthKit activity, goals and rewards | Not implemented |
| Safety | Emergency 112 action | Present in the patient app. Medlive is not an emergency dispatch provider |
| Information | About, Privacy, Terms and Contact | Shared pages are present in the app and reachable before sign-up (About/Privacy/Terms) and from Profile (Contact). Privacy and Terms are pre-release drafts |
| Support | Authenticated support requests | Patient-owned support request create/list API and RLS-backed table implemented |
| Privacy | Secure session persistence, device lock, account deletion and export | Not implemented. Sessions are held in app memory and are lost after restart |

## Doctor app: Medlive Care

| Area | Feature | Current status |
|---|---|---|
| Account | Doctor email/password sign-up and sign-in | Implemented against the dedicated Doctor Auth project |
| Onboarding | Name, phone, registration number/council and profile | Implemented. Registration verification is an external admin task |
| Consent | Doctor Terms and Privacy acceptance | Required during professional profile submission and recorded idempotently in doctor_consent_events. Policy content remains pre-release draft |
| Verification | Pending/under-review/verified/rejected/suspended states | Database states are enforced. Admin review UI and verification automation remain |
| Verification | Registration certificate, degree and identity uploads | New uploads use the R2 broker. Existing Supabase Storage documents retain legacy signed-link fallback. R2 secrets remain a deployment requirement |
| Availability | Online/offline control | Implemented. Only verified doctors can go online |
| Availability | Weekly consulting hours | Implemented and stored with timezone |
| Availability | Clinic/service-area centre and radius | Doctor can capture or enter clinic coordinates, set a radius and persist service areas to PostGIS |
| Matching | Verified status, speciality, working hours, capacity and distance | Shared offer RPC enforces verified status, speciality, service area, working hours and capacity. Standard requests enter this flow only after manual UPI verification. Each offer has a 10-second lease; the patient can restart matching if the eligible queue is exhausted |
| Requests | Assigned request queue, accept and decline | Implemented. Offers expire after 10 seconds and the dispatcher advances to the next eligible doctor after decline or timeout |
| Requests | Patient payment status | Assigned doctor queue and clinical workspace display paid, deferred or pending-verification status. Patient UTR and bank data are not exposed to doctors |
| Consultations | Clinical notes and assessment/plan | Implemented and linked to assigned consultation |
| Consultations | Patient history, allergies, prior records and prior prescriptions | Not implemented. A secure cross-project patient-context API is still required |
| Audio | Audio-only WebRTC client and call controls | Shared client and authenticated signalling are wired. Live audio still requires TURN secrets and physical-device verification |
| Audio | Incoming call handling | Active call can be refreshed and accepted from the clinical workspace. FCM/background ringing is not implemented |
| Chat | Consultation text and attachments | Implemented through the participant-verified broker. Manual refresh only, no Realtime subscription |
| Clinical work | AI clinical summary draft | Not implemented. No AI-generated clinical output is currently created |
| Prescriptions | Medicine list, dose, frequency, duration, instructions, follow-up | Draft editor implemented |
| Prescriptions | Issue prescription PDF to patient | Server-side PDF generation, SHA-256 checksum and R2 object metadata path implemented. Requires configured R2 secrets and end-to-end validation |
| Prescriptions | Legal digital signature | Not implemented. Application approval must not be described as a cryptographic or legally validated e-signature |
| Earnings | Doctor ledger | Ledger display implemented. Refresh action reloads wallet, ledger and withdrawal history |
| Earnings | ₹190 entitlement calculation | Standard entitlement is credited idempotently after a paid consultation is completed. Emergency entitlement is credited after the deferred payment is approved |
| Earnings | UPI and offline bank withdrawal requests | UPI ID or validated bank beneficiary details can be submitted. Available-balance checks and idempotent ledger debit are implemented. Operator must execute the transfer and record its UTR; automatic payout provider integration, invoices and tax reporting remain |
| Information | About, Privacy, Terms and Contact | Shared pages are present. Privacy and Terms are pre-release drafts |
| Support | Authenticated support requests | Doctor-owned support request create/list API and RLS-backed table implemented |
| Notifications | New request, call, follow-up and payout alerts | Not implemented |
| Security | Session persistence, device management and audit history | Not implemented |

## Shared backend and storage

- Medlive patient authentication and Medlive Doctor authentication remain separate.
- Cross-project Edge Functions validate the incoming user token against the correct Auth project before reading or changing consultation data.
- Private R2 object keys are stored in database metadata. The mobile apps never receive long-lived R2 credentials.
- R2 upload and download access uses short-lived, object-specific signed URLs.
- The `medlive-private-files` bucket exists in Cloudflare R2. The Doctor project still needs `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_BUCKET_NAME` Edge Function secrets.
- The audio broker expects `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` in the Doctor project's Edge Function secrets.
- The UPI payment functions expect `MEDLIVE_UPI_VPA`, `MEDLIVE_UPI_PAYEE_NAME` and a separate `MEDLIVE_PAYMENT_ADMIN_TOKEN` in the Doctor project's Edge Function secrets. Doctor payout review expects `MEDLIVE_PAYOUT_ADMIN_TOKEN`.
- Patient language is stored in the Medlive Patient project; payout and payment records are stored in the Medlive Doctor project.
- Protected operator Edge Functions expose pending UPI payment and doctor withdrawal queues. Payment approval starts matching only after operator verification; withdrawal settlement requires a real transfer reference. There is no web admin dashboard yet.
- Malware scanning, retention enforcement, scheduled cleanup, backup deletion policy and a formal audit trail still need production implementation.

## Later web admin panel

1. Doctor verification queue, document review, registration validation and suspension.
2. Patient and doctor account support, complaints and abuse review.
3. Live request monitoring, manual reassignment and emergency escalation.
4. Payment reconciliation, refunds, commission and doctor payout operations.
5. Clinical audit trails and access review.
6. Service coverage, speciality catalogue, availability and capacity monitoring.
7. Operational analytics, uptime, queue times and doctor response rates.
8. Policy/version management, retention, export and account deletion workflows.

## Release boundary

The current branch adds patient English/Hindi/Bengali language preference, UPI QR checkout with manual UTR review, ten-second doctor offer rotation, patient matching retry, prescription details and refresh, and doctor UPI/bank withdrawal requests with operator settlement. These paths remain dependent on database migrations, Edge Function deployment, secret configuration and authenticated tests on real Android devices. Automatic UPI/bank payment verification, automatic doctor payouts, FCM, secure session persistence, doctor access to patient history/allergies, AI clinical scribe, legally validated signing, account export/deletion and the admin panel remain incomplete. The audio workflow also needs two-device verification. This is not yet a production-ready telehealth release.
