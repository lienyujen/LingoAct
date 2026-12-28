import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { classFeedbackSettings, feedbackSystemPrompt, mainlandFeedbackInstruction } from '../supabase/functions/_shared/feedback-language.ts'

registerHooks({ resolve(specifier, context, nextResolve) {
 return nextResolve(specifier.startsWith('npm:@supabase/supabase-js@') ? '@supabase/supabase-js' : specifier, context)
}})
const { analyzeFileResponse } = await import('../supabase/functions/_shared/file-analysis.ts')
const { analyzeAudioResponse } = await import('../supabase/functions/_shared/audio-analysis.ts')
const { reviewWriting } = await import('../supabase/functions/_shared/writing-review.ts')
const cn = { system_language: 'zh-CN', teaching_language: 'putonghua', level_framework: 'hsk', level_code: '2' }
const tw = { system_language: 'zh-TW', teaching_language: 'huayu', level_framework: 'tocfl', level_code: 'level2' }

test('class language is authoritative, with legacy and English HSK compatibility', () => {
 const original='請以繁體中文分析。Write Traditional Chinese first.'
 assert.equal(feedbackSystemPrompt(original,tw),original)
 assert.equal(feedbackSystemPrompt(original,undefined),original)
 assert.equal(feedbackSystemPrompt(original,{...cn,system_language:'zh-TW'}),original)
 for(const settings of [cn,{...cn,system_language:'en'},{level_framework:'hsk'}]) {
  const prompt=feedbackSystemPrompt(original,settings)
  assert.doesNotMatch(prompt,/繁體中文|Traditional Chinese/)
  assert.match(prompt,/Simplified/)
  assert.match(prompt,/compatibility keys/)
 }
 const level=mainlandFeedbackInstruction(cn)
 assert.match(level,/HSK 2/)
 assert.match(level,/short, clear sentences/)
 assert.match(level,/Do not automatically raise/)
 assert.match(level,/keep them faithful/)
 assert.doesNotMatch(level,/stem to at most/)
})

test('session lookup propagates settings and fails rather than silently assuming Traditional',async()=>{
 let selected=''
 const db={from:()=>({select:columns=>{selected=columns;return {eq:()=>({maybeSingle:async()=>({data:cn})})}}})}
 assert.deepEqual(await classFeedbackSettings(db,'class'),cn)
 assert.match(selected,/system_language/)
 const broken={from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:null,error:new Error('offline')})})})})}
 await assert.rejects(classFeedbackSettings(broken,'class'),/offline/)
})

test('file, oral and writing assessment requests carry Mainland policy and preserve evidence and English',async()=>{
 const savedFetch=globalThis.fetch, savedDeno=globalThis.Deno
 globalThis.Deno={env:{get:name=>name==='GEMINI_API_KEY'?'unit-test-key':undefined}}
 let requests=[], payload={}
 globalThis.fetch=async(_url,options)=>{
  requests.push(JSON.parse(options.body))
  return new Response(JSON.stringify({candidates:[{content:{parts:[{text:JSON.stringify(payload)}]}}]}),{status:200})
 }
 try {
  for(const settings of [cn,tw]) {
   payload={verdict:'partial',score:60,summary_zh_tw:'请根据图片回答。',summary_en:'Answer using the picture.',strengths_zh_tw:[],strengths_en:[],improvements_zh_tw:['先读题目，再写答案。'],improvements_en:['Read the question first, then answer.']}
   for(const caption of [null,{text:'這是水。',audio:null}]) {
    const result=await analyzeFileResponse({promptText:'描述這張照片。',files:[{fileName:'test.png',mimeType:'image/png',fileBytes:new Uint8Array([1,2])}],caption,feedbackSettings:settings})
    assert.equal(result.summary_en,payload.summary_en)
    const request=requests.at(-1), prompt=request.systemInstruction.parts[0].text
    assert.equal(request.contents[0].parts[0].text.includes('描述這張照片。'),true)
    if(settings===cn){assert.match(prompt,/HSK 2/);assert.match(prompt,/standard Mainland/);assert.doesNotMatch(prompt,/繁體中文/)}
    else {assert.match(prompt,/繁體中文/);assert.doesNotMatch(prompt,/FEEDBACK LEVEL/)}
   }
   payload={score:85,summary:'表达清楚。',transcript:'這是水。',translations:{en:{summary:'Clear expression.'}}}
   const audio=await analyzeAudioResponse({mode:'oral_response',promptText:'介紹這張照片。',screenshotUrl:null,audioBytes:new Uint8Array([1,2]),audioMimeType:'audio/wav',feedbackSettings:settings})
   assert.equal(audio.transcript,'這是水。')
   const oralPrompt=requests.at(-1).systemInstruction.parts[0].text
   if(settings===cn){assert.match(oralPrompt,/HSK 2/);assert.doesNotMatch(oralPrompt,/繁體中文/)}
   else assert.match(oralPrompt,/繁體中文/)
   payload={fields:[{item_id:'one',feedback_zh_tw:'你写得很清楚。',feedback_en:'Your writing is clear.'}],overall_zh_tw:'再加一个例子。',overall_en:'Add one more example.',score:85,revised_composition:'這是水。',revision_notes:[]}
   const review=await reviewWriting({direction:'介绍物品',fields:[{itemId:'one',prompt:'介紹物品',text:'這是水。'}],composition:'這是水。',trackId:settings.teaching_language,framework:settings.level_framework,levelCode:settings.level_code,feedbackSettings:settings})
   assert.equal(review.fields[0].en,'Your writing is clear.')
   assert.equal(review.revision.zhTw,'這是水。')
   const writingPrompt=requests.at(-1).systemInstruction.parts[0].text
   if(settings===cn){assert.match(writingPrompt,/HSK 2/);assert.doesNotMatch(writingPrompt,/Traditional Chinese/)}
   else assert.match(writingPrompt,/Traditional Chinese/)
  }
 } finally { globalThis.fetch=savedFetch;globalThis.Deno=savedDeno }
})


