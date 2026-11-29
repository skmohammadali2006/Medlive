create table if not exists public.support_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category text not null check (category in (
    'account','consultation','medical_records','doctor_verification','billing','privacy','other'
  )),
  subject varchar(120) not null check (char_length(btrim(subject)) between 4 and 120),
  message text not null check (char_length(btrim(message)) between 10 and 4000),
  status text not null default 'submitted' check (status in ('submitted','in_review','resolved','closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.support_requests enable row level security;
revoke all on public.support_requests from anon, authenticated;
grant select, insert on public.support_requests to authenticated;

drop policy if exists "users read own support requests" on public.support_requests;
create policy "users read own support requests"
  on public.support_requests for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "users create own support requests" on public.support_requests;
create policy "users create own support requests"
  on public.support_requests for insert to authenticated
  with check ((select auth.uid()) = user_id);

create index if not exists support_requests_user_created_idx
  on public.support_requests(user_id, created_at desc);

comment on table public.support_requests is
  'Authenticated in-app support requests. Users can create and read only their own requests; status updates are reserved for a later support/admin workflow.';

notify pgrst,'reload schema';