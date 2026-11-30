-- Live location instant call dispatch, status transition fixes, specialty fallback,
-- nearest online doctor summary, and post-care UPI checkout support.
-- Apply only to the dedicated Medlive Doctor Supabase project after migration 026_online_status_matching.sql.

alter table public.consultation_requests
  add column if not exists allow_specialty_fallback boolean not null default true;

create or replace function public.enforce_consultation_status_transition()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_internal text := coalesce(current_setting('medlive.internal_dispatch', true), '');
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  if v_role = 'service_role' or v_internal = 'on' then
    if (old.status = 'payment_pending' and new.status in ('pending', 'offered', 'cancelled', 'expired'))
       or (old.status = 'pending' and new.status in ('offered', 'cancelled', 'expired'))
       or (old.status = 'offered' and new.status in ('pending', 'cancelled', 'expired'))
       or (old.status = 'declined' and new.status in ('pending', 'offered', 'cancelled', 'expired')) then
      return new;
    end if;
  else
    if auth.uid() is distinct from old.doctor_id then
      raise exception 'Only the assigned doctor can change consultation status';
    end if;
  end if;

  if old.status = 'offered' and new.status in ('accepted', 'declined') then
    if old.offer_expires_at is null or old.offer_expires_at <= now() then
      raise exception 'This doctor offer has expired';
    end if;
    if auth.uid() is distinct from old.doctor_id then
      raise exception 'Only the currently assigned doctor can respond to this offer';
    end if;
    if new.doctor_id is distinct from old.doctor_id then
      raise exception 'The assigned doctor cannot be changed while responding to an offer';
    end if;
    if new.status = 'accepted' and not exists (
      select 1 from public.doctor_profiles p
      where p.id = old.doctor_id and p.verification_status = 'verified'
    ) then
      raise exception 'A verified doctor is required to accept a request';
    end if;
    new.offer_expires_at := null;
    return new;
  end if;

  if old.status = 'accepted' and new.status = 'in_progress' then
    return new;
  end if;

  if old.status = 'in_progress' and new.status = 'completed' then
    return new;
  end if;

  raise exception 'Invalid consultation status transition: % -> %', old.status, new.status;
end;
$$;

drop trigger if exists enforce_consultation_status_transition on public.consultation_requests;
create trigger enforce_consultation_status_transition
before update of status on public.consultation_requests
for each row execute function public.enforce_consultation_status_transition();

drop function if exists public.create_matched_consultation_request(uuid,text,text,text,text,text,double precision,double precision);
drop function if exists public.create_matched_consultation_request(uuid,text,text,text,text,text,double precision,double precision,boolean,boolean);

create or replace function public.create_matched_consultation_request(
  p_patient_id uuid,
  p_patient_display_name text,
  p_specialty text,
  p_patient_locality text,
  p_request_type text,
  p_symptoms_summary text,
  p_patient_latitude double precision default null,
  p_patient_longitude double precision default null,
  p_immediate_dispatch boolean default false,
  p_allow_specialty_fallback boolean default true
)
returns table(request_id uuid, assigned_doctor_id uuid, request_status text, payment_status text)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_request_id uuid;
  v_status text;
  v_payment_status text;
  v_location extensions.geography;
