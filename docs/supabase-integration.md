# Supabase integration and deployment

## Connected projects

| Application | Supabase project | Project ref |
|---|---|---|
| Medlive patient app | Medlive | psfbuzkgbvusqmiogrmt |
| Medlive Care doctor app | Medlive Doctor | tmnweivuerlpjypoddsd |

The two project URLs and publishable keys are set in .env.example. Copy it to .env for local builds. The publishable keys are public client identifiers. Never use a secret or service-role key in a mobile app.

## Database migrations applied

### Medlive patient project

1. 001_patient_platform_foundation
   - patient_profiles
   - patient_consent_events
   - RLS and owner-only access
2. 002_patient_health_records_and_favorites
   - patient_health_records
   - patient_favorite_doctors
   - RLS and owner-only access

### Medlive Doctor project

1. 001_doctor_platform_foundation
   - doctor_profiles
   - doctor_credentials
   - doctor_specialties
   - doctor_service_areas
   - doctor_availability
   - consultation_requests
   - audio_call_sessions
   - consultation_messages
   - clinical_notes
   - prescriptions
   - doctor_ledger_entries
   - doctor_consent_events
   - verified_doctor_directory view
2. 002_secure_patient_request_broker
   - create_matched_consultation_request RPC
3. 002_doctor_security_and_matching
4. 003_restrict_public_directory_to_anon
5. 004_fix_trigger_search_path
6. 005_require_standard_consultation_payment
7. 006_defer_emergency_payment
8. 007_doctor_clinical_workflow_security, applied directly to the live Doctor project
9. 008_enforce_consultation_state_machine, applied directly
10. 009_narrow_doctor_client_grants, applied directly
11. 013_enforce_doctor_working_hours, applied directly
   - doctor verification cannot be self-approved
   - doctors cannot accept requests until verified
   - patient/doctor/fee ownership columns cannot be changed by the doctor client
   - emergency service-area/speciality matching, capacity check, duplicate active-request guard
   - server-stamped accepted/completed timestamps
   - verified directory read policy restricted to anon role
   - indexes for foreign-key lookups

The schema uses explicit grants and RLS. The public directory exposes only verified, online doctor rows. Authenticated doctors can read their own profile and assigned requests. Doctor clients cannot change verification, capacity, patient ownership, payment allocations or prescription signature timestamps. Consultation status transitions are enforced in PostgreSQL. Matching checks speciality, locality, capacity and the doctor's current local working-hours window.

The following private Storage buckets are also created and applied directly:
- Medlive patient project: patient-health-records, 20 MB per file, PDF/JPEG/PNG.
- Medlive Doctor project: doctor-credentials, 20 MB per file, PDF/JPEG/PNG.
- Medlive Doctor project: consultation-attachments, 15 MB per file, PDF/JPEG/PNG. Access is mediated by the consultation Edge Functions. The bucket is not public.

Patient uploads and doctor credential uploads use authenticated folder-scoped storage policies. The apps validate MIME, file size and magic bytes before upload. Consultation attachments are validated again server-side.

## Deployed Edge Functions in Medlive Doctor

- request-consultation validates the Medlive patient access token against Medlive Auth, reads the patient's own profile, and calls the server-only request RPC. Emergency requests can be assigned without upfront checkout; the ₹200/₹190/₹10 settlement is deferred until after care. Standard requests remain payment-pending and are not assigned until payment integration exists.
- my-consultations validates the Medlive patient token and returns only rows belonging to that patient.
- consultation-chat validates either a Medlive patient token or a Medlive Doctor token, checks consultation membership and in-progress status, and handles text-message reads/writes. It returns five-minute signed URLs only for attachments stored under the current consultation's folder.
- consultation-attachment validates patient/doctor identity and consultation membership, enforces in-progress status, streams and size-limits uploads, checks the PDF/JPEG/PNG signature, stores the attachment privately and returns a five-minute signed URL.

These functions have gateway JWT verification disabled because the bearer token can belong to either Supabase project. Each function validates the token against the correct project's Auth endpoint before using any server privilege. The doctor project's service-role key is accessed only from the Edge Function runtime and is never embedded in app code. Direct client SELECT/INSERT/UPDATE/DELETE privileges on consultation_messages have been revoked; the broker is the only message path.

## Build configuration

The patient app reads:
- MEDLIVE_SUPABASE_URL
- MEDLIVE_SUPABASE_PUBLISHABLE_KEY
- MEDLIVE_DOCTOR_SUPABASE_URL
- MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY

Medlive Care reads:
- MEDLIVE_DOCTOR_SUPABASE_URL
- MEDLIVE_DOCTOR_SUPABASE_PUBLISHABLE_KEY

Both build scripts load the workspace-root .env file. Rebuild after changing it.

## Required dashboard settings

1. Enable the Data API for both projects.
2. Ensure public is included in the exposed schemas.
3. Configure Auth email confirmation and production SMTP for both projects.
4. Configure the correct Site URL and redirect URLs for the mobile deep-link schemes when those are added.
5. Private Storage buckets for patient records, doctor credentials and consultation attachments are already created. Keep all three private. Do not make medical files public.
6. Configure backups, log retention and alerting before pilot use.

## Doctor verification

The doctor app creates profiles in pending state. It cannot set verification_status or enable availability until an administrator has approved the profile. Until the admin panel exists, verification must be performed by an authorised operator through a controlled server-side process. Do not change verification status from the mobile client.

## Remaining integration work

- WebRTC audio signalling/media, TURN and call lifecycle. No microphone or live call is wired yet.
- Realtime chat subscriptions, antivirus/malware scanning, content-disarm/reconstruction where appropriate, retention and incident response. Attachments currently use manual refresh and signed links.
- Doctor credential review decisions and admin verification interface. Doctor upload and signed viewing are connected.
- Doctor service-area and speciality editing after initial onboarding. Weekly schedule and live schedule matching are connected.
- Payment provider, refunds, settlement and payout ledger automation.
- FCM notification registration and delivery.
- Patient and doctor secure session persistence with Android Keystore/iOS Keychain.
- Password reset deep-link completion.
- End-to-end tests using separate patient and doctor test accounts.
- Clinical, privacy, security and operational review before production.
