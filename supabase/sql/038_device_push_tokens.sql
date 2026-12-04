-- Device FCM push notification tokens for both Patient and Doctor apps.
-- Apply to the Medlive Doctor Supabase project (which hosts shared realtime/consultation Edge Functions).

create table if not exists public.device_push_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  app_target text not null check (app_target in ('medlive_patient', 'medlive_doctor')),
  fcm_token text not null unique,
  platform text not null default 'android' check (platform in ('android', 'ios', 'web')),
  device_label text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_device_push_tokens_user_target
  on public.device_push_tokens (user_id, app_target);

create index if not exists idx_device_push_tokens_target_updated
  on public.device_push_tokens (app_target, updated_at desc);

alter table public.device_push_tokens enable row level security;

revoke all on table public.device_push_tokens from public, anon, authenticated;
grant select, insert, update, delete on table public.device_push_tokens to service_role;

notify pgrst, 'reload schema';
