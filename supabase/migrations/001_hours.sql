-- Run ONCE in the SQL editor of the NEW, independent Supabase project.
begin;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'operator')),
  active boolean not null default true
);
create table public.hours_revision (
  id integer primary key check (id = 1),
  revision integer not null default 0 check (revision >= 0)
);
insert into public.hours_revision(id) values (1);

-- Keep the original record/snapshot shape for lossless local-data migration.
-- Indexed generated columns provide relational uniqueness and foreign keys.
create table public.providers (
  id text primary key,
  position integer not null,
  body jsonb not null check (jsonb_typeof(body) = 'object' and body->>'id' = id),
  updated_at timestamptz not null default now()
);
create table public.work_days (
  id text primary key,
  position integer not null,
  body jsonb not null check (jsonb_typeof(body) = 'object' and body->>'id' = id),
  provider_id text generated always as (body->>'providerId') stored not null references public.providers(id),
  work_date text generated always as (body->>'date') stored not null,
  unique(provider_id, work_date),
  check (work_date ~ '^\d{4}-\d{2}-\d{2}$')
);
create table public.settlements (
  id text primary key,
  position integer not null,
  body jsonb not null check (jsonb_typeof(body) = 'object' and body->>'id' = id),
  provider_id text generated always as (body->>'providerId') stored not null references public.providers(id),
  month text generated always as (body->>'month') stored not null,
  half integer generated always as ((body->>'half')::integer) stored not null check (half in (1, 2)),
  unique(provider_id, month, half)
);
create table public.provider_versions (
  id bigint generated always as identity primary key,
  provider_id text not null,
  parameters jsonb not null,
  recorded_at timestamptz not null default now(),
  actor uuid references auth.users(id) on delete set null,
  revision integer not null
);
create table public.hours_audit (
  id bigint generated always as identity primary key,
  actor uuid references auth.users(id) on delete set null,
  action text not null,
  revision integer not null,
  recorded_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.hours_revision enable row level security;
alter table public.providers enable row level security;
alter table public.work_days enable row level security;
alter table public.settlements enable row level security;
alter table public.provider_versions enable row level security;
alter table public.hours_audit enable row level security;

create policy profile_self_read on public.profiles for select to authenticated using (id = auth.uid());
-- Data is served by authenticated server routes; no public table writes or RPCs.
revoke all on public.profiles, public.hours_revision, public.providers, public.work_days,
  public.settlements, public.provider_versions, public.hours_audit from anon, authenticated;
grant select on public.profiles to authenticated;
grant all on public.profiles, public.hours_revision, public.providers, public.work_days,
  public.settlements, public.provider_versions, public.hours_audit to service_role;
grant usage, select on sequence public.provider_versions_id_seq, public.hours_audit_id_seq to service_role;

create function public.hours_snapshot() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'version', 1, 'revision', r.revision,
    'providers', coalesce((select jsonb_agg(body order by position, id) from public.providers), '[]'::jsonb),
    'days', coalesce((select jsonb_agg(body order by position, id) from public.work_days), '[]'::jsonb),
    'settlements', coalesce((select jsonb_agg(body order by position, id) from public.settlements), '[]'::jsonb)
  ) from public.hours_revision r where id = 1;
$$;

