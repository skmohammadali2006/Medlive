# Medlive application feature matrix

This document is the product scope and implementation tracker for the two mobile apps. The admin panel remains a later phase.

## Product rules

- Patient and doctor applications are separate Android/iOS apps built with Rust and Dioxus.
- Consultations use audio only. Video calls and camera-based calling are out of scope.
- In-call chat supports text plus patient photo/document attachments. Chat and audio-call state are separate.
- Standard consultation price: ₹200. Doctor gross entitlement: ₹190. Platform gross fee: ₹10.
- Emergency requests do not require the standard consultation payment.
- Only verified doctors can go online or receive new assignments.
- AI-generated clinical text is a draft. A registered doctor must review and approve it. AI never signs a prescription.

## Patient app: Medlive

| Area | Feature | Status |
|---|---|---|
| Account | Email/password sign-up and sign-in | Implemented, connected to Medlive Auth |
| Account | Email confirmation state and password-reset email request | Implemented, deep-link completion pending |
| Account | Patient profile, phone, DOB, locality, edit and sign-out | Implemented, connected |
| Consent | Versioned terms/privacy acceptance events | Database and app write path implemented; legal text still draft |
| Discovery | Verified, online doctor directory from Medlive Doctor project | Implemented, connected through publishable-key read view |
| Discovery | Search by doctor name, speciality and city | Implemented in app |
| Requests | Standard consultation request through cross-project broker | Implemented as a payment-pending record; doctor assignment is blocked until checkout confirms payment |
| Requests | Emergency doctor request without standard payment | Implemented in broker, assignment can proceed without prepayment; the ₹200/₹190/₹10 settlement is deferred until after care |
| Requests | Patient consultation history and status | Implemented through patient-authenticated broker |
| Health locker | Private record metadata and saved doctor tables | Database foundation applied; UI and upload flow pending |
| Health locker | Prescriptions, lab reports, imaging and discharge summaries | Data model foundation; storage and viewing flow pending |
| Audio | WebRTC audio call, mute, speaker, reconnect and call lifecycle | Not implemented |
| Chat | In-call text, photo/document uploads, delivery/read state | Schema foundation; realtime and storage workflow pending |
| Payments | UPI/card checkout, payment verification, refunds and receipts | Not implemented |
| Notifications | FCM request alerts, call alerts and reminders | Not implemented |
| Wellness | Health Connect/HealthKit activity, goals and rewards | Not implemented |
| Safety | Emergency 112 action | Present in app |
| Privacy | Secure session persistence, device lock, account deletion and export | Not implemented |

## Doctor app: Medlive Care

| Area | Feature | Status |
|---|---|---|
| Account | Doctor email/password sign-up and sign-in | Implemented, connected to Medlive Doctor Auth |
| Onboarding | Name, phone, medical registration number/council, speciality and service locality | Implemented, connected |
| Verification | Pending/under-review/verified/rejected/suspended states | Database enforced; admin review UI pending |
| Verification | Registration certificate, degree and identity document uploads | Schema foundation; private Storage and upload UI pending |
| Availability | Online/offline control | Implemented, connected; only verified doctors can go online |
| Availability | Weekly schedule, holidays, capacity controls | Tables exist; management UI and matching rules need completion |
| Requests | Assigned request queue, accept and decline | Implemented, connected |
| Requests | Automatic speciality/locality/capacity matching | Database RPC and Edge Function implemented for emergency requests; standard requests require a payment confirmation flow first |
| Consultations | Audio-only WebRTC session and call controls | Not implemented |
| Chat | In-call text and photo/document exchange | Schema foundation; realtime and Storage integration pending |
| Patient context | Patient history, allergies, uploaded reports and prior prescriptions | Not implemented |
| Clinical work | Structured notes and assessment/plan | Schema foundation; editor and save workflow pending |
| Clinical work | AI clinical summary draft with doctor approval | Schema foundation; AI service and review UI pending |
| Prescriptions | Medicine list, dosage, instructions, follow-up and doctor signature | Schema foundation; prescription editor and PDF workflow pending |
| Earnings | Read-only doctor ledger | Implemented, connected |
| Earnings | ₹190 gross entitlement for eligible standard consultation | Stored in request model; payout reconciliation pending |
| Earnings | Bank onboarding, payout, invoice and tax reporting | Not implemented |
| Notifications | New request, call, follow-up and payout alerts | Not implemented |
| Security | Session persistence, device management and audit history | Not implemented |

## Later web admin panel

1. Doctor verification queue, document review, registration validation and suspension.
2. Patient and doctor account support, complaints and abuse review.
3. Live request monitoring, manual reassignment and emergency escalation.
4. Payment reconciliation, refunds, commission and doctor payout operations.
5. Clinical audit trails and access review.
6. Service coverage, speciality catalogue, availability and capacity monitoring.
7. Operational analytics, uptime, queue times and doctor response rates.
8. Policy/version management, retention controls and export/deletion workflows.

## Current implementation boundary

The two projects are separate Supabase databases. Patient authentication remains in Medlive. Doctor authentication and doctor records remain in Medlive Doctor. The patient app calls Edge Functions hosted in Medlive Doctor. Those functions validate the patient access token against Medlive Auth before using server-side privileges to create or read only that patient's consultation records. No service-role key is shipped in either app.

Standard checkout is not connected. Standard requests are recorded as payment-pending and are not assigned to doctors. Emergency requests bypass upfront checkout and defer the ₹200/₹190/₹10 settlement until after care. The current build is an integration foundation, not a production-ready telehealth service. Real audio media, in-call chat delivery, medical document storage, credential review UI, payment processing, push notifications, secure device storage and clinical validation still require implementation and testing.