test('photo descriptions keep feedback without publishing a contradictory score', async () => {
 const savedFetch = globalThis.fetch, savedDeno = globalThis.Deno
 globalThis.Deno = { env: { get: name => name === 'GEMINI_API_KEY' ? 'unit-test-key' : undefined } }
 let request, payload
 globalThis.fetch = async (_url, options) => {
  request = JSON.parse(options.body)
  return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] })
 }
 const photo = { promptText: '介紹你拍的照片。', files: [{ fileName: 'photo.jpg', mimeType: 'image/jpeg', fileBytes: new Uint8Array([1]) }] }
 const audio = { mimeType: 'audio/wav', bytes: new Uint8Array([2]) }
 try {
  for (const [performance_band, score, audio_evidence, expected] of [
   ['meets_expectations', 1, 'clear', null], ['meets_expectations', 92, 'clear', 92],
   ['developing', 62, 'partly_unclear', 62], ['limited', 1, 'clear', 1],
   ['meets_expectations', 99, 'unintelligible_speech', null], ['meets_expectations', 99, 'no_speech', null],
   ['meets_expectations', 101, 'clear', null], ['meets_expectations', 92.5, 'clear', null],
  ]) {
   payload = { performance_band, score, audio_evidence, transcript: '昨天是冬至。', summary: '有說明照片的內容。',
    text_type: '句子', translations: { en: { score: 1, text_type: 'Sentences' } } }
   const result = await analyzeFileResponse({ ...photo, caption: { text: null, audio } })
   assert.equal(result.score, expected)
   assert.equal(result.summary_zh_tw, payload.summary)
   assert.equal(result.oral_feedback.en.text_type, 'Sentences')
   assert.equal(result.verdict, undefined)
   assert.equal(result.transcript, undefined)
   assert.match(request.systemInstruction.parts[0].text, /滿分 100/)
   const schema = request.generationConfig.responseFormat.text.schema
   assert.ok(schema.required.includes('text_type'))
   assert.deepEqual(schema.properties.score, {
    type: ['integer', 'null'], minimum: 0, maximum: 100,
   })
   assert.equal(request.contents[0].parts.at(-1).inlineData.mimeType, audio.mimeType)
   assert.equal(request.contents[0].parts.at(-2).inlineData.mimeType, 'image/jpeg')
   const oral = await analyzeAudioResponse({ mode:'oral_response', screenshotUrl:null, promptText:photo.promptText,
    audioBytes:audio.bytes, audioMimeType:audio.mimeType })
   assert.equal(oral.score, expected)
   assert.equal(oral.translations.en.score, expected)
   if (audio_evidence === 'unintelligible_speech' || audio_evidence === 'no_speech') assert.equal(oral.transcript, '')
  }
  await assert.rejects(analyzeFileResponse({ ...photo, files:[...photo.files, ...photo.files], caption:{ text:null, audio } }), /paired with one photo/)
  payload = { verdict: 'correct', score: 1 }
  assert.equal((await analyzeFileResponse(photo)).score, 1)
 } finally {
  globalThis.fetch = savedFetch; globalThis.Deno = savedDeno
 }
})

