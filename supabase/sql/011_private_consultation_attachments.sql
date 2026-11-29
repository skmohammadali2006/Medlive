-- Private shared attachment bucket.
-- Objects are uploaded/downloaded only by the consultation-chat Edge Functions
-- after they validate the patient/doctor participant on an in-progress request.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values('consultation-attachments','consultation-attachments',false,15728640,array['application/pdf','image/jpeg','image/png'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
