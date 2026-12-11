-- Public remote-config privacy and stale prepaid consultation refund hardening.
-- Apply to the Medlive Doctor Supabase project.
-- Targeted notification payloads are not public app configuration. They are
-- delivered through authenticated push tokens and must never be persisted in
-- the anonymously readable recent_notifications array.

create or replace function public.sanitize_public_app_remote_notifications()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_notifications jsonb;
begin
  if new.config is null or jsonb_typeof(new.config) <> 'object' then
    new.config := '{}'::jsonb;
  end if;

  v_notifications := new.config -> 'recent_notifications';
  if jsonb_typeof(v_notifications) = 'array' then
    select coalesce(jsonb_agg(item), '[]'::jsonb)
      into v_notifications
      from jsonb_array_elements(v_notifications) as rows(item)
     where coalesce(item ->> 'target_user_id', '') = ''
       and coalesce(item ->> 'audience', '') not in ('single_patient', 'single_doctor');
    new.config := jsonb_set(new.config, '{recent_notifications}', v_notifications, true);
  end if;

  return new;
end;
$function$;

-- Remove any private items written by older Admin Worker versions before
-- installing the guard for all future inserts and updates.
update public.app_remote_configs config_row
   set config = jsonb_set(
     config_row.config,
     '{recent_notifications}',
     coalesce((
       select jsonb_agg(item)
         from jsonb_array_elements(
           case
             when jsonb_typeof(config_row.config -> 'recent_notifications') = 'array'
               then config_row.config -> 'recent_notifications'
             else '[]'::jsonb
           end
         ) as rows(item)
        where coalesce(item ->> 'target_user_id', '') = ''
          and coalesce(item ->> 'audience', '') not in ('single_patient', 'single_doctor')
     ), '[]'::jsonb),
     true
   )
 where jsonb_typeof(config_row.config -> 'recent_notifications') = 'array';

drop trigger if exists sanitize_public_app_remote_notifications on public.app_remote_configs;
create trigger sanitize_public_app_remote_notifications
before insert or update of config on public.app_remote_configs
for each row
execute function public.sanitize_public_app_remote_notifications();

revoke all on function public.sanitize_public_app_remote_notifications() from public, anon, authenticated;

-- A declined doctor offer may be retried against another clinician. If it stays
-- declined after the retry grace period, expire it. The existing terminal-state
-- refund trigger then credits the exact recorded debit, idempotently.
create or replace function public.expire_stale_declined_patient_consultations(
  p_patient_id uuid default null
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_expired integer := 0;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('medlive.internal_dispatch', 'on', true);

  update public.consultation_requests request
     set status = 'expired',
         offer_expires_at = null
   where request.status = 'declined'
     and request.payment_status = 'paid'
     and coalesce(
       (
         select max(attempt.responded_at)
           from public.doctor_offer_attempts attempt
          where attempt.consultation_id = request.id
            and attempt.state = 'declined'
       ),
       request.updated_at
     ) <= now() - interval '2 minutes'
     and (p_patient_id is null or request.patient_id = p_patient_id)
     and not exists (
       select 1
         from public.doctor_offer_attempts attempt
        where attempt.consultation_id = request.id
          and attempt.state = 'offered'
          and attempt.expires_at > now()
     )
     and not exists (
       select 1
         from public.audio_call_sessions call
        where call.consultation_id = request.id
          and call.status in ('ringing', 'connected')
     );

  get diagnostics v_expired = row_count;
  return v_expired;
end;
$function$;

revoke all on function public.expire_stale_declined_patient_consultations(uuid) from public, anon, authenticated;
grant execute on function public.expire_stale_declined_patient_consultations(uuid) to service_role;

-- When a patient creates a new request, reconcile any old declined prepaid
-- request first. The status trigger refunds the original debit in the same
-- transaction; a duplicate attempt cannot mint a second credit.
create or replace function public.expire_stale_declined_before_new_request()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  perform public.expire_stale_declined_patient_consultations(new.patient_id);
  return new;
end;
$function$;

revoke all on function public.expire_stale_declined_before_new_request() from public, anon, authenticated;

drop trigger if exists expire_stale_declined_before_new_request on public.consultation_requests;
create trigger expire_stale_declined_before_new_request
before insert on public.consultation_requests
for each row
execute function public.expire_stale_declined_before_new_request();

-- Also reconcile declines when pg_cron is enabled on this Supabase project.
do $schedule$
declare
  v_job_id bigint;
begin
  if exists (select 1 from pg_catalog.pg_extension where extname = 'pg_cron') then
    for v_job_id in execute
      'select jobid from cron.job where jobname = ''medlive-expire-declined-consultations'''
    loop
      execute format('select cron.unschedule(%s)', v_job_id);
    end loop;
    execute $job$
      select cron.schedule(
        'medlive-expire-declined-consultations',
        '* * * * *',
        'select public.expire_stale_declined_patient_consultations()'
      )
    $job$;
  end if;
end;
$schedule$;

notify pgrst, 'reload schema';
