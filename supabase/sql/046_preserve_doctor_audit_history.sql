-- Preserve call, dispatch, credential and service-area audit history on hard doctor deletion.
-- Account deletion in Medlive uses the soft-deactivation RPC. These FKs ensure an accidental
-- hard delete cannot cascade away doctor-linked evidence or historical matching records.

alter table public.audio_call_sessions
  drop constraint if exists audio_call_sessions_doctor_id_fkey;
alter table public.audio_call_sessions
  add constraint audio_call_sessions_doctor_id_fkey
  foreign key (doctor_id) references public.doctor_profiles(id) on delete restrict;

alter table public.doctor_credentials
  drop constraint if exists doctor_credentials_doctor_id_fkey;
alter table public.doctor_credentials
  add constraint doctor_credentials_doctor_id_fkey
  foreign key (doctor_id) references public.doctor_profiles(id) on delete restrict;

alter table public.doctor_offer_attempts
  drop constraint if exists doctor_offer_attempts_doctor_id_fkey;
alter table public.doctor_offer_attempts
  add constraint doctor_offer_attempts_doctor_id_fkey
  foreign key (doctor_id) references public.doctor_profiles(id) on delete restrict;

alter table public.doctor_availability
  drop constraint if exists doctor_availability_doctor_id_fkey;
alter table public.doctor_availability
  add constraint doctor_availability_doctor_id_fkey
  foreign key (doctor_id) references public.doctor_profiles(id) on delete restrict;

alter table public.doctor_service_areas
  drop constraint if exists doctor_service_areas_doctor_id_fkey;
alter table public.doctor_service_areas
  add constraint doctor_service_areas_doctor_id_fkey
  foreign key (doctor_id) references public.doctor_profiles(id) on delete restrict;

alter table public.doctor_specialties
  drop constraint if exists doctor_specialties_doctor_id_fkey;
alter table public.doctor_specialties
  add constraint doctor_specialties_doctor_id_fkey
  foreign key (doctor_id) references public.doctor_profiles(id) on delete restrict;

alter table public.doctor_consent_events
  drop constraint if exists doctor_consent_events_doctor_id_fkey;
alter table public.doctor_consent_events
  add constraint doctor_consent_events_doctor_id_fkey
  foreign key (doctor_id) references auth.users(id) on delete restrict;

notify pgrst, 'reload schema';
