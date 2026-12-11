create table public.playback_snapshots (
  room_id uuid primary key references public.rooms(id) on delete cascade,
  version bigint not null check (version > 0),
  snapshot jsonb not null,
  saved_at timestamptz not null default now()
);
alter table public.playback_snapshots enable row level security;
revoke all on public.playback_snapshots from anon, authenticated;

create function public.load_playback_snapshot(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not exists(select 1 from rooms where id=p_room_id and status='open' and expires_at>now()) then
    raise exception 'ROOM_EXPIRED';
  end if;
  return (select jsonb_build_object('version',version,'snapshot',snapshot) from playback_snapshots where room_id=p_room_id);
end $$;

create function public.save_playback_snapshot(p_room_id uuid,p_version bigint,p_snapshot jsonb) returns bigint
language plpgsql security definer set search_path=public,pg_temp as $$
declare current_version bigint;
begin
  perform 1 from rooms where id=p_room_id and status='open' and expires_at>now() for update;
  if not found then raise exception 'ROOM_EXPIRED'; end if;
  select version into current_version from playback_snapshots where room_id=p_room_id;
  if coalesce(current_version,0)<>p_version then raise exception 'STALE_SNAPSHOT'; end if;
  if (p_snapshot->'playback'->>'roomId')::uuid is distinct from p_room_id then raise exception 'INVALID_SNAPSHOT'; end if;
  insert into playback_snapshots(room_id,version,snapshot) values(p_room_id,p_version+1,p_snapshot)
    on conflict(room_id) do update set version=excluded.version,snapshot=excluded.snapshot,saved_at=now();
  return p_version+1;
end $$;
revoke all on function public.load_playback_snapshot(uuid),public.save_playback_snapshot(uuid,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.load_playback_snapshot(uuid),public.save_playback_snapshot(uuid,bigint,jsonb) to service_role;
