export interface Env {
  ENVIRONMENT?: string;
  ALLOW_DEV_ACCESS_BYPASS?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  CF_ACCESS_MFA_ENFORCED?: string;
  CF_ACCESS_IDENTITY_EMAIL_SECRET?: string;
  ADMIN_IDENTITY_EMAIL_SECRET?: string;
  CF_ACCESS_IDENTITY_SUB_SECRET?: string;
  ALLOWED_ADMIN_ORIGINS?: string;

  // Dedicated 3rd Supabase project: Medlive Admin Control Plane
  ADMIN_SUPABASE_URL?: string;
  ADMIN_SUPABASE_SERVICE_ROLE_KEY?: string;

  // Existing app backends (server-side secrets only — NEVER sent to browser)
  PATIENT_SUPABASE_URL?: string;
  PATIENT_SUPABASE_SERVICE_ROLE_KEY?: string;
  DOCTOR_SUPABASE_URL?: string;
  DOCTOR_SUPABASE_SERVICE_ROLE_KEY?: string;

  // Optional integration indicators (checked for presence only; raw values never returned)
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_BUCKET_NAME?: string;
  PAYMENT_PROVIDER_WEBHOOK_SECRET?: string;
  FCM_SERVICE_ACCOUNT_JSON?: string;
}
