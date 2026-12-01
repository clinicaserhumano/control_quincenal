-- Explicit holiday work remains separate from its approval.
begin;
alter table public.attendance_decision_audit drop constraint attendance_decision_audit_action_check;
alter table public.attendance_decision_audit add constraint attendance_decision_audit_action_check
  check (action in ('day', 'deleteDay', 'classify', 'authorize', 'holiday_work'));
alter function public.hours_commit(integer, jsonb, uuid, text) rename to hours_commit_v2;
revoke all on function public.hours_commit_v2(integer, jsonb, uuid, text) from public, anon, authenticated, service_role;
create function public.hours_commit(p_revision integer, p_data jsonb, p_actor uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  current_revision integer; actor_role text; change_row record; changes integer := 0;
  gross integer; lunch integer; result jsonb;
begin
  if p_action not in ('holiday_work', 'day', 'deleteDay') then
    return public.hours_commit_v2(p_revision, p_data, p_actor, p_action);
  end if;
  select revision into current_revision from public.hours_revision where id = 1 for update;
  if current_revision <> p_revision then raise exception 'Revision conflict' using errcode = '40001'; end if;
  select role into actor_role from public.profiles where id = p_actor and active for share;
  if actor_role is null then raise exception 'Access denied' using errcode = '42501'; end if;
  if p_action = 'holiday_work' and actor_role <> 'admin' then raise exception 'Action denied' using errcode = '42501'; end if;
  if jsonb_typeof(p_data->'days') is distinct from 'array' then raise exception 'Invalid attendance'; end if;
  for change_row in
    select d.body as previous, n as following from public.work_days d
    full join jsonb_array_elements(p_data->'days') n on n->>'id' = d.id
    where d.body is distinct from n
  loop
    if p_action <> 'holiday_work' then
      if change_row.previous->'holidayWork' is distinct from change_row.following->'holidayWork' or
        change_row.previous->>'status' = 'holiday-worked' or change_row.following->>'status' = 'holiday-worked' then
        raise exception 'Holiday work requires administrator' using errcode = '42501';
      end if;
      continue;
    end if;
    changes := changes + 1;
    if change_row.previous is null or change_row.following is null or
      change_row.previous->>'status' is distinct from 'holiday' or
      change_row.following->>'status' is distinct from 'holiday-worked' or
      (change_row.previous - 'status' - 'start' - 'end' - 'lunch' - 'holidayWork') <>
      (change_row.following - 'status' - 'start' - 'end' - 'lunch' - 'holidayWork') or
      coalesce((change_row.following->>'regularMinutes')::integer, -1) <> 0 or
      change_row.following ? 'extraResolution' or
      change_row.following->'holidayWork'->>'actor' is distinct from p_actor::text or
      nullif(btrim(change_row.following->'holidayWork'->>'reason'), '') is null or
      nullif(change_row.following->'holidayWork'->>'at', '') is null or
      coalesce(change_row.following->>'start', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or
      coalesce(change_row.following->>'end', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      raise exception 'Invalid holiday work';
    end if;
    gross := (extract(epoch from ((change_row.following->>'end')::time - (change_row.following->>'start')::time)) / 60)::integer;
    lunch := (change_row.following->>'lunch')::integer;
    if gross <= 0 or lunch is null or lunch < 0 or lunch >= gross then raise exception 'Invalid holiday work'; end if;
    insert into public.attendance_decision_audit(revision, actor, action, day_id, previous, following)
    values (p_revision + 1, p_actor, 'holiday_work', change_row.following->>'id', change_row.previous, change_row.following);
  end loop;
  if p_action <> 'holiday_work' then return public.hours_commit_v2(p_revision, p_data, p_actor, p_action); end if;
  if changes <> 1 then raise exception 'Exactly one holiday work incident is required'; end if;
  result := public.hours_commit_v1(p_revision, p_data, p_actor, 'day');
  return result;
end;
$$;
revoke all on function public.hours_commit(integer, jsonb, uuid, text) from public, anon, authenticated;
grant execute on function public.hours_commit(integer, jsonb, uuid, text) to service_role;
commit;
