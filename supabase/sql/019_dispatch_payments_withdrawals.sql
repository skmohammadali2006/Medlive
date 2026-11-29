-- Medlive dispatch, payments, settlement and withdrawal foundation.
-- All monetary values are integer paise. Privileged data remains server-side.

alter table public.consultation_requests
  add column if not exists offer_attempt_count integer not null default 0,
  add column if not exists offer_expires_at timestamptz;

create table if not exists public.consultation_match_locations (
  consultation_id uuid primary key references public.consultation_requests(id) on delete cascade,
  patient_geog extensions.geography(Point,4326),
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  created_at timestamptz not null default now()
);
alter table public.consultation_match_locations enable row level security;
revoke all on public.consultation_match_locations from anon, authenticated;
grant all on public.consultation_match_locations to service_role;
create index if not exists consultation_match_locations_expiry_idx on public.consultation_match_locations(expires_at);

create table if not exists public.doctor_offer_attempts (
  id uuid primary key default gen_random_uuid(),
  consultation_id uuid not null references public.consultation_requests(id) on delete cascade,
  doctor_id uuid not null references public.doctor_profiles(id) on delete cascade,
  attempt_number integer not null check(attempt_number > 0),
  state text not null default 'offered' check(state in ('offered','accepted','declined','expired','cancelled')),
  offered_at timestamptz not null default now(),
  expires_at timestamptz not null,
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  unique(consultation_id, doctor_id),
  unique(consultation_id, attempt_number)
);
alter table public.doctor_offer_attempts enable row level security;
revoke all on public.doctor_offer_attempts from anon, authenticated;
grant all on public.doctor_offer_attempts to service_role;
create index if not exists doctor_offer_attempts_consultation_idx on public.doctor_offer_attempts(consultation_id, attempt_number desc);

create or replace function public.create_matched_consultation_request(
  p_patient_id uuid, p_patient_display_name text, p_specialty text, p_patient_locality text,
  p_request_type text, p_symptoms_summary text,
  p_patient_latitude double precision default null, p_patient_longitude double precision default null
)
returns table(request_id uuid, assigned_doctor_id uuid, request_status text, payment_status text)
language plpgsql security definer set search_path = public, extensions, pg_temp
as $$
declare
  v_request_id uuid;
  v_status text;
  v_payment_status text;
  v_location extensions.geography;
begin
  if p_request_type not in ('standard','emergency') then raise exception 'Invalid request type'; end if;
  if p_symptoms_summary is not null and char_length(p_symptoms_summary) > 4000 then raise exception 'Symptoms summary is too long'; end if;
  if (p_patient_latitude is null) <> (p_patient_longitude is null) then raise exception 'Both patient latitude and longitude are required'; end if;
  if p_patient_latitude is not null then
    if p_patient_latitude < -90 or p_patient_latitude > 90 or p_patient_longitude < -180 or p_patient_longitude > 180 then
      raise exception 'Patient coordinates are invalid';
    end if;
    v_location := extensions.ST_SetSRID(extensions.ST_MakePoint(p_patient_longitude,p_patient_latitude),4326)::extensions.geography;
  end if;
  if exists (
    select 1 from public.consultation_requests r
    where r.patient_id = p_patient_id
      and r.status in ('payment_pending','pending','offered','accepted','in_progress')
      and r.created_at > now() - interval '10 minutes'
  ) then raise exception 'An active consultation request already exists for this patient'; end if;

  if p_request_type = 'standard' then v_status := 'payment_pending'; v_payment_status := 'pending';
  else v_status := 'pending'; v_payment_status := 'deferred'; end if;

  insert into public.consultation_requests(
    patient_id,patient_display_name,doctor_id,specialty,patient_locality,request_type,status,symptoms_summary,
    patient_price_paise,doctor_entitlement_paise,platform_fee_paise,payment_status,offer_attempt_count,offer_expires_at
  )
  values(
    p_patient_id,left(p_patient_display_name,120),null,nullif(btrim(p_specialty),''),nullif(btrim(p_patient_locality),''),
    p_request_type,v_status,nullif(btrim(p_symptoms_summary),''),20000,19000,1000,v_payment_status,0,null
  )
  returning id into v_request_id;

  if v_location is not null then
    insert into public.consultation_match_locations(consultation_id,patient_geog,expires_at)
    values(v_request_id,v_location,now()+interval '30 minutes');
  end if;
  return query select v_request_id,null::uuid,v_status,v_payment_status;
