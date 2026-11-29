# Medlive Design System

## Source and compatibility

Primary reference: [Meta Astryx](https://github.com/meta/astryx).

Astryx's primary published component system is built for React 19+ and StyleX. The Rust/Dioxus applications cannot import those React components directly. This project adapts its public design principles into a shared Rust component crate and a shared CSS token layer. This is not a claim that Astryx itself runs inside Dioxus.

## Foundations

- Semantic colours for accent, surfaces, text, borders, status and overlays.
- A 4px base spacing unit.
- A semantic radius ladder: inner, element, container and page.
- A consistent type scale and system font fallback.
- Elevation tokens with subtle shadows.
- Shared motion durations and easing.
- Light and dark appearance.
- Responsive layout rules and mobile safe-area insets.
- Explicit default, pressed, focused, selected, disabled, loading, success, warning and error states.

## Motion implementation

The shared CSS currently includes page-entry fade/translate motion, section and card entrance, button press feedback, pointer hover elevation, navigation movement, alert entrance, skeleton shimmer and reduced-motion overrides. Motion timing and easing use shared CSS custom properties mirrored by Rust token constants.

The About, Privacy, Terms and Contact pages are shared Dioxus components. The patient and doctor applications consume the same token and component layer. App-specific clinical flows still contain some hand-authored RSX and need continued conversion to shared form, dialog, status and loading components.

This is CSS/WebView motion, not native Android or iOS animation APIs. Motion remains restrained around clinical tasks and must never imply that a call, payment or request succeeded before the backend confirms it.

## Current shared components

The design crate currently exports:
- SectionHeading
- StatusPill
- MetricCard
- InlineAlert
- EmptyState
- ChatBubble
- DocumentRow
- InformationPage
- ContactPage

The shared CSS layer also includes the primary/secondary button, card, list, field, navigation, alert, call panel and profile link patterns.

## Planned component work

1. Button and IconButton variants, including destructive and loading states.
2. TextField, SearchField, FieldLabel, HelperText and ValidationMessage.
3. Avatar and DoctorIdentity.
4. ListRow and SectionHeader.
5. BottomSheet and ConfirmationDialog.
6. Toast and InlineNotice.
7. Skeleton and ErrorState.
8. AttachmentThumbnail and AttachmentPreview.
9. AudioCallControls and CallStatus.
10. PrescriptionSummary and DocumentCard.

## Interaction conventions

- Prefer semantic components over one-off markup.
- Every actionable control needs a meaningful accessible name.
- Do not communicate state with colour alone.
- Preserve layout while controls load.
- Put validation errors next to the relevant field.
- Provide clear empty, offline, retry and failure states.
- Use touch targets suitable for mobile.
- Respect system text scaling and reduced-motion preferences.
- Avoid intrusive motion during clinical tasks.

## Healthcare-specific rules

- No ads on SOS, audio calls, in-call chat, prescriptions, payment or medical record screens.
- No video-call components. Consultations use audio only.
- In-call chat is persistent and separate from audio state.
- Selecting an existing photo uses the platform picker and does not require camera permission.
- Sensitive health data must not enter advertising SDKs or general analytics payloads.
- Doctor approval is required before any future AI-generated clinical content becomes part of a prescription or clinical record.
- Privacy and Terms screens are pre-release drafts and require legal review.
