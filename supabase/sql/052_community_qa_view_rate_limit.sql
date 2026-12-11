-- Prevent anonymous and authenticated users from inflating the public community Q&A view counter.
-- Apply to the Medlive Doctor Supabase project.

create table if not exists public.community_qa_question_views (
  question_id uuid not null references public.community_qa_questions(id) on delete cascade,
  viewer_id uuid not null references auth.users(id) on delete cascade,
  viewed_on date not null default (now() at time zone 'utc')::date,
  created_at timestamptz not null default now(),
  primary key (question_id, viewer_id, viewed_on)
);

alter table public.community_qa_question_views enable row level security;
revoke all on table public.community_qa_question_views from public, anon, authenticated;

create or replace function public.increment_community_qa_view(p_question_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_viewer uuid := auth.uid();
  v_inserted integer := 0;
begin
  if v_viewer is null then
    raise exception 'Sign in to record a community Q&A view'
      using errcode = '28000';
  end if;

  if p_question_id is null or not exists (
    select 1 from public.community_qa_questions q where q.id = p_question_id
  ) then
    return;
  end if;

  insert into public.community_qa_question_views(question_id, viewer_id, viewed_on)
  values (p_question_id, v_viewer, (now() at time zone 'utc')::date)
  on conflict (question_id, viewer_id, viewed_on) do nothing;

  get diagnostics v_inserted = row_count;
  if v_inserted > 0 then
    update public.community_qa_questions
       set views_count = views_count + 1
     where id = p_question_id;
  end if;
end;
$function$;

revoke all on function public.increment_community_qa_view(uuid) from public, anon;
grant execute on function public.increment_community_qa_view(uuid) to authenticated;

notify pgrst, 'reload schema';
