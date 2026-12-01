-- Persist the doctor app language preference in the Doctor Supabase project.
-- Supported preference codes: en, hi, bn.

ALTER TABLE public.doctor_profiles
  ADD COLUMN IF NOT EXISTS preferred_language text NOT NULL DEFAULT 'en';

COMMENT ON COLUMN public.doctor_profiles.preferred_language
  IS 'Doctor preferred interface language code. Supported values: en, hi, bn.';

ALTER TABLE public.doctor_profiles
  DROP CONSTRAINT IF EXISTS doctor_profiles_preferred_language_check;

ALTER TABLE public.doctor_profiles
  ADD CONSTRAINT doctor_profiles_preferred_language_check
  CHECK (preferred_language IN ('en', 'hi', 'bn'));

GRANT UPDATE (preferred_language) ON public.doctor_profiles TO authenticated;

NOTIFY pgrst, 'reload schema';
