-- Preview schema for Supabase. No SQLite files or user data are read by this migration.
-- Tables are created empty; seed/import must be a separate, explicit operation.

create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated, service_role;


create table if not exists public.agrohub_farms (
  id uuid primary key,
  name text not null check (length(trim(name)) between 1 and 180),
  region text,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table if not exists public.agrohub_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 160),
  farm_id uuid references public.agrohub_farms(id) on delete restrict,
  role text not null default 'user' check (role in ('owner', 'admin', 'user')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create unique index if not exists agrohub_one_owner_per_farm_idx
  on public.agrohub_profiles(farm_id) where role = 'owner';
create index if not exists agrohub_profiles_farm_idx on public.agrohub_profiles(farm_id);
create index if not exists agrohub_farms_created_by_idx on public.agrohub_farms(created_by);

create table if not exists public.agrohub_fields (
  id uuid primary key,
  farm_id uuid not null references public.agrohub_farms(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 160),
  area_hectares double precision not null check (area_hectares > 0 and area_hectares <= 1000000),
  crop text not null check (length(trim(crop)) between 1 and 100),
  coordinates jsonb not null check (jsonb_typeof(coordinates) = 'array'),
  status text not null default 'unvisited' check (status in ('healthy', 'attention', 'critical', 'unvisited')),
  last_visit_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists agrohub_fields_farm_idx on public.agrohub_fields(farm_id);

create table if not exists public.agrohub_assignments (
  id uuid primary key,
  user_id uuid not null references public.agrohub_profiles(id) on delete cascade,
  field_id uuid not null references public.agrohub_fields(id) on delete cascade,
  assigned_by uuid not null references public.agrohub_profiles(id) on delete restrict,
  assigned_at timestamptz not null default now(),
  unique (user_id, field_id)
);
create index if not exists agrohub_assignments_user_idx on public.agrohub_assignments(user_id);
create index if not exists agrohub_assignments_field_idx on public.agrohub_assignments(field_id);

create table if not exists public.agrohub_occurrences (
  id uuid primary key,
  farm_id uuid not null references public.agrohub_farms(id) on delete cascade,
  field_id uuid not null references public.agrohub_fields(id) on delete cascade,
  user_id uuid not null references public.agrohub_profiles(id) on delete restrict,
  severity text not null check (severity in ('low', 'medium', 'high', 'critical')),
  phenology text not null,
  symptoms jsonb not null default '[]'::jsonb check (jsonb_typeof(symptoms) = 'array'),
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  notes text,
  captured_at timestamptz not null,
  resolved boolean not null default false,
  created_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  check ((latitude is null) = (longitude is null))
);
create index if not exists agrohub_occurrences_farm_idx on public.agrohub_occurrences(farm_id);
create index if not exists agrohub_occurrences_field_idx on public.agrohub_occurrences(field_id);
create index if not exists agrohub_occurrences_created_idx on public.agrohub_occurrences(created_at);

create table if not exists public.agrohub_photos (
  id text primary key,
  occurrence_id uuid not null references public.agrohub_occurrences(id) on delete cascade,
  object_key text not null unique,
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  byte_size integer check (byte_size is null or byte_size between 1 and 716800),
  mime_type text check (mime_type is null or mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  uploaded_by uuid references public.agrohub_profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists agrohub_photos_occurrence_idx on public.agrohub_photos(occurrence_id);

create table if not exists public.agrohub_references (
  id uuid primary key,
  user_id uuid not null references public.agrohub_profiles(id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 180),
  scientific_name text,
  culture text not null,
  description text not null,
  object_key text,
  created_at timestamptz not null default now()
);
create index if not exists agrohub_references_user_idx on public.agrohub_references(user_id);

create table if not exists public.agrohub_treatments (
  id uuid primary key,
  farm_id uuid not null references public.agrohub_farms(id) on delete cascade,
  occurrence_id uuid references public.agrohub_occurrences(id) on delete set null,
  field_id uuid not null references public.agrohub_fields(id) on delete cascade,
  product text not null,
  dose_per_hectare double precision not null check (dose_per_hectare > 0),
  volume_spray double precision not null check (volume_spray > 0),
  deadline timestamptz,
  status text not null default 'planned' check (status in ('planned', 'executed')),
  planned_by uuid not null references public.agrohub_profiles(id) on delete restrict,
  executed_by uuid references public.agrohub_profiles(id) on delete set null,
  executed_at timestamptz,
  weather text,
  quantity_used double precision check (quantity_used is null or quantity_used > 0),
  created_at timestamptz not null default now(),
  check ((status = 'planned' and executed_at is null) or (status = 'executed' and executed_at is not null))
);
create index if not exists agrohub_treatments_farm_idx on public.agrohub_treatments(farm_id);
create index if not exists agrohub_treatments_field_idx on public.agrohub_treatments(field_id);

create table if not exists public.agrohub_audit (
  id uuid primary key,
  farm_id uuid not null references public.agrohub_farms(id) on delete cascade,
  user_id uuid not null references public.agrohub_profiles(id) on delete restrict,
  entity_type text not null,
  entity_id text not null,
  action text not null,
  details jsonb,
  occurred_at timestamptz not null default now()
);
create index if not exists agrohub_audit_farm_idx on public.agrohub_audit(farm_id);
create index if not exists agrohub_audit_entity_idx on public.agrohub_audit(entity_type, entity_id);

-- Extensible history tables; empty on initial migration because SQLite has no such rows.
create table if not exists public.agrohub_ai_analyses (
  id uuid primary key default gen_random_uuid(),
  farm_id uuid not null references public.agrohub_farms(id) on delete cascade,
  field_id uuid not null references public.agrohub_fields(id) on delete cascade,
  occurrence_id uuid references public.agrohub_occurrences(id) on delete set null,
  user_id uuid not null references public.agrohub_profiles(id) on delete restrict,
  provider text not null check (provider in ('onnx_local', 'cloudflare_workers_ai', 'manual')),
  model text not null,
  model_version text not null,
  result jsonb not null,
  correction text,
  corrected_by uuid references public.agrohub_profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists agrohub_ai_analyses_field_idx on public.agrohub_ai_analyses(field_id, created_at desc);

create table if not exists public.agrohub_ai_analysis_photos (
  analysis_id uuid not null references public.agrohub_ai_analyses(id) on delete cascade,
  photo_id text not null references public.agrohub_photos(id) on delete restrict,
  primary key (analysis_id, photo_id)
);

create table if not exists public.agrohub_assistant_conversations (
  id uuid primary key,
  farm_id uuid not null references public.agrohub_farms(id) on delete cascade,
  field_id uuid references public.agrohub_fields(id) on delete set null,
  user_id uuid not null references public.agrohub_profiles(id) on delete cascade,
  title text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists agrohub_assistant_conversations_user_idx on public.agrohub_assistant_conversations(user_id, updated_at desc);

create table if not exists public.agrohub_assistant_messages (
  id uuid primary key,
  conversation_id uuid not null references public.agrohub_assistant_conversations(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  provider text,
  model text,
  model_version text,
  sources jsonb not null default '[]'::jsonb check (jsonb_typeof(sources) = 'array'),
  created_at timestamptz not null default now()
);
create index if not exists agrohub_assistant_messages_conversation_idx on public.agrohub_assistant_messages(conversation_id, created_at);

create table if not exists public.agrohub_knowledge_sources (
  id uuid primary key,
  title text not null,
  organization text not null,
  source_url text not null,
  license text not null,
  published_at timestamptz,
  reviewed_at timestamptz not null default now(),
  active boolean not null default false
);

create table if not exists public.agrohub_knowledge_chunks (
  id uuid primary key,
  source_id uuid not null references public.agrohub_knowledge_sources(id) on delete cascade,
  culture text,
  region text,
  content text not null,
  search_vector tsvector generated always as (to_tsvector('portuguese', content)) stored,
  created_at timestamptz not null default now()
);
create index if not exists agrohub_knowledge_chunks_search_idx on public.agrohub_knowledge_chunks using gin(search_vector);
create index if not exists agrohub_knowledge_chunks_source_idx on public.agrohub_knowledge_chunks(source_id);

-- Supabase Auth creates a minimal unprivileged profile; metadata never sets roles or farm access.
create or replace function private.agrohub_handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.agrohub_profiles (id, name, role, active)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'name'), ''), nullif(split_part(coalesce(new.email, ''), '@', 1), ''), 'Usuário'),
    'user', true
  )
  on conflict (id) do nothing;
  return new;
end
$$;
revoke all on function private.agrohub_handle_new_auth_user() from public, anon, authenticated;

drop trigger if exists agrohub_auth_user_created on auth.users;
create trigger agrohub_auth_user_created after insert on auth.users
  for each row execute function private.agrohub_handle_new_auth_user();

-- The first authenticated account may claim owner exactly once; client-supplied identity is ignored.
create or replace function private.agrohub_bootstrap_owner_impl(requested_name text, requested_farm_name text)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  caller_id uuid := (select auth.uid());
  new_farm_id uuid := extensions.gen_random_uuid();
begin
  if caller_id is null then raise exception 'Authentication required'; end if;
  if length(trim(coalesce(requested_name, ''))) not between 2 and 160 then raise exception 'Invalid profile name'; end if;
  if length(trim(coalesce(requested_farm_name, ''))) not between 1 and 180 then raise exception 'Invalid farm name'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('agrohub-owner-bootstrap', 0));
  if exists (select 1 from public.agrohub_profiles p where p.role = 'owner' and p.active = true) then
    raise exception 'Owner already registered';
  end if;
  if not exists (select 1 from public.agrohub_profiles p where p.id = caller_id and p.active = true and p.farm_id is null) then
    raise exception 'Profile unavailable for owner bootstrap';
  end if;

  insert into public.agrohub_farms (id, name, created_by)
  values (new_farm_id, trim(requested_farm_name), caller_id);
  update public.agrohub_profiles
  set name = trim(requested_name), farm_id = new_farm_id, role = 'owner'
  where id = caller_id and active = true and farm_id is null;
  if not found then raise exception 'Owner bootstrap conflict'; end if;
  return new_farm_id;
end
$$;
revoke all on function private.agrohub_bootstrap_owner_impl(text, text) from public, anon;
grant execute on function private.agrohub_bootstrap_owner_impl(text, text) to authenticated;

-- Public RPC wrapper is SECURITY INVOKER; privileged work stays in the private helper.
create or replace function public.agrohub_bootstrap_owner(requested_name text, requested_farm_name text)
returns uuid language sql security invoker set search_path = ''
as $$ select private.agrohub_bootstrap_owner_impl(requested_name, requested_farm_name) $$;
revoke all on function public.agrohub_bootstrap_owner(text, text) from public, anon;
grant execute on function public.agrohub_bootstrap_owner(text, text) to authenticated;

-- Safe helper functions: no caller-controlled identity/role/farm claims are trusted.
create or replace function private.agrohub_current_farm_id()
returns uuid language sql stable security definer set search_path = ''
as $$
  select p.farm_id from public.agrohub_profiles p
  where p.id = (select auth.uid()) and p.active = true
$$;

create or replace function private.agrohub_current_role()
returns text language sql stable security definer set search_path = ''
as $$
  select p.role from public.agrohub_profiles p
  where p.id = (select auth.uid()) and p.active = true
$$;

create or replace function private.agrohub_can_access_field(target_field uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.agrohub_fields f
    join public.agrohub_profiles p on p.id = (select auth.uid()) and p.active = true
    where f.id = target_field and f.farm_id = p.farm_id
      and (p.role in ('owner', 'admin') or exists (
        select 1 from public.agrohub_assignments a where a.user_id = p.id and a.field_id = f.id
      ))
  )
$$;

create or replace function private.agrohub_can_access_occurrence(target_occurrence uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.agrohub_occurrences o
    where o.id = target_occurrence and private.agrohub_can_access_field(o.field_id)
  )
$$;

create or replace function private.agrohub_can_access_occurrence_path(target_path text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select case
    when target_path !~ '^occurrences/[0-9a-fA-F-]{36}/[^/]+$' then false
    else exists (
      select 1 from public.agrohub_occurrences o
      where o.id::text = split_part(target_path, '/', 2)
        and private.agrohub_can_access_field(o.field_id)
    )
  end
$$;

revoke all on function private.agrohub_current_farm_id() from public, anon;
revoke all on function private.agrohub_current_role() from public, anon;
revoke all on function private.agrohub_can_access_field(uuid) from public, anon;
revoke all on function private.agrohub_can_access_occurrence(uuid) from public, anon;
revoke all on function private.agrohub_can_access_occurrence_path(text) from public, anon;
grant execute on function private.agrohub_current_farm_id() to authenticated;
grant execute on function private.agrohub_current_role() to authenticated;
grant execute on function private.agrohub_can_access_field(uuid) to authenticated;
grant execute on function private.agrohub_can_access_occurrence(uuid) to authenticated;
grant execute on function private.agrohub_can_access_occurrence_path(text) to authenticated;

alter table public.agrohub_farms enable row level security;
alter table public.agrohub_profiles enable row level security;
alter table public.agrohub_fields enable row level security;
alter table public.agrohub_assignments enable row level security;
alter table public.agrohub_occurrences enable row level security;
alter table public.agrohub_photos enable row level security;
alter table public.agrohub_references enable row level security;
alter table public.agrohub_treatments enable row level security;
alter table public.agrohub_audit enable row level security;
alter table public.agrohub_ai_analyses enable row level security;
alter table public.agrohub_ai_analysis_photos enable row level security;
alter table public.agrohub_assistant_conversations enable row level security;
alter table public.agrohub_assistant_messages enable row level security;
alter table public.agrohub_knowledge_sources enable row level security;
alter table public.agrohub_knowledge_chunks enable row level security;

drop policy if exists agrohub_farms_read on public.agrohub_farms;
create policy agrohub_farms_read on public.agrohub_farms for select to authenticated
  using (id = private.agrohub_current_farm_id());

drop policy if exists agrohub_profiles_read on public.agrohub_profiles;
create policy agrohub_profiles_read on public.agrohub_profiles for select to authenticated
  using (id = (select auth.uid()) or (farm_id = private.agrohub_current_farm_id() and private.agrohub_current_role() in ('owner', 'admin')));
revoke insert, update, delete on public.agrohub_profiles from anon, authenticated;
grant select on public.agrohub_profiles to authenticated;

drop policy if exists agrohub_fields_read on public.agrohub_fields;
create policy agrohub_fields_read on public.agrohub_fields for select to authenticated
  using (private.agrohub_can_access_field(id));
drop policy if exists agrohub_fields_manager_insert on public.agrohub_fields;
create policy agrohub_fields_manager_insert on public.agrohub_fields for insert to authenticated
  with check (farm_id = private.agrohub_current_farm_id() and private.agrohub_current_role() in ('owner', 'admin'));
drop policy if exists agrohub_fields_manager_update on public.agrohub_fields;
create policy agrohub_fields_manager_update on public.agrohub_fields for update to authenticated
  using (farm_id = private.agrohub_current_farm_id() and private.agrohub_current_role() in ('owner', 'admin'))
  with check (farm_id = private.agrohub_current_farm_id() and private.agrohub_current_role() in ('owner', 'admin'));
drop policy if exists agrohub_fields_owner_delete on public.agrohub_fields;
create policy agrohub_fields_owner_delete on public.agrohub_fields for delete to authenticated
  using (farm_id = private.agrohub_current_farm_id() and private.agrohub_current_role() = 'owner');

drop policy if exists agrohub_assignments_read on public.agrohub_assignments;
create policy agrohub_assignments_read on public.agrohub_assignments for select to authenticated
  using (exists (select 1 from public.agrohub_fields f where f.id = field_id and f.farm_id = private.agrohub_current_farm_id())
    and (user_id = (select auth.uid()) or private.agrohub_current_role() in ('owner', 'admin')));
drop policy if exists agrohub_assignments_manager_insert on public.agrohub_assignments;
create policy agrohub_assignments_manager_insert on public.agrohub_assignments for insert to authenticated
  with check (private.agrohub_current_role() in ('owner', 'admin') and assigned_by = (select auth.uid())
    and private.agrohub_can_access_field(field_id)
    and exists (select 1 from public.agrohub_profiles p where p.id = user_id
      and p.farm_id = private.agrohub_current_farm_id() and p.role = 'user' and p.active = true));
drop policy if exists agrohub_assignments_manager_delete on public.agrohub_assignments;
create policy agrohub_assignments_manager_delete on public.agrohub_assignments for delete to authenticated
  using (private.agrohub_current_role() in ('owner', 'admin') and private.agrohub_can_access_field(field_id));

drop policy if exists agrohub_occurrences_read on public.agrohub_occurrences;
create policy agrohub_occurrences_read on public.agrohub_occurrences for select to authenticated
  using (farm_id = private.agrohub_current_farm_id() and private.agrohub_can_access_field(field_id));
drop policy if exists agrohub_occurrences_insert on public.agrohub_occurrences;
create policy agrohub_occurrences_insert on public.agrohub_occurrences for insert to authenticated
  with check (farm_id = private.agrohub_current_farm_id() and user_id = (select auth.uid()) and private.agrohub_can_access_field(field_id));
drop policy if exists agrohub_occurrences_manager_update on public.agrohub_occurrences;
create policy agrohub_occurrences_manager_update on public.agrohub_occurrences for update to authenticated
  using (farm_id = private.agrohub_current_farm_id() and private.agrohub_current_role() in ('owner', 'admin') and private.agrohub_can_access_field(field_id))
  with check (farm_id = private.agrohub_current_farm_id() and private.agrohub_current_role() in ('owner', 'admin') and private.agrohub_can_access_field(field_id));

drop policy if exists agrohub_photos_read on public.agrohub_photos;
create policy agrohub_photos_read on public.agrohub_photos for select to authenticated
  using (private.agrohub_can_access_occurrence(occurrence_id));
drop policy if exists agrohub_photos_insert on public.agrohub_photos;
create policy agrohub_photos_insert on public.agrohub_photos for insert to authenticated
  with check (uploaded_by = (select auth.uid()) and private.agrohub_can_access_occurrence(occurrence_id)
    and object_key ~ ('^occurrences/' || occurrence_id::text || '/[^/]+$'));

drop policy if exists agrohub_references_read on public.agrohub_references;
create policy agrohub_references_read on public.agrohub_references for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists agrohub_references_insert on public.agrohub_references;
create policy agrohub_references_insert on public.agrohub_references for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists agrohub_references_owner_update on public.agrohub_references;
create policy agrohub_references_owner_update on public.agrohub_references for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists agrohub_references_owner_delete on public.agrohub_references;
create policy agrohub_references_owner_delete on public.agrohub_references for delete to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists agrohub_treatments_read on public.agrohub_treatments;
create policy agrohub_treatments_read on public.agrohub_treatments for select to authenticated
  using (farm_id = private.agrohub_current_farm_id() and private.agrohub_can_access_field(field_id));
drop policy if exists agrohub_treatments_manager_insert on public.agrohub_treatments;
create policy agrohub_treatments_manager_insert on public.agrohub_treatments for insert to authenticated
  with check (farm_id = private.agrohub_current_farm_id() and planned_by = (select auth.uid())
    and private.agrohub_current_role() in ('owner', 'admin') and private.agrohub_can_access_field(field_id));
drop policy if exists agrohub_treatments_execution_update on public.agrohub_treatments;
create policy agrohub_treatments_execution_update on public.agrohub_treatments for update to authenticated
  using (status = 'planned' and farm_id = private.agrohub_current_farm_id() and private.agrohub_can_access_field(field_id)
    and (private.agrohub_current_role() = 'owner' or (private.agrohub_current_role() = 'user' and exists (
      select 1 from public.agrohub_assignments a where a.user_id = (select auth.uid()) and a.field_id = agrohub_treatments.field_id
    ))))
  with check (farm_id = private.agrohub_current_farm_id() and private.agrohub_can_access_field(field_id)
    and status = 'executed' and executed_at is not null
    and (private.agrohub_current_role() = 'owner' or (private.agrohub_current_role() = 'user' and exists (
      select 1 from public.agrohub_assignments a where a.user_id = (select auth.uid()) and a.field_id = agrohub_treatments.field_id
    ))) and executed_by = (select auth.uid()));

drop policy if exists agrohub_audit_manager_read on public.agrohub_audit;
create policy agrohub_audit_manager_read on public.agrohub_audit for select to authenticated
  using (farm_id = private.agrohub_current_farm_id() and private.agrohub_current_role() in ('owner', 'admin'));

drop policy if exists agrohub_ai_analyses_read on public.agrohub_ai_analyses;
create policy agrohub_ai_analyses_read on public.agrohub_ai_analyses for select to authenticated
  using (farm_id = private.agrohub_current_farm_id() and private.agrohub_can_access_field(field_id));
drop policy if exists agrohub_ai_analyses_insert on public.agrohub_ai_analyses;
create policy agrohub_ai_analyses_insert on public.agrohub_ai_analyses for insert to authenticated
  with check (farm_id = private.agrohub_current_farm_id() and user_id = (select auth.uid()) and provider = 'onnx_local' and private.agrohub_can_access_field(field_id));
drop policy if exists agrohub_ai_analyses_correct on public.agrohub_ai_analyses;
create policy agrohub_ai_analyses_correct on public.agrohub_ai_analyses for update to authenticated
  using (farm_id = private.agrohub_current_farm_id() and private.agrohub_can_access_field(field_id))
  with check (farm_id = private.agrohub_current_farm_id() and private.agrohub_can_access_field(field_id)
    and (corrected_by is null or corrected_by = (select auth.uid())));

drop policy if exists agrohub_ai_analysis_photos_read on public.agrohub_ai_analysis_photos;
create policy agrohub_ai_analysis_photos_read on public.agrohub_ai_analysis_photos for select to authenticated
  using (exists (select 1 from public.agrohub_ai_analyses x where x.id = analysis_id));
drop policy if exists agrohub_ai_analysis_photos_insert on public.agrohub_ai_analysis_photos;
create policy agrohub_ai_analysis_photos_insert on public.agrohub_ai_analysis_photos for insert to authenticated
  with check (exists (select 1 from public.agrohub_ai_analyses x where x.id = analysis_id)
    and exists (select 1 from public.agrohub_photos p where p.id = photo_id));

drop policy if exists agrohub_conversations_read on public.agrohub_assistant_conversations;
create policy agrohub_conversations_read on public.agrohub_assistant_conversations for select to authenticated
  using (user_id = (select auth.uid()) and farm_id = private.agrohub_current_farm_id()
    and (field_id is null or private.agrohub_can_access_field(field_id)));
drop policy if exists agrohub_conversations_insert on public.agrohub_assistant_conversations;
create policy agrohub_conversations_insert on public.agrohub_assistant_conversations for insert to authenticated
  with check (user_id = (select auth.uid()) and farm_id = private.agrohub_current_farm_id()
    and (field_id is null or private.agrohub_can_access_field(field_id)));
drop policy if exists agrohub_conversations_update on public.agrohub_assistant_conversations;
create policy agrohub_conversations_update on public.agrohub_assistant_conversations for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and farm_id = private.agrohub_current_farm_id()
    and (field_id is null or private.agrohub_can_access_field(field_id)));

drop policy if exists agrohub_messages_read on public.agrohub_assistant_messages;
create policy agrohub_messages_read on public.agrohub_assistant_messages for select to authenticated
  using (exists (select 1 from public.agrohub_assistant_conversations c where c.id = conversation_id and c.user_id = (select auth.uid())));
drop policy if exists agrohub_messages_insert on public.agrohub_assistant_messages;
create policy agrohub_messages_insert on public.agrohub_assistant_messages for insert to authenticated
  with check (role = 'user' and exists (select 1 from public.agrohub_assistant_conversations c where c.id = conversation_id and c.user_id = (select auth.uid())));

drop policy if exists agrohub_sources_read on public.agrohub_knowledge_sources;
create policy agrohub_sources_read on public.agrohub_knowledge_sources for select to authenticated using (active = true);
drop policy if exists agrohub_chunks_read on public.agrohub_knowledge_chunks;
create policy agrohub_chunks_read on public.agrohub_knowledge_chunks for select to authenticated
  using (exists (select 1 from public.agrohub_knowledge_sources s where s.id = source_id and s.active = true));

grant select on public.agrohub_farms to authenticated;
grant select, insert, update, delete on public.agrohub_fields to authenticated;
grant select, insert, delete on public.agrohub_assignments to authenticated;
grant select, insert, update on public.agrohub_occurrences to authenticated;
grant select, insert on public.agrohub_photos to authenticated;
grant select, insert, update, delete on public.agrohub_references to authenticated;
grant select, insert on public.agrohub_treatments to authenticated;
grant update (status, executed_by, executed_at, weather, quantity_used) on public.agrohub_treatments to authenticated;
grant select on public.agrohub_audit to authenticated;
grant select, insert on public.agrohub_ai_analyses to authenticated;
grant update (correction, corrected_by) on public.agrohub_ai_analyses to authenticated;
grant select, insert on public.agrohub_ai_analysis_photos to authenticated;
grant select, insert on public.agrohub_assistant_conversations to authenticated;
grant update (title, updated_at) on public.agrohub_assistant_conversations to authenticated;
grant select, insert on public.agrohub_assistant_messages to authenticated;
grant select on public.agrohub_knowledge_sources, public.agrohub_knowledge_chunks to authenticated;

-- Bucket stays private. Object paths preserve the existing occurrence/<UUID>/<file> layout.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('agrohub-private', 'agrohub-private', false, 716800, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists agrohub_storage_read on storage.objects;
create policy agrohub_storage_read on storage.objects for select to authenticated
  using (bucket_id = 'agrohub-private' and private.agrohub_can_access_occurrence_path(name));
drop policy if exists agrohub_storage_insert on storage.objects;
create policy agrohub_storage_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'agrohub-private' and private.agrohub_can_access_occurrence_path(name));
