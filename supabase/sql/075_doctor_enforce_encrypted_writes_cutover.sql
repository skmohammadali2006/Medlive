-- DEFERRED CUTOVER ONLY — Apply ONLY to the Medlive Doctor Supabase project
-- AFTER compatible Doctor/Patient apps, Edge Functions, and encrypted backfills are deployed.
-- Strips direct client plaintext INSERT/UPDATE grants without re-running monolithic 057 DDL.

revoke insert, update on public.consultation_messages from public, anon, authenticated;
revoke insert (consultation_id, sender_id, message_type, body, storage_path)
  on table public.consultation_messages from public, anon, authenticated;
revoke update (message_type, body, storage_path)
  on table public.consultation_messages from public, anon, authenticated;
grant select on public.consultation_messages to authenticated;

revoke insert, update on public.doctor_profiles from public, anon, authenticated;
revoke insert (phone, registration_number, registration_council, profile_encrypted)
  on public.doctor_profiles from public, anon, authenticated;
revoke update (phone, registration_number, registration_council, profile_encrypted)
  on table public.doctor_profiles from public, anon, authenticated;
revoke insert on public.doctor_credentials from public, anon, authenticated;
revoke insert (doctor_id, credential_type, title, storage_path)
  on public.doctor_credentials from public, anon, authenticated;
grant select on public.doctor_credentials to authenticated;
grant select on public.doctor_profiles to authenticated;
grant insert (id, full_name, bio, years_experience, max_concurrent_consultations)
  on public.doctor_profiles to authenticated;
grant update (full_name, bio, years_experience, is_accepting_requests, max_concurrent_consultations)
  on public.doctor_profiles to authenticated;

revoke insert, update on public.clinical_notes from public, anon, authenticated;
revoke insert (subjective, objective, assessment, plan, ai_draft)
  on table public.clinical_notes from public, anon, authenticated;
revoke update (subjective, objective, assessment, plan, ai_draft, updated_at)
  on table public.clinical_notes from public, anon, authenticated;
grant insert (consultation_id, doctor_id) on public.clinical_notes to authenticated;

revoke insert, update on public.prescriptions from public, anon, authenticated;
revoke insert (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
revoke update (diagnosis, medicines, instructions, follow_up_on)
  on table public.prescriptions from public, anon, authenticated;
grant insert (id, consultation_id, doctor_id, patient_id) on public.prescriptions to authenticated;

notify pgrst, 'reload schema';