end;
$$;
revoke all on function public.create_matched_consultation_request(uuid,text,text,text,text,text,double precision,double precision) from public,anon,authenticated;
grant execute on function public.create_matched_consultation_request(uuid,text,text,text,text,text,double precision,double precision) to service_role;

create or replace function public.offer_next_doctor(p_request_id uuid,p_offer_seconds integer default 10)
returns table(request_id uuid,assigned_doctor_id uuid,offer_expires_at timestamptz,request_status text,attempt_number integer)
language plpgsql security definer set search_path = public, extensions, pg_temp
as $$
declare
  v_request public.consultation_requests%rowtype;
  v_doctor_id uuid;
  v_expiry timestamptz;
  v_attempt integer;
  v_patient_geog extensions.geography;
begin
  if p_offer_seconds < 5 or p_offer_seconds > 30 then raise exception 'Offer duration must be between 5 and 30 seconds'; end if;
  select * into v_request from public.consultation_requests r where r.id=p_request_id for update;
  if not found then raise exception 'Consultation request not found'; end if;

  if v_request.status in ('accepted','in_progress','completed','cancelled','expired') then
    return query select v_request.id,v_request.doctor_id,v_request.offer_expires_at,v_request.status,v_request.offer_attempt_count; return;
  end if;
  if v_request.payment_status not in ('paid','deferred') or v_request.status='payment_pending' then
    return query select v_request.id,null::uuid,null::timestamptz,v_request.status,v_request.offer_attempt_count; return;
  end if;
  if v_request.status='offered' and v_request.doctor_id is not null and v_request.offer_expires_at>now() then
    return query select v_request.id,v_request.doctor_id,v_request.offer_expires_at,v_request.status,v_request.offer_attempt_count; return;
  end if;

  if v_request.status='offered' and v_request.doctor_id is not null then
    update public.doctor_offer_attempts set state='expired',responded_at=now()
    where consultation_id=v_request.id and doctor_id=v_request.doctor_id and state='offered';
  elsif v_request.status='declined' and v_request.doctor_id is not null then
    update public.doctor_offer_attempts set state='declined',responded_at=coalesce(responded_at,now())
    where consultation_id=v_request.id and doctor_id=v_request.doctor_id and state='offered';
  end if;

  update public.consultation_requests set doctor_id=null,status='pending',offer_expires_at=null where id=v_request.id;
  select ml.patient_geog into v_patient_geog from public.consultation_match_locations ml
  where ml.consultation_id=v_request.id and ml.expires_at>now();

  select p.id into v_doctor_id
  from public.doctor_profiles p
  where p.verification_status='verified' and p.is_accepting_requests=true
    and (v_request.specialty is null or exists(
      select 1 from public.doctor_specialties s where s.doctor_id=p.id and lower(s.specialty)=lower(v_request.specialty)
    ))
    and exists(
      select 1 from public.doctor_service_areas sa where sa.doctor_id=p.id and (
        (v_patient_geog is not null and sa.center_geog is not null
          and extensions.ST_DWithin(sa.center_geog,v_patient_geog,sa.radius_km*1000.0))
        or (v_patient_geog is null and (v_request.patient_locality is null or lower(sa.locality)=lower(v_request.patient_locality)))
      )
    )
    and exists(
      select 1 from public.doctor_availability da where da.doctor_id=p.id and da.is_enabled=true
        and da.weekday=extract(dow from (now() at time zone da.timezone))::smallint
        and (now() at time zone da.timezone)::time>=da.start_time
        and (now() at time zone da.timezone)::time<da.end_time
    )
    and not exists(
      select 1 from public.doctor_offer_attempts tried where tried.consultation_id=v_request.id and tried.doctor_id=p.id
    )
    and (
      select count(*) from public.consultation_requests active where active.doctor_id=p.id and active.id<>v_request.id
        and (active.status in ('accepted','in_progress') or (active.status='offered' and active.offer_expires_at>now()))
    ) < p.max_concurrent_consultations
  order by
    case when v_patient_geog is null then 0 else (
      select min(extensions.ST_Distance(sa.center_geog,v_patient_geog))
      from public.doctor_service_areas sa where sa.doctor_id=p.id and sa.center_geog is not null
        and extensions.ST_DWithin(sa.center_geog,v_patient_geog,sa.radius_km*1000.0)
    ) end asc,
    (select count(*) from public.consultation_requests active where active.doctor_id=p.id
      and (active.status in ('accepted','in_progress') or (active.status='offered' and active.offer_expires_at>now()))) asc,
    p.created_at asc
  for update of p skip locked limit 1;

  if v_doctor_id is null then
    update public.consultation_requests set doctor_id=null,status='pending',offer_expires_at=null where id=v_request.id;
    delete from public.consultation_match_locations where consultation_id=v_request.id and expires_at<=now();
    return query select v_request.id,null::uuid,null::timestamptz,'pending'::text,v_request.offer_attempt_count; return;
  end if;

  v_attempt:=v_request.offer_attempt_count+1;
  v_expiry:=now()+make_interval(secs=>p_offer_seconds);
  insert into public.doctor_offer_attempts(consultation_id,doctor_id,attempt_number,state,offered_at,expires_at)
  values(v_request.id,v_doctor_id,v_attempt,'offered',now(),v_expiry);
  update public.consultation_requests set doctor_id=v_doctor_id,status='offered',
    offer_attempt_count=v_attempt,offer_expires_at=v_expiry where id=v_request.id;
  return query select v_request.id,v_doctor_id,v_expiry,'offered'::text,v_attempt;