begin
  if p_request_type not in ('standard', 'emergency') then
    raise exception 'Invalid request type';
  end if;
  if p_symptoms_summary is not null and char_length(p_symptoms_summary) > 4000 then
    raise exception 'Symptoms summary is too long';
  end if;
  if (p_patient_latitude is null) <> (p_patient_longitude is null) then
    raise exception 'Both patient latitude and longitude are required';
  end if;
  if p_patient_latitude is not null then
    if p_patient_latitude < -90 or p_patient_latitude > 90
       or p_patient_longitude < -180 or p_patient_longitude > 180 then
      raise exception 'Patient coordinates are invalid';
    end if;
    v_location := extensions.ST_SetSRID(
      extensions.ST_MakePoint(p_patient_longitude, p_patient_latitude),
      4326
    )::extensions.geography;
  end if;

  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('medlive.internal_dispatch', 'on', true);

  -- Expire abandoned unpaid checkouts or stale unaccepted offers so patients can retry cleanly.
  update public.doctor_offer_attempts doa
  set state = 'expired',
      responded_at = coalesce(doa.responded_at, now())
  where doa.state = 'offered'
    and doa.expires_at <= now()
    and exists (
      select 1 from public.consultation_requests r
      where r.id = doa.consultation_id
        and r.patient_id = p_patient_id
        and r.status in ('offered', 'pending')
    );

  update public.consultation_requests r
  set status = 'expired',
      offer_expires_at = null
  where r.patient_id = p_patient_id
    and (
      (r.status = 'payment_pending' and r.payment_status in ('pending', 'failed') and r.created_at <= now() - interval '90 seconds')
      or (r.status = 'pending' and r.offer_attempt_count = 0 and r.created_at <= now() - interval '90 seconds')
      or (r.status = 'offered' and (r.offer_expires_at is null or r.offer_expires_at <= now() - interval '30 seconds'))
    );

  if exists (
    select 1 from public.consultation_requests r
    where r.patient_id = p_patient_id
      and r.status in ('payment_pending', 'pending', 'offered', 'accepted', 'in_progress')
      and r.created_at > now() - interval '10 minutes'
  ) then
    raise exception 'An active consultation request already exists for this patient';
  end if;

  if p_request_type = 'emergency' or coalesce(p_immediate_dispatch, false) then
    v_status := 'pending';
    v_payment_status := 'deferred';
  else
    v_status := 'payment_pending';
    v_payment_status := 'pending';
  end if;

  insert into public.consultation_requests(
    patient_id,
    patient_display_name,
    doctor_id,
    specialty,
    patient_locality,
    request_type,
    status,
    symptoms_summary,
    patient_price_paise,
    doctor_entitlement_paise,
    platform_fee_paise,
    payment_status,
    offer_attempt_count,
    offer_expires_at,
    allow_specialty_fallback
  )
  values (
    p_patient_id,
    left(p_patient_display_name, 120),
    null,
    nullif(btrim(p_specialty), ''),
    nullif(btrim(p_patient_locality), ''),
    p_request_type,
    v_status,
    nullif(btrim(p_symptoms_summary), ''),
    20000,
    19000,
    1000,
    v_payment_status,
    0,
    null,
    coalesce(p_allow_specialty_fallback, true)
  )
  returning id into v_request_id;

  if v_location is not null then
    insert into public.consultation_match_locations(consultation_id, patient_geog, expires_at)
    values (v_request_id, v_location, now() + interval '30 minutes');
  end if;

  return query select v_request_id, null::uuid, v_status, v_payment_status;
end;
$$;

revoke all on function public.create_matched_consultation_request(uuid,text,text,text,text,text,double precision,double precision,boolean,boolean) from public, anon, authenticated;
grant execute on function public.create_matched_consultation_request(uuid,text,text,text,text,text,double precision,double precision,boolean,boolean) to service_role;

drop function if exists public.offer_next_doctor(uuid, integer);

create or replace function public.offer_next_doctor(
  p_request_id uuid,
  p_offer_seconds integer default 25
)
returns table(
  request_id uuid,
  assigned_doctor_id uuid,
  offer_expires_at timestamptz,
  request_status text,
  attempt_number integer,
  matched_doctor_name text,
  matched_doctor_specialty text,
  matched_distance_km double precision
)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_request public.consultation_requests%rowtype;
  v_doctor_id uuid;
  v_doctor_name text;
  v_doctor_specialty text;
  v_distance_km double precision;
  v_expiry timestamptz;
  v_attempt integer;
  v_patient_geog extensions.geography;
