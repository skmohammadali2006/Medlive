-- Trigger-only ledger helper. The trigger can still invoke this function
-- after a withdrawal row changes to paid. Direct RPC execution is not needed.
revoke all on function public.credit_doctor_after_withdrawal_paid()
  from public, anon, authenticated, service_role;
