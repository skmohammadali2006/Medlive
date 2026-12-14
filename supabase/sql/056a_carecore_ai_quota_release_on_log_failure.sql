-- Refund the CareCore quota reservation when Patient-side encrypted history
-- persistence fails after a successful model response.
-- Apply only to the Medlive Doctor production Supabase project.

create or replace function public.release_carecore_ai_usage(
  p_usage_event_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  if coalesce(
    nullif(current_setting('role', true), ''),
    current_setting('request.jwt.claim.role', true),
    ''
  ) <> 'service_role' then
    raise exception 'Service role required to release CareCore usage';
  end if;

  if p_usage_event_id is null then
    return false;
  end if;

  delete from public.carecore_ai_usage_events
  where id = p_usage_event_id;

  return found;
end;
$function$;

revoke all on function public.release_carecore_ai_usage(uuid) from public, anon, authenticated;
grant execute on function public.release_carecore_ai_usage(uuid) to service_role;

notify pgrst, 'reload schema';