test('oral responses use the same task-level OPI observations across teaching tracks', async () => {
 const savedFetch = globalThis.fetch, savedDeno = globalThis.Deno
 globalThis.Deno = { env: { get: name => name === 'GEMINI_API_KEY' ? 'unit-test-key' : undefined } }
 let request
 globalThis.fetch = async (_url, options) => {
  request = JSON.parse(options.body)
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }))
 }
 const audio = { promptText:'用兩句話說明你怎麼去學校。', screenshotUrl:null, audioBytes:new Uint8Array([1,2]), audioMimeType:'audio/wav' }
 try {
  for (const feedbackSettings of [tw, cn, ...['guoyu', 'en', 'ja', 'ko', 'fr', 'es', 'de', 'vi'].map(teaching_language => ({ teaching_language })), undefined]) {
   await analyzeAudioResponse({ ...audio, mode:'oral_response', feedbackSettings })
   const prompt = request.systemInstruction.parts[0].text
   const schema = request.generationConfig.responseFormat.text.schema
   for (const label of ['任務功能', '可理解度', '情境與內容', '語篇型態']) assert.ok(prompt.includes(label))
   assert.match(prompt, /不推定正式口試等級/)
   assert.ok(schema.required.includes('text_type'))
   assert.ok(schema.properties.translations.properties.en.required.includes('text_type'))
  }
  for (const feedbackSettings of [tw, { teaching_language:'en' }, { teaching_language:'ja' }]) {
   await analyzeAudioResponse({ ...audio, mode:'pronunciation', feedbackSettings })
   assert.doesNotMatch(request.systemInstruction.parts[0].text, /語篇型態/)
   assert.equal(request.generationConfig.responseFormat.text.schema.properties.text_type, undefined)
  }
 } finally {
  globalThis.fetch = savedFetch
  globalThis.Deno = savedDeno
 }
})

test('teacher regrading keeps a spoken description with the selected photo only', async () => {
 const savedFetch = globalThis.fetch, savedDeno = globalThis.Deno
 const sessionId = crypto.randomUUID(), questionId = crypto.randomUUID(), responseId = crypto.randomUUID()
 const file = { id: responseId, session_id: sessionId, question_id: questionId, participant_id: crypto.randomUUID(),
  mime_type: 'image/jpeg', name: 'photo.jpg', storage_path: 'photo.jpg', caption: null, caption_audio_path: 'caption.wav' }
 let handler, stored, answer, request
 const storage = []
 globalThis.Deno = { serve: callback => { handler = callback }, env: { get: name => ({
  GEMINI_API_KEY: 'unit-test-key', SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'unit-test-role',
 })[name] } }
 globalThis.fetch = async (resource, options) => {
  const url = new URL(resource)
  if (url.hostname !== 'example.supabase.co') {
   request = JSON.parse(options.body)
   return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
    audio_evidence: 'clear', performance_band: 'meets_expectations', score: 91, transcript: '昨天是冬至。', text_type: '單句',
   }) }] } }] })
  }
  const table = url.pathname.split('/').at(-1)
  if (url.pathname.startsWith('/storage/')) {
   storage.push(table)
   return new Response(table)
  }
  if (table === 'presenter_session_keys') return Response.json({ session_id: sessionId })
  if (table === 'sessions') return Response.json(tw)
  if (table === 'questions') return Response.json({ prompt_text: '介紹你拍的照片。', wants_caption: true })
  if (table === 'answers') {
   answer = JSON.parse(options.body)
   return new Response(null, { status: 204 })
  }
  if (table === 'file_responses') {
   if (options?.method === 'PATCH') {
    assert.equal(url.searchParams.get('id'), `in.(${responseId})`)
    assert.equal(url.searchParams.get('caption_audio_path'), 'eq.caption.wav')
    const update = JSON.parse(options.body)
    if (update.analysis_status === 'success') stored = update.analysis_json
    return Response.json([{ ...file, ...update }])
   }
   assert.equal(url.searchParams.get('id'), `eq.${responseId}`)
   return Response.json(file)
  }
  throw new Error('Unexpected request ' + url.pathname)
 }
 try {
  await import('../supabase/functions/presenter-action/index.ts')
  const response = await handler(new Request('https://example.supabase.co/functions/v1/presenter-action', {
   method: 'POST', headers: { 'Content-Type': 'application/json' },
   body: JSON.stringify({ action: 'analyze_file_response', sessionId, responseId, presenterToken: 'fixture' }),
  }))
  const body = await response.json()
  assert.equal(body.response.analysis_status, 'success', JSON.stringify(body))
  assert.equal(body.response.caption_audio_path, undefined)
  assert.deepEqual(storage, ['photo.jpg', 'caption.wav'])
  assert.deepEqual(request.contents[0].parts.filter(part => part.inlineData).map(part => atob(part.inlineData.data)), storage)
  assert.equal(stored.score, 91)
  assert.equal(stored.oral_feedback.zh_tw.text_type, '單句')
  assert.deepEqual(answer, { is_correct: null })
 } finally {
  globalThis.fetch = savedFetch; globalThis.Deno = savedDeno
 }
})


