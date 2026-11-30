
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

-- Internal dispatch runs only with service_role privileges. Permit it to move
-- a pending request to offered, while keeping patient/doctor transitions locked.
CREATE OR REPLACE FUNCTION public.enforce_consultation_status_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
BEGIN
  IF new.status IS NOT DISTINCT FROM old.status THEN RETURN new; END IF;
  IF v_role = 'service_role' THEN
    IF (old.status = 'payment_pending' AND new.status IN ('pending','cancelled'))
       OR (old.status = 'pending' AND new.status IN ('offered','cancelled'))
       OR (old.status = 'offered' AND new.status IN ('pending','cancelled'))
       OR (old.status = 'declined' AND new.status IN ('pending','cancelled')) THEN
      RETURN new;
    END IF;
  END IF;
  IF old.status = 'offered' AND new.status IN ('accepted','declined') THEN
    IF old.offer_expires_at IS NULL OR old.offer_expires_at <= now() THEN RAISE EXCEPTION 'This doctor offer has expired'; END IF;
    IF auth.uid() IS DISTINCT FROM old.doctor_id THEN RAISE EXCEPTION 'Only the currently assigned doctor can respond to this offer'; END IF;
    IF new.doctor_id IS DISTINCT FROM old.doctor_id THEN RAISE EXCEPTION 'The assigned doctor cannot be changed while responding to an offer'; END IF;
    IF new.status = 'accepted' AND NOT EXISTS (SELECT 1 FROM public.doctor_profiles p WHERE p.id = old.doctor_id AND p.verification_status = 'verified') THEN RAISE EXCEPTION 'A verified doctor is required to accept a request'; END IF;
    new.offer_expires_at := NULL;
    RETURN new;
  END IF;
  IF old.status = 'accepted' AND new.status = 'in_progress' THEN RETURN new; END IF;
  IF old.status = 'in_progress' AND new.status = 'completed' THEN RETURN new; END IF;
  RAISE EXCEPTION 'Invalid consultation status transition: % -> %', old.status, new.status;
END;
$$;

DO $migration$
DECLARE v_def text;
BEGIN
  SELECT pg_get_functiondef('public.offer_next_doctor(uuid,integer)'::regprocedure) INTO v_def;
  IF position('perform set_config(''request.jwt.claim.role'',''service_role'',true);' in v_def) = 0 THEN
    v_def := replace(v_def, E'begin\n', E'begin\n  perform set_config(''request.jwt.claim.role'',''service_role'',true);\n');
    EXECUTE v_def;
  END IF;
END;
$migration$;
