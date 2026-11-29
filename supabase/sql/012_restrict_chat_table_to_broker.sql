-- Consultation messages are served only by authenticated Edge Functions.
-- The broker validates both project Auth tokens and the assigned consultation.
revoke select, insert, update, delete on public.consultation_messages from anon, authenticated;
notify pgrst, 'reload schema';
