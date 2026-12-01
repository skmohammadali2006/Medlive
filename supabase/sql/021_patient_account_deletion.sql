-- Apply only to the dedicated Medlive Patient Supabase project.
-- Allows an authenticated patient to permanently delete their own account,
-- profile, favorites, consent logs and auth credentials.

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

  if to_regclass('public.support_requests') is not null then
    delete from public.support_requests where user_id = v_user_id;
  end if;

  delete from public.patient_favorite_doctors where patient_id = v_user_id;
  delete from public.patient_health_records where patient_id = v_user_id;
  delete from public.patient_consent_events where patient_id = v_user_id;
  delete from public.patient_profiles where id = v_user_id;
  delete from auth.users where id = v_user_id;

  return true;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

notify pgrst, 'reload schema';
