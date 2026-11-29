create extension if not exists postgis with schema extensions;

alter table public.doctor_service_areas
  add column if not exists center_geog extensions.geography(Point,4326),
  add column if not exists radius_km numeric(6,2) not null default 15;

alter table public.doctor_service_areas
  drop constraint if exists doctor_service_areas_radius_km_check;
alter table public.doctor_service_areas
  add constraint doctor_service_areas_radius_km_check
  check (radius_km >= 1 and radius_km <= 100);

create index if not exists doctor_service_areas_center_geog_gix
  on public.doctor_service_areas using gist(center_geog)
  where center_geog is not null;

comment on column public.doctor_service_areas.center_geog is
  'Doctor clinic or service-area centre. Patient coordinates are not stored here.';
comment on column public.doctor_service_areas.radius_km is
  'Maximum patient-to-service-area distance for location-based request matching.';

create or replace function public.upsert_doctor_service_area(
  p_locality text,
  p_city text,
  p_state text,
  p_latitude double precision,
  p_longitude double precision,
  p_radius_km numeric default 15
)
returns table(
  id uuid,
  locality text,
  city text,
  state text,
  country_code character,
  latitude double precision,
  longitude double precision,
  radius_km numeric
)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_doctor_id uuid := auth.uid();
  v_area_id uuid;
begin
  if v_doctor_id is null then
    raise exception 'Authentication is required';
  end if;
  if p_locality is null or length(btrim(p_locality)) < 2 or length(btrim(p_locality)) > 100
     or p_city is null or length(btrim(p_city)) < 2 or length(btrim(p_city)) > 100
     or p_state is null or length(btrim(p_state)) < 2 or length(btrim(p_state)) > 100 then
    raise exception 'Enter a valid locality, city and state';
  end if;
  if p_latitude is null or p_latitude < -90 or p_latitude > 90
     or p_longitude is null or p_longitude < -180 or p_longitude > 180 then
    raise exception 'A valid clinic/service-area location is required';
  end if;
  if p_radius_km is null or p_radius_km < 1 or p_radius_km > 100 then
    raise exception 'Service radius must be between 1 and 100 kilometres';
  end if;

  insert into public.doctor_service_areas as existing
    (doctor_id, locality, city, state, country_code, center_geog, radius_km)
  values
    (v_doctor_id, btrim(p_locality), btrim(p_city), btrim(p_state), 'IN',
     extensions.ST_SetSRID(extensions.ST_MakePoint(p_longitude, p_latitude), 4326)::extensions.geography,
     p_radius_km)
  on conflict (doctor_id, locality, city, state, country_code)
  do update set
    center_geog = excluded.center_geog,
    radius_km = excluded.radius_km
  returning existing.id into v_area_id;

  return query
  select a.id, a.locality, a.city, a.state, a.country_code,
    extensions.ST_Y(a.center_geog::extensions.geometry),
    extensions.ST_X(a.center_geog::extensions.geometry),
    a.radius_km
  from public.doctor_service_areas a
  where a.id = v_area_id and a.doctor_id = v_doctor_id;
end;
$$;

create or replace function public.list_my_doctor_service_areas()
returns table(
  id uuid,
  locality text,
  city text,
  state text,
  country_code character,
  latitude double precision,
  longitude double precision,
  radius_km numeric
)
language sql
security definer
set search_path = public, extensions, pg_temp
as $$
  select a.id, a.locality, a.city, a.state, a.country_code,
    case when a.center_geog is null then null else extensions.ST_Y(a.center_geog::extensions.geometry) end,
    case when a.center_geog is null then null else extensions.ST_X(a.center_geog::extensions.geometry) end,
    a.radius_km
  from public.doctor_service_areas a
  where a.doctor_id = auth.uid()
  order by a.created_at desc;
$$;

