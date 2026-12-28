create or replace function public.join_classroom_device(target_session uuid, display_name text, device text, credential text)
returns jsonb language plpgsql set search_path = '' as $$
declare
  current_participant public.participants%rowtype;
  blocked boolean;
begin
  perform 1 from public.sessions where id = target_session and status = 'active' for update;
  if not found then raise exception '這個場次目前無法加入。'; end if;

  select p.* into current_participant from public.participant_devices d
    join public.participants p on p.id = d.participant_id
    where d.session_id = target_session and d.device_id = device;
  if not found then
    select p.* into current_participant from public.participants p
      where p.session_id = target_session and p.device_id = device;
  end if;

  if current_participant.removed_at is not null then
    delete from public.participant_devices where session_id = target_session and device_id = device;
    update public.participants set device_id = 'removed:' || id::text
      where session_id = target_session and device_id = device and removed_at is not null;
    current_participant := null;
  end if;

  if current_participant.id is null then
    -- A previous split only blocks merging while separate classmates remain.
    select count(*) > 1 and coalesce(bool_or(p.identity_separated), false)
      into blocked
      from public.participants p where p.session_id = target_session
      and lower(btrim(p.name)) = lower(btrim(display_name)) and p.removed_at is null;
    if not blocked then
      select p.* into current_participant from public.participants p
        where p.session_id = target_session and p.removed_at is null
          and lower(btrim(p.name)) = lower(btrim(display_name))
        order by p.joined_at, p.id limit 1;
    end if;
    if current_participant.id is null then
      insert into public.participants(session_id, name, device_id, identity_separated)
        values (target_session, display_name, device, blocked) returning * into current_participant;
    end if;
  end if;

  insert into public.participant_devices(session_id, device_id, participant_id, token_hash)
  values (target_session, device, current_participant.id, credential)
  on conflict (session_id, device_id) do update set token_hash = excluded.token_hash,
    participant_id = excluded.participant_id;
  if current_participant.device_id = device then
    delete from public.participant_session_keys where participant_id = current_participant.id;
  end if;
  update public.participants p set device_count = (
    select count(*) from public.participant_devices d where d.participant_id = p.id and d.device_id <> p.device_id
  ) + 1, last_seen_at = now() where p.id = current_participant.id returning * into current_participant;
  return to_jsonb(current_participant);
end;
$$;
