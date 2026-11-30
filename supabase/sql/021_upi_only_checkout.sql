-- Medlive UPI-only patient payment and manual verification workflow.
-- Apply only to the dedicated Medlive Doctor Supabase project, after migration 019.

alter table public.consultation_requests
  drop constraint if exists consultation_requests_payment_status_check;
alter table public.consultation_requests
  add constraint consultation_requests_payment_status_check
  check (payment_status in ('not_required','pending','pending_verification','paid','failed','refunded','deferred'));

alter table public.consultation_payments
  drop constraint if exists consultation_payments_provider_check;
alter table public.consultation_payments
  add constraint consultation_payments_provider_check
  check (provider in ('razorpay','upi_manual'));
alter table public.consultation_payments
  drop constraint if exists consultation_payments_status_check;
alter table public.consultation_payments
  add constraint consultation_payments_status_check
  check (status in ('created','pending_verification','paid','expired','cancelled','failed'));

alter table public.consultation_payments
  add column if not exists expires_at timestamptz,
  add column if not exists upi_transaction_reference text,
  add column if not exists upi_utr text,
  add column if not exists submitted_at timestamptz,
  add column if not exists verified_at timestamptz,
  add column if not exists review_note text;
alter table public.consultation_payments alter column provider set default 'upi_manual';

-- Expire unused legacy checkout sessions so patients cannot reuse card links.
update public.consultation_payments
set status = 'expired'
where provider = 'razorpay' and status = 'created';

create unique index if not exists consultation_payments_utr_unique
  on public.consultation_payments(upi_utr) where upi_utr is not null;
create index if not exists consultation_payments_pending_verification_idx
  on public.consultation_payments(status, submitted_at) where status = 'pending_verification';

create or replace function public.submit_upi_payment(
  p_payment_id uuid, p_patient_id uuid, p_utr text
)
returns table(payment_id uuid, consultation_id uuid, payment_status text)
language plpgsql security definer set search_path = public, pg_temp
as $function$
declare
  v_payment public.consultation_payments%rowtype;
  v_request public.consultation_requests%rowtype;
  v_utr text := upper(btrim(coalesce(p_utr, '')));
  v_standard boolean;
  v_emergency boolean;
begin
  -- EXECUTE is revoked from PUBLIC, anon and authenticated, and granted
  -- only to service_role. Do not rely on legacy request.jwt.claim.role,
  -- which is not populated for the current Supabase secret API key format.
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
  v_standard := v_request.request_type = 'standard'
    and v_request.status = 'payment_pending'
    and v_request.payment_status in ('pending','failed');
  v_emergency := v_request.request_type = 'emergency'
    and v_request.status = 'completed'
    and v_request.payment_status = 'deferred';
  if not (v_standard or v_emergency) then
    raise exception 'Consultation is not waiting for UPI payment';
  end if;

  update public.consultation_payments
  set status = 'pending_verification', upi_utr = v_utr, submitted_at = now()
  where id = p_payment_id;
  update public.consultation_requests
  set payment_status = 'pending_verification'
  where id = v_request.id;
  return query select p.id, p.consultation_id, p.status
    from public.consultation_payments p where p.id = p_payment_id;
end;
$function$;
revoke all on function public.submit_upi_payment(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.submit_upi_payment(uuid,uuid,text) to service_role;

create table if not exists public.upi_payment_review_events (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.consultation_payments(id) on delete cascade,
  consultation_id uuid not null references public.consultation_requests(id) on delete cascade,
  decision text not null check (decision in ('approved','rejected')),
  reviewer text not null default 'admin_api',
  note text,
  created_at timestamptz not null default now()
);
alter table public.upi_payment_review_events enable row level security;
revoke all on public.upi_payment_review_events from public, anon, authenticated;
grant all on public.upi_payment_review_events to service_role;

create or replace function public.admin_review_upi_payment(
  p_payment_id uuid, p_decision text, p_note text default null, p_reviewer text default 'admin_api'
)
returns table(payment_id uuid, consultation_id uuid, patient_id uuid, payment_status text, request_status text)
language plpgsql security definer set search_path = public, pg_temp
as $function$
declare
  v_payment public.consultation_payments%rowtype;
  v_request public.consultation_requests%rowtype;
  v_standard boolean;
  v_emergency boolean;
begin
  -- Function EXECUTE is revoked from PUBLIC, anon and authenticated,
  -- and granted only to service_role. Do not rely on legacy JWT role settings.
  if p_decision not in ('approved','rejected') then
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
  v_standard := v_request.request_type = 'standard' and v_request.status = 'payment_pending';
  v_emergency := v_request.request_type = 'emergency' and v_request.status = 'completed';
  if not (v_standard or v_emergency) or v_request.payment_status <> 'pending_verification' then
    raise exception 'Consultation is not awaiting UPI verification';
  end if;

  if p_decision = 'approved' then
    update public.consultation_payments
    set status = 'paid', paid_at = now(), verified_at = now(), review_note = nullif(btrim(p_note), '')
    where id = p_payment_id;
    -- This RPC is executable only by service_role. Set the transaction-local
    -- legacy claim expected by enforce_consultation_status_transition().
    -- It resets automatically when the transaction ends.
    perform set_config('request.jwt.claim.role', 'service_role', true);
    update public.consultation_requests
    set payment_status = 'paid',
        status = case when v_standard then 'pending' else status end,
        doctor_id = case when v_standard then null else doctor_id end,
        offer_expires_at = case when v_standard then null else offer_expires_at end
    where id = v_request.id;
  else
    update public.consultation_payments
    set status = 'failed', verified_at = now(), review_note = nullif(btrim(p_note), '')
    where id = p_payment_id;
    update public.consultation_requests
    set payment_status = case when v_standard then 'failed' else 'deferred' end
    where id = v_request.id;
  end if;

  insert into public.upi_payment_review_events(payment_id, consultation_id, decision, reviewer, note)
  values (p_payment_id, v_request.id, p_decision,
    coalesce(nullif(btrim(p_reviewer), ''), 'admin_api'), nullif(btrim(p_note), ''));
  return query
  select p.id, r.id, r.patient_id, p.status, r.status
  from public.consultation_payments p
  join public.consultation_requests r on r.id = p.consultation_id
  where p.id = p_payment_id;
end;
$function$;
revoke all on function public.admin_review_upi_payment(uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.admin_review_upi_payment(uuid,text,text,text) to service_role;

notify pgrst, 'reload schema';

-- Edge Functions use the server-only service_role for cross-project brokering.
-- Keep this key out of both mobile apps. Client roles remain governed by RLS.
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL PRIVILEGES ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL PRIVILEGES ON SEQUENCES TO service_role;
