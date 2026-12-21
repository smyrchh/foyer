-- Presence is leased. A visit is a durable membership only in a persistent room.
create table public.profiles (
  user_id uuid primary key references auth.users on delete cascade,
  username text not null check(length(trim(username)) between 1 and 32)
);
create table public.room_visits (
  room_id uuid references public.rooms on delete cascade,
  user_id uuid references auth.users on delete cascade,
  saved boolean not null default false,
  visited timestamptz not null default now(),
  primary key(room_id,user_id)
);
create index recent_rooms on public.room_visits(user_id,saved desc,visited desc);
alter table public.profiles enable row level security;
alter table public.room_visits enable row level security;
revoke all on public.profiles,public.room_visits from public,anon,authenticated;
alter table public.rooms
  add column owner_id uuid references auth.users on delete cascade,
  add column name text not null default 'Afterhours' check(length(trim(name)) between 1 and 60),
  add column invite uuid,
  add column grants jsonb not null default '["offer","invite","musicPlay","musicSeek","add","remove","move","skip","shuffle","repeat"]',
  add column policy text not null default 'together' check(policy in ('together','independent')),
  add column settings_version int not null default 0,
  add column history jsonb not null default '[]',
  add column files jsonb not null default '[]',
  add column music jsonb;
create index owned_rooms on public.rooms(owner_id);
-- Deleting a former session host must never cascade to another user's room.
alter table public.rooms drop constraint rooms_host_user_id_fkey;
alter table public.rooms alter column host_user_id drop not null;
alter table public.rooms add foreign key(host_user_id) references auth.users on delete set null;
create index room_host on public.rooms(host_user_id);
-- Keep the original cascade behavior for temporary rooms when auth deletes
-- their host. A persistent room belongs to its owner even during succession.
create function public.host_deleted() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.owner_id is null then delete from rooms where id=new.id;
 else update rooms set host_user_id=new.owner_id where id=new.id; end if;
 return new;
end $$;
revoke all on function public.host_deleted() from public,anon,authenticated;
create trigger cleanup_host after update of host_user_id on public.rooms for each row when (new.host_user_id is null) execute function public.host_deleted();

create or replace function public.room_snapshot(p_room_id uuid) returns jsonb
language sql stable security definer set search_path=public,pg_temp as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'roomId',r.id,'hostUserId',coalesce(r.host_user_id,r.owner_id),'maxParticipants',r.max_participants,
    'name',r.name,'ownerId',r.owner_id,'persistent',r.owner_id is not null,'locked',r.invite is not null,
    'grants',r.grants,'version',r.settings_version,'policy',r.policy,'history',r.history,'files',r.files,
    'status',case when r.status='open' and r.expires_at<=now() then 'expired' else r.status end,
    'participants',coalesce((select jsonb_agg(jsonb_build_object(
      'userId',m.user_id,'username',m.username,'isHost',m.is_host,'online',m.online)
      order by m.joined_at,m.user_id) from room_members m
      where m.room_id=r.id and m.lease_expires_at>now()),'[]'::jsonb)))
  from rooms r where r.id=p_room_id;
$$;

