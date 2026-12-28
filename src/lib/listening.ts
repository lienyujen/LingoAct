import type { Question } from '../types'
import { resolveTrack } from './teachingTracks'
import { presenterLookup } from './presenterI18n'
import type { PresenterT } from './presenterI18n'
import { requireSupabase } from './supabase'
import { edgeFunctionErrorMessage } from './edgeError'
import type { ListeningClip, ListeningKind, PresenterListeningClip, ReadingWord } from '../types'

// Everything a student may be told about a clip. Spelled out rather than '*'
// because the anon role holds column-level grants: asking for '*' is refused
// outright, which is the schema doing its job rather than a bug to work around.
const STUDENT_COLUMNS = 'id, session_id, kind, language, duration_ms, public_url, created_at'

export type ListeningAnalysis = {
  kind: ListeningKind
  language: string
  script: 'traditional' | 'simplified' | null
  speakers: string[]
  speakerGenders: SpeakerGender[]
  transcript: string
}

export type ListeningAccent = import('./speechAccent').SpeechAccent
// The request field keeps its original speakerGenders name for compatibility
// with deployed functions, but it now carries the teacher's voice choice too.
export type SpeakerGender = 'male' | 'female' | 'boy' | 'girl' | 'unknown'

export async function analyzeListeningSource(input: {
  sessionId: string
  presenterToken: string
  screenshotId?: string
  sourceText?: string
  teachingTrack: string
  requestedKind: 'passage' | 'dialogue'
  levelFramework: string | null
  levelCode: string | null
}) {
  const { data, error } = await requireSupabase().functions.invoke('analyze-listening-source', { body: input })
  if (error) throw new Error(await edgeFunctionErrorMessage(error, '聽力內容辨識失敗。'))
  return data as ListeningAnalysis
}

export async function synthesizeListening(input: {
  sessionId: string
  presenterToken: string
  transcript: string
  kind: ListeningKind
  language: string
  accent?: ListeningAccent | null
  script?: 'traditional' | 'simplified' | null
  speakers?: string[]
  approvedOnly?: boolean
  classicalVoice?: 'male' | 'female' | 'unknown'
  speakerGenders?: SpeakerGender[]
  screenshotId?: string | null
}) {
  const { data, error } = await requireSupabase().functions.invoke('synthesize-listening', { body: input })
  if (error) throw new Error(await edgeFunctionErrorMessage(error, '語音合成失敗。'))
  return data as { clip: PresenterListeningClip; reused: boolean; approvedAudio?: boolean }
}


// Puts the captured image somewhere the analyser can read it. The teacher later
// decides whether it remains private source material or accompanies the audio.
export async function uploadListeningScreenshot(sessionId: string, presenterToken: string, file: File, t: PresenterT = presenterLookup('zh-TW')) {
  const supabase = requireSupabase()
  const { data: prepared, error: prepareError } = await supabase.functions.invoke('presenter-action', {
    body: { action: 'prepare_screenshot_upload', sessionId, presenterToken, fileName: file.name },
  })
  if (prepareError) throw prepareError
  if (!prepared?.screenshotId || !prepared?.storagePath || !prepared?.uploadToken) {
    throw new Error(prepared?.message || t('shotUploadPrepareFailed'))
  }

  const { error: uploadError } = await supabase.storage
    .from('lingoact-screenshots')
    .uploadToSignedUrl(prepared.storagePath, prepared.uploadToken, file, {
      contentType: file.type || 'image/png',
      upsert: false,
    })
  if (uploadError) throw uploadError

  const { data, error } = await supabase.functions.invoke('presenter-action', {
    body: {
      action: 'record_listening_screenshot',
      sessionId,
      presenterToken,
      screenshotId: prepared.screenshotId,
      storagePath: prepared.storagePath,
    },
  })
  if (error) throw error
  return data.screenshotId as string
}

export async function listListeningClips(sessionId: string, presenterToken: string, clipId?: string) {
  const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
    body: { action: 'list_listening_clips', sessionId, presenterToken, clipId },
  })
  if (error) throw error
  return (data as { clips: PresenterListeningClip[] }).clips
}

export async function dispatchListeningQuestion(input: {
  sessionId: string
  presenterToken: string
  listeningClipId: string
  replayLimit: number | null
  promptText: string
  // Read aloud turns the clip into a model recording the learner speaks against,
  // instead of a passage they are tested on.
  mode?: 'audio' | 'read_aloud'
  audioAiGrading?: boolean
  prepareSeconds?: number | null
  answerSeconds?: number | null
  screenshotId?: string | null
}) {
  const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
    body: { action: 'create_listening_question', ...input },
  })
  if (error) throw new Error(await edgeFunctionErrorMessage(error, 'The activity could not be sent.'))
  if (!data?.question) throw new Error(data?.message || 'The activity could not be sent.')
  return data as { question: Question }
}


// The quiz path goes through the ordinary custom-quiz machinery, handing it the
// transcript instead of an image. That is what keeps the class from seeing the
// passage: the question it creates carries the clip, never a screenshot.
export async function dispatchListeningQuiz(input: {
  sessionId: string
  presenterToken: string
  listeningClipId: string
  replayLimit: number | null
  direction: string
  requestedCount: number | null
  screenshotId?: string | null
}) {
  const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
    body: { action: 'create_custom_quiz', requestedType: 'random', ...input },
  })
  if (error) throw new Error(await edgeFunctionErrorMessage(error, 'The activity could not be sent.'))
  if (!data?.question) throw new Error(data?.message || 'The activity could not be sent.')
  return data as { question: Question }
}


