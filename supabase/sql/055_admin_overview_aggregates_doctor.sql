-- 055: Exact Admin overview metrics and 14-day consultation trends.
-- Apply only to the Medlive Doctor Supabase project.

create or replace function public.admin_get_overview_metrics()
returns table(
  total_doctors bigint,
  verified_doctors bigint,
  pending_doctors bigint,
  rejected_doctors bigint,
  online_doctors bigint,
  consultations_requested bigint,
  consultations_accepted bigint,
  consultations_completed bigint,
  consultations_cancelled bigint,
  consultations_expired bigint,
  active_audio_calls bigint,
  successful_payments bigint,
  failed_or_refunded_payments bigint,
  daily_active_estimate bigint,
  patient_wallet_liability_paise bigint,
  doctor_available_earnings_paise bigint,
  total_platform_revenue_paise bigint,
  gross_transaction_volume_paise bigint,
  pending_doctor_withdrawals_count bigint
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
    (select count(*)::bigint from public.doctor_profiles),
    (select count(*)::bigint from public.doctor_profiles where verification_status = 'verified'),
    (select count(*)::bigint from public.doctor_profiles where verification_status in ('pending','under_review')),
    (select count(*)::bigint from public.doctor_profiles where verification_status = 'rejected'),
    (select count(*)::bigint from public.doctor_profiles where is_accepting_requests = true and account_status = 'active'),
    (select count(*)::bigint from public.consultation_requests),
    (select count(*)::bigint from public.consultation_requests where status in ('accepted','in_progress')),
    (select count(*)::bigint from public.consultation_requests where status = 'completed'),
    (select count(*)::bigint from public.consultation_requests where status = 'cancelled'),
    (select count(*)::bigint from public.consultation_requests where status = 'expired'),
    (select count(*)::bigint from public.audio_call_sessions where status in ('ringing','connected')),
    (select count(*)::bigint from public.consultation_requests where payment_status = 'paid'),
    (select count(*)::bigint from public.consultation_requests where payment_status in ('refunded','failed')),
    (select count(distinct patient_id)::bigint
       from public.consultation_requests
       where created_at >= now() - interval '24 hours'),
    (select coalesce(sum(balance_paise),0)::bigint from public.patient_wallets),
    (select greatest(
      coalesce((
        select sum(e.amount_paise)
        from public.doctor_ledger_entries e
        where e.amount_paise > 0
          and e.entry_type <> 'consultation_pending_payment'
      ),0)
      - coalesce((
        select sum(abs(e.amount_paise))
        from public.doctor_ledger_entries e
        where e.entry_type = 'payout'
      ),0)
      - coalesce((
        select sum(w.amount_paise)
        from public.doctor_withdrawal_requests w
        where w.status in ('requested','processing')
      ),0),
      0
    )::bigint),
    (select coalesce(sum(platform_fee_paise),0)::bigint from public.consultation_requests where status = 'completed' and payment_status = 'paid'),
    (select coalesce(sum(patient_price_paise),0)::bigint from public.consultation_requests where status = 'completed'),
    (select count(*)::bigint from public.doctor_withdrawal_requests where status in ('requested','processing'));
end;
$$;

revoke all on function public.admin_get_overview_metrics() from public, anon, authenticated;
grant execute on function public.admin_get_overview_metrics() to service_role;

create or replace function public.admin_get_overview_daily_consultations(
  p_from timestamptz,
  p_to timestamptz
)
returns table(
  day date,
  consultation_requests bigint,
  completed_consultations bigint,
  revenue_paise bigint,
  gtv_paise bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required for Admin overview trends';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '31 days' then
    raise exception 'Overview trend window must be between 0 and 31 days';
  end if;

  return query
  with days as (
    select generate_series(
      date_trunc('day', p_from at time zone 'UTC'),
      date_trunc('day', (p_to - interval '1 microsecond') at time zone 'UTC'),
      interval '1 day'
    )::date as day
  ),
  requested as (
    select date_trunc('day', r.created_at at time zone 'UTC')::date as day, count(*)::bigint as total
    from public.consultation_requests r
    where r.created_at >= p_from and r.created_at < p_to
    group by 1
  ),
  completed as (
    select
      date_trunc('day', r.completed_at at time zone 'UTC')::date as day,
      count(*)::bigint as total,
      coalesce(sum(r.platform_fee_paise) filter (where r.payment_status = 'paid'),0)::bigint as revenue,
      coalesce(sum(r.patient_price_paise),0)::bigint as gtv
    from public.consultation_requests r
    where r.status = 'completed'
      and r.completed_at >= p_from and r.completed_at < p_to
    group by 1
  )
  select
    days.day,
    coalesce(requested.total,0),
    coalesce(completed.total,0),
    coalesce(completed.revenue,0),
    coalesce(completed.gtv,0)
  from days
  left join requested using (day)
  left join completed using (day)
  order by days.day;
end;
$$;

revoke all on function public.admin_get_overview_daily_consultations(timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function public.admin_get_overview_daily_consultations(timestamptz,timestamptz) to service_role;

create or replace function public.admin_get_overview_distributions()
returns table(
  dimension text,
  label text,
  value bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required for Admin overview distributions';
  end if;

  return query
  select 'doctor_verification'::text, coalesce(d.verification_status, 'unknown'), count(*)::bigint
  from public.doctor_profiles d
  group by d.verification_status
  union all
  select 'consultation_status'::text, coalesce(c.status, 'unknown'), count(*)::bigint
  from public.consultation_requests c
  group by c.status
  union all
  select 'payment_status'::text, coalesce(c.payment_status, 'unknown'), count(*)::bigint
  from public.consultation_requests c
  group by c.payment_status;
end;
$$;

revoke all on function public.admin_get_overview_distributions() from public, anon, authenticated;
grant execute on function public.admin_get_overview_distributions() to service_role;

notify pgrst, 'reload schema';
