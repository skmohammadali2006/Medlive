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
8. 007_doctor_clinical_workflow_security, executed against the live Doctor project using SQL Editor/MCP
   - doctor verification cannot be self-approved
   - doctors cannot accept requests until verified
   - patient/doctor/fee ownership columns cannot be changed by the doctor client
   - emergency service-area/speciality matching, capacity check, duplicate active-request guard
   - server-stamped accepted/completed timestamps
   - verified directory read policy restricted to anon role
   - indexes for foreign-key lookups

The schema uses explicit grants and RLS. The public directory exposes only verified, online doctor rows. Authenticated doctors can read their own profile and assigned requests. Patient consultation creation, patient history and text chat go through the Edge Functions below. Doctor availability, clinical notes and prescriptions use the Doctor project's authenticated REST API under owner and assigned-consultation RLS policies.

## Deployed Edge Functions in Medlive Doctor

- request-consultation, validates the Medlive patient access token against the Medlive Auth endpoint, reads the patient's own profile, then calls the server-only request RPC. Emergency requests can be assigned without upfront checkout; the agreed ₹200/₹190/₹10 settlement is deferred until after care. Standard requests are recorded as payment-pending and are not assigned until a payment provider is integrated.
- my-consultations, validates the Medlive patient access token and returns only rows belonging to that verified patient id.\n- consultation-chat, validates either the Medlive patient Auth token or Medlive Doctor Auth token, checks consultation membership and in-progress status, and permits text-message reads/writes only for the assigned patient and doctor.

Both functions have gateway JWT verification disabled because the incoming bearer token belongs to the other Supabase project. Each function validates that token directly against Medlive Auth before doing anything else. They use the doctor project's built-in server-side service-role environment variable. That key is never included in app code.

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
5. Create private Storage buckets for patient health records and doctor credentials before implementing uploads. Do not make medical files public.
6. Configure backups, log retention and alerting before pilot use.

## Doctor verification

The doctor app creates profiles in pending state. It cannot set verification_status or enable availability until an administrator has approved the profile. Until the admin panel exists, verification must be performed by an authorised operator through a controlled server-side process. Do not change verification status from the mobile client.

## Remaining integration work

- WebRTC audio signalling/media, TURN and call lifecycle.
- Realtime chat subscriptions, private attachments, signed URLs, malware scanning and retention.
- Doctor credentials upload/review and admin verification interface.
- Doctor weekly schedule and service-area management.
- Payment provider, refunds, settlement and payout ledger automation.
- FCM notification registration and delivery.
- Patient and doctor secure session persistence with Android Keystore/iOS Keychain.
- Password reset deep-link completion.
- End-to-end tests using separate patient and doctor test accounts.
- Clinical, privacy, security and operational review before production.
