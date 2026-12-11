-- Apply only to the dedicated Medlive PATIENT Supabase project, after
-- 049_patient_walk_attestation_and_payout_hardening.sql.
--
-- The old sync_my_walk_steps RPC treated client-reported "device_sensor" and
-- "manual_sync" steps as authoritative. Migration 049 stops new rewards, but
-- existing coin balances and daily logs also need reconciliation. Keep only
-- awards backed by an explicit attested_device source. This reverses only the
-- unverified portion still spendable in the coin balance. It does not debit
-- INR already transferred out through previously settled redemptions.

alter table public.patient_walk_transactions
  drop constraint if exists patient_walk_transactions_entry_type_check;

alter table public.patient_walk_transactions
  add constraint patient_walk_transactions_entry_type_check
  check (entry_type in (
    'walk_reward',
    'wallet_redeem',
    'payout_withdraw',
    'payout_refund',
    'reward_reversal'
  ));

do $reconcile$
declare
  v_row record;
  v_balance_after bigint;
  v_unverified_coins bigint;
  v_reversal bigint;
  v_lifetime_after bigint;
begin
  for v_row in
    select
      b.patient_id,
      b.coin_balance,
      b.lifetime_coins_earned,
      legacy.unverified_coins
    from public.patient_walk_balances b
    join (
      select patient_id, sum(coins_awarded)::bigint as unverified_coins
      from public.patient_walk_daily_logs
      where source <> 'attested_device'
      group by patient_id
      having sum(coins_awarded) > 0
    ) legacy on legacy.patient_id = b.patient_id
    order by b.patient_id
    for update of b
  loop
    v_unverified_coins := v_row.unverified_coins;
    v_reversal := least(greatest(v_row.coin_balance, 0), v_unverified_coins);
    v_balance_after := greatest(v_row.coin_balance - v_unverified_coins, 0);
    v_lifetime_after := greatest(v_row.lifetime_coins_earned - v_unverified_coins, 0);

    update public.patient_walk_balances
    set coin_balance = v_balance_after,
        lifetime_coins_earned = v_lifetime_after,
        updated_at = now()
    where patient_id = v_row.patient_id;

    if v_reversal > 0 then
      insert into public.patient_walk_transactions(
        patient_id,
        entry_type,
        coins_delta,
        coins_after,
        rupees_paise,
        description
      )
      values (
        v_row.patient_id,
        'reward_reversal',
        -v_reversal,
        v_balance_after,
        -(v_reversal * 10)::integer,
        format(
          'Reversed %s remaining coins from %s unverified Walk & Earn coins. Already-spent value is excluded from automatic reversal.',
          v_reversal,
          v_unverified_coins
        )
      );
    end if;
  end loop;

  -- Preserve activity history and step totals, but remove unverified coin claims.
  update public.patient_walk_daily_logs
  set coins_awarded = 0,
      source = 'client_unverified',
      updated_at = now()
  where source <> 'attested_device'
    and (coins_awarded <> 0 or source <> 'client_unverified');
end;
$reconcile$;

notify pgrst, 'reload schema';
