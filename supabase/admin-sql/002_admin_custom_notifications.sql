-- Upgrade admin_notification_campaigns to support targeting both apps ('both_apps'),
-- custom notification categories (promotional, reminder, walk_earn, custom, etc.),
-- delivery priority, and deep-link screen routing.
-- Apply to the Medlive Admin Control Plane Supabase project.

alter table public.admin_notification_campaigns
  drop constraint if exists admin_notification_campaigns_audience_check;

alter table public.admin_notification_campaigns
  add constraint admin_notification_campaigns_audience_check
  check (audience in (
    'all_patients',
    'all_doctors',
    'both_apps',
    'single_patient',
    'single_doctor',
    'emergency_broadcast'
  ));

alter table public.admin_notification_campaigns
  add column if not exists notification_type text not null default 'announcement',
  add column if not exists deep_link text null,
  add column if not exists priority text not null default 'standard';

alter table public.admin_notification_campaigns
  drop constraint if exists admin_notification_campaigns_priority_check;

alter table public.admin_notification_campaigns
  add constraint admin_notification_campaigns_priority_check
  check (priority in ('standard', 'urgent'));

notify pgrst, 'reload schema';
