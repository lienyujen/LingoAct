import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerHooks } from 'node:module'
import { generateReadingPassage } from '../supabase/functions/_shared/reading.ts'
import { HSK_SYLLABUS } from '../supabase/functions/_shared/hsk-syllabus.generated.ts'
import { hskActivityReference, hskOverLevelWords, hskSenseLevel } from '../supabase/functions/_shared/hsk.ts'
import { hskReviewCeiling, hskSpokenText, hskStrictLevel, requireHskReview, reviewHsk } from '../supabase/functions/_shared/hsk-review.ts'

registerHooks({ resolve(specifier, context, next) {
  if (specifier === './classroom-sync.ts' && context.parentURL?.endsWith('/custom-quiz.ts')) {
    return { url: 'data:text/javascript,export const notifyQuizScoreChanged=()=>{}', shortCircuit: true }
  }
  return next(specifier.startsWith('npm:@supabase/supabase-js@') ? '@supabase/supabase-js' : specifier, context)
} })
const { generateCustomQuiz } = await import('../supabase/functions/_shared/custom-quiz.ts')

test('current HSK syllabus keeps all levels and separates reading from writing characters', () => {
  assert.equal(HSK_SYLLABUS.source.sha256, 'd8b6646599bc9a0c9616a4cb06d4b37461f8792f70a3171016d00fcd8eda09ad')
  assert.deepEqual(Object.values(HSK_SYLLABUS.tasks).map(tasks => tasks.length), [15, 17, 22, 30, 28, 24, 30])
  assert.equal(Object.values(HSK_SYLLABUS.writingCharacters).flat().length, 1200)
  assert.deepEqual(Object.values(HSK_SYLLABUS.topics).map(rows => rows.length), [30, 34, 54, 77, 72, 68, 92])
  assert.equal(HSK_SYLLABUS.topics[1][0].subcategory, '个人信息')
  assert.ok(HSK_SYLLABUS.vocabulary.some(row => row.word === '脚踏实地' && row.pinyin === 'jiǎotàshídì'))
  assert.match(hskActivityReference('hsk', '1'), /问答个人基本信息/u)
  assert.equal(hskActivityReference('tbcl', '1'), '')
  assert.equal(hskSenseLevel('会', 'huì', '名'), 3)
  assert.equal(hskSenseLevel('点', 'diǎn', '量', 4), 4)
})

test('strict HSK review catches higher senses and grammar and leaves stretch and Taiwan modes alone', async (t) => {
  assert.equal(hskSpokenText('小美：你好，小林。\n小林: 我是小林。', ['小美', '小林']), '你好，小林。\n我是小林。')
  assert.equal(hskStrictLevel('hsk', '7-9'), 7)
  assert.throws(() => hskStrictLevel('hsk', null), /级别/)
  assert.equal(hskStrictLevel('hsk', '2', 1), 0)
  assert.equal(hskStrictLevel('hsk', '2', 2), 0)
  assert.equal(hskReviewCeiling('hsk', '2', 1), 3)
  assert.equal(hskReviewCeiling('hsk', '2', 2), 4)
  assert.equal(hskReviewCeiling('hsk', '6', 2), 7)
  assert.deepEqual(hskOverLevelWords('他在写作业。', 4), [])
  assert.ok(hskOverLevelWords('他在写作业。', 2).some(({ word, level }) => word === '作业' && level === 3))
  assert.equal(hskStrictLevel('tbcl', '2'), 0)
  assert.equal(hskStrictLevel('tocfl', 'A2'), 0)

  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const request = JSON.parse(init.body)
    const material = JSON.parse(request.contents[0].parts[0].text)
    assert.equal(material.ceiling, 2)
    assert.ok(material.grammar.some(([level]) => level > 2))
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
      issues: [{ span: '被批评', reason: '被字句超过本级' }],
      senses: [{ word: '会', pinyin: 'huì', pos: '名', span: '这个会', level: 3 }],
    }) }] } }] })
  })
  globalThis.Deno = { env: { get: key => key === 'GEMINI_API_KEY' ? 'test-fixture' : undefined } }
  try {
    const issues = await reviewHsk('这个会很长。他被批评。', 2)
    assert.ok(issues.some(issue => issue.includes('属 HSK 3')))
    assert.ok(issues.some(issue => issue.includes('被字句')))
    assert.throws(() => requireHskReview(issues), /未派送/)
    assert.doesNotThrow(() => requireHskReview([]))
    assert.deepEqual(await reviewHsk('这个会很长。他被批评。', 0), [])
    globalThis.Deno.env.get = () => undefined
    await assert.rejects(reviewHsk('你好。', 1), /无法完成/)
  } finally {
    delete globalThis.Deno
  }
})

