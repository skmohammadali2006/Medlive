-- Narrow doctor client grants. Server/admin workflows own all sensitive controls.
revoke update on public.doctor_profiles from authenticated;
grant update (full_name, phone, avatar_path, bio, years_experience, is_accepting_requests)
  on public.doctor_profiles to authenticated;
revoke insert on public.doctor_profiles from authenticated;
grant insert (id, full_name, phone, avatar_path, bio, years_experience, registration_number, registration_council)
  on public.doctor_profiles to authenticated;

revoke update on public.consultation_requests from authenticated;
grant update (status) on public.consultation_requests to authenticated;

revoke insert, update on public.clinical_notes from authenticated;
grant insert (consultation_id, doctor_id, subjective, objective, assessment, plan)
  on public.clinical_notes to authenticated;
grant update (subjective, objective, assessment, plan, updated_at)
  on public.clinical_notes to authenticated;

revoke insert, update on public.prescriptions from authenticated;
grant insert (consultation_id, doctor_id, patient_id, diagnosis, medicines, instructions, follow_up_on)
  on public.prescriptions to authenticated;
grant update (status) on public.prescriptions to authenticated;

create or replace function public.touch_clinical_note_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists clinical_note_updated_at on public.clinical_notes;
create trigger clinical_note_updated_at
before update on public.clinical_notes
for each row execute function public.touch_clinical_note_updated_at();

notify pgrst, 'reload schema';
