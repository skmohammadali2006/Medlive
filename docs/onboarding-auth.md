# Medlive onboarding and authentication

## Connected projects

The repository is configured for two separate Supabase projects:

- Medlive patient project: `psfbuzkgbvusqmiogrmt`
- Medlive Doctor project: `tmnweivuerlpjypoddsd`

The corresponding project URLs and publishable keys are shown in `.env.example`. Copy that file to the repository-root `.env` for local builds. Keep the keys matched to their project. Both keys are publishable client identifiers. No service-role or secret key belongs in either application.

## Patient app

- Email/password registration and sign-in.
- Email confirmation pending state.
- Password recovery email request.
- First-time patient profile completion and profile editing.
- Phone normalization and locality capture.
- Versioned Terms and Privacy consent-event writes after authenticated profile completion.
- Patient-owned profile, consent, health-record metadata and favourites use RLS.

The in-app password-recovery email request is connected. The app still needs the deep-link callback and final password-change screen.

## Doctor app

- Email/password registration and sign-in.
- Professional profile creation and editing.
- Medical registration number and council details.
- Credential upload to the private R2 broker path.
- Verification state is controlled outside the doctor client. A doctor cannot self-approve.

## Database security

The SQL migrations in `supabase/sql/` are applied to the matching live project. Patient profile and consent records are owner-scoped. Health-record metadata and saved doctors use patient ownership policies. Doctor profile, credential metadata, service areas, availability, assigned requests, clinical notes and prescriptions use doctor-specific grants and RLS.

Cross-project Edge Functions validate the token against its originating Auth project before accessing another project's records. Their service-role credentials remain in the Edge Function runtime. No service-role key is embedded in Rust source or the app binary.

## Authentication settings

- Enable email/password authentication in both projects.
- Keep email confirmation enabled during the pilot.
- Configure production SMTP before public registration.
- Set Site URL and allowed redirect URLs for each project.
- Add the mobile email-confirmation and recovery deep-link callback before relying on those flows in production.

The collected phone number is contact information only. SMS verification is not implemented.

## Session security limitation

The current Rust apps keep access and refresh tokens in application memory. They do not write tokens to browser local storage or plaintext files. Users must sign in again after a full app restart. A native Android Keystore and iOS Keychain session vault remains a release blocker. It must account for refresh-token rotation, logout, app restart, device loss and server-side session revocation.

## Consent and legal pages

The apps expose About, Privacy Policy, Terms and Conditions and Contact us pages. The Privacy Policy and Terms are pre-release drafts, not approved legal documents. They must be reviewed and completed with the operating entity's legal name, jurisdiction, registered address, privacy contact, retention periods and effective date before public launch.

The patient app records the draft policy identifiers `medlive-terms-draft-v1` and `medlive-privacy-draft-v1`. These are development versions. Replace them with legally reviewed versions before production.

## Validation checklist

Test registration and email confirmation, wrong passwords, expired tokens, password recovery, network loss, duplicate registration, profile upsert, sign-out, token refresh and RLS isolation using two separate patient accounts. Repeat doctor tests using two separate doctor accounts and confirm that one doctor cannot read another doctor's private profile, credentials, notes or requests.
