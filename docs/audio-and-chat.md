# Audio Consultation and In-call Chat

## Audio only

Medlive and Medlive Care do not implement video calling. No video preview, camera toggle, video track or video recording UI is in scope.

The production audio feature will use:
- Authenticated call-session creation in the Rust backend.
- Authenticated WebSocket signalling for SDP and ICE exchange.
- WebRTC audio tracks only.
- STUN connectivity discovery and TURN relay fallback.
- Explicit microphone permission.
- Platform audio routing and interruption handling.
- Call states persisted independently from chat states.
- Reconnect, timeout and controlled failure handling.
- Technical call events and quality telemetry.

Audio recording is off by default and requires a separate product, legal, consent and retention decision.

## In-call chat

The patient can open a chat panel during an audio call and:
- Send text messages.
- Select an existing photo using the operating system photo picker.
- Attach supported documents where permitted.
- Preview attachments before sending.
- See upload and delivery state.
- Retry failed uploads.
- View timestamps and message history.

The doctor can:
- Read messages without ending the call.
- Open authorised image/document attachments.
- Reply by text.
- Use attachment content as part of the consultation only when clinically relevant.

## Storage and safety

- Chat belongs to a consultation ID.
- Message records and call state are separate.
- Attachments are stored in private object storage.
- Access uses short-lived authorised URLs.
- File type and size are validated server-side.
- Malware scanning is required before production.
- No message body or attachment URL is included in push notification payloads.
- Sensitive health information is excluded from advertising SDKs.
- Chat attachments have documented access, retention and deletion rules.
