-- Manual review and settlement for doctor withdrawal requests.
-- Apply only to the Medlive Doctor Supabase project after migration 020_doctor_payouts.sql.

create or replace function public.admin_review_doctor_withdrawal(
  p_withdrawal_id uuid,
  p_decision text,
  p_admin_note text default null,
  p_transfer_reference text default null
)
returns public.doctor_withdrawal_requests
language plpgsql security definer set search_path = public, pg_temp
as $function$
declare
  v_row public.doctor_withdrawal_requests%rowtype;
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required to review doctor withdrawals';
  end if;
  if p_decision not in ('processing','paid','rejected') then
    raise exception 'Choose processing, paid or rejected';
  end if;
  select * into v_row from public.doctor_withdrawal_requests
  where id = p_withdrawal_id for update;
  if not found then raise exception 'Withdrawal request not found'; end if;
  if v_row.status in ('paid','rejected','cancelled') then
    raise exception 'This withdrawal request has already been closed';
  end if;
  if p_decision = 'paid' and length(btrim(coalesce(p_transfer_reference,''))) < 6 then
    raise exception 'Enter the transfer UTR or settlement reference before marking this withdrawal paid';
  end if;
  if p_decision = 'processing' then
    update public.doctor_withdrawal_requests
    set status = 'processing', reviewed_at = coalesce(reviewed_at,now()),
        admin_note = nullif(btrim(p_admin_note),'')
    where id = p_withdrawal_id returning * into v_row;
  elsif p_decision = 'paid' then
    update public.doctor_withdrawal_requests
    set status = 'paid', reviewed_at = coalesce(reviewed_at,now()), processed_at = now(),
        transfer_reference = btrim(p_transfer_reference),
        admin_note = nullif(btrim(p_admin_note),'')
    where id = p_withdrawal_id returning * into v_row;
  else
    update public.doctor_withdrawal_requests
    set status = 'rejected', reviewed_at = coalesce(reviewed_at,now()),
        admin_note = nullif(btrim(p_admin_note),'')
    where id = p_withdrawal_id returning * into v_row;
  end if;
  return v_row;
end;
$function$;
revoke all on function public.admin_review_doctor_withdrawal(uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.admin_review_doctor_withdrawal(uuid,text,text,text) to service_role;

notify pgrst, 'reload schema';