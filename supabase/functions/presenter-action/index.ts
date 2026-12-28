import { requestGemini } from '../_shared/ai.ts'
import { originalExamNeedsAnswer, validateQuizPreview } from '../_shared/quiz-preview.ts'
import { originalExamPoints, validateOriginalExam } from '../_shared/original-exam.ts'
import { suggestExamAnswers } from '../_shared/original-exam-answers.ts'
import { generateDocumentQuiz } from '../_shared/document-quiz.ts'
import { parseZhuyinRuby } from '../_shared/zhuyin-ruby.ts'
import { huayuGrammarUsage } from '../_shared/huayu-context-rules.ts'
import { reviewListeningScript, requireListeningReview } from '../_shared/listening-review.ts'
import { hskReviewCeiling, hskStrictLevel, requireHskReview, reviewHsk } from '../_shared/hsk-review.ts'
import { hotspotAreas, hotspotHits } from '../_shared/hotspot-scoring.ts'
import type { HotspotArea } from '../_shared/hotspot-scoring.ts'
import { guoyuSchoolAnnotationScope, parseGuoyuSchoolAnnotation } from '../_shared/guoyu-school-readings.ts'
import { createGuoyuWritingProcess } from '../_shared/guoyu-writing-process-action.ts'
import { GUOYU_WRITING_PROCESS } from '../_shared/guoyu-writing-process.ts'
import { guoyuReadWrite } from '../_shared/guoyu-read-write-actions.ts'
import { MAX_RECORDING_SECONDS } from '../_shared/recording-limits.ts'
import { asksForTranslation, splitWrittenAssessmentPrompt } from '../_shared/written-assessment.ts'
import { readingVocabularyContext } from '../_shared/chinese-word-matching.ts'
import { adaptStudentPrompt } from '../_shared/student-prompt.ts'
import { readingQuizFailureMessage } from '../_shared/reading-failure.ts'
import { recordingForClient } from '../_shared/recording-results.ts'
import { notifyAudioScoreChanged, notifyHandsLowered } from '../_shared/classroom-sync.ts'
import { activityTitle } from '../_shared/activity-language.ts'
import { quizPublicationState } from '../_shared/quiz-state.ts'
import { corsHeaders, jsonResponse, errorDetail } from '../_shared/ai.ts'
import { attachBoardUrls, BOARD_KINDS } from '../_shared/board.ts'
const boardKinds = new Set<string>(BOARD_KINDS)
import { generateCustomQuiz } from '../_shared/custom-quiz.ts'
import { dispatchLevelCode, levelInstruction, resolveLevel, tbclLevelOf } from '../_shared/proficiency.ts'
import { describePictureSource, drawPicture, drawingPrompt, planPictureStory } from '../_shared/picture.ts'
import { composeSentenceWall } from '../_shared/sentence-wall.ts'
import { classFeedbackSettings } from '../_shared/feedback-language.ts'
import { reviewWriting } from '../_shared/writing-review.ts'
import { analyzeFileResponse, isAnalyzableFile } from '../_shared/file-analysis.ts'
import { getAdminClient, hashPresenterToken } from '../_shared/supabase.ts'
import { isOwner, ownerKeyConfigured, ownerRefusalMessage } from '../_shared/owner.ts'
import { guidanceLanguageName, guidanceLanguages } from '../_shared/languages.ts'
import { classLevelInstruction, resolveFramework, resolveTrack, teachingTrackIds, trackInstruction, usesLevelledPrompts } from '../_shared/teaching.ts'
import { prepareFlashcardAudioInBackground } from '../_shared/flashcard-audio.ts'
import { presenterTeachingCycle } from '../_shared/teaching-cycle.ts'
import { parseScreenshotDataUrl, screenshotInteraction } from '../_shared/screenshot-interactions.ts'
import { CLASSICS_REVIEW_REQUIRED, isUnreviewedClassic } from '../_shared/guoyu-classics-library.ts'
import { comprehensionInstruction, generateReadingPassage, settleWords, writeMissingGrammarNotes } from '../_shared/reading.ts'
import { settleJapaneseWords } from '../_shared/japanese.ts'

type ParticipantRecord = { id: string; name: string }
declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void }
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const questionTypes = new Set(['send_screen', 'poll', 'multiple_choice', 'true_false', 'short_answer', 'pronunciation', 'oral_response', 'file_upload', 'drawing', 'hotspot', 'board'])
// Types that can carry a clock, and the subset where preparing to speak is part
// of the exercise. A screen send has no answer, an upload takes as long as the
// photo takes, and a custom quiz is answered through its own attempt flow.
const timedTypes = new Set(['poll', 'multiple_choice', 'true_false', 'short_answer', 'pronunciation', 'oral_response', 'hotspot'])
const spokenTypes = new Set(['pronunciation', 'oral_response'])

// Null means untimed; undefined means the value was out of range, which the
// caller turns into a 400 so the teacher sees a message rather than a failed
// insert tripping the column's check constraint as a 500.
async function readResultPages<T>(read: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  const result: T[] = []
  for (let start = 0; ; start += 500) {
    const { data, error } = await read(start, start + 499)
    if (error) throw error
    result.push(...(data || []))
    if (!data || data.length < 500) return result
  }
}

async function readIdBatches<T>(ids: string[], read: (ids: string[], start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
  const rows: T[] = []
  for (let index = 0; index < ids.length; index += 100) {
    const batch = ids.slice(index, index + 100)
    rows.push(...await readResultPages((start, end) => read(batch, start, end)))
  }
  return rows
}

async function stagedHotspotScores(supabase: ReturnType<typeof getAdminClient>, questionId: string) {
  const points = await readResultPages<{ participant_id: string; points: number }>((start, end) =>
    supabase.from('participant_points').select('participant_id, points')
      .eq('hotspot_question_id', questionId).order('id').range(start, end))
  const hits = new Map<string, number>()
  for (const point of points) hits.set(point.participant_id, (hits.get(point.participant_id) || 0) + point.points / 2)
  return [...hits].map(([participant_id, hits]) => ({ participant_id, hits }))
}

function timingSeconds(value: unknown, max: number) {
  if (value === null || value === undefined) return null
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 5 || value > max) return undefined
  return value
}
const speakerLanguages = new Set(['zh-cn', 'zh-tw', 'en', 'ja'])
// 'source' is the presenter asking for the transcript unaltered.
const captionDisplayLanguages = new Set(['zh-cn', 'zh-tw', 'en', 'es', 'ja', 'ko', 'vi', 'de', 'id', 'th', 'fr', 'source'])
const interpretationLanguagesSupported = new Set(['zh-cn', 'zh-tw', 'en', 'es', 'ja', 'ko', 'vi', 'de', 'id', 'th', 'fr'])
function randomIndex(length: number) {
  if (length <= 1) return 0
  const ceiling = Math.floor(0x100000000 / length) * length
  const values = new Uint32Array(1)
  do crypto.getRandomValues(values)
  while (values[0] >= ceiling)
  return values[0] % length
}

function shuffled<T>(items: T[]) {
  const copy = [...items]
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const target = randomIndex(index + 1)
    ;[copy[index], copy[target]] = [copy[target], copy[index]]
  }
  return copy
}

