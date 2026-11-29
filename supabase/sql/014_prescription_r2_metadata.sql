alter table public.prescriptions
  add column if not exists pdf_storage_path text,
  add column if not exists pdf_sha256 text;

create index if not exists prescriptions_patient_created_idx
  on public.prescriptions(patient_id, created_at desc);
create index if not exists prescriptions_doctor_created_idx
  on public.prescriptions(doctor_id, created_at desc);

alter table public.prescriptions
  drop constraint if exists prescriptions_pdf_sha256_format_check;
alter table public.prescriptions
  add constraint prescriptions_pdf_sha256_format_check
  check (pdf_sha256 is null or pdf_sha256 ~ '^[0-9a-f]{64}$');

comment on column public.prescriptions.pdf_storage_path is
  'Private Cloudflare R2 object key. Never store a public URL here.';
comment on column public.prescriptions.pdf_sha256 is
  'SHA-256 checksum of the generated prescription PDF stored in Cloudflare R2.';

notify pgrst, 'reload schema';