create or replace function public.find_nearby_verified_doctors(
  p_patient_latitude double precision,
  p_patient_longitude double precision,
  p_radius_km double precision default 30,
  p_specialty text default null
)
returns table(
  id uuid,
  full_name text,
  avatar_path text,
  bio text,
  years_experience smallint,
  specialty text,
  locality text,
  city text,
  state text,
  country_code character,
  distance_km double precision
)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_patient_point extensions.geography;
begin
  if p_patient_latitude is null or p_patient_latitude < -90 or p_patient_latitude > 90
     or p_patient_longitude is null or p_patient_longitude < -180 or p_patient_longitude > 180 then
    raise exception 'A valid patient location is required';
  end if;
  if p_radius_km is null or p_radius_km < 1 or p_radius_km > 100 then
    raise exception 'Search radius must be between 1 and 100 kilometres';
  end if;

  v_patient_point := extensions.ST_SetSRID(
    extensions.ST_MakePoint(p_patient_longitude, p_patient_latitude), 4326
  )::extensions.geography;

  return query
  select p.id, p.full_name, p.avatar_path, p.bio, p.years_experience,
    sp.specialty, nearest.locality, nearest.city, nearest.state, nearest.country_code,
    nearest.distance_m / 1000.0
  from public.doctor_profiles p
  join lateral (
    select min(s.specialty) as specialty
    from public.doctor_specialties s
    where s.doctor_id = p.id
      and (p_specialty is null or lower(s.specialty) = lower(p_specialty))
  ) sp on sp.specialty is not null
  join lateral (
    select a.locality, a.city, a.state, a.country_code,
      extensions.ST_Distance(a.center_geog, v_patient_point) as distance_m
    from public.doctor_service_areas a
    where a.doctor_id = p.id
      and a.center_geog is not null
      and extensions.ST_DWithin(a.center_geog, v_patient_point, p_radius_km * 1000.0)
    order by extensions.ST_Distance(a.center_geog, v_patient_point)
    limit 1
  ) nearest on true
  where p.verification_status = 'verified'
    and p.is_accepting_requests = true
    and exists (
      select 1 from public.doctor_availability a
      where a.doctor_id = p.id and a.is_enabled = true
        and a.weekday = extract(dow from (now() at time zone a.timezone))::smallint
        and (now() at time zone a.timezone)::time >= a.start_time
        and (now() at time zone a.timezone)::time < a.end_time
    )
  order by nearest.distance_m asc, p.created_at asc
  limit 100;
end;
$$;

drop function if exists public.create_matched_consultation_request(uuid,text,text,text,text,text);
drop function if exists public.create_matched_consultation_request(uuid,text,text,text,text,text,double precision,double precision);

create function public.create_matched_consultation_request(
 p_patient_id uuid,
 p_patient_display_name text,
 p_specialty text,
 p_patient_locality text,
 p_request_type text,
 p_symptoms_summary text,
 p_patient_latitude double precision default null,
 p_patient_longitude double precision default null
) returns table(request_id uuid,assigned_doctor_id uuid,request_status text,payment_status text)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
 v_doctor_id uuid;
 v_request_id uuid;
 v_status text;
 v_payment_status text;
 v_price integer := 20000;
 v_entitlement integer := 19000;
 v_fee integer := 1000;
 v_patient_point extensions.geography;
