-- Match emergency requests only to verified doctors whose current
-- local time falls inside an enabled recurring availability window.
create or replace function public.require_doctor_availability_before_online()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.is_accepting_requests = true and not exists (
    select 1 from public.doctor_availability a
    where a.doctor_id = new.id and a.is_enabled = true
  ) then
    raise exception 'Add at least one enabled weekly availability window before going online';
  end if;
  return new;
end;
$$;
drop trigger if exists doctor_online_requires_availability on public.doctor_profiles;
create trigger doctor_online_requires_availability
before update of is_accepting_requests on public.doctor_profiles
for each row execute function public.require_doctor_availability_before_online();

drop function if exists public.create_matched_consultation_request(uuid,text,text,text,text,text);
create function public.create_matched_consultation_request(
 p_patient_id uuid,p_patient_display_name text,p_specialty text,p_patient_locality text,p_request_type text,p_symptoms_summary text
) returns table(request_id uuid,assigned_doctor_id uuid,request_status text,payment_status text)
language plpgsql set search_path=public as $$
declare v_doctor_id uuid; v_request_id uuid; v_status text; v_payment_status text; v_price integer; v_entitlement integer; v_fee integer;
begin
 if p_request_type not in ('standard','emergency') then raise exception 'Invalid request type'; end if;
 if p_symptoms_summary is not null and char_length(p_symptoms_summary)>4000 then raise exception 'Symptoms summary is too long'; end if;
 if exists(select 1 from public.consultation_requests r where r.patient_id=p_patient_id and r.status in ('payment_pending','pending','offered','accepted','in_progress') and r.created_at>now()-interval '10 minutes') then
  raise exception 'An active consultation request already exists for this patient';
 end if;
 if p_request_type='standard' then
   v_status:='payment_pending'; v_payment_status:='pending'; v_price:=20000; v_entitlement:=19000; v_fee:=1000;
 else
   select p.id into v_doctor_id
   from public.doctor_profiles p
   where p.verification_status='verified'
     and p.is_accepting_requests=true
     and (p_specialty is null or exists(select 1 from public.doctor_specialties s where s.doctor_id=p.id and lower(s.specialty)=lower(p_specialty)))
     and (p_patient_locality is null or exists(select 1 from public.doctor_service_areas a where a.doctor_id=p.id and lower(a.locality)=lower(p_patient_locality)))
     and exists(
       select 1 from public.doctor_availability a
       where a.doctor_id=p.id and a.is_enabled=true
         and a.weekday=extract(dow from (now() at time zone a.timezone))::smallint
         and (now() at time zone a.timezone)::time >= a.start_time
         and (now() at time zone a.timezone)::time < a.end_time
     )
     and (select count(*) from public.consultation_requests r where r.doctor_id=p.id and r.status in ('offered','accepted','in_progress'))<p.max_concurrent_consultations
   order by (select count(*) from public.consultation_requests r where r.doctor_id=p.id and r.status in ('offered','accepted','in_progress')),p.created_at
   for update skip locked limit 1;
   v_status:=case when v_doctor_id is null then 'pending' else 'offered' end;
   v_payment_status:='deferred'; v_price:=20000; v_entitlement:=19000; v_fee:=1000;
 end if;
 insert into public.consultation_requests(patient_id,patient_display_name,doctor_id,specialty,patient_locality,request_type,status,symptoms_summary,patient_price_paise,doctor_entitlement_paise,platform_fee_paise,payment_status)
 values(p_patient_id,left(p_patient_display_name,120),v_doctor_id,nullif(btrim(p_specialty),''),nullif(btrim(p_patient_locality),''),p_request_type,v_status,nullif(btrim(p_symptoms_summary),''),v_price,v_entitlement,v_fee,v_payment_status)
 returning id into v_request_id;
 return query select v_request_id,v_doctor_id,v_status,v_payment_status;
end; $$;
revoke all on function public.create_matched_consultation_request(uuid,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.create_matched_consultation_request(uuid,text,text,text,text,text) to service_role;
notify pgrst,'reload schema';
