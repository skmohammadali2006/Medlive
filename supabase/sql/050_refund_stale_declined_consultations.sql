-- Doctor Supabase only. Apply after 049_doctor_finance_config_hardening.sql.
-- A doctor decline is a retryable dispatch state. If dispatch does not recover,
-- expire only old, prepaid declined requests so the existing refund trigger
-- can return the exact wallet debit exactly once.

create index if not exists consultation_requests_stale_declined_paid_idx
  on public.consultation_requests(updated_at)
  where status = 'declined' and payment_status = 'paid';

create or replace function public.expire_stale_declined_consultations(
  p_patient_id uuid default null,
  p_stale_minutes integer default 10
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_expired_count integer := 0;
begin
  if p_stale_minutes is null or p_stale_minutes < 1 or p_stale_minutes > 60 then
    raise exception 'Stale decline threshold must be between 1 and 60 minutes';
  end if;

  -- This RPC is service-role only. The cron job runs as the database owner.
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     and session_user not in ('postgres', 'supabase_admin') then
    raise exception 'Service role or database owner required';
  end if;

  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('medlive.internal_dispatch', 'on', true);

  with stale as (
    update public.consultation_requests r
       set status = 'expired',
           offer_expires_at = null
     where r.status = 'declined'
       and r.payment_status = 'paid'
       and coalesce(r.updated_at, r.created_at) <= now() - make_interval(mins => p_stale_minutes)
       and (p_patient_id is null or r.patient_id = p_patient_id)
       and not exists (
         select 1
           from public.audio_call_sessions ac
          where ac.consultation_id = r.id
            and ac.status in ('ringing', 'connected')
       )
     returning r.id
  ),
  close_attempts as (
    update public.doctor_offer_attempts doa
       set state = 'expired',
           responded_at = coalesce(doa.responded_at, now())
     where doa.state = 'offered'
       and doa.consultation_id in (select id from stale)
     returning doa.id
  )
  select count(*)::integer into v_expired_count from stale;

  -- The 031 refund trigger handles declined -> expired. The 042 refund
  -- function credits only the original debit and is idempotent per consultation.
  return v_expired_count;
end;
$function$;

revoke all on function public.expire_stale_declined_consultations(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.expire_stale_declined_consultations(uuid, integer)
  to service_role;

-- Recover any already-stale declined rows immediately on migration.
select public.expire_stale_declined_consultations(null, 10);

-- Sweep all patients every five minutes. New consultation creation also calls
-- the per-patient RPC as a fail-closed preflight, so a new paid request cannot
-- proceed while its prior declined debit remains unreconciled.
create extension if not exists pg_cron;

do $schedule$
declare
  v_job_id bigint;
begin
  for v_job_id in
    select jobid from cron.job
    where jobname = 'medlive-expire-stale-declined-consultations'
  loop
    perform cron.unschedule(v_job_id);
  end loop;

  perform cron.schedule(
    'medlive-expire-stale-declined-consultations',
    '*/5 * * * *',
    'select public.expire_stale_declined_consultations(null, 10);'
  );
end;
$schedule$;

notify pgrst, 'reload schema';
