-- Additive production hotfix. Apply only to MEDLIVE-ADMIN.
-- The grant-consumption function now recognises Patient Health Vault files as
-- Patient-project resources. Expired/consumed one-time challenges are purged
-- after a seven-day investigation window; medical access audit rows are retained.

create or replace function public.medlive_admin_consume_medical_decrypt_challenge(
  p_admin_user_id uuid,
  p_challenge_id uuid,
  p_patient_id uuid,
  p_resource_type text,
  p_resource_id uuid,
  p_consultation_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_grant_id uuid;
begin
  update public.admin_medical_decrypt_challenges c
  set consumed_at = now()
  from public.admin_medical_access_grants g
  join public.admin_approval_requests ar
    on ar.id = g.approval_request_id
   and ar.status = 'executed'
   and ar.action_key = 'records.view_restricted'
   and ar.requested_by = g.requested_by
   and ar.approved_by = g.approved_by
   and ar.target_id = g.resource_id::text
   and ar.target_project = case
     when g.resource_type in ('patient_health_record','patient_health_vault_record','patient_health_vault_metadata','carecore_ai_log','patient_profile') then 'patient'
     else 'doctor'
   end
  join public.admin_users requester
    on requester.id = g.requested_by
   and requester.status = 'active'
   and requester.role_key in ('clinical_admin','owner_root')
  join public.admin_users approver
    on approver.id = g.approved_by
   and approver.status = 'active'
  where c.grant_id = g.id
    and c.id = p_challenge_id
    and c.admin_user_id = p_admin_user_id
    and c.consumed_at is null
    and c.expires_at > now()
    and g.requested_by = p_admin_user_id
    and g.patient_id = p_patient_id
    and g.resource_type = p_resource_type
    and g.resource_id = p_resource_id
    and g.consultation_id is not distinct from p_consultation_id
    and g.status = 'active'
    and g.expires_at > now()
    and g.revoked_at is null
    and g.requested_by <> g.approved_by
    and (
      approver.role_key = 'owner_root'
      or exists (
        select 1 from public.admin_role_permissions rp
        where rp.role_key = approver.role_key
          and rp.permission_key in ('records.decrypt_approved', 'records.view_restricted')
      )
    )
  returning c.grant_id into v_grant_id;

  return v_grant_id;
end;
$$;

revoke all on function public.medlive_admin_consume_medical_decrypt_challenge(uuid,uuid,uuid,text,uuid,uuid)
  from public, anon, authenticated, service_role cascade;
grant execute on function public.medlive_admin_consume_medical_decrypt_challenge(uuid,uuid,uuid,text,uuid,uuid)
  to medlive_key_broker;

create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;

do $$
begin
  if not exists (
    select 1 from cron.job
    where jobname = 'medlive-admin-medical-decrypt-challenge-retention'
  ) then
    perform cron.schedule(
      'medlive-admin-medical-decrypt-challenge-retention',
      '0 3 * * *',
      $job$delete from public.admin_medical_decrypt_challenges
        where expires_at < now() - interval '7 days'
           or consumed_at < now() - interval '7 days'$job$
    );
  end if;
end;
$$;

notify pgrst, 'reload schema';
