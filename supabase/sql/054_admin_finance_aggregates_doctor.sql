-- 054: Exact finance aggregates for the Admin Control Plane.
-- Apply only to the Medlive Doctor Supabase project.

create or replace function public.admin_get_finance_summary()
returns table(
  total_patient_wallet_liability_paise bigint,
  recent_topups_paise bigint,
  recent_consult_debits_paise bigint,
  pending_doctor_payout_paise bigint,
  doctor_wallet_count bigint,
  doctor_withdrawal_count bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required for finance summary';
  end if;

  return query
  select
    coalesce((select sum(w.balance_paise)::bigint from public.patient_wallets w), 0),
    coalesce((
      select sum(abs(t.amount_paise))::bigint
      from public.patient_wallet_transactions t
      where t.entry_type = 'topup'
        and t.created_at >= now() - interval '30 days'
    ), 0),
    coalesce((
      select sum(abs(t.amount_paise))::bigint
      from public.patient_wallet_transactions t
      where t.entry_type = 'consultation_debit'
        and t.created_at >= now() - interval '30 days'
    ), 0),
    coalesce((
      select sum(w.amount_paise)::bigint
      from public.doctor_withdrawal_requests w
      where w.status in ('requested', 'processing')
    ), 0),
    (select count(*)::bigint from public.patient_wallets),
    (select count(*)::bigint from public.doctor_withdrawal_requests where status in ('requested', 'processing'));
end;
$$;

revoke all on function public.admin_get_finance_summary() from public, anon, authenticated;
grant execute on function public.admin_get_finance_summary() to service_role;

notify pgrst, 'reload schema';
