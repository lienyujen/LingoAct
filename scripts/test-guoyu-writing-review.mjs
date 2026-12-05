import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.startsWith('npm:@supabase/supabase-js@') ? '@supabase/supabase-js' : specifier, context)
  },
})

test('both Guoyu writing and screenshot writing pass the full article into post-submit review', async (t) => {
  const sessionId = crypto.randomUUID(), questionId = crypto.randomUUID()
  const participantId = crypto.randomUUID(), quizId = crypto.randomUUID()
  const itemId = crypto.randomUUID(), attemptId = crypto.randomUUID()
  const originalDraft = '我以其去過博物館。\n\n我看見了很大的恐龍。'
  const revised = '我以前去過博物館。\n\n我看見了很大的恐龍。'
  const classRow = { teaching_language: 'guoyu', level_framework: 'guoyu108', level_code: 'g6', system_language: 'zh-TW' }
  let handler, reviewWrite, requestToCoach, setting
  const previousDeno = globalThis.Deno, previousFetch = globalThis.fetch
  t.after(() => { globalThis.Deno = previousDeno; globalThis.fetch = previousFetch })
  globalThis.Deno = {
    serve: fn => { handler = fn },
    env: { get: key => ({ SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'test-role', GEMINI_API_KEY: 'test-key' })[key] },
  }
  globalThis.fetch = async (url, options) => {
    const target = new URL(url)
    if (target.hostname === 'generativelanguage.googleapis.com') {
      const payload = JSON.parse(options.body)
      requestToCoach = JSON.parse(payload.contents[0].parts[0].text)
      const response = {
        fields: [{ item_id: itemId, feedback_zh_tw: '清楚交代參觀經驗。', feedback_en: 'You described the visit clearly.' }],
        overall_zh_tw: '檢查時間用詞。', overall_en: 'Check how you express time.', score: 90,
        revised_composition: revised, revision_notes: [{ before: '以其', after: '以前', why: '表示過去的時間。' }],
      }
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(response) }] } }] })
    }
    assert.equal(target.hostname, 'example.supabase.co')
    const table = target.pathname.split('/').at(-1)
    if (options.method === 'PATCH') {
      if (table === 'quiz_attempts') reviewWrite = JSON.parse(options.body)
      return new Response(null, { status: 204 })
    }
    if (table === 'presenter_session_keys') return Response.json({ session_id: sessionId })
    if (table === 'sessions') return Response.json(classRow)
    if (table === 'quizzes') return Response.json({ graded: false, direction: '', requested_type: setting })
    if (table === 'quiz_items') return Response.json([{ id: itemId, prompt_text: '寫參觀博物館的經驗', position: 1 }])
    if (table === 'quiz_item_answers') return Response.json([{ id: crypto.randomUUID(), item_id: itemId, answer_text: originalDraft }])
    assert.equal(table, 'quiz_attempts')
    return Response.json({ id: attemptId, session_id: sessionId, quiz_id: quizId, participant_id: participantId, question_id: questionId, composition: null })
  }
  await import('../supabase/functions/presenter-action/index.ts')
  for (setting of ['guoyu_writing_process', 'writing']) {
    const response = await handler(new Request('https://example.supabase.co/functions/v1/presenter-action', {
      method: 'POST', body: JSON.stringify({ action: 'analyze_writing_attempt', sessionId, presenterToken: 't'.repeat(32), attemptId }),
    }))
    assert.equal(response.status, 200, await response.clone().text())
    assert.equal(requestToCoach.composition, originalDraft)
    assert.equal(reviewWrite.composition, originalDraft)
    assert.equal(reviewWrite.revision.zh_tw, revised)
  }
})
