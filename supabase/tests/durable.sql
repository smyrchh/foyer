begin;
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); rid uuid; token uuid; room jsonb; snap jsonb;
begin
 insert into auth.users(id) values(a),(b),(c);
 room:=visit_room(a,null,'{"username":"Ada","persistent":true}');
 assert room->>'name'='Foyer';
 perform manage_room(a,(room->>'roomId')::uuid,'{"action":"delete","version":0}');
 room:=visit_room(a,null,'{"username":"Ada","persistent":true,"name":"Late show"}');
 rid:=(room->>'roomId')::uuid;
 assert my_profile(a,null)->>'username'='Ada';
 assert not has_function_privilege('authenticated','public.manage_room(uuid,uuid,jsonb)','execute');
 begin
   perform visit_room(b,rid,'{"username":"Bob"}');
   raise exception 'uninvited member admitted';
 exception when raise_exception then assert sqlerrm='INVITE_REQUIRED'; end;
 token:=(manage_room(a,rid,'{"action":"invite","version":0}')->>'invite')::uuid;
 perform visit_room(b,rid,jsonb_build_object('username','Bob','invite',token));
 perform manage_room(a,rid,'{"action":"rotate","version":0}');
 begin
   perform visit_room(c,rid,jsonb_build_object('username','Cal','invite',token));
   raise exception 'revoked invite worked';
 exception when raise_exception then assert sqlerrm='INVITE_REQUIRED'; end;
 begin
   perform manage_room(b,rid,'{"action":"delete","version":1}');
   raise exception 'member deleted room';
 exception when raise_exception then assert sqlerrm='OWNER_REQUIRED'; end;
 perform manage_room(a,rid,'{"action":"music","version":1,"state":{"revision":1,"queue":[{"title":"B"},{"title":"A"}]}}');
 snap:=jsonb_build_object('media',jsonb_build_object('mediaId',gen_random_uuid(),'durationSeconds',600),
 'playback',jsonb_build_object('roomId',rid,'revision',2,'positionSeconds',42,'isPlaying',true,'updatedAt',floor(extract(epoch from now())*1000)-10000));
 begin
   perform save_room_command(rid,0,snap,b,false,1,'video');
   raise exception 'member bypassed video permission';
 exception when raise_exception then assert sqlerrm='STALE_SETTINGS'; end;
 begin
   perform save_room_command(rid,0,snap,a,true,0,'video');
   raise exception 'outdated settings accepted';
 exception when raise_exception then assert sqlerrm='STALE_SETTINGS'; end;
 perform save_room_command(rid,0,snap,a,true,1,'video');
 perform disconnect_member(a,rid);
 begin
   perform save_room_command(rid,1,snap,a,true,1,'play');
   raise exception 'offline user sent command';
 exception when raise_exception then assert sqlerrm='NOT_IN_ROOM'; end;
 room:=leave_room(a,rid);
 assert room->>'ownerId'=a::text and room->>'hostUserId'=b::text;
 perform leave_room(b,rid);
 update rooms set updated_at=now()-interval '15 days' where id=rid;
 room:=visit_room(b,rid,'{"username":"Bob"}');
 assert room->>'status'='open' and room->>'ownerId'=a::text;
 snap:=load_playback_snapshot(rid,b);
 assert snap#>>'{snapshot,playback,isPlaying}'='false' and (snap#>>'{snapshot,playback,positionSeconds}')::numeric=52;
 assert manage_room(b,rid,'{"action":"loadMusic"}')#>>'{queue,0,title}'='B';
 perform visit_room(a,rid,'{"username":"Ada"}');
 perform manage_room(a,rid,jsonb_build_object('action','transfer','version',1,'target',b));
 room:=room_snapshot(rid);
 assert room->>'ownerId'=b::text and room->>'hostUserId'=b::text;
 perform leave_room(b,rid);
 delete from auth.users where id=a;
 assert (select owner_id=b from rooms where id=rid);
 perform visit_room(b,rid,'{"username":"Bob"}');
 perform manage_room(b,rid,'{"action":"delete","version":2}');
 assert not exists(select from rooms where id=rid);
 assert not exists(select from room_visits where room_id=rid);
 assert not exists(select from playback_snapshots where room_id=rid);

 -- Simulate a dead process: no explicit disconnect, then weeks pass.
 room:=visit_room(b,null,'{"username":"Bob","persistent":true}');
 rid:=(room->>'roomId')::uuid;
 snap:=jsonb_build_object('media',jsonb_build_object('mediaId',gen_random_uuid(),'durationSeconds',600),
   'playback',jsonb_build_object('roomId',rid,'revision',1,'positionSeconds',5,'isPlaying',true,
   'updatedAt',floor(extract(epoch from now()-interval '20 days')*1000)));
 perform save_room_command(rid,0,snap,b,true,0,'video');
 perform manage_room(b,rid,jsonb_build_object('action','music','version',0,
   'state',jsonb_build_object('revision',1,'queue','[{"id":"1","duration":180}]'::jsonb,
    'playing',true,'position',8,'trackId','1','updatedAt',snap#>'{playback,updatedAt}')));
 update room_members set lease_expires_at=now()-interval '20 days'+interval '45 seconds' where room_id=rid;
 perform visit_room(b,rid,'{"username":"Bob"}');
 snap:=load_playback_snapshot(rid,b);
 assert snap#>>'{snapshot,playback,isPlaying}'='false';
 assert (snap#>>'{snapshot,playback,positionSeconds}')::numeric=50;
 snap:=manage_room(b,rid,'{"action":"loadMusic"}');
 assert snap->>'playing'='false' and (snap->>'position')::numeric=53;
 assert (select jsonb_array_length(history)=1 from rooms where id=rid);
 token:=(manage_room(b,rid,'{"action":"invite","version":0}')->>'invite')::uuid;
 perform visit_room(c,rid,jsonb_build_object('username','Cal','invite',token));
 perform manage_room(b,rid,jsonb_build_object('version',0,'action','removeMember','target',c));
 begin
   perform visit_room(c,rid,jsonb_build_object('username','Cal','invite',token));
   raise exception 'removed member rejoined with old link';
 exception when raise_exception then assert sqlerrm='INVITE_REQUIRED'; end;
 assert not exists(select from room_visits where room_id=rid and user_id=c);

end $$;
-- Exercise the actual service grant, without the cluster owner's table rights.
insert into auth.users(id) values
  ('00000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-000000000002');
set local role service_role;
do $$
declare
 owner uuid:='00000000-0000-4000-8000-000000000001';
 guest uuid:='00000000-0000-4000-8000-000000000002';
 rid uuid; secret uuid; result jsonb;
begin
 result:=visit_room(owner,null,'{"username":"Rin","persistent":true,"grants":["settings","play"]}');
 rid:=(result->>'roomId')::uuid;
 assert result->>'locked'='true' and not (result ? 'invite');
 secret:=(manage_room(owner,rid,'{"action":"invite","version":0}')->>'invite')::uuid;
 perform visit_room(guest,rid,jsonb_build_object('username','Jo','invite',secret));
 perform manage_room(guest,rid,'{"action":"unsave","version":0}');
 assert my_profile(guest,'Jules')#>>'{rooms,0,saved}'='false';
 assert my_profile(guest,null)->>'username'='Jules';
 perform manage_room(guest,rid,'{"action":"save","version":0}');
 assert my_profile(guest,null)#>>'{rooms,0,saved}'='true';
 perform manage_room(guest,rid,'{"action":"update","version":0,"name":"Quiet","policy":"independent"}');
 result:=get_room_snapshot(rid);
 assert result->>'name'='Quiet' and result->>'policy'='independent';
 begin
   perform manage_room(guest,rid,'{"action":"update","version":1,"name":"Other","policy":"together","grants":["invite"]}');
   raise exception 'delegate granted additional rights';
 exception when raise_exception then assert sqlerrm='OWNER_REQUIRED'; end;
 begin
   perform manage_room(guest,rid,'{"action":"invite","version":1}');
   raise exception 'guest saw invitation secret';
 exception when raise_exception then assert sqlerrm='OWNER_REQUIRED'; end;
 begin
   perform manage_room(guest,rid,'{"action":"file","version":1,"file":{"hash":"unused"}}');
   raise exception 'unauthorized offer persisted';
 exception when raise_exception then assert sqlerrm='STALE_SETTINGS'; end;
 for i in 1..22 loop
   perform manage_room(owner,rid,jsonb_build_object('action','file','version',1,
     'file',jsonb_build_object('hash',lpad(i::text,64,'0'),'name','sample.mp4','size',1024)));
 end loop;
 assert jsonb_array_length(get_room_snapshot(rid)->'files')=20;
 perform manage_room(owner,rid,'{"action":"clearHistory","version":1}');
 assert get_room_snapshot(rid)->'files'='[]'::jsonb;
 perform manage_room(guest,rid,'{"action":"quit","version":2}');
 assert my_profile(guest,null)->'rooms'='[]'::jsonb;
end $$;
set local role authenticated;
do $$
begin
 begin
   perform * from room_visits;
   raise exception 'client could read visits';
 exception when insufficient_privilege then null; end;
 begin
   perform my_profile(gen_random_uuid(),null);
   raise exception 'client could impersonate a user';
 exception when insufficient_privilege then null; end;
end $$;
rollback;
