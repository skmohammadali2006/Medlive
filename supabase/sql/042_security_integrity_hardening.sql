-- Medlive Doctor security, financial integrity and dispatch hardening.
-- Apply only to the Medlive Doctor Supabase project after the transcript/app-remote-config migration.
-- Existing in-progress consultations and medical/financial history are preserved.

-- The existing consultation status guard permits maintenance transitions only under this
-- transaction-scoped internal dispatch context. It does not grant client callers access.
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('medlive.internal_dispatch', 'on', true);

-- 1. Refund only the exact amount actually debited for this consultation.
create or replace function public.refund_patient_wallet_for_consultation(
  p_consultation_id uuid,
  p_reason text default null
)
returns table(refunded boolean, patient_id uuid, balance_paise bigint)
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_request public.consultation_requests%rowtype;
  v_balance bigint := 0;
  v_debit_amount bigint := 0;
  v_desc text := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Automatic wallet refund for unfulfilled consultation');
begin
  select * into v_request
  from public.consultation_requests r
  where r.id = p_consultation_id
  for update;

  if not found then
    return query select false, null::uuid, 0::bigint;
    return;
  end if;

  if v_request.payment_status <> 'paid'
     or v_request.status not in ('cancelled', 'expired') then
    select coalesce(w.balance_paise, 0) into v_balance
    from public.patient_wallets w
    where w.patient_id = v_request.patient_id;
    return query select false, v_request.patient_id, coalesce(v_balance, 0)::bigint;
    return;
  end if;

  if exists (
    select 1 from public.patient_wallet_transactions t
    where t.consultation_id = p_consultation_id
      and t.patient_id = v_request.patient_id
      and t.entry_type = 'consultation_refund'
  ) then
    select coalesce(w.balance_paise, 0) into v_balance
    from public.patient_wallets w
    where w.patient_id = v_request.patient_id;
    return query select false, v_request.patient_id, coalesce(v_balance, 0)::bigint;
    return;
  end if;

  select abs(t.amount_paise)::bigint
  into v_debit_amount
  from public.patient_wallet_transactions t
  where t.consultation_id = p_consultation_id
    and t.patient_id = v_request.patient_id
    and t.entry_type = 'consultation_debit'
  order by t.created_at asc
  limit 1
  for update;

  -- Missing or zero debit means there is nothing to credit. Never invent a refund.
  if not found or coalesce(v_debit_amount, 0) <= 0 then
    select coalesce(w.balance_paise, 0) into v_balance
    from public.patient_wallets w
    where w.patient_id = v_request.patient_id;
    return query select false, v_request.patient_id, coalesce(v_balance, 0)::bigint;
    return;
  end if;

  insert into public.patient_wallets(patient_id, balance_paise)
  values (v_request.patient_id, 0)
  on conflict on constraint patient_wallets_pkey do nothing;

  update public.patient_wallets w
     set balance_paise = w.balance_paise + v_debit_amount,
         updated_at = now()
   where w.patient_id = v_request.patient_id
  returning w.balance_paise into v_balance;

  insert into public.patient_wallet_transactions(
    patient_id, consultation_id, entry_type, amount_paise,
    balance_after_paise, currency, description
  )
  values (
    v_request.patient_id, p_consultation_id, 'consultation_refund',
    v_debit_amount, v_balance, 'INR', left(v_desc, 300)
  );

  update public.consultation_requests
     set payment_status = 'refunded'
   where id = p_consultation_id
     and payment_status = 'paid';

  return query select true, v_request.patient_id, v_balance;
end;
$function$;

revoke all on function public.refund_patient_wallet_for_consultation(uuid, text) from public, anon, authenticated;
grant execute on function public.refund_patient_wallet_for_consultation(uuid, text) to service_role;

-- 2. Resolve only stale requests before enforcing the one-active-request invariant.
update public.doctor_offer_attempts doa
set state = 'expired',
    responded_at = coalesce(doa.responded_at, now())