end;
$$;
revoke all on function public.offer_next_doctor(uuid,integer) from public,anon,authenticated;
grant execute on function public.offer_next_doctor(uuid,integer) to service_role;

create or replace function public.enforce_consultation_status_transition()
returns trigger language plpgsql set search_path=public as $$
declare v_role text := coalesce(current_setting('request.jwt.claim.role',true),'');
begin
  if new.status is not distinct from old.status then return new; end if;
  if v_role='service_role' then
    if (old.status='payment_pending' and new.status in ('pending','cancelled'))
       or (old.status='offered' and new.status in ('pending','cancelled'))
       or (old.status='declined' and new.status in ('pending','cancelled')) then return new; end if;
  end if;
  if old.status='offered' and new.status in ('accepted','declined') then
    if old.offer_expires_at is null or old.offer_expires_at<=now() then raise exception 'This doctor offer has expired'; end if;
    if auth.uid() is distinct from old.doctor_id then raise exception 'Only the currently assigned doctor can respond to this offer'; end if;
    if new.doctor_id is distinct from old.doctor_id then raise exception 'The assigned doctor cannot be changed while responding to an offer'; end if;
    if new.status='accepted' and not exists(select 1 from public.doctor_profiles p where p.id=old.doctor_id and p.verification_status='verified') then
      raise exception 'A verified doctor is required to accept a request';
    end if;
    new.offer_expires_at:=null;
    return new;
  end if;
  if old.status='accepted' and new.status='in_progress' then return new; end if;
  if old.status='in_progress' and new.status='completed' then return new; end if;
  raise exception 'Invalid consultation status transition: % -> %',old.status,new.status;
end;
$$;
drop trigger if exists enforce_consultation_status_transition on public.consultation_requests;
create trigger enforce_consultation_status_transition before update of status on public.consultation_requests
for each row execute function public.enforce_consultation_status_transition();

create or replace function public.record_doctor_offer_response()
returns trigger language plpgsql set search_path=public as $$
begin
  if old.status='offered' and new.status in ('accepted','declined') then
    update public.doctor_offer_attempts set state=new.status,responded_at=now()
    where consultation_id=new.id and doctor_id=old.doctor_id and state='offered';
  end if;
  return new;