create function public.my_profile(p_user_id uuid,p_username text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_username is not null then
   insert into profiles values(p_user_id,trim(p_username))
     on conflict(user_id) do update set username=excluded.username;
 end if;
 return jsonb_build_object('username',(select username from profiles where user_id=p_user_id),
   'rooms',coalesce((select jsonb_agg(t) from (
    select r.id as "roomId",r.name,r.owner_id is not null as persistent,v.saved,v.visited,r.updated_at as activity
    from room_visits v join rooms r on r.id=v.room_id where v.user_id=p_user_id and r.status='open'
    and r.expires_at>now() order by v.saved desc,v.visited desc limit 100) t),'[]'));
end $$;

-- Freeze once. For an unclean server shutdown cap projection at the last lease.
create function public.freeze_room(rid uuid, stop_at timestamptz) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare ms bigint:=floor(extract(epoch from stop_at)*1000);
begin
 update playback_snapshots set version=version+1,saved_at=now(),
   snapshot=jsonb_set(snapshot,'{playback}',(snapshot->'playback')||jsonb_build_object(
   'isPlaying',false,'revision',(snapshot#>>'{playback,revision}')::bigint+1,'updatedAt',ms,
   'positionSeconds',least((snapshot#>>'{media,durationSeconds}')::numeric,
   (snapshot#>>'{playback,positionSeconds}')::numeric+greatest(0,ms-(snapshot#>>'{playback,updatedAt}')::numeric)/1000)))
   where room_id=rid and snapshot#>>'{playback,isPlaying}'='true';
 update rooms set updated_at=stop_at,
   music=case when music->>'playing'='true' then music||jsonb_build_object(
     'playing',false,'updatedAt',ms,'revision',(music->>'revision')::int+1,
     'position',least((select (t->>'duration')::numeric from jsonb_array_elements(music->'queue') t where t->>'id'=music->>'trackId'),
      (music->>'position')::numeric+greatest(0,ms-(music->>'updatedAt')::numeric)/1000)) else music end
   where id=rid;
end $$;

alter function public.join_room(uuid,text,uuid) rename to admit_seat;
revoke all on function public.admit_seat(uuid,text,uuid) from service_role;
create function public.visit_room(p_user_id uuid,p_room_id uuid,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare r rooms; rid uuid:=p_room_id; u text:=p_input->>'username'; last_lease timestamptz;
begin
 if rid is null then
   rid:=(create_room(p_user_id,u)->>'roomId')::uuid;
   update rooms set name=coalesce(p_input->>'name',name),grants=coalesce(p_input->'grants',grants),
    invite=case when (p_input->>'persistent')::boolean or not (coalesce(p_input->'grants',grants) ? 'invite') then gen_random_uuid() end,
    owner_id=case when (p_input->>'persistent')::boolean then p_user_id end,
    expires_at=case when (p_input->>'persistent')::boolean then 'infinity' else expires_at end
    where id=rid;
 else
   select * into r from rooms where id=rid for update;
   if r.invite is not null and r.invite is distinct from (p_input->>'invite')::uuid
     and not exists(select from room_visits where user_id=p_user_id and room_id=rid)
     then raise exception 'INVITE_REQUIRED'; end if;
   if r.owner_id is not null then
     select max(lease_expires_at) into last_lease from room_members where room_id=rid and online;
     if last_lease<=now() then perform freeze_room(rid,last_lease); end if;
   end if;
   perform admit_seat(p_user_id,u,rid);
   update rooms set updated_at=now() where id=rid;
 end if;
 insert into room_visits(room_id,user_id,saved) select rid,p_user_id,owner_id is not null from rooms where id=rid
 on conflict(room_id,user_id) do update set visited=now();
 insert into profiles values(p_user_id,u) on conflict(user_id) do update set username=excluded.username;
 return room_snapshot(rid);
end $$;
-- Compatibility for service clients. This path also enforces invitations.
create function public.join_room(p_user_id uuid,p_username text,p_room_id uuid) returns jsonb
language sql security definer set search_path=public,pg_temp as $$
 select visit_room(p_user_id,p_room_id,jsonb_build_object('username',p_username))
$$;
revoke all on function public.join_room(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.join_room(uuid,text,uuid) to service_role;

create or replace function public.disconnect_member(p_user_id uuid,p_room_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare durable boolean;
begin
 select owner_id is not null into durable from rooms where id=p_room_id for update;
 update room_members set lease_expires_at=least(lease_expires_at,now()+interval '20 seconds'),online=false
    where room_id=p_room_id and user_id=p_user_id;
 if durable and not exists(select from room_members where room_id=p_room_id and online and lease_expires_at>now())
 then perform freeze_room(p_room_id,now()); end if;
 return room_snapshot(p_room_id);
end $$;

create or replace function public.leave_room(p_user_id uuid,p_room_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 perform disconnect_member(p_user_id,p_room_id);
 delete from room_members where room_id=p_room_id and user_id=p_user_id;
 perform reconcile_room_host(p_room_id);
 if not exists(select from room_members where room_id=p_room_id) then
   update rooms set status='closed',updated_at=now() where id=p_room_id and owner_id is null;
 end if;
 return room_snapshot(p_room_id);
end $$;

-- Only the authenticated server supplies user ids, normalized actions and metadata.
create function public.manage_room(p_user_id uuid,p_room_id uuid,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare r rooms; a text:=p_input->>'action'; target uuid:=(p_input->>'target')::uuid; admin boolean;
begin
 select * into r from rooms where id=p_room_id and status='open' and expires_at>now() for update;
 if not found or not exists(select from room_members where room_id=p_room_id and user_id=p_user_id and online and lease_expires_at>now())
 then raise exception 'MEMBERSHIP_NOT_FOUND'; end if;
 admin:=p_user_id=coalesce(r.owner_id,r.host_user_id);
 if a='loadMusic' then return r.music; end if;
 if r.settings_version is distinct from (p_input->>'version')::int then raise exception 'STALE_SETTINGS'; end if;
 if a in ('music','file') and not admin and p_user_id is distinct from r.host_user_id
    and not (r.grants ? (case when a='file' then 'offer' else coalesce(p_input->>'right','') end))
 then raise exception 'STALE_SETTINGS'; end if;
 if a='music' then
   if coalesce((r.music->>'revision')::int,0)+1 is distinct from (p_input#>>'{state,revision}')::int then raise exception 'STALE_QUEUE'; end if;
   update rooms set music=p_input->'state',updated_at=now() where id=r.id;
 elsif a='file' then
   update rooms set files=jsonb_path_query_array(jsonb_build_array(p_input->'file')||
      coalesce((select jsonb_agg(f) from jsonb_array_elements(files) f where f->>'hash'<>p_input#>>'{file,hash}'),'[]'),'$[0 to 19]') where id=r.id;
 elsif a='members' and (admin or r.grants ? 'manage') then
   return coalesce((select jsonb_agg(t) from (
     select v.user_id as "userId",p.username from room_visits v join profiles p on p.user_id=v.user_id
     where v.room_id=r.id order by v.visited desc limit 100
   ) t),'[]');
 elsif a='invite' and (admin or r.grants ? 'invite') then return jsonb_build_object('invite',r.invite);
 elsif a in ('save','unsave') then update room_visits set saved=a='save' where user_id=p_user_id and room_id=r.id;
 elsif a='delete' and admin then delete from rooms where id=r.id;
 elsif a='quit' or (a='removeMember' and (admin or r.grants ? 'manage')) then
   if a='quit' then target:=p_user_id; end if;
   if target=r.owner_id or (a='removeMember' and target=r.host_user_id and not admin) then raise exception 'OWNER_REQUIRED'; end if;
   delete from room_visits where room_id=r.id and user_id=target;
   perform leave_room(target,r.id);
   if a='removeMember' then update rooms set invite=gen_random_uuid(),settings_version=settings_version+1 where id=r.id; end if;
 elsif a='update' and (admin or (r.grants ? 'settings' and not (p_input ? 'grants'))) then
   update rooms set name=p_input->>'name',policy=p_input->>'policy',grants=coalesce(p_input->'grants',grants),
    invite=case when grants ? 'invite' and not (coalesce(p_input->'grants',grants) ? 'invite') then gen_random_uuid() else invite end,
    settings_version=settings_version+1 where id=r.id;
 elsif admin and a='rotate' then update rooms set invite=gen_random_uuid(),settings_version=settings_version+1 where id=r.id;
 elsif admin and a='clearHistory' then update rooms set history='[]',files='[]',settings_version=settings_version+1 where id=r.id;
 elsif admin and a='transfer' and r.owner_id is not null and exists(select from room_visits where room_id=r.id and user_id=target)
 then update rooms set owner_id=target,invite=gen_random_uuid(),settings_version=settings_version+1 where id=r.id;
 else raise exception 'OWNER_REQUIRED';
 end if;
 return '{}';
end $$;

create function public.record_media() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.snapshot#>>'{media,mediaId}' is not null and new.snapshot#>>'{media,mediaId}' is distinct from old.snapshot#>>'{media,mediaId}' then
   update rooms set history=jsonb_path_query_array(jsonb_build_array(new.snapshot->'media')||history,'$[0 to 19]'),updated_at=now()
    where id=new.room_id and owner_id is not null;
 end if;
 return new;
end $$;
create trigger media_history after insert or update on public.playback_snapshots for each row execute function public.record_media();

revoke all on function public.freeze_room(uuid,timestamptz),public.record_media(),public.visit_room(uuid,uuid,jsonb),public.manage_room(uuid,uuid,jsonb),public.my_profile(uuid,text) from public,anon,authenticated;
grant execute on function public.visit_room(uuid,uuid,jsonb),public.manage_room(uuid,uuid,jsonb),public.my_profile(uuid,text) to service_role;

create function public.save_room_command(p_room_id uuid,p_version bigint,p_snapshot jsonb,p_user_id uuid,p_host_command boolean,p_settings int,p_action text) returns bigint
language plpgsql security definer set search_path=public,pg_temp as $$
declare r rooms;
begin
 select * into r from rooms where id=p_room_id for update;
 -- Reject late commands even during the offline reconnect grace period.
 if not exists(select from room_members where room_id=p_room_id and user_id=p_user_id
                and online and lease_expires_at>now()) then raise exception 'NOT_IN_ROOM'; end if;
 -- Buffer transitions are derived by the server from current ready viewers.
 if p_action is null or r.settings_version is distinct from p_settings or
    (p_action<>'buffer' and p_user_id is distinct from r.host_user_id and p_user_id is distinct from r.owner_id and not (r.grants ? p_action))
 then raise exception 'STALE_SETTINGS'; end if;
 return save_playback_snapshot(p_room_id,p_version,p_snapshot,p_user_id,p_host_command);
end $$;
revoke all on function public.save_room_command(uuid,bigint,jsonb,uuid,boolean,int,text) from public,anon,authenticated;
grant execute on function public.save_room_command(uuid,bigint,jsonb,uuid,boolean,int,text) to service_role;
