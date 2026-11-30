
-- Availability is controlled only by doctor_profiles.is_accepting_requests.
-- Doctors can go online/offline at any time. Weekly schedules are not part
-- of request matching and are not required to enable the online toggle.
DROP TRIGGER IF EXISTS doctor_online_requires_availability ON public.doctor_profiles;

CREATE OR REPLACE FUNCTION public.require_doctor_availability_before_online()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  RETURN NEW;
END;
$$;

DO $migration$
DECLARE
  v_def text;
  v_old text;
BEGIN
  SELECT pg_get_functiondef('public.offer_next_doctor(uuid,integer)'::regprocedure) INTO v_def;
  v_old := $old$    and exists (
      select 1 from public.doctor_availability da
      where da.doctor_id = p.id
        and da.is_enabled = true
        and da.weekday = extract(dow from (now() at time zone da.timezone))::smallint
        and (now() at time zone da.timezone)::time >= da.start_time
        and (now() at time zone da.timezone)::time < da.end_time
    )
$old$;
  IF position(v_old in v_def) = 0 THEN
    RAISE EXCEPTION 'Could not locate schedule filter in offer_next_doctor';
  END IF;
  v_def := replace(v_def, v_old, '');
  v_def := replace(v_def,
    'lower(sa.locality) = lower(v_request.patient_locality)',
    'lower(sa.locality) = lower(btrim(split_part(v_request.patient_locality, '','', 1)))');
  EXECUTE v_def;

  SELECT pg_get_functiondef('public.find_nearby_verified_doctors(double precision,double precision,double precision,text)'::regprocedure) INTO v_def;
  v_old := $old$  where p.verification_status = 'verified'
    and p.is_accepting_requests = true
    and exists (
      select 1 from public.doctor_availability a
      where a.doctor_id = p.id and a.is_enabled = true
        and a.weekday = extract(dow from (now() at time zone a.timezone))::smallint
        and (now() at time zone a.timezone)::time >= a.start_time
        and (now() at time zone a.timezone)::time < a.end_time
    )
$old$;
  IF position(v_old in v_def) = 0 THEN
    RAISE EXCEPTION 'Could not locate schedule filter in find_nearby_verified_doctors';
  END IF;
  v_def := replace(v_def, v_old,
    $new$  where p.verification_status = 'verified'
    and p.is_accepting_requests = true
$new$);
  EXECUTE v_def;
END;
$migration$;

NOTIFY pgrst, 'reload schema';
