-- Uploaded photos can be removed only by a farm owner/admin, and only when
-- the object path resolves to an occurrence they can access.
drop policy if exists agrohub_storage_delete_manager on storage.objects;
create policy agrohub_storage_delete_manager on storage.objects
for delete to authenticated
using (
  bucket_id = 'agrohub-private'
  and private.agrohub_current_role() in ('owner', 'admin')
  and private.agrohub_can_access_occurrence_path(name)
);
