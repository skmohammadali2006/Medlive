-- Medlive Care doctor platform schema.
create table if not exists public.doctor_profiles (
 id uuid primary key references auth.users(id) on delete cascade,
 full_name text not null check(char_length(btrim(full_name)) between 2 and 120),
 phone text check(phone is null or char_length(phone)<=20),
 avatar_path text, bio text check(bio is null or char_length(bio)<=2000),
 years_experience smallint not null default 0 check(years_experience between 0 and 70),
 registration_number text, registration_council text,
 verification_status text not null default 'pending' check(verification_status in ('pending','under_review','verified','rejected','suspended')),
 is_accepting_requests boolean not null default false,
 max_concurrent_consultations smallint not null default 1 check(max_concurrent_consultations between 1 and 20),
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table public.doctor_profiles enable row level security;
revoke all on public.doctor_profiles from anon, authenticated;
grant select, insert, update on public.doctor_profiles to authenticated;
drop policy if exists "doctor reads own profile" on public.doctor_profiles;
create policy "doctor reads own profile" on public.doctor_profiles for select to authenticated using((select auth.uid())=id);
drop policy if exists "doctor creates own profile" on public.doctor_profiles;
create policy "doctor creates own profile" on public.doctor_profiles for insert to authenticated with check((select auth.uid())=id);
drop policy if exists "doctor updates own profile" on public.doctor_profiles;
create policy "doctor updates own profile" on public.doctor_profiles for update to authenticated using((select auth.uid())=id) with check((select auth.uid())=id);

create table if not exists public.doctor_credentials (
 id uuid primary key default gen_random_uuid(), doctor_id uuid not null references public.doctor_profiles(id) on delete cascade,
 credential_type text not null check(credential_type in ('medical_registration','degree','identity','specialty_certificate','other')),
 title text not null check(char_length(btrim(title)) between 1 and 160), storage_path text not null,
 review_status text not null default 'pending' check(review_status in ('pending','approved','rejected')),
 reviewer_note text, submitted_at timestamptz not null default now(), reviewed_at timestamptz
);
alter table public.doctor_credentials enable row level security;
revoke all on public.doctor_credentials from anon, authenticated;
grant select, insert on public.doctor_credentials to authenticated;
drop policy if exists "doctor reads own credentials" on public.doctor_credentials;
create policy "doctor reads own credentials" on public.doctor_credentials for select to authenticated using((select auth.uid())=doctor_id);
drop policy if exists "doctor submits own credentials" on public.doctor_credentials;
create policy "doctor submits own credentials" on public.doctor_credentials for insert to authenticated with check((select auth.uid())=doctor_id);

create table if not exists public.doctor_specialties (
 doctor_id uuid not null references public.doctor_profiles(id) on delete cascade,
 specialty text not null check(char_length(btrim(specialty)) between 2 and 80), primary key(doctor_id,specialty)
);
alter table public.doctor_specialties enable row level security;
revoke all on public.doctor_specialties from anon, authenticated;
grant select, insert, delete on public.doctor_specialties to authenticated;
drop policy if exists "doctor manages own specialties" on public.doctor_specialties;
create policy "doctor manages own specialties" on public.doctor_specialties for all to authenticated using((select auth.uid())=doctor_id) with check((select auth.uid())=doctor_id);

create table if not exists public.doctor_service_areas (
 id uuid primary key default gen_random_uuid(), doctor_id uuid not null references public.doctor_profiles(id) on delete cascade,
 locality text not null, city text not null, state text not null, country_code char(2) not null default 'IN',
 created_at timestamptz not null default now(), unique(doctor_id,locality,city,state,country_code)
);
alter table public.doctor_service_areas enable row level security;
revoke all on public.doctor_service_areas from anon, authenticated;
grant select, insert, delete on public.doctor_service_areas to authenticated;
drop policy if exists "doctor manages own service areas" on public.doctor_service_areas;
create policy "doctor manages own service areas" on public.doctor_service_areas for all to authenticated using((select auth.uid())=doctor_id) with check((select auth.uid())=doctor_id);

create table if not exists public.doctor_availability (
 id uuid primary key default gen_random_uuid(), doctor_id uuid not null references public.doctor_profiles(id) on delete cascade,
 weekday smallint not null check(weekday between 0 and 6), start_time time not null, end_time time not null,
 timezone text not null default 'Asia/Kolkata', is_enabled boolean not null default true, check(start_time<end_time)
);
alter table public.doctor_availability enable row level security;
revoke all on public.doctor_availability from anon, authenticated;
grant select, insert, update, delete on public.doctor_availability to authenticated;
drop policy if exists "doctor manages own availability" on public.doctor_availability;
create policy "doctor manages own availability" on public.doctor_availability for all to authenticated using((select auth.uid())=doctor_id) with check((select auth.uid())=doctor_id);

create table if not exists public.consultation_requests (
 id uuid primary key default gen_random_uuid(), patient_id uuid not null, patient_display_name text,
 doctor_id uuid references public.doctor_profiles(id) on delete set null, specialty text, patient_locality text,
 request_type text not null default 'standard' check(request_type in ('standard','emergency')),
 status text not null default 'pending' check(status in ('pending','offered','accepted','declined','cancelled','expired','in_progress','completed')),
 symptoms_summary text check(symptoms_summary is null or char_length(symptoms_summary)<=4000),
 patient_price_paise integer not null default 20000 check(patient_price_paise>=0),
 doctor_entitlement_paise integer not null default 19000 check(doctor_entitlement_paise>=0),
 platform_fee_paise integer not null default 1000 check(platform_fee_paise>=0), currency char(3) not null default 'INR',
 created_at timestamptz not null default now(), accepted_at timestamptz, completed_at timestamptz,
 check(patient_price_paise=doctor_entitlement_paise+platform_fee_paise)
);
create index if not exists consultation_requests_doctor_status_idx on public.consultation_requests(doctor_id,status,created_at desc);
create index if not exists consultation_requests_patient_idx on public.consultation_requests(patient_id,created_at desc);
alter table public.consultation_requests enable row level security;
revoke all on public.consultation_requests from anon, authenticated;
grant select, update on public.consultation_requests to authenticated;
drop policy if exists "doctor reads assigned requests" on public.consultation_requests;
create policy "doctor reads assigned requests" on public.consultation_requests for select to authenticated using((select auth.uid())=doctor_id);
drop policy if exists "doctor updates assigned requests" on public.consultation_requests;
create policy "doctor updates assigned requests" on public.consultation_requests for update to authenticated using((select auth.uid())=doctor_id) with check((select auth.uid())=doctor_id);

create table if not exists public.audio_call_sessions (
 id uuid primary key default gen_random_uuid(), consultation_id uuid not null unique references public.consultation_requests(id) on delete cascade,
 doctor_id uuid not null references public.doctor_profiles(id) on delete cascade, patient_id uuid not null,
 status text not null default 'created' check(status in ('created','ringing','connected','ended','failed')),
 started_at timestamptz, ended_at timestamptz, duration_seconds integer check(duration_seconds is null or duration_seconds>=0),
 created_at timestamptz not null default now()
);
alter table public.audio_call_sessions enable row level security;
revoke all on public.audio_call_sessions from anon, authenticated;
grant select on public.audio_call_sessions to authenticated;
drop policy if exists "participants read audio sessions" on public.audio_call_sessions;
create policy "participants read audio sessions" on public.audio_call_sessions for select to authenticated using((select auth.uid())=doctor_id);

create table if not exists public.consultation_messages (
 id uuid primary key default gen_random_uuid(), consultation_id uuid not null references public.consultation_requests(id) on delete cascade,
 sender_id uuid not null, message_type text not null check(message_type in ('text','image','document')),
 body text check(body is null or char_length(body)<=5000), storage_path text, created_at timestamptz not null default now()
);
create index if not exists consultation_messages_consultation_created_idx on public.consultation_messages(consultation_id,created_at);
alter table public.consultation_messages enable row level security;
revoke all on public.consultation_messages from anon, authenticated;
grant select, insert on public.consultation_messages to authenticated;
drop policy if exists "assigned doctor reads messages" on public.consultation_messages;
create policy "assigned doctor reads messages" on public.consultation_messages for select to authenticated using(exists(select 1 from public.consultation_requests r where r.id=consultation_id and r.doctor_id=(select auth.uid())));
drop policy if exists "assigned doctor sends messages" on public.consultation_messages;
create policy "assigned doctor sends messages" on public.consultation_messages for insert to authenticated with check(sender_id=(select auth.uid()) and exists(select 1 from public.consultation_requests r where r.id=consultation_id and r.doctor_id=(select auth.uid())));

create table if not exists public.clinical_notes (
 id uuid primary key default gen_random_uuid(), consultation_id uuid not null references public.consultation_requests(id) on delete cascade,
 doctor_id uuid not null references public.doctor_profiles(id) on delete cascade, subjective text, objective text, assessment text, plan text,
 ai_draft text, ai_draft_status text not null default 'not_requested' check(ai_draft_status in ('not_requested','pending','ready','failed','approved')),
 approved_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table public.clinical_notes enable row level security;
revoke all on public.clinical_notes from anon, authenticated;
grant select, insert, update on public.clinical_notes to authenticated;
drop policy if exists "doctor manages own clinical notes" on public.clinical_notes;
create policy "doctor manages own clinical notes" on public.clinical_notes for all to authenticated using((select auth.uid())=doctor_id) with check((select auth.uid())=doctor_id);

create table if not exists public.prescriptions (
 id uuid primary key default gen_random_uuid(), consultation_id uuid not null references public.consultation_requests(id) on delete cascade,
 doctor_id uuid not null references public.doctor_profiles(id) on delete cascade, patient_id uuid not null, diagnosis text,
 medicines jsonb not null default '[]'::jsonb check(jsonb_typeof(medicines)='array'), instructions text, follow_up_on date,
 status text not null default 'draft' check(status in ('draft','signed','void')), signed_at timestamptz, created_at timestamptz not null default now()
);
alter table public.prescriptions enable row level security;
revoke all on public.prescriptions from anon, authenticated;
grant select, insert, update on public.prescriptions to authenticated;
drop policy if exists "doctor manages own prescriptions" on public.prescriptions;
create policy "doctor manages own prescriptions" on public.prescriptions for all to authenticated using((select auth.uid())=doctor_id) with check((select auth.uid())=doctor_id);

create table if not exists public.doctor_ledger_entries (
 id uuid primary key default gen_random_uuid(), doctor_id uuid not null references public.doctor_profiles(id) on delete cascade,
 consultation_id uuid references public.consultation_requests(id) on delete set null,
 entry_type text not null check(entry_type in ('consultation_credit','adjustment','refund','payout')),
 amount_paise integer not null, currency char(3) not null default 'INR', description text, created_at timestamptz not null default now()
);
create index if not exists doctor_ledger_doctor_created_idx on public.doctor_ledger_entries(doctor_id,created_at desc);
alter table public.doctor_ledger_entries enable row level security;
revoke all on public.doctor_ledger_entries from anon, authenticated;
grant select on public.doctor_ledger_entries to authenticated;
drop policy if exists "doctor reads own ledger" on public.doctor_ledger_entries;
create policy "doctor reads own ledger" on public.doctor_ledger_entries for select to authenticated using((select auth.uid())=doctor_id);

create table if not exists public.doctor_consent_events (
 id uuid primary key default gen_random_uuid(), doctor_id uuid not null references auth.users(id) on delete cascade,
 consent_type text not null check(consent_type in ('terms','privacy','professional_declaration')),
 policy_version text not null check(char_length(policy_version) between 1 and 80), accepted_at timestamptz not null default now(),
 unique(doctor_id,consent_type,policy_version)
);
alter table public.doctor_consent_events enable row level security;
revoke all on public.doctor_consent_events from anon, authenticated;
grant select, insert on public.doctor_consent_events to authenticated;
drop policy if exists "doctor reads own consent events" on public.doctor_consent_events;
create policy "doctor reads own consent events" on public.doctor_consent_events for select to authenticated using((select auth.uid())=doctor_id);
drop policy if exists "doctor records own consent events" on public.doctor_consent_events;
create policy "doctor records own consent events" on public.doctor_consent_events for insert to authenticated with check((select auth.uid())=doctor_id);

create or replace view public.verified_doctor_directory with (security_invoker=true) as
select p.id,p.full_name,p.avatar_path,p.bio,p.years_experience,s.specialty,a.locality,a.city,a.state,a.country_code
from public.doctor_profiles p join public.doctor_specialties s on s.doctor_id=p.id
left join public.doctor_service_areas a on a.doctor_id=p.id
where p.verification_status='verified' and p.is_accepting_requests=true;
revoke all on public.verified_doctor_directory from anon, authenticated;
grant select on public.verified_doctor_directory to anon, authenticated;
notify pgrst,'reload schema';
