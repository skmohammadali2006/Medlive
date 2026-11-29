# Medlive Design System

## Source and compatibility

Primary reference: [Meta Astryx](https://github.com/meta/astryx).

Astryx's primary published component system is built for React 19+ and StyleX. The Rust/Dioxus applications cannot import those React components directly. This project translates the publicly documented foundations and interaction conventions into a shared Rust design-system crate and a shared CSS token layer.

This is an adaptation, not a claim that the Astryx package itself runs in Dioxus. Do not copy large component implementations from the upstream repository. Reuse the documented public design principles and token concepts, and keep this project's own component implementation and tests.

## Foundations

- Semantic colours for accent, surfaces, text, borders, status and overlays.
- A 4px base spacing unit.
- A semantic radius ladder: inner, element, container and page.
- A consistent type scale and system font fallback.
- Elevation tokens with subtle shadows.
- Motion tokens and reduced-motion support.
- Light and dark appearance.
- Responsive layout rules and safe-area insets on mobile.
- Explicit states: default, pressed, focused, selected, disabled, loading, success, warning and error.

## Motion implementation

The shared CSS layer currently includes page-entry fade/translate animation, section entrance, button press feedback, card hover elevation on pointer devices, active navigation indicator movement, alert entrance and skeleton shimmer. Durations and easing use shared CSS custom properties mirrored by Rust constants. Reduced-motion preferences disable these animations and transitions.

This is CSS motion in the Dioxus WebView, not native Android or iOS animation APIs. Dioxus documents CSS animation support in its mobile WebView target; it does not provide native Android animation/widget parity. Motion should remain restrained around clinical tasks and must not imply that a call or request is active before the backend confirms it.

## Interaction conventions

- Prefer semantic components over one-off markup.
- Every actionable control needs a meaningful accessible name.
- Do not communicate state with colour alone.
- Preserve layout while controls load.
- Give validation errors next to the relevant field.
- Provide clear empty, offline, retry and failure states.
- Use touch targets suitable for mobile.
- Respect system text scaling and reduced-motion preferences.
- Avoid intrusive motion and transient overlays during clinical tasks.

## Healthcare-specific rules

- No advertisements on SOS, audio call, in-call chat, prescription, payment or medical record screens.
- No video-call components. Medlive consultations use audio only.
- In-call chat is a separate, persistent channel. It supports text and authorised image/document attachments.
- Photo selection uses the platform picker. The app does not need camera permission merely to attach an existing photo.
- Sensitive health data must not enter advertising SDKs or analytics payloads.
- Doctor approval is required before AI-generated clinical notes or prescription suggestions become part of the signed clinical record.

## Shared components to implement

1. Button: primary, secondary, quiet and destructive variants.
2. IconButton: labelled icon-only controls.
3. Card and Surface.
4. TextField and SearchField.
5. FieldLabel, HelperText and ValidationMessage.
6. StatusPill and InlineAlert.
7. Avatar and DoctorIdentity.
8. ListRow and SectionHeader.
9. TabBar and NavigationItem.
10. BottomSheet and ConfirmationDialog.
11. Toast and InlineNotice.
12. Skeleton and LoadingIndicator.
13. EmptyState and ErrorState.
14. AttachmentThumbnail and AttachmentPreview.
15. AudioCallControls and CallStatus.
16. ChatMessageBubble and Composer.
17. PrescriptionSummary and DocumentCard.

The current shared crate contains SectionHeading, StatusPill and MetricCard. The additional components above remain planned. Both applications share the token layer and CSS motion rules.
