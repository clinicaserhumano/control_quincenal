-- Append-only monetary rectifications; original settlements and payments remain untouched.
begin;
create table public.settlement_rectifications (
  id text primary key,
  settlement_id text not null references public.settlements(id),
  body jsonb not null check (jsonb_typeof(body) = 'object' and body->>'id' = id and body->>'settlementId' = settlement_id),
  recorded_at timestamptz not null default now()
);
alter table public.settlement_rectifications enable row level security;
revoke all on public.settlement_rectifications from public, anon, authenticated, service_role;
grant select on public.settlement_rectifications to service_role;
create or replace function public.hours_snapshot() returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'version', 1, 'revision', r.revision,
    'providers', coalesce((select jsonb_agg(body order by position, id) from public.providers), '[]'::jsonb),
    'days', coalesce((select jsonb_agg(body order by position, id) from public.work_days), '[]'::jsonb),
    'settlements', coalesce((select jsonb_agg(body order by position, id) from public.settlements), '[]'::jsonb),
    'rectifications', coalesce((select jsonb_agg(body order by recorded_at, id) from public.settlement_rectifications), '[]'::jsonb)
  ) from public.hours_revision r where id = 1;
$$;
alter function public.hours_commit(integer, jsonb, uuid, text) rename to hours_commit_v3;
revoke all on function public.hours_commit_v3(integer, jsonb, uuid, text) from public, anon, authenticated, service_role;
create function public.hours_commit(p_revision integer, p_data jsonb, p_actor uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  current_revision integer; actor_role text; previous jsonb; entry jsonb;
  amount numeric; items integer;
begin
  if p_action <> 'rectify' then
    -- Other actions cannot smuggle, remove, or rewrite rectifications.
    if coalesce(p_data->'rectifications', '[]'::jsonb) is distinct from
       coalesce((public.hours_snapshot())->'rectifications', '[]'::jsonb) then
      raise exception 'Rectifications are append-only';
    end if;
    return public.hours_commit_v3(p_revision, p_data, p_actor, p_action);
  end if;
  select revision into current_revision from public.hours_revision where id = 1 for update;
  if current_revision <> p_revision then raise exception 'Revision conflict' using errcode = '40001'; end if;
  select role into actor_role from public.profiles where id = p_actor and active for share;
  if actor_role is distinct from 'admin' then raise exception 'Action denied' using errcode = '42501'; end if;
  previous := public.hours_snapshot();
  if (p_data - 'rectifications') is distinct from (previous - 'rectifications') or
    jsonb_typeof(p_data->'rectifications') is distinct from 'array' then raise exception 'Invalid rectification snapshot'; end if;
  if exists (select 1 from public.settlement_rectifications r where not exists (
    select 1 from jsonb_array_elements(p_data->'rectifications') n where n = r.body
  )) then raise exception 'Rectifications are append-only'; end if;
  select count(*), min(n::text)::jsonb into items, entry from jsonb_array_elements(p_data->'rectifications') n
    where not exists (select 1 from public.settlement_rectifications r where r.id = n->>'id');
  if items <> 1 or jsonb_array_length(p_data->'rectifications') <>
    (select count(*) + 1 from public.settlement_rectifications) then raise exception 'Exactly one rectification is required'; end if;
  amount := (entry->>'difference')::numeric;
  if nullif(entry->>'id', '') is null or entry->>'createdBy' is distinct from p_actor::text or
    nullif(btrim(entry->>'reason'), '') is null or nullif(entry->>'createdAt', '') is null or
    amount is null or amount = 0 or abs(amount) > 100000000 or amount <> round(amount, 2) then
    raise exception 'Invalid rectification';
  end if;
  insert into public.settlement_rectifications(id, settlement_id, body)
    values (entry->>'id', entry->>'settlementId', entry);
  update public.hours_revision set revision = current_revision + 1 where id = 1;
  insert into public.hours_audit(actor, action, revision) values (p_actor, 'rectify', current_revision + 1);
  return public.hours_snapshot();
end;
$$;
revoke all on function public.hours_commit(integer, jsonb, uuid, text) from public, anon, authenticated;
grant execute on function public.hours_commit(integer, jsonb, uuid, text) to service_role;
commit;
