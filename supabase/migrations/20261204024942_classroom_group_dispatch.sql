alter table public.questions add column if not exists target_participant_ids uuid[];

create schema if not exists lingoact_private;
grant usage on schema lingoact_private to anon, authenticated;

create or replace function lingoact_private.valid_group_member(target_session uuid, target_participant uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.participant_session_keys k
    join public.participants p on p.id = k.participant_id
    where p.id = target_participant and p.session_id = target_session and p.removed_at is null
      and k.token_hash = encode(sha256(convert_to(
        nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-lingoact-participant-token',
        'UTF8'
      )), 'hex')
  );
$$;
revoke all on function lingoact_private.valid_group_member(uuid, uuid) from public;
grant execute on function lingoact_private.valid_group_member(uuid, uuid) to anon, authenticated;

drop policy if exists "answer assigned questions" on public.answers;
create policy "answer assigned questions" on public.answers as restrictive for insert
to anon, authenticated
with check (exists (
  select 1 from public.questions q
  where q.id = answers.question_id and q.session_id = answers.session_id
    and (q.target_participant_ids is null or (
      answers.participant_id = any(q.target_participant_ids)
      and lingoact_private.valid_group_member(answers.session_id, answers.participant_id)
    ))
));

drop policy if exists "post to assigned boards" on public.board_posts;
create policy "post to assigned boards" on public.board_posts as restrictive for insert
to anon, authenticated
with check (exists (
  select 1 from public.questions q
  where q.id = board_posts.question_id and q.session_id = board_posts.session_id
    and (q.target_participant_ids is null or (
      board_posts.participant_id = any(q.target_participant_ids)
      and lingoact_private.valid_group_member(board_posts.session_id, board_posts.participant_id)
    ))
));

drop policy if exists "read ungrouped board posts" on public.board_posts;
create policy "read ungrouped board posts" on public.board_posts as restrictive for select
to anon, authenticated
using (exists (
  select 1 from public.questions q
  where q.id = board_posts.question_id and q.session_id = board_posts.session_id
    and q.target_participant_ids is null
));

-- Broadcast an invalidation hint. Post contents stay behind the member check.
create or replace function lingoact_private.notify_group_board_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  changed jsonb;
  board_id uuid;
begin
  if TG_OP = 'DELETE' then changed := to_jsonb(OLD); else changed := to_jsonb(NEW); end if;
  if TG_TABLE_NAME = 'board_posts' then
    board_id := (changed->>'question_id')::uuid;
  else
    select question_id into board_id from public.board_posts where id = (changed->>'post_id')::uuid;
  end if;
  if exists (select 1 from public.questions where id = board_id and target_participant_ids is not null) then
    perform realtime.send('{}'::jsonb, 'refresh', 'group-board:' || board_id, false);
  end if;
  return null;
end;
$$;
revoke all on function lingoact_private.notify_group_board_change() from public, anon, authenticated;

drop trigger if exists group_board_refresh on public.board_posts;
create trigger group_board_refresh after insert or update or delete on public.board_posts
for each row execute function lingoact_private.notify_group_board_change();

drop trigger if exists group_board_refresh on public.board_reactions;
create trigger group_board_refresh after insert or delete on public.board_reactions
for each row execute function lingoact_private.notify_group_board_change();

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

