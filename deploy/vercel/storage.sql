-- Apply after the LeadForge migrations and role setup on the dedicated Supabase project.
drop policy if exists leadforge_reserved_upload on storage.objects;
create policy leadforge_reserved_upload on storage.objects for insert to authenticated
  with check (bucket_id='leadforge-knowledge' and leadforge.can_upload_knowledge(name));