test('strict reading rejects a second failed check and keeps the original level on retry', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const request = JSON.parse(init.body)
    const prompt = request.systemInstruction.parts[0].text
    calls.push(prompt)
    const output = prompt.startsWith('Audit')
      ? { issues: [{ span: '被批评', reason: '被字句超过本级' }], senses: [] }
      : { title: '今天', body: '他被批评了。', words: [], grammar: [] }
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }] })
  })
  globalThis.Deno = { env: { get: key => key === 'GEMINI_API_KEY' ? 'test-fixture' : undefined } }
  try {
    await assert.rejects(generateReadingPassage({
      source: '他被批评了。', direction: '', teachingLanguage: 'putonghua', levelFramework: 'hsk',
      levelCode: '1', levelStretch: 0, accent: 'putonghua', locales: [],
    }), /未派送.*被字句/)
    assert.equal(calls.length, 4)
    assert.match(calls[2], /HSK 1/)
    assert.match(calls[2], /Rewrite all of these HSK violations/)
  } finally {
    delete globalThis.Deno
  }
})

test('strict custom quiz audits distractors, retries, and only returns the reviewed version', async t => {
  let generated = 0
  let reviewed = 0
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const request = JSON.parse(init.body)
    const prompt = request.systemInstruction.parts[0].text
    let output
    if (prompt.startsWith('Audit')) {
      const { text } = JSON.parse(request.contents[0].parts[0].text)
      reviewed += 1
      if (reviewed === 1) assert.match(text, /图书馆/)
      else assert.doesNotMatch(text, /图书馆/)
      output = { issues: reviewed === 1 ? [{ span: '图书馆', reason: '超过本级' }] : [], senses: [] }
    } else {
      generated += 1
      const distractor = generated === 1 ? '图书馆' : '学校'
      output = { title: '今天', items: [{ type: 'multiple_choice', prompt_text: '他去哪儿？',
        options: ['家', distractor], accepted_answers: ['家'] }] }
    }
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }] })
  })
  globalThis.Deno = { env: { get: key => key === 'GEMINI_API_KEY' ? 'test-fixture' : undefined } }
  try {
    const quiz = await generateCustomQuiz({ sourceText: '他回家了。', direction: '读课文', requestedCount: 1,
      requestedType: 'multiple_choice', teachingTrack: 'putonghua', levelFramework: 'hsk', levelCode: '1' })
    assert.deepEqual([...quiz.items[0].options].sort(), ['学校', '家'].sort())
    assert.equal(generated, 2)
    assert.equal(reviewed, 2)
  } finally {
    delete globalThis.Deno
  }
})

test('listening endpoint retries failed HSK checks and returns a teacher-visible rejection', async t => {
  const env = {
    GEMINI_API_KEY: 'test-fixture', SUPABASE_URL: 'https://database.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  }
  let handler
  globalThis.Deno = { env: { get: key => env[key] }, serve: callback => { handler = callback } }
  let generationCalls = 0
  let reviewCalls = 0
  const cache = new Map()
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (url.hostname === 'database.invalid') {
      if (url.pathname.endsWith('/learning_translations')) {
        const key = url.searchParams.get('source_hash')?.slice(3)
        if (!init?.method || init.method === 'GET') return Response.json(cache.has(key) ? [cache.get(key)] : [])
        const body = JSON.parse(init.body)
        if (init.method === 'POST') {
          cache.set(body.source_hash, body)
          return Response.json({ claim_token: body.claim_token }, { status: 201 })
        }
        cache.set(key, { ...cache.get(key), ...body })
        return new Response(null, { status: 204 })
      }
      if (url.pathname.endsWith('/presenter_session_keys')) return Response.json([{ session_id: 'session' }])
      if (url.pathname.endsWith('/sessions')) return Response.json({ teaching_language: 'putonghua', level_framework: 'hsk', level_code: '1' })
      if (url.pathname.endsWith('/screenshots')) return Response.json([{ public_url: 'https://image.invalid/source.png' }])
    }
    if (url.hostname === 'image.invalid') return new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } })
    if (url.hostname !== 'generativelanguage.googleapis.com') throw new Error(url.href)
    const prompt = JSON.parse(init.body).systemInstruction.parts[0].text
    const reviewing = prompt.startsWith('Audit')
    if (reviewing) reviewCalls += 1
    else generationCalls += 1
    const output = reviewing
      ? { issues: [{ span: '被批评', reason: '被字句超过本级' }], senses: [] }
      : { transcript: '他被批评了。', speakers: [], speaker_genders: [], script: 'simplified' }
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }] })
  })
  try {
    await import('../supabase/functions/analyze-listening-source/index.ts')
    const response = await handler(new Request('https://test.invalid', {
      method: 'POST', body: JSON.stringify({ sessionId: 'session', presenterToken: 'token', screenshotId: 'image' }),
    }))
    const result = await response.json()
    assert.equal(response.status, 422, result.message)
    assert.match(result.message, /未派送.*被字句/)
    assert.equal(generationCalls, 2)
    assert.equal(reviewCalls, 1)
  } finally {
    delete globalThis.Deno
  }
})

