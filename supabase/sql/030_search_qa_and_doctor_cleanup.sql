-- Apply only to the dedicated Medlive Doctor Supabase project.
-- 1) Verified doctor search RPC across name, specialty, bio, locality and city.
-- 2) Free Doctor Q&A community questions & doctor-authored answers tables + RPCs.
-- 3) Doctor self-service search RPC across assigned consultations.

create or replace function public.search_verified_doctors(
  p_query text default null,
  p_limit integer default 25
)
returns table(
  id uuid,
  full_name text,
  avatar_path text,
  bio text,
  years_experience smallint,
  specialty text,
  locality text,
  city text,
  state text,
  country_code character,
  is_online boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_lim integer := greatest(1, least(coalesce(p_limit, 25), 50));
begin
  return query
  select
    p.id,
    p.full_name,
    p.avatar_path,
    p.bio,
    p.years_experience,
    coalesce(sp.specialty, 'General Physician') as specialty,
    ar.locality,
    ar.city,
    ar.state,
    ar.country_code,
    p.is_accepting_requests as is_online
  from public.doctor_profiles p
  left join lateral (
    select s.specialty
    from public.doctor_specialties s
    where s.doctor_id = p.id
    order by s.specialty asc
    limit 1
  ) sp on true
  left join lateral (
    select a.locality, a.city, a.state, a.country_code
    from public.doctor_service_areas a
    where a.doctor_id = p.id
    order by a.created_at desc
    limit 1
  ) ar on true
  where p.verification_status = 'verified'
    and (
      v_q is null
      or p.full_name ilike '%' || v_q || '%'
      or coalesce(p.bio, '') ilike '%' || v_q || '%'
      or exists (
        select 1 from public.doctor_specialties s2
        where s2.doctor_id = p.id and s2.specialty ilike '%' || v_q || '%'
      )
      or exists (
        select 1 from public.doctor_service_areas a2
        where a2.doctor_id = p.id
          and (a2.locality ilike '%' || v_q || '%' or a2.city ilike '%' || v_q || '%')
      )
    )
  order by p.is_accepting_requests desc, p.years_experience desc, p.created_at desc
  limit v_lim;
end;
$$;

revoke all on function public.search_verified_doctors(text, integer) from public;
grant execute on function public.search_verified_doctors(text, integer) to anon, authenticated;

-- Free Doctor Q&A (Shared via Doctor Supabase so verified doctors can reply directly)
create table if not exists public.community_qa_questions (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid,
  author_label text not null default 'Anonymous Patient' check (char_length(btrim(author_label)) between 1 and 80),
  specialty text not null default 'General Medicine' check (char_length(btrim(specialty)) between 2 and 80),
  question text not null check (char_length(btrim(question)) between 10 and 600),
  status text not null default 'open' check (status in ('open', 'answered')),
  views_count integer not null default 0 check (views_count >= 0),
  helpful_count integer not null default 0 check (helpful_count >= 0),
  created_at timestamptz not null default now()
);

create index if not exists community_qa_questions_status_created_idx
  on public.community_qa_questions(status, created_at desc);

alter table public.community_qa_questions enable row level security;
revoke all on table public.community_qa_questions from anon, authenticated;
grant select on table public.community_qa_questions to anon, authenticated;

drop policy if exists "public reads community qa questions" on public.community_qa_questions;
create policy "public reads community qa questions"
  on public.community_qa_questions
  for select
  to anon, authenticated
  using (true);

create table if not exists public.community_qa_answers (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.community_qa_questions(id) on delete cascade,
  doctor_id uuid references public.doctor_profiles(id) on delete set null,
  doctor_name text not null check (char_length(btrim(doctor_name)) between 2 and 120),
  doctor_specialty text not null default 'General Physician',
  answer text not null check (char_length(btrim(answer)) between 10 and 2500),
  created_at timestamptz not null default now()
);

create index if not exists community_qa_answers_question_idx
  on public.community_qa_answers(question_id, created_at desc);

alter table public.community_qa_answers enable row level security;
revoke all on table public.community_qa_answers from anon, authenticated;
grant select on table public.community_qa_answers to anon, authenticated;

drop policy if exists "public reads community qa answers" on public.community_qa_answers;
create policy "public reads community qa answers"
  on public.community_qa_answers
  for select
  to anon, authenticated
  using (true);

create or replace function public.submit_community_question(
  p_patient_id uuid default null,
  p_author_label text default 'Anonymous Patient',
  p_specialty text default 'General Medicine',
  p_question text default ''
)
returns public.community_qa_questions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_clean_q text := btrim(coalesce(p_question, ''));
  v_author text := coalesce(nullif(btrim(coalesce(p_author_label, '')), ''), 'Anonymous Patient');
  v_spec text := coalesce(nullif(btrim(coalesce(p_specialty, '')), ''), 'General Medicine');
  v_row public.community_qa_questions;
begin
  if char_length(v_clean_q) < 10 or char_length(v_clean_q) > 600 then
    raise exception 'Question must be between 10 and 600 characters';
  end if;

  insert into public.community_qa_questions(patient_id, author_label, specialty, question)
  values (p_patient_id, left(v_author, 80), left(v_spec, 80), v_clean_q)
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.submit_community_question(uuid, text, text, text) from public;
grant execute on function public.submit_community_question(uuid, text, text, text) to anon, authenticated;

create or replace function public.answer_community_question(
  p_question_id uuid,
  p_answer text
)
returns public.community_qa_answers
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_doctor_id uuid := auth.uid();
  v_doctor_name text;
  v_doctor_spec text;
  v_clean_a text := btrim(coalesce(p_answer, ''));
  v_row public.community_qa_answers;
begin
  if v_doctor_id is null then
    raise exception 'Authentication required';
  end if;
  if char_length(v_clean_a) < 10 or char_length(v_clean_a) > 2500 then
    raise exception 'Answer must be between 10 and 2500 characters';
  end if;

  select p.full_name into v_doctor_name
  from public.doctor_profiles p
  where p.id = v_doctor_id
    and p.verification_status = 'verified';

  if v_doctor_name is null then
    raise exception 'Only verified doctors can answer community questions';
  end if;

  select coalesce(min(s.specialty), 'General Physician') into v_doctor_spec
  from public.doctor_specialties s
  where s.doctor_id = v_doctor_id;

  insert into public.community_qa_answers(question_id, doctor_id, doctor_name, doctor_specialty, answer)
  values (p_question_id, v_doctor_id, v_doctor_name, coalesce(v_doctor_spec, 'General Physician'), v_clean_a)
  returning * into v_row;

  update public.community_qa_questions
     set status = 'answered'
   where id = p_question_id;

  return v_row;
end;
$$;

revoke all on function public.answer_community_question(uuid, text) from public, anon;
grant execute on function public.answer_community_question(uuid, text) to authenticated;

create or replace function public.increment_community_qa_view(p_question_id uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  update public.community_qa_questions
     set views_count = views_count + 1
   where id = p_question_id;
$$;

revoke all on function public.increment_community_qa_view(uuid) from public;
grant execute on function public.increment_community_qa_view(uuid) to anon, authenticated;

-- Authenticated doctor search across assigned requests & consultations
create or replace function public.search_doctor_cases(
  p_query text default null,
  p_limit integer default 25
)
returns table(
  id uuid,
  patient_id uuid,
  patient_display_name text,
  specialty text,
  patient_locality text,
  request_type text,
  status text,
  payment_status text,
  offer_attempt_count integer,
  offer_expires_at timestamptz,
  symptoms_summary text,
  patient_price_paise integer,
  doctor_entitlement_paise integer,
  platform_fee_paise integer,
  created_at timestamptz,
  accepted_at timestamptz,
  completed_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_doctor_id uuid := auth.uid();
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_lim integer := greatest(1, least(coalesce(p_limit, 25), 50));
begin
  if v_doctor_id is null then
    raise exception 'Authentication required';
  end if;

  return query
  select
    r.id,
    r.patient_id,
    r.patient_display_name,
    r.specialty,
    r.patient_locality,
    r.request_type,
    r.status,
    r.payment_status,
    r.offer_attempt_count,
    r.offer_expires_at,
    r.symptoms_summary,
    r.patient_price_paise,
    r.doctor_entitlement_paise,
    r.platform_fee_paise,
    r.created_at,
    r.accepted_at,
    r.completed_at
  from public.consultation_requests r
  where r.doctor_id = v_doctor_id
    and (
      v_q is null
      or coalesce(r.patient_display_name, '') ilike '%' || v_q || '%'
      or coalesce(r.specialty, '') ilike '%' || v_q || '%'
      or coalesce(r.patient_locality, '') ilike '%' || v_q || '%'
      or coalesce(r.symptoms_summary, '') ilike '%' || v_q || '%'
      or r.status ilike '%' || v_q || '%'
    )
  order by r.created_at desc
  limit v_lim;
end;
$$;

revoke all on function public.search_doctor_cases(text, integer) from public, anon;
grant execute on function public.search_doctor_cases(text, integer) to authenticated;

notify pgrst, 'reload schema';