begin
 if p_request_type not in ('standard','emergency') then raise exception 'Invalid request type'; end if;
 if p_symptoms_summary is not null and char_length(p_symptoms_summary)>4000 then raise exception 'Symptoms summary is too long'; end if;
 if (p_patient_latitude is null) <> (p_patient_longitude is null) then
   raise exception 'Both patient latitude and longitude are required';
 end if;
 if p_patient_latitude is not null then
   if p_patient_latitude < -90 or p_patient_latitude > 90
      or p_patient_longitude < -180 or p_patient_longitude > 180 then
     raise exception 'Patient coordinates are invalid';
   end if;
   v_patient_point := extensions.ST_SetSRID(
     extensions.ST_MakePoint(p_patient_longitude,p_patient_latitude),4326
   )::extensions.geography;
 end if;

 if exists(select 1 from public.consultation_requests r
   where r.patient_id=p_patient_id
     and r.status in ('payment_pending','pending','offered','accepted','in_progress')
     and r.created_at>now()-interval '10 minutes') then
  raise exception 'An active consultation request already exists for this patient';
 end if;

 if p_request_type='standard' then
   v_status:='payment_pending';
   v_payment_status:='pending';
 else
   select p.id into v_doctor_id
   from public.doctor_profiles p
   where p.verification_status='verified'
     and p.is_accepting_requests=true
     and (p_specialty is null or exists(
       select 1 from public.doctor_specialties s
       where s.doctor_id=p.id and lower(s.specialty)=lower(p_specialty)
     ))
     and (
       (v_patient_point is not null and exists(
         select 1 from public.doctor_service_areas a
         where a.doctor_id=p.id
           and a.center_geog is not null
           and extensions.ST_DWithin(
             a.center_geog,
             v_patient_point,
             a.radius_km * 1000.0
           )
       ))
       or
       (v_patient_point is null and (
         p_patient_locality is null or exists(
           select 1 from public.doctor_service_areas a
           where a.doctor_id=p.id and lower(a.locality)=lower(p_patient_locality)
         )
       ))
     )
     and exists(
       select 1 from public.doctor_availability a
       where a.doctor_id=p.id and a.is_enabled=true
         and a.weekday=extract(dow from (now() at time zone a.timezone))::smallint
         and (now() at time zone a.timezone)::time>=a.start_time
         and (now() at time zone a.timezone)::time<a.end_time
     )
     and (select count(*) from public.consultation_requests r
       where r.doctor_id=p.id and r.status in ('offered','accepted','in_progress'))<p.max_concurrent_consultations
   order by
     case when v_patient_point is null then 0 else (
       select min(extensions.ST_Distance(a.center_geog,v_patient_point))
       from public.doctor_service_areas a
       where a.doctor_id=p.id and a.center_geog is not null
         and extensions.ST_DWithin(a.center_geog,v_patient_point,a.radius_km*1000.0)
     ) end asc,
     (select count(*) from public.consultation_requests r
       where r.doctor_id=p.id and r.status in ('offered','accepted','in_progress')) asc,
     p.created_at asc
   for update skip locked limit 1;

   v_status:=case when v_doctor_id is null then 'pending' else 'offered' end;
   v_payment_status:='deferred';
 end if;

 insert into public.consultation_requests(
   patient_id,patient_display_name,doctor_id,specialty,patient_locality,
   request_type,status,symptoms_summary,patient_price_paise,
   doctor_entitlement_paise,platform_fee_paise,payment_status
 )
 values(
   p_patient_id,left(p_patient_display_name,120),v_doctor_id,
   nullif(btrim(p_specialty),''),nullif(btrim(p_patient_locality),''),
   p_request_type,v_status,nullif(btrim(p_symptoms_summary),''),
   v_price,v_entitlement,v_fee,v_payment_status
 )
 returning id into v_request_id;

 return query select v_request_id,v_doctor_id,v_status,v_payment_status;
end;
$$;

revoke all on function public.create_matched_consultation_request(uuid,text,text,text,text,text,double precision,double precision) from public,anon,authenticated;
grant execute on function public.create_matched_consultation_request(uuid,text,text,text,text,text,double precision,double precision) to service_role;

revoke all on function public.upsert_doctor_service_area(text,text,text,double precision,double precision,numeric) from public, anon;
revoke all on function public.list_my_doctor_service_areas() from public, anon;
revoke all on function public.find_nearby_verified_doctors(double precision,double precision,double precision,text) from public;
grant execute on function public.upsert_doctor_service_area(text,text,text,double precision,double precision,numeric) to authenticated;
grant execute on function public.list_my_doctor_service_areas() to authenticated;
grant execute on function public.find_nearby_verified_doctors(double precision,double precision,double precision,text) to anon,authenticated;

notify pgrst,'reload schema';