where doa.state = 'offered'
  and doa.expires_at <= now()
  and exists (
    select 1 from public.consultation_requests r
    where r.id = doa.consultation_id
      and r.status in ('offered', 'pending')
      and r.created_at <= now() - interval '10 minutes'
  );

update public.consultation_requests r
set status = 'expired',
    offer_expires_at = null
where r.status in ('payment_pending', 'pending', 'offered')
  and r.created_at <= now() - interval '10 minutes'
  and (
    r.status <> 'offered'
    or r.offer_expires_at is null
    or r.offer_expires_at <= now() - interval '30 seconds'
  )
  and not exists (
    select 1 from public.audio_call_sessions ac
    where ac.consultation_id = r.id
      and ac.status in ('ringing', 'connected')
  );

do $preflight$
begin
  if exists (
    select 1
    from public.consultation_requests r
    where r.status in ('payment_pending', 'pending', 'offered', 'accepted', 'in_progress')
    group by r.patient_id
    having count(*) > 1
  ) then
    raise exception 'Cannot enforce one active consultation per patient: duplicate active requests remain. Review active requests before retrying migration.';
  end if;
end;
$preflight$;

create unique index if not exists consultation_requests_one_active_per_patient_idx
  on public.consultation_requests(patient_id)
  where status in ('payment_pending', 'pending', 'offered', 'accepted', 'in_progress');

-- 3. Specialty fallback is disabled unless the patient deliberately opts in.
alter table public.consultation_requests
  alter column allow_specialty_fallback set default false;

update public.consultation_requests
set allow_specialty_fallback = false
where allow_specialty_fallback is distinct from false;

-- 4. Serialize consultation creation per patient and defer emergency payment.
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
  p_allow_specialty_fallback boolean default false
)
returns table(request_id uuid, assigned_doctor_id uuid, request_status text, payment_status text)
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $function$
declare
  v_request_id uuid;
  v_location extensions.geography;
  v_wallet_balance bigint := 0;
  v_new_balance bigint := 0;
  v_fee_paise constant integer := 20000;
  v_payment_status text;
