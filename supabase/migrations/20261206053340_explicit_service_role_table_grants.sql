-- Supabase projects can create public tables without automatic Data API grants.
-- Existing releases can run this block to repair their own tables in place.
grant usage on schema public to service_role;
do $$
declare
  app_table text;
begin
  foreach app_table in array array[
    'ai_summaries', 'answers', 'audio_responses', 'board_posts', 'board_reactions',
    'bopomofo_readings', 'caption_segments', 'exit_tickets', 'file_responses', 'grammar_notes',
    'handwriting_checks', 'learning_translations', 'listening_clips', 'messages', 'participant_points',
    'participant_session_keys', 'participants', 'presenter_session_keys', 'questions', 'quiz_attempts',
    'quiz_item_answers', 'quiz_item_keys', 'quiz_item_tries', 'quiz_items', 'quizzes',
    'reading_passages', 'screenshots', 'session_events', 'sessions', 'shared_contents',
    'shared_files', 'teaching_pairs', 'writing_coach_turns'
  ] loop
    if to_regclass(format('public.%I', app_table)) is not null then
      execute format('grant select, insert, update, delete on table public.%I to service_role', app_table);
    end if;
  end loop;
end;
$$;
notify pgrst, 'reload schema';
