
-- Live drafts belong to the student who made them and the teacher. The public
-- Realtime topic carries only a refresh hint, never names or coordinates.
alter table public.questions add column if not exists hotspot_live boolean not null default false;

create table if not exists public.hotspot_pins (
  question_id uuid not null references public.questions(id) on delete cascade,
  participant_id uuid not null references public.participants(id) on delete cascade,
  positions text[] not null,
  primary key (question_id, participant_id)
);
create index if not exists hotspot_pins_participant_idx on public.hotspot_pins (participant_id);

create table if not exists public.hotspot_scorecards (
  question_id uuid primary key references public.questions(id) on delete cascade,
  areas jsonb not null
);
alter table public.hotspot_pins enable row level security;
alter table public.hotspot_scorecards enable row level security;
revoke all on public.hotspot_pins, public.hotspot_scorecards from public, anon, authenticated;
grant select, insert, update, delete on public.hotspot_pins, public.hotspot_scorecards to service_role;

alter table public.participant_points
  add column if not exists hotspot_question_id uuid references public.questions(id) on delete cascade;
alter table public.participant_points drop constraint if exists participant_points_points_check;
alter table public.participant_points add constraint participant_points_points_check check (
  (hotspot_question_id is null and points between 1 and 10) or
  (hotspot_question_id is not null and points between 2 and 20 and mod(points, 2) = 0)
);
create unique index if not exists participant_points_hotspot_award_idx
  on public.participant_points (hotspot_question_id, participant_id) where hotspot_question_id is not null;

drop policy if exists "live hotspots use verified pin updates" on public.answers;
create policy "live hotspots use verified pin updates" on public.answers as restrictive for insert
to anon, authenticated with check (
  not exists (select 1 from public.questions q where q.id = question_id and q.hotspot_live)
);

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
  if not found or not q.hotspot_live or q.status <> 'active'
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
revoke all on function public.save_hotspot_pins(uuid, uuid, uuid, text[]) from public, anon, authenticated;
grant execute on function public.save_hotspot_pins(uuid, uuid, uuid, text[]) to service_role;

create or replace function lingoact_private.freeze_hotspot_pins()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if old.status = 'stopped' and new.status = 'active' then
    raise exception '已鎖定的圖上點選無法重新開放。';
  end if;

  if old.status = 'active' and new.status = 'stopped' then
    insert into public.answers (session_id, question_id, participant_id, participant_name, answer_values)
    select new.session_id, new.id, p.id, p.name, pins.positions
      from public.hotspot_pins pins
      join public.participants p on p.id = pins.participant_id
      where pins.question_id = new.id and p.removed_at is null and cardinality(pins.positions) > 0
    on conflict (question_id, participant_id) do nothing;
    perform realtime.send('{}'::jsonb, 'refresh', 'hotspot:' || new.id, false);
  end if;
  return new;
end;
$$;
revoke all on function lingoact_private.freeze_hotspot_pins() from public, anon, authenticated;
drop trigger if exists freeze_hotspot_pins on public.questions;
create trigger freeze_hotspot_pins after update of status on public.questions
for each row when (old.hotspot_live and old.status is distinct from new.status)
execute function lingoact_private.freeze_hotspot_pins();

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

notify pgrst, 'reload schema';