begin
  if p_patient_id is null then
    raise exception 'Patient ID is required';
  end if;
  if nullif(btrim(p_patient_display_name), '') is null
     or char_length(btrim(p_patient_display_name)) > 120 then
    raise exception 'A valid patient display name is required';
  end if;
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

  -- Serialize requests before checking active rows or debiting the wallet.
  perform pg_advisory_xact_lock(hashtextextended(p_patient_id::text, 722017));

  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('medlive.internal_dispatch', 'on', true);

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
    and r.status in ('payment_pending', 'pending', 'offered')
    and (
      (r.status = 'payment_pending' and r.created_at <= now() - interval '90 seconds')
      or (r.status = 'pending' and r.updated_at <= now() - interval '2 minutes')
      or (r.status = 'offered' and (r.offer_expires_at is null or r.offer_expires_at <= now() - interval '30 seconds'))
    )
    and not exists (
      select 1 from public.audio_call_sessions ac
      where ac.consultation_id = r.id
        and ac.status in ('ringing', 'connected')
    );

  if exists (
    select 1 from public.consultation_requests r
    where r.patient_id = p_patient_id
      and r.status in ('payment_pending', 'pending', 'offered', 'accepted', 'in_progress')
  ) then
    raise exception 'An active consultation request already exists for this patient';
  end if;

  -- Standard consultations are prepaid from the patient wallet.
  -- Emergency requests use deferred payment and do not debit the wallet here.
  if p_request_type = 'standard' then
    insert into public.patient_wallets(patient_id, balance_paise)
    values (p_patient_id, 0)
    on conflict (patient_id) do nothing;

    select w.balance_paise into v_wallet_balance
    from public.patient_wallets w
    where w.patient_id = p_patient_id
    for update;

    if coalesce(v_wallet_balance, 0) < v_fee_paise then
      raise exception 'Insufficient wallet balance. Add at least ₹200 to your MedLive Wallet before placing a call.';
    end if;

    update public.patient_wallets w
       set balance_paise = w.balance_paise - v_fee_paise,
           updated_at = now()
     where w.patient_id = p_patient_id
    returning w.balance_paise into v_new_balance;

    v_payment_status := 'paid';
  else
    v_payment_status := 'deferred';
  end if;

  insert into public.consultation_requests(
    patient_id, patient_display_name, doctor_id, specialty, patient_locality,
    request_type, status, symptoms_summary, patient_price_paise,
    doctor_entitlement_paise, platform_fee_paise, payment_status,
    offer_attempt_count, offer_expires_at, allow_specialty_fallback
  )
  values (
    p_patient_id,
    left(btrim(p_patient_display_name), 120),
    null,
    nullif(btrim(p_specialty), ''),
    nullif(btrim(p_patient_locality), ''),
    p_request_type,
    'pending',
    nullif(btrim(p_symptoms_summary), ''),
    v_fee_paise,
    19000,
    1000,
    v_payment_status,
    0,
    null,
    coalesce(p_allow_specialty_fallback, false)
  )
  returning id into v_request_id;

  if p_request_type = 'standard' then
    insert into public.patient_wallet_transactions(
      patient_id, consultation_id, entry_type, amount_paise,
      balance_after_paise, currency, description
    )
    values (
      p_patient_id, v_request_id, 'consultation_debit', -v_fee_paise,
      v_new_balance, 'INR',
      case
        when nullif(btrim(p_specialty), '') is not null
          then 'Consultation call (' || btrim(p_specialty) || ')'
        else 'Instant doctor consultation call'
      end
    );
  end if;

  if v_location is not null then
    insert into public.consultation_match_locations(consultation_id, patient_geog, expires_at)
    values (v_request_id, v_location, now() + interval '30 minutes');
  end if;

  return query select v_request_id, null::uuid, 'pending'::text, v_payment_status;
end;
$function$;

revoke all on function public.create_matched_consultation_request(uuid, text, text, text, text, text, double precision, double precision, boolean, boolean)
from public, anon, authenticated;
grant execute on function public.create_matched_consultation_request(uuid, text, text, text, text, text, double precision, double precision, boolean, boolean)
to service_role;

-- 5. Matching: exact specialty first; explicit fallback may use General Medicine only,
-- and every tier must remain inside a doctor service area.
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
    and p.is_accepting_requests = true
    and p.is_online = true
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
      and p.is_accepting_requests = true
      and p.is_online = true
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

-- 6. Soft-deactivate doctors. Preserve authentication identity and clinical/financial records.
alter table public.doctor_profiles
  add column if not exists account_status text not null default 'active',
  add column if not exists deactivated_at timestamptz;

alter table public.doctor_profiles
  drop constraint if exists doctor_profiles_account_status_check;

alter table public.doctor_profiles
  add constraint doctor_profiles_account_status_check
  check (account_status in ('active', 'deactivated'));

alter table public.clinical_notes
  drop constraint if exists clinical_notes_doctor_id_fkey;
alter table public.clinical_notes
  add constraint clinical_notes_doctor_id_fkey
  foreign key (doctor_id) references public.doctor_profiles(id) on delete restrict;

alter table public.prescriptions
  drop constraint if exists prescriptions_doctor_id_fkey;
alter table public.prescriptions
  add constraint prescriptions_doctor_id_fkey
  foreign key (doctor_id) references public.doctor_profiles(id) on delete restrict;

alter table public.doctor_ledger_entries
  drop constraint if exists doctor_ledger_entries_doctor_id_fkey;
alter table public.doctor_ledger_entries
  add constraint doctor_ledger_entries_doctor_id_fkey
  foreign key (doctor_id) references public.doctor_profiles(id) on delete restrict;

alter table public.doctor_withdrawal_requests
  drop constraint if exists doctor_withdrawal_requests_doctor_id_fkey;
