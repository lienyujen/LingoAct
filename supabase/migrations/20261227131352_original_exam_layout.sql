alter table public.quizzes add column if not exists original_exam jsonb;

alter table public.questions drop constraint if exists questions_answer_seconds_check;
alter table public.questions add constraint questions_answer_seconds_check
  check (answer_seconds is null or answer_seconds between 5 and 10800);

create or replace function public.publish_previewed_quiz(
  target_session uuid, question_id uuid, draft jsonb, targets uuid[], answer_time integer
) returns jsonb language plpgsql set search_path = '' as $$
declare
  activity public.questions%rowtype;
  quiz_id uuid := gen_random_uuid();
  file_id uuid := nullif(draft->>'sourceFileId', '')::uuid;
  source_text text := draft->>'sourceText';
  screenshot_path text := draft->'screenshot'->>'storagePath';
  screenshot_id uuid;
  item jsonb;
  item_id uuid;
  position integer := 0;
  points numeric;
  opened_at timestamptz;
begin
  -- Serialize a publish or a retry with other publishes for the same lesson.
  perform 1 from public.sessions where id=target_session and status='active' for update;
  if not found then raise exception 'Classroom is no longer active'; end if;

  select q.* into activity from public.questions q where q.id=question_id;
  if found then
    if activity.session_id <> target_session or activity.type <> 'custom_quiz' then
      raise exception 'Invalid quiz identifier';
    end if;
    return to_jsonb(activity);
  end if;

  if targets is not null and (
    cardinality(targets)=0 or exists (
      select 1 from unnest(targets) as t(id)
      where not exists (select 1 from public.participants p
        where p.id=t.id and p.session_id=target_session and p.removed_at is null)
    )
  ) then raise exception 'The selected students have changed'; end if;

  if file_id is not null and not exists (
    select 1 from public.shared_files f where f.id=file_id and f.session_id=target_session
  ) then raise exception 'The source file is no longer available'; end if;

  if num_nonnulls(file_id, source_text, screenshot_path) > 1
    or (source_text is not null and (btrim(source_text) = '' or char_length(source_text) > 20000)) then
    raise exception 'Invalid quiz material';
  end if;

  if screenshot_path is not null then
    if screenshot_path not in (
      format('sessions/%s/screenshots/%s.png', target_session, question_id),
      format('sessions/%s/screenshots/%s.jpg', target_session, question_id),
      format('sessions/%s/screenshots/%s.webp', target_session, question_id)
    ) or coalesce(draft->'screenshot'->>'publicUrl', '') = '' then
      raise exception 'Invalid quiz screenshot';
    end if;
    insert into public.screenshots (id, session_id, storage_path, public_url)
      values (question_id, target_session, screenshot_path, draft->'screenshot'->>'publicUrl')
      returning id into screenshot_id;
  end if;

  opened_at := clock_timestamp();
  -- The action is atomic: a bad item or a failed activation cannot stop the
  -- current activity or leave a partial quiz available to students.
  insert into public.questions (
    id, session_id, type, status, title, prompt_text, options, started_at, answer_seconds,
    target_participant_ids, assignment_audience, screenshot_id
  ) values (
    question_id, target_session, 'custom_quiz', 'draft', draft->>'title', draft->>'direction',
    '[]'::jsonb, opened_at, answer_time, targets, targets, screenshot_id
  );

  if source_text is not null then
    insert into public.reading_passages (session_id, question_id, body, source)
      values (target_session, question_id, source_text, 'pasted');
  end if;

  select sum((q->>'points')::numeric) into points from jsonb_array_elements(draft->'items') q;
  insert into public.quizzes (
    id, session_id, question_id, title, direction, requested_type, graded, total_points,
    coaching, source_file_id, survey_description, original_exam
  ) values (
    quiz_id, target_session, question_id, draft->>'title', draft->>'direction', draft->>'requestedType',
    (draft->>'graded')::boolean, points, (draft->>'coaching')::boolean, file_id, draft->>'surveyDescription', nullif(draft->'originalExam', 'null'::jsonb)
  );

  for item in select value from jsonb_array_elements(draft->'items') loop
    position := position + 1;
    item_id := gen_random_uuid();
    insert into public.quiz_items (
      id, quiz_id, position, type, prompt_text, options, pair_prompts, points,
      allow_multiple, survey_details, prompt_is_word, translations
    ) values (
      item_id, quiz_id, position, item->>'type', item->>'prompt_text', item->'options',
      item->'pair_prompts', (item->>'points')::numeric, (item->>'allow_multiple')::boolean,
      nullif(item->'survey_details','null'::jsonb), (item->>'prompt_is_word')::boolean, item->'translations'
    );
    insert into public.quiz_item_keys (item_id, accepted_answers, rubric)
      values (item_id, array(select jsonb_array_elements_text(item->'accepted_answers')), item->>'rubric');
  end loop;

  update public.questions set status='stopped', stopped_at=opened_at
    where session_id=target_session and status='active' and type<>'board';
  update public.questions set status='active' where id=question_id returning * into activity;
  update public.sessions set current_question_id=question_id where id=target_session;
  return to_jsonb(activity);
end;
$$;

revoke all on function public.publish_previewed_quiz(uuid,uuid,jsonb,uuid[],integer) from public, anon, authenticated;
grant execute on function public.publish_previewed_quiz(uuid,uuid,jsonb,uuid[],integer) to service_role;