end;
$$;
drop trigger if exists record_doctor_offer_response on public.consultation_requests;
create trigger record_doctor_offer_response after update of status on public.consultation_requests
for each row execute function public.record_doctor_offer_response();

create or replace function public.respond_to_doctor_offer(p_request_id uuid,p_decision text)
returns table(request_id uuid,request_status text,assigned_doctor_id uuid,offer_expires_at timestamptz,attempt_number integer)
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_request public.consultation_requests%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_decision not in ('accepted','declined') then raise exception 'Invalid offer decision'; end if;
  select * into v_request from public.consultation_requests where id=p_request_id for update;
  if not found or v_request.doctor_id is distinct from auth.uid() then raise exception 'This offer is not assigned to your doctor account'; end if;
  if v_request.status<>'offered' or v_request.offer_expires_at is null or v_request.offer_expires_at<=now() then
    raise exception 'This offer has expired or is no longer active';
  end if;
  if p_decision='accepted' then
    update public.consultation_requests set status='accepted',accepted_at=now(),offer_expires_at=null where id=p_request_id;
  else
    update public.consultation_requests set status='declined',offer_expires_at=null where id=p_request_id;
    perform public.offer_next_doctor(p_request_id,10);
  end if;
  return query select r.id,r.status,r.doctor_id,r.offer_expires_at,r.offer_attempt_count
    from public.consultation_requests r where r.id=p_request_id;
end;
$$;
revoke all on function public.respond_to_doctor_offer(uuid,text) from public,anon;
grant execute on function public.respond_to_doctor_offer(uuid,text) to authenticated;

