-- Synthetic, transaction-only smoke test. Run as a database owner against an empty Preview.
-- The final ROLLBACK removes all users, farms, fields, assignments, and attempted objects.
begin;

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values
  ('11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'rls-owner@example.invalid', '', now(), now(), now(), '{}', '{}'),
  ('22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'rls-user@example.invalid', '', now(), now(), now(), '{}', '{}'),
  ('33333333-3333-4333-8333-333333333333', 'authenticated', 'authenticated', 'rls-other@example.invalid', '', now(), now(), now(), '{}', '{}');

insert into public.agrohub_farms (id, name, created_by) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'RLS test farm', '11111111-1111-4111-8111-111111111111'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'RLS other farm', '33333333-3333-4333-8333-333333333333');

update public.agrohub_profiles set name = 'RLS owner', farm_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role = 'owner'
where id = '11111111-1111-4111-8111-111111111111';
update public.agrohub_profiles set name = 'RLS user', farm_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
where id = '22222222-2222-4222-8222-222222222222';
update public.agrohub_profiles set name = 'RLS other', farm_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', role = 'owner'
where id = '33333333-3333-4333-8333-333333333333';

insert into public.agrohub_fields (id, farm_id, name, area_hectares, crop, coordinates) values
  ('c1111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Assigned', 1, 'soybean', '[[0,0],[0,1],[1,0]]'),
  ('c2222222-2222-4222-8222-222222222222', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Unassigned', 1, 'soybean', '[[0,0],[0,1],[1,0]]'),
  ('c3333333-3333-4333-8333-333333333333', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Other farm', 1, 'soybean', '[[0,0],[0,1],[1,0]]');
insert into public.agrohub_assignments (id, user_id, field_id, assigned_by) values
  ('d1111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 'c1111111-1111-4111-8111-111111111111', '11111111-1111-4111-8111-111111111111');
insert into public.agrohub_occurrences (id, farm_id, field_id, user_id, severity, phenology, captured_at) values
  ('e1111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'c2222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 'low', 'V4', now());
do $$ begin
  if private.agrohub_valid_field_coordinates('[]'::jsonb) then raise exception 'empty field geometry accepted'; end if;
  if private.agrohub_valid_field_coordinates('[[91,0],[0,1],[1,0]]'::jsonb) then raise exception 'latitude outside range accepted'; end if;
  if not private.agrohub_valid_field_coordinates('[[0,0],[0,1],[1,0]]'::jsonb) then raise exception 'valid field geometry rejected'; end if;
  if (select status from public.agrohub_fields where id = 'c2222222-2222-4222-8222-222222222222') <> 'attention' then
    raise exception 'occurrence insert did not update field status';
  end if;
end $$;
do $$ begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'agrohub_storage_delete_manager' and cmd = 'DELETE'
      and qual ilike '%agrohub_current_role%' and qual ilike '%agrohub_can_access_occurrence_path%'
  ) then raise exception 'manager-only Storage deletion policy is missing'; end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
do $$ declare visible integer; begin
  select count(*) into visible from public.agrohub_fields;
  if visible <> 2 then raise exception 'owner should see exactly two fields'; end if;
end $$;
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
do $$ declare visible integer; changed integer; begin
  select count(*) into visible from public.agrohub_fields;
  if visible <> 1 then raise exception 'assigned user should see only the assigned field'; end if;

  insert into public.agrohub_occurrences (id, farm_id, field_id, user_id, severity, phenology, captured_at)
  values ('e3333333-3333-4333-8333-333333333333', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'c1111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 'critical', 'V5', now());
  if (select status from public.agrohub_fields where id = 'c1111111-1111-4111-8111-111111111111') <> 'critical' then
    raise exception 'assigned occurrence did not update field summary';
  end if;

  update public.agrohub_fields set name = 'Unauthorized edit' where id = 'c1111111-1111-4111-8111-111111111111';
  get diagnostics changed = row_count;
  if changed <> 0 then raise exception 'assigned user updated a field'; end if;

  begin
    insert into public.agrohub_occurrences (id, farm_id, field_id, user_id, severity, phenology, captured_at)
    values ('e2222222-2222-4222-8222-222222222222', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'c2222222-2222-4222-8222-222222222222', '22222222-2222-4222-8222-222222222222', 'low', 'V4', now());
    raise exception 'unassigned user inserted occurrence';
  exception when insufficient_privilege then null;
  end;

  if has_table_privilege(current_user, 'public.agrohub_profiles', 'UPDATE') then
    raise exception 'authenticated role can update profiles directly';
  end if;

  begin
    insert into storage.objects (bucket_id, name, owner_id, metadata)
    values ('agrohub-private', 'occurrences/c2222222-2222-4222-8222-222222222222/test.jpg', '22222222-2222-4222-8222-222222222222', '{"mimetype":"image/jpeg"}');
    raise exception 'unassigned user uploaded a Storage object';
  exception when insufficient_privilege then null;
  end;
end $$;

select set_config('request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true);
do $$ declare visible integer; begin
  select count(*) into visible from public.agrohub_fields;
  if visible <> 1 then raise exception 'other-farm owner should see only its own field'; end if;
end $$;

reset role;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$ declare visible integer; begin
  select count(*) into visible from public.agrohub_fields;
  if visible <> 0 then raise exception 'anonymous role can read farm fields'; end if;
end $$;

select 'rls_smoke_passed' as result;
rollback;
