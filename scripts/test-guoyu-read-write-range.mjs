import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.startsWith('npm:@supabase/supabase-js@') ? '@supabase/supabase-js' : specifier, context)
  },
})

const museum = [
  '下週三上午九點參觀博物館。',
  '請於八點四十五分在校門口集合，並攜帶學生證。',
]

test('Guoyu dispatch and submission keep original line breaks and support more than eight quotes', async (t) => {
  const session = {
    id: crypto.randomUUID(), status: 'active', teaching_language: 'guoyu',
    level_framework: 'guoyu108', level_code: 'g4', current_question_id: null,
  }
  const student = { id: crypto.randomUUID(), session_id: session.id, name: '測試學生' }
  const originalFetch = globalThis.fetch
  const originalDeno = globalThis.Deno
  let handler, quiz, question, items, attempt, responses
  globalThis.Deno = {
    env: { get: key => ({ SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'test-service' })[key] },
    serve: callback => { handler = callback },
  }
  t.after(() => {
    globalThis.fetch = originalFetch
    globalThis.Deno = originalDeno
  })
  const db = {
    from(table) {
      return {
        select() { return this },
        eq() { return this },
        single: async () => ({ data: session, error: null }),
        insert: async (row) => {
          if (table === 'questions') question = row
          if (table === 'quizzes') quiz = row
          if (table === 'quiz_items') items = row
          return { error: null }
        },
      }
    },
    rpc: async (name, input) => {
      assert.equal(name, 'publish_teaching_question')
      assert.equal(input.target_question, question.id)
      question.status = 'active'
      return { error: null }
    },
  }
  globalThis.fetch = async (url, options) => {
    const target = new URL(url)
    assert.equal(target.hostname, 'example.supabase.co')
    const table = target.pathname.split('/').at(-1)
    const body = options.body && JSON.parse(options.body)
    if (table === 'participant_session_keys') return Response.json({ participants: student })
    if (table === 'questions') return Response.json(question)
    if (table === 'quizzes') return Response.json(quiz)
    if (table === 'sessions') return Response.json(session)
    if (table === 'quiz_items') return Response.json(items)
    if (table === 'writing_coach_turns') return Response.json(null)
    if (table === 'quiz_attempts') {
      if (body) attempt = { ...attempt, ...body }
      return Response.json(attempt)
    }
    if (table === 'quiz_item_answers') responses = body
    assert.ok(['quiz_item_answers', 'answers'].includes(table), table)
    return new Response(null, { status: 204 })
  }

  const { guoyuReadWrite } = await import('../supabase/functions/_shared/guoyu-read-write-actions.ts')
  await import('../supabase/functions/participant-action/index.ts')
  const dispatch = (source, paragraphs, count, evidence) => guoyuReadWrite(db, session.id, {
    action: 'guoyu_read_write_dispatch', source, paragraphs, quoteCount: count,
    reading: '比較參觀時間和集合時間，並說出各自的用途。',
    writing: '寫一則行前提醒給同學。', guide: '兩個時間各對應一項活動。', evidence, confirmed: true,
  })
  const submit = values => handler(new Request('https://example.supabase.co/functions/v1/participant-action', {
    method: 'POST', body: JSON.stringify({
      action: 'submit_custom_quiz', sessionId: session.id, questionId: question.id, participantId: student.id, participantToken: 't'.repeat(32),
      answers: [
        { itemId: items[0].id, answerText: '九點開始參觀，八點四十五分要先集合。', answerValues: values },
        { itemId: items[1].id, answerText: '記得在八點四十五分到校門口集合。' },
      ],
    }),
  }))

  const source = museum.join('\n')
  let result = await dispatch(source, [0], 1, [museum[0]])
  assert.equal(result.status, 200, await result.clone().text())
  assert.deepEqual(items[0].options, [museum[0]])
  result = await dispatch(source, [0, 1], 1, [museum[1]])
  assert.equal(result.status, 200, await result.clone().text())
  assert.deepEqual(items[0].options, museum)
  assert.deepEqual(items[0].pair_prompts, ['1'])

  result = await dispatch(source, [1, 0], 2, museum)
  assert.equal(result.status, 200, await result.clone().text())
  assert.equal(quiz.direction, source)
  assert.deepEqual(items[0].options, museum)
  assert.deepEqual(items[0].pair_prompts, ['2'])
  assert.equal((await submit(['0'])).status, 400)
  assert.equal((await submit(['0', '0'])).status, 400)
  result = await submit(['0', '1'])
  assert.equal(result.status, 200, await result.clone().text())
  assert.deepEqual(responses[0].answer_values, museum)
  assert.equal(responses[0].answer_text, '九點開始參觀，八點四十五分要先集合。')

  const extended = [...museum, ...Array.from({ length: 7 }, (_, i) => `博物館參觀事項第 ${i + 1} 點。`)]
  result = await dispatch(extended.join('\n'), extended.map((_, i) => i), extended.length, extended)
  assert.equal(result.status, 200, await result.clone().text())
  result = await submit(extended.map((_, i) => String(i)))
  assert.equal(result.status, 200, await result.clone().text())
  assert.deepEqual(responses[0].answer_values, extended)
})
