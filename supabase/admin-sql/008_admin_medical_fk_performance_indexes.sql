-- Apply only to the Medlive Admin Control Plane production Supabase project.
-- Index grant/audit foreign-key columns used by break-glass access review.

create index if not exists admin_medical_access_audit_grant_id_idx
  on public.admin_medical_access_audit (grant_id)
  where grant_id is not null;

create index if not exists admin_medical_access_grants_approved_by_idx
  on public.admin_medical_access_grants (approved_by)
  where approved_by is not null;

create index if not exists admin_medical_access_grants_requested_by_idx
  on public.admin_medical_access_grants (requested_by);

create index if not exists admin_medical_access_grants_revoked_by_idx
  on public.admin_medical_access_grants (revoked_by)
  where revoked_by is not null;

create index if not exists admin_medical_decrypt_challenges_admin_user_id_idx
  on public.admin_medical_decrypt_challenges (admin_user_id);

create index if not exists admin_medical_decrypt_challenges_grant_id_idx
  on public.admin_medical_decrypt_challenges (grant_id);

notify pgrst, 'reload schema';
