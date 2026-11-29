# Storage and audio-call deployment setup

This guide covers server-side secrets and device validation. The values below must never be committed to Git or compiled into either mobile app.

## Cloudflare R2

A private Cloudflare R2 bucket named `medlive-private-files` has been created in the APAC region.

Create an R2 API token scoped to this bucket only, with object read/write access. Add these secrets to the **Medlive Doctor** Supabase project's Edge Function secrets:

- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET_NAME=medlive-private-files`

Use the Supabase dashboard's Edge Function Secrets section, or set the secrets using the Supabase CLI:

```bash
supabase secrets set \
  R2_ACCOUNT_ID="<cloudflare-account-id>" \
  R2_ACCESS_KEY_ID="<bucket-scoped-access-key-id>" \
  R2_SECRET_ACCESS_KEY="<bucket-scoped-secret-access-key>" \
  R2_BUCKET_NAME="medlive-private-files" \
  --project-ref tmnweivuerlpjypoddsd
```

Do not use an account-wide key where a bucket-scoped token is available. Do not expose the R2 secret access key to an app or to a user.

## Cloudflare TURN for audio calls

Create a Cloudflare Calls TURN key with permission to generate TURN credentials. Add these secrets to the same Doctor Supabase project:

- `TURN_KEY_ID`
- `TURN_KEY_API_TOKEN`

Example:

```bash
supabase secrets set \
  TURN_KEY_ID="<cloudflare-turn-key-id>" \
  TURN_KEY_API_TOKEN="<cloudflare-turn-api-token>" \
  --project-ref tmnweivuerlpjypoddsd
```

The audio-call Edge Function requests short-lived ICE server credentials from Cloudflare. The TURN API token is only used in the server environment. Do not put it in `.env`, Rust source, WebView JavaScript or an app binary.

## Supabase environment

Both mobile builds read the matching project's URL and publishable key from the workspace-root `.env`. Copy `.env.example` to `.env` and keep all non-publishable secrets out of that file.

The Doctor Edge Functions also rely on the platform-provided `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` environment values. Those values must remain server-side.

## Deploying updated Edge Functions

The R2 file broker and audio-call broker are deployed to the Doctor project. After code changes, redeploy the matching function from the repository:

```bash
supabase functions deploy r2-files --project-ref tmnweivuerlpjypoddsd
supabase functions deploy consultation-chat --project-ref tmnweivuerlpjypoddsd
supabase functions deploy audio-call --project-ref tmnweivuerlpjypoddsd
```

## Device verification before release

Use one patient account and one verified doctor account on two physical devices. Test at minimum:

1. Patient uploads a PDF, JPEG and PNG health record, views each, then deletes one.
2. Doctor uploads a credential and can open it. The patient cannot access it.
3. Doctor issues a prescription and the patient can open the generated PDF.
4. Patient sends an image/document in consultation chat. Only the consultation participants can open it.
5. Patient starts an audio call and doctor accepts. Repeat with doctor initiating.
6. Deny microphone access, then grant it in system settings and retry.
7. Test Wi-Fi-to-cellular handover, ICE restart, Bluetooth headset, app background/foreground and hang-up.
8. Confirm no camera permission or video track is requested.
9. Confirm TURN fallback works on restrictive NAT/mobile networks.
10. Confirm stale calls expire and old calls cannot inject signals into a new room.

This environment cannot perform real Android/iOS microphone capture or two-device audio testing. Do not mark live calling production-ready until those tests pass.
