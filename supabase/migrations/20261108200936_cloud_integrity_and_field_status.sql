-- Tighten field geometry at the database boundary: callers cannot bypass client validation.
create or replace function private.agrohub_valid_field_coordinates(target jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  point jsonb;
begin
  if target is null then return false; end if;
  if jsonb_typeof(target) <> 'array' then return false; end if;
  if jsonb_array_length(target) not between 3 and 500 then return false; end if;
  for point in select value from jsonb_array_elements(target) loop
    if jsonb_typeof(point) <> 'array' then return false; end if;
    if jsonb_array_length(point) <> 2 then return false; end if;
    if jsonb_typeof(point -> 0) <> 'number' then return false; end if;
    if jsonb_typeof(point -> 1) <> 'number' then return false; end if;
    if (point ->> 0)::numeric not between -90 and 90 then return false; end if;
    if (point ->> 1)::numeric not between -180 and 180 then return false; end if;
  end loop;
  return true;
end
$$;
revoke all on function private.agrohub_valid_field_coordinates(jsonb) from public, anon;
grant execute on function private.agrohub_valid_field_coordinates(jsonb) to authenticated, service_role;

alter table public.agrohub_fields
  add constraint agrohub_fields_coordinates_valid
  check (private.agrohub_valid_field_coordinates(coordinates));

alter table public.agrohub_occurrences
  add constraint agrohub_occurrences_symptoms_limit
  check (jsonb_array_length(symptoms) <= 20);

create or replace function private.agrohub_recompute_field_summary(target_field_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.agrohub_fields f
  set last_visit_at = (
        select pg_catalog.max(o.captured_at)
        from public.agrohub_occurrences o
        where o.field_id = target_field_id
      ),
      status = case
        when exists (
          select 1 from public.agrohub_occurrences o
          where o.field_id = target_field_id and o.resolved = false and o.severity in ('high', 'critical')
        ) then 'critical'
        when exists (
          select 1 from public.agrohub_occurrences o
          where o.field_id = target_field_id and o.resolved = false
        ) then 'attention'
        when exists (
          select 1 from public.agrohub_occurrences o
          where o.field_id = target_field_id and o.captured_at >= pg_catalog.now() - interval '7 days'
        ) then 'healthy'
        else 'unvisited'
      end
  where f.id = target_field_id;
$$;
revoke all on function private.agrohub_recompute_field_summary(uuid) from public, anon, authenticated;

create or replace function private.agrohub_occurrence_refresh_field_summary()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform private.agrohub_recompute_field_summary(old.field_id);
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if old.field_id is distinct from new.field_id then
      perform private.agrohub_recompute_field_summary(old.field_id);
    end if;
  end if;
  perform private.agrohub_recompute_field_summary(new.field_id);
  return new;
end
$$;
revoke all on function private.agrohub_occurrence_refresh_field_summary() from public, anon, authenticated;

drop trigger if exists agrohub_occurrence_refresh_field_summary on public.agrohub_occurrences;
create trigger agrohub_occurrence_refresh_field_summary
after insert or update of field_id, severity, captured_at, resolved or delete
on public.agrohub_occurrences
for each row execute function private.agrohub_occurrence_refresh_field_summary();