begin
  if p_offer_seconds < 5 or p_offer_seconds > 30 then
    raise exception 'Offer duration must be between 5 and 30 seconds';
  end if;

  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('medlive.internal_dispatch', 'on', true);

  select * into v_request
  from public.consultation_requests r
  where r.id = p_request_id
  for update;

  if not found then
    raise exception 'Consultation request not found';
  end if;

  select ml.patient_geog into v_patient_geog
  from public.consultation_match_locations ml
  where ml.consultation_id = v_request.id
    and ml.expires_at > now();

  if v_request.status in ('accepted', 'in_progress', 'completed', 'cancelled', 'expired') then
    if v_request.doctor_id is not null then
      select
        p.full_name,
        coalesce(
          (select s.specialty from public.doctor_specialties s
           where s.doctor_id = p.id
             and (v_request.specialty is null or lower(s.specialty) = lower(v_request.specialty))
           order by s.specialty asc limit 1),
          (select s.specialty from public.doctor_specialties s
           where s.doctor_id = p.id order by s.specialty asc limit 1)
        ),
        case when v_patient_geog is null then null else (
          select min(extensions.ST_Distance(sa.center_geog, v_patient_geog)) / 1000.0
          from public.doctor_service_areas sa
          where sa.doctor_id = p.id and sa.center_geog is not null
        ) end
      into v_doctor_name, v_doctor_specialty, v_distance_km
      from public.doctor_profiles p
      where p.id = v_request.doctor_id;
    end if;

    return query select
      v_request.id,
      v_request.doctor_id,
      v_request.offer_expires_at,
      v_request.status,
      v_request.offer_attempt_count,
      v_doctor_name,
      v_doctor_specialty,
      v_distance_km;
    return;
  end if;

  if v_request.payment_status not in ('paid', 'deferred') or v_request.status = 'payment_pending' then
    return query select
      v_request.id, null::uuid, null::timestamptz, v_request.status,
      v_request.offer_attempt_count, null::text, null::text, null::double precision;
    return;
  end if;

  if v_request.status = 'offered'
     and v_request.doctor_id is not null
     and v_request.offer_expires_at > now() then
    select
      p.full_name,
      coalesce(
        (select s.specialty from public.doctor_specialties s
         where s.doctor_id = p.id
           and (v_request.specialty is null or lower(s.specialty) = lower(v_request.specialty))
         order by s.specialty asc limit 1),
        (select s.specialty from public.doctor_specialties s
         where s.doctor_id = p.id order by s.specialty asc limit 1)
      ),
      case when v_patient_geog is null then null else (
        select min(extensions.ST_Distance(sa.center_geog, v_patient_geog)) / 1000.0
        from public.doctor_service_areas sa
        where sa.doctor_id = p.id and sa.center_geog is not null
          and extensions.ST_DWithin(sa.center_geog, v_patient_geog, sa.radius_km * 1000.0)
      ) end
    into v_doctor_name, v_doctor_specialty, v_distance_km
    from public.doctor_profiles p
    where p.id = v_request.doctor_id;

    return query select
      v_request.id,
      v_request.doctor_id,
      v_request.offer_expires_at,
      v_request.status,
      v_request.offer_attempt_count,
      v_doctor_name,
      v_doctor_specialty,
      v_distance_km;
    return;
  end if;

  if v_request.status = 'offered' and v_request.doctor_id is not null then
    update public.doctor_offer_attempts
    set state = 'expired',
        responded_at = now()
    where consultation_id = v_request.id
      and doctor_id = v_request.doctor_id
      and state = 'offered';
  elsif v_request.status = 'declined' and v_request.doctor_id is not null then
    update public.doctor_offer_attempts
    set state = 'declined',
        responded_at = coalesce(responded_at, now())
    where consultation_id = v_request.id
      and doctor_id = v_request.doctor_id
      and state = 'offered';
  end if;

  update public.consultation_requests
  set doctor_id = null,
      status = 'pending',
      offer_expires_at = null
  where id = v_request.id;

  -- Match real-time online verified doctors (no weekly schedule gate, aligned with migration 026).
  select p.id into v_doctor_id
  from public.doctor_profiles p
  where p.verification_status = 'verified'
    and p.is_accepting_requests = true
    and (
      v_request.specialty is null
      or coalesce(v_request.allow_specialty_fallback, true) = true
      or exists (
        select 1 from public.doctor_specialties s
        where s.doctor_id = p.id and lower(s.specialty) = lower(v_request.specialty)
      )
    )
    and exists (
      select 1 from public.doctor_service_areas sa
      where sa.doctor_id = p.id
        and (
          (
            v_patient_geog is not null
            and sa.center_geog is not null
            and extensions.ST_DWithin(sa.center_geog, v_patient_geog, sa.radius_km * 1000.0)
          )
          or (
            v_patient_geog is null
            and (
              v_request.patient_locality is null
              or lower(sa.locality) = lower(btrim(split_part(v_request.patient_locality, ',', 1)))
            )
          )
        )
    )
    and not exists (
      select 1 from public.doctor_offer_attempts tried
      where tried.consultation_id = v_request.id and tried.doctor_id = p.id
    )
    and (
      select count(*) from public.consultation_requests active
      where active.doctor_id = p.id
        and active.id <> v_request.id
        and (
          active.status in ('accepted', 'in_progress')
          or (active.status = 'offered' and active.offer_expires_at > now())
        )
    ) < p.max_concurrent_consultations
  order by
    case
      when v_request.specialty is null then 0
      when exists (
        select 1 from public.doctor_specialties s
        where s.doctor_id = p.id and lower(s.specialty) = lower(v_request.specialty)
      ) then 0
      else 1
    end asc,
    case when v_patient_geog is null then 0 else (
      select min(extensions.ST_Distance(sa.center_geog, v_patient_geog))
      from public.doctor_service_areas sa
      where sa.doctor_id = p.id
        and sa.center_geog is not null
        and extensions.ST_DWithin(sa.center_geog, v_patient_geog, sa.radius_km * 1000.0)
    ) end asc,
    (
      select count(*) from public.consultation_requests active
      where active.doctor_id = p.id
        and (
          active.status in ('accepted', 'in_progress')
          or (active.status = 'offered' and active.offer_expires_at > now())
        )
    ) asc,
    p.created_at asc
  for update of p skip locked limit 1;

  if v_doctor_id is null then
    update public.consultation_requests
    set doctor_id = null,
        status = 'pending',
        offer_expires_at = null
    where id = v_request.id;

    delete from public.consultation_match_locations
    where consultation_id = v_request.id and expires_at <= now();

    return query select
      v_request.id, null::uuid, null::timestamptz, 'pending'::text,
      v_request.offer_attempt_count, null::text, null::text, null::double precision;
    return;
  end if;

  v_attempt := v_request.offer_attempt_count + 1;
  v_expiry := now() + make_interval(secs => p_offer_seconds);

  insert into public.doctor_offer_attempts(consultation_id, doctor_id, attempt_number, state, offered_at, expires_at)
  values (v_request.id, v_doctor_id, v_attempt, 'offered', now(), v_expiry);

  update public.consultation_requests
  set doctor_id = v_doctor_id,
      status = 'offered',
      offer_attempt_count = v_attempt,
      offer_expires_at = v_expiry
  where id = v_request.id;

  select
    p.full_name,
    coalesce(
      (select s.specialty from public.doctor_specialties s
       where s.doctor_id = p.id
         and (v_request.specialty is null or lower(s.specialty) = lower(v_request.specialty))
       order by s.specialty asc limit 1),
      (select s.specialty from public.doctor_specialties s
       where s.doctor_id = p.id order by s.specialty asc limit 1)
    ),
    case when v_patient_geog is null then null else (
      select min(extensions.ST_Distance(sa.center_geog, v_patient_geog)) / 1000.0
      from public.doctor_service_areas sa
      where sa.doctor_id = p.id
        and sa.center_geog is not null
        and extensions.ST_DWithin(sa.center_geog, v_patient_geog, sa.radius_km * 1000.0)
    ) end
  into v_doctor_name, v_doctor_specialty, v_distance_km
  from public.doctor_profiles p
  where p.id = v_doctor_id;

  return query select
    v_request.id,
    v_doctor_id,
    v_expiry,
    'offered'::text,
    v_attempt,
    v_doctor_name,
    v_doctor_specialty,
    v_distance_km;
