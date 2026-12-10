-- 053: CareCore AI runtime governance and per-patient hourly request/token budgets.
-- Apply only to the Medlive Doctor Supabase project.

create table if not exists public.carecore_ai_runtime_config (
  singleton boolean primary key default true check (singleton),
  version_num integer not null default 1,
  model_name text not null default 'gemini-2.5-flash',
  system_prompt text not null default '',
  rate_limit_per_hour integer not null default 30 check (rate_limit_per_hour between 1 and 1000),
  token_limit_per_hour integer not null default 12000 check (token_limit_per_hour between 1000 and 1000000),
  is_paused boolean not null default false,
  change_note text not null default 'Initial CareCore runtime configuration',
  updated_at timestamptz not null default now()
);

insert into public.carecore_ai_runtime_config(singleton, version_num, model_name, system_prompt, rate_limit_per_hour, token_limit_per_hour, is_paused)
values (
  true,
  1,
  'gemini-2.5-flash',
  'Provide safe, concise, evidence-based health education and triage guidance. Never diagnose definitively, never prescribe restricted medicines, and direct emergency red flags to India emergency number 112.',
  30,
  12000,
  false
)
on conflict (singleton) do nothing;

alter table public.carecore_ai_runtime_config enable row level security;
revoke all on public.carecore_ai_runtime_config from public, anon, authenticated;
grant select, insert, update on public.carecore_ai_runtime_config to service_role;

create table if not exists public.carecore_ai_usage_events (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null,
  request_tokens integer not null check (request_tokens between 1 and 100000),
  reserved_output_tokens integer not null default 0 check (reserved_output_tokens between 0 and 100000),
  response_tokens integer not null default 0 check (response_tokens between 0 and 100000),
  model_name text not null,
  created_at timestamptz not null default now(),
  finalized_at timestamptz
);

create index if not exists carecore_ai_usage_patient_created_idx
  on public.carecore_ai_usage_events(patient_id, created_at desc);

alter table public.carecore_ai_usage_events enable row level security;
revoke all on public.carecore_ai_usage_events from public, anon, authenticated;
grant select, insert, update on public.carecore_ai_usage_events to service_role;

create or replace function public.consume_carecore_ai_quota(
  p_patient_id uuid,
  p_request_tokens integer,
  p_reserved_output_tokens integer,
  p_model_name text
)
returns table(
  allowed boolean,
  usage_event_id uuid,
  reason text,
  requests_remaining integer,
  tokens_remaining integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_config public.carecore_ai_runtime_config%rowtype;
  v_request_count integer := 0;
  v_tokens_used bigint := 0;
  v_event_id uuid;
  v_input integer := greatest(1, least(coalesce(p_request_tokens, 1), 100000));
  v_reserved integer := greatest(0, least(coalesce(p_reserved_output_tokens, 0), 100000));
begin
  if p_patient_id is null then
    raise exception 'A verified Patient identity is required';
  end if;
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required for CareCore quota';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_patient_id::text, 0));

  select * into v_config
  from public.carecore_ai_runtime_config
  where singleton = true;

  if not found then
    raise exception 'CareCore AI runtime configuration is missing';
  end if;
  if v_config.is_paused then
    return query select false, null::uuid, 'paused'::text, 0, 0;
    return;
  end if;

  select count(*)::integer,
         coalesce(sum(request_tokens::bigint + reserved_output_tokens::bigint + response_tokens::bigint), 0)
    into v_request_count, v_tokens_used
  from public.carecore_ai_usage_events
  where patient_id = p_patient_id
    and created_at >= now() - interval '1 hour';

  if v_request_count >= v_config.rate_limit_per_hour then
    return query select
      false,
      null::uuid,
      'rate_limit'::text,
      0,
      greatest(v_config.token_limit_per_hour - v_tokens_used::integer, 0);
    return;
  end if;

  if v_tokens_used + v_input + v_reserved > v_config.token_limit_per_hour then
    return query select
      false,
      null::uuid,
      'token_limit'::text,
      greatest(v_config.rate_limit_per_hour - v_request_count, 0),
      greatest(v_config.token_limit_per_hour - v_tokens_used::integer, 0);
    return;
  end if;

  insert into public.carecore_ai_usage_events(
    patient_id, request_tokens, reserved_output_tokens, model_name
  )
  values (p_patient_id, v_input, v_reserved, left(coalesce(nullif(p_model_name, ''), v_config.model_name), 100))
  returning id into v_event_id;

  return query select
    true,
    v_event_id,
    null::text,
    greatest(v_config.rate_limit_per_hour - v_request_count - 1, 0),
    greatest(v_config.token_limit_per_hour - v_tokens_used::integer - v_input - v_reserved, 0);
end;
$$;

revoke all on function public.consume_carecore_ai_quota(uuid, integer, integer, text) from public, anon, authenticated;
grant execute on function public.consume_carecore_ai_quota(uuid, integer, integer, text) to service_role;

create or replace function public.finalize_carecore_ai_usage(
  p_usage_event_id uuid,
  p_response_tokens integer
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if coalesce(nullif(current_setting('role', true), ''), current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'Service role required to finalize CareCore usage';
  end if;
  update public.carecore_ai_usage_events
  set response_tokens = greatest(0, least(coalesce(p_response_tokens, 0), 100000)),
      reserved_output_tokens = 0,
      finalized_at = now()
  where id = p_usage_event_id
    and finalized_at is null;
  return found;
end;
$$;

revoke all on function public.finalize_carecore_ai_usage(uuid, integer) from public, anon, authenticated;
grant execute on function public.finalize_carecore_ai_usage(uuid, integer) to service_role;

notify pgrst, 'reload schema';