function normalizedUrl(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return null
  const candidate = /^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`
  const parsed = new URL(candidate)
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only HTTP and HTTPS links are supported.')
  return parsed.toString().slice(0, 2048)
}

// Chunked because String.fromCharCode(...bytes) blows the argument limit on a
// screenshot-sized array.
function bytesToBase64(bytes: Uint8Array) {
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

// Whether the object the client says it uploaded is really in the bucket.
//
// This used to list the directory and look for the name. A listing is a query
// over the bucket index and can lag a write that has already returned, so a
// capture the teacher had just sent could come back missing — and the message
// said only 找不到已上傳的截圖, which reads as "your upload failed" when the
// upload was fine. Signing the exact path is a direct lookup of one object: it
// answers about that object, and its error says what actually went wrong.
async function storedObject(
  supabase: ReturnType<typeof getAdminClient>,
  bucket: string,
  storagePath: string,
) {
  const { error } = await supabase.storage.from(bucket).createSignedUrl(storagePath, 60)
  if (!error) return { ok: true as const }
  return { ok: false as const, detail: error instanceof Error ? error.message : String(error) }
}

// prepare_screenshot_upload hands back an id and a signed URL and creates no
// row: the screenshots row is written afterwards, by whoever is going to point
// at it. Miss that step and the id looks perfectly valid right up until
// questions.screenshot_id refuses it —
// questions_screenshot_id_fkey, 23503, which is what 閱讀與測驗 did.
//
// So it lives in one place and returns the public URL, which is the other thing
// every caller wants.
async function registerScreenshot(
  supabase: ReturnType<typeof getAdminClient>,
  sessionId: string,
  screenshotId: string,
  storagePath: string,
) {
  const extension = storagePath.split('.').at(-1)
  if (storagePath !== `sessions/${sessionId}/screenshots/${screenshotId}.${extension}` ||
      !/\.(png|jpg|webp)$/.test(storagePath)) {
    return { error: '截圖路徑不正確。', status: 400 as const }
  }

  const stored = await storedObject(supabase, 'lingoact-screenshots', storagePath)
  if (!stored.ok) {
    return { error: `找不到已上傳的截圖：${stored.detail}`, status: 400 as const }
  }

  const { data: publicData } = supabase.storage.from('lingoact-screenshots').getPublicUrl(storagePath)
  const publicUrl = publicData.publicUrl

  // upsert, not insert: a teacher who pressed send twice on the same capture
  // should get the second question, not a duplicate-key error.
  const { error: insertError } = await supabase.from('screenshots').upsert({
    id: screenshotId,
    session_id: sessionId,
    storage_path: storagePath,
    public_url: publicUrl,
    ai_status: 'pending',
  }, { onConflict: 'id' })
  if (insertError) throw insertError

  return { publicUrl }
}

function validUuid(value: unknown) {
  return typeof value === 'string' && uuidPattern.test(value)
}

const MAX_TRANSFER_BYTES = 200 * 1024 * 1024

// Storage keys must stay ASCII-safe; the original name is kept in the database.
function storageSafeName(name: string) {
  // Keep the extension: a fully non-ASCII name would otherwise collapse to nothing
  // and the browser would save the download with no extension at all.
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).replace(/[^A-Za-z0-9]/g, '').slice(0, 10).toLowerCase() : ''
  const stem = (dot > 0 ? name.slice(0, dot) : name)
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(-60)
  return `${stem || 'file'}${ext ? `.${ext}` : ''}`
}

// Sending a new activity closes the one it replaces. A 討論板 is the exception,
// because it is not the question the class is on: it sits alongside whatever
// they are being asked now, on purpose, so a teacher can carry on teaching and
// the discussion is still there to come back to. Before this, dispatching
// anything at all closed the board out from under the class — the wall went
// read-only mid-discussion and nobody had asked for that. Only 結束討論 closes
// it now, and the end of the lesson.
function stopActiveQuestions(supabase: ReturnType<typeof getAdminClient>, sessionId: string, stoppedAt: string) {
  return supabase.from('questions')
    .update({ status: 'stopped', stopped_at: stoppedAt })
    .eq('session_id', sessionId).eq('status', 'active').neq('type', 'board')
}

// Tells one learner's page that their marking has changed.
//
// The marking lives in quiz_attempts, which the class cannot read: it holds
// every student's score, so it is deliberately not published for realtime and
// has no policy for the anon role — the page asks for its own copy through
// participant-action instead. That left the student with no way to find out
// anything had happened, so an AI review sat there until they thought to
// reload the page, which is not something a learner thinks to do.
//
// Their own answers row IS theirs to watch, and their page already subscribes
// to it. Touching it wakes that subscription, the page re-asks for its quiz
// data through the same guarded route as always, and the marking appears. No
// score travels over the wire that was not already allowed to.
async function touchWritingAnswer(
  supabase: ReturnType<typeof getAdminClient>,
  questionId: string,
  participantId: string,
) {
  const { error } = await supabase.from('answers')
    .update({ answer_text: '[寫作已批改]' })
    .eq('question_id', questionId).eq('participant_id', participantId)
  // A learner who has marking but no answers row is not worth failing the
  // teacher's marking over; they will see it on their next load.
  if (error) console.warn('could not wake the writing page', error.message)
}

function withFileUrl<T extends { storage_path?: string }>(row: T) {
  const base = Deno.env.get('SUPABASE_URL') || ''
  if (!row?.storage_path || !base) return row
  return { ...row, file_url: `${base}/storage/v1/object/public/lingoact-files/${row.storage_path}` }
}

async function teacherSharedFileUrl(supabase: ReturnType<typeof getAdminClient>, file: { storage_path: string; storage_bucket?: string | null }) {
  if (file.storage_bucket !== 'lingoact-teacher-files') return supabase.storage.from('lingoact-files').getPublicUrl(file.storage_path).data.publicUrl
  const { data, error } = await supabase.storage.from(file.storage_bucket).createSignedUrl(file.storage_path, 3600)
  if (error) throw error
  return data.signedUrl
}

// A question dispatched from a screenshot keeps its wording on the image, so the
// marker needs the picture as well as prompt_text. Storage is read directly
// rather than through the public URL: the bucket is private on some projects.
async function questionScreenshot(
  supabase: ReturnType<typeof getAdminClient>,
  screenshotId: string | null,
) {
  if (!screenshotId) return null
  const { data: shot } = await supabase.from('screenshots')
    .select('storage_path').eq('id', screenshotId).maybeSingle()
  if (!shot?.storage_path) return null
  const { data: blob, error } = await supabase.storage
    .from('lingoact-screenshots').download(shot.storage_path)
  if (error || !blob) return null
  const extension = shot.storage_path.split('.').at(-1)?.toLowerCase()
  return {
    mimeType: extension === 'jpg' ? 'image/jpeg' : extension === 'webp' ? 'image/webp' : 'image/png',
    bytes: new Uint8Array(await blob.arrayBuffer()),
  }
}

function normalizedOptions(value: unknown) {
  if (!Array.isArray(value)) return []
  return [...new Set(value
    .filter((option): option is string => typeof option === 'string')
    .map((option) => option.trim().slice(0, 500))
    .filter(Boolean))]
    .slice(0, 20)
}

async function listStorageFiles(
  supabase: ReturnType<typeof getAdminClient>,
  bucket: string,
  prefix: string,
): Promise<string[]> {
  const files: string[] = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.storage.from(bucket).list(prefix, { limit: 1000, offset })
    if (error) throw error
    for (const item of data || []) {
      const path = `${prefix}/${item.name}`
      if (item.id) files.push(path)
      else files.push(...await listStorageFiles(supabase, bucket, path))
    }
    if (!data || data.length < 1000) break
  }
  return files
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return jsonResponse({ message: 'Method not allowed.' }, 405)

  try {
    const input = await req.json()
    const action = typeof input.action === 'string' ? input.action : ''
    const supabase = getAdminClient()

    // Lets the settings screen tell the presenter straight away whether the key
    // they just pasted is the one this project expects, instead of letting them
    // discover it when a class fails to start.
    if (action === 'verify_owner_key') {
      if (!ownerKeyConfigured()) {
        return jsonResponse({ ok: true, configured: false, message: '這個專案尚未設定管理金鑰，目前任何電腦都能開課。請執行一次自動部署以產生金鑰。' })
      }
      if (isOwner(input)) return jsonResponse({ ok: true, configured: true, message: '金鑰正確，這台電腦可以開課與管理場次。' })
      return jsonResponse({ ok: false, configured: true, message: ownerRefusalMessage(input) })
    }

    if (action === 'list_sessions') {
      if (isOwner(input)) {
        const { data: owned, error: ownedError } = await supabase
          .from('sessions')
          .select('id, title, code, status, created_at, ended_at')
          .order('created_at', { ascending: false })
          .limit(500)
        if (ownedError) throw ownedError
        return jsonResponse({ sessions: owned || [] })
      }

      const credentials: Array<{ sessionId: string; presenterToken: string }> = Array.isArray(input.credentials)
        ? input.credentials
          .map((credential: unknown) => {
            if (!credential || typeof credential !== 'object') return null
            const candidate = credential as Record<string, unknown>
            if (typeof candidate.sessionId !== 'string' || typeof candidate.presenterToken !== 'string') return null
            return { sessionId: candidate.sessionId, presenterToken: candidate.presenterToken }
          })
          .filter((credential: { sessionId: string; presenterToken: string } | null): credential is { sessionId: string; presenterToken: string } => Boolean(credential))
          .slice(0, 100)
        : []
      if (!credentials.length) return jsonResponse({ sessions: [] })

      const tokenBySession = new Map<string, string>()
      for (const credential of credentials) {
        tokenBySession.set(credential.sessionId, await hashPresenterToken(credential.presenterToken))
      }
      const sessionIds = [...tokenBySession.keys()]
      const { data: keyRecords, error: keyError } = await supabase
        .from('presenter_session_keys')
        .select('session_id, token_hash')
        .in('session_id', sessionIds)
      if (keyError) throw keyError

      const verifiedIds = (keyRecords || [])
        .filter((record) => tokenBySession.get(record.session_id) === record.token_hash)
        .map((record) => record.session_id)
      if (!verifiedIds.length) return jsonResponse({ sessions: [] })

      const { data: sessions, error: sessionError } = await supabase
        .from('sessions')
        .select('id, title, code, status, created_at, ended_at')
        .in('id', verifiedIds)
        .order('created_at', { ascending: false })
      if (sessionError) throw sessionError
      return jsonResponse({ sessions: sessions || [] })
    }

    const sessionId = typeof input.sessionId === 'string' ? input.sessionId : ''
    const presenterToken = typeof input.presenterToken === 'string' ? input.presenterToken : ''
    // The owner is here precisely because this machine never held a token for
    // the class it is trying to tidy up, so demanding one would defeat the point.
    const owner = isOwner(input)
    if (!sessionId || !action || (!presenterToken && !owner)) {
      return jsonResponse({ message: '缺少講者操作所需資料。' }, 400)
    }

    const keyRecord = presenterToken
      ? (await supabase
        .from('presenter_session_keys')
        .select('session_id')
        .eq('session_id', sessionId)
        .eq('token_hash', await hashPresenterToken(presenterToken))
        .maybeSingle()).data
      : null
    if (!keyRecord && !owner) return jsonResponse({ message: '講者權限驗證失敗。' }, 403)

    let dispatchContext: { teaching_language: string | null; level_framework: string | null; level_code: string | null } | null | undefined
    async function sessionContext() {
      if (dispatchContext === undefined) {
        const { data, error } = await supabase.from('sessions').select('teaching_language, level_framework, level_code').eq('id', sessionId).single()
        if (error) throw error
        dispatchContext = data
      }
      return dispatchContext
    }
    async function sessionTrack() { return (await sessionContext())?.teaching_language || null }
    async function rewritePrompt(activity: string, prompt: string, maxLength = 1000) {
      if (!prompt || input.useOriginalPrompt === true) return prompt
      return (await adaptStudentPrompt(await sessionContext(), activity, prompt, { maxLength })).prompt
    }
    async function isEnglishSession() { return await sessionTrack() === 'en' }

    if (action === 'change_classroom_groups') {
      if (!['add', 'rename', 'remove', 'assign', 'open', 'close', 'import', 'generate'].includes(input.operation)) {
        return jsonResponse({ message: '分組操作不正確。' }, 400)
      }
      const { data, error } = await supabase.rpc('change_classroom_groups', {
        target_session: sessionId, actor: null, operation: input.operation, input: input.change || {},
      })
      if (error) return jsonResponse({ message: error.code === 'P0001' ? error.message : '無法更新分組，請確認 Supabase 已更新。' }, 409)
      return jsonResponse({ groups: data })
    }

    if (action === 'get_group_score_records') {
      async function readPages<T>(query: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown }>) {
        const rows: T[] = []
        const size = 500
        for (let offset = 0; ; offset += size) {
          const { data, error } = await query(offset, offset + size - 1)
          if (error) throw error
          rows.push(...(data || []))
          if (!data || data.length < size) return rows
        }
      }
      const [attempts, uploads, posts] = await Promise.all([
        readPages((start, end) => supabase.from('quiz_attempts').select('question_id, participant_id, submitted_at, status, total_score, max_score')
          .eq('session_id', sessionId).order('id').range(start, end)),
        readPages((start, end) => supabase.from('file_responses').select('question_id, participant_id, submitted_at, analysis_status, analysis_json')
          .eq('session_id', sessionId).order('submitted_at').order('id').range(start, end)),
        readPages((start, end) => supabase.from('board_posts').select('question_id, participant_id, deleted_at, reply_to')
          .eq('session_id', sessionId).is('deleted_at', null).order('id').range(start, end)),
      ])
      return jsonResponse({ attempts, uploads, posts })
    }

    if (action === 'check_group_dispatch') {
      const { error } = await supabase.from('questions').select('target_participant_ids').eq('session_id', sessionId).limit(1)
      if (error) throw error
      return jsonResponse({ supported: true })
    }

    let groupAudience: { target_participant_ids?: string[]; assignment_audience?: string[] } = {}
    if (['create_question', 'create_custom_quiz', 'create_file_request', 'interaction_dispatch', 'publish_custom_quiz', 'publish_custom_quiz_with_material', 'publish_original_exam'].includes(action) &&
        input.targetParticipantIds !== undefined) {
      const targets = input.targetParticipantIds
      if (!Array.isArray(targets) || !targets.length || targets.length > 5000 || !targets.every(validUuid)) {
        return jsonResponse({ message: '請選擇至少一位有效學員。' }, 400)
      }
      const ids = [...new Set<string>(targets)]
      for (let index = 0; index < ids.length; index += 100) {
        const batch = ids.slice(index, index + 100)
        const { data, error } = await supabase.from('participants').select('id')
          .eq('session_id', sessionId).is('removed_at', null).in('id', batch)
        if (error) throw error
        if (data?.length !== batch.length) {
          return jsonResponse({ message: '派送名單已有變更，請重新預覽組別。' }, 409)
        }
      }
      groupAudience = { target_participant_ids: ids, assignment_audience: ids }
    }

    if (action === 'assignment_progress' || action === 'repeat_assignment') {
      if (!validUuid(input.questionId) || (action === 'repeat_assignment' && !validUuid(input.requestId))) {
        return jsonResponse({ message: 'Invalid assignment.' }, 400)
      }
      const { data, error } = await supabase.rpc(action, {
        target_session: sessionId, target_question: input.questionId,
        ...(action === 'repeat_assignment' ? { request_id: input.requestId } : {}),
      })
      if (error) throw error
      return jsonResponse(action === 'assignment_progress' ? { progress: data } : { question: data })
    }

    if (['teaching_samples', 'teaching_repeat', 'teaching_discuss', 'teaching_diagnose', 'teaching_pair'].includes(action)) {
      return await presenterTeachingCycle(supabase, sessionId, input)
    }
    if (action === 'create_guoyu_writing_process') return await createGuoyuWritingProcess(supabase, sessionId, input)

    if (['guoyu_read_write_transcribe', 'guoyu_read_write_generate', 'guoyu_read_write_dispatch'].includes(action)) {
      return await guoyuReadWrite(supabase, sessionId, input)
    }

    if (['interaction_generate', 'interaction_dispatch', 'interaction_key'].includes(action)) return await screenshotInteraction(supabase, sessionId, input, groupAudience)

    if (action === 'update_session') {
      const values: Record<string, boolean | number | string | string[] | null> = {}
      const { data: sessionMode, error: modeError } = await supabase.from('sessions')
        .select('system_language, teaching_language, level_framework, level_code').eq('id', sessionId).single()
      if (modeError) throw modeError
      if (sessionMode.system_language && !['en', 'ja'].includes(sessionMode.teaching_language)) {
        const allowed = sessionMode.system_language === 'zh-CN' ? ['hsk']
          : sessionMode.system_language === 'zh-TW' ? ['tbcl', 'tocfl'] : ['hsk', 'tocfl', 'tbcl']
        const framework = allowed.includes(input.levelFramework) ? input.levelFramework : sessionMode.level_framework
        if (typeof input.teachingLanguage === 'string') {
          input.teachingLanguage = framework === 'hsk' ? 'putonghua' : 'huayu'
          input.levelFramework = framework
          if (framework === 'hsk') input.readingAnnotation = 'pinyin'
        }
        input.guidanceLanguage = sessionMode.system_language
      } else if (input.teachingLanguage === 'putonghua' || sessionMode.teaching_language === 'putonghua') {
        input.readingAnnotation = 'pinyin'
      }
      // The two axes a language class runs on. Rejected rather than ignored:
      // these pick the listening voice, the reading annotation and the
      // proficiency ladder, so a value silently dropped here would surface much
      // later as a clip in the wrong accent.
      if (typeof input.teachingLanguage === 'string') {
        if (!teachingTrackIds.has(input.teachingLanguage)) return jsonResponse({ message: '不支援這個教學語言。' }, 400)
        values.teaching_language = input.teachingLanguage
        // The ladder is one of the track's own: TBCL for 華語文, the 108
        // curriculum for 國語文, and for English whichever of 課綱 / 全民英檢 /
        // 多益 the teacher is working towards.
        values.level_framework = resolveFramework(input.teachingLanguage, input.levelFramework)
        values.level_code = null
      }
      if (input.levelCode === null || typeof input.levelCode === 'string') {
        values.level_code = input.levelCode || null
      }
      if (typeof input.readingAnnotation === 'string') {
        if (!['none', 'zhuyin', 'pinyin', 'furigana'].includes(input.readingAnnotation)) {
          return jsonResponse({ message: '不支援這個標音方式。' }, 400)
        }
        values.reading_annotation = input.readingAnnotation
      }
      const nextTeachingTrack = values.teaching_language || sessionMode.teaching_language
      if (nextTeachingTrack === 'guoyu') {
        values.guidance_language = 'zh-TW'
      } else if (typeof input.guidanceLanguage === 'string') {
        if (!guidanceLanguages.has(input.guidanceLanguage)) return jsonResponse({ message: '不支援這個導引語。' }, 400)
        values.guidance_language = input.guidanceLanguage
      }
      if ((values.level_framework || sessionMode.level_framework) === 'hsk') {
        const code = 'level_code' in values ? values.level_code : sessionMode.level_code
        if (typeof code !== 'string' || !/^(?:[1-6]|7-9)$/.test(code)) {
          return jsonResponse({ message: '请选择 HSK 级别。 / Choose an HSK level.' }, 400)
        }
      }
      if ((values.teaching_language || sessionMode.teaching_language) === 'guoyu'
        && ('level_framework' in values || 'level_code' in values || 'teaching_language' in values)) {
        const framework = String(values.level_framework || sessionMode.level_framework)
        const code = 'level_code' in values ? values.level_code : sessionMode.level_code
        if (!['guoyu108', 'collegeChinese'].includes(framework) || !resolveLevel(framework, typeof code === 'string' ? code : null)) {
          return jsonResponse({ message: '請選擇有效的國語文年級或大學國文級別。' }, 400)
        }
      }
      if ((values.teaching_language || sessionMode.teaching_language) === 'en') {
        const framework = String(values.level_framework || sessionMode.level_framework || 'en108')
        const code = 'level_code' in values ? values.level_code : sessionMode.level_code
        if (!resolveLevel(framework, typeof code === 'string' ? code : null)) return jsonResponse({ message: 'Choose a valid level for your English class.' }, 400)
        values.reading_annotation = 'none'
      }
      if ((values.teaching_language || sessionMode.teaching_language) === 'ja') {
        const framework = String(values.level_framework || sessionMode.level_framework || 'jf')
        const code = 'level_code' in values ? values.level_code : sessionMode.level_code
        if (!['jf', 'kana', 'jlpt'].includes(framework) || !resolveLevel(framework, typeof code === 'string' ? code : null)) return jsonResponse({ message: '有効な学習範囲またはレベルを選んでください。' }, 400)
        if ('reading_annotation' in values && !['none', 'furigana'].includes(String(values.reading_annotation))) return jsonResponse({ message: '日本語ではふりがなを選んでください。' }, 400)
      }
      if (typeof input.sentenceWallEnabled === 'boolean') values.sentence_wall_enabled = input.sentenceWallEnabled
      if (typeof input.danmakuEnabled === 'boolean') values.danmaku_enabled = input.danmakuEnabled
      if (typeof input.anonymousEnabled === 'boolean') values.anonymous_enabled = input.anonymousEnabled
      if (typeof input.recordingEnabled === 'boolean') {
        values.recording_enabled = input.recordingEnabled
        if (!input.recordingEnabled) values.captions_enabled = false
      }
      if (typeof input.captionsEnabled === 'boolean') {
        values.captions_enabled = input.captionsEnabled
      }
      if (input.recordingEnabled === true) values.caption_started_at = new Date().toISOString()
      if (['idle', 'starting', 'live', 'error'].includes(input.captionStatus)) values.caption_status = input.captionStatus
      const hasCaptionConfiguration = [
        input.captionSourceLanguage,
        input.captionDisplayLanguage,
        input.captionFontSize,
        input.captionFontBold,
        input.captionPosition,
        input.interpretationAudioEnabled,
        input.interpretationLanguages,
      ].some((value) => value !== undefined)
      if (hasCaptionConfiguration) {
        const sourceLanguage = typeof input.captionSourceLanguage === 'string'
          ? input.captionSourceLanguage.trim().toLowerCase()
          : ''
        if (!speakerLanguages.has(sourceLanguage)) return jsonResponse({ message: '講師字幕語言不支援。' }, 400)
        const displayLanguage = typeof input.captionDisplayLanguage === 'string'
          ? input.captionDisplayLanguage.trim().toLowerCase()
          : ''
        if (!captionDisplayLanguages.has(displayLanguage)) return jsonResponse({ message: '字幕顯示語言不支援。' }, 400)
        const interpretationLanguages: string[] = Array.isArray(input.interpretationLanguages)
          ? [...new Set((input.interpretationLanguages as unknown[]).filter((language: unknown): language is string => (
            typeof language === 'string' && interpretationLanguagesSupported.has(language) && language !== sourceLanguage
            && (nextTeachingTrack !== 'guoyu' || language === 'en')
          )))]
          : []
        const interpretationAudioEnabled = Boolean(input.interpretationAudioEnabled) && interpretationLanguages.length > 0
        values.caption_source_language = sourceLanguage
        values.caption_display_language = displayLanguage
        if (input.captionFontSize !== undefined) {
          const captionFontSize = Number(input.captionFontSize)
          if (!Number.isInteger(captionFontSize) || captionFontSize < 24 || captionFontSize > 96) {
            return jsonResponse({ message: '字幕字型大小不正確。' }, 400)
          }
          values.caption_font_size = captionFontSize
        }
        if (typeof input.captionFontBold === 'boolean') values.caption_font_bold = input.captionFontBold
        if (input.captionPosition !== undefined) {
          const captionPosition = typeof input.captionPosition === 'string' ? input.captionPosition : ''
          if (!['top', 'center', 'bottom'].includes(captionPosition)) {
            return jsonResponse({ message: '字幕位置不正確。' }, 400)
          }
          values.caption_position = captionPosition
        }
        values.interpretation_enabled = interpretationAudioEnabled
        values.interpretation_audio_enabled = interpretationAudioEnabled
        values.interpretation_languages = interpretationAudioEnabled ? interpretationLanguages : []
      }
      if (!Object.keys(values).length) return jsonResponse({ message: '沒有可更新的場次設定。' }, 400)

      const { data, error } = await supabase
        .from('sessions')
        .update(values)
        .eq('id', sessionId)
        .eq('status', 'active')
        .select('*')
        .maybeSingle()
      if (error) throw error
      if (!data) return jsonResponse({ message: '場次已結束，無法變更設定。' }, 409)
      return jsonResponse({ session: data })
    }

    if (action === 'append_caption') {
      const segmentId = validUuid(input.segmentId) ? input.segmentId : crypto.randomUUID()
      const text = typeof input.text === 'string' ? input.text.trim().slice(0, 4000) : ''
      const language = typeof input.language === 'string' ? input.language.trim().toLowerCase().slice(0, 20) : ''
      const sourceLanguage = typeof input.sourceLanguage === 'string' ? input.sourceLanguage.trim().toLowerCase().slice(0, 20) : ''
      if (!text || !language || !sourceLanguage) return jsonResponse({ message: '字幕內容不完整。' }, 400)

      const { data, error } = await supabase
        .from('caption_segments')
        .upsert({
          id: segmentId,
          session_id: sessionId,
          language,
          source_language: sourceLanguage,
          text,
          is_translation: language !== sourceLanguage,
          started_at: typeof input.startedAt === 'string' ? input.startedAt : null,
          ended_at: new Date().toISOString(),
        }, { onConflict: 'id' })
        .select('*')
        .single()
      if (error) throw error
      return jsonResponse({ segment: data })
    }


    if (action === 'prepare_shared_file_upload') {
      const fileName = typeof input.fileName === 'string' ? input.fileName.trim().slice(0, 200) : ''
      const fileSize = Number(input.fileSize)
      if (!fileName || !Number.isInteger(fileSize) || fileSize < 1 || fileSize > MAX_TRANSFER_BYTES) {
        return jsonResponse({ message: '檔案資料不正確，單檔上限 200 MB。' }, 400)
      }
      const fileId = crypto.randomUUID()
      const storagePath = `sessions/${sessionId}/files/shared/${fileId}/${storageSafeName(fileName)}`
      const bucket = input.privateSource === true ? 'lingoact-teacher-files' : 'lingoact-files'
      const { data, error } = await supabase.storage.from(bucket).createSignedUploadUrl(storagePath)
      if (error) throw error
      return jsonResponse({ fileId, storagePath, bucket, uploadToken: data.token })
    }

    if (action === 'submit_shared_file') {
      const storagePath = typeof input.storagePath === 'string' ? input.storagePath : ''
      const fileName = typeof input.fileName === 'string' ? input.fileName.trim().slice(0, 200) : ''
      const mimeType = typeof input.mimeType === 'string' && input.mimeType.trim()
        ? input.mimeType.trim().slice(0, 150)
        : 'application/octet-stream'
      const fileSize = Number(input.fileSize)
      if (!fileName || !storagePath.startsWith(`sessions/${sessionId}/files/shared/`)
        || !Number.isInteger(fileSize) || fileSize < 1 || fileSize > MAX_TRANSFER_BYTES) {
        return jsonResponse({ message: '檔案資料不正確。' }, 400)
      }
      const { data, error } = await supabase.from('shared_files').insert({
        session_id: sessionId,
        name: fileName,
        mime_type: mimeType,
        file_size: fileSize,
        storage_path: storagePath,
        storage_bucket: input.privateSource === true ? 'lingoact-teacher-files' : 'lingoact-files',
      }).select('*').single()
      if (error) throw error
      return jsonResponse({ file: { ...data, file_url: await teacherSharedFileUrl(supabase, data) } })
    }

    if (action === 'list_shared_files') {
      const { data, error } = await supabase.from('shared_files')
        .select('*').eq('session_id', sessionId).order('created_at')
      if (error) throw error
      const files = await Promise.all((data || []).map(async file => ({ ...file, file_url: await teacherSharedFileUrl(supabase, file).catch(() => '') })))
      return jsonResponse({ files })
    }

    if (action === 'set_shared_file_download') {
      if (!validUuid(input.fileId) || typeof input.downloadable !== 'boolean') return jsonResponse({ message: 'Invalid file download setting.' }, 400)
      const { data, error } = await supabase.from('shared_files').update({ downloadable: input.downloadable })
        .eq('session_id', sessionId).eq('id', input.fileId).select('id').maybeSingle()
      if (error) throw error
      if (!data) return jsonResponse({ message: 'File not found.' }, 404)
      return jsonResponse({ ok: true })
    }

    if (action === 'delete_shared_file') {
      const fileId = input.fileId
      if (!validUuid(fileId)) return jsonResponse({ message: '檔案資料不正確。' }, 400)
      const { data: file, error: findError } = await supabase.from('shared_files')
        .select('storage_path, storage_bucket').eq('id', fileId).eq('session_id', sessionId).maybeSingle()
      if (findError) throw findError
      if (!file) return jsonResponse({ message: '找不到檔案。' }, 404)
      const { error: storageError } = await supabase.storage.from(file.storage_bucket || 'lingoact-files').remove([file.storage_path])
      if (storageError) throw storageError
      const { error: deleteError } = await supabase.from('shared_files').delete().eq('id', fileId)
      if (deleteError) throw deleteError
      return jsonResponse({ deleted: true })
    }

    if (action === 'create_file_request' || action === 'open_photo_task') {
      const photo = action === 'open_photo_task'
      const promptText = typeof input.promptText === 'string' ? input.promptText.trim().slice(0, 1000) : ''
      if (photo && !promptText) return jsonResponse({ message: '請先寫出要學生拍什麼、說明什麼。' }, 400)
      const { error: stopError } = await stopActiveQuestions(supabase, sessionId, new Date().toISOString())
      if (stopError) throw stopError
      const { data: question, error } = await supabase.from('questions').insert({
        session_id: sessionId,
        ...groupAudience,
        type: 'file_upload',
        status: 'active',
        title: photo ? activityTitle(await sessionTrack(), 'photo', '拍照描述') : activityTitle(await sessionTrack(), 'file_upload', '檔案上傳'),
        ...(photo ? { wants_caption: true } : {}),
        prompt_text: promptText || null,
      }).select('*').single()
      if (error) throw error
      const { error: sessionError } = await supabase.from('sessions')
        .update({ current_question_id: question.id }).eq('id', sessionId)
      if (sessionError) throw sessionError
      if (promptText && input.useOriginalPrompt !== true && typeof EdgeRuntime !== 'undefined') {
        EdgeRuntime.waitUntil((async () => {
          const adapted = await rewritePrompt(photo ? 'photo description' : 'file upload', promptText)
          if (adapted === promptText) return
          const { error: updateError } = await supabase.from('questions').update({
            translations: { adapted: { prompt_text: adapted } },
          }).eq('id', question.id).eq('session_id', sessionId)
          if (updateError) throw updateError
        })().catch(error => console.error('File request adaptation failed:', error)))
      }
      return jsonResponse({ question })
    }

    if (action === 'get_file_responses') {
      // The report wants every upload in the session, the modal wants one question.
      const questionId = typeof input.questionId === 'string' ? input.questionId : ''
      if (questionId && !validUuid(questionId)) return jsonResponse({ message: '題目資料不正確。' }, 400)
      let fileQuery = supabase.from('file_responses')
        .select('*').eq('session_id', sessionId)
      if (questionId) fileQuery = fileQuery.eq('question_id', questionId)
      const { data, error } = await fileQuery.order('submitted_at')
      if (error) throw error
      // A spoken 說明 sits in the private bucket, so it reaches the teacher as a
      // signed URL and its path never leaves the server.
      const responses = await Promise.all((data || []).map(async (row) => {
        const withUrl = withFileUrl(row) as Record<string, unknown>
        const { caption_audio_path: audioPath, ...rest } = withUrl
        if (typeof audioPath !== 'string' || !audioPath) return rest
        const { data: signed } = await supabase.storage.from('lingoact-recordings').createSignedUrl(audioPath, 3600)
        return { ...rest, caption_audio_url: signed?.signedUrl || null }
      }))
      return jsonResponse({ responses })
    }

    // Analysis is per file and only ever runs when the presenter asks for it.
    // Marks one student's whole submission, however many files it came in.
    if (action === 'analyze_file_response') {
      const responseId = input.responseId
      if (!validUuid(responseId)) return jsonResponse({ message: '檔案資料不正確。' }, 400)
      const { data: fileRow, error: findError } = await supabase.from('file_responses')
        .select('*').eq('id', responseId).eq('session_id', sessionId).maybeSingle()
      if (findError) throw findError
      if (!fileRow) return jsonResponse({ message: '找不到這個檔案。' }, 404)
      const { data: question, error: questionError } = await supabase.from('questions')
        .select('prompt_text, screenshot_id, wants_caption').eq('id', fileRow.question_id).single()
      if (questionError) throw questionError
      if (question.wants_caption && !fileRow.caption?.trim() && !fileRow.caption_audio_path) {
        return jsonResponse({ message: '這張照片還沒有描述。' }, 400)
      }

      // A student who photographs three pages of working has handed in one
      // answer, not three. Judging a page on its own would judge an argument
      // by its middle, so the pages are read together and the one mark lands
      // on every row — which is also why nobody pays three times for it.
      // Each photo has its own description. Combining the files would score
      // one recording against unrelated pictures and copy it onto every row.
      let submission = [fileRow]
      if (!question.wants_caption) {
        const { data: submissionRows, error: siblingError } = await supabase.from('file_responses')
          .select('*').eq('question_id', fileRow.question_id).eq('participant_id', fileRow.participant_id).order('submitted_at')
        if (siblingError) throw siblingError
        if (submissionRows?.length) submission = submissionRows
      }
      if (input.onlyPending === true && !submission.some(row => ['pending', 'failed'].includes(row.analysis_status))) return jsonResponse({ responses: [] })
      const readable = submission.filter((row) => isAnalyzableFile(row.mime_type, row.name)).slice(0, 6)
      const unreadable = submission.filter((row) => !readable.some((item) => item.id === row.id))
      const markForClient = (row: Record<string, unknown> & { storage_path?: string }) => {
        const { caption_audio_path: _privatePath, ...rest } = row
        return withFileUrl(rest)
      }
      if (!readable.length) {
        const { data: skipped } = await supabase.from('file_responses')
          .update({ analysis_status: 'unsupported', error_message: 'AI 無法讀取這個檔案格式。', analyzed_at: new Date().toISOString() })
          .eq('id', responseId).select('*').single()
        return jsonResponse({ response: skipped ? markForClient(skipped) : null })
      }

      const readableIds = readable.map((row) => row.id)
      const updateMark = (values: Record<string, unknown>) => {
        const update = supabase.from('file_responses').update(values).in('id', readableIds)
        if (!question.wants_caption) return update
        // A recording or caption replaced during grading has its own mark.
        return update.filter('caption_audio_path', fileRow.caption_audio_path == null ? 'is' : 'eq', fileRow.caption_audio_path)
          .filter('caption', fileRow.caption == null ? 'is' : 'eq', fileRow.caption)
      }
      const { data: started, error: startError } = await updateMark({ analysis_status: 'analyzing', error_message: null }).select('id')
      if (startError) throw startError
      if (!started?.length) return jsonResponse({ message: '照片的描述已更新，請重新批改。' }, 409)
      try {
        const files = []
        for (const row of readable) {
          const { data: blob, error: downloadError } = await supabase.storage
            .from('lingoact-files').download(row.storage_path)
          if (downloadError) throw downloadError
          files.push({ fileName: row.name, mimeType: row.mime_type, fileBytes: new Uint8Array(await blob.arrayBuffer()) })
        }

        // 拍照描述: the description is the thing being marked, so it has to
        // travel with the photograph. Spoken ones are downloaded from the
        // private bucket and handed over as audio — asking the model to judge a
        // description it cannot hear would be judging the photograph alone.
        let caption = null
        // Every submission is marked against the class's own level. This used
        // to be built only for 拍照描述, so a 電寫題 from a beginner was judged
        // by no stated standard at all.
        const classInstruction = [
          await classLevelInstruction(supabase, sessionId),
          'Judge the learner against that level. A response that meets the expectations for this level deserves a high mark, and feedback must use words the learner can read.',
        ].join('\n')

        if (question.wants_caption) {
          let audio = null
          if (fileRow.caption_audio_path) {
            const { data: clip, error: clipError } = await supabase.storage
              .from('lingoact-recordings').download(fileRow.caption_audio_path)
            if (clipError || !clip) throw new Error('無法讀取這張照片的錄音，請再試一次。')
            audio = { mimeType: 'audio/wav', bytes: new Uint8Array(await clip.arrayBuffer()) }
          }
          caption = { text: fileRow.caption, audio }
        }

        const analysis = await analyzeFileResponse({
          promptText: question?.prompt_text || null,
          files,
          questionImage: await questionScreenshot(supabase, question?.screenshot_id || null),
          caption,
          classInstruction,
          feedbackSettings: await classFeedbackSettings(supabase, sessionId),
        })
        const { data: updatedRows, error: updateError } = await updateMark({
          analysis_status: 'success',
          analysis_json: analysis,
          error_message: null,
          analyzed_at: new Date().toISOString(),
        }).select('*')
        if (updateError) throw updateError
        if (!updatedRows?.length) return jsonResponse({ message: '照片的描述已更新，請重新批改。' }, 409)
        // The mark is the answer to this question, so it goes where every other
        // question's answer goes: the placeholder row the upload created. From
        // there the roster's score, the 神準 badge, the correct-rate on the
        // report and the Excel sheet all read it without knowing it came from a
        // photograph. partial is not 答對, and an open-ended piece is not marked
        // right or wrong at all.
        const isCorrect = question.wants_caption ? null : analysis.verdict === 'correct' ? true
          : analysis.verdict === 'unscored' ? null
          : false
        const { error: answerError } = await supabase.from('answers')
          .update({ is_correct: isCorrect })
          .eq('question_id', fileRow.question_id)
          .eq('participant_id', fileRow.participant_id)
        if (answerError) throw answerError

        // Anything in the same submission the model cannot open is settled now
        // too, so the presenter is never left with a row asking to be marked
        // that pressing again would not change.
        let skippedRows: Array<Record<string, unknown>> = []
        if (unreadable.length) {
          const { data } = await supabase.from('file_responses').update({
            analysis_status: 'unsupported',
            error_message: 'AI 無法讀取這個檔案格式。',
            analyzed_at: new Date().toISOString(),
          }).in('id', unreadable.map((row) => row.id)).select('*')
          skippedRows = data || []
        }
        const all = [...(updatedRows || []), ...skippedRows].map(markForClient)
        const primary = all.find((row) => row.id === responseId) || all[0]
        return jsonResponse({ response: primary, responses: all })
      } catch (analysisError) {
        const detail = errorDetail(analysisError, 'AI 批改失敗。')
        const { data: failedRows } = await updateMark({
          analysis_status: 'failed',
          error_message: detail.slice(0, 500),
          analyzed_at: new Date().toISOString(),
        }).select('*')
        const all = (failedRows || []).map(markForClient)
        const primary = all.find((row) => row.id === responseId) || all[0]
        return jsonResponse({ response: primary, responses: all, message: detail.slice(0, 500) }, 200)
      }
    }
    if (action === 'prepare_screenshot_upload') {
      const screenshotId = crypto.randomUUID()
      const extension = typeof input.fileName === 'string'
        ? input.fileName.toLowerCase().match(/\.(png|jpe?g|webp)$/)?.[1] || 'png'
        : 'png'
      const normalizedExtension = extension === 'jpeg' ? 'jpg' : extension
      const storagePath = `sessions/${sessionId}/screenshots/${screenshotId}.${normalizedExtension}`
      const { data, error } = await supabase.storage
        .from('lingoact-screenshots')
        .createSignedUploadUrl(storagePath)
      if (error) throw error
      return jsonResponse({
        screenshotId,
        storagePath,
        uploadToken: data.token,
      })
    }

    // 看圖說話. Nothing is written down: the picture comes back to the teacher
    // and is uploaded only if they choose to send it, so the ones they reject
    // leave no row and no object behind. From the upload onwards it travels the
    // screenshot path unchanged — which is why this activity needs no question
    // type, no student view and no results view of its own.
    if (action === 'generate_picture') {
      const direction = typeof input.direction === 'string' ? input.direction.trim().slice(0, 500) : ''
      const classRow = await classFeedbackSettings(supabase, sessionId)

      let storyboard
      try {
        storyboard = await planPictureStory({
          settings: classRow,
          trackId: classRow?.teaching_language ?? null,
          framework: classRow?.level_framework ?? null,
          levelCode: classRow?.level_code ?? null,
          direction,
        })
      } catch (error) {
        return jsonResponse({ message: errorDetail(error, '無法規劃四格圖，請再試一次。') }, 503)
      }

      let image
      try {
        image = await drawPicture(drawingPrompt(storyboard))
      } catch (error) {
        return jsonResponse({ message: errorDetail(error, '無法生成圖片，請再試一次。') }, 503)
      }

      return jsonResponse({ storyboard, image: image.data, mimeType: image.mimeType })
    }

    // The other source for 看圖說話: a picture the teacher already had on
    // screen. Nothing is drawn — the image exists — so this only reads it and
    // writes the instruction the class is given. The bytes come inline rather
    // than through storage: the crop is in the browser already, and recording
    // a screenshot row for a picture that may not be sent is litter.
    if (action === 'describe_picture') {
      const direction = typeof input.direction === 'string' ? input.direction.trim().slice(0, 500) : ''
      const base64 = typeof input.imageBase64 === 'string' ? input.imageBase64 : ''
      const mimeType = typeof input.mimeType === 'string' ? input.mimeType : 'image/png'
      if (!base64) return jsonResponse({ message: '沒有收到圖片。' }, 400)
      // Roughly 8 MB of image once decoded, which is far more than a crop of a
      // screen and well inside what the model accepts.
      if (base64.length > 11_000_000) return jsonResponse({ message: '圖片太大，請框選小一點的範圍。' }, 413)

      const classRow = await classFeedbackSettings(supabase, sessionId)

      try {
        const storyboard = await describePictureSource({
          settings: classRow,
          image: { mimeType, base64 },
          trackId: classRow?.teaching_language ?? null,
          framework: classRow?.level_framework ?? null,
          levelCode: classRow?.level_code ?? null,
          direction,
        })
        return jsonResponse({ storyboard })
      } catch (error) {
        return jsonResponse({ message: errorDetail(error, '無法讀取這張圖片，請再試一次。') }, 503)
      }
    }

    // 即時造句牆. A 問答題 dispatched with the wall switched on in the same call,
    // because the two halves are one action to a teacher: ask for the sentence
    // and put the sentences on the projector.
    if (action === 'open_sentence_wall') {
      const draftPrompt = typeof input.promptText === 'string' ? input.promptText.trim().slice(0, 1000) : ''
      if (!draftPrompt) return jsonResponse({ message: '請先寫出要學生造句的題目。' }, 400)
      const promptText = await rewritePrompt('sentence-writing practice', draftPrompt)
      const answerSeconds = timingSeconds(input.answerSeconds, 600)
      if (answerSeconds === undefined) return jsonResponse({ message: '時間設定不正確。' }, 400)

      // Classroom materials stay in the language the teacher dispatched.
      const translations = {}

      const stoppedAt = new Date().toISOString()
      const { error: stopError } = await stopActiveQuestions(supabase, sessionId, stoppedAt)
      if (stopError) throw stopError

      // No screenshot: the prompt is a 句型, and the wall is where the class
      // looks. Everything else about it is an ordinary 問答題.
      const { data: question, error: questionError } = await supabase.from('questions').insert({
        session_id: sessionId,
        screenshot_id: null,
        type: 'short_answer',
        status: 'active',
        title: activityTitle(await sessionTrack(), 'sentence', '造句'),
        prompt_text: promptText,
        options: [],
        translations,
        allow_multiple: false,
        answer_seconds: answerSeconds,
      }).select('*').single()
      if (questionError) throw questionError

      const { data: session, error: sessionError } = await supabase.from('sessions')
        .update({ current_question_id: question.id, sentence_wall_enabled: true })
        .eq('id', sessionId).eq('status', 'active').select('*').maybeSingle()
      if (sessionError) throw sessionError
      return jsonResponse({ question, session })
    }

    // The write-up. Stored rather than returned only, so closing the panel or
    // reloading does not lose it, and so the session report can find it.
    if (action === 'compose_sentence_wall') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '題目資料格式不正確。' }, 400)
      const [{ data: question }, { data: classRow }] = await Promise.all([
        supabase.from('questions').select('prompt_text').eq('id', questionId).eq('session_id', sessionId).maybeSingle(),
        supabase.from('sessions').select('teaching_language, level_framework, level_code').eq('id', sessionId).maybeSingle(),
      ])
      if (!question) return jsonResponse({ message: '找不到這一題。' }, 404)

      const { data: answers, error: answerError } = await supabase.from('answers')
        .select('answer_text').eq('question_id', questionId).order('submitted_at').limit(200)
      if (answerError) throw answerError
      const sentences = (answers || [])
        .map((answer) => typeof answer.answer_text === 'string' ? answer.answer_text.trim() : '')
        .filter(Boolean)
      if (sentences.length < 2) return jsonResponse({ message: '至少要有兩個句子才能集成。' }, 400)

      let composition
      try {
        composition = await composeSentenceWall({
          prompt: question.prompt_text || '',
          sentences,
          trackId: classRow?.teaching_language ?? null,
          framework: classRow?.level_framework ?? null,
          levelCode: classRow?.level_code ?? null,
        })
      } catch (error) {
        const detail = errorDetail(error, '無法集成這面造句牆。')
        await supabase.from('ai_summaries').insert({
          session_id: sessionId,
          question_id: questionId,
          type: 'sentence_wall',
          input_json: { sentence_count: sentences.length },
          output_json: { error: detail.slice(0, 500) },
          status: 'failed',
        })
        return jsonResponse({ message: detail }, 503)
      }

      const { error: summaryError } = await supabase.from('ai_summaries').insert({
        session_id: sessionId,
        question_id: questionId,
        type: 'sentence_wall',
        input_json: { sentence_count: sentences.length },
        output_json: composition,
        status: 'success',
      })
      if (summaryError) throw summaryError
      return jsonResponse({ composition })
    }

    // 排序寫作: the four panels arrive already cut apart and shuffled. Every
    // learner may choose a different order, so no reference sequence is stored.
    //
    // The shuffle happens before the upload rather than here, and that is the
    // point of it. Panels are recorded as screenshots so that deleting the class
    // still removes them, and screenshots are readable by students — timestamps
    // included. Uploading them in reading order would leave the answer lying in
    // created_at for anyone who thought to sort by it.
    if (action === 'create_picture_writing') {
      const rawPanels: unknown[] = Array.isArray(input.panels) ? input.panels : []
      if (rawPanels.length !== 4) return jsonResponse({ message: '圖片排序需要四格。' }, 400)
      const panels = rawPanels.map((raw) => {
        const panel = raw as { screenshotId?: unknown; storagePath?: unknown; order?: unknown }
        return {
          screenshotId: typeof panel.screenshotId === 'string' ? panel.screenshotId : '',
          storagePath: typeof panel.storagePath === 'string' ? panel.storagePath : '',
          order: typeof panel.order === 'number' ? panel.order : -1,
        }
      })
      const orders = [...new Set(panels.map((panel) => panel.order))].sort()
      if (panels.some((panel) => !validUuid(panel.screenshotId)) || orders.join() !== '1,2,3,4') {
        return jsonResponse({ message: '圖片排序的四格資料不正確。' }, 400)
      }
      for (const panel of panels) {
        if (panel.storagePath !== `sessions/${sessionId}/screenshots/${panel.screenshotId}.${panel.storagePath.split('.').at(-1)}` ||
            !/\.(png|jpg|webp)$/.test(panel.storagePath)) {
          return jsonResponse({ message: '截圖路徑不正確。' }, 400)
        }
      }

      const { data: objectList, error: objectError } = await supabase.storage
        .from('lingoact-screenshots')
        .list(`sessions/${sessionId}/screenshots`, { limit: 1000 })
      if (objectError) throw objectError
      const uploaded = new Set((objectList || []).map((object) => object.name))
      if (panels.some((panel) => !uploaded.has(panel.storagePath.split('/').at(-1) || ''))) {
        return jsonResponse({ message: '找不到已上傳的四格圖片。' }, 400)
      }

      const draftPrompt = typeof input.promptText === 'string' && input.promptText.trim()
        ? input.promptText.trim().slice(0, 1000)
        : await sessionTrack() === 'ja' ? '4枚の絵を順番に並べて、それぞれの絵の下に物語を書いてください。' : await isEnglishSession() ? 'Arrange the four pictures, then write the story below each picture.' : await sessionTrack() === 'putonghua' ? '请先排列四张图片，再根据每张图片写出故事。' : '請自行安排四張圖的順序，並在每張圖下寫出故事。'
      const title = typeof input.title === 'string' && input.title.trim()
        ? input.title.trim().slice(0, 200)
        : activityTitle(await sessionTrack(), 'picture_story', '排序寫作題')
      const suffix = typeof input.promptSuffix === 'string' ? input.promptSuffix.trim().slice(0, 500) : ''
      const adapted = await rewritePrompt('picture story ordering and writing', draftPrompt)
      const promptText = [adapted, suffix].filter(Boolean).join('\n\n')
      const aiGrading = input.aiGrading === true

      const stoppedAt = new Date().toISOString()
      const { error: stopError } = await stopActiveQuestions(supabase, sessionId, stoppedAt)
      if (stopError) throw stopError

      const withUrls = panels.map((panel) => ({
        ...panel,
        publicUrl: supabase.storage.from('lingoact-screenshots').getPublicUrl(panel.storagePath).data.publicUrl,
      }))
      const { error: panelError } = await supabase.from('screenshots').insert(withUrls.map((panel) => ({
        id: panel.screenshotId,
        session_id: sessionId,
        storage_path: panel.storagePath,
        public_url: panel.publicUrl,
        ai_status: 'skipped',
      })))
      if (panelError) throw panelError

      // Picture instructions and language scaffolds are learning material.
      // Keep them in the teaching language, including when reviewing history.
      const translations = {}

      // The question carries no screenshot: the intact picture is the answer,
      // and it never enters the class.
      const questionId = crypto.randomUUID()
      const quizId = crypto.randomUUID()
      const itemId = crypto.randomUUID()
      const { data: question, error: questionError } = await supabase.from('questions').insert({
        id: questionId,
        session_id: sessionId,
        screenshot_id: null,
        type: 'custom_quiz',
        status: 'active',
        title,
        prompt_text: promptText,
        options: [],
        translations,
        allow_multiple: false,
      }).select('*').single()
      if (questionError) throw questionError

      const { error: quizError } = await supabase.from('quizzes').insert({
        id: quizId,
        session_id: sessionId,
        question_id: questionId,
        title,
        direction: promptText,
        requested_count: 1,
        requested_type: 'picture_writing',
        graded: aiGrading,
      })
      if (quizError) throw quizError

      const { error: itemError } = await supabase.from('quiz_items').insert({
        id: itemId,
        quiz_id: quizId,
        position: 1,
        type: 'ordering',
        prompt_text: promptText,
        options: withUrls.map((panel) => panel.screenshotId),
        option_images: withUrls.map((panel) => panel.publicUrl),
        pair_prompts: [],
        points: 100,
        translations: { en: { prompt_text: promptText, options: [], pair_prompts: [] } },
      })
      if (itemError) throw itemError

      const { error: keyError } = await supabase.from('quiz_item_keys').insert({
        item_id: itemId,
        accepted_answers: [],
        rubric: '評估故事是否完整連貫、四段文字是否能形成一篇故事，以及語言表達是否清楚。學生可自行決定圖片順序，不得因順序與原圖不同而扣分。',
      })
      if (keyError) throw keyError

      const { error: sessionError } = await supabase.from('sessions')
        .update({ current_question_id: questionId }).eq('id', sessionId).eq('status', 'active')
      if (sessionError) throw sessionError
      return jsonResponse({ question, quizId })
    }

    if (action === 'get_original_exam_pdf' || action === 'suggest_original_exam_answers') {
      if (!validUuid(input.fileId)) return jsonResponse({ message: '檔案資料不正確。' }, 400)
      const { data: file, error } = await supabase.from('shared_files').select('*')
        .eq('session_id', sessionId).eq('id', input.fileId).maybeSingle()
      if (error) throw error
      if (!file || (file.mime_type !== 'application/pdf' && !/\.pdf$/i.test(file.name))) {
        return jsonResponse({ message: '找不到原卷 PDF。' }, 404)
      }
      if (file.downloadable || file.storage_bucket !== 'lingoact-teacher-files') {
        return jsonResponse({ message: '請把考卷重新上傳為教師專用檔案，避免答案頁已開放給學生。' }, 400)
      }
      const url = await teacherSharedFileUrl(supabase, file)
      if (action === 'get_original_exam_pdf') return jsonResponse({ url })
      const draft = validateQuizPreview(input.draft, true)
      const placements = input.placements
      if (!draft?.graded || draft.sourceFileId !== file.id || draft.items.length > 20 ||
        !draft.items.every(originalExamNeedsAnswer) || !Array.isArray(placements) || placements.length !== draft.items.length ||
        placements.some(item => !item || typeof item.number !== 'string' || !/^\d{1,3}$/.test(item.number) ||
          typeof item.originalNumber !== 'string' || !/^\d{0,3}$/.test(item.originalNumber) ||
          typeof item.passage !== 'string' || item.passage.length > 20000) ||
        new Set(placements.map(item => item.number)).size !== placements.length) {
        return jsonResponse({ message: '無法辨識待補答案的原卷題目。' }, 400)
      }
      const answers = await suggestExamAnswers(url, draft.items.map((item, index) => ({
        ...item, number: placements[index].number, originalNumber: placements[index].originalNumber, passage: placements[index].passage,
      })), req.signal)
      return jsonResponse({ answers })
    }

    if (action === 'prepare_original_exam_page') {
      const { draftId, page } = input
      if (!validUuid(draftId) || !Number.isInteger(page) || page < 1 || page > 100) {
        return jsonResponse({ message: '考卷頁面資料不正確。' }, 400)
      }
      const storagePath = `sessions/${sessionId}/screenshots/${draftId}/exam-${page}.jpg`
      if ((await storedObject(supabase, 'lingoact-screenshots', storagePath)).ok) {
        return jsonResponse({ storagePath, uploadToken: null })
      }
      const { data, error } = await supabase.storage.from('lingoact-screenshots').createSignedUploadUrl(storagePath)
      if (error) throw error
      return jsonResponse({ storagePath, uploadToken: data.token })
    }

    if (action === 'publish_custom_quiz' || action === 'publish_custom_quiz_with_material' || action === 'publish_original_exam') {
      const collectOriginalAnswers = action === 'publish_original_exam' && input.collectOnly === true
      const draft = validateQuizPreview(input.draft, collectOriginalAnswers)
      const answerTime = timingSeconds(input.answerSeconds, action === 'publish_original_exam' ? 10_800 : 600)
      if (!draft || answerTime === undefined) {
        return jsonResponse({ message: '請核對題目、答案、配分和作答時間。' }, 400)
      }
      let sourceText: string | null = null
      let screenshot: { storagePath: string; publicUrl: string } | null = null
      let originalExam = null
      if (action === 'publish_original_exam') {
        const exam = validateOriginalExam(input.originalExam, draft.items.length)
        if (!exam || !draft.sourceFileId || !draft.graded ||
          draft.items.some((item, index) => item.type === 'multiple_choice'
            ? item.options.length !== exam.items[index].labels.length
            : !collectOriginalAnswers && originalExamNeedsAnswer(item))) {
          return jsonResponse({ message: '請核對原卷頁面、題號、答案和配分。' }, 400)
        }
        if (collectOriginalAnswers && draft.items.some(originalExamNeedsAnswer)) draft.graded = false
        if (input.automaticPoints === true) {
          draft.items.forEach((item, index) => { item.points = originalExamPoints(index, draft.items.length) })
        }
        const { data: originalFile, error: originalFileError } = await supabase.from('shared_files').select('storage_bucket, downloadable')
          .eq('session_id', sessionId).eq('id', draft.sourceFileId).maybeSingle()
        if (originalFileError) throw originalFileError
        if (!originalFile || originalFile.downloadable || originalFile.storage_bucket !== 'lingoact-teacher-files') {
          return jsonResponse({ message: '原卷 PDF 必須是教師專用檔案。' }, 400)
        }
        const bucket = supabase.storage.from('lingoact-screenshots')
        for (const page of exam.pages) {
          if (page.image !== `sessions/${sessionId}/screenshots/${draft.id}/exam-${page.number}.jpg`
            || !(await storedObject(supabase, 'lingoact-screenshots', page.image)).ok) {
            return jsonResponse({ message: '找不到原卷預覽頁面，請重試派送。' }, 400)
          }
        }
        originalExam = { ...exam, pages: exam.pages.map(page => ({ ...page, image: bucket.getPublicUrl(page.image).data.publicUrl })) }
      }
      if (action === 'publish_custom_quiz_with_material') {
        if (draft.sourceFileId || (input.quizSourceText === undefined) === (input.sourceImage === undefined)) {
          return jsonResponse({ message: '請選擇一種出題素材。' }, 400)
        }
        if (input.quizSourceText !== undefined) {
          if (typeof input.quizSourceText !== 'string' || !input.quizSourceText.trim() || input.quizSourceText.length > 20000) {
            return jsonResponse({ message: '請輸入教材文字，最多 20,000 字。' }, 400)
          }
          sourceText = input.quizSourceText
        } else {
          let image: ReturnType<typeof parseScreenshotDataUrl>
          let bytes: Uint8Array<ArrayBuffer>
          try {
            image = parseScreenshotDataUrl(input.sourceImage)
            bytes = Uint8Array.from(atob(image.base64), char => char.charCodeAt(0))
          } catch (error) {
            return jsonResponse({ message: errorDetail(error, '請重新截圖。') }, 400)
          }
          const extension = image.mimeType === 'image/jpeg' ? 'jpg' : image.mimeType.split('/')[1]
          // A retry reuses the first upload for this draft and never overwrites a published capture.
          const storagePath = `sessions/${sessionId}/screenshots/${draft.id}.${extension}`
          const bucket = supabase.storage.from('lingoact-screenshots')
          const { error: uploadError } = await bucket.upload(storagePath, bytes, { contentType: image.mimeType, upsert: false })
          if (uploadError && !(await storedObject(supabase, 'lingoact-screenshots', storagePath)).ok) throw uploadError
          screenshot = { storagePath, publicUrl: bucket.getPublicUrl(storagePath).data.publicUrl }
        }
      }
      const { data, error } = await supabase.rpc('publish_previewed_quiz', {
        target_session: sessionId, question_id: draft.id, draft: { ...draft, sourceText, screenshot, originalExam },
        targets: groupAudience.target_participant_ids || null, answer_time: answerTime,
      })
      if (error) throw error
      if (draft.requestedType === 'flashcard') {
        const { data: quiz } = await supabase.from('quizzes').select('id').eq('question_id', draft.id).maybeSingle()
        if (quiz) EdgeRuntime.waitUntil(prepareFlashcardAudioInBackground(sessionId, quiz.id, draft.id, await sessionTrack()))
      }
      return jsonResponse({ question: data })
    }

    if (action === 'create_custom_quiz' || action === 'preview_custom_quiz') {
      const previewOnly = action === 'preview_custom_quiz'
      const pastedText = previewOnly && typeof input.quizSourceText === 'string' ? input.quizSourceText.trim() : ''
      if (pastedText.length > 20000) return jsonResponse({ message: '教材文字上限為 20,000 字。' }, 400)

      const screenshotId = input.screenshotId
      const storagePath = typeof input.storagePath === 'string' ? input.storagePath : ''
      const direction = typeof input.direction === 'string' ? input.direction.trim().slice(0, 2000) : ''
      const requestedCountValue = input.requestedCount === null || input.requestedCount === '' || input.requestedCount === undefined
        ? null
        : Number(input.requestedCount)
      const requestedCount = typeof requestedCountValue === 'number' && Number.isInteger(requestedCountValue) && requestedCountValue >= 1 && requestedCountValue <= 10
        ? requestedCountValue
        : null
      const requestedType = typeof input.requestedType === 'string' ? input.requestedType : 'random'

      // Read once, applied to every source below. The teacher settled this when
      // they created the class; making them restate it in 出題方向 each time is
      // how a Japanese class ends up with Chinese questions.
      const { data: classRow } = await supabase.from('sessions')
        .select('teaching_language, guidance_language, level_framework, level_code').eq('id', sessionId).maybeSingle()
      const fixedLevel = usesLevelledPrompts(classRow?.teaching_language)
      const quizPreviewPrompt = direction
      const classInstruction = [
        trackInstruction(classRow?.teaching_language, fixedLevel),
        levelInstruction(classRow?.level_framework ?? null, classRow?.level_code ?? null, (fixedLevel || previewOnly) ? '' : direction),
      ].join('\n')
      // A quiz can be built from a screenshot or from a file the teacher shared;
      // the two differ only in where the source comes from and whether a
      // screenshot row is recorded alongside it.
      const sharedFileId = input.sharedFileId
      const fromSharedFile = sharedFileId !== undefined && sharedFileId !== null && sharedFileId !== ''
      const documentMode = fromSharedFile && (input.sourceMode === 'exam' || input.sourceMode === 'survey') ? input.sourceMode : null
      // A listening quiz is built from the clip's transcript. Its source image
      // remains private unless the teacher explicitly asks to send it too.
      const listeningClipId = input.listeningClipId
      const fromListening = listeningClipId !== undefined && listeningClipId !== null && listeningClipId !== ''
      if (fromListening && !validUuid(listeningClipId)) return jsonResponse({ message: '語音素材不正確。' }, 400)
      if (fromSharedFile && !validUuid(sharedFileId)) return jsonResponse({ message: '檔案資料不正確。' }, 400)
      const fromInlineImage = !fromSharedFile && !fromListening && input.sourceImage !== undefined
      if (previewOnly && (fromListening || Number(fromSharedFile) + Number(fromInlineImage) + Number(Boolean(pastedText)) !== 1)) {
        return jsonResponse({ message: '請選擇一種出題素材。' }, 400)
      }
      const publishScreenshot = !fromSharedFile && !fromListening && !fromInlineImage && !pastedText
      if (publishScreenshot && !validUuid(screenshotId)) return jsonResponse({ message: '請提供有效的截圖與出題方向。' }, 400)
      if (!previewOnly && !direction && !documentMode) return jsonResponse({ message: '請提供有效的截圖與出題方向。' }, 400)
      if (!['random', 'multiple_choice', 'fill_blank', 'short_answer', 'ordering', 'matching', 'writing', 'flashcard'].includes(requestedType)) {
        return jsonResponse({ message: '測驗題型設定不正確。' }, 400)
      }
      if (input.requestedCount !== null && input.requestedCount !== '' && input.requestedCount !== undefined && requestedCount === null) {
        return jsonResponse({ message: '題數必須介於 1 到 10 之間。' }, 400)
      }
      let sourceUrl = ''
      let sourceImage: { mimeType: string; data: string } | undefined
      let sourceText = ''
      let knownSpeakers: unknown
      let extraInstruction = ''
      let replayLimit: number | null = null
      let listeningScreenshotId: string | null = null
      if (fromListening) {
        const rawLimit = input.replayLimit
        replayLimit = rawLimit === null || rawLimit === undefined || rawLimit === '' ? null : Number(rawLimit)
        if (replayLimit !== null && (!Number.isInteger(replayLimit) || replayLimit < 1 || replayLimit > 10)) {
          return jsonResponse({ message: '重播次數請填 1 到 10，或留空表示不限。' }, 400)
        }
        const { data: clip } = await supabase.from('listening_clips')
          .select('transcript, voices').eq('id', listeningClipId).eq('session_id', sessionId).maybeSingle()
        if (!clip) return jsonResponse({ message: '找不到這段語音。' }, 404)
        if (await sessionTrack() === 'guoyu' && isUnreviewedClassic(clip.transcript, clip.voices)) return jsonResponse({ message: CLASSICS_REVIEW_REQUIRED }, 409)
        if (input.screenshotId !== null && input.screenshotId !== undefined && input.screenshotId !== '') {
          if (!validUuid(input.screenshotId)) return jsonResponse({ message: '圖片資料不正確。' }, 400)
          const { data: sourceScreenshot } = await supabase.from('screenshots')
            .select('id').eq('id', input.screenshotId).eq('session_id', sessionId).maybeSingle()
          if (!sourceScreenshot) return jsonResponse({ message: '找不到這張圖片。' }, 404)
          listeningScreenshotId = sourceScreenshot.id
        }
        sourceText = clip.transcript
        knownSpeakers = clip.voices?.speakers
        extraInstruction = [
          'This is a LISTENING comprehension test. The learners hear the passage read aloud and never see it written down.',
          'Every question must be answerable from hearing alone. Do not ask about spelling, individual characters, punctuation or page layout, and do not tell the learner to "read" anything.',
        ].join('\n')
      } else if (fromSharedFile) {
        const { data: sharedFile, error: sharedFileError } = await supabase.from('shared_files')
          .select('*').eq('id', sharedFileId).eq('session_id', sessionId).maybeSingle()
        if (sharedFileError) throw sharedFileError
        if (!sharedFile) return jsonResponse({ message: '找不到這個檔案。' }, 404)
        if (!isAnalyzableFile(sharedFile.mime_type, sharedFile.name)) {
          return jsonResponse({ message: 'AI 無法讀取這個檔案格式，無法用來出題。' }, 400)
        }
        sourceUrl = await teacherSharedFileUrl(supabase, sharedFile)
        if (previewOnly) extraInstruction = 'The source file stays private. Create new interactive items, never a photo or layout of the old worksheet. In automatic mixed mode retain the skills and variety of the source exam, including choice, fills, ordering, matching and translation when present. Include the passage or excerpt students need to answer each item. The teacher can request a different mix.'
      } else if (pastedText) {
        sourceText = pastedText
        extraInstruction = 'Students see the original teacher-supplied text above the quiz. Ask questions they can answer from that text. Refer to it without repeating the full passage or revealing answers in the questions.'
      } else if (fromInlineImage) {
        try {
          const { mimeType, base64 } = parseScreenshotDataUrl(input.sourceImage)
          sourceImage = { mimeType, data: base64 }
        } catch (error) {
          return jsonResponse({ message: errorDetail(error, '請重新截圖。') }, 400)
        }
        extraInstruction = previewOnly
          ? 'Students see the original screenshot above the quiz. Ask questions they can answer from its visible content. Do not reveal answers in the questions.'
          : 'Students will not see the source screenshot. Make each question self-contained, including any excerpt needed to answer it without showing the answer.'
      } else {
        if (storagePath !== `sessions/${sessionId}/screenshots/${screenshotId}.${storagePath.split('.').at(-1)}` ||
            !/\.(png|jpg|webp)$/.test(storagePath)) {
          return jsonResponse({ message: '截圖路徑不正確。' }, 400)
        }

        const stored = await storedObject(supabase, 'lingoact-screenshots', storagePath)
        if (!stored.ok) {
          return jsonResponse({ message: `找不到已上傳的截圖：${stored.detail}` }, 400)
        }

        const { data: publicData } = supabase.storage.from('lingoact-screenshots').getPublicUrl(storagePath)
        sourceUrl = publicData.publicUrl
      }

      // Leave time to store either a complete quiz or the failure before the
      // Edge worker is stopped, even when Gemini needs a second pass.
      const quizDeadline = AbortSignal.timeout(60_000)
      const generateQuiz = () => documentMode ? generateDocumentQuiz(sourceUrl, documentMode, direction, classInstruction, quizDeadline, previewOnly) : generateCustomQuiz({
        deadline: quizDeadline,
        sourceUrl: sourceUrl || undefined,
        sourceImage,
        sourceText: sourceText || undefined,
        knownSpeakers,
        listeningSource: fromListening,
        teacherDirected: previewOnly,
        uploadedQuizSource: previewOnly && fromSharedFile,
        extraInstruction: [previewOnly ? trackInstruction(classRow?.teaching_language, fixedLevel) : classInstruction, extraInstruction].filter(Boolean).join('\n'),
        teachingLanguage: resolveTrack(classRow?.teaching_language).promptLanguage,
        teachingTrack: classRow?.teaching_language,
        guidanceLanguage: guidanceLanguageName(classRow?.guidance_language),
        levelFramework: classRow?.level_framework ?? null,
        levelCode: classRow?.level_code ?? null,
        direction,
        requestedCount,
        requestedType: requestedType as 'random' | 'multiple_choice' | 'fill_blank' | 'short_answer' | 'ordering' | 'matching' | 'writing' | 'flashcard',
      })

      const hskReviewLevel = hskStrictLevel(classRow?.level_framework, classRow?.level_code)
      const listeningFramework = classRow?.level_framework
      const listeningLevel = hskReviewLevel || tbclLevelOf(listeningFramework, classRow?.level_code)
      if (fromListening && listeningLevel) {
        requireListeningReview(listeningFramework, await reviewListeningScript(supabase, sessionId, listeningFramework, listeningLevel, sourceText, knownSpeakers))
      }
      if (previewOnly) {
        const generated = await generateQuiz()
        if (!generated.items.length) return jsonResponse({ message: '無法從這份素材建立完整測驗。' }, 422)
        return jsonResponse({ draft: {
          id: crypto.randomUUID(), title: generated.title, direction, requestedType,
          sourceFileId: fromSharedFile ? sharedFileId : null,
          graded: documentMode !== 'survey' && !['writing', 'flashcard'].includes(requestedType),
          coaching: requestedType === 'writing' && input.coaching === true,
          surveyDescription: 'description' in generated ? generated.description : null,
          items: generated.items.map(item => ({ ...item, allow_multiple: 'allow_multiple' in item ? item.allow_multiple : false })),
        } })
      }

      const checkedQuiz = hskReviewLevel ? await generateQuiz() : null

      const stoppedAt = new Date().toISOString()
      const { error: stopError } = await stopActiveQuestions(supabase, sessionId, stoppedAt)
      if (stopError) throw stopError

      // Inline images are only used to generate the quiz and never published in
      // the screenshot bucket or attached to the student question.
      if (publishScreenshot) {
        const { error: screenshotError } = await supabase.from('screenshots').insert({
          id: screenshotId,
          session_id: sessionId,
          storage_path: storagePath,
          public_url: sourceUrl,
          ai_status: 'pending',
        })
        if (screenshotError) throw screenshotError
      }

      const questionId = crypto.randomUUID()
      const quizId = crypto.randomUUID()
      const { data: pendingQuestion, error: questionError } = await supabase.from('questions').insert({
        id: questionId,
        ...groupAudience,
        session_id: sessionId,
        screenshot_id: publishScreenshot ? screenshotId : listeningScreenshotId,
        listening_clip_id: fromListening ? listeningClipId : null,
        replay_limit: replayLimit,
        type: 'custom_quiz',
        status: 'active',
        title: classRow?.teaching_language === 'ja' ? '問題を準備中…' : classRow?.teaching_language === 'en' ? 'Preparing questions…' : '出題中，請稍候',
        prompt_text: quizPreviewPrompt,
        options: [],
        translations: { en: { title: 'Preparing questions, please wait', prompt_text: quizPreviewPrompt, options: [] } },
        allow_multiple: false,
      }).select('*').single()
      if (questionError) throw questionError

      const { error: sessionError } = await supabase.from('sessions')
        .update({ current_question_id: questionId }).eq('id', sessionId).eq('status', 'active')
      if (sessionError) throw sessionError

      const generateInBackground = async () => {
        try {
          const generated = checkedQuiz ?? await generateQuiz()
          if (publishScreenshot) {
            const { error: screenshotUpdateError } = await supabase.from('screenshots').update({
              ai_status: 'success',
              screen_summary: { quiz_title: generated.title, item_count: generated.items.length },
            }).eq('id', screenshotId)
            if (screenshotUpdateError) throw screenshotUpdateError
          }

          const { error: quizError } = await supabase.from('quizzes').insert({
            id: quizId,
            session_id: sessionId,
            question_id: questionId,
            title: generated.title,
            direction,
            requested_count: requestedCount,
            requested_type: requestedType,
            graded: documentMode !== 'survey' && !['writing', 'flashcard'].includes(requestedType),
            ...(documentMode ? { total_points: generated.items.reduce((sum, item) => sum + item.points, 0),
              survey_description: 'description' in generated ? generated.description : null } : {}),
            // Only 寫作教練 has anything to coach; asking for it on a quiz would
            // put a "show the coach" button beside a multiple choice.
            coaching: requestedType === 'writing' && input.coaching === true,
            // Kept so the deck can be added to later; a screenshot-sourced one
            // finds its way back through questions.screenshot_id instead.
            source_file_id: fromSharedFile ? sharedFileId : null,
          })
          if (quizError) throw quizError

          const { error: itemError } = await supabase.from('quiz_items').insert(generated.items.map((item) => ({
            id: item.id,
            quiz_id: quizId,
            position: item.position,
            type: item.type,
            prompt_text: item.prompt_text,
            options: item.options,
            pair_prompts: item.pair_prompts,
            points: item.points,
            ...(documentMode && 'allow_multiple' in item ? { allow_multiple: item.allow_multiple, survey_details: item.survey_details } : {}),
            // 單字卡: which side is the word, so the 標音 lands on it and not on
            // the gloss beside it.
            prompt_is_word: item.prompt_is_word,
            translations: item.translations,
          })))
          if (itemError) throw itemError

          const { error: keyError } = await supabase.from('quiz_item_keys').insert(generated.items.map((item) => ({
            item_id: item.id,
            accepted_answers: item.accepted_answers,
            rubric: item.rubric,
          })))
          if (keyError) throw keyError

          const { error: questionUpdateError } = await supabase.from('questions').update({
            title: generated.title,
            answer_seconds: timingSeconds(input.answerSeconds, 180),
            started_at: new Date().toISOString(),
            translations: { en: { title: 'AI custom quiz', prompt_text: quizPreviewPrompt, options: [] } },
          }).eq('id', questionId)
          if (questionUpdateError) throw questionUpdateError
          if (requestedType === 'flashcard') {
            await prepareFlashcardAudioInBackground(sessionId, quizId, questionId, classRow?.teaching_language)
          }
        } catch (error) {
          const detail = errorDetail(error, 'AI quiz generation failed.')
          console.error('custom quiz generation failed', detail)
          await Promise.all([
            publishScreenshot ? supabase.from('screenshots').update({
              ai_status: 'failed',
              screen_summary: { error: detail.slice(0, 500) },
            }).eq('id', screenshotId) : Promise.resolve(),
            supabase.from('questions').update({
              title: classRow?.teaching_language === 'ja' ? '問題を生成できませんでした。もう一度配信してください。' : classRow?.teaching_language === 'en' ? 'Question generation failed. Please try again.' : '出題失敗，請重新派送',
              translations: { en: { title: 'Question generation failed. Please send it again.', prompt_text: quizPreviewPrompt, options: [] } },
            }).eq('id', questionId),
          ])
        }
      }

      EdgeRuntime.waitUntil(generateInBackground())
      return jsonResponse({ question: pendingQuestion, quizId, generating: true }, 202)
    }

    // AI 批改 for 寫作教練, one student at a time and only when asked. It writes
    // a mark as well as feedback, judged against the level the class is set to,
    // and the teacher can change both before the class sees either. Work
    // already paid for is never redone — the same rule the upload marking
    // follows — so a second press costs nothing unless the teacher explicitly
    // asks for a re-read.
    if (action === 'analyze_writing_attempt') {
      const attemptId = input.attemptId
      if (!validUuid(attemptId)) return jsonResponse({ message: '作答資料不正確。' }, 400)
      const { data: attempt, error: attemptError } = await supabase.from('quiz_attempts')
        .select('id, quiz_id, session_id, composition, participant_id, question_id').eq('id', attemptId).eq('session_id', sessionId).maybeSingle()
      if (attemptError) throw attemptError
      if (!attempt) return jsonResponse({ message: '找不到這份作答。' }, 404)

      const [{ data: quiz }, { data: answers }, { data: items }] = await Promise.all([
        supabase.from('quizzes').select('direction, graded, requested_type, survey_description').eq('id', attempt.quiz_id).maybeSingle(),
        supabase.from('quiz_item_answers').select('id, item_id, answer_text, feedback').eq('attempt_id', attemptId),
        supabase.from('quiz_items').select('id, prompt_text, position').eq('quiz_id', attempt.quiz_id).order('position'),
      ])
      if (quiz?.graded !== false || typeof quiz.survey_description === 'string') return jsonResponse({ message: '這不是寫作教練，請用原本的評分。' }, 400)

      const promptById = new Map((items || []).map((item) => [item.id, item.prompt_text as string]))
      const positionById = new Map((items || []).map((item) => [item.id, item.position as number]))
      const written = (answers || []).filter((answer) => (answer.answer_text || '').trim())
        .sort((a, b) => (positionById.get(a.item_id) || 0) - (positionById.get(b.item_id) || 0))
      if (!written.length) return jsonResponse({ message: '這位學員沒有寫任何內容。' }, 400)
      const writingProcess = quiz.requested_type === GUOYU_WRITING_PROCESS
      const finalWriting = (attempt.composition || '').trim() || (
        (writingProcess || quiz.requested_type === 'writing') ? written.map((answer) => answer.answer_text).join('\n\n') : ''
      )
      const needsRevision = Boolean(finalWriting)
      const { data: reviewedAttempt } = await supabase.from('quiz_attempts')
        .select('revision').eq('id', attemptId).maybeSingle()
      const revisionDone = !needsRevision || Boolean(reviewedAttempt?.revision)
      if (!input.force && revisionDone && written.every((answer) => answer.feedback)) {
        return jsonResponse({ alreadyReviewed: true, answers: written })
      }

      const { data: classRow } = await supabase.from('sessions')
        .select('teaching_language, level_framework, level_code').eq('id', sessionId).maybeSingle()

      let review
      try {
        review = await reviewWriting({
          direction: quiz?.direction || '',
          fields: written.map((answer) => ({
            itemId: answer.item_id as string,
            prompt: promptById.get(answer.item_id as string) || '',
            text: ((writingProcess && finalWriting ? finalWriting : answer.answer_text) || '').slice(0, 4000),
          })),
          feedbackSettings: await classFeedbackSettings(supabase, sessionId),
          composition: finalWriting.slice(0, 12000),
          trackId: classRow?.teaching_language ?? null,
          framework: classRow?.level_framework ?? null,
          levelCode: classRow?.level_code ?? null,
        })
      } catch (error) {
        return jsonResponse({ message: errorDetail(error, '批改失敗，請再試一次。') }, 503)
      }

      const feedbackByItem = new Map(review.fields.map((field) => [field.itemId, field]))
      for (const answer of written) {
        const field = feedbackByItem.get(answer.item_id as string)
        if (!field) continue
        const { error: writeError } = await supabase.from('quiz_item_answers')
          // Per-field scores stay untouched. The mark is for the piece, not for
          // each box, and splitting it across the fields would invent a
          // breakdown the model was never asked for.
          .update({ feedback: { zh_tw: field.zhTw, en: field.en } }).eq('id', answer.id)
        if (writeError) throw writeError
      }
      const { error: overallError } = await supabase.from('quiz_attempts')
        .update({
          feedback: { zh_tw: review.overall.zhTw, en: review.overall.en },
          // A mark out of 100, which the teacher may overwrite. Status stays
          // where it is so the corrected article remains on the learner's
          // submitted-work page; the touch below wakes that page immediately.
          total_score: review.score,
          max_score: 100,
          // The corrected article, which the student's own page diffs against
          // what they wrote and shows marked up.
          revision: review.revision ? { zh_tw: review.revision.zhTw, notes: review.revision.notes } : null,
          ...(finalWriting && !attempt.composition ? { composition: finalWriting.slice(0, 12000) } : {}),
        }).eq('id', attemptId)
      if (overallError) throw overallError

      await touchWritingAnswer(supabase, attempt.question_id as string, attempt.participant_id as string)

      const { data: refreshed } = await supabase.from('quiz_item_answers')
        .select('*').eq('attempt_id', attemptId)
      return jsonResponse({ answers: refreshed || [], overall: review.overall, revision: review.revision, score: review.score, maxScore: 100 })
    }

    // The teacher's final version of a piece of writing and its marking. The AI
    // is a first pass: every field, the joined article, the revision, comments
    // and score remain the teacher's to correct before they send it back.
    if (action === 'save_writing_review') {
      const attemptId = input.attemptId
      if (!validUuid(attemptId)) return jsonResponse({ message: '作答資料不正確。' }, 400)
      const { data: attempt, error: attemptError } = await supabase.from('quiz_attempts')
        .select('id, quiz_id, participant_id, question_id, composition, revision').eq('id', attemptId).eq('session_id', sessionId).maybeSingle()
      if (attemptError) throw attemptError
      if (!attempt) return jsonResponse({ message: '找不到這份作答。' }, 404)

      const { data: quiz } = await supabase.from('quizzes').select('graded, survey_description').eq('id', attempt.quiz_id).maybeSingle()
      if (quiz?.graded !== false || typeof quiz.survey_description === 'string') return jsonResponse({ message: '這不是寫作教練，請用原本的評分。' }, 400)

      // Out of 100, or cleared back to unmarked. Anything else is a typo.
      let totalScore: number | null = null
      if (input.score !== null && input.score !== undefined && input.score !== '') {
        const parsed = Number(input.score)
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
          return jsonResponse({ message: '分數請填 0 到 100。' }, 400)
        }
        totalScore = Math.round(parsed)
      }

      const overall = typeof input.overall === 'string' ? input.overall.trim().slice(0, 2000) : ''
      // The teacher writes in one language. Putting it in both slots is what
      // stops a learner reading in the other one from being shown the AI's
      // original text, which the teacher has just overruled.
      const overallFeedback = overall ? { zh_tw: overall, en: overall } : null

      const attemptValues: Record<string, unknown> = {
        total_score: totalScore,
        max_score: totalScore === null ? null : 100,
        feedback: overallFeedback,
      }
      if (Object.prototype.hasOwnProperty.call(input, 'composition')) {
        const composition = typeof input.composition === 'string' ? input.composition.trim().slice(0, 12000) : ''
        attemptValues.composition = composition || null
      }
      if (Object.prototype.hasOwnProperty.call(input, 'revision')) {
        const revision = typeof input.revision === 'string' ? input.revision.trim().slice(0, 12000) : ''
        const oldRevision = attempt.revision as { zh_tw?: unknown; notes?: unknown } | null
        // Notes describe exact before/after fragments. Keep them only while the
        // revised article itself is unchanged; otherwise they would explain a
        // version the learner is no longer looking at.
        const notes = oldRevision?.zh_tw === revision && Array.isArray(oldRevision?.notes) ? oldRevision.notes : []
        attemptValues.revision = revision ? { zh_tw: revision, notes } : null
      }

      const { error: attemptWriteError } = await supabase.from('quiz_attempts').update(attemptValues).eq('id', attemptId)
      if (attemptWriteError) throw attemptWriteError

      const fields = Array.isArray(input.fields) ? input.fields : []
      for (const raw of fields.slice(0, 50)) {
        const field = raw as { itemId?: unknown; text?: unknown; answerText?: unknown }
        if (typeof field.itemId !== 'string' || !validUuid(field.itemId)) continue
        const text = typeof field.text === 'string' ? field.text.trim().slice(0, 2000) : ''
        const values: Record<string, unknown> = { feedback: text ? { zh_tw: text, en: text } : null }
        if (Object.prototype.hasOwnProperty.call(field, 'answerText')) {
          const answerText = typeof field.answerText === 'string' ? field.answerText.trim().slice(0, 4000) : ''
          values.answer_text = answerText || null
        }
        const { error } = await supabase.from('quiz_item_answers')
          .update(values)
          .eq('attempt_id', attemptId).eq('item_id', field.itemId)
        if (error) throw error
      }

      await touchWritingAnswer(supabase, attempt.question_id as string, attempt.participant_id as string)

      const [{ data: saved }, { data: savedAnswers }] = await Promise.all([
        supabase.from('quiz_attempts').select('*').eq('id', attemptId).maybeSingle(),
        supabase.from('quiz_item_answers').select('*').eq('attempt_id', attemptId),
      ])
      return jsonResponse({ attempt: saved, answers: savedAnswers || [] })
    }

    // 單字卡 標音. The readings arrive already chosen and the font already cut:
    // the source face is 17 MB and sits on the teacher's machine, so subsetting
    // happens there and this only files the result.
    if (action === 'set_quiz_annotation') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '測驗資料格式不正確。' }, 400)
      const { data: quiz } = await supabase.from('quizzes').select('id')
        .eq('question_id', questionId).eq('session_id', sessionId).maybeSingle()
      if (!quiz) return jsonResponse({ message: '找不到這份測驗。' }, 404)

      const rows = Array.isArray(input.items) ? input.items : []
      const { data: items } = await supabase.from('quiz_items').select('id').eq('quiz_id', quiz.id)
      const known = new Set((items || []).map((item) => item.id))

      const fontBase64 = typeof input.fontBase64 === 'string' ? input.fontBase64 : ''
      let fontUrl: string | null = null
      if (fontBase64) {
        const bytes = Uint8Array.from(atob(fontBase64), (character) => character.charCodeAt(0))
        if (bytes.length > 2 * 1024 * 1024) return jsonResponse({ message: '字型子集過大。' }, 413)
        // A rebuilt subset must have a new URL. Reusing the old object path
        // left browsers holding the already-loaded FontFace, so cards added
        // later carried readings the old subset had no glyphs for.
        const fontPath = `${sessionId}/cards-${questionId}-${crypto.randomUUID()}.woff2`
        const { error: uploadError } = await supabase.storage
          .from('lingoact-listening').upload(fontPath, bytes, { contentType: 'font/woff2' })
        if (uploadError) throw uploadError
        fontUrl = supabase.storage.from('lingoact-listening').getPublicUrl(fontPath).data.publicUrl
      }

      // The reading goes on whichever side the word is. A card asked the other
      // way round — 看詞選解釋 — has the word in the prompt and three glosses in
      // the options, and annotating the glosses put 注音 on 「不同之處」 under a
      // question about 「差異」.
      for (const raw of rows) {
        const row = raw as { itemId?: unknown; readings?: unknown; promptReading?: unknown }
        const itemId = typeof row.itemId === 'string' ? row.itemId : ''
        if (!known.has(itemId)) continue
        const readings = Array.isArray(row.readings)
          ? row.readings.map((reading) => typeof reading === 'string' ? reading : '')
          : []
        const promptReading = typeof row.promptReading === 'string' ? row.promptReading : ''
        const { error: itemError } = await supabase.from('quiz_items')
          .update({ option_readings: readings, prompt_reading: promptReading || null }).eq('id', itemId)
        if (itemError) throw itemError
      }

      const { error: questionError } = await supabase.from('questions')
        .update({ card_font_url: fontUrl }).eq('id', questionId).eq('session_id', sessionId)
      if (questionError) throw questionError
      return jsonResponse({ cardFontUrl: fontUrl })
    }

    // 增減詞彙量: the deck the AI produced is a first draft, and the teacher is
    // the one who knows which words this class actually needs.
    if (action === 'edit_quiz_items') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '測驗資料格式不正確。' }, 400)
      const { data: quiz } = await supabase.from('quizzes').select('*')
        .eq('question_id', questionId).eq('session_id', sessionId).maybeSingle()
      if (!quiz || quiz.requested_type !== 'flashcard') return jsonResponse({ message: '找不到這疊字詞卡。' }, 404)

      const removeId = typeof input.removeItemId === 'string' ? input.removeItemId : ''
      const addCount = Number(input.addCount)

      if (removeId) {
        if (!validUuid(removeId)) return jsonResponse({ message: '卡片資料不正確。' }, 400)
        const { data: remaining } = await supabase.from('quiz_items')
          .select('id').eq('quiz_id', quiz.id)
        if ((remaining || []).length <= 1) return jsonResponse({ message: '至少要留一張。' }, 400)
        const { error: deleteError } = await supabase.from('quiz_items')
          .delete().eq('id', removeId).eq('quiz_id', quiz.id)
        if (deleteError) throw deleteError
      }

      // One call per press, and a call cannot exceed ten items — see the
      // schema comment in custom-quiz.ts. The deck itself may reach thirty.
      if (Number.isInteger(addCount) && addCount > 0 && addCount <= 10) {
        const { data: existing } = await supabase.from('quiz_items')
          .select('id, position, prompt_text, prompt_is_word').eq('quiz_id', quiz.id).order('position')
        const taken = (existing || []).length
        if (taken + addCount > 30) return jsonResponse({ message: '一疊最多 30 張。' }, 400)

        const { data: question } = await supabase.from('questions')
          .select('screenshot_id, listening_clip_id').eq('id', questionId).eq('session_id', sessionId).maybeSingle()
        // Listening decks use the transcript even if an optional image was shown.
        let sourceUrl = ''
        let sourceText = ''
        if (question?.listening_clip_id) {
          const { data: clip, error } = await supabase.from('listening_clips')
            .select('transcript').eq('id', question.listening_clip_id).eq('session_id', sessionId).maybeSingle()
          if (error) throw error
          sourceText = clip?.transcript || ''
        } else if (question?.screenshot_id) {
          const { data: screenshot } = await supabase.from('screenshots')
            .select('public_url').eq('id', question.screenshot_id).eq('session_id', sessionId).maybeSingle()
          sourceUrl = screenshot?.public_url || ''
        } else if (quiz.source_file_id) {
          const { data: file } = await supabase.from('shared_files')
            .select('storage_path, storage_bucket').eq('id', quiz.source_file_id).eq('session_id', sessionId).maybeSingle()
          if (file) sourceUrl = await teacherSharedFileUrl(supabase, file)
        }
        if (!sourceUrl && !sourceText) return jsonResponse({ message: '找不到原始教材，無法再出卡。' }, 400)

        const { data: classRow } = await supabase.from('sessions')
          .select('teaching_language, guidance_language, level_framework, level_code').eq('id', sessionId).maybeSingle()
        // What each card TEACHES, not every word printed on it. A card's other
        // options are distractors drawn from the same lesson by design, so
        // treating them as covered makes a thirteen-word lesson look exhausted
        // after five cards and every 再出 refuse.
        const { data: existingKeys, error: existingKeyError } = await supabase.from('quiz_item_keys')
          .select('item_id, accepted_answers').in('item_id', (existing || []).map((item) => item.id))
        if (existingKeyError) throw existingKeyError
        const answersByItem = new Map((existingKeys || []).map(key => [key.item_id, key.accepted_answers?.[0]]))
        const covered = (existing || []).flatMap(item => {
          const word = item.prompt_is_word ? item.prompt_text : answersByItem.get(item.id)
          return typeof word === 'string' && word ? [word] : []
        })
        try {
          const generated = await generateCustomQuiz({
            sourceUrl: sourceUrl || undefined,
            sourceText: sourceText || undefined,
            extraInstruction: [
              trackInstruction(classRow?.teaching_language),
              levelInstruction(classRow?.level_framework ?? null, classRow?.level_code ?? null, quiz.direction),
            ].filter(Boolean).join('\n'),
            teachingLanguage: resolveTrack(classRow?.teaching_language).promptLanguage,
            teachingTrack: classRow?.teaching_language,
            guidanceLanguage: guidanceLanguageName(classRow?.guidance_language),
            levelFramework: classRow?.level_framework ?? null,
            levelCode: classRow?.level_code ?? null,
            direction: quiz.direction,
            requestedCount: addCount,
            requestedType: 'flashcard',
            flashcardContinuation: { promptIsWord: existing?.[0]?.prompt_is_word === true, covered },
          })
          const fresh = generated.items
          if (!fresh.length) {
            return jsonResponse({ message: '這份教材裡的詞已經都出過了，沒有新的可以再出。' }, 409)
          }
          const occupied = new Set((existing || []).map(item => item.position))
          const positions = Array.from({ length: 30 }, (_, index) => index + 1).filter(position => !occupied.has(position))
          const added = fresh.map((item, index) => ({
            id: item.id,
            quiz_id: quiz.id,
            position: positions[index],
            type: item.type,
            prompt_text: item.prompt_text,
            options: item.options,
            pair_prompts: item.pair_prompts,
            points: item.points,
            // 單字卡: which side is the word, so the 標音 lands on it and not on
            // the gloss beside it.
            prompt_is_word: item.prompt_is_word,
            translations: item.translations,
          }))
          const { error: insertError } = await supabase.from('quiz_items').insert(added)
          if (insertError) throw insertError
          const { error: keyError } = await supabase.from('quiz_item_keys').insert(fresh.map((item) => ({
            item_id: item.id,
            accepted_answers: item.accepted_answers,
            rubric: item.rubric,
          })))
          if (keyError) {
            const { error: cleanupError } = await supabase.from('quiz_items').delete().eq('quiz_id', quiz.id).in('id', added.map(item => item.id))
            if (cleanupError) console.error('Could not clean up unkeyed flashcards', cleanupError)
            throw keyError
          }
        } catch (error) {
          return jsonResponse({ message: errorDetail(error, '再出卡失敗，請再試一次。') }, 503)
        }
      }

      // Positions are renumbered so a deck with a hole in it does not carry that
      // hole into the next edit, where it would collide.
      const { data: finalItems } = await supabase.from('quiz_items')
        .select('id, position').eq('quiz_id', quiz.id).order('position')
      for (const [index, item] of (finalItems || []).entries()) {
        if (item.position === index + 1) continue
        await supabase.from('quiz_items').update({ position: index + 1 }).eq('id', item.id)
      }
      // New words change the glyph subset. Clearing every reading makes the
      // existing annotation pass rebuild one coherent deck, including the new
      // cards, rather than leaving only those cards unlabelled.
      const { error: clearReadingError } = await supabase.from('quiz_items')
        .update({ prompt_reading: null, option_readings: [] }).eq('quiz_id', quiz.id)
      if (clearReadingError) throw clearReadingError
      // quiz_items is intentionally not a public realtime table. Touching the
      // parent question safely tells every student page to refetch the deck.
      const { error: notifyError } = await supabase.from('questions')
        .update({ card_font_url: null }).eq('id', questionId).eq('session_id', sessionId)
      if (notifyError) throw notifyError
      if (addCount) EdgeRuntime.waitUntil(prepareFlashcardAudioInBackground(sessionId, quiz.id, questionId))
      return jsonResponse({ count: (finalItems || []).length })
    }

    if (action === 'get_session_custom_quiz_results') {
      const quizzes = await readResultPages<{ id: string }>((start, end) => supabase.from('quizzes').select('*')
        .eq('session_id', sessionId).order('created_at').order('id').range(start, end))
      const quizIds = quizzes.map(quiz => quiz.id)
      const attempts = await readResultPages<{ id: string }>((start, end) => supabase.from('quiz_attempts')
        .select(input.attemptsOnly === true ? 'id, quiz_id, question_id, participant_id, status, total_score, max_score, submitted_at' : '*')
        .eq('session_id', sessionId).order('submitted_at').order('id').range(start, end))
      if (input.attemptsOnly === true) return jsonResponse({ quizzes, attempts, items: [], answers: [], keys: [] })
      const items = await readIdBatches<{ id: string }>(quizIds, (ids, start, end) => supabase.from('quiz_items')
        .select('*').in('quiz_id', ids).order('quiz_id').order('position').order('id').range(start, end))
      const [keys, answers] = await Promise.all([
        readIdBatches(items.map(item => item.id), (ids, start, end) => supabase.from('quiz_item_keys')
          .select('*').in('item_id', ids).order('item_id').range(start, end)),
        readIdBatches(attempts.map(attempt => attempt.id), (ids, start, end) => supabase.from('quiz_item_answers')
          .select('*').in('attempt_id', ids).order('id').range(start, end)),
      ])
      return jsonResponse({ quizzes, items, attempts, answers, keys })
    }

    if (action === 'get_handwriting_checks') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '手寫題目不正確。' }, 400)
      const page = Number.isSafeInteger(input.page) && input.page >= 0 && input.page <= 1000 ? Number(input.page) : 0
      const pageSize = 40
      const { data, error } = await supabase.from('handwriting_checks')
        .select('id, participant_id, character, ink, result, wrong_stroke, expected_strokes, created_at')
        .eq('question_id', questionId).eq('session_id', sessionId)
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .range(page * pageSize, (page + 1) * pageSize)
      if (error) throw error
      const checks = (data || []).slice(0, pageSize)
      const ids = [...new Set(checks.map(check => check.participant_id))]
      const { data: names, error: nameError } = ids.length
        ? await supabase.from('participants').select('id,name').eq('session_id', sessionId).in('id', ids)
        : { data: [], error: null }
      if (nameError) throw nameError
      const byId = new Map((names || []).map(participant => [participant.id, { name: participant.name }]))
      return jsonResponse({ checks: checks.map(check => ({ ...check, participants: byId.get(check.participant_id) || null })), hasMore: (data || []).length > pageSize })
    }

    if (action === 'get_custom_quiz_results') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '測驗資料格式不正確。' }, 400)
      const [{ data: question, error: questionError }, { data: quiz, error: quizError }] = await Promise.all([
        supabase.from('questions').select('title, created_at, screenshot_id, share_screenshot, karaoke_cues')
          .eq('id', questionId).eq('session_id', sessionId).maybeSingle(),
        supabase.from('quizzes').select('*').eq('question_id', questionId).eq('session_id', sessionId).maybeSingle(),
      ])
      if (questionError) throw questionError
      if (quizError) throw quizError
      if (!question) return jsonResponse({ message: '找不到自訂測驗。' }, 404)
      const publication = quizPublicationState(question, Boolean(quiz))
      if (publication === 'failed') {
        return jsonResponse({ message: 'AI 出題暫時失敗，請重新派送。', generating: false }, 503)
      }
      if (!quiz || publication === 'pending') {
        return jsonResponse({ generating: true, quiz: null, items: [], attempts: [], answers: [], keys: [], tries: [], screenshot: null }, 202)
      }
      const [{ data: items, error: itemError }, { data: attempts, error: attemptError }, { data: readingPassage, error: passageError }, { data: sessionView, error: sessionViewError }] = await Promise.all([
        supabase.from('quiz_items').select('*').eq('quiz_id', quiz.id).order('position'),
        supabase.from('quiz_attempts').select('*').eq('quiz_id', quiz.id).order('submitted_at'),
        supabase.from('reading_passages').select('*').eq('question_id', questionId).eq('session_id', sessionId).maybeSingle(),
        supabase.from('sessions').select('anonymous_enabled, level_framework, level_code').eq('id', sessionId).single(),
      ])
      if (itemError || attemptError || passageError || sessionViewError) throw itemError || attemptError || passageError || sessionViewError
      if (quiz.requested_type === 'flashcard' && items?.some(item => !item.audio_url && item.audio_status === 'pending')) {
        EdgeRuntime.waitUntil(prepareFlashcardAudioInBackground(sessionId, quiz.id, questionId))
      }
      const itemIds = (items || []).map((item) => item.id)
      const attemptIds = (attempts || []).map((attempt) => attempt.id)
      const [{ data: keys, error: keyError }, { data: answers, error: answerError }, { data: screenshot, error: screenshotError }, { data: tries }] = await Promise.all([
        itemIds.length ? supabase.from('quiz_item_keys').select('*').in('item_id', itemIds) : Promise.resolve({ data: [], error: null }),
        attemptIds.length ? supabase.from('quiz_item_answers').select('*').in('attempt_id', attemptIds) : Promise.resolve({ data: [], error: null }),
        question.screenshot_id
          ? supabase.from('screenshots').select('*').eq('id', question.screenshot_id).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        // Only a 單字卡 deck produces more than one of these per card, and they
        // are what it is for: which cards were known cold and which came back.
        attemptIds.length
          ? supabase.from('quiz_item_tries').select('id, attempt_id, item_id, correct, tried_at').in('attempt_id', attemptIds)
          : Promise.resolve({ data: [], error: null }),
      ])
      if (keyError || answerError || screenshotError) throw keyError || answerError || screenshotError
      // 寫作歷程: every round the class took to the coach. This is what the
      // teacher reads afterwards — a first draft and the question that moved it
      // says more about a student's writing than the finished paragraph does.
      const { data: coachTurns } = quiz.coaching
        ? await supabase.from('writing_coach_turns')
          .select('id, item_id, participant_id, round, draft, reply, created_at')
          .eq('question_id', questionId).order('created_at')
        : { data: [] }
      const { data: readingClip, error: readingClipError } = readingPassage?.listening_clip_id
        ? await supabase.from('listening_clips')
          .select('id, session_id, kind, language, duration_ms, public_url, created_at')
          .eq('id', readingPassage.listening_clip_id).eq('session_id', sessionId).maybeSingle()
        : { data: null, error: null }
      if (readingClipError) throw readingClipError
      return jsonResponse({
        anonymousEnabled: Boolean(sessionView?.anonymous_enabled),
        quiz,
        items: items || [],
        attempts: attempts || [],
        answers: answers || [],
        keys: keys || [],
        tries: tries || [],
        coachTurns: coachTurns || [],
        screenshot: screenshot || null,
        readingPassage: readingPassage ? readingVocabularyContext(readingPassage, sessionView) : null,
        readingClip: readingClip || null,
        readingCues: Array.isArray(question.karaoke_cues) ? question.karaoke_cues : [],
        readingImageUrl: readingPassage && question.share_screenshot ? screenshot?.public_url || null : null,
      })
    }

    if (action === 'update_custom_quiz_key') {
      const questionId = input.questionId
      const itemId = input.itemId
      const acceptedAnswers = normalizedOptions(input.acceptedAnswers).slice(0, 12)
      if (!validUuid(questionId) || !validUuid(itemId) || !acceptedAnswers.length) {
        return jsonResponse({ message: '請提供有效的題目與正確答案。' }, 400)
      }
      const { data: quiz, error: quizError } = await supabase.from('quizzes').select('id')
        .eq('question_id', questionId).eq('session_id', sessionId).maybeSingle()
      if (quizError) throw quizError
      if (!quiz) return jsonResponse({ message: '找不到自訂測驗。' }, 404)
      const { data: item, error: itemError } = await supabase.from('quiz_items').select('*')
        .eq('id', itemId).eq('quiz_id', quiz.id).maybeSingle()
      if (itemError) throw itemError
      if (!item) return jsonResponse({ message: '找不到測驗題目。' }, 404)
      if (item.type === 'multiple_choice' && (acceptedAnswers.length !== 1 || !item.options.includes(acceptedAnswers[0]))) {
        return jsonResponse({ message: '正確答案必須是題目中的一個選項。' }, 400)
      }
      const { error: keyError } = await supabase.from('quiz_item_keys')
        .update({ accepted_answers: acceptedAnswers }).eq('item_id', itemId)
      if (keyError) throw keyError

      if (item.type === 'multiple_choice') {
        const [{ data: itemAnswers, error: answerError }, { data: quizItems, error: quizItemsError }] = await Promise.all([
          supabase.from('quiz_item_answers').select('id, attempt_id, answer_values').eq('item_id', itemId),
          supabase.from('quiz_items').select('type').eq('quiz_id', quiz.id),
        ])
        if (answerError || quizItemsError) throw answerError || quizItemsError
        const isChoiceOnlyQuiz = Boolean(quizItems?.length) && quizItems.every((quizItem) => quizItem.type === 'multiple_choice')
        const affectedAttemptIds = new Set<string>()
        for (const answer of itemAnswers || []) {
          const submitted = Array.isArray(answer.answer_values) ? [...new Set(answer.answer_values)].sort() : []
          const expected = [...acceptedAnswers].sort()
          const correct = submitted.length === expected.length && expected.every((value, index) => value === submitted[index])
          const { error } = await supabase.from('quiz_item_answers').update({
            score: correct ? item.points : 0,
            feedback: {
              zh_tw: correct ? '回答正確。' : `回答錯誤，正確答案：${expected.join('、')}`,
              en: correct ? 'Correct.' : `Incorrect. Correct answer: ${expected.join(', ')}`,
            },
          }).eq('id', answer.id)
          if (error) throw error
          affectedAttemptIds.add(answer.attempt_id)
        }
        for (const attemptId of affectedAttemptIds) {
          const { data: scoredAnswers, error: scoreError } = await supabase.from('quiz_item_answers')
            .select('score').eq('attempt_id', attemptId)
          if (scoreError) throw scoreError
          const totalScore = Math.round((scoredAnswers || []).reduce((sum, answer) => sum + (Number(answer.score) || 0), 0) * 100) / 100
          const values: Record<string, unknown> = { total_score: totalScore }
          if (isChoiceOnlyQuiz) {
            values.feedback = {
              zh_tw: `本次自動評分 ${totalScore}/100。`,
              en: `Auto-marked score: ${totalScore}/100.`,
            }
          }
          const { error } = await supabase.from('quiz_attempts').update(values).eq('id', attemptId)
          if (error) throw error
        }
      }
      return jsonResponse({ success: true })
    }

    // The presenter reads clips through here rather than from the browser,
    // because the transcript is deliberately not granted to the anon role: it is
    // the answer key, and the teacher is the only one who may see it.
    // Records the uploaded image so it can be read for its text, without
    // dispatching anything. Every other path that writes a screenshots row also
    // puts a question in front of the class; a listening clip must not, because
    // the image is the very thing the class is not allowed to see.
    if (action === 'record_listening_screenshot') {
      const screenshotId = input.screenshotId
      const storagePath = typeof input.storagePath === 'string' ? input.storagePath : ''
      if (!validUuid(screenshotId)) return jsonResponse({ message: '截圖識別碼不正確。' }, 400)
      if (storagePath !== `sessions/${sessionId}/screenshots/${screenshotId}.${storagePath.split('.').at(-1)}` ||
          !/\.(png|jpg|webp)$/.test(storagePath)) {
        return jsonResponse({ message: '截圖路徑不正確。' }, 400)
      }

      const stored = await storedObject(supabase, 'lingoact-screenshots', storagePath)
      if (!stored.ok) {
        return jsonResponse({ message: `找不到已上傳的截圖：${stored.detail}` }, 400)
      }

      const { data: publicData } = supabase.storage.from('lingoact-screenshots').getPublicUrl(storagePath)
      const { error: insertError } = await supabase.from('screenshots').insert({
        id: screenshotId,
        session_id: sessionId,
        storage_path: storagePath,
        public_url: publicData.publicUrl,
        ai_status: 'skipped',
      })
      if (insertError) throw insertError
      return jsonResponse({ screenshotId, publicUrl: publicData.publicUrl })
    }

    // Finishes an annotation in one write: the marked-up text and, for zhuyin,
    // the font subset cut on the teacher's machine. Both or neither — a clip
    // carrying variation selectors but no font would render every polyphonic
    // character with its default reading, which is worse than no annotation at
    // all because it looks correct.
    if (action === 'set_clip_annotation') {
      const clipId = input.listeningClipId
      const annotation = ['none', 'zhuyin', 'pinyin', 'furigana'].includes(input.annotation) ? input.annotation : 'none'
      const annotationText = typeof input.annotationText === 'string' ? input.annotationText : ''
      const fontBase64 = typeof input.fontBase64 === 'string' ? input.fontBase64 : ''
      if (!validUuid(clipId)) return jsonResponse({ message: '語音素材不正確。' }, 400)

      const { data: clip } = await supabase
        .from('listening_clips')
        .select('id, content_hash, transcript')
        .eq('id', clipId)
        .eq('session_id', sessionId)
        .maybeSingle()
      if (!clip) return jsonResponse({ message: '找不到這段語音。' }, 404)

      // Checked here rather than trusted: this arrives from the teacher's
      // browser, and a segmentation that does not join back into the
      // transcript would put every reading over the wrong word. It is checked
      // against the transcript, not against annotationText, which for pinyin
      // is the per-character syllable list rather than the text itself.
      const annotationWords = annotation === 'furigana' ? settleJapaneseWords(input.annotationWords, String(clip.transcript || '')) : annotation === 'pinyin'
        ? settleWords(input.annotationWords, String(clip.transcript || ''))
        : []

      const zhuyinRuby = annotation === 'zhuyin' ? parseZhuyinRuby(annotationText, clip.transcript) : null
      if (annotation === 'zhuyin' && !zhuyinRuby && !fontBase64) {
        return jsonResponse({ message: '注音標記需要一併提供字型子集。' }, 400)
      }

      let fontPath = null
      let fontUrl = null
      if (annotation === 'zhuyin' && !zhuyinRuby) {
        const bytes = Uint8Array.from(atob(fontBase64), (character) => character.charCodeAt(0))
        if (bytes.length > 2 * 1024 * 1024) {
          return jsonResponse({ message: '字型子集過大，請縮短文字。' }, 413)
        }
        fontPath = `${sessionId}/${clip.content_hash}-${crypto.randomUUID()}.woff2`
        const { error: uploadError } = await supabase.storage
          .from('lingoact-listening')
          .upload(fontPath, bytes, { contentType: 'font/woff2', upsert: true })
        if (uploadError) throw uploadError
        const { data: publicUrl } = supabase.storage.from('lingoact-listening').getPublicUrl(fontPath)
        fontUrl = publicUrl.publicUrl
      }

      const { data: updated, error: updateError } = await supabase
        .from('listening_clips')
        .update({
          annotation,
          annotation_text: annotation === 'none' ? null : annotationText,
          annotation_words: annotationWords.length ? annotationWords : null,
          font_path: fontPath,
          font_url: fontUrl,
        })
        .eq('id', clipId)
        .select('*')
        .single()
      if (updateError) throw updateError
      return jsonResponse({ clip: updated })
    }

    if (action === 'list_listening_clips') {
      const query = supabase
        .from('listening_clips')
        .select('*')
        .eq('session_id', sessionId)
        .order('created_at', { ascending: false })
      if (validUuid(input.clipId)) query.eq('id', input.clipId)
      const { data: clips, error: listError } = await query.limit(50)
      if (listError) throw listError
      return jsonResponse({ clips: clips || [] })
    }

    // Its own action rather than a branch of create_question. The source image
    // is attached only when the teacher explicitly chooses it in the studio.
    if (action === 'create_listening_question') {
      const clipId = input.listeningClipId
      if (!validUuid(clipId)) return jsonResponse({ message: '缺少語音素材。' }, 400)

      const rawLimit = input.replayLimit
      const replayLimit = rawLimit === null || rawLimit === undefined || rawLimit === '' ? null : Number(rawLimit)
      if (replayLimit !== null && (!Number.isInteger(replayLimit) || replayLimit < 1 || replayLimit > 10)) {
        return jsonResponse({ message: '重播次數請填 1 到 10，或留空表示不限。' }, 400)
      }

      const { data: clip } = await supabase
        .from('listening_clips')
        .select('id, transcript, voices, annotation, annotation_text, annotation_words, font_url, karaoke_cues')
        .eq('id', clipId)
        .eq('session_id', sessionId)
        .maybeSingle()
      if (!clip) return jsonResponse({ message: '找不到這段語音。' }, 404)
      if (await sessionTrack() === 'guoyu' && isUnreviewedClassic(clip.transcript, clip.voices)) return jsonResponse({ message: CLASSICS_REVIEW_REQUIRED }, 409)

      let listeningScreenshotId: string | null = null
      if (input.screenshotId !== null && input.screenshotId !== undefined && input.screenshotId !== '') {
        if (!validUuid(input.screenshotId)) return jsonResponse({ message: '圖片資料不正確。' }, 400)
        const { data: sourceScreenshot } = await supabase.from('screenshots')
          .select('id').eq('id', input.screenshotId).eq('session_id', sessionId).maybeSingle()
        if (!sourceScreenshot) return jsonResponse({ message: '找不到這張圖片。' }, 404)
        listeningScreenshotId = sourceScreenshot.id
      }

      // Reading aloud inverts a listening item: the learner must see the words
      // and hear a model, so the transcript moves onto the question — the one
      // place students may read — and the clip becomes the reference recording.
      const readAloud = input.mode === 'read_aloud'
      const audioOnly = input.mode === 'audio'

      const prepareSeconds = readAloud ? timingSeconds(input.prepareSeconds, 300) : null
      const answerSeconds = readAloud ? timingSeconds(input.answerSeconds, MAX_RECORDING_SECONDS) : null
      if (prepareSeconds === undefined || answerSeconds === undefined) {
        return jsonResponse({ message: '時間設定不正確。' }, 400)
      }

      const teacherPrompt = typeof input.promptText === 'string' ? input.promptText.trim().slice(0, 1000) : ''
      // 注音 is set into the glyphs, so the annotated text IS the text to show.
      // 拼音 is not: annotate-reading returns a syllable per character, and
      // printing that list is how students ended up reading ["wǒ","měi",...].
      // It travels in reading_ruby instead and the prompt stays the sentence.
      const zhuyin = clip.annotation === 'zhuyin'
      const zhuyinRuby = zhuyin ? parseZhuyinRuby(clip.annotation_text || '', clip.transcript) : null
      const readingText = zhuyin && !zhuyinRuby ? (clip.annotation_text || clip.transcript) : clip.transcript
      const promptText = audioOnly ? readingText.slice(0, 4000) : readAloud ? readingText.slice(0, 1000) : await rewritePrompt('listening comprehension', teacherPrompt)
      let readingRuby = (readAloud || audioOnly) && zhuyinRuby
        ? zhuyinRuby.slice(0, [...promptText].length) : null
      if ((readAloud || audioOnly) && clip.annotation === 'pinyin' && clip.annotation_text) {
        try {
          const syllables = JSON.parse(clip.annotation_text)
          // Aligned per character, so a list of the wrong length would put every
          // reading over the wrong word — better none than that.
          if (Array.isArray(syllables) && syllables.length === [...promptText].length) {
            readingRuby = syllables.map((syllable) => typeof syllable === 'string' ? syllable : '')
          }
        } catch {
          // Stored by an older build in a shape this cannot read; the sentence
          // still goes out, just without the pinyin above it.
        }
      }
      // The 正詞法 spelling of the same sentence, which is what the student
      // page renders when it is there: 星期六 as xīngqīliù rather than three
      // loose syllables, and 小明 capitalised. It only travels with the modes
      // that deliberately show the words, exactly like reading_ruby, and it
      // has to be a segmentation OF the text being shown — a 注音 item shows
      // the annotated text instead, which these words would not line up with.
      const readingWords = (readAloud || audioOnly) && !zhuyin && Array.isArray(clip.annotation_words)
        ? settleWords(clip.annotation_words, promptText)
        : []

      const title = activityTitle(await sessionTrack(), readAloud ? 'pronunciation' : 'listening', readAloud ? '朗讀發音' : '聽力')
      const translations = {}
      if (['putonghua', 'huayu'].includes(await sessionTrack() || '')) {
        const { data: settings, error } = await supabase.from('sessions')
          .select('level_framework, level_code').eq('id', sessionId).single()
        if (error) throw error
        const framework = settings.level_framework
        const level = hskStrictLevel(framework, settings.level_code) || tbclLevelOf(framework, settings.level_code)
        if (level) {
          requireListeningReview(framework, await reviewListeningScript(supabase, sessionId, framework, level, clip.transcript, clip.voices?.speakers))
          if (framework === 'hsk' && !audioOnly && !readAloud) requireHskReview(await reviewHsk(promptText, level))
        }
      }

      const { error: stopError } = await stopActiveQuestions(supabase, sessionId, new Date().toISOString())
      if (stopError) throw stopError

      const { data: question, error: questionError } = await supabase
        .from('questions')
        .insert({
          session_id: sessionId,
          screenshot_id: listeningScreenshotId,
          listening_clip_id: clipId,
          // Practice, not assessment: a learner comparing themselves to a model
          // should hear it as often as they need.
          replay_limit: readAloud ? null : replayLimit,
          type: readAloud ? 'pronunciation' : 'listening',
          status: 'active',
          title,
          prompt_text: promptText || null,
          // Only modes that deliberately offer the words carry the font. A
          // comprehension quiz gets neither subset nor transcript, because the
          // characters themselves would reveal its source passage.
          reading_font_url: (readAloud || audioOnly) && zhuyin ? clip.font_url : null,
          reading_ruby: readingRuby,
          reading_words: readingWords.length ? readingWords : null,
          karaoke_cues: audioOnly && Array.isArray(clip.karaoke_cues) ? clip.karaoke_cues : [],
          prepare_seconds: prepareSeconds,
          ...(readAloud && input.audioAiGrading === false ? { audio_ai_grading: false } : {}),
          answer_seconds: answerSeconds,
          translations,
        })
        .select('*')
        .single()
      if (questionError) throw questionError

      const { error: sessionError } = await supabase
        .from('sessions')
        .update({ current_question_id: question.id })
        .eq('id', sessionId)
        .eq('status', 'active')
      if (sessionError) throw sessionError
      return jsonResponse({ question })
    }

    // Everything the enlarged 圖上點選 window needs. Read on the service role so
    // the picture is whole for the presenter even while the class is answering.
    // Everything a 討論板 needs on the presenter's side. Read on the service
    // role, so the wall is whole here even before it is revealed to the class
    // and even for cards a student has taken back down — the presenter is the
    // one person who should never be looking at a partial board.
    // Acknowledging a raised hand — one student, or the whole class at once
    // when the presenter has finished taking questions and does not want to
    // clear a dozen of them one at a time.
    if (action === 'lower_hands') {
      const participantId = typeof input.participantId === 'string' ? input.participantId : ''
      let query = supabase.from('participants')
        .update({ hand_raised_at: null })
        .eq('session_id', sessionId)
        .not('hand_raised_at', 'is', null)
      if (participantId) {
        if (!validUuid(participantId)) return jsonResponse({ message: '學員資料格式不正確。' }, 400)
        query = query.eq('id', participantId)
      }
      const { error } = await query
      if (error) throw error
      notifyHandsLowered(supabase, sessionId, participantId)
      return jsonResponse({ ok: true })
    }

    if (action === 'award_group_points') {
      if (!validUuid(input.requestId) || !input.awards || typeof input.awards !== 'object' || Array.isArray(input.awards)) {
        return jsonResponse({ message: '分組加分資料不正確。' }, 400)
      }
      const { data, error } = await supabase.rpc('award_classroom_groups', {
        target_session: sessionId, batch_id: input.requestId, awards: input.awards,
      })
      if (error?.code === 'P0001') return jsonResponse({ message: error.message }, 400)
      if (error) throw error
      return jsonResponse({ ok: true, count: data })
    }

    if (action === 'split_participant_devices') {
      if (!validUuid(input.participantId)) return jsonResponse({ message: '學員資料格式不正確。' }, 400)
      const { data, error } = await supabase.rpc('split_classroom_devices', {
        target_session: sessionId, actor: input.participantId,
      })
      if (error) throw error
      return jsonResponse({ ok: true, count: data })
    }

    if (action === 'award_participant_point') {
      const participantId = input.participantId
      if (!validUuid(participantId)) return jsonResponse({ message: '學員資料格式不正確。' }, 400)
      const points = Number.isInteger(input.points) ? Number(input.points) : 1
      if (points < 1 || points > 10) return jsonResponse({ message: '加分範圍不正確。' }, 400)

      // Scoped to this session: a participant id lifted from another class must
      // not be creditable with a token that only covers this one.
      const { data: participant, error: participantError } = await supabase
        .from('participants')
        .select('id, removed_at')
        .eq('id', participantId).eq('session_id', sessionId).maybeSingle()
      if (participantError) throw participantError
      if (!participant) return jsonResponse({ message: '找不到這位學員。' }, 404)
      if (participant.removed_at) return jsonResponse({ message: '這位學員已被移出名單。' }, 409)

      const { data: awarded, error: insertError } = await supabase
        .from('participant_points')
        .insert({ session_id: sessionId, participant_id: participantId, points })
        .select('*').maybeSingle()
      if (insertError) throw insertError
      return jsonResponse({ point: awarded })
    }

    // Undoing a stray tap, which is not the same thing as deducting a point: it
    // removes the last award rather than recording a negative one, so the total
    // goes back to what it was instead of reading as a punishment.
    if (action === 'revoke_participant_point') {
      const participantId = input.participantId
      if (!validUuid(participantId)) return jsonResponse({ message: '學員資料格式不正確。' }, 400)
      const { data: latest, error: latestError } = await supabase
        .from('participant_points')
        .select('id')
        .eq('session_id', sessionId).eq('participant_id', participantId).is('hotspot_question_id', null).is('group_award_id', null)
        .order('created_at', { ascending: false })
        .limit(1).maybeSingle()
      if (latestError) throw latestError
      // Older roster windows show hotspot points in their manual-undo button.
      // That button can still be clicked when no manual award exists.
      if (!latest) return jsonResponse({ ok: true, reverted: false })
      const { error: deleteError } = await supabase.from('participant_points').delete().eq('id', latest.id)
      if (deleteError) throw deleteError
      return jsonResponse({ ok: true })
    }

    // Removing someone so they can rejoin under the right name. A student who
    // typed something other than what is on the class list cannot fix it
    // themselves: joining is keyed to the device, so every later attempt hands
    // them back the first name they used.
    if (action === 'remove_participant') {
      const participantId = input.participantId
      if (!validUuid(participantId)) return jsonResponse({ message: '學員資料格式不正確。' }, 400)
      const { data: participant, error: findError } = await supabase
        .from('participants')
        .select('id, device_id, removed_at')
        .eq('id', participantId).eq('session_id', sessionId).maybeSingle()
      if (findError) throw findError
      if (!participant) return jsonResponse({ message: '找不到這位學員。' }, 404)
      if (participant.removed_at) return jsonResponse({ ok: true, alreadyRemoved: true })

      // The row is kept. Every answer, message, recording and upload they made
      // hangs off it by a cascading key, so deleting it would take this lesson's
      // evidence with it. Rewriting the device id is what actually frees them:
      // unique (session_id, device_id) would otherwise hand that phone back this
      // very row — under the name being corrected — the moment it rejoined.
      const { data: updated, error: updateError } = await supabase
        .from('participants')
        .update({
          removed_at: new Date().toISOString(),
          device_id: `removed:${Date.now()}:${participant.device_id}`.slice(0, 200),
        })
        .eq('id', participantId)
        .select('*').maybeSingle()
      if (updateError) throw updateError

      // Their token stops working immediately, so anything already in flight is
      // refused rather than landing under the name that is being replaced.
      const { error: keyError } = await supabase
        .from('participant_session_keys').delete().eq('participant_id', participantId)
      if (keyError) throw keyError
      return jsonResponse({ ok: true, participant: updated })
    }
    if (action === 'get_board') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '題目資料格式不正確。' }, 400)
      const { data: question, error: questionError } = await supabase
        .from('questions')
        .select('id, type, title, prompt_text, board_formats, board_max_posts, board_revealed_at, status, share_screenshot, screenshot_id')
        .eq('id', questionId).eq('session_id', sessionId).maybeSingle()
      if (questionError) throw questionError
      if (!question || question.type !== 'board') return jsonResponse({ message: '這一題不是討論板。' }, 404)

      const [{ data: posts, error: postError }, { data: shot }, { data: boardSession, error: boardSessionError }] = await Promise.all([
        supabase.from('board_posts')
          .select('*')
          .eq('question_id', questionId).eq('session_id', sessionId)
          .order('created_at'),
        question.screenshot_id
          ? supabase.from('screenshots').select('public_url').eq('id', question.screenshot_id).maybeSingle()
          : Promise.resolve({ data: null }),
        supabase.from('sessions').select('anonymous_enabled').eq('id', sessionId).single(),
      ])
      if (postError) throw postError
      if (boardSessionError) throw boardSessionError

      const withUrls = await attachBoardUrls(supabase, posts || [])
      const ids = withUrls.map((post) => post.id)
      const { data: reactions, error: reactionError } = ids.length
        ? await supabase.from('board_reactions').select('post_id, participant_id, emoji').in('post_id', ids)
        : { data: [], error: null }
      if (reactionError) throw reactionError

      return jsonResponse({
        question,
        anonymousEnabled: boardSession?.anonymous_enabled ?? true,
        posts: withUrls,
        reactions: reactions || [],
        imageUrl: shot?.public_url || null,
      })
    }

    // Every card in the session, for the report. One call rather than one per
    // board: a long class can have several, and the report wants them all.
    if (action === 'get_session_board_posts') {
      const { data, error } = await supabase.from('board_posts')
        .select('*').eq('session_id', sessionId).order('created_at')
      if (error) throw error
      return jsonResponse({ posts: attachBoardUrls(supabase, data || []) })
    }

    // Whether the class can see each other's cards, in both directions. A
    // presenter may want everyone to think alone and then look together, or to
    // share from the start and then close the wall again to settle the room.
    if (action === 'set_board_visibility') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '題目資料格式不正確。' }, 400)
      const shared = Boolean(input.shared)
      const { data, error } = await supabase.from('questions')
        .update({ board_revealed_at: shared ? new Date().toISOString() : null })
        .eq('id', questionId).eq('session_id', sessionId).eq('type', 'board')
        .select('id, board_revealed_at').maybeSingle()
      if (error) throw error
      if (!data) return jsonResponse({ message: '找不到這個討論板。' }, 404)
      return jsonResponse({ revealedAt: data.board_revealed_at })
    }

    if (action === 'set_board_open') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '題目資料格式不正確。' }, 400)
      const open = Boolean(input.open)
      const { data, error } = await supabase.from('questions')
        .update(open
          ? { status: 'active', stopped_at: null }
          : { status: 'stopped', stopped_at: new Date().toISOString() })
        .eq('id', questionId).eq('session_id', sessionId).eq('type', 'board')
        .select('id, status').maybeSingle()
      if (error) throw error
      if (!data) return jsonResponse({ message: '找不到這個討論板。' }, 404)

      if (open) {
        const { error: sessionError } = await supabase.from('sessions')
          .update({ board_question_id: questionId }).eq('id', sessionId)
        if (sessionError) throw sessionError
      }
      return jsonResponse({ status: data.status })
    }

    // Changing what the board accepts while it is running. A discussion that
    // has started is exactly when a presenter finds out that words were not
    // enough, or that one card each was too few.
    if (action === 'update_board_settings') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '題目資料格式不正確。' }, 400)
      const patch: Record<string, unknown> = {}
      if (Array.isArray(input.boardFormats)) {
        const formats = [...new Set(
          input.boardFormats.filter((kind: unknown): kind is string => typeof kind === 'string' && boardKinds.has(kind)),
        )]
        if (!formats.length) return jsonResponse({ message: '討論板至少要開放一種答題方式。' }, 400)
        patch.board_formats = formats
      }
      if ('boardMaxPosts' in input) {
        patch.board_max_posts = input.boardMaxPosts === null || input.boardMaxPosts === undefined
          ? null
          : Math.min(50, Math.max(1, Number(input.boardMaxPosts) || 1))
      }
      if (!Object.keys(patch).length) return jsonResponse({ message: '沒有要變更的設定。' }, 400)
      const { data, error } = await supabase.from('questions')
        .update(patch).eq('id', questionId).eq('session_id', sessionId).eq('type', 'board')
        .select('id, board_formats, board_max_posts').maybeSingle()
      if (error) throw error
      if (!data) return jsonResponse({ message: '找不到這個討論板。' }, 404)
      return jsonResponse({ question: data })
    }

    // Moderation. Hiding is reversible and keeps the card in the report;
    // pinning moves it to the front of the wall for everyone.
    if (action === 'set_board_post_state') {
      const postId = input.postId
      if (!validUuid(postId)) return jsonResponse({ message: '貼文資料格式不正確。' }, 400)
      const patch: Record<string, string | null> = {}
      if ('hidden' in input) patch.hidden_at = input.hidden ? new Date().toISOString() : null
      if ('pinned' in input) patch.pinned_at = input.pinned ? new Date().toISOString() : null
      if (!Object.keys(patch).length) return jsonResponse({ message: '沒有要變更的狀態。' }, 400)
      const { data, error } = await supabase.from('board_posts')
        .update(patch).eq('id', postId).eq('session_id', sessionId)
        .select('id, hidden_at, pinned_at').maybeSingle()
      if (error) throw error
      if (!data) return jsonResponse({ message: '找不到這則貼文。' }, 404)
      return jsonResponse({ post: data })
    }

    if (action === 'pause_hotspot_pins') {
      if (!validUuid(input.questionId) || typeof input.paused !== 'boolean') return jsonResponse({ message: 'Invalid pin state.' }, 400)
      const { data, error } = await supabase.from('questions').update({ hotspot_pins_paused: input.paused })
        .eq('session_id', sessionId).eq('id', input.questionId).eq('hotspot_live', true).eq('status', 'active')
        .select('hotspot_pins_paused').maybeSingle()
      if (error) throw error
      if (!data) return jsonResponse({ message: 'The hotspot is closed.' }, 409)
      return jsonResponse({ paused: data.hotspot_pins_paused })
    }

    if (action === 'award_hotspot_stage') {
      const areas = hotspotAreas(input.areas, 1)
      if (!validUuid(input.questionId) || !validUuid(input.stageId) || !areas?.length) return jsonResponse({ message: 'Invalid scoring area.' }, 400)
      const { data, error } = await supabase.rpc('award_hotspot_stage', {
        target_session: sessionId, target_question: input.questionId, stage_id: input.stageId, area: areas[0],
      })
      if (error) throw error
      return data ? jsonResponse({ confirmed: true }) : jsonResponse({ message: 'The hotspot cannot accept another stage.' }, 409)
    }

    if (['get_hotspot_result', 'lock_hotspot_pins', 'preview_hotspot_score', 'confirm_hotspot_score'].includes(action)) {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '題目資料格式不正確。' }, 400)
      const { data: question, error: questionError } = await supabase
        .from('questions')
        .select('id, type, title, prompt_text, max_pins, screenshot_id, status, hotspot_live, hotspot_pins_paused')
        .eq('id', questionId).eq('session_id', sessionId).maybeSingle()
      if (questionError) throw questionError
      if (!question || question.type !== 'hotspot') return jsonResponse({ message: '這一題不是圖上點選。' }, 404)
      if (action !== 'get_hotspot_result' && !question.hotspot_live) return jsonResponse({ message: 'This hotspot predates live pins.' }, 409)
      if (action === 'lock_hotspot_pins') {
        const { error } = await supabase.from('questions')
          .update({ status: 'stopped', stopped_at: new Date().toISOString() })
          .eq('id', questionId).eq('session_id', sessionId).eq('status', 'active')
        if (error) throw error
        return jsonResponse({ ok: true })
      }

      if (action !== 'get_hotspot_result' && question.status !== 'stopped') {
        return jsonResponse({ message: 'Lock the pins before scoring.' }, 409)
      }

      type ResponsePins = { participant_id: string; participant_name: string; answer_values: string[] | null }
      const showingDrafts = question.hotspot_live && question.status === 'active'
      const answers: ResponsePins[] = []
      for (let offset = 0;; offset += 500) {
        if (showingDrafts) {
          const { data, error } = await supabase.from('hotspot_pins')
            .select('participant_id, positions, participants!inner(name)')
            .eq('question_id', questionId).is('participants.removed_at', null)
            .order('participant_id').range(offset, offset + 499)
          if (error) throw error
          for (const draft of data) {
            const person = draft.participants as unknown as { name: string }
            if (draft.positions.length) answers.push({
              participant_id: draft.participant_id, participant_name: person.name, answer_values: draft.positions,
            })
          }
          if (data.length < 500) break
        } else {
          const { data, error } = await supabase.from('answers').select('participant_id, participant_name, answer_values')
            .eq('question_id', questionId).eq('session_id', sessionId).order('participant_id').range(offset, offset + 499)
          if (error) throw error
          answers.push(...data)
          if (data.length < 500) break
        }
      }

      const scoresFor = (areas: HotspotArea[]) => answers.map(answer => ({
        participant_id: answer.participant_id,
        hits: hotspotHits(answer.answer_values || [], areas),
      }))

      if (action === 'preview_hotspot_score' || action === 'confirm_hotspot_score') {
        const areas = hotspotAreas(input.areas, question.max_pins || 1)
        if (!areas) return jsonResponse({ message: 'Invalid scoring areas.' }, 400)
        const scores = scoresFor(areas)
        if (action === 'preview_hotspot_score') return jsonResponse({ scores })
        const { data: confirmed, error } = await supabase.rpc('confirm_hotspot_score', {
          target_session: sessionId, target_question: questionId, areas, awards: scores.filter(row => row.hits > 0),
        })
        if (error) throw error
        return jsonResponse({ confirmed })
      }

      const [{ data: shot, error: shotError }, { data: scorecard, error: scoreError }] = await Promise.all([
        question.screenshot_id
          ? supabase.from('screenshots').select('public_url').eq('id', question.screenshot_id).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
        question.hotspot_live && question.status === 'stopped'
          ? supabase.from('hotspot_scorecards').select('areas, scored_at').eq('question_id', questionId).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ])
      if (shotError) throw shotError
      if (scoreError) throw scoreError
      return jsonResponse({
        question, answers, imageUrl: shot?.public_url || null,
        scorecard: scorecard ? { areas: scorecard.areas, scores: scorecard.scored_at ? await stagedHotspotScores(supabase, questionId) : scoresFor(scorecard.areas) } : null,
      })
    }

    if (action === 'create_question') {
      const screenshotId = input.screenshotId
      const storagePath = typeof input.storagePath === 'string' ? input.storagePath : ''
      const type = typeof input.questionType === 'string' ? input.questionType : ''
      // A backdrop is optional. Asking the class 「你今天學到什麼？」 used to mean
      // screenshotting some irrelevant corner of the screen first, because this
      // was the only way to create a question at all — 拍照描述 already inserts
      // one with no screenshot, so the column has always allowed it.
      const hasBackdrop = screenshotId !== undefined && screenshotId !== null
      if (!questionTypes.has(type)) {
        return jsonResponse({ message: '題目資料格式不正確。' }, 400)
      }
      // 圖上點選 is taps on a picture. With none the student page renders
      // nothing at all — not an empty question, literally nothing — so it is
      // refused here as well as left out of the menu.
      if (type === 'hotspot' && !hasBackdrop) {
        return jsonResponse({ message: '圖上點選需要一張截圖。' }, 400)
      }
      if (type === 'send_screen' && !hasBackdrop) {
        // 派送畫面 with nothing to send is not a question, it is a blank screen.
        return jsonResponse({ message: '派送畫面需要一張截圖。' }, 400)
      }
      if (hasBackdrop) {
        if (!validUuid(screenshotId)) {
          return jsonResponse({ message: '題目資料格式不正確。' }, 400)
        }
        if (storagePath !== `sessions/${sessionId}/screenshots/${screenshotId}.${storagePath.split('.').at(-1)}` ||
            !/\.(png|jpg|webp)$/.test(storagePath)) {
          return jsonResponse({ message: '截圖路徑不正確。' }, 400)
        }
      }

      let originalOptions = normalizedOptions(input.options)
      let detectedPrompt = ''
      if (['poll', 'multiple_choice'].includes(type) && typeof input.choiceSource === 'string'
        && originalOptions.every((option, index) => option === String.fromCharCode(65 + index))) {
        const image = parseScreenshotDataUrl(input.choiceSource)
        const result = await requestGemini(JSON.stringify({
          systemInstruction: { parts: [{ text: 'Read the screenshot. Transcribe the full question and all visible choices in source order and source language. Do not invent choices, answer the question or reveal its correct answer. If it is unreadable, return empty options.' }] },
          contents: [{ role: 'user', parts: [{ inlineData: { mimeType: image.mimeType, data: image.base64 } }] }],
          generationConfig: { responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: {
            type: 'object', properties: { prompt: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } },
            required: ['prompt', 'options'],
          } } } },
        }), 'realtime', { primaryTimeoutMs: 18_000, fallbackTimeoutMs: 15_000 })
        const payload = await result.json()
        const reply = payload.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || '').join('')
        const detected = JSON.parse(reply || '{}')
        const options = normalizedOptions(detected.options)
        if (options.length < 2 || !Array.isArray(detected.options) || options.length !== detected.options.length) {
          return jsonResponse({ message: '無法從截圖辨識完整選項，請填寫後再次派送。' }, 422)
        }
        originalOptions = options
        detectedPrompt = typeof detected.prompt === 'string' ? detected.prompt.trim().slice(0, 1000) : ''
      }
      const allowMultiple = Boolean(input.allowMultiple) && ['poll', 'multiple_choice'].includes(type)
      // Only a spoken answer has preparation, and only a type students answer
      // has a clock at all; storing either on any other type would leave a
      // limit behind that nothing reads.
      const prepareSeconds = timedTypes.has(type) && spokenTypes.has(type) ? timingSeconds(input.prepareSeconds, 300) : null
      const answerSeconds = timedTypes.has(type) ? timingSeconds(input.answerSeconds, spokenTypes.has(type) ? MAX_RECORDING_SECONDS : 600) : null
      // How many points one student may drop. Only 圖上點選 reads it, so every
      // other type stores null rather than a number nothing will ever honour.
      const maxPins = type === 'hotspot' ? Math.min(10, Math.max(1, Math.trunc(Number(input.maxPins)) || 1)) : null
      // A 討論板 is the dispatch screen with replies switched on, so it is the
      // only type that reads these. An empty format list would be a board
      // nobody can post to, which is just a dispatched screen — the editor
      // sends type 'send_screen' in that case and never gets here.
      const boardFormats = type === 'board'
        ? [...new Set(
            (Array.isArray(input.boardFormats) ? input.boardFormats : [])
              .filter((kind: unknown): kind is string => typeof kind === 'string' && boardKinds.has(kind)),
          )]
        : []
      if (type === 'board' && !boardFormats.length) {
        return jsonResponse({ message: '討論板至少要開放一種回覆方式。' }, 400)
      }
      // Null is the ∞ option and has to survive as null; anything else is
      // clamped to the range the column allows.
      const rawMaxPosts = input.boardMaxPosts
      const boardMaxPosts = type === 'board' && rawMaxPosts !== null && rawMaxPosts !== undefined
        ? Math.min(50, Math.max(1, Number(rawMaxPosts) || 1))
        : null
      // Shared from the start, because a wall the class cannot see is not a
      // wall. 自行作答 is the exception the presenter asks for when they want
      // everyone to think alone before looking.
      const boardRevealedAt = type === 'board' && !input.boardSelfPaced
        ? new Date().toISOString()
        : null
      if (prepareSeconds === undefined || answerSeconds === undefined) {
        return jsonResponse({ message: '時間設定不正確。' }, 400)
      }
      const rawPrompt = typeof input.promptText === 'string' ? input.promptText.trim().slice(0, 2000) : ''
      const writtenPrompt = type === 'short_answer' ? splitWrittenAssessmentPrompt(rawPrompt) : null
      const gradeWritten = writtenPrompt !== null && input.gradeWrittenAnswer === true
      const translation = gradeWritten && asksForTranslation(writtenPrompt.prompt)
      const draftPrompt = (gradeWritten ? writtenPrompt.prompt : rawPrompt || detectedPrompt).slice(0, 1000)
      if (gradeWritten && !draftPrompt) return jsonResponse({ message: '請填寫要給學生作答的題目。' }, 400)
      const suffix = typeof input.promptSuffix === 'string' ? input.promptSuffix.trim().slice(0, 500) : ''
      const adaptOptions = ['poll', 'multiple_choice'].includes(type)
      const promptText = [draftPrompt, suffix].filter(Boolean).join('\n\n')
      function translateAfterPublish(questionId: string) {
        if (type === 'pronunciation' || type === 'send_screen' || translation || input.useOriginalPrompt === true
          || (!draftPrompt && (!adaptOptions || !originalOptions.length))) return
        const translate = async () => {
          const adapted = await adaptStudentPrompt(await sessionContext(), type, draftPrompt, { options: adaptOptions ? originalOptions : [] })
          if (adapted.prompt === draftPrompt && adapted.options.every((option, index) => option === originalOptions[index])) return
          const { error } = await supabase.from('questions').update({ translations: {
            adapted: { prompt_text: [adapted.prompt, suffix].filter(Boolean).join('\n\n'), options: adapted.options },
          } }).eq('session_id', sessionId).eq('id', questionId)
          if (error) throw error
        }
        if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(translate().catch(error => console.error('Question adaptation failed:', error)))
      }
      const titles: Record<string, string> = {
        send_screen: '派送畫面',
        poll: '投票題',
        multiple_choice: '選擇題',
        true_false: '是非題',
        short_answer: '問答題',
        pronunciation: '朗讀發音',
        oral_response: '口語表達',
        file_upload: '上傳作答',
        drawing: '電寫題',
        hotspot: '圖上點選',
        board: '討論板',
      }
      // Classroom materials stay in the language the teacher dispatched.
      const translations = {}
      if (hasBackdrop) {
        const stored = await storedObject(supabase, 'lingoact-screenshots', storagePath)
        if (!stored.ok) {
          return jsonResponse({ message: `找不到已上傳的截圖：${stored.detail}` }, 400)
        }
      }

      if (hasBackdrop) {
        const { data: publicData } = supabase.storage.from('lingoact-screenshots').getPublicUrl(storagePath)
        const { error: screenshotError } = await supabase
          .from('screenshots')
          .insert({
            id: screenshotId,
            session_id: sessionId,
            storage_path: storagePath,
            public_url: publicData.publicUrl,
            ai_status: 'skipped',
          })
        if (screenshotError) throw screenshotError
      }

      if (gradeWritten) {
        const { data: room, error: roomError } = await supabase.from('sessions')
          .select('status, current_question_id, teaching_language').eq('id', sessionId).single()
        if (roomError) throw roomError
        if (room.status !== 'active') return jsonResponse({ message: '請在上課中派送。' }, 409)
        const title = activityTitle(room.teaching_language, translation ? 'translation' : 'graded_short_answer', translation ? '翻譯題' : 'AI 評分問答題')
        const questionId = crypto.randomUUID(), quizId = crypto.randomUUID(), itemId = crypto.randomUUID()
        try {
          const { error: draftError } = await supabase.from('questions').insert({
            id: questionId, session_id: sessionId, ...groupAudience, type: 'custom_quiz', status: 'draft',
            screenshot_id: hasBackdrop ? screenshotId : null, title, prompt_text: promptText,
            answer_seconds: answerSeconds,
          })
          if (draftError) throw draftError
          const { error: quizError } = await supabase.from('quizzes').insert({
            id: quizId, session_id: sessionId, question_id: questionId, title,
            direction: draftPrompt, requested_type: 'short_answer', requested_count: 1,
            graded: true, interaction_mode: true,
          })
          if (quizError) throw quizError
          const { error: itemError } = await supabase.from('quiz_items').insert({
            id: itemId, quiz_id: quizId, position: 1, type: 'short_answer',
            prompt_text: promptText, options: [], points: 100,
          })
          if (itemError) throw itemError
          const { error: keyError } = await supabase.from('quiz_item_keys').insert({
            item_id: itemId, accepted_answers: [], rubric: writtenPrompt.rubric,
          })
          if (keyError) throw keyError
          const { error: publishError } = await supabase.rpc('publish_teaching_question', {
            target_session: sessionId, target_question: questionId, expected_current: room.current_question_id,
          })
          if (publishError) throw publishError
        } catch (error) {
          await supabase.from('questions').delete().eq('id', questionId).eq('status', 'draft')
          if (hasBackdrop) await supabase.from('screenshots').delete().eq('id', screenshotId)
          throw error
        }
        const { data: published, error } = await supabase.from('questions').select('*').eq('id', questionId).single()
        if (error) throw error
        translateAfterPublish(questionId)
        return jsonResponse({ question: published })
      }

      // A screenshot without replies is supporting material, so the class can
      // keep answering its current assignment while looking at the new image.
      if (type !== 'send_screen') {
        const stoppedAt = new Date().toISOString()
        const { error: stopError } = await stopActiveQuestions(supabase, sessionId, stoppedAt)
        if (stopError) throw stopError
      }

      const { data: question, error: questionError } = await supabase
        .from('questions')
        .insert({
          session_id: sessionId,
          ...groupAudience,
          screenshot_id: hasBackdrop ? screenshotId : null,
          type,
          status: 'active',
          title: activityTitle(await sessionTrack(), type, titles[type]),
          prompt_text: promptText || null,
          options: originalOptions,
          translations,
          allow_multiple: allowMultiple,
          prepare_seconds: prepareSeconds,
          ...(spokenTypes.has(type) && input.audioAiGrading === false ? { audio_ai_grading: false } : {}),
          answer_seconds: answerSeconds,
          max_pins: maxPins,
          ...(type === 'hotspot' && input.liveHotspot === true ? { hotspot_live: true } : {}),
          board_formats: boardFormats,
          board_max_posts: boardMaxPosts,
          board_revealed_at: boardRevealedAt,
        })
        .select('*')
        .single()
      if (questionError) throw questionError

      if (type === 'board') {
        const { error: boardError } = await supabase
          .from('sessions').update({ board_question_id: question.id }).eq('id', sessionId)
        if (boardError) throw boardError
      }

      // Keep stop, grading and result controls pointed at the response activity.
      let currentQuestionId = question.id
      if (type === 'send_screen') {
        const { data: active, error } = await supabase.from('questions')
          .select('id').eq('session_id', sessionId).eq('status', 'active')
          .not('type', 'in', '(send_screen,board)')
          .order('created_at', { ascending: false }).limit(1).maybeSingle()
        if (error) throw error
        if (active) currentQuestionId = active.id
      }
      const { error: sessionError } = await supabase
        .from('sessions')
        .update({ current_question_id: currentQuestionId })
        .eq('id', sessionId)
        .eq('status', 'active')
      if (sessionError) throw sessionError
      translateAfterPublish(question.id)
      return jsonResponse({ question })
    }

    if (action === 'stop_question') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '題目資料格式不正確。' }, 400)
      const { data, error } = await supabase
        .from('questions')
        .update({ status: 'stopped', stopped_at: new Date().toISOString() })
        .eq('id', questionId)
        .eq('session_id', sessionId)
        .eq('status', 'active')
        .select('*')
        .maybeSingle()
      if (error) throw error
      if (!data) return jsonResponse({ message: '題目已停止或不存在。' }, 409)
      return jsonResponse({ question: data })
    }

    // Stopping is how a teacher ends a question; reopening it is how they give
    // the class another minute after someone asks. Without this the only way
    // back was to dispatch the question again, which threw away the answers
    // already in.
    if (action === 'resume_question') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '題目資料格式不正確。' }, 400)

      // Only the question the class is actually on. Reviving an older one would
      // leave two questions accepting answers with the students' pages showing
      // only the newer, so the earlier one would take answers nobody could see.
      const { data: session, error: sessionError } = await supabase
        .from('sessions')
        .select('current_question_id, status')
        .eq('id', sessionId)
        .maybeSingle()
      if (sessionError) throw sessionError
      if (!session || session.status !== 'active') return jsonResponse({ message: '課堂已結束。' }, 409)
      if (session.current_question_id !== questionId) {
        return jsonResponse({ message: '這題已經不是目前的題目，請重新派送。' }, 409)
      }

      // started_at moves to now because it is what the answer clock counts
      // from: a timed question reopened after its window had passed would
      // otherwise come back already expired, refusing every answer it invited.
      const { data, error } = await supabase
        .from('questions')
        .update({ status: 'active', stopped_at: null, started_at: new Date().toISOString() })
        .eq('id', questionId)
        .eq('session_id', sessionId)
        .eq('status', 'stopped')
        .select('*')
        .maybeSingle()
      if (error) throw error
      if (!data) return jsonResponse({ message: '這題目前不是停止狀態。' }, 409)
      return jsonResponse({ question: data })
    }

    // Editing an older flashcard deck is the teacher choosing to use that deck
    // again. Handle that as one server action: stop the question currently
    // accepting answers, revive the selected deck, then point the class at it.
    if (action === 'activate_question') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '題目資料格式不正確。' }, 400)
      const { data: target, error: targetError } = await supabase.from('questions')
        .select('id, type').eq('id', questionId).eq('session_id', sessionId).maybeSingle()
      if (targetError) throw targetError
      if (!target) return jsonResponse({ message: '找不到這個題目。' }, 404)

      const { data: liveSession, error: liveSessionError } = await supabase.from('sessions')
        .select('status').eq('id', sessionId).maybeSingle()
      if (liveSessionError) throw liveSessionError
      if (liveSession?.status !== 'active') return jsonResponse({ message: '課堂已結束。' }, 409)

      const now = new Date().toISOString()
      const { error: stopError } = await stopActiveQuestions(supabase, sessionId, now).neq('id', questionId)
      if (stopError) throw stopError
      const { data: question, error: questionError } = await supabase.from('questions')
        .update({ status: 'active', stopped_at: null, started_at: now })
        .eq('id', questionId).eq('session_id', sessionId).select('*').single()
      if (questionError) throw questionError
      const { error: sessionError } = await supabase.from('sessions')
        .update({ current_question_id: questionId }).eq('id', sessionId).eq('status', 'active')
      if (sessionError) throw sessionError
      return jsonResponse({ question })
    }

    if (action === 'get_recording_playback') {
      const { responseId, questionId } = input
      if (!validUuid(responseId) || !validUuid(questionId)) return jsonResponse({ message: '錄音資料格式不正確。' }, 400)
      const { data: playbackQuestion, error: playbackError } = await supabase.from('questions')
        .select('status,type').eq('id', questionId).eq('session_id', sessionId).maybeSingle()
      if (playbackError) throw playbackError
      if (!playbackQuestion || !['pronunciation', 'oral_response'].includes(playbackQuestion.type)) return jsonResponse({ message: '找不到錄音題目。' }, 404)
      const { data: response, error } = await supabase.from('audio_responses')
        .select('id,storage_path,previous_attempt').or(`id.eq.${responseId},previous_attempt->>id.eq.${responseId}`).eq('session_id', sessionId).eq('question_id', questionId).maybeSingle()
      if (error) throw error
      if (!response) return jsonResponse({ message: '找不到錄音。' }, 404)
      const { data: signed, error: signError } = await supabase.storage.from('lingoact-recordings').createSignedUrl(response.storage_path, 3600)
      if (signError) throw signError
      return jsonResponse({ signed_url: signed.signedUrl })
    }

    if (action === 'score_recording_manually') {
      const { responseId, score } = input
      if (!validUuid(responseId) || !Number.isInteger(score) || score < 0 || score > 100) {
        return jsonResponse({ message: 'Invalid recording score.' }, 400)
      }
      const { data, error } = await supabase.rpc('score_recording_manually', {
        target_session: sessionId, target_response: responseId, mark: score,
      })
      if (error) throw error
      if (!data) return jsonResponse({ message: 'This recording is unavailable for manual assessment.' }, 409)
      notifyAudioScoreChanged(supabase, sessionId)
      return jsonResponse({ ok: true })
    }

    if (action === 'get_session_audio_scores') {
      const responses = await readResultPages((start, end) => supabase.from('audio_responses')
        .select('question_id, participant_id, score, analysis_status, submitted_at')
        .eq('session_id', sessionId).order('id').range(start, end))
      return jsonResponse({ responses })
    }

    if (action === 'get_recording_results') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '題目資料格式不正確。' }, 400)
      const { data: question, error: questionError } = await supabase
        .from('questions')
        .select('id, status, type')
        .eq('id', questionId)
        .eq('session_id', sessionId)
        .maybeSingle()
      if (questionError) throw questionError
      if (!question || !['pronunciation', 'oral_response'].includes(question.type)) {
        return jsonResponse({ message: '找不到錄音題目。' }, 404)
      }

      const { data: responses, error } = await supabase
        .from('audio_responses')
        .select('id, session_id, question_id, participant_id, participant_name, storage_path, mime_type, duration_ms, analysis_status, detected_language, transcript, score, analysis_json, error_message, submitted_at, analyzed_at, attempt_number, previous_attempt')
        .eq('question_id', questionId)
        .order('submitted_at')
      if (error) throw error
      const signedResponses = await Promise.all((responses || []).map(response => recordingForClient(supabase, response)))
      return jsonResponse({ responses: signedResponses })
    }

    if (action === 'get_session_recording_results') {
      const { data: responses, error } = await supabase
        .from('audio_responses')
        .select('id, session_id, question_id, participant_id, participant_name, mime_type, duration_ms, analysis_status, detected_language, transcript, score, analysis_json, error_message, submitted_at, analyzed_at, attempt_number, previous_attempt')
        .eq('session_id', sessionId)
        .order('submitted_at')
      if (error) throw error
      return jsonResponse({ responses: (responses || []).map(({previous_attempt, ...response}) => ({...response, ...(previous_attempt ? { previous_attempt: { ...previous_attempt, storage_path: undefined, previous_attempt: undefined } } : {})})) })
    }

    if (action === 'grade_question') {
      const questionId = input.questionId
      if (!validUuid(questionId)) return jsonResponse({ message: '題目資料格式不正確。' }, 400)
      const { data: question, error: questionError } = await supabase
        .from('questions')
        .select('id, allow_multiple, options, status')
        .eq('id', questionId)
        .eq('session_id', sessionId)
        .maybeSingle()
      if (questionError) throw questionError
      if (!question || !['stopped', 'closed'].includes(question.status)) {
        return jsonResponse({ message: '題目尚未停止或不存在。' }, 409)
      }

      const available = new Set(normalizedOptions(question.options))
      const correctAnswers = normalizedOptions(input.correctAnswers).filter((answer) => available.has(answer))
      const expected = [...correctAnswers].sort()
      const { error: updateQuestionError } = await supabase
        .from('questions')
        .update({
          correct_answer: question.allow_multiple ? null : correctAnswers[0] || null,
          correct_answers: correctAnswers,
        })
        .eq('id', questionId)
      if (updateQuestionError) throw updateQuestionError

      const { data: answers, error: answerError } = await supabase
        .from('answers')
        .select('id, answer_value, answer_values')
        .eq('question_id', questionId)
        .eq('session_id', sessionId)
      if (answerError) throw answerError
      for (const answer of answers || []) {
        const values = Array.isArray(answer.answer_values) && answer.answer_values.length
          ? answer.answer_values
          : answer.answer_value
            ? [answer.answer_value]
            : []
        const actual = [...new Set(values)].sort()
        const isCorrect = expected.length
          ? actual.length === expected.length && actual.every((value, index) => value === expected[index])
          : null
        const { error } = await supabase.from('answers').update({ is_correct: isCorrect }).eq('id', answer.id)
        if (error) throw error
      }
      return jsonResponse({ correctAnswers })
    }

    if (action === 'end_session') {
      const endedAt = new Date().toISOString()
      const [sessionResult, questionResult] = await Promise.all([
        supabase
          .from('sessions')
          .update({
            status: 'ended',
            ended_at: endedAt,
            danmaku_enabled: false,
            recording_enabled: false,
            captions_enabled: false,
            caption_status: 'idle',
            current_question_id: null,
          })
          .eq('id', sessionId)
          .select('id, title, code, status, created_at, ended_at')
          .single(),
        supabase
          .from('questions')
          .update({ status: 'stopped', stopped_at: endedAt })
          .eq('session_id', sessionId)
          .eq('status', 'active'),
      ])
      if (sessionResult.error) throw sessionResult.error
      if (questionResult.error) throw questionResult.error
      return jsonResponse({ session: sessionResult.data })
    }

    if (action === 'delete_session') {
      const { data: screenshots, error: screenshotError } = await supabase
        .from('screenshots')
        .select('storage_path')
        .eq('session_id', sessionId)
      if (screenshotError) throw screenshotError

      // An upload can finish before its quiz transaction fails.
      const uploadedScreenshots = await listStorageFiles(supabase, 'lingoact-screenshots', `sessions/${sessionId}/screenshots`)
      const paths = [...new Set([
        ...(screenshots || []).map(screenshot => screenshot.storage_path).filter(Boolean),
        ...uploadedScreenshots,
      ])]
      for (let index = 0; index < paths.length; index += 100) {
        const { error: storageError } = await supabase.storage
          .from('lingoact-screenshots')
          .remove(paths.slice(index, index + 100))
        if (storageError) throw storageError
      }

      const { data: recordings, error: recordingListError } = await supabase
        .from('audio_responses')
        .select('storage_path')
        .eq('session_id', sessionId)
      if (recordingListError) throw recordingListError
      const recordingPaths = (recordings || []).map((recording) => recording.storage_path).filter(Boolean)
      for (let index = 0; index < recordingPaths.length; index += 100) {
        const { error: storageError } = await supabase.storage
          .from('lingoact-recordings')
          .remove(recordingPaths.slice(index, index + 100))
        if (storageError) throw storageError
      }

      const orphanRecordingPaths = await listStorageFiles(
        supabase,
        'lingoact-recordings',
        `sessions/${sessionId}/recordings`,
      )
      const knownRecordingPaths = new Set(recordingPaths)
      const orphanPaths = orphanRecordingPaths.filter((path) => !knownRecordingPaths.has(path))
      for (let index = 0; index < orphanPaths.length; index += 100) {
        const { error: storageError } = await supabase.storage
          .from('lingoact-recordings')
          .remove(orphanPaths.slice(index, index + 100))
        if (storageError) throw storageError
      }

      const { data: listeningClips, error: listeningListError } = await supabase
        .from('listening_clips')
        .select('storage_path')
        .eq('session_id', sessionId)
      if (listeningListError) throw listeningListError
      const listeningPaths = (listeningClips || []).map((clip) => clip.storage_path).filter(Boolean)
      for (let index = 0; index < listeningPaths.length; index += 100) {
        const { error: storageError } = await supabase.storage
          .from('lingoact-listening')
          .remove(listeningPaths.slice(index, index + 100))
        if (storageError) throw storageError
      }


      // 檔案傳送：清掉這場次底下所有教師分享與學生回傳的檔案。
      const filePrefix = `sessions/${sessionId}/files`
      const teacherPaths = await listStorageFiles(supabase, 'lingoact-teacher-files', filePrefix)
      if (teacherPaths.length) {
        const { error } = await supabase.storage.from('lingoact-teacher-files').remove(teacherPaths)
        if (error) throw error
      }
      const transferPaths = await listStorageFiles(supabase, 'lingoact-files', filePrefix)
      for (let index = 0; index < transferPaths.length; index += 100) {
        const { error: storageError } = await supabase.storage
          .from('lingoact-files')
          .remove(transferPaths.slice(index, index + 100))
        if (storageError) throw storageError
      }
      const { data: deletedSession, error: deleteError } = await supabase
        .from('sessions')
        .delete()
        .eq('id', sessionId)
        .select('id')
        .maybeSingle()
      if (deleteError) throw deleteError
      if (!deletedSession) return jsonResponse({ message: '找不到要移除的場次，資料未變更。' }, 404)
      return jsonResponse({ deleted: true, sessionId })
    }

    if (action === 'share_content') {
      const body = typeof input.body === 'string' ? input.body.trim().slice(0, 5000) : ''
      const url = normalizedUrl(input.url)
      if (!body && !url) return jsonResponse({ message: '請輸入文字或網址。' }, 400)

      const { data, error } = await supabase
        .from('shared_contents')
        .insert({ session_id: sessionId, body: body || null, url })
        .select('*')
        .single()
      if (error) throw error
      return jsonResponse({ content: data })
    }

    if (action === 'draw_lottery') {
      const candidateIds = Array.isArray(input.candidateIds)
        ? [...new Set(input.candidateIds.filter((id: unknown) => typeof id === 'string'))].slice(0, 2000)
        : []
      if (!candidateIds.length) return jsonResponse({ message: '目前沒有在線學員。' }, 400)

      const [{ data: participants, error: participantError }, { data: priorEvents, error: eventError }] = await Promise.all([
        supabase.from('participants').select('id, name').eq('session_id', sessionId).in('id', candidateIds),
        supabase
          .from('session_events')
          .select('payload')
          .eq('session_id', sessionId)
          .eq('event_type', 'lottery')
          .order('created_at', { ascending: false })
          .limit(5000),
      ])
      if (participantError) throw participantError
      if (eventError) throw eventError

      const candidates = (participants || []) as ParticipantRecord[]
      if (!candidates.length) return jsonResponse({ message: '目前沒有可抽選的在線學員。' }, 400)

      const latestRound = Math.max(1, ...((priorEvents || []).map((event) => Number(event.payload?.round) || 1)))
      const drawnThisRound = new Set(
        (priorEvents || [])
          .filter((event) => (Number(event.payload?.round) || 1) === latestRound)
          .map((event) => event.payload?.winner_id)
          .filter((id): id is string => typeof id === 'string'),
      )
      let round = latestRound
      let eligible = candidates.filter((participant) => !drawnThisRound.has(participant.id))
      if (!eligible.length) {
        round += 1
        eligible = candidates
      }

      const winner = eligible[randomIndex(eligible.length)]
      const animationPool = shuffled(candidates).slice(0, 39)
      if (!animationPool.some((participant) => participant.id === winner.id)) animationPool.push(winner)
      const orderedPool = shuffled(animationPool)

      const payload = {
        round,
        winner_id: winner.id,
        winner_name: winner.name,
        candidate_count: candidates.length,
        candidate_names: orderedPool.map((participant) => participant.name),
        candidate_ids: orderedPool.map((participant) => participant.id),
        duration_ms: 6000,
        finalized: false,
      }
      const { data: event, error: insertError } = await supabase
        .from('session_events')
        .insert({ session_id: sessionId, event_type: 'lottery', payload })
        .select('*')
        .single()
      if (insertError) throw insertError
      return jsonResponse({ event })
    }

    if (action === 'start_buzzer') {
      const candidateIds = Array.isArray(input.candidateIds)
        ? [...new Set(input.candidateIds.filter((id: unknown) => typeof id === 'string'))].slice(0, 2000)
        : []
      if (!candidateIds.length) return jsonResponse({ message: '目前沒有在線學員。' }, 400)

      const [{ data: participants, error: participantError }, { data: priorEvents, error: eventError }] = await Promise.all([
        supabase.from('participants').select('id').eq('session_id', sessionId).in('id', candidateIds),
        supabase
          .from('session_events')
          .select('id, payload')
          .eq('session_id', sessionId)
          .eq('event_type', 'buzzer')
          .order('created_at', { ascending: false })
          .limit(20),
      ])
      if (participantError) throw participantError
      if (eventError) throw eventError

      const eligibleIds = (participants || []).map((participant) => participant.id)
      if (!eligibleIds.length) return jsonResponse({ message: '目前沒有可搶答的在線學員。' }, 400)

      const preparedAt = new Date()
      const finalizedAt = preparedAt.toISOString()
      await Promise.all(
        (priorEvents || [])
          .filter((event) => event.payload?.finalized !== true)
          .map((event) => supabase
            .from('session_events')
            .update({ payload: { ...event.payload, accepting: false, finalized: true, cancelled: true, finalized_at: finalizedAt } })
            .eq('id', event.id)),
      )

      const payload = {
        candidate_count: eligibleIds.length,
        candidate_ids: eligibleIds,
        prepared_at: finalizedAt,
        expires_at: new Date(preparedAt.getTime() + 5 * 60 * 1000).toISOString(),
        duration_ms: 6000,
        finalized: false,
        accepting: false,
      }
      const { data: event, error: insertError } = await supabase
        .from('session_events')
        .insert({ session_id: sessionId, event_type: 'buzzer', payload })
        .select('*')
        .single()
      if (insertError) throw insertError
      return jsonResponse({ event })
    }

    // Calling off a round nobody buzzed on. Without this the only way past the
    // overlay is to start another one, which is not a thing a teacher wants to
    // do in front of a class that has moved on.
    // The clip can only be made once the passage exists, so it is linked
    // afterwards rather than passed in: the class hears the text they were
    // actually given, not the source it was written from.
    // The readings over a passage. Same two shapes as a listening clip's, and
    // put on afterwards for the same reason: the passage has to exist before
    // there is anything to annotate, and a failed annotation must not take the
    // reading down with it.
    if (action === 'set_reading_annotation') {
      const questionId = typeof input.questionId === 'string' ? input.questionId : ''
      const annotation = ['none', 'zhuyin', 'pinyin', 'furigana'].includes(input.annotation) ? input.annotation : 'none'
      const annotationText = typeof input.annotationText === 'string' ? input.annotationText : ''
      const fontBase64 = typeof input.fontBase64 === 'string' ? input.fontBase64 : ''
      if (!validUuid(questionId)) return jsonResponse({ message: '題目資料不正確。' }, 400)
      const { data: passageRow } = await supabase.from('reading_passages')
        .select('id, body').eq('question_id', questionId).eq('session_id', sessionId).maybeSingle()
      if (!passageRow) return jsonResponse({ message: '找不到這篇文章。' }, 404)

      const context = await sessionContext()
      const schoolZhuyin = annotation === 'zhuyin' && context?.teaching_language === 'guoyu' &&
        guoyuSchoolAnnotationScope(context.level_framework, context.level_code)
      if (schoolZhuyin && !parseGuoyuSchoolAnnotation(annotationText, passageRow.body)) {
        return jsonResponse({ message: '請先使用新版校訂課文注音。' }, 400)
      }
      let fontUrl: string | null = null
      const zhuyinRuby = annotation === 'zhuyin' && parseZhuyinRuby(annotationText, passageRow.body)
      if (annotation === 'zhuyin' && !schoolZhuyin && !zhuyinRuby) {
        if (!fontBase64) return jsonResponse({ message: '注音標記需要一併提供字型子集。' }, 400)
        const bytes = Uint8Array.from(atob(fontBase64), (character) => character.charCodeAt(0))
        if (bytes.length > 2 * 1024 * 1024) {
          return jsonResponse({ message: '字型子集過大，請縮短文章。' }, 413)
        }
        const fontPath = `${sessionId}/reading-${questionId}-${crypto.randomUUID()}.woff2`
        const { error: uploadError } = await supabase.storage
          .from('lingoact-listening')
          .upload(fontPath, bytes, { contentType: 'font/woff2', upsert: true })
        if (uploadError) throw uploadError
        const { data: publicUrl } = supabase.storage.from('lingoact-listening').getPublicUrl(fontPath)
        fontUrl = publicUrl.publicUrl
      }

      const passageUpdate: Record<string, unknown> = {
        annotation,
        annotation_text: annotation === 'none' ? null : annotationText,
        font_url: fontUrl,
      }
      if (annotation === 'pinyin' || annotation === 'furigana') {
        const annotationWords = annotation === 'furigana' ? settleJapaneseWords(input.annotationWords, String(passageRow.body || '')) : settleWords(input.annotationWords, String(passageRow.body || ''))
        // Keep the generator's usable segmentation if an annotation response
        // was malformed. Emptying it would remove every new-word reading from
        // a passage that had already gone out successfully.
        if (annotationWords.length) passageUpdate.words = annotationWords
      }
      const { data: updated, error: updateError } = await supabase.from('reading_passages')
        .update(passageUpdate)
        .eq('id', passageRow.id)
        .select('*')
        .single()
      if (updateError) throw updateError
      return jsonResponse({ passage: updated })
    }

    if (action === 'attach_reading_audio') {
      const questionId = typeof input.questionId === 'string' ? input.questionId : ''
      const clipId = typeof input.clipId === 'string' ? input.clipId : ''
      if (!validUuid(questionId) || !validUuid(clipId)) return jsonResponse({ message: '資料格式不正確。' }, 400)

      const { data: clip } = await supabase.from('listening_clips')
        .select('karaoke_cues, transcript, voices').eq('id', clipId).eq('session_id', sessionId).maybeSingle()
      if (!clip) return jsonResponse({ message: '找不到這段語音。' }, 404)
      if (await sessionTrack() === 'guoyu' && isUnreviewedClassic(clip.transcript, clip.voices)) return jsonResponse({ message: CLASSICS_REVIEW_REQUIRED }, 409)

      const { error: passageError } = await supabase.from('reading_passages')
        .update({ listening_clip_id: clipId }).eq('question_id', questionId).eq('session_id', sessionId)
      if (passageError) throw passageError

      const { error: questionError } = await supabase.from('questions')
        .update({
          listening_clip_id: clipId,
          karaoke_cues: Array.isArray(clip?.karaoke_cues) ? clip.karaoke_cues : [],
        })
        .eq('id', questionId).eq('session_id', sessionId)
      if (questionError) throw questionError

      return jsonResponse({ ok: true })
    }

    // 閱讀與測驗. The passage is written first and returned, because a teacher
    // wants to read it before the class does; the quiz over it, if asked for,
    // is built in the background the way every other generated quiz is.
    if (action === 'dispatch_reading') {
      const sourceText = typeof input.sourceText === 'string' ? input.sourceText.trim().slice(0, 8000) : ''
      const direction = typeof input.direction === 'string' ? input.direction.trim().slice(0, 2000) : ''
      if (await sessionTrack() === 'guoyu' && isUnreviewedClassic(sourceText + '\n' + direction)) return jsonResponse({ message: CLASSICS_REVIEW_REQUIRED }, 409)
      const shareScreenshot = input.shareScreenshot === true
      // Whether the model should read the capture at all. Off means the
      // teacher's own text is the material and the picture, if it is going out,
      // is going out for the class rather than for the model — which is one
      // fewer image to send and the cheaper of the two paths.
      const useImage = input.useImage === true
      // Already at the right level: store it as written and make no rewrite
      // call at all.
      const evidencePrompt = typeof input.evidencePrompt === 'string' ? input.evidencePrompt.trim().slice(0, 1000) : ''
      if (evidencePrompt && (await sessionTrack() !== 'guoyu' || !sourceText)) {
        return jsonResponse({ message: '請在國語文場次貼上原文，並填寫圈選證據的題目。' }, 400)
      }
      const studentEvidencePrompt = await rewritePrompt('find evidence in the passage', evidencePrompt)
      const verbatim = Boolean(evidencePrompt) || input.verbatim === true
      const accent = ['american', 'british', 'standard_guoyu', 'putonghua', 'taiwanese'].includes(input.accent)
        ? input.accent as import('../_shared/speech-accent.ts').SpeechAccent
        : 'standard_guoyu'

      // A capture is material on its own, so it satisfies this the way pasted
      // text does.
      if (!sourceText && !direction && !input.screenshotId) {
        return jsonResponse({ message: '請先貼上內容、截圖，或寫下這篇要講什麼。' }, 400)
      }

      const stretch = Number(input.levelStretch)
      const levelStretch = Number.isInteger(stretch) && stretch >= 0 && stretch <= 2 ? stretch : 0
      const withQuiz = !evidencePrompt && input.withQuiz === true
      const askedCount = Number(input.quizCount)
      const quizCount = Number.isInteger(askedCount) && askedCount >= 1 && askedCount <= 10 ? askedCount : 5
      const comprehension = Array.isArray(input.comprehension)
        ? input.comprehension.filter((value: unknown): value is string => typeof value === 'string')
        : []
      const clipId = typeof input.clipId === 'string' && validUuid(input.clipId) ? input.clipId : null
      const screenshotId = typeof input.screenshotId === 'string' && validUuid(input.screenshotId)
        ? input.screenshotId
        : null

      // The upload is only a file in a bucket until this writes the row that
      // questions.screenshot_id points at.
      let shotUrl: string | null = null
      if (screenshotId) {
        const storagePath = typeof input.storagePath === 'string' ? input.storagePath : ''
        if (!storagePath) return jsonResponse({ message: '截圖路徑不正確。' }, 400)
        const registered = await registerScreenshot(supabase, sessionId, screenshotId, storagePath)
        if ('error' in registered) return jsonResponse({ message: registered.error }, registered.status)
        shotUrl = registered.publicUrl
      }

      // The capture, downloaded so the model can read it. A passage written
      // from a textbook page is the point of the screenshot path, and without
      // this the id travelled all the way to the generator and was ignored.
      let image: { mimeType: string; base64: string } | null = null
      if (shotUrl && useImage && !verbatim) {
        const url = shotUrl
        if (url) {
          try {
            const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
            if (response.ok) {
              image = {
                mimeType: response.headers.get('content-type') || 'image/png',
                base64: bytesToBase64(new Uint8Array(await response.arrayBuffer())),
              }
            }
          } catch (error) {
            // A passage from the teacher's own words is still worth having.
            console.warn('reading capture could not be downloaded', error instanceof Error ? error.message : error)
          }
        }
      }

      const { data: classRow } = await supabase.from('sessions')
        .select('teaching_language, guidance_language, level_framework, level_code, reading_annotation')
        .eq('id', sessionId).maybeSingle()

      // The languages the annotations have to exist in: the two that are always
      // hand-written in the app, plus whatever this class's students can pick.
      if (classRow && !usesLevelledPrompts(classRow.teaching_language)) {
        classRow.level_code = dispatchLevelCode(classRow.level_framework, classRow.level_code, direction)
      }
      const locales = [...new Set(['zh_tw', 'en', String(classRow?.guidance_language || 'en').toLowerCase().replace('-', '_')])]

      if (verbatim && !sourceText) {
        return jsonResponse({ message: '勾了「不改寫」就要貼上文章內容。' }, 400)
      }

      // Written by the teacher, kept as written. No annotations, because
      // working out which words are new is the rewrite call they just declined.
      const passage = verbatim
        ? { title: direction || (classRow?.teaching_language === 'ja' ? '読解' : classRow?.teaching_language === 'en' ? 'Reading' : '閱讀'), body: sourceText, vocabulary: [], grammar: [] }
        : await generateReadingPassage({
        source: sourceText,
        image,
        direction,
        teachingLanguage: classRow?.teaching_language ?? null,
        levelFramework: classRow?.level_framework ?? null,
        levelCode: classRow?.level_code ?? null,
        levelStretch,
        accent,
        locales,
      })
      if (!passage) return jsonResponse({ message: '文章生成失敗，請再試一次。' }, 502)
      if (classRow?.teaching_language === 'guoyu' && isUnreviewedClassic(passage.title + '\n' + passage.body)) return jsonResponse({ message: CLASSICS_REVIEW_REQUIRED }, 409)

      // What each pattern does is the same sentence whatever passage it turns
      // up in, so it is looked up rather than rewritten. Only the points this
      // deployment has never explained cost anything, and after a few lessons
      // that is almost none of them.
      if (passage.grammar.length) {
        const huayu = ['huayu', 'zh-tw', 'zh-cn'].includes(classRow?.teaching_language || '') && classRow?.level_framework !== 'hsk'
        const verified = new Map(passage.grammar.map(({ point }) => [point, huayu ? huayuGrammarUsage(point) : '']))
        const wanted = passage.grammar.map((entry) => entry.point)
        const { data: cached } = await supabase.from('grammar_notes')
          .select('point, locale, note').in('point', wanted)
        const notes = new Map<string, Record<string, string>>()
        for (const row of (cached || []) as Array<{ point: string; locale: string; note: string }>) {
          const existing = notes.get(row.point) || {}
          existing[row.locale] = row.note
          notes.set(row.point, existing)
        }

        for (const [point, note] of verified) {
          if (note) notes.set(point, { ...notes.get(point), zh_tw: note })
        }

        const missing = passage.grammar.filter((entry) => (
          locales.some((locale) => !notes.get(entry.point)?.[locale])
        ))
        if (missing.length) {
          const written = await writeMissingGrammarNotes(
            missing.map((entry) => ({
              point: entry.point, level: entry.level, example: entry.example,
              verifiedUsage: verified.get(entry.point) || undefined,
            })),
            locales,
          )
          const rows: Array<{ point: string; locale: string; note: string; level: number }> = []
          for (const entry of missing) {
            const note = written[entry.point]
            if (!note) continue
            const verifiedUsage = verified.get(entry.point)
            const merged: Record<string, string> = { ...notes.get(entry.point), ...note }
            if (verifiedUsage) merged.zh_tw = verifiedUsage
            notes.set(entry.point, merged)
            for (const locale of locales) {
              if (merged[locale]) rows.push({ point: entry.point, locale, note: merged[locale], level: entry.level })
            }
          }
          // Written for everyone, not for this class: another teacher on this
          // deployment meeting 把字句 next week pays nothing for it.
          if (rows.length) await supabase.from('grammar_notes').upsert(rows, { onConflict: 'point,locale' })
        }

        for (const entry of passage.grammar) entry.note = notes.get(entry.point) || {}
        // A point nobody could explain is dropped rather than shown blank.
        passage.grammar = passage.grammar.filter((entry) => Object.keys(entry.note).length > 0)
      }

      const generateQuiz = () => generateCustomQuiz({
        sourceText: passage.body,
        extraInstruction: [
          // The passage is at the class's level; the questions over it were
          // not being told so. They had the stem-length ceiling and the
          // word-list check, which custom-quiz applies from the level
          // fields, but not the rules that stop an item drifting up to
          // the material's own difficulty — and the material here is a
          // passage the class can read, which makes drifting easy.
          trackInstruction(classRow?.teaching_language),
          levelInstruction(classRow?.level_framework ?? null, classRow?.level_code ?? null),
          'The source text IS the passage the class has just been given, written for their level. Ask about it and nothing else.',
          'Do not ask about a word the passage does not contain, and do not reach for background knowledge the passage does not supply.',
          comprehensionInstruction(comprehension, quizCount),
        ].filter(Boolean).join('\n'),
        teachingLanguage: resolveTrack(classRow?.teaching_language).promptLanguage,
        teachingTrack: classRow?.teaching_language,
        guidanceLanguage: guidanceLanguageName(classRow?.guidance_language),
        levelFramework: classRow?.level_framework ?? null,
        levelCode: classRow?.level_code ?? null,
        levelStretch,
        direction: direction || (classRow?.teaching_language === 'ja' ? '読解' : classRow?.teaching_language === 'en' ? 'Reading comprehension' : '閱讀理解'),
        requestedCount: quizCount,
        requestedType: 'random',
      })

      const hskReviewLevel = hskStrictLevel(classRow?.level_framework, classRow?.level_code, levelStretch)
      if (verbatim && hskReviewLevel) requireHskReview(await reviewHsk([direction, passage.body, studentEvidencePrompt].filter(Boolean).join('\n'), hskReviewLevel))
      const checkedQuiz = withQuiz && hskReviewCeiling(classRow?.level_framework, classRow?.level_code, levelStretch) ? await generateQuiz() : null

      const questionId = crypto.randomUUID()
      const { data: question, error: questionError } = await supabase.from('questions').insert({
        id: questionId,
        session_id: sessionId,
        screenshot_id: screenshotId,
        listening_clip_id: clipId,
        level_stretch: levelStretch,
        // A reading with a quiz is still a reading: the passage is the thing
        // the class is given, and the quiz hangs off it.
        type: evidencePrompt ? 'short_answer' : withQuiz ? 'custom_quiz' : 'reading',
        ...(evidencePrompt ? { teaching_mode: 'reading_evidence' } : {}),
        // Whether the class sees the capture the passage was written from. A
        // photograph usually should go out; a textbook page usually should not,
        // because the passage is the readable version of it.
        share_screenshot: shareScreenshot,
        status: 'active',
        title: passage.title || (classRow?.teaching_language === 'ja' ? '読解' : classRow?.teaching_language === 'en' ? 'Reading' : classRow?.level_framework === 'hsk' ? '阅读' : '閱讀'),
        prompt_text: studentEvidencePrompt || (withQuiz ? (classRow?.teaching_language === 'ja' ? '文章を読んで、次の質問に答えてください。' : classRow?.teaching_language === 'en' ? 'Read the passage, then answer the questions below.' : classRow?.level_framework === 'hsk' ? '读完后回答下面的问题。' : '讀完後回答下面的問題。') : ''),
        options: [],
        allow_multiple: false,
      }).select('*').single()
      if (questionError) throw questionError

      const { data: passageRow, error: passageError } = await supabase.from('reading_passages').insert({
        level_framework: classRow?.level_framework ?? null,
        level_code: classRow?.level_code ?? null,
        session_id: sessionId,
        question_id: questionId,
        title: passage.title || null,
        body: passage.body,
        source: screenshotId ? 'screenshot' : (sourceText ? 'pasted' : 'ai'),
        words: passage.words,
        ...(classRow?.teaching_language === 'ja' ? { annotation: classRow.reading_annotation === 'none' ? 'none' : 'furigana' } : {}),
        vocabulary: passage.vocabulary,
        grammar: passage.grammar,
        listening_clip_id: clipId,
      }).select('*').single()
      if (passageError) throw passageError

      const { error: sessionError } = await supabase.from('sessions')
        .update({ current_question_id: questionId }).eq('id', sessionId).eq('status', 'active')
      if (sessionError) throw sessionError

      // The questions are about the passage the class was actually given, not
      // about the teacher's source material — which is the whole point of
      // writing the passage first. The class reads while these are built.
      if (withQuiz) {
        const quizId = crypto.randomUUID()
        const readingQuiz = async () => {
          try {
            const generated = checkedQuiz ?? await generateQuiz()
            const { error: quizError } = await supabase.from('quizzes').insert({
              id: quizId,
              session_id: sessionId,
              question_id: questionId,
              title: generated.title,
              direction: direction || '閱讀理解',
              requested_count: quizCount,
              requested_type: 'random',
              graded: true,
            })
            if (quizError) throw quizError

            const { error: itemError } = await supabase.from('quiz_items').insert(generated.items.map((item) => ({
              id: item.id,
              quiz_id: quizId,
              position: item.position,
              type: item.type,
              prompt_text: item.prompt_text,
              options: item.options,
              pair_prompts: item.pair_prompts,
              points: item.points,
              prompt_is_word: item.prompt_is_word,
              translations: item.translations,
            })))
            if (itemError) throw itemError

            const { error: keyError } = await supabase.from('quiz_item_keys').insert(generated.items.map((item) => ({
              item_id: item.id,
              accepted_answers: item.accepted_answers,
              rubric: item.rubric,
            })))
            if (keyError) throw keyError
          } catch (error) {
            const detail = errorDetail(error, 'Reading quiz generation failed.')
            console.error('reading quiz generation failed', detail)
            // The passage is still a lesson without questions over it, so it
            // becomes what it actually is: a reading. Leaving the type as
            // custom_quiz left the class waiting for a quiz that was never
            // coming, with the vocabulary locked behind finishing it.
            await supabase.from('questions').update({
              type: 'reading',
              prompt_text: readingQuizFailureMessage(classRow?.teaching_language, classRow?.level_framework, detail),
            }).eq('id', questionId)
          }
        }
        EdgeRuntime.waitUntil(readingQuiz())
        return jsonResponse({ question, passage: passageRow, quizId, generating: true }, 202)
      }

      return jsonResponse({ question, passage: passageRow })
    }

    if (action === 'cancel_buzzer') {
      const { data: liveEvents, error: liveError } = await supabase
        .from('session_events')
        .select('id, payload')
        .eq('session_id', sessionId)
        .eq('event_type', 'buzzer')
        .order('created_at', { ascending: false })
        .limit(20)
      if (liveError) throw liveError

      const finalizedAt = new Date().toISOString()
      await Promise.all(
        (liveEvents || [])
          .filter((event) => event.payload?.finalized !== true)
          .map((event) => supabase
            .from('session_events')
            .update({ payload: { ...event.payload, accepting: false, finalized: true, cancelled: true, finalized_at: finalizedAt } })
            .eq('id', event.id)),
      )
      return jsonResponse({ ok: true })
    }

    if (action === 'activate_buzzer') {
      const eventId = typeof input.eventId === 'string' ? input.eventId : ''
      if (!eventId) return jsonResponse({ message: '找不到這次搶答。' }, 400)

      const { data: currentEvent, error: eventError } = await supabase
        .from('session_events')
        .select('*')
        .eq('id', eventId)
        .eq('session_id', sessionId)
        .eq('event_type', 'buzzer')
        .maybeSingle()
      if (eventError) throw eventError
      if (!currentEvent || currentEvent.payload?.finalized || currentEvent.payload?.cancelled) {
        return jsonResponse({ message: '這次搶答已失效。' }, 409)
      }
      if (currentEvent.payload?.accepting === true) return jsonResponse({ event: currentEvent })
      const readyExpiresAt = Date.parse(currentEvent.payload?.expires_at || '')
      if (!Number.isFinite(readyExpiresAt) || readyExpiresAt <= Date.now()) {
        return jsonResponse({ message: '這次搶答準備已逾時，請重新開啟。' }, 409)
      }

      const startedAt = new Date()
      const payload = {
        ...currentEvent.payload,
        accepting: true,
        started_at: startedAt.toISOString(),
        expires_at: new Date(startedAt.getTime() + 60 * 1000).toISOString(),
      }
      const { data: event, error: updateError } = await supabase
        .from('session_events')
        .update({ payload })
        .eq('id', eventId)
        .select('*')
        .single()
      if (updateError) throw updateError
      return jsonResponse({ event })
    }

    if (action === 'select_lottery_winner') {
      const eventId = typeof input.eventId === 'string' ? input.eventId : ''
      const winnerId = typeof input.winnerId === 'string' ? input.winnerId : ''
      if (!eventId || !winnerId) return jsonResponse({ message: '缺少抽籤結果資料。' }, 400)

      const { data: currentEvent, error: eventError } = await supabase
        .from('session_events')
        .select('*')
        .eq('id', eventId)
        .eq('session_id', sessionId)
        .eq('event_type', 'lottery')
        .maybeSingle()
      if (eventError) throw eventError
      if (!currentEvent) return jsonResponse({ message: '找不到這次抽籤。' }, 404)
      if (currentEvent.payload?.finalized) return jsonResponse({ event: currentEvent })

      const candidateIds = Array.isArray(currentEvent.payload?.candidate_ids)
        ? currentEvent.payload.candidate_ids.filter((id: unknown) => typeof id === 'string')
        : [currentEvent.payload?.winner_id].filter((id: unknown) => typeof id === 'string')
      if (!candidateIds.includes(winnerId)) return jsonResponse({ message: '這位學員不在本次抽籤名單中。' }, 400)

      const { data: winner, error: winnerError } = await supabase
        .from('participants')
        .select('id, name')
        .eq('id', winnerId)
        .eq('session_id', sessionId)
        .maybeSingle()
      if (winnerError) throw winnerError
      if (!winner) return jsonResponse({ message: '找不到抽中的學員。' }, 404)

      const payload = {
        ...currentEvent.payload,
        winner_id: winner.id,
        winner_name: winner.name,
        finalized: true,
      }
      const { data: event, error: updateError } = await supabase
        .from('session_events')
        .update({ payload })
        .eq('id', currentEvent.id)
        .select('*')
        .single()
      if (updateError) throw updateError

      const { error: resultEventError } = await supabase
        .from('session_events')
        .insert({ session_id: sessionId, event_type: 'lottery_result', payload })
      if (resultEventError) throw resultEventError

      return jsonResponse({ event })
    }

    return jsonResponse({ message: '不支援的講者操作。' }, 400)
  } catch (error) {
    const detail = errorDetail(error, 'Presenter action failed.')
    console.error('presenter-action failed', detail)
    if (detail.startsWith('未派送：内容未通过 HSK') || detail.startsWith('HSK ') || detail.startsWith('TBCL ')) return jsonResponse({ message: detail }, 422)
    if (/Only HTTP/.test(detail)) return jsonResponse({ message: '網址格式不正確，僅支援 http 或 https。' }, 400)
    if (/Gemini quiz generation failed \(429\)/.test(detail)) return jsonResponse({ message: 'AI 出題服務目前忙碌或已達速率限制，請稍候再試。' }, 429)
    if (/Gemini quiz generation failed \((500|502|503|504)\)/.test(detail)) return jsonResponse({ message: 'AI 出題服務暫時異常，系統已自動重試；請稍候再派送一次。' }, 502)
    if (/Gemini quiz generation request failed|timed out|TimeoutError|AbortError/i.test(detail)) return jsonResponse({ message: 'AI 出題服務連線逾時，請稍候再派送一次。' }, 504)
    if (/AI returned|AI did not follow|invalid answer key|needs at least|needs an accepted answer|has no prompt|unsupported question count/i.test(detail)) {
      return jsonResponse({ message: 'AI 產生的題目格式不完整，請調整出題方向後再試。' }, 422)
    }
    // Whoever runs this owns the project, so give them the real reason instead of
    // a generic apology they cannot act on.
    return jsonResponse({ message: `講者操作失敗：${detail.slice(0, 300)}` }, 500)
  }
})