end;
$$;

revoke all on function public.offer_next_doctor(uuid, integer) from public, anon, authenticated;
grant execute on function public.offer_next_doctor(uuid, integer) to service_role;

-- Allow deferred post-care UPI checkout for both standard instant calls and emergency calls.
-- Keeps current secret-key compatibility (EXECUTE restricted to service_role without request.jwt.claim.role check).
create or replace function public.submit_upi_payment(
  p_payment_id uuid,
  p_patient_id uuid,
  p_utr text
)
returns table(payment_id uuid, consultation_id uuid, payment_status text)
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_payment public.consultation_payments%rowtype;
  v_request public.consultation_requests%rowtype;
  v_utr text := upper(btrim(coalesce(p_utr, '')));
  v_upfront boolean;
  v_deferred_completed boolean;
begin
  if v_utr !~ '^[A-Z0-9]{6,35}$' then
    raise exception 'Enter a valid UPI transaction reference or UTR';
  end if;

  select * into v_payment from public.consultation_payments
  where id = p_payment_id and patient_id = p_patient_id for update;
  if not found or v_payment.provider <> 'upi_manual' then
    raise exception 'UPI payment record not found';
  end if;
  if v_payment.status = 'pending_verification' and v_payment.upi_utr = v_utr then
    return query select v_payment.id, v_payment.consultation_id, v_payment.status;
    return;
  end if;
  if v_payment.status <> 'created' then
    raise exception 'This payment cannot accept another UTR';
  end if;

  select * into v_request from public.consultation_requests
  where id = v_payment.consultation_id for update;
  if not found or v_request.patient_id <> p_patient_id then
    raise exception 'Consultation payment ownership does not match';
  end if;

  v_upfront := v_request.request_type = 'standard'
    and v_request.status = 'payment_pending'
    and v_request.payment_status in ('pending', 'failed');
  v_deferred_completed := v_request.status = 'completed'
    and v_request.payment_status = 'deferred';

  if not (v_upfront or v_deferred_completed) then
    raise exception 'Consultation is not waiting for UPI payment';
  end if;

  update public.consultation_payments
  set status = 'pending_verification',
      upi_utr = v_utr,
      submitted_at = now()
  where id = p_payment_id;

  update public.consultation_requests
  set payment_status = 'pending_verification'
  where id = v_request.id;

  return query select p.id, p.consultation_id, p.status
    from public.consultation_payments p where p.id = p_payment_id;