create table if not exists public.consultation_payments (
  id uuid primary key default gen_random_uuid(),
  consultation_id uuid not null references public.consultation_requests(id) on delete cascade,
  patient_id uuid not null,
  doctor_id uuid references public.doctor_profiles(id) on delete set null,
  provider text not null default 'razorpay' check(provider='razorpay'),
  provider_payment_link_id text unique,
  provider_payment_id text unique,
  provider_event_id text unique,
  payment_link_url text,
  amount_paise integer not null check(amount_paise>0),
  currency char(3) not null default 'INR',
  status text not null default 'created' check(status in ('created','paid','expired','cancelled','failed')),
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
alter table public.consultation_payments enable row level security;
revoke all on public.consultation_payments from anon,authenticated;
grant all on public.consultation_payments to service_role;
create index if not exists consultation_payments_patient_idx on public.consultation_payments(patient_id,created_at desc);
create index if not exists consultation_payments_consultation_idx on public.consultation_payments(consultation_id,created_at desc);

create unique index if not exists doctor_ledger_consultation_credit_unique
  on public.doctor_ledger_entries(consultation_id,doctor_id)
  where consultation_id is not null and entry_type='consultation_credit';

create or replace function public.credit_doctor_after_paid_completion()
returns trigger language plpgsql set search_path=public as $$
begin
  if new.status='completed' and new.payment_status='paid' and new.doctor_id is not null
     and (old.status is distinct from new.status or old.payment_status is distinct from new.payment_status) then
    insert into public.doctor_ledger_entries(doctor_id,consultation_id,entry_type,amount_paise,currency,description)
    values(new.doctor_id,new.id,'consultation_credit',new.doctor_entitlement_paise,'INR','Doctor entitlement for completed Medlive consultation')
    on conflict (consultation_id,doctor_id) where consultation_id is not null and entry_type='consultation_credit' do nothing;
  end if;
  return new;
end;
$$;
drop trigger if exists credit_doctor_after_paid_completion on public.consultation_requests;
create trigger credit_doctor_after_paid_completion after update of status,payment_status on public.consultation_requests
for each row execute function public.credit_doctor_after_paid_completion();

create table if not exists public.doctor_withdrawal_requests (
  id uuid primary key default gen_random_uuid(),
  doctor_id uuid not null references public.doctor_profiles(id) on delete cascade,
  amount_paise integer not null check(amount_paise>=10000),
  method text not null check(method in ('online_upi','offline_manual')),
  upi_id text,
  status text not null default 'requested' check(status in ('requested','processing','paid','rejected','cancelled')),
  requested_at timestamptz not null default now(),
  reviewed_at timestamptz,
  processed_at timestamptz,
  admin_note text,
  transfer_reference text,
  check((method='online_upi' and upi_id is not null and upi_id ~ '^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9.-]{2,64}$')
     or (method='offline_manual' and upi_id is null))
);
alter table public.doctor_withdrawal_requests enable row level security;
revoke all on public.doctor_withdrawal_requests from anon,authenticated;
grant select on public.doctor_withdrawal_requests to authenticated;
drop policy if exists "doctor reads own withdrawals" on public.doctor_withdrawal_requests;
create policy "doctor reads own withdrawals" on public.doctor_withdrawal_requests
  for select to authenticated using((select auth.uid())=doctor_id);
grant all on public.doctor_withdrawal_requests to service_role;
create index if not exists doctor_withdrawal_doctor_created_idx on public.doctor_withdrawal_requests(doctor_id,requested_at desc);

create or replace function public.request_doctor_withdrawal(p_amount_paise integer,p_method text,p_upi_id text default null)
returns public.doctor_withdrawal_requests
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_doctor_id uuid:=auth.uid(); v_balance bigint; v_pending bigint; v_row public.doctor_withdrawal_requests;
begin
  if v_doctor_id is null then raise exception 'Authentication required'; end if;
  if p_amount_paise is null or p_amount_paise<10000 then raise exception 'Minimum withdrawal is ₹100'; end if;
  if p_method not in ('online_upi','offline_manual') then raise exception 'Choose online UPI or offline manual withdrawal'; end if;
  if p_method='online_upi' and (p_upi_id is null or p_upi_id !~ '^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9.-]{2,64}$') then
    raise exception 'Enter a valid UPI ID for online withdrawal';
  end if;
  if p_method='offline_manual' and p_upi_id is not null then raise exception 'Do not provide a UPI ID for offline withdrawal'; end if;
  perform 1 from public.doctor_profiles where id=v_doctor_id for update;
  if not found then raise exception 'Doctor profile not found'; end if;
  select coalesce(sum(e.amount_paise),0)::bigint into v_balance from public.doctor_ledger_entries e where e.doctor_id=v_doctor_id;
  select coalesce(sum(w.amount_paise),0)::bigint into v_pending from public.doctor_withdrawal_requests w
    where w.doctor_id=v_doctor_id and w.status in ('requested','processing');
  if p_amount_paise>v_balance-v_pending then raise exception 'Insufficient available earnings for this withdrawal request'; end if;
  insert into public.doctor_withdrawal_requests(doctor_id,amount_paise,method,upi_id)
    values(v_doctor_id,p_amount_paise,p_method,nullif(btrim(p_upi_id),'')) returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.request_doctor_withdrawal(integer,text,text) from public,anon;
grant execute on function public.request_doctor_withdrawal(integer,text,text) to authenticated;

create or replace function public.get_doctor_wallet_summary()
returns table(earned_paise bigint,paid_out_paise bigint,pending_withdrawal_paise bigint,available_paise bigint)
language sql security invoker set search_path=public as $$
  with ledger as (
    select coalesce(sum(case when amount_paise>0 then amount_paise else 0 end),0)::bigint as earned,
      coalesce(sum(case when entry_type='payout' then abs(amount_paise) else 0 end),0)::bigint as paid
    from public.doctor_ledger_entries where doctor_id=auth.uid()
  ), withdrawals as (
    select coalesce(sum(amount_paise),0)::bigint as pending from public.doctor_withdrawal_requests
    where doctor_id=auth.uid() and status in ('requested','processing')
  )
  select ledger.earned,ledger.paid,withdrawals.pending,greatest(0,ledger.earned-ledger.paid-withdrawals.pending)
  from ledger,withdrawals;
$$;
revoke all on function public.get_doctor_wallet_summary() from public,anon;
grant execute on function public.get_doctor_wallet_summary() to authenticated;

notify pgrst,'reload schema';
