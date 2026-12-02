-- Apply only to the dedicated Medlive Doctor Supabase project, after 031_patient_wallet_and_prepaid_calls.sql.
-- Walk & Earn tables and atomic RPCs (20 coins per 1,000 steps; 1 coin = 10 paise -> 10 coins = ₹1.00).

create table if not exists public.patient_walk_balances (
  patient_id uuid primary key,
  coin_balance bigint not null default 0 check (coin_balance >= 0),
  lifetime_coins_earned bigint not null default 0 check (lifetime_coins_earned >= 0),
  lifetime_steps bigint not null default 0 check (lifetime_steps >= 0),
  daily_step_goal integer not null default 6000 check (daily_step_goal between 1000 and 50000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.patient_walk_balances enable row level security;
revoke all on table public.patient_walk_balances from anon, authenticated;
grant all on table public.patient_walk_balances to service_role;

create table if not exists public.patient_walk_daily_logs (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patient_walk_balances(patient_id) on delete cascade,
  activity_date date not null,
  steps integer not null default 0 check (steps between 0 and 100000),
  coins_awarded integer not null default 0 check (coins_awarded >= 0),
  distance_meters integer not null default 0 check (distance_meters >= 0),
  calories integer not null default 0 check (calories >= 0),
  source text not null default 'device_sensor' check (source in ('device_sensor', 'manual_sync')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (patient_id, activity_date)
);

create index if not exists patient_walk_daily_logs_patient_date_idx
  on public.patient_walk_daily_logs(patient_id, activity_date desc);

alter table public.patient_walk_daily_logs enable row level security;
revoke all on table public.patient_walk_daily_logs from anon, authenticated;
grant all on table public.patient_walk_daily_logs to service_role;

create table if not exists public.patient_walk_transactions (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patient_walk_balances(patient_id) on delete cascade,
  entry_type text not null check (entry_type in ('walk_reward', 'wallet_redeem', 'payout_withdraw', 'payout_refund')),
  coins_delta bigint not null check (coins_delta <> 0),
  coins_after bigint not null check (coins_after >= 0),
  rupees_paise integer not null default 0,
  description text not null check (char_length(btrim(description)) between 1 and 240),
  created_at timestamptz not null default now()
);

create index if not exists patient_walk_transactions_patient_created_idx
  on public.patient_walk_transactions(patient_id, created_at desc);

alter table public.patient_walk_transactions enable row level security;
revoke all on table public.patient_walk_transactions from anon, authenticated;
grant all on table public.patient_walk_transactions to service_role;

create table if not exists public.patient_walk_withdrawals (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patient_walk_balances(patient_id) on delete cascade,
  coins_spent bigint not null check (coins_spent >= 50),
  amount_paise integer not null check (amount_paise >= 500),
  channel text not null check (channel in ('medlive_wallet', 'upi', 'bank')),
  destination_label text not null check (char_length(btrim(destination_label)) between 2 and 160),
  status text not null check (status in ('completed', 'pending_review', 'paid', 'rejected')),
  created_at timestamptz not null default now()
);

create index if not exists patient_walk_withdrawals_patient_created_idx
  on public.patient_walk_withdrawals(patient_id, created_at desc);

alter table public.patient_walk_withdrawals enable row level security;
revoke all on table public.patient_walk_withdrawals from anon, authenticated;
grant all on table public.patient_walk_withdrawals to service_role;

create or replace function public.get_patient_walk_summary(
  p_patient_id uuid
)
returns table(
  patient_id uuid,
  coin_balance bigint,
  lifetime_coins_earned bigint,
  lifetime_steps bigint,
  daily_step_goal integer,
  coins_per_1000_steps integer,
  paise_per_coin integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_patient_id is null then
    raise exception 'Patient ID is required';
  end if;

  insert into public.patient_walk_balances(patient_id)
  values (p_patient_id)
  on conflict (patient_id) do nothing;

  return query
  select
    b.patient_id,
    b.coin_balance,
    b.lifetime_coins_earned,
    b.lifetime_steps,
    b.daily_step_goal,
    20 as coins_per_1000_steps,
    10 as paise_per_coin
  from public.patient_walk_balances b
  where b.patient_id = p_patient_id;
end;
$$;

revoke all on function public.get_patient_walk_summary(uuid) from public, anon, authenticated;
grant execute on function public.get_patient_walk_summary(uuid) to service_role;

create or replace function public.sync_patient_walk_steps(
  p_patient_id uuid,
  p_activity_date date,
  p_steps integer,
  p_source text default 'device_sensor',
  p_daily_goal integer default null
)
returns table(
  activity_date date,
  steps integer,
  coins_awarded integer,
  newly_earned_coins integer,
  coin_balance bigint,
  lifetime_coins_earned bigint,
  lifetime_steps bigint,
  daily_step_goal integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_balance public.patient_walk_balances%rowtype;
  v_existing public.patient_walk_daily_logs%rowtype;
  v_clean_steps integer;
  v_final_steps integer;
  v_step_delta integer;
  v_eligible_coins integer;
  v_new_coins integer;
  v_clean_source text;
  v_goal integer;
begin
  if p_patient_id is null then
    raise exception 'Patient ID is required';
  end if;
  if p_activity_date is null or p_activity_date < (current_date - 7) or p_activity_date > (current_date + 1) then
    raise exception 'Activity date is outside the supported sync window';
  end if;

  v_clean_steps := greatest(0, least(coalesce(p_steps, 0), 50000));
  v_clean_source := case when p_source = 'manual_sync' then 'manual_sync' else 'device_sensor' end;

  insert into public.patient_walk_balances(patient_id)
  values (p_patient_id)
  on conflict (patient_id) do nothing;

  select * into v_balance
  from public.patient_walk_balances
  where patient_id = p_patient_id
  for update;

  v_goal := case
    when p_daily_goal is not null and p_daily_goal between 1000 and 50000 then p_daily_goal
    else v_balance.daily_step_goal
  end;

  select * into v_existing
  from public.patient_walk_daily_logs
  where patient_id = p_patient_id and patient_walk_daily_logs.activity_date = p_activity_date
  for update;

  if not found then
    v_final_steps := v_clean_steps;
    v_step_delta := v_final_steps;
    v_eligible_coins := (v_final_steps * 20) / 1000;
    v_new_coins := v_eligible_coins;

    insert into public.patient_walk_daily_logs(
      patient_id, activity_date, steps, coins_awarded, distance_meters, calories, source
    )
    values (
      p_patient_id,
      p_activity_date,
      v_final_steps,
      v_eligible_coins,
      (v_final_steps * 76) / 100,
      (v_final_steps * 4) / 100,
      v_clean_source
    );
  else
    v_final_steps := greatest(v_existing.steps, v_clean_steps);
    v_step_delta := greatest(v_final_steps - v_existing.steps, 0);
    v_eligible_coins := greatest(v_existing.coins_awarded, (v_final_steps * 20) / 1000);
    v_new_coins := greatest(v_eligible_coins - v_existing.coins_awarded, 0);

    update public.patient_walk_daily_logs
    set steps = v_final_steps,
        coins_awarded = v_eligible_coins,
        distance_meters = (v_final_steps * 76) / 100,
        calories = (v_final_steps * 4) / 100,
        source = case when v_step_delta > 0 then v_clean_source else source end,
        updated_at = now()
    where id = v_existing.id;
  end if;

  update public.patient_walk_balances
  set coin_balance = coin_balance + v_new_coins,
      lifetime_coins_earned = lifetime_coins_earned + v_new_coins,
      lifetime_steps = lifetime_steps + v_step_delta,
      daily_step_goal = v_goal,
      updated_at = now()
  where patient_id = p_patient_id
  returning * into v_balance;

  if v_new_coins > 0 then
    insert into public.patient_walk_transactions(
      patient_id, entry_type, coins_delta, coins_after, rupees_paise, description
    )
    values (
      p_patient_id,
      'walk_reward',
      v_new_coins,
      v_balance.coin_balance,
      v_new_coins * 10,
      format('Walked %s steps (%s coins earned)', v_final_steps, v_new_coins)
    );
  end if;

  return query
  select
    p_activity_date,
    v_final_steps,
    v_eligible_coins,
    v_new_coins,
    v_balance.coin_balance,
    v_balance.lifetime_coins_earned,
    v_balance.lifetime_steps,
    v_balance.daily_step_goal;
end;
$$;

revoke all on function public.sync_patient_walk_steps(uuid, date, integer, text, integer) from public, anon, authenticated;
grant execute on function public.sync_patient_walk_steps(uuid, date, integer, text, integer) to service_role;

create or replace function public.redeem_walk_coins_to_wallet(
  p_patient_id uuid,
  p_coins bigint
)
returns table(
  coins_spent bigint,
  credited_paise integer,
  coin_balance bigint,
  wallet_balance_paise bigint
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_walk public.patient_walk_balances%rowtype;
  v_wallet public.patient_wallets%rowtype;
  v_paise integer;
begin
  if p_patient_id is null then
    raise exception 'Patient ID is required';
  end if;
  if p_coins is null or p_coins < 50 or p_coins > 100000 then
    raise exception 'Minimum 50 coins (₹5) required to transfer to MedLive Wallet';
  end if;

  select * into v_walk
  from public.patient_walk_balances
  where patient_id = p_patient_id
  for update;

  if not found or v_walk.coin_balance < p_coins then
    raise exception 'Insufficient Walk&Earn coins';
  end if;

  v_paise := (p_coins * 10)::integer;

  update public.patient_walk_balances
  set coin_balance = coin_balance - p_coins,
      updated_at = now()
  where patient_id = p_patient_id
  returning * into v_walk;

  insert into public.patient_wallets(patient_id, balance_paise)
  values (p_patient_id, 0)
  on conflict (patient_id) do nothing;

  update public.patient_wallets
  set balance_paise = balance_paise + v_paise,
      updated_at = now()
  where patient_id = p_patient_id
  returning * into v_wallet;

  insert into public.patient_wallet_transactions(
    patient_id, entry_type, amount_paise, balance_after_paise, currency, description
  )
  values (
    p_patient_id,
    'topup',
    v_paise,
    v_wallet.balance_paise,
    'INR',
    format('Walk&Earn reward credit (%s coins)', p_coins)
  );

  insert into public.patient_walk_transactions(
    patient_id, entry_type, coins_delta, coins_after, rupees_paise, description
  )
  values (
    p_patient_id,
    'wallet_redeem',
    -p_coins,
    v_walk.coin_balance,
    v_paise,
    format('Transferred %s coins (₹%s) to MedLive Wallet', p_coins, to_char(v_paise / 100.0, 'FM999990.00'))
  );

  insert into public.patient_walk_withdrawals(
    patient_id, coins_spent, amount_paise, channel, destination_label, status
  )
  values (
    p_patient_id,
    p_coins,
    v_paise,
    'medlive_wallet',
    'MedLive Wallet (Instant)',
    'completed'
  );

  return query
  select
    p_coins,
    v_paise,
    v_walk.coin_balance,
    v_wallet.balance_paise;
end;
$$;

revoke all on function public.redeem_walk_coins_to_wallet(uuid, bigint) from public, anon, authenticated;
grant execute on function public.redeem_walk_coins_to_wallet(uuid, bigint) to service_role;

create or replace function public.request_walk_withdrawal(
  p_patient_id uuid,
  p_coins bigint,
  p_channel text,
  p_destination text
)
returns table(
  withdrawal_id uuid,
  coins_spent bigint,
  amount_paise integer,
  coin_balance bigint,
  status text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_walk public.patient_walk_balances%rowtype;
  v_clean_dest text;
  v_paise integer;
  v_row public.patient_walk_withdrawals%rowtype;
begin
  if p_patient_id is null then
    raise exception 'Patient ID is required';
  end if;
  if p_channel not in ('upi', 'bank') then
    raise exception 'Unsupported withdrawal channel';
  end if;
  if p_coins is null or p_coins < 200 or p_coins > 100000 then
    raise exception 'Minimum 200 coins (₹20) required for UPI or Bank withdrawal';
  end if;

  v_clean_dest := btrim(coalesce(p_destination, ''));
  if char_length(v_clean_dest) < 4 or char_length(v_clean_dest) > 120 then
    raise exception 'Enter a valid UPI ID or bank account reference';
  end if;

  select * into v_walk
  from public.patient_walk_balances
  where patient_id = p_patient_id
  for update;

  if not found or v_walk.coin_balance < p_coins then
    raise exception 'Insufficient Walk&Earn coins';
  end if;

  v_paise := (p_coins * 10)::integer;

  update public.patient_walk_balances
  set coin_balance = coin_balance - p_coins,
      updated_at = now()
  where patient_id = p_patient_id
  returning * into v_walk;

  insert into public.patient_walk_withdrawals(
    patient_id, coins_spent, amount_paise, channel, destination_label, status
  )
  values (
    p_patient_id,
    p_coins,
    v_paise,
    p_channel,
    v_clean_dest,
    'pending_review'
  )
  returning * into v_row;

  insert into public.patient_walk_transactions(
    patient_id, entry_type, coins_delta, coins_after, rupees_paise, description
  )
  values (
    p_patient_id,
    'payout_withdraw',
    -p_coins,
    v_walk.coin_balance,
    v_paise,
    format('Withdrawal request via %s (%s)', upper(p_channel), v_clean_dest)
  );

  return query
  select
    v_row.id,
    v_row.coins_spent,
    v_row.amount_paise,
    v_walk.coin_balance,
    v_row.status;
end;
$$;

revoke all on function public.request_walk_withdrawal(uuid, bigint, text, text) from public, anon, authenticated;
grant execute on function public.request_walk_withdrawal(uuid, bigint, text, text) to service_role;
