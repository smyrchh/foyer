drop function public.save_playback_snapshot(uuid,bigint,jsonb);
create function public.save_playback_snapshot(p_room_id uuid,p_version bigint,p_snapshot jsonb,p_user_id uuid,p_host_command boolean) returns bigint
language plpgsql security definer set search_path=public,pg_temp as $$
declare current_version bigint; host_id uuid;
begin
  select host_user_id into host_id from rooms where id=p_room_id and status='open' and expires_at>now() for update;
  if not found then raise exception 'ROOM_EXPIRED'; end if;
  if not exists(select 1 from room_members where room_id=p_room_id and user_id=p_user_id and lease_expires_at>now()) then raise exception 'NOT_IN_ROOM'; end if;
  if p_host_command and host_id<>p_user_id then raise exception 'NOT_HOST'; end if;
  select version into current_version from playback_snapshots where room_id=p_room_id;
  if coalesce(current_version,0)<>p_version then raise exception 'STALE_SNAPSHOT'; end if;
  if (p_snapshot->'playback'->>'roomId')::uuid is distinct from p_room_id then raise exception 'INVALID_SNAPSHOT'; end if;
  insert into playback_snapshots(room_id,version,snapshot) values(p_room_id,p_version+1,p_snapshot)
    on conflict(room_id) do update set version=excluded.version,snapshot=excluded.snapshot,saved_at=now();
  return p_version+1;
end $$;
revoke all on function public.save_playback_snapshot(uuid,bigint,jsonb,uuid,boolean) from public,anon,authenticated;
grant execute on function public.save_playback_snapshot(uuid,bigint,jsonb,uuid,boolean) to service_role;
