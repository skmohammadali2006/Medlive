-- Serialize activation and publication of versioned Admin Control Plane configuration.
-- Apply to the Medlive Admin Control Plane Supabase project.

create or replace function public.admin_activate_app_config_version(
  p_app_target text,
  p_version_num integer
)
returns public.admin_app_configs
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_target public.admin_app_configs%rowtype;
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'Service-role access is required to activate app configuration'
      using errcode = '42501';
  end if;
  if p_app_target not in ('medlive_patient', 'medlive_doctor')
     or p_version_num is null
     or p_version_num <= 0 then
    raise exception 'A valid app target and configuration version are required'
      using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('admin_app_configs:' || p_app_target, 601251));

  select *
    into v_target
    from public.admin_app_configs
   where app_target = p_app_target
     and version_num = p_version_num
   for update;

  if not found then
    raise exception 'Configuration version % for % does not exist', p_version_num, p_app_target
      using errcode = 'P0002';
  end if;

  update public.admin_app_configs
     set is_active = false
   where app_target = p_app_target
     and is_active = true;

  update public.admin_app_configs
     set is_active = true,
         effective_at = now()
   where id = v_target.id
  returning * into v_target;

  return v_target;
end;
$function$;

create or replace function public.admin_create_active_app_config_version(
  p_app_target text,
  p_config jsonb,
  p_change_summary text,
  p_approval_id uuid default null,
  p_created_by uuid default null
)
returns public.admin_app_configs
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_next_version integer;
  v_created public.admin_app_configs%rowtype;
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'Service-role access is required to publish app configuration'
      using errcode = '42501';
  end if;
  if p_app_target not in ('medlive_patient', 'medlive_doctor')
     or p_config is null
     or jsonb_typeof(p_config) <> 'object'
     or char_length(btrim(coalesce(p_change_summary, ''))) < 3 then
    raise exception 'A valid app target, configuration object and change summary are required'
      using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('admin_app_configs:' || p_app_target, 601251));

  select coalesce(max(version_num), 0) + 1
    into v_next_version
    from public.admin_app_configs
   where app_target = p_app_target;

  insert into public.admin_app_configs (
    app_target,
    version_num,
    is_active,
    effective_at,
    change_summary,
    config,
    approval_id,
    created_by
  )
  values (
    p_app_target,
    v_next_version,
    false,
    now(),
    left(btrim(p_change_summary), 500),
    p_config,
    p_approval_id,
    p_created_by
  )
  returning * into v_created;

  update public.admin_app_configs
     set is_active = false
   where app_target = p_app_target
     and is_active = true;

  update public.admin_app_configs
     set is_active = true,
         effective_at = now()
   where id = v_created.id
  returning * into v_created;

  return v_created;
end;
$function$;

revoke all on function public.admin_activate_app_config_version(text, integer) from public, anon, authenticated;
revoke all on function public.admin_create_active_app_config_version(text, jsonb, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_activate_app_config_version(text, integer) to service_role;
grant execute on function public.admin_create_active_app_config_version(text, jsonb, text, uuid, uuid) to service_role;
