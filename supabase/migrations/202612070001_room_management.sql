create extension if not exists pgcrypto with schema extensions;

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  host_user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'open' check (status in ('open','closed','expired')),
  max_participants smallint not null default 3 check (max_participants = 3),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '12 hours',
  updated_at timestamptz not null default now()
);

create table public.room_members (
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  username text not null check (char_length(username) between 1 and 32),
  is_host boolean not null default false,
  online boolean not null default true,
  joined_at timestamptz not null default now(),
  lease_expires_at timestamptz not null default now() + interval '45 seconds',
  primary key (room_id,user_id)
);
create index room_members_lease_idx on public.room_members(room_id,lease_expires_at);
create index rooms_expiry_idx on public.rooms(expires_at) where status='open';

alter table public.rooms enable row level security;
alter table public.room_members enable row level security;
revoke all on public.rooms,public.room_members from anon,authenticated;

create or replace function public.room_snapshot(p_room_id uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_build_object('roomId',r.id,'hostUserId',r.host_user_id,'maxParticipants',r.max_participants,'status',r.status,
    'participants',coalesce((select jsonb_agg(jsonb_build_object('userId',m.user_id,'username',m.username,'isHost',m.is_host,'online',m.online) order by m.joined_at)
      from room_members m where m.room_id=r.id and m.lease_expires_at>now()),'[]'::jsonb))
  from rooms r where r.id=p_room_id;
$$;

create or replace function public.create_room(p_user_id uuid,p_username text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_room rooms;
begin
  if p_username is null or char_length(trim(p_username)) not between 1 and 32 then raise exception using errcode='22023',message='INVALID_USERNAME'; end if;
  insert into rooms(host_user_id) values(p_user_id) returning * into v_room;
  insert into room_members(room_id,user_id,username,is_host) values(v_room.id,p_user_id,trim(p_username),true);
  return room_snapshot(v_room.id);
end $$;

create or replace function public.join_room(p_user_id uuid,p_username text,p_room_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_room rooms; v_count integer;
begin
  if p_username is null or char_length(trim(p_username)) not between 1 and 32 then raise exception using errcode='22023',message='INVALID_USERNAME'; end if;
  select * into v_room from rooms where id=p_room_id for update;
  if not found then raise exception using errcode='P0002',message='ROOM_NOT_FOUND'; end if;
  if v_room.status<>'open' then raise exception using errcode='55000',message='ROOM_CLOSED'; end if;
  if v_room.expires_at<=now() then update rooms set status='expired' where id=p_room_id; raise exception using errcode='55000',message='ROOM_EXPIRED'; end if;
  update room_members set username=trim(p_username),lease_expires_at=now()+interval '45 seconds',online=true where room_id=p_room_id and user_id=p_user_id;
  if not found then
    delete from room_members where room_id=p_room_id and lease_expires_at<=now();
    if not exists(select 1 from room_members where room_id=p_room_id and user_id=v_room.host_user_id) then
      select user_id into v_room.host_user_id from room_members where room_id=p_room_id order by joined_at limit 1;
      if v_room.host_user_id is not null then
        update rooms set host_user_id=v_room.host_user_id where id=p_room_id;
        update room_members set is_host=(user_id=v_room.host_user_id) where room_id=p_room_id;
      end if;
    end if;
    select count(*) into v_count from room_members where room_id=p_room_id;
    if v_count>=v_room.max_participants then raise exception using errcode='54000',message='ROOM_FULL'; end if;
    insert into room_members(room_id,user_id,username,is_host) values(p_room_id,p_user_id,trim(p_username),false);
  end if;
  return room_snapshot(p_room_id);
end $$;

create or replace function public.leave_room(p_user_id uuid,p_room_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_room rooms; v_next uuid;
begin
  select * into v_room from rooms where id=p_room_id for update;
  if not found then return null; end if;
  delete from room_members where room_id=p_room_id and user_id=p_user_id;
  delete from room_members where room_id=p_room_id and lease_expires_at<=now();
  if v_room.host_user_id=p_user_id then
    select user_id into v_next from room_members where room_id=p_room_id order by joined_at limit 1;
    if v_next is null then update rooms set status='closed',updated_at=now() where id=p_room_id; else
      update rooms set host_user_id=v_next,updated_at=now() where id=p_room_id;
      update room_members set is_host=(user_id=v_next) where room_id=p_room_id;
    end if;
  elsif not exists(select 1 from room_members where room_id=p_room_id) then update rooms set status='closed',updated_at=now() where id=p_room_id;
  end if;
  return room_snapshot(p_room_id);
end $$;

create or replace function public.renew_membership(p_user_id uuid,p_room_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  update room_members set lease_expires_at=now()+interval '45 seconds',online=true where room_id=p_room_id and user_id=p_user_id;
  if not found then raise exception using errcode='P0002',message='MEMBERSHIP_NOT_FOUND'; end if;
  return room_snapshot(p_room_id);
end $$;

create or replace function public.disconnect_member(p_user_id uuid,p_room_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  update room_members set lease_expires_at=now()+interval '20 seconds',online=false where room_id=p_room_id and user_id=p_user_id;
  return room_snapshot(p_room_id);
end $$;

create or replace function public.get_room_snapshot(p_room_id uuid) returns jsonb
language sql security definer set search_path=public,pg_temp as $$ select room_snapshot(p_room_id); $$;

revoke all on function public.room_snapshot(uuid),public.create_room(uuid,text),public.join_room(uuid,text,uuid),public.leave_room(uuid,uuid),public.renew_membership(uuid,uuid),public.disconnect_member(uuid,uuid),public.get_room_snapshot(uuid) from public,anon,authenticated;
grant execute on function public.room_snapshot(uuid),public.create_room(uuid,text),public.join_room(uuid,text,uuid),public.leave_room(uuid,uuid),public.renew_membership(uuid,uuid),public.disconnect_member(uuid,uuid),public.get_room_snapshot(uuid) to service_role;
