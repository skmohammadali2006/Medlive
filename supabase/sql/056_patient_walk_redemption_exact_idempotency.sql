-- Apply to the MedLive PATIENT Supabase project after the existing
-- Walk & Earn migrations. New clients use exact request IDs for replay safety.
-- A completed transaction never blocks a distinct new request from the same patient.
--
-- The legacy one-argument RPC retains its two-minute acknowledgement behavior
-- and five-column response for older app builds. New app builds call the two-
-- argument overload, which distinguishes retries from deliberate new actions.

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
  if p_request_id is null then
    raise exception 'A redemption request ID is required';
  end if;
  if p_coins is null or p_coins < 50 or p_coins > 100000 then
    raise exception 'Minimum 50 coins (₹5) required to transfer to MedLive Wallet';
  end if;

  -- Serialize all redemption attempts for this patient.
  select * into v_walk
  from public.patient_walk_balances
  where patient_id = v_uid
  for update;

  if not found then
    raise exception 'Walk&Earn balance was not found';
  end if;

  -- The same client-generated key is always the same operation. A retry
  -- returns the original row even after it has completed, never a new debit.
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
    select v_existing.id, v_existing.coins_spent, v_existing.amount_paise,
           v_walk.coin_balance, (v_existing.status = 'completed');
    return;
  end if;

  -- Do not create a second debit while the previous cross-project transfer is
  -- still processing. Completed transfers do not block a fresh request ID.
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
    select v_existing.id, v_existing.coins_spent, v_existing.amount_paise,
           v_walk.coin_balance, false;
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
  select v_row.id, v_row.coins_spent, v_row.amount_paise, v_walk.coin_balance, false;
end;
$$;

-- Recreate the existing one-argument RPC because Postgres cannot change its
-- OUT-column shape with CREATE OR REPLACE. This overload is kept for legacy
-- app builds and intentionally preserves their two-minute completed replay
-- acknowledgement. Only the new two-argument overload supports immediate
-- deliberate redemptions after a completed transfer.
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
    select v_existing.id, v_existing.coins_spent, v_existing.amount_paise,
           v_walk.coin_balance, false;
    return;
  end if;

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
    select v_existing.id, v_existing.coins_spent, v_existing.amount_paise,
           v_walk.coin_balance, true;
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
    v_uid, gen_random_uuid(), p_coins, v_paise,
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
  select v_row.id, v_row.coins_spent, v_row.amount_paise, v_walk.coin_balance, false;
end;
$$;

revoke all on function public.begin_my_walk_wallet_redemption(bigint, uuid) from public, anon;
grant execute on function public.begin_my_walk_wallet_redemption(bigint, uuid) to authenticated;
revoke all on function public.begin_my_walk_wallet_redemption(bigint) from public, anon;
grant execute on function public.begin_my_walk_wallet_redemption(bigint) to authenticated;
