-- 054: Exact external Walk&Earn payout aggregate for the Admin Control Plane.
-- Apply only to the Medlive Patient Supabase project.

create or replace function public.admin_get_walk_payout_summary()
returns table(
  pending_walk_payout_paise bigint,
  pending_walk_payout_count bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required for Walk&Earn finance summary';
  end if;

  return query
  select
    coalesce(sum(w.amount_paise)::bigint, 0),
    count(*)::bigint
  from public.patient_walk_withdrawals w
  where w.channel in ('upi', 'bank')
    and w.status in ('pending_review', 'processing');
end;
$$;

revoke all on function public.admin_get_walk_payout_summary() from public, anon, authenticated;
grant execute on function public.admin_get_walk_payout_summary() to service_role;

notify pgrst, 'reload schema';
