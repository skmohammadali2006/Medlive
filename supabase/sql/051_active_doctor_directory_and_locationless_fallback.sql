-- 051: Close deactivated-doctor visibility gaps and restore safe locationless fallback.
-- Apply only to the dedicated Medlive Doctor Supabase project after migrations 042-050.

-- The patient directory RPC was last rewritten by migration 026. Enforce active
-- account status in the final function body without reintroducing schedule gating.
do $migration$
declare
  v_def text;
  v_old text := 'and p.is_accepting_requests = true';
begin
  select pg_get_functiondef(
    'public.find_nearby_verified_doctors(double precision,double precision,double precision,text)'::regprocedure
  ) into v_def;
  if position(v_old in v_def) = 0 then
    raise exception 'Could not locate accepting-doctor filter in find_nearby_verified_doctors';
  end if;
  if position('p.account_status' in v_def) = 0 then
    v_def := replace(v_def, v_old, v_old || E'\n    and p.account_status = ''active''');
    execute v_def;
  end if;
end;
$migration$;

-- Anonymous table policies must enforce the same account lifecycle rule.
drop policy if exists "public reads verified accepting doctors" on public.doctor_profiles;
create policy "public reads verified accepting doctors"
on public.doctor_profiles for select to anon
using (
  verification_status = 'verified'
  and account_status = 'active'
  and is_accepting_requests = true
);

drop policy if exists "public reads specialties of verified doctors" on public.doctor_specialties;
create policy "public reads specialties of verified doctors"
on public.doctor_specialties for select to anon
using (
  exists (
    select 1 from public.doctor_profiles p
    where p.id = doctor_id
      and p.verification_status = 'verified'
      and p.account_status = 'active'
      and p.is_accepting_requests = true
  )
);

drop policy if exists "public reads service areas of verified doctors" on public.doctor_service_areas;
create policy "public reads service areas of verified doctors"
on public.doctor_service_areas for select to anon
using (
  exists (
    select 1 from public.doctor_profiles p
    where p.id = doctor_id
      and p.verification_status = 'verified'
      and p.account_status = 'active'
      and p.is_accepting_requests = true
  )
);

-- Migration 042's offer_next_doctor requires a saved location or service-area match.
-- Preserve a tightly constrained final-tier fallback for genuinely locationless
-- patients, without bypassing verification, active account status, online state,
-- specialty/fallback policy, prior-attempt exclusion or concurrent capacity limits.
do $migration$
declare
  v_def text;
  v_old text := $old$  if v_doctor_id is null then
    update public.consultation_requests
    set doctor_id = null,
        status = 'pending',
        offer_expires_at = null
    where id = v_request.id;
$old$;
  v_new text := $new$  if v_doctor_id is null
     and v_patient_geog is null
     and v_clean_locality is null then
    select p.id into v_doctor_id
    from public.doctor_profiles p
    where p.verification_status = 'verified'
      and p.account_status = 'active'
      and p.is_accepting_requests = true
      and (
        v_request.specialty is null
        or exists (
          select 1 from public.doctor_specialties s
          where s.doctor_id = p.id
            and lower(s.specialty) = lower(v_request.specialty)
        )
        or (
          coalesce(v_request.allow_specialty_fallback, false)
          and exists (
            select 1 from public.doctor_specialties s
            where s.doctor_id = p.id
              and lower(s.specialty) = 'general medicine'
          )
        )
      )
      and not exists (
        select 1 from public.doctor_offer_attempts tried
        where tried.consultation_id = v_request.id
          and tried.doctor_id = p.id
      )
      and (
        select count(*)
        from public.consultation_requests active
        where active.doctor_id = p.id
          and active.id <> v_request.id
          and (
            active.status in ('accepted', 'in_progress')
            or (active.status = 'offered' and active.offer_expires_at > now())
          )
      ) < p.max_concurrent_consultations
    order by
      case
        when v_request.specialty is null then 0
        when exists (
          select 1 from public.doctor_specialties s
          where s.doctor_id = p.id
            and lower(s.specialty) = lower(v_request.specialty)
        ) then 0
        else 1
      end asc,
      p.created_at asc
    for update of p skip locked
    limit 1;
  end if;

  if v_doctor_id is null then
    update public.consultation_requests
    set doctor_id = null,
        status = 'pending',
        offer_expires_at = null
    where id = v_request.id;
$new$;
begin
  select pg_get_functiondef('public.offer_next_doctor(uuid,integer)'::regprocedure) into v_def;
  if position('p.account_status = ''active''' in v_def) = 0 then
    raise exception 'Expected account_status filtering in offer_next_doctor before extending fallback';
  end if;
  if position('and v_patient_geog is null' in v_def) = 0 then
    if position(v_old in v_def) = 0 then
      raise exception 'Could not locate final no-doctor branch in offer_next_doctor';
    end if;
    v_def := replace(v_def, v_old, v_new);
    execute v_def;
  end if;
end;
$migration$;

-- The anonymous directory view must enforce the same lifecycle rule as the
-- table policies and search RPC. A verified but deactivated doctor is not public.
create or replace view public.verified_doctor_directory
with (security_invoker = true)
as
select
  p.id,
  p.full_name,
  p.avatar_path,
  p.bio,
  p.years_experience,
  s.specialty,
  a.locality,
  a.city,
  a.state,
  a.country_code
from public.doctor_profiles p
join public.doctor_specialties s on s.doctor_id = p.id
left join public.doctor_service_areas a on a.doctor_id = p.id
where p.verification_status = 'verified'
  and p.account_status = 'active'
  and p.is_accepting_requests = true;

revoke all on public.verified_doctor_directory from public;
grant select on public.verified_doctor_directory to anon, authenticated;

-- The mobile client also uses this compatibility view when the newer search RPC is unavailable.
create or replace view public.verified_doctor_directory with (security_invoker = true) as
select
  p.id,
  p.full_name,
  p.avatar_path,
  p.bio,
  p.years_experience,
  sp.specialty,
  area.locality,
  area.city,
  area.state,
  area.country_code
from public.doctor_profiles p
join public.doctor_specialties sp on sp.doctor_id = p.id
left join public.doctor_service_areas area on area.doctor_id = p.id
where p.verification_status = 'verified'
  and p.account_status = 'active'
  and p.is_accepting_requests = true;

revoke all on public.verified_doctor_directory from anon, authenticated;
grant select on public.verified_doctor_directory to anon, authenticated;

notify pgrst, 'reload schema';
