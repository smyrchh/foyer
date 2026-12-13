-- Existing RPC signatures and grants are retained. Serialize lifecycle changes
-- on the room row, using the same lock order as save_playback_snapshot.
create or replace function public.room_snapshot(p_room_id uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object(
    'roomId',r.id,'hostUserId',r.host_user_id,'maxParticipants',r.max_participants,
    'status',case when r.status='open' and r.expires_at<=now() then 'expired' else r.status end,
    'participants',coalesce((select jsonb_agg(jsonb_build_object(
      'userId',m.user_id,'username',m.username,'isHost',m.is_host,'online',m.online)
      order by m.joined_at,m.user_id) from room_members m
      where m.room_id=r.id and m.lease_expires_at>now()),'[]'::jsonb))
  from rooms r where r.id=p_room_id;
$$;

-- Caller holds the room lock. If every lease has elapsed after a cold start,
-- the first new join can take ownership of the still-open room.
create function public.reconcile_room_host(p_room_id uuid) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare successor uuid;
begin
  delete from room_members where room_id=p_room_id and lease_expires_at<=now();
  if exists (select 1 from rooms r join room_members m
      on m.room_id=r.id and m.user_id=r.host_user_id where r.id=p_room_id and m.is_host)
    then return; end if;
  select user_id into successor from room_members where room_id=p_room_id
    order by online desc,joined_at,user_id limit 1;
  if successor is not null then
    update rooms set host_user_id=successor,updated_at=now() where id=p_room_id;
    update room_members set is_host=(user_id=successor) where room_id=p_room_id;
  end if;
end $$;
revoke all on function public.reconcile_room_host(uuid) from public,anon,authenticated,service_role;

create or replace function public.join_room(p_user_id uuid,p_username text,p_room_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_room rooms;
begin
  if p_username is null or char_length(trim(p_username)) not between 1 and 32 then
    raise exception using errcode='22023',message='INVALID_USERNAME';
  end if;
  select * into v_room from rooms where id=p_room_id for update;
  if not found then raise exception using errcode='P0002',message='ROOM_NOT_FOUND'; end if;
  if v_room.status='expired' or v_room.expires_at<=now() then raise exception 'ROOM_EXPIRED'; end if;
  if v_room.status<>'open' then raise exception 'ROOM_CLOSED'; end if;
  perform reconcile_room_host(p_room_id);
  update room_members set username=trim(p_username),lease_expires_at=now()+interval '45 seconds',online=true
    where room_id=p_room_id and user_id=p_user_id;
  if not found then
    if (select count(*) from room_members where room_id=p_room_id)>=v_room.max_participants then
      raise exception using errcode='54000',message='ROOM_FULL';
    end if;
    insert into room_members(room_id,user_id,username) values(p_room_id,p_user_id,trim(p_username));
    perform reconcile_room_host(p_room_id);
  end if;
  return room_snapshot(p_room_id);
end $$;

create or replace function public.renew_membership(p_user_id uuid,p_room_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  perform 1 from rooms where id=p_room_id and status='open' and expires_at>now() for update;
  if not found then raise exception 'ROOM_EXPIRED'; end if;
  update room_members set lease_expires_at=now()+interval '45 seconds',online=true
    where room_id=p_room_id and user_id=p_user_id and lease_expires_at>now();
  if not found then raise exception 'MEMBERSHIP_NOT_FOUND'; end if;
  perform reconcile_room_host(p_room_id);
  return room_snapshot(p_room_id);
end $$;

create or replace function public.disconnect_member(p_user_id uuid,p_room_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  perform 1 from rooms where id=p_room_id for update;
  update room_members set lease_expires_at=least(lease_expires_at,now()+interval '20 seconds'),online=false
    where room_id=p_room_id and user_id=p_user_id;
  return room_snapshot(p_room_id);
end $$;

create or replace function public.leave_room(p_user_id uuid,p_room_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  perform 1 from rooms where id=p_room_id for update;
  if not found then return null; end if;
  delete from room_members where room_id=p_room_id and user_id=p_user_id;
  perform reconcile_room_host(p_room_id);
  if not exists(select 1 from room_members where room_id=p_room_id) then
    update rooms set status='closed',updated_at=now() where id=p_room_id;
  end if;
  return room_snapshot(p_room_id);
end $$;
