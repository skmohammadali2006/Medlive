-- Apply only to the dedicated Medlive Doctor Supabase project.
-- 1) Grants authenticated doctors permission to update doctor_profiles.preferred_language
--    (fixes HTTP 403 / 42501 when switching language in MedLive Care).
-- 2) Adds the self-service delete_my_account() RPC for doctor account deletion.

alter table public.doctor_profiles
  add column if not exists preferred_language text not null default 'en';

alter table public.doctor_profiles
  drop constraint if exists doctor_profiles_preferred_language_check;

alter table public.doctor_profiles
  add constraint doctor_profiles_preferred_language_check
  check (preferred_language in ('en', 'hi', 'bn'));

grant update (preferred_language) on public.doctor_profiles to authenticated;

create or replace function public.delete_my_account()
returns boolean
language plpgsql
security definer
set search_path = public, auth, pg_catalog, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('medlive.internal_dispatch', 'on', true);

  update public.doctor_profiles
     set is_accepting_requests = false
   where id = v_user_id;

  -- Return any live ringing offer back to the dispatch queue for another doctor.
  update public.consultation_requests
     set doctor_id = null,
         status = 'pending',
         offer_expires_at = null
   where doctor_id = v_user_id
     and status = 'offered';

  -- Detach remaining consultation/payment records cleanly before removing profile.
  update public.consultation_requests
     set doctor_id = null
   where doctor_id = v_user_id;

  update public.consultation_payments
     set doctor_id = null
   where doctor_id = v_user_id;

  if to_regclass('public.support_requests') is not null then
    delete from public.support_requests where user_id = v_user_id;
  end if;

  delete from public.doctor_consent_events where doctor_id = v_user_id;
  delete from public.doctor_profiles where id = v_user_id;
  delete from auth.users where id = v_user_id;

  return true;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

notify pgrst, 'reload schema';
