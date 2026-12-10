-- 055: Exact Admin Control Plane overview counts.
-- Apply only to the Medlive Admin Control Plane Supabase project.

create or replace function public.admin_get_overview_metrics()
returns table(
  pending_approvals_count bigint,
  open_incidents_count bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required for Admin overview metrics';
  end if;

  return query
  select
    (select count(*)::bigint from public.admin_approval_requests where status = 'pending'),
    (select count(*)::bigint from public.admin_incidents where status = 'open');
end;
$$;

revoke all on function public.admin_get_overview_metrics() from public, anon, authenticated;
grant execute on function public.admin_get_overview_metrics() to service_role;

notify pgrst, 'reload schema';
