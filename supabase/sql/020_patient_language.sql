-- Apply only to the dedicated Medlive Patient Supabase project.
alter table public.patient_profiles
  add column if not exists preferred_language text not null default 'en';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.patient_profiles'::regclass
      and conname = 'patient_profiles_preferred_language_check'
  ) then
    alter table public.patient_profiles
      add constraint patient_profiles_preferred_language_check
      check (preferred_language in ('en','hi','bn')) not valid;
  end if;
end;
$$;

alter table public.patient_profiles
  validate constraint patient_profiles_preferred_language_check;

notify pgrst, 'reload schema';
