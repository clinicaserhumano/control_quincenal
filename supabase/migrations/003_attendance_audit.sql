-- Distinguish attendance entry from administrator decisions without rewriting data.
begin;
create table public.attendance_decision_audit (
  id bigint generated always as identity primary key,
  revision integer not null,
  actor uuid not null references auth.users(id),
  action text not null check (action in ('day', 'deleteDay', 'classify', 'authorize')),
  day_id text not null,
  previous jsonb,
  following jsonb,
  recorded_at timestamptz not null default now()
);
alter table public.attendance_decision_audit enable row level security;
revoke all on public.attendance_decision_audit from public, anon, authenticated;
grant select on public.attendance_decision_audit to service_role;

alter function public.hours_commit(integer, jsonb, uuid, text) rename to hours_commit_v1;
revoke all on function public.hours_commit_v1(integer, jsonb, uuid, text) from public, anon, authenticated, service_role;

create function public.hours_commit(p_revision integer, p_data jsonb, p_actor uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor_role text;
  current_revision integer;
  change_row record;
  changes integer := 0;
  decision jsonb;
  result jsonb;
begin
  select revision into current_revision from public.hours_revision where id = 1 for update;
  if current_revision <> p_revision then raise exception 'Revision conflict' using errcode = '40001'; end if;
  select role into actor_role from public.profiles where id = p_actor and active for share;
  if actor_role is null then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_action in ('classify', 'authorize') and actor_role <> 'admin' then
    raise exception 'Action denied' using errcode = '42501';
  end if;
  if p_action in ('day', 'deleteDay', 'classify', 'authorize') then
    if jsonb_typeof(p_data->'days') is distinct from 'array' then raise exception 'Invalid attendance'; end if;
    for change_row in
      select d.body as previous, n as following
      from public.work_days d
      full join jsonb_array_elements(p_data->'days') n on n->>'id' = d.id
      where d.body is distinct from n
    loop
      changes := changes + 1;
      if p_action in ('day', 'deleteDay') then
        if change_row.previous->'resolution' is distinct from change_row.following->'resolution' or
           change_row.previous->'extraResolution' is distinct from change_row.following->'extraResolution' or
           change_row.previous->'decisionHistory' is distinct from change_row.following->'decisionHistory' or
           coalesce(change_row.following->>'status', '') in ('leave', 'absence', 'holiday', 'partial') then
          raise exception 'Administrative decision requires authorization' using errcode = '42501';
        end if;
      elsif p_action = 'authorize' then
        if change_row.previous is null or change_row.following is null or
           (change_row.previous - 'extraResolution' - 'decisionHistory') <> (change_row.following - 'extraResolution' - 'decisionHistory') then
          raise exception 'Invalid authorization change';
        end if;
        decision := change_row.following->'extraResolution';
        if jsonb_typeof(decision->'approved') is distinct from 'boolean' or
           decision->>'actor' is distinct from p_actor::text or
           nullif(btrim(decision->>'reason'), '') is null or
           nullif(decision->>'at', '') is null or
           coalesce((decision->>'minutes')::integer, 0) <= 0 or
           (decision->>'minutes')::integer is distinct from
             (extract(epoch from ((change_row.following->>'end')::time - (change_row.following->>'start')::time)) / 60)::integer
             - (change_row.following->>'lunch')::integer - (change_row.following->>'regularMinutes')::integer then
          raise exception 'Invalid authorization';
        end if;
      else
        if change_row.following is null or
           (change_row.previous is not null and
             (change_row.previous - 'status' - 'resolution' - 'decisionHistory') <> (change_row.following - 'status' - 'resolution' - 'decisionHistory')) or
           (change_row.previous is null and (
             change_row.following->>'status' not in ('leave', 'absence', 'holiday') or
             coalesce(change_row.following->>'start', '') <> '' or coalesce(change_row.following->>'end', '') <> '' or
             coalesce((change_row.following->>'regularMinutes')::integer, -1) <> 0 or
             change_row.following ? 'extraResolution')) or
           change_row.following->>'status' not in ('partial', 'leave', 'absence', 'holiday') then
          raise exception 'Invalid classification change';
        end if;
        decision := change_row.following->'resolution';
        if decision->>'actor' is distinct from p_actor::text or
           nullif(btrim(decision->>'reason'), '') is null or nullif(decision->>'at', '') is null then
          raise exception 'Invalid classification';
        end if;
      end if;
      insert into public.attendance_decision_audit(revision, actor, action, day_id, previous, following)
      values (p_revision + 1, p_actor, p_action, coalesce(change_row.following->>'id', change_row.previous->>'id'),
        change_row.previous, change_row.following);
    end loop;
    if p_action in ('classify', 'authorize') and changes <> 1 then raise exception 'Exactly one decision is required'; end if;
  end if;
  result := public.hours_commit_v1(p_revision, p_data, p_actor,
    case when p_action in ('classify', 'authorize') then 'day' else p_action end);
  return result;
end;
$$;
revoke all on function public.hours_commit(integer, jsonb, uuid, text) from public, anon, authenticated;
grant execute on function public.hours_commit(integer, jsonb, uuid, text) to service_role;
commit;