alter table public.doctor_withdrawal_requests
  add constraint doctor_withdrawal_requests_doctor_id_fkey
  foreign key (doctor_id) references public.doctor_profiles(id) on delete restrict;

create or replace function public.delete_my_account()
returns boolean
language plpgsql
security definer
set search_path = public, auth, pg_catalog, pg_temp
as $function$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('medlive.internal_dispatch', 'on', true);

  perform 1 from public.doctor_profiles p where p.id = v_user_id for update;
  if not found then raise exception 'Doctor profile not found'; end if;

  update public.consultation_requests
  set doctor_id = null,
      status = 'pending',
      offer_expires_at = null
  where doctor_id = v_user_id and status = 'offered';

  update public.doctor_profiles
  set account_status = 'deactivated',
      deactivated_at = coalesce(deactivated_at, now()),
      is_accepting_requests = false,
      is_online = false,
      updated_at = now()
  where id = v_user_id;

  update auth.users
  set banned_until = case
    when banned_until is null or banned_until < now() + interval '100 years'
      then now() + interval '100 years'
    else banned_until
  end
  where id = v_user_id;

  return true;
end;
$function$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- 7. Bank and UPI payouts exclude unsettled consultation earnings.
drop function if exists public.request_doctor_withdrawal(integer, text, text);

create or replace function public.request_doctor_withdrawal(
  p_amount_paise integer,
  p_method text,
  p_upi_id text default null,
  p_bank_beneficiary_name text default null,
  p_bank_name text default null,
  p_bank_account_number text default null,
  p_bank_ifsc_code text default null
)
returns public.doctor_withdrawal_requests
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_doctor_id uuid := auth.uid();
  v_balance bigint;
  v_pending bigint;
  v_row public.doctor_withdrawal_requests%rowtype;
  v_account text := nullif(btrim(p_bank_account_number), '');
  v_ifsc text := upper(btrim(coalesce(p_bank_ifsc_code, '')));
begin
  if v_doctor_id is null then raise exception 'Authentication required'; end if;
  if p_amount_paise is null or p_amount_paise < 10000 then
    raise exception 'Minimum withdrawal is ₹100';
  end if;
  if p_method is null or p_method not in ('online_upi','offline_manual') then
    raise exception 'Choose online UPI or offline bank transfer';
  end if;

  if p_method = 'online_upi' then
    if p_upi_id is null or p_upi_id !~ '^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9.-]{2,64}$' then
      raise exception 'Enter a valid UPI ID for online payout';
    end if;
    if p_bank_beneficiary_name is not null or p_bank_name is not null
       or p_bank_account_number is not null or p_bank_ifsc_code is not null then
      raise exception 'Bank details are not used for UPI payout';
    end if;
  else
    if p_upi_id is not null then
      raise exception 'UPI ID is not used for offline bank transfer';
    end if;
    if char_length(btrim(coalesce(p_bank_beneficiary_name,''))) not between 2 and 120
       or char_length(btrim(coalesce(p_bank_name,''))) not between 2 and 120
       or v_account is null
       or v_account !~ '^[0-9]{9,18}$'
       or v_ifsc !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then
      raise exception 'Enter the account holder, bank name, 9 to 18 digit account number and valid 11-character IFSC';
    end if;
  end if;

  perform 1 from public.doctor_profiles where id = v_doctor_id for update;
  if not found then raise exception 'Doctor profile not found'; end if;

  select coalesce(sum(e.amount_paise),0)::bigint into v_balance
  from public.doctor_ledger_entries e
  where e.doctor_id = v_doctor_id
    and e.entry_type <> 'consultation_pending_payment';

  select coalesce(sum(w.amount_paise),0)::bigint into v_pending
  from public.doctor_withdrawal_requests w
  where w.doctor_id = v_doctor_id and w.status in ('requested','processing');

  if p_amount_paise > v_balance - v_pending then
    raise exception 'Insufficient available earnings for this withdrawal request';
  end if;

  insert into public.doctor_withdrawal_requests(
    doctor_id, amount_paise, method, upi_id,
    bank_beneficiary_name, bank_name, bank_account_number, bank_ifsc_code
  ) values (
    v_doctor_id, p_amount_paise, p_method, nullif(btrim(p_upi_id),''),
    nullif(btrim(p_bank_beneficiary_name),''), nullif(btrim(p_bank_name),''),
    v_account, nullif(v_ifsc,'')
  ) returning * into v_row;

  return v_row;
