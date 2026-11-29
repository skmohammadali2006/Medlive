-- Add bank beneficiary details and validate them inside the doctor withdrawal RPC.
-- Apply only to the Medlive Doctor Supabase project after migrations 020, 021 and 022.

alter table public.doctor_withdrawal_requests
  add column if not exists bank_beneficiary_name text,
  add column if not exists bank_name text,
  add column if not exists bank_account_number text,
  add column if not exists bank_ifsc_code text;

-- Keep the original method/UPI constraint. New bank details are validated by
-- the security-definer RPC. Existing offline requests remain readable.
drop function if exists public.request_doctor_withdrawal(integer,text,text);

create or replace function public.request_doctor_withdrawal(
  p_amount_paise integer,
  p_method text,
  p_upi_id text default null,
  p_bank_beneficiary_name text default null,
  p_bank_name text default null,
  p_bank_account_number text default null,
  p_bank_ifsc_code text default null
)
returns public.doctor_withdrawal_requests
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_doctor_id uuid := auth.uid();
  v_balance bigint;
  v_pending bigint;
  v_row public.doctor_withdrawal_requests%rowtype;
  v_account text := nullif(btrim(p_bank_account_number), '');
  v_ifsc text := upper(btrim(coalesce(p_bank_ifsc_code, '')));
begin
  if v_doctor_id is null then raise exception 'Authentication required'; end if;
  if p_amount_paise is null or p_amount_paise < 10000 then
    raise exception 'Minimum withdrawal is ₹100';
  end if;
  if p_method not in ('online_upi','offline_manual') then
    raise exception 'Choose online UPI or offline bank transfer';
  end if;

  if p_method = 'online_upi' then
    if p_upi_id is null or p_upi_id !~ '^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9.-]{2,64}$' then
      raise exception 'Enter a valid UPI ID for online payout';
    end if;
    if p_bank_beneficiary_name is not null or p_bank_name is not null
       or p_bank_account_number is not null or p_bank_ifsc_code is not null then
      raise exception 'Bank details are not used for UPI payout';
    end if;
  else
    if p_upi_id is not null then
      raise exception 'UPI ID is not used for offline bank transfer';
    end if;
    if char_length(btrim(coalesce(p_bank_beneficiary_name,''))) not between 2 and 120
       or char_length(btrim(coalesce(p_bank_name,''))) not between 2 and 120
       or v_account is null
       or v_account !~ '^[0-9]{9,18}$'
       or v_ifsc !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then
      raise exception 'Enter the account holder, bank name, 9 to 18 digit account number and valid 11-character IFSC';
    end if;
  end if;

  perform 1 from public.doctor_profiles where id = v_doctor_id for update;
  if not found then raise exception 'Doctor profile not found'; end if;

  select coalesce(sum(e.amount_paise),0)::bigint into v_balance
  from public.doctor_ledger_entries e where e.doctor_id = v_doctor_id;
  select coalesce(sum(w.amount_paise),0)::bigint into v_pending
  from public.doctor_withdrawal_requests w
  where w.doctor_id = v_doctor_id and w.status in ('requested','processing');
  if p_amount_paise > v_balance - v_pending then
    raise exception 'Insufficient available earnings for this withdrawal request';
  end if;

  insert into public.doctor_withdrawal_requests(
    doctor_id, amount_paise, method, upi_id,
    bank_beneficiary_name, bank_name, bank_account_number, bank_ifsc_code
  ) values (
    v_doctor_id, p_amount_paise, p_method, nullif(btrim(p_upi_id),''),
    nullif(btrim(p_bank_beneficiary_name),''),
    nullif(btrim(p_bank_name),''), v_account, nullif(v_ifsc,'')
  ) returning * into v_row;

  return v_row;
end;
$function$;

revoke all on function public.request_doctor_withdrawal(integer,text,text,text,text,text,text) from public, anon;
grant execute on function public.request_doctor_withdrawal(integer,text,text,text,text,text,text) to authenticated;

notify pgrst, 'reload schema';