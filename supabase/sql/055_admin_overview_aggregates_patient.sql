-- 055: Exact patient-side Admin overview metrics and registration trends.
-- Apply only to the Medlive Patient Supabase project.

create or replace function public.admin_get_overview_metrics()
returns table(
  total_patients bigint,
  walk_coins_issued bigint,
  walk_coins_balance bigint,
  carecore_ai_requests bigint,
  carecore_urgent_alerts bigint,
  pending_walk_withdrawals_count bigint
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
    (select count(*)::bigint from public.patient_profiles),
    (select coalesce(sum(lifetime_coins_earned),0)::bigint from public.patient_walk_balances),
    (select coalesce(sum(coin_balance),0)::bigint from public.patient_walk_balances),
    (select count(*)::bigint from public.carecore_ai_logs),
    (select count(*)::bigint from public.carecore_ai_logs where urgency_level = 'urgent'),
    (select count(*)::bigint from public.patient_walk_withdrawals where status = 'pending_review');
end;
$$;

revoke all on function public.admin_get_overview_metrics() from public, anon, authenticated;
grant execute on function public.admin_get_overview_metrics() to service_role;

create or replace function public.admin_get_overview_daily_registrations(
  p_from timestamptz,
  p_to timestamptz
)
returns table(
  day date,
  patient_registrations bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required for Admin registration trends';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '31 days' then
    raise exception 'Overview trend window must be between 0 and 31 days';
  end if;

  return query
  select date_trunc('day', p.created_at at time zone 'UTC')::date, count(*)::bigint
  from public.patient_profiles p
  where p.created_at >= p_from and p.created_at < p_to
  group by 1
  order by 1;
end;
$$;

revoke all on function public.admin_get_overview_daily_registrations(timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function public.admin_get_overview_daily_registrations(timestamptz,timestamptz) to service_role;

notify pgrst, 'reload schema';
