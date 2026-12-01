-- Apply after 001–005 (including installations where 004 followed 005).
-- Enforce the same append-only snapshot check on every non-rectification path,
-- including holiday_work, regardless of which wrapper is currently outermost.
begin;
alter function public.hours_commit(integer, jsonb, uuid, text) rename to hours_commit_v4;
revoke all on function public.hours_commit_v4(integer, jsonb, uuid, text)
  from public, anon, authenticated, service_role;
create function public.hours_commit(p_revision integer, p_data jsonb, p_actor uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  if p_action <> 'rectify' and
    coalesce(p_data->'rectifications', '[]'::jsonb) is distinct from
    coalesce((public.hours_snapshot())->'rectifications', '[]'::jsonb) then
    raise exception 'Rectifications are append-only';
  end if;
  return public.hours_commit_v4(p_revision, p_data, p_actor, p_action);
end;
$$;
revoke all on function public.hours_commit(integer, jsonb, uuid, text) from public, anon, authenticated;
grant execute on function public.hours_commit(integer, jsonb, uuid, text) to service_role;
commit;
