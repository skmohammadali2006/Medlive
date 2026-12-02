-- Apply to the Medlive Doctor Supabase project ONLY if allowing instant Walk&Earn coin -> MedLive Wallet transfers (after 031).
-- Prevents duplicate wallet credits for any single patient_walk_withdrawals.id from the Patient Supabase project.

alter table public.patient_wallet_transactions
  add column if not exists walk_withdrawal_id uuid;

create unique index if not exists patient_wallet_walk_redemption_unique
  on public.patient_wallet_transactions(walk_withdrawal_id)
  where walk_withdrawal_id is not null;

create or replace function public.credit_wallet_from_walk_redemption(
  p_patient_id uuid,
  p_withdrawal_id uuid,
  p_amount_paise integer,
  p_coins bigint
)
returns table(
  transaction_id uuid,
  patient_id uuid,
  balance_paise bigint,
  amount_paise bigint,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_wallet public.patient_wallets%rowtype;
  v_tx public.patient_wallet_transactions%rowtype;
begin
  if p_patient_id is null or p_withdrawal_id is null then
    raise exception 'Patient ID and withdrawal ID are required';
  end if;
  if p_amount_paise is null or p_amount_paise < 500 or p_amount_paise > 1000000 then
    raise exception 'Invalid Walk&Earn wallet transfer amount';
  end if;

  insert into public.patient_wallets(patient_id, balance_paise)
  values (p_patient_id, 0)
  on conflict (patient_id) do nothing;

  select * into v_wallet
  from public.patient_wallets
  where patient_wallets.patient_id = p_patient_id
  for update;

  select * into v_tx
  from public.patient_wallet_transactions
  where walk_withdrawal_id = p_withdrawal_id
  limit 1;

  if found then
    return query
    select v_tx.id, v_wallet.patient_id, v_wallet.balance_paise, v_tx.amount_paise, v_tx.created_at;
    return;
  end if;

  update public.patient_wallets
  set balance_paise = patient_wallets.balance_paise + p_amount_paise,
      updated_at = now()
  where patient_wallets.patient_id = p_patient_id
  returning * into v_wallet;

  insert into public.patient_wallet_transactions(
    patient_id,
    walk_withdrawal_id,
    entry_type,
    amount_paise,
    balance_after_paise,
    currency,
    description
  )
  values (
    p_patient_id,
    p_withdrawal_id,
    'topup',
    p_amount_paise,
    v_wallet.balance_paise,
    'INR',
    format('Walk&Earn reward credit (%s coins)', p_coins)
  )
  returning * into v_tx;

  return query
  select v_tx.id, v_tx.patient_id, v_tx.balance_paise, v_tx.amount_paise, v_tx.created_at;
end;
$$;

revoke all on function public.credit_wallet_from_walk_redemption(uuid, uuid, integer, bigint) from public, anon, authenticated;
grant execute on function public.credit_wallet_from_walk_redemption(uuid, uuid, integer, bigint) to service_role;
