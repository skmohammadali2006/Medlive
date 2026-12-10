-- 050: Doctor admin intervention, deferred earnings, and modern service-role compatibility.
-- Apply only to the dedicated Medlive Doctor Supabase project after migrations 042-049.

-- Modern sb_secret/service-role requests expose the active PostgreSQL role even when
-- request.jwt.claim.role is absent. Preserve the legacy JWT-claim fallback.
create or replace function public.enforce_consultation_status_transition()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_role text := coalesce(
    nullif(current_setting('role', true), ''),
    current_setting('request.jwt.claim.role', true),
    ''
  );
  v_internal text := coalesce(current_setting('medlive.internal_dispatch', true), '');
begin
  -- Payment-status-only updates are valid and must reach the separate
  -- settlement trigger, which promotes pending deferred earnings to paid.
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

-- Restore the settlement-aware state machine that migration 031 replaced.
-- Deferred consultations stay pending and cannot be withdrawn until payment becomes paid.
create or replace function public.credit_doctor_after_paid_completion()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.status = 'completed' and new.doctor_id is not null then
    if new.payment_status = 'paid' then
      if exists (
        select 1 from public.doctor_ledger_entries e
        where e.consultation_id = new.id
          and e.doctor_id = new.doctor_id
          and e.entry_type = 'consultation_credit'
      ) then
        delete from public.doctor_ledger_entries e
        where e.consultation_id = new.id
          and e.doctor_id = new.doctor_id
          and e.entry_type = 'consultation_pending_payment';
      else
        update public.doctor_ledger_entries e
        set entry_type = 'consultation_credit',
            amount_paise = new.doctor_entitlement_paise,
            currency = 'INR',
            description = 'Doctor entitlement for completed and paid Medlive consultation'
        where e.consultation_id = new.id
          and e.doctor_id = new.doctor_id
          and e.entry_type = 'consultation_pending_payment';

        if not found then
          insert into public.doctor_ledger_entries(
            doctor_id, consultation_id, entry_type, amount_paise, currency, description
          )
          values (
            new.doctor_id, new.id, 'consultation_credit',
            new.doctor_entitlement_paise, 'INR',
            'Doctor entitlement for completed and paid Medlive consultation'
          )
          on conflict (consultation_id, doctor_id)
            where consultation_id is not null and entry_type = 'consultation_credit'
          do nothing;
        end if;
      end if;
    elsif new.payment_status in ('deferred', 'pending_verification') then
      if not exists (
        select 1 from public.doctor_ledger_entries e
        where e.consultation_id = new.id
          and e.doctor_id = new.doctor_id
          and e.entry_type = 'consultation_credit'
      ) then
        insert into public.doctor_ledger_entries(
          doctor_id, consultation_id, entry_type, amount_paise, currency, description
        )
        values (
          new.doctor_id, new.id, 'consultation_pending_payment',
          new.doctor_entitlement_paise, 'INR',
          'Completed consultation, awaiting patient payment verification'
        )
        on conflict (consultation_id, doctor_id)
          where consultation_id is not null and entry_type = 'consultation_pending_payment'
        do nothing;
      end if;
    end if;
  end if;

  return new;
end;
$function$;

drop trigger if exists credit_doctor_after_paid_completion on public.consultation_requests;
create trigger credit_doctor_after_paid_completion
after update of status, payment_status on public.consultation_requests
for each row execute function public.credit_doctor_after_paid_completion();

