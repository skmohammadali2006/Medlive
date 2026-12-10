-- Apply only to the dedicated Medlive PATIENT Supabase project.
-- Close client-side reward minting until a server-verified device attestation
-- path is connected. Client-reported steps remain visible but do not earn coins.

alter table public.patient_walk_daily_logs
  drop constraint if exists patient_walk_daily_logs_source_check;

alter table public.patient_walk_daily_logs
  add constraint patient_walk_daily_logs_source_check
  check (source in ('device_sensor', 'manual_sync', 'client_unverified', 'attested_device'));

create or replace function public.sync_my_walk_steps(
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
  v_uid uuid := auth.uid();
  v_balance public.patient_walk_balances%rowtype;
  v_existing public.patient_walk_daily_logs%rowtype;
  v_clean_steps integer;
  v_final_steps integer;
  v_step_delta integer;
  v_eligible_coins integer := 0;
  v_new_coins integer := 0;
  v_goal integer;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;
  if p_activity_date is null
     or p_activity_date < (current_date - 7)
     or p_activity_date > current_date then
    raise exception 'Activity date must be within the last seven days and cannot be in the future';
  end if;

  -- These values originate on a user-controlled device. They are not a
  -- verified sensor attestation and therefore must never create currency.
  v_clean_steps := greatest(0, least(coalesce(p_steps, 0), 50000));

  insert into public.patient_walk_balances(patient_id)
  values (v_uid)
  on conflict (patient_id) do nothing;

  select * into v_balance
  from public.patient_walk_balances
  where patient_id = v_uid
  for update;

  v_goal := case
    when p_daily_goal is not null and p_daily_goal between 1000 and 50000 then p_daily_goal
    else v_balance.daily_step_goal
  end;

  select * into v_existing
  from public.patient_walk_daily_logs
  where patient_id = v_uid and activity_date = p_activity_date
  for update;

  if not found then
    v_final_steps := v_clean_steps;
    v_step_delta := v_final_steps;
    insert into public.patient_walk_daily_logs(
      patient_id, activity_date, steps, coins_awarded,
      distance_meters, calories, source
    )
    values (
      v_uid, p_activity_date, v_final_steps, 0,
      (v_final_steps * 76) / 100,
      (v_final_steps * 4) / 100,
      'client_unverified'
    );
  else
    v_final_steps := greatest(v_existing.steps, v_clean_steps);
    v_step_delta := greatest(v_final_steps - v_existing.steps, 0);
    v_eligible_coins := v_existing.coins_awarded;

    update public.patient_walk_daily_logs
    set steps = v_final_steps,
        coins_awarded = v_existing.coins_awarded,
        distance_meters = (v_final_steps * 76) / 100,
        calories = (v_final_steps * 4) / 100,
        source = 'client_unverified',
        updated_at = now()
    where id = v_existing.id;
  end if;

  update public.patient_walk_balances as wb
  set lifetime_steps = wb.lifetime_steps + v_step_delta,
      daily_step_goal = v_goal,
      updated_at = now()
  where wb.patient_id = v_uid
  returning wb.* into v_balance;

  return query
  select
    p_activity_date,
    v_final_steps,
    v_eligible_coins,
    0,
    v_balance.coin_balance,
    v_balance.lifetime_coins_earned,
    v_balance.lifetime_steps,
    v_balance.daily_step_goal;
end;
$$;

revoke all on function public.sync_my_walk_steps(date, integer, text, integer) from public, anon;
grant execute on function public.sync_my_walk_steps(date, integer, text, integer) to authenticated;

create or replace function public.complete_my_walk_wallet_redemption(
  p_withdrawal_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.patient_walk_withdrawals%rowtype;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  select * into v_row
  from public.patient_walk_withdrawals
  where id = p_withdrawal_id
    and patient_id = v_uid
    and channel = 'medlive_wallet'
  for update;

  if not found then
    raise exception 'Walk&Earn redemption was not found for this patient';
  end if;

  if v_row.status = 'completed' then
    return;
  end if;
  if v_row.status <> 'processing' then
    raise exception 'Only a processing redemption can be completed';
  end if;

  update public.patient_walk_withdrawals
  set status = 'completed'
  where id = p_withdrawal_id;
end;
$$;

revoke all on function public.complete_my_walk_wallet_redemption(uuid) from public, anon;
grant execute on function public.complete_my_walk_wallet_redemption(uuid) to authenticated;

create or replace function public.admin_review_patient_walk_withdrawal(
  p_withdrawal_id uuid,
  p_decision text,
  p_admin_note text default null
)
returns public.patient_walk_withdrawals
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.patient_walk_withdrawals%rowtype;
  v_balance public.patient_walk_balances%rowtype;
begin
  if coalesce(current_setting('role', true), '') <> 'service_role'
     and coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required to review Walk&Earn withdrawals';
  end if;
  if p_decision not in ('processing', 'rejected') then
    raise exception 'Choose processing or rejected';
  end if;

  select * into v_row
  from public.patient_walk_withdrawals
  where id = p_withdrawal_id
  for update;

  if not found then
    raise exception 'Walk&Earn withdrawal request not found';
  end if;
  if v_row.status = p_decision then
    return v_row;
  end if;
  if v_row.status not in ('pending_review', 'processing') then
    raise exception 'Walk&Earn withdrawal is no longer awaiting admin review';
  end if;

  if p_decision = 'processing' then
    update public.patient_walk_withdrawals
    set status = 'processing'
    where id = p_withdrawal_id
    returning * into v_row;
    return v_row;
  end if;

  insert into public.patient_walk_balances(patient_id)
  values (v_row.patient_id)
  on conflict (patient_id) do nothing;

  select * into v_balance
  from public.patient_walk_balances
  where patient_id = v_row.patient_id
  for update;

  update public.patient_walk_balances
  set coin_balance = coin_balance + v_row.coins_spent,
      updated_at = now()
  where patient_id = v_row.patient_id
  returning * into v_balance;

  insert into public.patient_walk_transactions(
    patient_id, entry_type, coins_delta, coins_after, rupees_paise, description
  )
  values (
    v_row.patient_id,
    'payout_refund',
    v_row.coins_spent,
    v_balance.coin_balance,
    v_row.amount_paise,
    left(format('Refund for rejected Walk&Earn withdrawal %s. %s',
      left(v_row.id::text, 8), coalesce(nullif(btrim(p_admin_note), ''), '')), 240)
  );

  update public.patient_walk_withdrawals
  set status = 'rejected'
  where id = p_withdrawal_id
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.admin_review_patient_walk_withdrawal(uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_review_patient_walk_withdrawal(uuid, text, text) to service_role;

notify pgrst, 'reload schema';
