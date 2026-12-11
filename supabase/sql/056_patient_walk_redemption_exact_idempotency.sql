-- Apply to the MedLive PATIENT Supabase project after the existing
-- Walk & Earn migrations. Replays are scoped to a request ID, not a time window.
-- A completed redemption never blocks a distinct redemption started by the patient.

alter table public.patient_walk_withdrawals
  add column if not exists idempotency_key uuid;

update public.patient_walk_withdrawals
set idempotency_key = gen_random_uuid()
where idempotency_key is null;

alter table public.patient_walk_withdrawals
  alter column idempotency_key set default gen_random_uuid(),
  alter column idempotency_key set not null;

create unique index if not exists patient_walk_withdrawals_patient_idempotency_unique
  on public.patient_walk_withdrawals(patient_id, idempotency_key);

create or replace function public.begin_my_walk_wallet_redemption(
  p_coins bigint,
  p_request_id uuid
)
returns table(
  withdrawal_id uuid,
  coins_spent bigint,
  amount_paise integer,
  coin_balance bigint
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
  if p_request_id is null then
    raise exception 'A redemption request ID is required';
  end if;
  if p_coins is null or p_coins < 50 or p_coins > 100000 then
    raise exception 'Minimum 50 coins (₹5) required to transfer to MedLive Wallet';
  end if;

  -- Serialize all redemptions for this patient.
  select * into v_walk
  from public.patient_walk_balances
  where patient_id = v_uid
  for update;

  if not found then
    raise exception 'Walk&Earn balance was not found';
  end if;

  -- Only the exact same request ID is treated as a replay. This returns the
  -- original result without debiting coins again, even after completion.
  select * into v_existing
  from public.patient_walk_withdrawals
  where patient_id = v_uid
    and channel = 'medlive_wallet'
    and idempotency_key = p_request_id
  limit 1
  for update;

  if found then
    if v_existing.coins_spent <> p_coins then
      raise exception 'This redemption request ID is already linked to a different coin amount';
    end if;
    return query
    select v_existing.id, v_existing.coins_spent, v_existing.amount_paise, v_walk.coin_balance;
    return;
  end if;

  -- Resume an unresolved transfer before creating another debit. Completed
  -- transfers are deliberately excluded, so a fresh request may proceed.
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
    select v_existing.id, v_existing.coins_spent, v_existing.amount_paise, v_walk.coin_balance;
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
    patient_id, idempotency_key, coins_spent, amount_paise,
    channel, destination_label, status
  )
  values (
    v_uid, p_request_id, p_coins, v_paise,
    'medlive_wallet', 'MedLive Wallet (Instant)', 'processing'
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
  select v_row.id, v_row.coins_spent, v_row.amount_paise, v_walk.coin_balance;
end;
$$;

-- Backward compatibility for app builds that still send only p_coins.
-- The Rust client in this branch sends p_request_id explicitly.
create or replace function public.begin_my_walk_wallet_redemption(
  p_coins bigint
)
returns table(
  withdrawal_id uuid,
  coins_spent bigint,
  amount_paise integer,
  coin_balance bigint
)
language sql
security definer
set search_path = public, pg_temp
as $$
  select *
  from public.begin_my_walk_wallet_redemption(p_coins, gen_random_uuid());
$$;

revoke all on function public.begin_my_walk_wallet_redemption(bigint, uuid) from public, anon;
grant execute on function public.begin_my_walk_wallet_redemption(bigint, uuid) to authenticated;
revoke all on function public.begin_my_walk_wallet_redemption(bigint) from public, anon;
grant execute on function public.begin_my_walk_wallet_redemption(bigint) to authenticated;
