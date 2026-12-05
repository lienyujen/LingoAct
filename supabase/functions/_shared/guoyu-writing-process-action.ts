import { jsonResponse } from './ai.ts'
import { GUOYU_WRITING_PROCESS, MAX_STARTING_PARAGRAPHS, WRITING_GENRES, WRITING_SCOPES } from './guoyu-writing-process.ts'
import { guoyuWritingRubric } from './guoyu-writing-rubric.ts'
import type { getAdminClient } from './supabase.ts'

type Db = ReturnType<typeof getAdminClient>

function field(value: unknown, limit: number) {
  return typeof value === 'string' && value.trim().length <= limit ? value.trim() : ''
}

function check(error: { message: string } | null) {
  if (error) throw new Error(error.message)
}

export async function createGuoyuWritingProcess(db: Db, sessionId: string, input: Record<string, unknown>) {
  const { data: session, error } = await db.from('sessions')
    .select('status, teaching_language, level_framework, level_code, current_question_id').eq('id', sessionId).single()
  check(error)
  const rubric = guoyuWritingRubric(session.teaching_language, session.level_framework, session.level_code)
  if (session.status !== 'active' || !rubric) {
    return jsonResponse({ message: '請在進行中的國語文班級派送寫作任務。' }, 400)
  }
  const modern = input.paragraphCount !== undefined
  const task = field(input.task, modern ? 2000 : 1000)
  const paragraphCount = input.paragraphCount
  if (!task || typeof input.coaching !== 'boolean' || (modern &&
    (typeof paragraphCount !== 'number' || !Number.isInteger(paragraphCount) || paragraphCount < 1 || paragraphCount > MAX_STARTING_PARAGRAPHS))) {
    return jsonResponse({ message: '請填寫寫作指令，並選擇有效的段落數。' }, 400)
  }

  const hints = modern && Array.isArray(input.paragraphHints)
    ? input.paragraphHints.slice(0, Number(paragraphCount)).map((hint) => field(hint, 250))
    : []
  let direction = ''
  if (!modern) {
    const audience = field(input.audience, 100)
    const purpose = field(input.purpose, 150)
    const genre = field(input.genre, 10)
    const scope = field(input.scope, 20)
    const criterion = rubric.criteria.find(([name]) => name === field(input.focus, 30))
    if (!audience || !purpose || !WRITING_GENRES.includes(genre) || !WRITING_SCOPES.includes(scope) || !criterion) {
      return jsonResponse({ message: '請核對讀者、目的、文體、練習範圍與觀察重點。' }, 400)
    }
    direction = [`寫給${audience}`, `寫作目的為${purpose}`, `練習${genre}，範圍為${scope}。`,
      `本次觀察「${criterion[0]}」\n${criterion[2]}`].join('\n')
  }
  const id = crypto.randomUUID()
  const quizId = crypto.randomUUID()
  const title = input.coaching ? '國語文寫作練習' : '國語文寫作評量'
  try {
    check((await db.from('questions').insert({ id, session_id: sessionId, type: 'custom_quiz', status: 'draft', title })).error)
    check((await db.from('quizzes').insert({
      id: quizId, session_id: sessionId, question_id: id, title, direction,
      requested_type: GUOYU_WRITING_PROCESS, requested_count: 1, graded: false, coaching: input.coaching,
    })).error)
    check((await db.from('quiz_items').insert({
      id: crypto.randomUUID(), quiz_id: quizId, position: 1, type: 'short_answer', prompt_text: task, points: 100,
      pair_prompts: modern ? [`paragraphs:${paragraphCount}`, ...hints] : [],
    })).error)
    check((await db.rpc('publish_teaching_question', {
      target_session: sessionId, target_question: id, expected_current: session.current_question_id,
    })).error)
  } catch (failure) {
    await db.from('questions').delete().eq('id', id).eq('status', 'draft')
    throw failure
  }
  return jsonResponse({ questionId: id })
}
