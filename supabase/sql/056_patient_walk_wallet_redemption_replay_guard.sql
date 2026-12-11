-- Prevent a lost HTTP response after a completed cross-project wallet transfer
-- from causing a second debit when the patient retries immediately.
-- A completed redemption in the short replay window is returned read-only.
drop function if exists public.begin_my_walk_wallet_redemption(bigint);

create function public.begin_my_walk_wallet_redemption(
  p_coins bigint
)
returns table(
  withdrawal_id uuid,
  coins_spent bigint,
  amount_paise integer,
  coin_balance bigint,
  already_completed boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_walk public.patient_walk_balances%rowtype;
  v_existing public.patient_walk_withdrawals%rowtype;
  v_paise integer;
  v_row public.patient_walk_withdrawals%rowtype;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;
  if p_coins is null or p_coins < 50 or p_coins > 100000 then
    raise exception 'Minimum 50 coins (₹5) required to transfer to MedLive Wallet';
  end if;

  select * into v_walk
  from public.patient_walk_balances
  where patient_id = v_uid
  for update;

  if not found then
    raise exception 'Walk&Earn balance was not found';
  end if;

  -- Resume an in-flight transfer first. This is the normal retry path.
  select * into v_existing
  from public.patient_walk_withdrawals
  where patient_id = v_uid
    and channel = 'medlive_wallet'
    and status = 'processing'
  order by created_at desc
  limit 1
  for update;

  if found then
    return query
    select v_existing.id, v_existing.coins_spent, v_existing.amount_paise, v_walk.coin_balance, false;
    return;
  end if;

  -- The client may have lost every response after both cross-project credit
  -- and Patient-side completion succeeded. Reuse a very recent completed
  -- transfer as a read-only acknowledgement instead of debiting twice.
  select * into v_existing
  from public.patient_walk_withdrawals
  where patient_id = v_uid
    and channel = 'medlive_wallet'
    and status = 'completed'
    and created_at >= now() - interval '2 minutes'
  order by created_at desc
  limit 1
  for update;

  if found then
    return query
    select v_existing.id, v_existing.coins_spent, v_existing.amount_paise, v_walk.coin_balance, true;
    return;
  end if;

  if v_walk.coin_balance < p_coins then
    raise exception 'Insufficient Walk&Earn coins';
  end if;

  v_paise := (p_coins * 10)::integer;

  update public.patient_walk_balances
  set coin_balance = patient_walk_balances.coin_balance - p_coins,
      updated_at = now()
  where patient_id = v_uid
  returning * into v_walk;

  insert into public.patient_walk_withdrawals(
    patient_id, coins_spent, amount_paise, channel, destination_label, status
  )
  values (
    v_uid,
    p_coins,
    v_paise,
    'medlive_wallet',
    'MedLive Wallet (Instant)',
    'processing'
  )
  returning * into v_row;

  insert into public.patient_walk_transactions(
    patient_id, entry_type, coins_delta, coins_after, rupees_paise, description
  )
  values (
    v_uid,
    'wallet_redeem',
    -p_coins,
    v_walk.coin_balance,
    v_paise,
    format('Transferred %s coins (₹%s) to MedLive Wallet', p_coins, to_char(v_paise / 100.0, 'FM999990.00'))
  );

  return query
  select v_row.id, v_row.coins_spent, v_row.amount_paise, v_walk.coin_balance, false;
end;
$$;

revoke all on function public.begin_my_walk_wallet_redemption(bigint) from public, anon;
grant execute on function public.begin_my_walk_wallet_redemption(bigint) to authenticated;

notify pgrst, 'reload schema';
