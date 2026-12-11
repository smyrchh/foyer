drop function public.load_playback_snapshot(uuid);

create function public.load_playback_snapshot(p_room_id uuid, p_user_id uuid)
returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not exists(
    select 1 from rooms
    where id = p_room_id and status = 'open' and expires_at > now()
  ) then
    raise exception 'ROOM_EXPIRED';
  end if;
  if not exists(
    select 1 from room_members
    where room_id = p_room_id
      and user_id = p_user_id
      and lease_expires_at > now()
  ) then
    raise exception 'NOT_IN_ROOM';
  end if;
  return (
    select jsonb_build_object('version', version, 'snapshot', snapshot)
    from playback_snapshots where room_id = p_room_id
  );
end $$;

revoke all on function public.load_playback_snapshot(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.load_playback_snapshot(uuid, uuid)
  to service_role;
