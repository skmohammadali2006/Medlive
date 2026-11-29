-- Private doctor credential bucket, scoped to the authenticated doctor's own folder.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('doctor-credentials','doctor-credentials',false,20971520,array['application/pdf','image/jpeg','image/png'])
on conflict (id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists "doctors read own credential files" on storage.objects;
create policy "doctors read own credential files" on storage.objects for select to authenticated
using(bucket_id='doctor-credentials' and (storage.foldername(name))[1]=(select auth.uid())::text);
drop policy if exists "doctors upload own credential files" on storage.objects;
create policy "doctors upload own credential files" on storage.objects for insert to authenticated
with check(bucket_id='doctor-credentials' and (storage.foldername(name))[1]=(select auth.uid())::text);
drop policy if exists "doctors delete own credential files" on storage.objects;
create policy "doctors delete own credential files" on storage.objects for delete to authenticated
using(bucket_id='doctor-credentials' and (storage.foldername(name))[1]=(select auth.uid())::text);