-- Admin cancellation is atomic with the existing refund-on-unanswered trigger.
-- Live/accepted consultations cannot be cancelled through this administrative endpoint.
create or replace function public.admin_cancel_consultation(
  p_request_id uuid
)
returns table(
  request_id uuid,
  patient_id uuid,
  doctor_id uuid,
  request_status text,
  payment_status text,
  refunded boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_request public.consultation_requests%rowtype;
  v_refunded boolean := false;
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required to cancel a consultation';
  end if;

  select * into v_request
  from public.consultation_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Consultation request not found';
  end if;
  if v_request.status not in ('payment_pending', 'pending', 'offered', 'declined') then
    raise exception 'Only an unaccepted consultation can be cancelled from Admin';
  end if;

  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('medlive.internal_dispatch', 'on', true);

  update public.doctor_offer_attempts
  set state = 'cancelled',
      responded_at = coalesce(responded_at, now())
  where consultation_id = p_request_id
    and state = 'offered';

  update public.consultation_requests
  set status = 'cancelled',
      offer_expires_at = null
  where id = p_request_id;

  -- The existing refund RPC checks the original Patient wallet debit, is idempotent,
  -- and updates payment_status to refunded. Deferred emergency requests return false
  -- because no upfront debit exists. Run it in this transaction with cancellation.
  select coalesce(r.refunded, false)
  into v_refunded
  from public.refund_patient_wallet_for_consultation(
    p_request_id,
    'Medlive Admin cancelled an unaccepted consultation'
  ) r;

  select * into v_request
  from public.consultation_requests
  where id = p_request_id;

  return query
  select
    v_request.id,
    v_request.patient_id,
    v_request.doctor_id,
    v_request.status,
    v_request.payment_status,
    v_refunded;
end;
$$;

revoke all on function public.admin_cancel_consultation(uuid) from public, anon, authenticated;
grant execute on function public.admin_cancel_consultation(uuid) to service_role;

-- Manual reassignment preserves dispatch invariants: a verified, active, accepting doctor,
-- a unique offer attempt, a valid expiry, and an atomic offered-state update.
create or replace function public.admin_reassign_consultation(
  p_request_id uuid,
  p_doctor_id uuid,
  p_offer_seconds integer default 30
)
returns table(
  request_id uuid,
  assigned_doctor_id uuid,
  request_status text,
  offer_expires_at timestamptz,
  attempt_number integer,
  doctor_name text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_request public.consultation_requests%rowtype;
  v_doctor public.doctor_profiles%rowtype;
  v_attempt integer;
  v_expiry timestamptz;
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required to reassign a consultation';
  end if;
  if p_offer_seconds < 5 or p_offer_seconds > 60 then
    raise exception 'Offer duration must be between 5 and 60 seconds';
  end if;

  select * into v_request
  from public.consultation_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Consultation request not found';
  end if;
  if v_request.status not in ('pending', 'offered', 'declined')
     or v_request.payment_status not in ('paid', 'deferred') then
    raise exception 'Only an unpaid-to-provider pending, offered or declined request can be reassigned';
  end if;

  select * into v_doctor
  from public.doctor_profiles
  where id = p_doctor_id
  for update;
  if not found
     or v_doctor.verification_status <> 'verified'
     or v_doctor.account_status <> 'active'
     or v_doctor.is_accepting_requests is distinct from true then
    raise exception 'The target doctor must be verified, active and accepting requests';
  end if;
  if v_request.doctor_id = p_doctor_id then
    raise exception 'Choose a different doctor from the current assignment';
  end if;
  if v_request.specialty is not null
     and not exists (
       select 1 from public.doctor_specialties s
       where s.doctor_id = p_doctor_id
         and lower(s.specialty) = lower(v_request.specialty)
     )
     and not (
       v_request.allow_specialty_fallback
       and exists (
         select 1 from public.doctor_specialties s
         where s.doctor_id = p_doctor_id
           and lower(s.specialty) = 'general medicine'
       )
     ) then
    raise exception 'The target doctor does not match the requested specialty';
  end if;

  if exists (
    select 1 from public.doctor_offer_attempts
    where consultation_id = p_request_id and doctor_id = p_doctor_id
  ) then
    raise exception 'The target doctor has already received an offer for this consultation';
  end if;

  if (
    select count(*) from public.consultation_requests active
    where active.doctor_id = p_doctor_id
      and active.id <> p_request_id
      and (
        active.status in ('accepted', 'in_progress')
        or (active.status = 'offered' and active.offer_expires_at > now())
      )
  ) >= v_doctor.max_concurrent_consultations then
    raise exception 'The target doctor has reached their concurrent consultation limit';
  end if;

  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('medlive.internal_dispatch', 'on', true);

  update public.doctor_offer_attempts
  set state = 'cancelled',
      responded_at = coalesce(responded_at, now())
  where consultation_id = p_request_id
    and doctor_id = v_request.doctor_id
    and state = 'offered';

  select greatest(
    coalesce(v_request.offer_attempt_count, 0),
    coalesce((select max(a.attempt_number) from public.doctor_offer_attempts a where a.consultation_id = p_request_id), 0)
  ) + 1
  into v_attempt;
  v_expiry := now() + make_interval(secs => p_offer_seconds);

  insert into public.doctor_offer_attempts(
    consultation_id, doctor_id, attempt_number, state, offered_at, expires_at
  )
  values (p_request_id, p_doctor_id, v_attempt, 'offered', now(), v_expiry);

  update public.consultation_requests
  set doctor_id = p_doctor_id,
      status = 'offered',
      offer_attempt_count = v_attempt,
      offer_expires_at = v_expiry
  where id = p_request_id;

  return query select
    v_request.id,
    p_doctor_id,
    'offered'::text,
    v_expiry,
    v_attempt,
    v_doctor.full_name;
end;
$$;

revoke all on function public.admin_reassign_consultation(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.admin_reassign_consultation(uuid, uuid, integer) to service_role;

-- Service-only bridge for Patient-project identities. The caller must first validate
-- the Patient JWT against the dedicated Patient Auth endpoint in the Edge Function.
create or replace function public.submit_community_question_for_patient(
  p_patient_id uuid,
  p_author_label text,
  p_specialty text,
  p_question text
)
returns public.community_qa_questions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.community_qa_questions;
  v_question text := btrim(coalesce(p_question, ''));
  v_author text := coalesce(nullif(btrim(coalesce(p_author_label, '')), ''), 'Anonymous Patient');
  v_specialty text := coalesce(nullif(btrim(coalesce(p_specialty, '')), ''), 'General Medicine');
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required to bridge patient Q&A identity';
  end if;
  if p_patient_id is null then
    raise exception 'A verified Patient identity is required';
  end if;
  if char_length(v_question) < 10 or char_length(v_question) > 600 then
    raise exception 'Question must be between 10 and 600 characters';
  end if;

  insert into public.community_qa_questions(patient_id, author_label, specialty, question)
  values (p_patient_id, left(v_author, 80), left(v_specialty, 80), v_question)
  returning * into v_row;
  return v_row;
end;
$$;

revoke all on function public.submit_community_question_for_patient(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.submit_community_question_for_patient(uuid, text, text, text) to service_role;

notify pgrst, 'reload schema';
