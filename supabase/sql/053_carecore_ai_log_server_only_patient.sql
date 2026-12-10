-- 053: Prevent clients from forging CareCore AI conversation logs.
-- Apply only to the Medlive Patient Supabase project after 022_patient_carecore_ai_logs.sql.

drop policy if exists "patient logs own carecore ai interaction" on public.carecore_ai_logs;
revoke insert, update, delete on public.carecore_ai_logs from anon, authenticated;
grant select on public.carecore_ai_logs to authenticated;
grant insert, select on public.carecore_ai_logs to service_role;

notify pgrst, 'reload schema';
