alter table public.quizzes drop constraint if exists quizzes_requested_type_check;
alter table public.quizzes add constraint quizzes_requested_type_check
  check (requested_type in (
    'random', 'multiple_choice', 'fill_blank', 'short_answer', 'ordering',
    'matching', 'writing', 'flashcard', 'picture_ordering', 'picture_writing',
    'guoyu_read_write', 'guoyu_writing_process'
  ));