create or replace function public.assignment_progress(target_session uuid, target_question uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  with q as (select * from public.questions where id=target_question and session_id=target_session),
  submitted as (
    select a.participant_id from public.answers a join q on q.id=a.question_id
    union select a.participant_id from public.audio_responses a join q on q.id=a.question_id
    union select a.participant_id from public.file_responses a join q on q.id=a.question_id
    union select a.participant_id from public.quiz_attempts a join q on q.id=a.question_id
    union select a.participant_id from public.board_posts a join q on q.id=a.question_id where a.reply_to is null and a.deleted_at is null
    union select a.participant_a from public.teaching_pairs a join q on q.id=a.question_id where a.submitted_at is not null
    union select a.participant_b from public.teaching_pairs a join q on q.id=a.question_id where a.submitted_at is not null and a.participant_b is not null
  )
  select jsonb_build_object('questionId',q.id,'status',q.status,'type',q.type,'round',q.repeat_number,
    'expectedIds',coalesce((select jsonb_agg(p.id) from public.participants p where p.session_id=target_session
      and p.removed_at is null and (q.teaching_mode is distinct from 'pair' or exists (select 1 from public.teaching_pairs a where a.question_id=q.id and p.id in (a.participant_a,a.participant_b))) and (case when q.target_participant_ids is not null then p.id=any(q.target_participant_ids) else (p.id=any(q.assignment_audience) or (q.assignment_audience is null and p.joined_at<=q.created_at)
        or p.joined_at between q.created_at and coalesce(q.stopped_at,now()) or p.id in(select participant_id from submitted)) end)), '[]'::jsonb),
    'submittedIds',coalesce((select jsonb_agg(participant_id) from submitted where q.target_participant_ids is null or participant_id=any(q.target_participant_ids)),'[]'::jsonb)) from q;
$$;
revoke all on function public.assignment_progress(uuid,uuid) from public,anon,authenticated;
grant execute on function public.assignment_progress(uuid,uuid) to service_role;

notify pgrst, 'reload schema';
alter table public.sessions add column if not exists classroom_groups jsonb;
alter table public.sessions add column if not exists classroom_group_revision integer not null default 0;

create or replace function public.change_classroom_groups(
  target_session uuid, actor uuid, operation text, input jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  state jsonb;
  item jsonb;
  group_id text := input->>'id';
  label text;
  label_key text;
  icon text;
begin
  select classroom_groups into state from public.sessions
  where id=target_session and status='active' for update;
  if not found then raise exception '課程已結束。'; end if;
  state := coalesce(state, '{"groups": [], "members": {}, "chosen": {}, "round": null, "allowCustom": false}'::jsonb);

  if actor is not null then
    if operation <> 'choose' or not exists (
      select 1 from public.participants where id=actor and session_id=target_session and removed_at is null
    ) then raise exception '學員無法操作分組。'; end if;
    if state->>'round' is null or state->>'round' is distinct from input->>'round' then
      raise exception '這一輪選組已結束。';
    end if;
    if (state->'chosen') ? actor::text then return state; end if;
    if group_id is null and not (state->>'allowCustom')::boolean then raise exception '老師尚未開放自訂組名。'; end if;
  elsif operation = 'choose' then raise exception '缺少學員身分。';
  end if;

  if operation in ('add','rename') or (operation='choose' and group_id is null) then
    label := btrim(regexp_replace(normalize(coalesce(input->>'name',''), NFKC), '[[:space:]]+', ' ', 'g'));
    if char_length(label) not between 1 and 32 then raise exception '組名請輸入 1 到 32 個字。'; end if;
    label_key := lower(label);
    select value into item from jsonb_array_elements(state->'groups')
      where lower(value->>'name')=label_key and (operation<>'rename' or value->>'id'<>group_id);
    if found then
      if operation <> 'choose' then raise exception '這個組名已存在。'; end if;
      group_id := item->>'id';
    elsif operation = 'rename' then
      if not exists(select 1 from jsonb_array_elements(state->'groups') where value->>'id'=group_id) then
        raise exception '找不到此組別。';
      end if;
      state := jsonb_set(state, '{groups}', (
        select jsonb_agg(case when value->>'id'=group_id then value || jsonb_build_object('name',label,'icon',coalesce(input->>'icon', value->>'icon')) else value end order by ord)
        from jsonb_array_elements(state->'groups') with ordinality as g(value,ord)
      ));
    else
      if jsonb_array_length(state->'groups') >= 100 then raise exception '每場最多 100 組。'; end if;
      group_id := gen_random_uuid()::text;
      icon := case when actor is null then left(coalesce(nullif(input->>'icon',''),'🎨'),12) else '🌱' end;
      state := jsonb_set(state, '{groups}', (state->'groups') || jsonb_build_array(jsonb_build_object('id',group_id,'name',label,'icon',icon)));
    end if;
  end if;

  case operation
    when 'generate' then
      if jsonb_typeof(input->'groups') is distinct from 'array' then raise exception '組別資料格式不正確。'; end if;
      if jsonb_array_length(state->'groups')+jsonb_array_length(input->'groups')>100 then raise exception '每場最多 100 組。'; end if;
      for item in select value from jsonb_array_elements(input->'groups') loop
        label := btrim(regexp_replace(normalize(coalesce(item->>'name',''), NFKC), '[[:space:]]+', ' ', 'g'));
        if char_length(label) not between 1 and 32 then raise exception '組名請輸入 1 到 32 個字。'; end if;
        if exists(select 1 from jsonb_array_elements(state->'groups') where lower(value->>'name')=lower(label)) then
          raise exception '這個組名已存在。';
        end if;
        icon := left(coalesce(nullif(item->>'icon',''),'🎨'),12);
        state := jsonb_set(state, '{groups}', (state->'groups') || jsonb_build_array(
          jsonb_build_object('id',gen_random_uuid(),'name',label,'icon',icon)));
      end loop;
    when 'import' then
      if jsonb_array_length(state->'groups')>0 then return state; end if;
      if jsonb_typeof(input->'legacy') is distinct from 'object' then raise exception '舊組別資料格式不正確。'; end if;
      for item in select jsonb_build_object('name',key,'ids',value) from jsonb_each(input->'legacy') limit 100 loop
        label := btrim(regexp_replace(normalize(item->>'name', NFKC), '[[:space:]]+', ' ', 'g'));
        if char_length(label) not between 1 and 32 or jsonb_typeof(item->'ids') <> 'array' then continue; end if;
        select value->>'id' into group_id from jsonb_array_elements(state->'groups') where lower(value->>'name')=lower(label);
        if not found then
          group_id := gen_random_uuid()::text;
          state := jsonb_set(state, '{groups}', (state->'groups') || jsonb_build_array(jsonb_build_object('id',group_id,'name',label,'icon','🎨')));
        end if;
        state := jsonb_set(state, '{members}', (state->'members') || coalesce((
          select jsonb_object_agg(id::text,group_id) from public.participants
          where session_id=target_session and removed_at is null and (item->'ids') ? id::text
        ),'{}'::jsonb));
      end loop;
    when 'assign' then
      if not exists(select 1 from public.participants where id=(input->>'participantId')::uuid and session_id=target_session and removed_at is null) then raise exception '找不到此學員。'; end if;
      if group_id is null then
        state := jsonb_set(state, '{members}', (state->'members') - (input->>'participantId'));
      else
        if not exists(select 1 from jsonb_array_elements(state->'groups') where value->>'id'=group_id) then raise exception '找不到此組別。'; end if;
        state := jsonb_set(state, array['members',input->>'participantId'], to_jsonb(group_id));
      end if;
      if state->>'round' is not null then
        state := jsonb_set(state, array['chosen',input->>'participantId'], 'true'::jsonb);
      end if;
    when 'choose' then
      if not exists(select 1 from jsonb_array_elements(state->'groups') where value->>'id'=group_id) then raise exception '找不到此組別。'; end if;
      state := jsonb_set(state, array['members',actor::text], to_jsonb(group_id));
      state := jsonb_set(state, array['chosen',actor::text], 'true'::jsonb);
    when 'remove' then
      if not exists(select 1 from jsonb_array_elements(state->'groups') where value->>'id'=group_id) then
        raise exception '找不到此組別。';
      end if;
      state := jsonb_set(state, '{groups}', (select coalesce(jsonb_agg(value order by ord),'[]'::jsonb) from jsonb_array_elements(state->'groups') with ordinality as g(value,ord) where value->>'id'<>group_id));
      state := jsonb_set(state, '{members}', (select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) from jsonb_each(state->'members') where value<>to_jsonb(group_id)));
    when 'open' then
      if jsonb_array_length(state->'groups')=0 and not coalesce((input->>'allowCustom')::boolean,false) then raise exception '請先新增組別。'; end if;
      state := state || jsonb_build_object('round',gen_random_uuid(),'allowCustom',coalesce((input->>'allowCustom')::boolean,false),'chosen','{}'::jsonb);
    when 'close' then state := state || '{"round":null}'::jsonb;
    when 'add' then null;
    when 'rename' then null;
    else raise exception '不支援的分組操作。';
  end case;
  update public.sessions set classroom_groups=state, classroom_group_revision=classroom_group_revision+1 where id=target_session;
  return state;
end;
$$;
revoke all on function public.change_classroom_groups(uuid,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.change_classroom_groups(uuid,uuid,text,jsonb) to service_role;
notify pgrst, 'reload schema';
