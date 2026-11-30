-- Fix PL/pgSQL ambiguity between the RETURNS TABLE output variable
-- "locality" and public.doctor_service_areas.locality in the upsert conflict target.
-- This migration is safe to re-run.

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
#variable_conflict use_column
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

revoke all on function public.upsert_doctor_service_area(text,text,text,double precision,double precision,numeric) from public, anon;
grant execute on function public.upsert_doctor_service_area(text,text,text,double precision,double precision,numeric) to authenticated;

notify pgrst, 'reload schema';
