-- Apply only to the Medlive Doctor production Supabase project.
-- Index foreign-key columns used in consultation, payment and moderation joins.

create index if not exists community_qa_answers_doctor_id_idx
  on public.community_qa_answers (doctor_id)
  where doctor_id is not null;

create index if not exists consultation_location_logs_audio_call_session_id_idx
  on public.consultation_location_logs (audio_call_session_id)
  where audio_call_session_id is not null;

create index if not exists consultation_payments_doctor_id_idx
  on public.consultation_payments (doctor_id)
  where doctor_id is not null;

create index if not exists consultation_transcript_segments_call_consultation_idx
  on public.consultation_transcript_segments (audio_call_session_id, consultation_id);

create index if not exists doctor_offer_attempts_doctor_id_idx
  on public.doctor_offer_attempts (doctor_id);

create index if not exists upi_payment_review_events_consultation_id_idx
  on public.upi_payment_review_events (consultation_id);

create index if not exists upi_payment_review_events_payment_id_idx
  on public.upi_payment_review_events (payment_id);

notify pgrst, 'reload schema';
