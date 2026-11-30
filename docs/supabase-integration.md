# Supabase integration and deployment

## Connected projects

| Application | Supabase project | Project ref |
|---|---|---|
| Medlive patient app | Medlive | `psfbuzkgbvusqmiogrmt` |
| Medlive Care doctor app | Medlive Doctor | `tmnweivuerlpjypoddsd` |

The URLs and publishable keys are in `.env.example`. Both apps compile only publishable keys. Service-role credentials remain in Supabase Edge Function environments.

## Patient project

The patient project contains:
- `patient_profiles` and append-only `patient_consent_events`.
- `patient_health_records` metadata.
- `patient_favorite_doctors`.
- `support_requests`.

RLS limits profile, health-record, favourite and support-request access to the authenticated owner. New medical files are uploaded to R2 through the Doctor project broker. Existing private Supabase Storage patient files remain readable through a legacy signed-link fallback while the migration is in progress.

## Doctor project

The Doctor project contains:
- `doctor_profiles`, `doctor_credentials`, `doctor_specialties`, append-only `doctor_consent_events`.
- `doctor_service_areas` with PostGIS geography centre and service radius.
- `doctor_availability`.
- `consultation_requests`, `consultation_messages`, `audio_call_sessions`, `audio_call_signals`.
- `clinical_notes`, `prescriptions`, `doctor_ledger_entries`.
- `support_requests`.

Doctor consent events are owner-readable and owner-append-only. The doctor app records the current draft Terms and Privacy version at professional profile submission.

PostGIS is enabled in the `extensions` schema. Matching validates doctor verification, speciality, working-hours window, capacity and service radius. Patient coordinates are passed into the matching function and are not saved to the consultation row.

## Deployed Doctor Edge Functions

- `request-consultation`: validates a Medlive patient access token, reads the patient's own profile and calls the server-only matching RPCs (`create_matched_consultation_request` and `offer_next_doctor`). Immediate live-location calls check online verified doctors within range right away, return the nearest matched doctor summary, support `call_status` polling and `cancel`, and defer ₹200 UPI payment until after completion.
- `my-consultations`: returns only consultations belonging to the validated patient.
- `consultation-chat`: validates patient/doctor identity and consultation membership for text history and writes. New R2 attachments receive short-lived R2 download links. Old Supabase Storage chat attachments retain a legacy fallback.
- `consultation-attachment`: legacy attachment endpoint retained for older clients during migration.
- `r2-files`: validates either patient or doctor identity and consultation membership, then creates presigned R2 upload/download links, persists file metadata, supports legacy storage fallback, and generates issued prescription PDFs in R2.
- `audio-call`: validates both participants, handles race-safe call initiation/accept/end, offers/answers/ICE signalling, TURN credential generation, heartbeat and stale-call expiry.

## Applying live-location call dispatch updates (Doctor project)

Apply SQL migration `supabase/sql/027_live_location_instant_call_dispatch.sql` to the **Medlive Doctor** Supabase project (`tmnweivuerlpjypoddsd`, after `026_online_status_matching.sql`; no schema changes needed on the Medlive Patient project `psfbuzkgbvusqmiogrmt` beyond migrations `001`–`003` and `020`), then deploy the updated Doctor Edge Functions:

```bash
supabase link --project-ref tmnweivuerlpjypoddsd
# Run supabase/sql/027_live_location_instant_call_dispatch.sql in Supabase SQL Editor or psql
supabase functions deploy request-consultation audio-call my-consultations create-upi-payment review-upi-payment --no-verify-jwt --project-ref tmnweivuerlpjypoddsd
```

These functions have gateway JWT verification disabled because the bearer token may belong to either Supabase project. Each function validates the token against the correct Auth endpoint before using any server privilege. The Doctor service-role key is read only in the Edge Function runtime.

## Storage layout

The private Cloudflare R2 bucket is named `medlive-private-files` in the APAC region. New object keys are grouped by owner and function:
- `patients/{patient_id}/records/...`
- `doctors/{doctor_id}/credentials/...`
- `consultations/{consultation_id}/attachments/...`
- `prescriptions/{prescription_id}/...`

Database columns store object keys, not public URLs. Signed links expire after five minutes. Existing Supabase Storage buckets remain private and are used only for legacy reads/deletes until the migration is complete.

## Required Edge Function secrets

The Doctor Supabase project requires R2 and Cloudflare TURN secrets. See [storage-and-calls-setup.md](storage-and-calls-setup.md). Do not add these values to `.env.example`, application build variables or Git.

## Remaining backend work

- Payment provider, webhook signature verification, idempotent collection, refunds and doctor payout.
- FCM device registration, incoming request/call alerts and reminders.
- Supabase Realtime chat subscriptions and notification delivery.
- Patient history/allergy/report context API for the assigned doctor.
- Malware scanning, retention, orphan-object cleanup and audit review.
- Account export/deletion and secure-session lifecycle.
- Admin verification, support operations and settlement UI.
- End-to-end security and clinical validation with separate patient and doctor accounts.