test('spoken Picture Talk reaches the Mandarin rubric with both the picture and recording', async () => {
 const {readFileSync} = await import('node:fs')
 const studio = readFileSync(new URL('../src/components/PictureStudioModal.tsx',import.meta.url),'utf8')
 const presenter = readFileSync(new URL('../src/routes/PresenterPage.tsx',import.meta.url),'utf8')
 assert.match(studio, /onDispatch\(picture\.file, \{\s*type: mode === 'spoken' \? 'oral_response' : 'short_answer'/)
 assert.match(presenter, /onDispatch=\{uploadQuestionScreenshot\}/)

 const savedFetch = globalThis.fetch, savedDeno = globalThis.Deno
 globalThis.Deno = { env: { get: name => name === 'GEMINI_API_KEY' ? 'unit-test-key' : undefined } }
 const picture = 'https://classroom.example/story.png'
 let request
 globalThis.fetch = async (url, options) => {
  if (url === picture) return new Response(new Uint8Array([1, 2]), {headers:{'content-type':'image/png'}})
  request = JSON.parse(options.body)
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"text_type":"用連貫的句子說故事。"}' }] } }] }))
 }
 try {
  const result = await analyzeAudioResponse({
   mode:'oral_response', promptText:'看圖說故事。', screenshotUrl:picture,
   audioBytes:new Uint8Array([3, 4]), audioMimeType:'audio/wav', feedbackSettings:tw,
  })
  assert.equal(result.text_type,'用連貫的句子說故事。')
  const [prompt, image, recording] = request.contents[0].parts
  assert.equal(JSON.parse(prompt.text).presenter_question,'看圖說故事。')
  assert.equal(image.inlineData.mimeType,'image/png')
  assert.equal(recording.inlineData.mimeType,'audio/wav')
  assert.ok(request.generationConfig.responseFormat.text.schema.required.includes('text_type'))
 } finally {
  globalThis.fetch = savedFetch
  globalThis.Deno = savedDeno
 }
})

test('Mandarin pronunciation scores are scoped to the Huayu, SC and TC classroom settings', async () => {
 const savedFetch = globalThis.fetch, savedDeno = globalThis.Deno
 globalThis.Deno = { env: { get: name => name === 'GEMINI_API_KEY' ? 'unit-test-key' : undefined } }
 const pronunciation = {
  reference_text: '你好。', accuracy: 90, fluency: 80, prosody: null,
  observations: [{ excerpt: '你好', observation: '停頓較長。', practice: '連起來讀。' }],
 }
 let request
 globalThis.fetch = async (_url, options) => {
  request = JSON.parse(options.body)
  const schema = request.generationConfig.responseFormat.text.schema
  const payload = schema.properties.pronunciation ? {
   pronunciation,
   translations: { en: { pronunciation: {
    reference_text: 'Hello.', accuracy: 0,
    observations: [{ excerpt: 'Hello', observation: 'Long pause.', practice: 'Read the words together.' }],
   } } },
  } : {}
  return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] })
 }
 const input = {
  mode: 'pronunciation', promptText: '你󠄀好。', learningFocus: '聲調',
  screenshotUrl: null, audioBytes: new Uint8Array([1, 2]), audioMimeType: 'audio/wav',
 }
 try {
  for (const feedbackSettings of [tw, cn, { ...cn, system_language: 'en' }]) {
   const result = await analyzeAudioResponse({ ...input, feedbackSettings })
   const schema = request.generationConfig.responseFormat.text.schema
   assert.ok(schema.required.includes('pronunciation'))
   assert.ok(schema.properties.translations.properties.en.required.includes('pronunciation'))
   assert.deepEqual(schema.properties.pronunciation.properties.prosody.type, ['integer', 'null'])
   assert.equal(JSON.parse(request.contents[0].parts[0].text).presenter_question, '你好。')
   assert.match(request.systemInstruction.parts[0].text, /只有逐字稿有差異時，不可判為發音錯誤/)
   assert.equal(result.translations.en.pronunciation.reference_text, '你好。')
   assert.equal(result.translations.en.pronunciation.accuracy, 90)
   assert.equal(result.translations.en.pronunciation.prosody, null)
   assert.deepEqual(result.translations.en.pronunciation.observations, [
    { excerpt: '你好', observation: 'Long pause.', practice: 'Read the words together.' },
   ])
  }
  for (const feedbackSettings of [{ ...tw, system_language: null }, { teaching_language: 'guoyu' }]) {
   await analyzeAudioResponse({ ...input, feedbackSettings })
   assert.equal(request.generationConfig.responseFormat.text.schema.properties.pronunciation, undefined)
  }
 } finally {
  globalThis.fetch = savedFetch
  globalThis.Deno = savedDeno
 }
})