test('accepted reading preserves the official contextual band in its vocabulary annotation', async t => {
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { systemInstruction } = JSON.parse(init.body)
    const prompt = systemInstruction.parts[0].text
    const output = prompt.startsWith('Audit')
      ? { issues: [], senses: [{ word: '会', pinyin: 'huì', pos: '名', span: '这个会', level: 3 }] }
      : prompt.includes('給詞類')
        ? { words: [{ word: '会', pos: '名词', gloss: { en: 'meeting' } }] }
        : { title: '今天', body: '这个会很长。', grammar: [], words: [
            { text: '这', pinyin: 'zhè' }, { text: '个', pinyin: 'gè' }, { text: '会', pinyin: 'huì' },
            { text: '很', pinyin: 'hěn' }, { text: '长', pinyin: 'cháng' }, { text: '。', pinyin: '' },
          ] }
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }] })
  })
  globalThis.Deno = { env: { get: key => key === 'GEMINI_API_KEY' ? 'test-fixture' : undefined } }
  try {
    const passage = await generateReadingPassage({
      source: '这个会很长。', direction: '', teachingLanguage: 'putonghua', levelFramework: 'hsk',
      levelCode: '3', levelStretch: 0, accent: 'putonghua', locales: [],
    })
    assert.deepEqual(passage.vocabulary.find(entry => entry.word === '会'), {
      word: '会', level: 3, pos: '名词', gloss: { en: 'meeting' }, hsk_contextual_level: 3,
    })
  } finally {
    delete globalThis.Deno
  }
})

test('exact fill answers score locally, while non-matching variants still go to AI', async (t) => {
  globalThis.Deno = { env: { get: key => ({ SUPABASE_URL: 'https://database.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fixture', GEMINI_API_KEY: 'fixture' })[key] } }
  let responses = ['学校', '饭馆']
  let requests = []
  const saved = {}
  t.mock.method(globalThis, 'fetch', async (raw, init) => {
    const url = new URL(raw)
    if (url.hostname !== 'database.invalid') {
      const { contents } = JSON.parse(init.body)
      requests.push(JSON.parse(contents[0].parts[0].text).items.map(item => item.item_id))
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
        evaluations: [{ item_id: 'i2', score: 40, feedback_zh_tw: '意思相近。', feedback_en: 'Close in meaning.' }],
      }) }] } }] })
    }
    const table = url.pathname.split('/').at(-1)
    if (url.pathname.includes('/realtime/')) return Response.json({ success: true })
    if (init.method === 'PATCH') {
      saved[table + ':' + (url.searchParams.get('id') || '')] = JSON.parse(init.body)
      return new Response(null, { status: 204 })
    }
    return Response.json({
      quiz_attempts: { id: 'attempt', quiz_id: 'quiz', question_id: 'question', participant_id: 'learner' },
      quizzes: { graded: true, requested_type: 'fill_blank', session_id: 'class', direction: '' },
      sessions: { teaching_language: 'putonghua', guidance_language: 'zh-CN', level_framework: 'hsk', level_code: '2' },
      quiz_items: [1,2].map(i => ({ id: 'i'+i, type: 'fill_blank', prompt_text: '他去哪里？', points: 50 })),
      quiz_item_answers: responses.map((answer_text,i) => ({ id:'a'+(i+1), item_id:'i'+(i+1), answer_text })),
      quiz_item_keys: ['学校','饭馆'].map((answer,i) => ({ item_id:'i'+(i+1), accepted_answers:[answer] })),
    }[table] || [])
  })
  try {
    const { gradeCustomQuizAttempt } = await import('../supabase/functions/_shared/custom-quiz.ts')
    await gradeCustomQuizAttempt('attempt')
    assert.deepEqual(requests, [])
    assert.equal(saved['quiz_attempts:eq.attempt'].total_score, 100)
    assert.equal(saved['quiz_item_answers:eq.a1'].feedback.zh_cn, '回答正确。')
    responses = ['学校', '饭店']
    await gradeCustomQuizAttempt('attempt')
    assert.deepEqual(requests, [['i2']])
    assert.equal(saved['quiz_attempts:eq.attempt'].total_score, 90)
  } finally {
    delete globalThis.Deno
  }
})
