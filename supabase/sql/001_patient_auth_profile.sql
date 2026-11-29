-- Medlive patient onboarding schema.
-- Apply this only to the dedicated Medlive Supabase project.
-- No service-role key is needed by the mobile app.

create table if not exists public.patient_profiles (
    id uuid primary key references auth.users (id) on delete cascade,
    full_name text not null
        check (char_length(btrim(full_name)) between 2 and 120),
    phone text
        check (phone is null or char_length(phone) <= 20),
    date_of_birth date
        check (date_of_birth is null or date_of_birth <= current_date),
    locality text
        check (locality is null or char_length(locality) <= 100),
    created_at timestamptz not null default now()
);

alter table public.patient_profiles enable row level security;

revoke all on table public.patient_profiles from anon, authenticated;
grant select, insert, update on table public.patient_profiles to authenticated;

drop policy if exists "patient reads own profile" on public.patient_profiles;
create policy "patient reads own profile"
    on public.patient_profiles
    for select
    to authenticated
    using ((select auth.uid()) = id);

drop policy if exists "patient creates own profile" on public.patient_profiles;
create policy "patient creates own profile"
    on public.patient_profiles
    for insert
    to authenticated
    with check ((select auth.uid()) = id);

drop policy if exists "patient updates own profile" on public.patient_profiles;
create policy "patient updates own profile"
    on public.patient_profiles
    for update
    to authenticated
    using ((select auth.uid()) = id)
    with check ((select auth.uid()) = id);


-- Immutable acceptance evidence. Users may read and append their own events,
-- but cannot change or delete a previously recorded acceptance.
create table if not exists public.patient_consent_events (
    id uuid primary key default gen_random_uuid(),
    patient_id uuid not null references auth.users (id) on delete cascade,
    consent_type text not null
        check (consent_type in ('terms', 'privacy')),
    policy_version text not null
        check (char_length(policy_version) between 1 and 80),
    accepted_at timestamptz not null default now(),
    unique (patient_id, consent_type, policy_version)
);

alter table public.patient_consent_events enable row level security;

revoke all on table public.patient_consent_events from anon, authenticated;
grant select, insert on table public.patient_consent_events to authenticated;

drop policy if exists "patient reads own consent events" on public.patient_consent_events;
create policy "patient reads own consent events"
    on public.patient_consent_events
    for select
    to authenticated
    using ((select auth.uid()) = patient_id);

drop policy if exists "patient records own consent events" on public.patient_consent_events;
create policy "patient records own consent events"
    on public.patient_consent_events
    for insert
    to authenticated
    with check ((select auth.uid()) = patient_id);

notify pgrst, 'reload schema';
