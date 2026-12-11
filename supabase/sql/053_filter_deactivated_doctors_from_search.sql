-- Exclude deactivated doctor accounts from public nearby-doctor search.
-- Apply to the Medlive Doctor Supabase project after 042_security_integrity_hardening.sql.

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
as $function$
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
    and coalesce(p.account_status, 'active') = 'active'
    and p.deactivated_at is null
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
$function$;

revoke all on function public.find_nearby_verified_doctors(double precision,double precision,double precision,text) from public;
grant execute on function public.find_nearby_verified_doctors(double precision,double precision,double precision,text) to anon, authenticated;

notify pgrst, 'reload schema';