export type AnnotationMode = 'none' | 'zhuyin' | 'pinyin' | 'furigana'

// Which reading system this class uses, if any. A track that is not Chinese has
// no 注音 or 拼音 to put over anything, whatever the stored setting says.
export function classAnnotation(
  session: { reading_annotation?: string | null; teaching_language?: string | null } | null | undefined,
): AnnotationMode {
  if (!session) return 'none'
  if (!resolveTrack(session.teaching_language).language.startsWith('zh')) return 'none'
  return session.reading_annotation === 'zhuyin' || session.reading_annotation === 'pinyin' || session.reading_annotation === 'furigana'
    ? session.reading_annotation
    : 'none'
}

// Works out how each character should be read. For zhuyin the answer comes back
// as the transcript with variation selectors woven in; for pinyin, as a JSON
// array of syllables aligned one-to-one with the characters.
export async function annotateReading(input: {
  sessionId: string
  presenterToken: string
  text: string
  mode: Exclude<AnnotationMode, 'none'>
  accent?: ListeningAccent
  // Request word-based 正詞法 for prose or isolated card headwords.
  granularity?: 'characters' | 'words'
  headwords?: boolean
  allowZhuyinRuby?: boolean
  schoolPassage?: boolean
  vocabulary?: string[]
}) {
  const { data, error } = await requireSupabase().functions.invoke('annotate-reading', { body: input })
  if (error) throw new Error(await edgeFunctionErrorMessage(error, '標音失敗。'))
  // words is the 正詞法 segmentation, present for pinyin and empty for 注音,
  // which carries its reading inside the glyphs instead.
  return data as { mode: string; annotationText: string; words?: ReadingWord[]; polyphonic?: number; decided?: number }
}

// Zhuyin needs a font the student's browser can load, and it is cut here rather
// than on a server because the source face is 17 MB and already on this machine.
// Pinyin needs none: it renders as ruby text.
export async function applyAnnotation(input: {
  sessionId: string
  presenterToken: string
  clipId: string
  mode: AnnotationMode
  annotationText: string
  annotationWords?: ReadingWord[]
}, t: PresenterT = presenterLookup('zh-TW')) {
  let fontBase64 = ''
  if (input.mode === 'zhuyin' && !input.annotationText.startsWith('{')) {
    const subset = window.lingoActDesktop?.subsetBopomofoFont
    if (!subset) throw new Error(t('desktopOnlySubset'))
    const result = await subset(input.annotationText)
    if (!result.ok) throw new Error(result.message)
    fontBase64 = result.woff2
  }

  const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
    body: {
      action: 'set_clip_annotation',
      sessionId: input.sessionId,
      presenterToken: input.presenterToken,
      listeningClipId: input.clipId,
      annotation: input.mode,
      annotationText: input.mode === 'none' ? '' : input.annotationText,
      annotationWords: input.mode === 'pinyin' || input.mode === 'furigana' ? input.annotationWords || [] : [],
      fontBase64,
    },
  })
  if (error) throw error
  return (data as { clip: PresenterListeningClip }).clip
}

// The same two steps for a reading passage. It is not a clip — a passage
// exists whether or not anyone had it read aloud — so it has its own row to
// write to, but the shapes and the font subsetting are identical.
export async function applyReadingAnnotation(input: {
  sessionId: string
  presenterToken: string
  questionId: string
  mode: Exclude<AnnotationMode, 'none'>
  annotationText: string
  annotationWords?: ReadingWord[]
}, t: PresenterT = presenterLookup('zh-TW')) {
  let fontBase64 = ''
  if (input.mode === 'zhuyin' && !input.annotationText.startsWith('{')) {
    const subset = window.lingoActDesktop?.subsetBopomofoFont
    if (!subset) throw new Error(t('desktopOnlySubset'))
    const result = await subset(input.annotationText)
    if (!result.ok) throw new Error(result.message)
    fontBase64 = result.woff2
  }

  const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
    body: {
      action: 'set_reading_annotation',
      sessionId: input.sessionId,
      presenterToken: input.presenterToken,
      questionId: input.questionId,
      annotation: input.mode,
      annotationText: input.annotationText,
      annotationWords: input.mode === 'pinyin' || input.mode === 'furigana' ? input.annotationWords || [] : [],
      fontBase64,
    },
  })
  if (error) throw error
  return data
}

export async function fetchListeningClip(clipId: string) {
  const { data, error } = await requireSupabase()
    .from('listening_clips')
    .select(STUDENT_COLUMNS)
    .eq('id', clipId)
    .maybeSingle()
  if (error) throw error
  return (data as ListeningClip | null) || null
}

// Plays are counted per student per question and kept on the device. This is a
// classroom honour system, not an exam lock: someone determined can clear their
// storage, and the teacher watching the room is the real control.
const playKey = (questionId: string) => `lingoact:listening-plays:${questionId}`

export function playsUsed(questionId: string) {
  try {
    return Number(window.localStorage.getItem(playKey(questionId)) || '0') || 0
  } catch {
    return 0
  }
}

export function recordPlay(questionId: string) {
  const next = playsUsed(questionId) + 1
  try {
    window.localStorage.setItem(playKey(questionId), String(next))
  } catch {
    // A locked-down browser simply gets an unlimited replay; losing the count is
    // better than refusing to play the audio at all.
  }
  return next
}
