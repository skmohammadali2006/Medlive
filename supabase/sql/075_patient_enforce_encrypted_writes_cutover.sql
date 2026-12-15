-- DEFERRED CUTOVER ONLY — Apply ONLY to the Medlive Patient Supabase project
-- AFTER compatible Patient apps, Edge Functions, and encrypted backfills are deployed.
-- Strips direct client plaintext INSERT/UPDATE grants without re-running monolithic 057 DDL.

revoke insert, update on table public.patient_profiles from public, anon, authenticated;
revoke insert (full_name, phone, date_of_birth, locality, profile_encrypted)
  on table public.patient_profiles from public, anon, authenticated;
revoke update (full_name, phone, date_of_birth, locality, profile_encrypted)
  on table public.patient_profiles from public, anon, authenticated;
grant select on table public.patient_profiles to authenticated;
grant update (preferred_language) on table public.patient_profiles to authenticated;

revoke insert, update on table public.patient_health_records from public, anon, authenticated;
grant select, delete on table public.patient_health_records to authenticated;

notify pgrst, 'reload schema';