end;
$function$;

revoke all on function public.request_doctor_withdrawal(integer,text,text,text,text,text,text) from public, anon;
grant execute on function public.request_doctor_withdrawal(integer,text,text,text,text,text,text) to authenticated;

-- 8. Server-only transcript quotas for both the user and consultation scopes.
create table if not exists public.consultation_transcript_rate_limits (
  scope_type text not null check (scope_type in ('user', 'consultation')),
  scope_id uuid not null,
  action text not null check (action in ('transcribe-chunk', 'summarize')),
  window_started_at timestamptz not null default now(),
  request_count integer not null default 0 check (request_count >= 0),
  primary key (scope_type, scope_id, action)
);

alter table public.consultation_transcript_rate_limits enable row level security;
revoke all on public.consultation_transcript_rate_limits from public, anon, authenticated;

create or replace function public.consume_consultation_transcript_quota(
  p_consultation_id uuid,
  p_user_id uuid,
  p_action text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_window_seconds integer;
  v_user_limit integer;
  v_consultation_limit integer;
  v_user_row public.consultation_transcript_rate_limits%rowtype;
  v_consultation_row public.consultation_transcript_rate_limits%rowtype;
  v_user_count integer;
  v_consultation_count integer;
  v_now timestamptz := now();
begin
  if p_consultation_id is null or p_user_id is null then return false; end if;

  if p_action = 'transcribe-chunk' then
    v_window_seconds := 60;
    v_user_limit := 50;
    v_consultation_limit := 150;
  elsif p_action = 'summarize' then
    v_window_seconds := 3600;
    v_user_limit := 2;
    v_consultation_limit := 4;
  else
    return false;
  end if;

  insert into public.consultation_transcript_rate_limits(scope_type, scope_id, action)
  values ('user', p_user_id, p_action)
  on conflict do nothing;

  insert into public.consultation_transcript_rate_limits(scope_type, scope_id, action)
  values ('consultation', p_consultation_id, p_action)
  on conflict do nothing;

  select * into v_user_row
  from public.consultation_transcript_rate_limits
  where scope_type = 'user' and scope_id = p_user_id and action = p_action
  for update;

  select * into v_consultation_row
  from public.consultation_transcript_rate_limits
  where scope_type = 'consultation' and scope_id = p_consultation_id and action = p_action
  for update;

  v_user_count := case
    when v_user_row.window_started_at <= v_now - make_interval(secs => v_window_seconds) then 0
    else v_user_row.request_count
  end;
  v_consultation_count := case
    when v_consultation_row.window_started_at <= v_now - make_interval(secs => v_window_seconds) then 0
    else v_consultation_row.request_count
  end;

  if v_user_count >= v_user_limit or v_consultation_count >= v_consultation_limit then
    return false;
  end if;

  update public.consultation_transcript_rate_limits
  set window_started_at = case
        when window_started_at <= v_now - make_interval(secs => v_window_seconds) then v_now
        else window_started_at
      end,
      request_count = v_user_count + 1
  where scope_type = 'user' and scope_id = p_user_id and action = p_action;

  update public.consultation_transcript_rate_limits
  set window_started_at = case
        when window_started_at <= v_now - make_interval(secs => v_window_seconds) then v_now
        else window_started_at
      end,
      request_count = v_consultation_count + 1
  where scope_type = 'consultation' and scope_id = p_consultation_id and action = p_action;

  return true;
end;
$function$;

revoke all on function public.consume_consultation_transcript_quota(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.consume_consultation_transcript_quota(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
