-- Enforce the consultation state machine even if a client bypasses the app UI.
create or replace function public.enforce_consultation_status_transition()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  if v_role <> 'service_role' and auth.uid() is distinct from old.doctor_id then
    raise exception 'Only the assigned doctor can change consultation status';
  end if;

  if old.status = 'offered' and new.status in ('accepted','declined') then
    if new.status = 'accepted' and not exists (
      select 1 from public.doctor_profiles p
      where p.id = old.doctor_id and p.verification_status = 'verified'
    ) then
      raise exception 'A verified doctor is required to accept a request';
    end if;
    return new;
  end if;

  if old.status = 'accepted' and new.status = 'in_progress' then
    return new;
  end if;

  if old.status = 'in_progress' and new.status = 'completed' then
    return new;
  end if;

  raise exception 'Invalid consultation status transition: % -> %', old.status, new.status;
end;
$$;

drop trigger if exists enforce_consultation_status_transition on public.consultation_requests;
create trigger enforce_consultation_status_transition
before update of status on public.consultation_requests
for each row execute function public.enforce_consultation_status_transition();

notify pgrst, 'reload schema';
