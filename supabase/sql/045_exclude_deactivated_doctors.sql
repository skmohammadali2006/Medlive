-- Exclude deactivated doctors from patient search and dispatch.
-- Apply only after migration 042 adds doctor_profiles.account_status.

create or replace function public.search_verified_doctors(
  p_query text default null,
  p_limit integer default 25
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
  is_online boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_lim integer := greatest(1, least(coalesce(p_limit, 25), 50));
begin
  return query
  select
    p.id,
    p.full_name,
    p.avatar_path,
    p.bio,
    p.years_experience,
    coalesce(sp.specialty, 'General Physician') as specialty,
    ar.locality,
    ar.city,
    ar.state,
    ar.country_code,
    p.is_accepting_requests as is_online
  from public.doctor_profiles p
  left join lateral (
    select s.specialty
    from public.doctor_specialties s
    where s.doctor_id = p.id
    order by s.specialty asc
    limit 1
  ) sp on true
  left join lateral (
    select a.locality, a.city, a.state, a.country_code
    from public.doctor_service_areas a
    where a.doctor_id = p.id
    order by a.created_at desc
    limit 1
  ) ar on true
  where p.verification_status = 'verified'
    and p.account_status = 'active'
    and (
      v_q is null
      or p.full_name ilike '%' || v_q || '%'
      or coalesce(p.bio, '') ilike '%' || v_q || '%'
      or exists (
        select 1 from public.doctor_specialties s2
        where s2.doctor_id = p.id and s2.specialty ilike '%' || v_q || '%'
      )
      or exists (
        select 1 from public.doctor_service_areas a2
        where a2.doctor_id = p.id
          and (a2.locality ilike '%' || v_q || '%' or a2.city ilike '%' || v_q || '%')
      )
    )
  order by p.is_accepting_requests desc, p.years_experience desc, p.created_at desc
  limit v_lim;
end;
$$;

revoke all on function public.search_verified_doctors(text, integer) from public;
grant execute on function public.search_verified_doctors(text, integer) to anon, authenticated;

create or replace function public.offer_next_doctor(
  p_request_id uuid,
  p_offer_seconds integer default 30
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
  v_clean_locality text;
begin
  if p_offer_seconds < 5 or p_offer_seconds > 60 then
    raise exception 'Offer duration must be between 5 and 60 seconds';
  end if;

  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('medlive.internal_dispatch', 'on', true);

  -- Opportunistically purge expired precise locations whenever dispatch runs.
  delete from public.consultation_match_locations
  where expires_at <= now();

  select * into v_request
  from public.consultation_requests r
  where r.id = p_request_id
  for update;

  if not found then
    raise exception 'Consultation request not found';
  end if;

  v_clean_locality := nullif(lower(btrim(split_part(coalesce(v_request.patient_locality, ''), ',', 1))), '');

  select ml.patient_geog into v_patient_geog
  from public.consultation_match_locations ml
  where ml.consultation_id = v_request.id
    and ml.expires_at > now();

  if v_request.status in ('accepted', 'in_progress', 'completed', 'cancelled', 'expired') then
    delete from public.consultation_match_locations
    where consultation_id = v_request.id;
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
      ) end
    into v_doctor_name, v_doctor_specialty, v_distance_km
    from public.doctor_profiles p
    where p.id = v_request.doctor_id;

    delete from public.consultation_match_locations
    where consultation_id = v_request.id;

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

  -- Tier 1: verified online doctor matching service-area GPS radius OR locality/city text.
  select p.id into v_doctor_id
  from public.doctor_profiles p
  where p.verification_status = 'verified'
      and p.account_status = 'active'
    and p.is_accepting_requests = true
    and (
      v_request.specialty is null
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
            v_clean_locality is not null
            and (
              lower(sa.locality) = v_clean_locality
              or lower(sa.city) = v_clean_locality
              or position(lower(sa.locality) in lower(coalesce(v_request.patient_locality, ''))) > 0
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
    case when v_patient_geog is null then 0 else coalesce((
      select min(extensions.ST_Distance(sa.center_geog, v_patient_geog))
      from public.doctor_service_areas sa
      where sa.doctor_id = p.id and sa.center_geog is not null
    ), 999999999.0) end asc,
    p.created_at asc
  for update of p skip locked limit 1;

  -- Tier 2: explicit last resort. Only the requested specialty or General Medicine, still within the patient's verified service area.
  if v_doctor_id is null and coalesce(v_request.allow_specialty_fallback, false) = true then
    select p.id into v_doctor_id
    from public.doctor_profiles p
    where p.verification_status = 'verified'
      and p.account_status = 'active'
      and p.is_accepting_requests = true
        and (
        v_request.specialty is null
        or exists (
          select 1 from public.doctor_specialties s
          where s.doctor_id = p.id and lower(s.specialty) = lower(v_request.specialty)
        )
        or exists (
          select 1 from public.doctor_specialties s
          where s.doctor_id = p.id and lower(s.specialty) = 'general medicine'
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
              v_clean_locality is not null
              and (
                lower(sa.locality) = v_clean_locality
                or lower(sa.city) = v_clean_locality
                or position(lower(sa.locality) in lower(coalesce(v_request.patient_locality, ''))) > 0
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
      case when v_patient_geog is null then 0 else coalesce((
        select min(extensions.ST_Distance(sa.center_geog, v_patient_geog))
        from public.doctor_service_areas sa
        where sa.doctor_id = p.id and sa.center_geog is not null
      ), 999999999.0) end asc,
      p.created_at asc
    for update of p skip locked limit 1;
  end if;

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
      where sa.doctor_id = p.id and sa.center_geog is not null
    ) end
  into v_doctor_name, v_doctor_specialty, v_distance_km
  from public.doctor_profiles p
  where p.id = v_doctor_id;

  -- A successful match no longer needs the exact patient GPS point.
  delete from public.consultation_match_locations
  where consultation_id = v_request.id;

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

notify pgrst, 'reload schema';