create function public.hours_commit(p_revision integer, p_data jsonb, p_actor uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  current_revision integer;
  actor_role text;
  old_data jsonb;
begin
  select revision into current_revision from public.hours_revision where id = 1 for update;
  if current_revision <> p_revision then
    raise exception 'Revision conflict' using errcode = '40001';
  end if;
  select role into actor_role from public.profiles where id = p_actor and active for share;
  if actor_role is null then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_action not in ('provider', 'day', 'deleteDay', 'close', 'pay', 'import') or
    (actor_role <> 'admin' and p_action not in ('day', 'deleteDay')) then
    raise exception 'Action denied' using errcode = '42501';
  end if;
  if (p_data->>'version')::integer is distinct from 1 or
    jsonb_typeof(p_data->'providers') is distinct from 'array' or
    jsonb_typeof(p_data->'days') is distinct from 'array' or
    jsonb_typeof(p_data->'settlements') is distinct from 'array' then
    raise exception 'Invalid snapshot';
  end if;
  old_data := public.hours_snapshot();
  if p_action = 'import' then
    if current_revision <> 0 or old_data->'providers' <> '[]'::jsonb or old_data->'days' <> '[]'::jsonb or
      old_data->'settlements' <> '[]'::jsonb then raise exception 'Import requires an empty database'; end if;
  else
    if p_action <> 'provider' and p_data->'providers' <> old_data->'providers' then
      raise exception 'Personnel cannot change in this operation';
    end if;
    if p_action not in ('close', 'pay') and p_data->'settlements' <> old_data->'settlements' then
      raise exception 'Settlements cannot change in this operation';
    end if;
    if p_action not in ('day', 'deleteDay') and p_data->'days' <> old_data->'days' then
      raise exception 'Attendance cannot change in this operation';
    end if;
    if exists (select 1 from public.providers p where not exists (
      select 1 from jsonb_array_elements(p_data->'providers') n where n->>'id' = p.id
    )) then raise exception 'Personnel deletion is not allowed'; end if;
    -- Closed snapshots are immutable, except for one-way payment confirmation.
    if exists (
      select 1 from public.settlements s
      left join jsonb_array_elements(p_data->'settlements') n on n->>'id' = s.id
      where n is null or (n <> s.body and not (
        p_action = 'pay' and s.body->>'paidAt' is null and n->>'paidAt' is not null
        and n->>'paidBy' = p_actor::text
        and (n - 'paidAt' - 'paidBy') = (s.body - 'paidAt' - 'paidBy')
      ))
    ) then raise exception 'Closed settlement is protected'; end if;
    -- No edit, deletion or new insertion inside an already closed period.
    if exists (
      select 1 from (
        select d.body as previous, n as following from public.work_days d
        full join jsonb_array_elements(p_data->'days') n on n->>'id' = d.id
      ) changes join public.settlements s
      on s.provider_id = coalesce(changes.previous->>'providerId', changes.following->>'providerId')
      where changes.previous is distinct from changes.following and (
        changes.previous->>'date' between s.body->>'from' and s.body->>'to' or
        changes.following->>'date' between s.body->>'from' and s.body->>'to'
      )
    ) then raise exception 'Closed attendance is protected'; end if;
  end if;

  insert into public.provider_versions(provider_id, parameters, actor, revision)
  select n->>'id', n, p_actor, current_revision + 1
  from jsonb_array_elements(p_data->'providers') n
  left join public.providers p on p.id = n->>'id'
  where p.body is distinct from n;

  insert into public.providers(id, position, body)
  select n->>'id', ord::integer, n from jsonb_array_elements(p_data->'providers') with ordinality a(n, ord)
  on conflict(id) do update set body = excluded.body, position = excluded.position, updated_at = now();
  delete from public.work_days d where not exists (
    select 1 from jsonb_array_elements(p_data->'days') n where n->>'id' = d.id
  );
  insert into public.work_days(id, position, body)
  select n->>'id', ord::integer, n from jsonb_array_elements(p_data->'days') with ordinality a(n, ord)
  on conflict(id) do update set body = excluded.body, position = excluded.position;
  insert into public.settlements(id, position, body)
  select n->>'id', ord::integer, n from jsonb_array_elements(p_data->'settlements') with ordinality a(n, ord)
  on conflict(id) do update set body = excluded.body, position = excluded.position;
  update public.hours_revision set revision = current_revision + 1 where id = 1;
  insert into public.hours_audit(actor, action, revision) values (p_actor, p_action, current_revision + 1);
  return public.hours_snapshot();
end;
$$;

revoke all on function public.hours_snapshot() from public, anon, authenticated;
revoke all on function public.hours_commit(integer, jsonb, uuid, text) from public, anon, authenticated;
grant execute on function public.hours_snapshot() to service_role;
grant execute on function public.hours_commit(integer, jsonb, uuid, text) to service_role;
commit;
