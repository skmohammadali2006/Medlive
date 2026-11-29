-- Clinical workflow ownership and prescription acknowledgement rules.
create unique index if not exists clinical_notes_consultation_id_uidx
  on public.clinical_notes(consultation_id);

drop policy if exists "doctor manages own clinical notes" on public.clinical_notes;
drop policy if exists "doctor manages assigned consultation notes" on public.clinical_notes;
create policy "doctor manages assigned consultation notes"
  on public.clinical_notes for all to authenticated
  using (
    doctor_id = (select auth.uid())
    and exists (
      select 1 from public.consultation_requests r
      where r.id = clinical_notes.consultation_id
        and r.doctor_id = (select auth.uid())
        and r.status in ('accepted','in_progress','completed')
    )
  )
  with check (
    doctor_id = (select auth.uid())
    and exists (
      select 1 from public.consultation_requests r
      where r.id = clinical_notes.consultation_id
        and r.doctor_id = (select auth.uid())
        and r.status in ('accepted','in_progress','completed')
    )
  );

drop policy if exists "doctor manages own prescriptions" on public.prescriptions;
drop policy if exists "doctor manages assigned prescriptions" on public.prescriptions;
create policy "doctor manages assigned prescriptions"
  on public.prescriptions for all to authenticated
  using (
    doctor_id = (select auth.uid())
    and exists (
      select 1 from public.consultation_requests r
      where r.id = prescriptions.consultation_id
        and r.doctor_id = (select auth.uid())
        and r.patient_id = prescriptions.patient_id
        and r.status in ('accepted','in_progress','completed')
    )
  )
  with check (
    doctor_id = (select auth.uid())
    and exists (
      select 1 from public.consultation_requests r
      where r.id = prescriptions.consultation_id
        and r.doctor_id = (select auth.uid())
        and r.patient_id = prescriptions.patient_id
        and r.status in ('accepted','in_progress','completed')
    )
  );

create or replace function public.stamp_prescription_acknowledgement()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.status = 'signed' then
    raise exception 'An acknowledged prescription cannot be edited';
  end if;
  if new.status = 'signed' and old.status is distinct from new.status then
    new.signed_at := coalesce(new.signed_at, now());
  end if;
  return new;
end;
$$;
drop trigger if exists prescription_acknowledgement_timestamp on public.prescriptions;
create trigger prescription_acknowledgement_timestamp
before update of status, diagnosis, medicines, instructions, follow_up_on
on public.prescriptions
for each row execute function public.stamp_prescription_acknowledgement();

notify pgrst, 'reload schema';
