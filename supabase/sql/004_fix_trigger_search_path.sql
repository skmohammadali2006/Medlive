create or replace function public.stamp_consultation_status()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status = 'accepted' and old.status is distinct from new.status then
    new.accepted_at := coalesce(new.accepted_at, now());
  end if;
  if new.status = 'completed' and old.status is distinct from new.status then
    new.completed_at := coalesce(new.completed_at, now());
  end if;
  return new;
end;
$$;
