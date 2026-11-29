# Audio Consultation and In-call Chat

## Scope

Medlive and Medlive Care use audio only. Video calling, camera capture, video tracks and call recording are not in scope.

## Current audio implementation

The current branch contains a shared Rust/Dioxus audio client in `crates/medlive-audio` and an authenticated Doctor Supabase Edge Function in `supabase/functions/audio-call`.

The client:
- Requests microphone audio only with `getUserMedia({ audio: ..., video: false })`.
- Creates an `RTCPeerConnection` and sends audio tracks only.
- Exchanges SDP offer/answer and ICE candidates through a participant-checked broker.
- Uses a random room ID per call attempt to prevent old signalling messages from crossing into a new call.
- Supports mute, call end, connection state reporting and bounded ICE restart attempts.
- Stops local audio tracks and closes the peer connection on call end or failure.

The server:
- Verifies the patient token against Medlive Auth or the doctor token against Medlive Doctor Auth.
- Verifies that the caller is assigned to the consultation.
- Requires the consultation to be in progress.
- Allows either participant to initiate and requires the other participant to accept.
- Stores signalling messages separately from consultation chat.
- Issues short-lived Cloudflare TURN credentials.
- Uses a one-second REST polling loop for signalling, with a database heartbeat throttled to once every 30 seconds.
- Expires abandoned ringing calls after two minutes and inactive connected calls after two hours.

This is REST-based signalling polling, not a WebSocket or Supabase Realtime subscription. It is a first production-integration pass, not a claim that real calls have passed device QA.

## Native microphone permissions

Both apps declare the microphone permission in Dioxus configuration. The pinned Wry version handles Android WebView `AUDIO_CAPTURE` permission requests and iOS WebKit media-capture permission callbacks. Android still requires the generated manifest's `RECORD_AUDIO` and `MODIFY_AUDIO_SETTINGS` permissions, which the app configuration declares. iOS requires the generated microphone usage description.

The JavaScript explicitly never requests camera permission or a video track. System audio output routing follows the device's OS audio route. The app does not currently expose a native speaker/earpiece route switch.

## Required deployment configuration

The Doctor Supabase Edge Function secrets must include:
- `TURN_KEY_ID`
- `TURN_KEY_API_TOKEN`

These are Cloudflare Calls TURN credentials. Do not place them in the app bundle, repository or database.

## In-call chat

The patient can open the consultation chat while the call is in progress:
- Send text messages.
- Select an existing photo from the operating system picker.
- Attach supported PDF, JPEG and PNG documents.
- View authorised signed attachment links.
- Refresh the message history manually.

The doctor has the same consultation-linked chat. Text chat and audio call state remain separate. A call disconnect must not delete chat history.

Realtime message delivery, typing/presence, FCM incoming-call notifications and background ringing are not implemented. The doctor can refresh call status in the clinical workspace. The patient can join an active call from Activity.

## Storage and safety

- New patient records, doctor credentials, consultation attachments and issued prescription PDFs are written to the private Cloudflare R2 bucket through the Doctor Supabase broker.
- Database rows store object keys and metadata, not public file URLs.
- Downloads use short-lived signed URLs.
- Existing patient and doctor documents stored in Supabase Storage keep a legacy signed-link fallback during the migration.
- Existing chat attachments keep a legacy read fallback.
- Server-side file type and size checks are applied for new uploads.
- Malware scanning, formal retention/deletion policy and automated orphan-object cleanup remain production requirements.
- No message body or attachment URL is included in push notification payloads.
- Do not send health data to advertising or general analytics SDKs.

## Required verification before release

1. Configure the R2 and TURN secrets in the Doctor Supabase project.
2. Test with separate patient and doctor accounts on physical Android devices.
3. Test with separate patient and doctor accounts on physical iOS devices.
4. Verify microphone denial, permission revocation, app backgrounding, Bluetooth/headset routing, cellular/Wi-Fi handover, ICE restart, hang-up and call expiry.
5. Verify that a user cannot read another consultation's messages, call signals or files.
6. Verify file migration and legacy document access before removing old Supabase Storage buckets.
