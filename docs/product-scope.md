# Medlive Product Scope

## Applications

### Medlive
Patient-facing Android and iOS application.

### Medlive Care
Doctor-facing Android and iOS application.

### Admin panel
Responsive web application, developed only after the two mobile apps and shared backend integration are in place.

No separate ambulance or hospital application is in the initial product scope. Emergency operations and partner coordination are handled by authorised staff through the later admin panel.

## Audio-only consultation

- Audio calls only. Video calling is explicitly excluded.
- Call invitations, acceptance, ringing, connection, reconnecting and completion are server-authoritative states.
- WebRTC carries audio media only.
- Authenticated WebSocket signalling exchanges session negotiation data.
- STUN supports direct connectivity where possible; TURN relays media when required.
- Microphone permissions and platform audio routing are required.
- Call recording is not enabled by default.

## In-call chat

- Text messages.
- Patient photo attachments.
- Document attachments where allowed.
- Upload progress and retry.
- Attachment preview.
- Message delivery state.
- Message timestamps.
- Consultation-linked chat history.
- Private storage and expiring authorised download URLs.
- File type and size validation.
- Malware scanning before production use.
- Medical records and chat attachments have separate retention and access policies.

Call state and chat state are separate domain objects. A call disconnect must not delete the chat history. A message failure must not silently end the audio call.

## Commercial rules

- Standard consultation price: ₹200.
- Doctor gross entitlement: ₹190.
- Platform gross commission: ₹10.
- Integer paise representation only.
- Server-side payment verification.
- Idempotent payment and webhook processing.
- Refund and dispute workflows.
- No standard consultation paywall on emergency escalation or direct 112 access.

## AI Clinical Scribe

- AI transcription and summary are optional and consent-controlled.
- AI output is a draft for the doctor.
- The doctor can correct, reject or approve the draft.
- AI cannot diagnose independently, issue a prescription, sign a prescription or close an emergency incident.
- Model/version, source transcript, doctor edits and approval event are traceable.
- Do not assume raw audio is retained. Recording is a separate capability requiring separate consent and governance.

## Development order

1. Medlive user application and shared design foundations.
2. Medlive Care doctor application using the same design system.
3. Shared backend and Supabase integration for both apps.
4. Web admin panel.
5. Full integration and controlled pilot testing.
