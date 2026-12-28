alter table public.participant_points add column if not exists group_award_id uuid;
alter table public.participant_points drop constraint if exists participant_points_points_check;
alter table public.participant_points add constraint participant_points_points_check
  check (
  (group_award_id is not null and hotspot_question_id is null and points > 0)
  or (group_award_id is null and hotspot_question_id is null and points between 1 and 10)
  or (group_award_id is null and hotspot_question_id is not null and points between 2 and 20 and mod(points, 2) = 0)
);

create table if not exists public.group_award_batches (
  session_id uuid not null references public.sessions(id) on delete cascade,
  request_id uuid not null,
  primary key (session_id, request_id)
);
alter table public.group_award_batches enable row level security;
revoke all on public.group_award_batches from public, anon, authenticated;
grant select, insert, update, delete on public.group_award_batches to service_role;

create or replace function public.award_classroom_groups(target_session uuid, batch_id uuid, awards jsonb)
returns integer language plpgsql set search_path = '' as $$
declare
  state jsonb;
  affected integer;
begin
  select classroom_groups into state from public.sessions where id = target_session and status = 'active' for share;
  if not found then raise exception '課堂已結束。'; end if;
  insert into public.group_award_batches values (target_session, batch_id) on conflict do nothing;
  if not found then return 0; end if;
  if jsonb_typeof(awards) is distinct from 'object' or awards = '{}'::jsonb then
    raise exception '請填寫至少一組的加分。';
  end if;
  if exists (
    select 1 from jsonb_each(awards) a
    where jsonb_typeof(a.value) <> 'number' or a.value::text !~ '^[1-9][0-9]{0,9}$'
      or (a.value::text)::numeric > 2147483647
      or not exists (select 1 from jsonb_array_elements(coalesce(state -> 'groups','[]'::jsonb)) g where g ->> 'id' = a.key)
  ) then
    raise exception '加分須為正整數，且組別須在目前名單中。';
  end if;
  insert into public.participant_points(session_id, participant_id, points, group_award_id)
  select target_session, p.id, a.value::integer, batch_id
  from public.participants p
  join jsonb_each_text(awards) a on a.key = state -> 'members' ->> p.id::text
  where p.session_id = target_session and p.removed_at is null;
  get diagnostics affected = row_count;
  return affected;
