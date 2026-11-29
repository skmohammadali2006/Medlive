# Medlive Product Scope

## Applications

### Medlive
Patient-facing Android and iOS application.

### Medlive Care
Doctor-facing Android and iOS application.

### Admin panel
Responsive web application, developed after the patient and doctor flows and their shared backend are complete.

## Audio-only consultation

- Audio calls only. Video calling is explicitly excluded.
- The authenticated call service creates and manages a call session.
- The other participant must accept the call.
- The shared Dioxus WebView client exchanges audio-only WebRTC media.
- SDP and ICE signalling currently use a participant-checked Edge Function and REST polling. Supabase Realtime/WebSocket signalling remains a future optimisation.
- Cloudflare TURN credentials are generated server-side and must be supplied through Doctor Supabase Edge Function secrets.
- Microphone access is permission-controlled.
- System audio output routing follows the device's OS audio route.
- Call state and chat state are independent.
- Call recording is not enabled.

## In-call chat

- Text messages and patient-selected photo/document attachments.
- Upload and download through private Cloudflare R2, with Supabase broker authorization.
- Upload validation, upload error state and five-minute signed download URLs.
- Consultation-linked chat history.
- Message refresh is currently manual. Realtime message delivery remains to be added.
- A call disconnect must not delete chat history.
- Malware scanning and production retention policies are required before release.

## Commercial rules

- Standard consultation price: ₹200.
- Doctor gross entitlement: ₹190.
- Platform gross commission: ₹10.
- Integer paise representation only.
- Server-side payment verification.
- Idempotent payment and webhook processing.
- Refund and dispute workflows.
- No standard payment paywall on emergency escalation or direct 112 access.

## Location and matching

- Patient device location is requested only after a patient taps a location action.
- The patient can search by distance or use the saved locality if location is denied/unavailable.
- Doctors save a clinic/service-area centre and service radius.
- PostGIS matching checks verified status, speciality, working hours, capacity and distance.
- Precise patient coordinates are passed to the request-matching function and are not written into the consultation record.

## AI Clinical Scribe

- AI transcription and summary are optional and consent-controlled.
- AI output is a draft for the doctor.
- The doctor can correct, reject or approve the draft.
- AI cannot diagnose independently, issue or sign a prescription, or close an emergency incident.
- Model/version, source transcript, doctor edits and approval event must be traceable.
- No raw audio is retained by default. Recording is a separate capability requiring separate consent and governance.

## Development order

1. Complete Medlive patient app flows and shared design foundations.
2. Complete Medlive Care doctor app flows on the same design system.
3. Finish and validate backend integration for both apps.
4. Add the web admin panel.
5. Run a controlled pilot, clinical safety review and security review.
