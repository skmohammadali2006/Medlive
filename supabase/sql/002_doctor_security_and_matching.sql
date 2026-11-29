-- Security hardening, indexes, and patient-to-doctor request broker.
revoke update on public.doctor_profiles from authenticated;
grant update (full_name,phone,avatar_path,bio,years_experience,is_accepting_requests,max_concurrent_consultations) on public.doctor_profiles to authenticated;
revoke insert on public.doctor_profiles from authenticated;
grant insert (id,full_name,phone,avatar_path,bio,years_experience,registration_number,registration_council,max_concurrent_consultations) on public.doctor_profiles to authenticated;
drop policy if exists "doctor creates own profile" on public.doctor_profiles;
drop policy if exists "doctor creates own pending profile" on public.doctor_profiles;
create policy "doctor creates own pending profile" on public.doctor_profiles for insert to authenticated
 with check((select auth.uid())=id and verification_status='pending' and is_accepting_requests=false);
drop policy if exists "doctor updates own profile" on public.doctor_profiles;
drop policy if exists "doctor updates own profile safely" on public.doctor_profiles;
create policy "doctor updates own profile safely" on public.doctor_profiles for update to authenticated
 using((select auth.uid())=id) with check((select auth.uid())=id and (is_accepting_requests=false or verification_status='verified'));

revoke insert on public.doctor_credentials from authenticated;
grant insert (doctor_id,credential_type,title,storage_path) on public.doctor_credentials to authenticated;
revoke update on public.consultation_requests from authenticated;
grant update (status,accepted_at,completed_at) on public.consultation_requests to authenticated;
drop policy if exists "public reads verified accepting doctors" on public.doctor_profiles;
create policy "public reads verified accepting doctors" on public.doctor_profiles for select to anon
 using(verification_status='verified' and is_accepting_requests=true);
grant select (id,full_name,avatar_path,bio,years_experience,verification_status,is_accepting_requests) on public.doctor_profiles to anon;
grant select on public.doctor_profiles to authenticated;
drop policy if exists "public reads specialties of verified doctors" on public.doctor_specialties;
create policy "public reads specialties of verified doctors" on public.doctor_specialties for select to anon
 using(exists(select 1 from public.doctor_profiles p where p.id=doctor_id and p.verification_status='verified' and p.is_accepting_requests=true));
grant select on public.doctor_specialties to anon,authenticated;
drop policy if exists "public reads service areas of verified doctors" on public.doctor_service_areas;
create policy "public reads service areas of verified doctors" on public.doctor_service_areas for select to anon,authenticated
 using(exists(select 1 from public.doctor_profiles p where p.id=doctor_id and p.verification_status='verified' and p.is_accepting_requests=true));
grant select on public.doctor_service_areas to anon,authenticated;

create index if not exists audio_call_sessions_doctor_idx on public.audio_call_sessions(doctor_id);
create index if not exists clinical_notes_consultation_idx on public.clinical_notes(consultation_id);
create index if not exists clinical_notes_doctor_idx on public.clinical_notes(doctor_id);
create index if not exists doctor_availability_doctor_idx on public.doctor_availability(doctor_id);
create index if not exists doctor_credentials_doctor_idx on public.doctor_credentials(doctor_id);
create index if not exists doctor_ledger_consultation_idx on public.doctor_ledger_entries(consultation_id);
create index if not exists prescriptions_consultation_idx on public.prescriptions(consultation_id);
create index if not exists prescriptions_doctor_idx on public.prescriptions(doctor_id);

create or replace function public.stamp_consultation_status()
returns trigger language plpgsql as $$
begin
 if new.status='accepted' and old.status is distinct from new.status then new.accepted_at:=coalesce(new.accepted_at,now()); end if;
 if new.status='completed' and old.status is distinct from new.status then new.completed_at:=coalesce(new.completed_at,now()); end if;
 return new;
end; $$;
drop trigger if exists consultation_status_timestamp on public.consultation_requests;
create trigger consultation_status_timestamp before update of status on public.consultation_requests
 for each row execute function public.stamp_consultation_status();

create or replace function public.create_matched_consultation_request(
 p_patient_id uuid,p_patient_display_name text,p_specialty text,p_patient_locality text,p_request_type text,p_symptoms_summary text
) returns table(request_id uuid,assigned_doctor_id uuid,request_status text)
language plpgsql set search_path=public as $$
declare v_doctor_id uuid; v_request_id uuid; v_status text; v_price integer; v_entitlement integer; v_fee integer;
begin
 if p_request_type not in ('standard','emergency') then raise exception 'Invalid request type'; end if;
 if p_symptoms_summary is not null and char_length(p_symptoms_summary)>4000 then raise exception 'Symptoms summary is too long'; end if;
 if exists(select 1 from public.consultation_requests r where r.patient_id=p_patient_id and r.status in ('pending','offered','accepted','in_progress') and r.created_at>now()-interval '10 minutes') then
  raise exception 'An active consultation request already exists for this patient';
 end if;
 select p.id into v_doctor_id from public.doctor_profiles p
 where p.verification_status='verified' and p.is_accepting_requests=true
 and (p_specialty is null or exists(select 1 from public.doctor_specialties s where s.doctor_id=p.id and lower(s.specialty)=lower(p_specialty)))
 and (p_patient_locality is null or exists(select 1 from public.doctor_service_areas a where a.doctor_id=p.id and lower(a.locality)=lower(p_patient_locality)))
 and (select count(*) from public.consultation_requests r where r.doctor_id=p.id and r.status in ('offered','accepted','in_progress'))<p.max_concurrent_consultations
 order by (select count(*) from public.consultation_requests r where r.doctor_id=p.id and r.status in ('offered','accepted','in_progress')),p.created_at
 for update skip locked limit 1;
 v_status:=case when v_doctor_id is null then 'pending' else 'offered' end;
 if p_request_type='emergency' then v_price:=0;v_entitlement:=0;v_fee:=0; else v_price:=20000;v_entitlement:=19000;v_fee:=1000; end if;
 insert into public.consultation_requests(patient_id,patient_display_name,doctor_id,specialty,patient_locality,request_type,status,symptoms_summary,patient_price_paise,doctor_entitlement_paise,platform_fee_paise)
 values(p_patient_id,left(p_patient_display_name,120),v_doctor_id,nullif(btrim(p_specialty),''),nullif(btrim(p_patient_locality),''),p_request_type,v_status,nullif(btrim(p_symptoms_summary),''),v_price,v_entitlement,v_fee)
 returning id into v_request_id;
 return query select v_request_id,v_doctor_id,v_status;
end; $$;
revoke all on function public.create_matched_consultation_request(uuid,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.create_matched_consultation_request(uuid,text,text,text,text,text) to service_role;
notify pgrst,'reload schema';
