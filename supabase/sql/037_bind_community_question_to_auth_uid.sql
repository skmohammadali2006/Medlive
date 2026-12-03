-- Bind community Q&A ownership to the authenticated Supabase identity.
-- p_patient_id remains in the signature for client compatibility, but is ignored.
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
as $function$
declare
  v_patient_id uuid := auth.uid();
  v_clean_q text := btrim(coalesce(p_question, ''));
  v_author text := coalesce(nullif(btrim(coalesce(p_author_label, '')), ''), 'Anonymous Patient');
  v_spec text := coalesce(nullif(btrim(coalesce(p_specialty, '')), ''), 'General Medicine');
  v_row public.community_qa_questions;
begin
  if char_length(v_clean_q) < 10 or char_length(v_clean_q) > 600 then
    raise exception 'Question must be between 10 and 600 characters';
  end if;

  -- Never trust caller-supplied p_patient_id. Authenticated submissions are
  -- attributed to auth.uid(); anonymous submissions intentionally store NULL.
  insert into public.community_qa_questions(patient_id, author_label, specialty, question)
  values (v_patient_id, left(v_author, 80), left(v_spec, 80), v_clean_q)
  returning * into v_row;

  return v_row;
end;
$function$;

revoke all on function public.submit_community_question(uuid, text, text, text) from public;
grant execute on function public.submit_community_question(uuid, text, text, text) to anon, authenticated;

notify pgrst, 'reload schema';