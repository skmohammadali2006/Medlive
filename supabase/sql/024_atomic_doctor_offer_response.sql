-- Record the doctor's offer response atomically with the consultation transition.
-- Apply only to the Medlive Doctor Supabase project after migration 019.

create or replace function public.respond_to_doctor_offer(
  p_request_id uuid,
  p_decision text
)
returns table(
  request_id uuid,
  request_status text,
  assigned_doctor_id uuid,
  offer_expires_at timestamptz,
  attempt_number integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_request public.consultation_requests%rowtype;
  v_attempt public.doctor_offer_attempts%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if p_decision not in ('accepted','declined') then
    raise exception 'Invalid offer decision';
  end if;

  select * into v_request
  from public.consultation_requests
  where id = p_request_id
  for update;

  if not found or v_request.doctor_id is distinct from auth.uid() then
    raise exception 'This offer is not assigned to your doctor account';
  end if;
  if v_request.status <> 'offered'
     or v_request.offer_expires_at is null
     or v_request.offer_expires_at <= now() then
    raise exception 'This offer has expired or is no longer active';
  end if;

  select * into v_attempt
  from public.doctor_offer_attempts
  where consultation_id = p_request_id
    and doctor_id = auth.uid()
    and state = 'offered'
  for update;

  if not found then
    raise exception 'The active doctor offer attempt could not be found';
  end if;

  if p_decision = 'accepted' then
    update public.consultation_requests
    set status = 'accepted',
        accepted_at = now(),
        offer_expires_at = null
    where id = p_request_id;
  else
    update public.consultation_requests
    set status = 'declined',
        offer_expires_at = null
    where id = p_request_id;
  end if;

  update public.doctor_offer_attempts
  set state = p_decision,
      responded_at = now()
  where id = v_attempt.id
    and state = 'offered';

  return query
  select r.id, r.status, r.doctor_id, r.offer_expires_at, r.offer_attempt_count
  from public.consultation_requests r
  where r.id = p_request_id;
end;
$function$;

revoke all on function public.respond_to_doctor_offer(uuid,text) from public, anon;
grant execute on function public.respond_to_doctor_offer(uuid,text) to authenticated;

notify pgrst, 'reload schema';
