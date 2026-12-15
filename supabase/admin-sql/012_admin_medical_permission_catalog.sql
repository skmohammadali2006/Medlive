-- Add medical access permission metadata and role assignments.
-- This does not yet require two-person approval for the existing records.view_restricted
-- permission. Enforcement is activated in a separate application cutover.
insert into public.admin_permissions (
  permission_key, module_key, description,
  requires_two_person_approval, requires_fresh_mfa
) values
  ('records.access_request', 'medical_records',
   'Request time-limited access to one exact medical resource', false, true),
  ('records.decrypt_approved', 'medical_records',
   'Read one exact medical resource covered by an active two-person grant', false, true)
on conflict (permission_key) do update set
  module_key = excluded.module_key,
  description = excluded.description,
  requires_two_person_approval = excluded.requires_two_person_approval,
  requires_fresh_mfa = excluded.requires_fresh_mfa;

insert into public.admin_role_permissions (role_key, permission_key)
select role_key, permission_key
from public.admin_roles
cross join (values ('records.access_request'), ('records.decrypt_approved')) as p(permission_key)
where role_key in ('owner_root','clinical_admin')
on conflict do nothing;
