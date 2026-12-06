import { textbookBody, textbookSha256, verifyTextbookLesson } from '../_shared/guoyu-textbook-review.ts'
import { approvedClassicalAudio } from '../_shared/guoyu-classics-library.ts'
import { corsHeaders, errorDetail, jsonResponse } from '../_shared/ai.ts'
import { getAdminClient, presenterAuthorized } from '../_shared/supabase.ts'
import { buildVoicePlan, contentHash, durationMs, karaokeCues, needsKaraokeAlignment, synthesize, wavFromPcm } from '../_shared/listening.ts'
import { speechAccent } from '../_shared/speech-accent.ts'
import type { SpeechAccent } from '../_shared/speech-accent.ts'
import type { ChineseScript, ClipKind, SpeakerGender } from '../_shared/listening.ts'

const KINDS: ClipKind[] = ['passage', 'dialogue', 'scene']

// The bucket's own ceiling. At 24 kHz mono this is a little over three minutes,
// which is longer than any single listening item should be anyway.
const MAX_BYTES = 10 * 1024 * 1024

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return jsonResponse({ message: 'Method not allowed.' }, 405)

  try {
    const input = await req.json()
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId : ''
    const presenterToken = typeof input.presenterToken === 'string' ? input.presenterToken : ''
    const source = typeof input.transcript === 'string' ? input.transcript.trim() : ''
    const transcript = input.textbookLessonKey === undefined ? source : textbookBody(source)
    const kind = KINDS.includes(input.kind) ? input.kind as ClipKind : 'passage'
    let language = (typeof input.language === 'string' ? input.language : 'zh-tw').toLowerCase()
    let accent: SpeechAccent | null = ['american', 'british', 'standard_guoyu', 'putonghua', 'taiwanese'].includes(input.accent)
      ? input.accent as SpeechAccent
      : input.script === 'simplified' ? 'putonghua'
        : input.script === 'traditional' ? 'taiwanese' : null
    // Kept in the legacy script column so existing deployments need no schema
    // migration. Speech generation reads accent directly; this value is only a
    // durable marker for old presenter views.
    let script: ChineseScript | null = accent === 'putonghua'
      ? 'simplified'
      : accent === 'taiwanese' ? 'traditional' : null
    const screenshotId = typeof input.screenshotId === 'string' ? input.screenshotId : null
    const speakers = Array.isArray(input.speakers)
      ? input.speakers.filter((name: unknown): name is string => typeof name === 'string' && name.trim().length > 0)
      : []
    const speakerGenders: SpeakerGender[] = Array.isArray(input.speakerGenders)
      ? input.speakerGenders.slice(0, 2).map((gender: unknown) => ['male', 'female', 'boy', 'girl'].includes(String(gender)) ? gender as SpeakerGender : 'unknown')
      : []

    if (!sessionId || !transcript) return jsonResponse({ message: '缺少語音合成所需資料。' }, 400)
    if (transcript.length > 4000) return jsonResponse({ message: '文字超過 4000 字，請分段轉換。' }, 400)

    const supabase = getAdminClient()
    if (!await presenterAuthorized(supabase, input, sessionId, presenterToken)) {
      return jsonResponse({ message: '講者權限驗證失敗。' }, 403)
    }
    const { data: classroom, error: classError } = await supabase.from('sessions').select('level_framework, level_code, teaching_language').eq('id', sessionId).single()
    if (classError) throw classError
    if (classroom.level_framework === 'hsk') { language = 'zh-cn'; accent = 'putonghua'; script = 'simplified' }

    if (classroom.teaching_language === 'en') { language = 'en'; accent = speechAccent('en', accent); script = null }
    if (classroom.teaching_language === 'ja') { language = 'ja'; accent = speechAccent('ja', null); script = null }

    const textbook = input.textbookLessonKey === undefined
      ? null : await verifyTextbookLesson(input.textbookLessonKey, transcript, classroom)
    if (textbook && 'error' in textbook) return jsonResponse({ message: textbook.error }, textbook.status)
    if (textbook && (kind !== 'passage' || input.realignClipId)) {
      return jsonResponse({ message: '課本朗讀須使用本課校訂音檔。' }, 400)
    }
    const approved = textbook
      ? { ...textbook.lesson.audio, transcript, voice: 'human', hash: 'textbook-' + textbook.lesson.audio.sha256 }
      : classroom.teaching_language === 'guoyu' && kind === 'passage' ? approvedClassicalAudio(transcript) : null
    if (input.approvedOnly && !approved) return jsonResponse({ message: '找不到與全文相符的校訂音檔。' }, 404)
    if (approved && !input.realignClipId) {
      const { data: existing, error: readError } = await supabase.from('listening_clips').select('*')
        .eq('session_id', sessionId).eq('content_hash', approved.hash).maybeSingle()
      if (readError) throw readError
      if (existing) return jsonResponse({ clip: existing, reused: true, approvedAudio: true })

      const base = textbook
        ? Deno.env.get('LINGOACT_TEXTBOOK_AUDIO_BASE') || 'https://lingo.ehuayu.org/guoyu-textbooks/'
        : Deno.env.get('LINGOACT_CLASSICS_ASSET_BASE') || 'https://lingo.ehuayu.org/guoyu-classics/'
      const url = new URL(approved.file, base.endsWith('/') ? base : base + '/')
      const asset = await fetch(url, { method: textbook ? 'GET' : 'HEAD', signal: AbortSignal.timeout(5000) })
      if (!asset.ok || !asset.headers.get('content-type')?.startsWith('audio/')) {
        return jsonResponse({ message: '校訂音檔尚未上線，請稍後再試。' }, 503)
      }

      if (textbook) {
        const size = Number(asset.headers.get('content-length'))
        if (size > MAX_BYTES || await textbookSha256(await asset.arrayBuffer()) !== textbook.lesson.audio.sha256) {
          return jsonResponse({ message: '朗讀檔與本課校訂紀錄不符。' }, 503)
        }
      }

      // Keep the classroom reference separate from the shared immutable file.
      // Deleting a classroom only sweeps its own prefix in the listening bucket.
      const { data: clip, error: insertError } = await supabase.from('listening_clips').upsert({
        session_id: sessionId,
        screenshot_id: screenshotId,
        source: screenshotId ? 'screenshot' : 'text',
        kind: 'passage',
        language: 'zh-tw',
        transcript: approved.transcript,
        content_hash: approved.hash,
        storage_path: `${sessionId}/approved-${approved.hash}.wav`,
        public_url: url.href,
        duration_ms: approved.durationMs,
        karaoke_cues: [],
        voices: {
          ...(textbook ? { textbookLesson: textbook.lesson.key, humanReadingSource: textbook.lesson.humanReadingUrl } : { classicalVoice: 'male' }),
          voiceNames: [approved.voice], accent: 'standard_guoyu', approvedAudio: approved.hash,
        },
      }, { onConflict: 'session_id,content_hash' }).select('*').single()
      if (insertError) throw insertError
      return jsonResponse({ clip, reused: true, approvedAudio: true })
    }

    const classicalVoice = classroom.teaching_language === 'guoyu' && kind === 'passage'
      ? input.classicalVoice === 'male' || input.classicalVoice === 'female' || input.classicalVoice === 'unknown'
        ? input.classicalVoice : undefined
      : undefined
    if (classicalVoice) { language = 'zh-tw'; accent = 'standard_guoyu'; script = null }

    // Asking for the same words twice is the common case: a teacher tweaks a
    // question, not the passage. Returning the clip already paid for keeps the
    // second press of the button free.
    const hash = await contentHash(transcript, language, accent, kind, speakers, speakerGenders, classicalVoice)
    const existingQuery = supabase
      .from('listening_clips')
      .select('*')
      .eq('session_id', sessionId)
    // An explicit repair reuses the stored recording, even if a newer voice
    // recipe changed the synthesis hash. It is still scoped to this class.
    const { data: existing } = await (typeof input.realignClipId === 'string'
      ? existingQuery.eq('id', input.realignClipId)
      : existingQuery.eq('content_hash', hash))
      .maybeSingle()
    if (input.realignClipId && !existing) return jsonResponse({ message: '音声が見つかりません。' }, 404)
    if (existing) {
      if (input.realignClipId || needsKaraokeAlignment(existing.karaoke_cues, existing.language)) {
        try {
          const audioResponse = await fetch(existing.public_url, { signal: AbortSignal.timeout(8_000) })
          if (!audioResponse.ok) throw new Error(`Stored audio returned ${audioResponse.status}.`)
          const storedWav = new Uint8Array(await audioResponse.arrayBuffer())
          const cachedPlan = buildVoicePlan(existing.kind, existing.language, existing.voices?.accent || null, existing.voices?.speakers || [], existing.voices?.speakerGenders || [], existing.transcript, existing.voices?.classicalVoice)
          const cues = await karaokeCues(storedWav, existing.transcript, existing.language, existing.duration_ms || 0, cachedPlan.speechText, cachedPlan.speakers)
          const { data: aligned, error: alignError } = await supabase.from('listening_clips')
            .update({ karaoke_cues: cues }).eq('id', existing.id).select('*').single()
          if (alignError) throw alignError
          // Dispatched activities keep a snapshot. Repairing only the clip
          // would leave the class looking at the old paragraph-sized cues.
          const { error: questionError } = await supabase.from('questions').update({ karaoke_cues: cues })
            .eq('session_id', sessionId).eq('listening_clip_id', existing.id)
          if (questionError) throw questionError
          return jsonResponse({ clip: aligned, reused: true })
        } catch (error) {
          console.warn('cached clip alignment failed', error instanceof Error ? error.message : error)
          if (input.realignClipId) throw error
        }
      }
      return jsonResponse({ clip: existing, reused: true })
    }

    const plan = buildVoicePlan(kind, language, accent, speakers, speakerGenders, transcript, classicalVoice)
    const pcm = await synthesize(transcript, plan)
    const wav = wavFromPcm(pcm)
    const clipDurationMs = durationMs(pcm.length)
    if (wav.length > MAX_BYTES) {
      return jsonResponse({ message: '這段內容太長，語音超過 10MB。請分成兩段再轉換。' }, 413)
    }
    // Timestamping follows the requested copy. Recognition differences may
    // reduce its precision, but must not discard a playable recording.
    const cues = await karaokeCues(
      wav, transcript, language, clipDurationMs, plan.speechText, plan.speakers,
    )

    const storagePath = `${sessionId}/${hash}.wav`
    const { error: uploadError } = await supabase.storage
      .from('lingoact-listening')
      .upload(storagePath, wav, { contentType: 'audio/wav', upsert: true })
    if (uploadError) throw uploadError

    const { data: publicUrl } = supabase.storage.from('lingoact-listening').getPublicUrl(storagePath)

    const { data: clip, error: insertError } = await supabase
      .from('listening_clips')
      .insert({
        session_id: sessionId,
        screenshot_id: screenshotId,
        source: screenshotId ? 'screenshot' : 'text',
        kind,
        language,
        script,
        transcript,
        storage_path: storagePath,
        public_url: publicUrl.publicUrl,
        duration_ms: clipDurationMs,
        karaoke_cues: cues,
        voices: { classicalVoice, accent, instruction: plan.instruction, speakers: plan.speakers, voiceNames: plan.voiceNames, speakerGenders },
        content_hash: hash,
      })
      .select('*')
      .single()
    if (insertError) throw insertError

    return jsonResponse({ clip, reused: false })
  } catch (error) {
    console.error('synthesize-listening failed', error)
    return jsonResponse({ message: errorDetail(error, '語音合成失敗。') }, 502)
  }
})
