-- The public directory is anonymous-read only. Authenticated doctors see their own rows via the owner policy.
drop policy if exists "public reads verified accepting doctors" on public.doctor_profiles;
create policy "public reads verified accepting doctors" on public.doctor_profiles for select to anon
 using(verification_status='verified' and is_accepting_requests=true);
drop policy if exists "public reads specialties of verified doctors" on public.doctor_specialties;
create policy "public reads specialties of verified doctors" on public.doctor_specialties for select to anon
 using(exists(select 1 from public.doctor_profiles p where p.id=doctor_id and p.verification_status='verified' and p.is_accepting_requests=true));
drop policy if exists "public reads service areas of verified doctors" on public.doctor_service_areas;
create policy "public reads service areas of verified doctors" on public.doctor_service_areas for select to anon
 using(exists(select 1 from public.doctor_profiles p where p.id=doctor_id and p.verification_status='verified' and p.is_accepting_requests=true));
notify pgrst,'reload schema';
