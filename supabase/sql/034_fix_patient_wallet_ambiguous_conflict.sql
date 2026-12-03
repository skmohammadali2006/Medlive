-- Fix PL/pgSQL output-column ambiguity in wallet RPCs.
-- These functions return a column named patient_id. ON CONFLICT (patient_id)
-- is therefore ambiguous inside PL/pgSQL. Resolve the conflict target by
-- the primary-key constraint name instead of the output-column identifier.

do $migration$
declare
  v_function oid;
  v_definition text;
  v_updated text;
  v_functions oid[] := array[
    'public.get_patient_wallet_summary(uuid)'::regprocedure::oid,
    'public.top_up_patient_wallet(uuid, integer, text)'::regprocedure::oid,
    'public.refund_patient_wallet_for_consultation(uuid, text)'::regprocedure::oid,
    'public.credit_wallet_from_walk_redemption(uuid, uuid, integer, bigint)'::regprocedure::oid
  ];
begin
  foreach v_function in array v_functions loop
    v_definition := pg_get_functiondef(v_function);
    v_updated := regexp_replace(
      v_definition,
      'on conflict[[:space:]]*[(][[:space:]]*patient_id[[:space:]]*[)]',
      'ON CONFLICT ON CONSTRAINT patient_wallets_pkey',
      'gi'
    );

    if v_updated = v_definition then
      raise exception 'Expected ambiguous patient_id conflict target was not found in function %',
        v_function::regprocedure;
    end if;

    execute v_updated;
  end loop;
end;
$migration$;

notify pgrst, 'reload schema';