end;
$function$;

revoke all on function public.submit_upi_payment(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.submit_upi_payment(uuid, uuid, text) to service_role;

create or replace function public.admin_review_upi_payment(
  p_payment_id uuid,
  p_decision text,
  p_note text default null,
  p_reviewer text default 'admin_api'
)
returns table(payment_id uuid, consultation_id uuid, patient_id uuid, payment_status text, request_status text)
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_payment public.consultation_payments%rowtype;
  v_request public.consultation_requests%rowtype;
  v_upfront boolean;
  v_deferred_completed boolean;
begin
  if p_decision not in ('approved', 'rejected') then
    raise exception 'Choose approved or rejected';
  end if;

  select * into v_payment from public.consultation_payments
  where id = p_payment_id for update;
  if not found or v_payment.provider <> 'upi_manual' then
    raise exception 'UPI payment record not found';
  end if;
  if v_payment.status <> 'pending_verification' then
    raise exception 'Payment is not awaiting verification';
  end if;

  select * into v_request from public.consultation_requests
  where id = v_payment.consultation_id for update;
  if not found or v_request.patient_id <> v_payment.patient_id then
    raise exception 'Consultation payment ownership does not match';
  end if;

  v_upfront := v_request.request_type = 'standard' and v_request.status = 'payment_pending';
  v_deferred_completed := v_request.status = 'completed';

  if not (v_upfront or v_deferred_completed) or v_request.payment_status <> 'pending_verification' then
    raise exception 'Consultation is not awaiting UPI verification';
  end if;

  if p_decision = 'approved' then
    update public.consultation_payments
    set status = 'paid',
        paid_at = now(),
        verified_at = now(),
        review_note = nullif(btrim(p_note), '')
    where id = p_payment_id;

    perform set_config('request.jwt.claim.role', 'service_role', true);
    perform set_config('medlive.internal_dispatch', 'on', true);

    update public.consultation_requests
    set payment_status = 'paid',
        status = case when v_upfront then 'pending' else status end,
        doctor_id = case when v_upfront then null else doctor_id end,
        offer_expires_at = case when v_upfront then null else offer_expires_at end
    where id = v_request.id;
  else
    update public.consultation_payments
    set status = 'failed',
        verified_at = now(),
        review_note = nullif(btrim(p_note), '')
    where id = p_payment_id;

    update public.consultation_requests
    set payment_status = case when v_upfront then 'failed' else 'deferred' end
    where id = v_request.id;
  end if;

  insert into public.upi_payment_review_events(payment_id, consultation_id, decision, reviewer, note)
  values (
    p_payment_id,
    v_request.id,
    p_decision,
    coalesce(nullif(btrim(p_reviewer), ''), 'admin_api'),
    nullif(btrim(p_note), '')
  );

  return query
  select p.id, r.id, r.patient_id, p.status, r.status
  from public.consultation_payments p
  join public.consultation_requests r on r.id = p.consultation_id
  where p.id = p_payment_id;
end;
$function$;

revoke all on function public.admin_review_upi_payment(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.admin_review_upi_payment(uuid, text, text, text) to service_role;

notify pgrst, 'reload schema';