end;
$$;
revoke all on function public.award_classroom_groups(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.award_classroom_groups(uuid, uuid, jsonb) to service_role;

alter table public.participants add column if not exists device_count integer not null default 1;
alter table public.participants add column if not exists identity_separated boolean not null default false;
create index if not exists participants_session_display_name_idx on public.participants (session_id, lower(btrim(name)));

create table if not exists public.participant_devices (
  session_id uuid not null references public.sessions(id) on delete cascade,
  device_id text not null,
  participant_id uuid not null references public.participants(id) on delete cascade,
  token_hash text not null,
  primary key (session_id, device_id)
);
create index if not exists participant_devices_participant_idx on public.participant_devices (participant_id);
create unique index if not exists participant_devices_token_idx on public.participant_devices (session_id, token_hash);
alter table public.participant_devices enable row level security;
revoke all on public.participant_devices from public, anon, authenticated;
grant select, insert, update, delete on public.participant_devices to service_role;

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
    select exists (
      select 1 from public.participants p where p.session_id = target_session
      and lower(btrim(p.name)) = lower(btrim(display_name)) and p.identity_separated and p.removed_at is null
    ) into blocked;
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

create or replace function public.split_classroom_devices(target_session uuid, actor uuid)
returns integer language plpgsql set search_path = '' as $$
declare
  state jsonb;
  original public.participants%rowtype;
  device record;
  new_participant uuid;
  group_id text;
  moved integer := 0;
begin
  select classroom_groups into state from public.sessions where id = target_session for update;
  select * into original from public.participants where id = actor and session_id = target_session and removed_at is null for update;
  if not found or original.device_count < 2 then return 0; end if;

  group_id := state -> 'members' ->> actor::text;
  for device in select device_id from public.participant_devices
    where participant_id = actor and session_id = target_session and device_id <> original.device_id
  loop
    insert into public.participants(session_id, name, device_id, identity_separated)
      values (target_session, original.name, device.device_id, true)
      returning id into new_participant;
    update public.participant_devices d set participant_id = new_participant
      where d.session_id = target_session and d.device_id = device.device_id;
    if group_id is not null then
      state := jsonb_set(state, array['members', new_participant::text], to_jsonb(group_id), true);
    end if;
    update public.questions set target_participant_ids = array_append(target_participant_ids, new_participant)
      where session_id = target_session and status = 'active' and actor = any(target_participant_ids);
    moved := moved + 1;
  end loop;
  update public.sessions set classroom_groups = state, classroom_group_revision = classroom_group_revision + 1
    where id = target_session and group_id is not null;
  update public.participants set device_count = 1, identity_separated = true where id = actor;
  return moved;
end;
$$;
revoke all on function public.join_classroom_device(uuid,text,text,text), public.split_classroom_devices(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.join_classroom_device(uuid,text,text,text), public.split_classroom_devices(uuid,uuid)
  to service_role;



create or replace function lingoact_private.valid_group_member(target_session uuid, target_participant uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  with credential as (
    select encode(sha256(convert_to(nullif(current_setting('request.headers', true), '')::jsonb
      ->> 'x-lingoact-participant-token', 'UTF8')), 'hex') as hash
  )
  select exists (
    select 1 from public.participants p cross join credential c
    where p.id = target_participant and p.session_id = target_session and p.removed_at is null
      and (
        exists (select 1 from public.participant_session_keys k where k.participant_id = p.id and k.token_hash = c.hash)
        or exists (select 1 from public.participant_devices d where d.participant_id = p.id and d.session_id = target_session and d.token_hash = c.hash)
      )
  );
$$;

drop policy if exists "verify shared answer identity" on public.answers;
create policy "verify shared answer identity" on public.answers as restrictive for insert to anon, authenticated
with check (not exists (select 1 from public.participants p where p.id = answers.participant_id
  and (p.device_count > 1 or p.identity_separated))
  or lingoact_private.valid_group_member(answers.session_id, answers.participant_id));

drop policy if exists "verify shared message identity" on public.messages;
create policy "verify shared message identity" on public.messages as restrictive for insert to anon, authenticated
with check (not exists (select 1 from public.participants p where p.id = messages.participant_id
  and (p.device_count > 1 or p.identity_separated))
  or lingoact_private.valid_group_member(messages.session_id, messages.participant_id));

notify pgrst, 'reload schema';

alter table public.shared_files add column if not exists downloadable boolean not null default true;
alter table public.shared_files alter column downloadable set default false;
alter table public.shared_files add column if not exists storage_bucket text not null default 'lingoact-files';
insert into storage.buckets (id, name, public) values ('lingoact-teacher-files', 'lingoact-teacher-files', false)
on conflict (id) do update set public = false;
drop policy if exists "public read shared files" on public.shared_files;
create policy "public read shared files" on public.shared_files for select to anon, authenticated using (downloadable);



alter table public.questions add column if not exists audio_ai_grading boolean not null default true;
alter table public.hotspot_pins add column if not exists pin_times jsonb not null default '{}';
alter table public.hotspot_scorecards add column if not exists scored_at timestamptz;
alter table public.hotspot_scorecards add column if not exists stage_ids uuid[] not null default '{}';

create or replace function lingoact_private.stamp_hotspot_pins()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  saved_times jsonb := '{}';
begin
  if tg_op = 'UPDATE' then saved_times := old.pin_times; end if;
  select coalesce(jsonb_object_agg(pin, coalesce(saved_times -> pin, to_jsonb(clock_timestamp()))), '{}')
    into new.pin_times
    from unnest(new.positions) pin;
  return new;
end;
$$;

revoke all on function lingoact_private.stamp_hotspot_pins() from public, anon, authenticated;
drop trigger if exists stamp_hotspot_pins on public.hotspot_pins;
create trigger stamp_hotspot_pins before insert or update of positions on public.hotspot_pins
for each row execute function lingoact_private.stamp_hotspot_pins();



alter table public.questions add column if not exists hotspot_pins_paused boolean not null default false;

create or replace function public.save_hotspot_pins(target_session uuid, target_question uuid, actor uuid, pins text[])
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  q public.questions%rowtype;
begin
  perform 1 from public.sessions where id = target_session and status = 'active'
    and current_question_id = target_question for share;
  if not found then return false; end if;

  -- Writers can share this lock with each other. Stopping the question waits
  -- for accepted edits, then archives that exact snapshot in the same transaction.
  select * into q from public.questions where id = target_question and session_id = target_session for share;
  if not found or not q.hotspot_live or q.status <> 'active' or q.hotspot_pins_paused
    or (q.target_participant_ids is not null and not (actor = any(q.target_participant_ids)))
    or (q.answer_seconds is not null and q.started_at is not null
        and clock_timestamp() > q.started_at + make_interval(secs => q.answer_seconds + 3))
    or not exists (select 1 from public.participants where id = actor and session_id = target_session and removed_at is null)
    or pins is null or cardinality(pins) > coalesce(q.max_pins, 1)
    or exists (select 1 from unnest(pins) p where p is null or length(p) <> 13 or p !~ '^(0[.][0-9]{4}|1[.]0000),(0[.][0-9]{4}|1[.]0000)')
  then return false; end if;

  insert into public.hotspot_pins (question_id, participant_id, positions)
  values (target_question, actor, pins)
  on conflict (question_id, participant_id) do update set positions = excluded.positions
  where public.hotspot_pins.positions is distinct from excluded.positions;

  if found then perform realtime.send('{}'::jsonb, 'refresh', 'hotspot:' || target_question, false); end if;
  return true;
end;
$$;



alter table public.participant_points add column if not exists hotspot_stage_id uuid;
drop index if exists public.participant_points_hotspot_award_idx;
create unique index if not exists participant_points_hotspot_award_idx
  on public.participant_points (hotspot_question_id, participant_id) where hotspot_question_id is not null and hotspot_stage_id is null;
create unique index if not exists participant_points_hotspot_stage_idx
  on public.participant_points (hotspot_question_id, hotspot_stage_id, participant_id) where hotspot_stage_id is not null;


create or replace function public.award_hotspot_stage(target_session uuid, target_question uuid, stage_id uuid, area jsonb)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  q public.questions%rowtype;
  card public.hotspot_scorecards%rowtype;
  left_edge numeric := (area->>'left')::numeric;
  right_edge numeric := (area->>'right')::numeric;
  top_edge numeric := (area->>'top')::numeric;
  bottom_edge numeric := (area->>'bottom')::numeric;
  stage_time timestamptz;
begin
  -- Pin saves take a shared lock on this row, so the stage uses exactly the
  -- pins accepted up to the instant this exclusive lock is acquired.
  select * into q from public.questions where id = target_question and session_id = target_session
    and hotspot_live and status in ('active','stopped') for update;
  if not found or stage_id is null or left_edge is null or right_edge is null or top_edge is null or bottom_edge is null
    or left_edge < 0 or top_edge < 0 or right_edge > 1 or bottom_edge > 1 or left_edge >= right_edge or top_edge >= bottom_edge then
    return false;
  end if;
  select * into card from public.hotspot_scorecards where question_id = target_question;
  if stage_id = any(card.stage_ids) then return true; end if;
  if card.question_id is not null and (card.scored_at is null or jsonb_array_length(card.areas) >= 10) then
    return false;
  end if;
  stage_time := clock_timestamp();
  insert into public.hotspot_scorecards (question_id, areas, scored_at, stage_ids)
    values (target_question, jsonb_build_array(area), stage_time, array[stage_id])
  on conflict (question_id) do update set areas = hotspot_scorecards.areas || excluded.areas,
    scored_at = excluded.scored_at, stage_ids = hotspot_scorecards.stage_ids || excluded.stage_ids;

  insert into public.participant_points(session_id, participant_id, points, hotspot_question_id, hotspot_stage_id)
  select target_session, p.id, 2, target_question, stage_id
  from public.hotspot_pins draft join public.participants p on p.id = draft.participant_id
  where draft.question_id = target_question and p.removed_at is null and exists (
    select 1 from unnest(draft.positions) pin
    where (card.scored_at is null or (draft.pin_times ->> pin)::timestamptz > card.scored_at)
      and split_part(pin, ',', 1)::numeric between left_edge and right_edge
      and split_part(pin, ',', 2)::numeric between top_edge and bottom_edge
  );
  perform realtime.send('{}'::jsonb, 'refresh', 'hotspot:' || target_question, false);
  return true;
end;
$$;

revoke all on function public.award_hotspot_stage(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.award_hotspot_stage(uuid, uuid, uuid, jsonb) to service_role;
notify pgrst, 'reload schema';


create or replace function public.confirm_hotspot_score(target_session uuid, target_question uuid, areas jsonb, awards jsonb)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  max_pins integer;
begin
  select coalesce(q.max_pins, 1) into max_pins from public.questions q
  where q.id = target_question and q.session_id = target_session and q.hotspot_live and q.status = 'stopped'
  for update;
  if not found or jsonb_array_length(areas) not between 1 and max_pins then return false; end if;

  -- Only the first confirmation can write awards. The scorecard and every
  -- leaderboard row commit together, including when the request is retried.
  insert into public.hotspot_scorecards (question_id, areas) values (target_question, areas)
  on conflict (question_id) do nothing;
  if not found then return false; end if;

  insert into public.participant_points (session_id, participant_id, points, hotspot_question_id)
  select target_session, a.participant_id,
    2 * least(award.hits, cardinality(a.answer_values), jsonb_array_length(areas)), target_question
  from jsonb_to_recordset(awards) as award(participant_id uuid, hits integer)
  join public.answers a on a.question_id = target_question and a.participant_id = award.participant_id
  where award.hits > 0 and cardinality(a.answer_values) > 0;
  perform realtime.send('{}'::jsonb, 'refresh', 'hotspot:' || target_question, false);
  return true;
end;
$$;
revoke all on function public.confirm_hotspot_score(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.confirm_hotspot_score(uuid, uuid, jsonb, jsonb) to service_role;

create or replace function public.repeat_assignment(target_session uuid, target_question uuid, request_id uuid)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  q public.questions%rowtype; source public.questions%rowtype;
  quiz public.quizzes%rowtype; item public.quiz_items%rowtype;
  old_quiz uuid; old_item uuid; new_quiz uuid;
begin
  perform 1 from public.sessions where id=target_session and status='active' for update;
  if not found then raise exception '課堂已結束。'; end if;
  select * into q from public.questions where session_id=target_session and repeat_request_id=request_id;
  if found then return to_jsonb(q); end if;
  select * into source from public.questions where id=target_question and session_id=target_session;
  if not found then raise exception '找不到題目。'; end if;
  q:=source;
  q.hotspot_pins_paused:=false;
  q.id:=gen_random_uuid(); q.repeat_request_id:=request_id;
  q.repeat_root_id:=coalesce(source.repeat_root_id,source.id);
  select coalesce(max(repeat_number),1)+1 into q.repeat_number from public.questions
    where id=q.repeat_root_id or repeat_root_id=q.repeat_root_id;
  select title into q.title from public.questions where id=q.repeat_root_id;
  q.title:=coalesce(q.title,source.title);
  q.status:='active'; q.created_at:=now(); q.started_at:=now(); q.stopped_at:=null;
  q.assignment_audience:=source.target_participant_ids;
  if q.board_revealed_at is not null then q.board_revealed_at:=now(); end if;
  if source.type <> 'send_screen' then
    update public.questions set status='stopped',stopped_at=now()
      where session_id=target_session and status='active' and type<>'board';
  end if;
  insert into public.questions select q.* returning * into q;
  insert into public.reading_passages
    select (jsonb_populate_record(null::public.reading_passages,
      to_jsonb(p)||jsonb_build_object('id',gen_random_uuid(),'question_id',q.id))).*
    from public.reading_passages p where p.question_id=source.id;
  insert into public.teaching_pairs(question_id,participant_a,participant_b,material_a,material_b)
    select q.id,participant_a,participant_b,material_a,material_b from public.teaching_pairs where question_id=source.id;
  if q.type='custom_quiz' then
    select * into quiz from public.quizzes where question_id=source.id;
    if not found or not exists(select 1 from public.quiz_items where quiz_id=quiz.id) then
      raise exception '測驗尚未出題完成，請稍後重試。';
    end if;
    old_quiz:=quiz.id; quiz.id:=gen_random_uuid(); new_quiz:=quiz.id;
    quiz.question_id:=q.id; quiz.created_at:=now();
    insert into public.quizzes select quiz.*;
    for item in select * from public.quiz_items where quiz_id=old_quiz order by position loop
      old_item:=item.id; item.id:=gen_random_uuid(); item.quiz_id:=new_quiz; item.created_at:=now();
      insert into public.quiz_items select item.*;
      insert into public.quiz_item_keys(item_id,accepted_answers,rubric)
        select item.id,accepted_answers,rubric from public.quiz_item_keys where item_id=old_item;
    end loop;
  end if;
  update public.sessions set current_question_id=case when q.type='send_screen'
      then coalesce((select id from public.questions where session_id=target_session and status='active'
        and type not in ('send_screen','board') order by created_at desc limit 1),q.id) else q.id end,
    board_question_id=case when q.type='board' then q.id else board_question_id end where id=target_session;
  return to_jsonb(q);
end; $$;
revoke all on function public.repeat_assignment(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.repeat_assignment(uuid,uuid,uuid) to service_role;

alter table public.quizzes drop constraint if exists quizzes_total_points_check;
alter table public.quizzes alter column total_points type numeric(10,2);
alter table public.quizzes add constraint quizzes_total_points_check check (total_points >= 0);
alter table public.quiz_items add column if not exists allow_multiple boolean not null default false;
alter table public.quiz_items drop constraint if exists quiz_items_position_check;
alter table public.quiz_items add constraint quiz_items_position_check check (position between 1 and 100);
alter table public.quiz_items drop constraint if exists quiz_items_prompt_text_check;
alter table public.quiz_items add constraint quiz_items_prompt_text_check check (char_length(prompt_text) between 1 and 12000);
alter table public.quiz_items drop constraint if exists quiz_items_points_check;
alter table public.quiz_items alter column points type numeric(10,2);
alter table public.quiz_items add constraint quiz_items_points_check check (points >= 0);
alter table public.quiz_attempts drop constraint if exists quiz_attempts_total_score_check;
alter table public.quiz_attempts drop constraint if exists quiz_attempts_max_score_check;
alter table public.quiz_attempts alter column max_score type numeric(10,2), alter column total_score type numeric(10,2);
alter table public.quiz_attempts add constraint quiz_attempts_max_score_check check (max_score >= 0);
alter table public.quiz_attempts add constraint quiz_attempts_total_score_check check (total_score between 0 and max_score);
alter table public.quiz_item_answers alter column score type numeric(10,2);

alter table public.quizzes add column if not exists survey_description text;
alter table public.quiz_items add column if not exists survey_details jsonb;
create or replace function public.submit_classroom_survey(
  target_session uuid, target_question uuid, target_quiz uuid, actor uuid,
  participant_display_name text, attempt_id uuid, responses jsonb
) returns jsonb language plpgsql set search_path = '' as $$
declare
  activity public.questions%rowtype;
  attempt public.quiz_attempts%rowtype;
begin
  perform 1 from public.sessions where id = target_session and status = 'active' for share;
  if not found then raise exception '問卷已停止填答。'; end if;
  select * into activity from public.questions
    where id = target_question and session_id = target_session and status = 'active' for share;
  if not found or (activity.target_participant_ids is not null and not (actor = any(activity.target_participant_ids))) then
    raise exception '問卷已停止填答。';
  end if;
  if activity.answer_seconds is not null and activity.started_at is not null
    and clock_timestamp() > activity.started_at + make_interval(secs => activity.answer_seconds + 3) then
    raise exception '填答時間已結束。';
  end if;
  if not exists (select 1 from public.quizzes where id = target_quiz and question_id = target_question and not graded and survey_description is not null) then
    raise exception '找不到可填答的問卷。';
  end if;
  insert into public.quiz_attempts(id, session_id, question_id, quiz_id, participant_id, participant_name, status, max_score)
    values (attempt_id, target_session, target_question, target_quiz, actor, participant_display_name, 'submitted', 0)
    returning * into attempt;
  insert into public.quiz_item_answers(attempt_id, item_id, answer_text, answer_values)
    select attempt_id, r.item_id, r.answer_text, r.answer_values
    from jsonb_to_recordset(responses) as r(item_id uuid, answer_text text, answer_values text[]);
  insert into public.answers(session_id, question_id, participant_id, participant_name, answer_text)
    values (target_session, target_question, actor, participant_display_name, '[問卷已送出]');
  return to_jsonb(attempt);
end;
$$;
revoke all on function public.submit_classroom_survey(uuid,uuid,uuid,uuid,text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.submit_classroom_survey(uuid,uuid,uuid,uuid,text,uuid,jsonb) to service_role;
notify pgrst, 'reload schema';

create or replace function public.score_recording_manually(target_session uuid, target_response uuid, mark integer)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  response public.audio_responses%rowtype;
begin
  if mark is null or mark not between 0 and 100 then return false; end if;
  update public.audio_responses ar
    set score = mark, analysis_status = 'success', analyzed_at = now(), error_message = null
    from public.questions q
    where ar.id = target_response and ar.session_id = target_session and ar.question_id = q.id
      and q.session_id = target_session and q.type in ('pronunciation', 'oral_response') and not q.audio_ai_grading
    returning ar.* into response;
  if not found then return false; end if;
  update public.answers set answer_text = '[錄音評分完成]', is_correct = null
    where question_id = response.question_id and participant_id = response.participant_id;
  return true;
end;
$$;
revoke all on function public.score_recording_manually(uuid,uuid,integer) from public, anon, authenticated;
grant execute on function public.score_recording_manually(uuid,uuid,integer) to service_role;
notify pgrst, 'reload schema';