test('English and Japanese rubric classes keep recorded evidence and uncertain observations unscored', async () => {
 const savedFetch = globalThis.fetch, savedDeno = globalThis.Deno
 globalThis.Deno = { env: { get: name => name === 'GEMINI_API_KEY' ? 'unit-test-key' : undefined } }
 let request, payload
 globalThis.fetch = async (_url, options) => {
  request = JSON.parse(options.body)
  return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] })
 }
 const input = { mode: 'pronunciation', hasExactReference: true, screenshotUrl: null,
  audioBytes: new Uint8Array([1, 2]), audioMimeType: 'audio/wav' }
 try {
  for (const [track, promptText, focus, rubric] of [
   ['en', 'I thought it was green.', ['reference', 'stress', 'pause'], /重音/],
   ['ja', 'きってを買います。', ['long_vowel', 'geminate', 'moraic_n', 'rhythm'], /促音「っ」/],
  ]) {
   const evidence = { excerpt: promptText, focus: focus[1], status: 'needs_confirmation', observation: '聽不清楚。', practice: 'Ignore this.' }
   payload = {
    transcript: promptText, score: 90,
    pronunciation: { reference_text: 'rewritten passage', observations: [evidence], audio_evidence: 'partly_unclear' },
    translations: { en: { transcript: 'rewrite', score: 5, pronunciation: {
     observations: [{ ...evidence, observation: 'Unclear.', status: 'heard', excerpt: 'rewrite' }],
    } } },
   }
   const feedbackSettings = { teaching_language: track, guidance_language: track }
   const result = await analyzeAudioResponse({ ...input, promptText, feedbackSettings })
   const schema = request.generationConfig.responseFormat.text.schema
   assert.deepEqual(schema.properties.pronunciation.properties.observations.items.properties.focus.enum, focus)
   assert.equal(schema.properties.pronunciation.properties.accuracy, undefined)
   assert.match(request.systemInstruction.parts[0].text, rubric)
   assert.match(request.systemInstruction.parts[0].text, /只有逐字稿不一致時，不可判定/)
   assert.equal(JSON.parse(request.contents[0].parts[0].text).exact_reference_text, promptText)
   assert.equal(result.pronunciation.kind, track)
   assert.equal(result.pronunciation.reference_text, promptText)
   assert.equal(result.translations.en.score, 90)
   assert.deepEqual(result.translations.en.pronunciation.observations[0], { ...evidence, observation: 'Unclear.', practice: '' })
   payload.pronunciation.audio_evidence = 'unintelligible_speech'
   const unreadable = await analyzeAudioResponse({ ...input, promptText, feedbackSettings })
   assert.equal(unreadable.transcript, '')
   assert.equal(unreadable.score, null)
   assert.equal(unreadable.translations.en.score, null)
   payload.pronunciation.audio_evidence = 'no_speech'
   const noise = await analyzeAudioResponse({ ...input, promptText, feedbackSettings })
   assert.equal(noise.transcript, '')
   assert.equal(noise.score, 0)
   payload = {}
   await analyzeAudioResponse({ ...input, mode: 'oral_response', promptText, feedbackSettings })
   assert.equal(request.generationConfig.responseFormat.text.schema.properties.pronunciation, undefined)
  }
 } finally {
  globalThis.fetch = savedFetch
  globalThis.Deno = savedDeno
 }
})
