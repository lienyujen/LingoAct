import { classroomMessage } from '../lib/classroomMessages'
import { groupText } from '../lib/groupText'
import { AssignmentProgress } from '../components/AssignmentProgress'
import { createRealtimeSnapshot } from '../lib/realtimeSnapshot'
import { onlineClassIds } from '../lib/classroomProjection'
import { captureCrop } from '../lib/captureGeometry'
import { createSerializedReload } from '../lib/serializedReload'
import { createPresenterActivityFocus } from '../lib/presenterActivityFocus'
import type { WorkspaceView } from '../lib/presenterActivityFocus'
import { uiText } from '../lib/uiText'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { PresenterControlPanel } from '../components/PresenterControlPanel'
import { PresenterSettingsModal } from '../components/PresenterSettingsModal'
import type { PresenterCaptionSettings } from '../components/PresenterSettingsModal'
import { LiveCaptionOverlay } from '../components/LiveCaptionOverlay'
import { BuzzerOverlay } from '../components/BuzzerOverlay'
import { QRCodePanel } from '../components/QRCodePanel'
import { ExitTicketResult } from '../components/ExitTicketResult'
import { LotteryOverlay } from '../components/LotteryOverlay'
import { QuestionEditor } from '../components/QuestionEditor'
import { edgeFunctionErrorMessage } from '../lib/edgeError'
import { GuoyuWritingProcessModal } from '../components/GuoyuWritingProcessModal'
import { guoyuWritingRubric } from '../../supabase/functions/_shared/guoyu-writing-rubric'
import { ReadingModal } from '../components/ReadingModal'
import { resolveTrack } from '../lib/teachingTracks'
import { workspaceText } from '../lib/workspaceText'
import { LessonPlan } from '../components/LessonPlan'
import type { PlannedActivity, PlannedActivityKind } from '../components/LessonPlan'
import type { QuestionDraft } from '../components/QuestionEditor'
import type { QuestionType, QuizRequestedType } from '../types'
import type { CustomQuizSettings } from '../lib/customQuiz'
import { QuestionHistory } from '../components/QuestionHistory'
import { HandwritingResults } from '../components/HandwritingResults'
import { QuestionResult } from '../components/QuestionResult'
import { PresenterQuestionClock } from '../components/PresenterQuestionClock'
import { handoffText } from '../lib/handoffText'
import { TeachingCyclePanel } from '../components/TeachingCyclePanel'
import { fileDataUrl } from '../lib/screenshotInteraction'
import { screenDispatchQuestion } from '../lib/screenDispatch'
import type { InteractionGenerated } from '../lib/screenshotInteraction'
import { CustomQuizResult } from '../components/CustomQuizResult'
import { SetupNotice } from '../components/SetupNotice'
import { TextDispatchModal } from '../components/TextDispatchModal'
import { ListeningStudioModal } from '../components/ListeningStudioModal'
import { PictureStudioModal } from '../components/PictureStudioModal'
import { PresenterLanguageScope, presenterLocaleFor, presenterLookup, savePresenterLocale } from '../lib/presenterI18n'
import type { PresenterT } from '../lib/presenterI18n'
import { PhotoTaskModal } from '../components/PhotoTaskModal'
import { annotateCardDeck, editQuizItems } from '../lib/cardReadings'
import { SentenceWallModal } from '../components/SentenceWallModal'
import { SentenceWallPanel } from '../components/SentenceWallPanel'
import { composeSentenceWall, dispatchTextFor, openSentenceWall } from '../lib/sentenceWall'
import type { SentenceWallComposition } from '../lib/sentenceWall'
import { CustomQuizComposer, type QuizPublishMaterial } from '../components/CustomQuizComposer'
import { originalExamNeedsAnswer, type QuizPreview, type QuizPreviewItem } from '../../supabase/functions/_shared/quiz-preview'
import type { OriginalExamPreview } from '../lib/originalExamPdf'
import { FileTransferModal } from '../components/FileTransferModal'
import { finalizeLottery } from '../lib/lottery'
import { classAnnotation } from '../lib/listening'
import { getPresenterCredential, getPresenterToken } from '../lib/presenterAuth'
import { hasOwnerKey } from '../lib/ownerKey'
import { useStableSignedUrls } from '../lib/stableSignedUrls'
import { endManagedSession } from '../lib/presenterSessions'
import { isBuzzerPending } from '../lib/buzzer'
import { buildJoinUrl } from '../lib/qrcode'
import { APP_PROFILE } from '../lib/appProfiles'
import { createRealtimeCaptionConnection } from '../lib/liveCaptions'
import { createGeminiCaptionConnection } from '../lib/geminiCaptions'
import { createInterpretationAudioBroadcaster } from '../lib/liveInterpretation'
import { logDiagnostic } from '../lib/diagnostics'
import { createCaptionTextNormalizer } from '../lib/traditionalChinese'
import { SOURCE_CAPTION_LANGUAGE, resolvedCaptionLanguage } from '../lib/captionLanguages'
import { isSupabaseConfigured, requireSupabase } from '../lib/supabase'
import { useStandingsBroadcast } from '../lib/standings'
import { useSessionPresence } from '../lib/useSessionPresence'
import type { AiSummary, Answer, AudioResponse, BuzzerSessionEvent, ExitTicket, FileResponse, SharedFile, LotterySessionEvent, Participant, PresenterQuizResults, Question, QuestionAnalysis, Session, SessionEvent, WritingReviewSaveInput } from '../types'
import { useParams } from 'react-router-dom'
import type { RealtimeChannel } from '@supabase/supabase-js'

function microphoneErrorMessage(error: unknown, t: PresenterT) {
  if (!(error instanceof DOMException)) return error instanceof Error ? error.message : t('micReadFailed')
  if (error.name === 'NotAllowedError') return t('micNotAllowed')
  if (error.name === 'NotFoundError') return t('noMicFound')
  if (error.name === 'NotReadableError') return t('micBusy')
  if (error.name === 'OverconstrainedError') return t('micUnavailable')
  return error.message || t('micReadFailed')
}

function plannedDirection(prompt: string, goal: string) {
  return goal ? `${prompt.trim()}\n\n這堂課的學習目標：${goal}` : prompt.trim()
}

function plannedQuizDraft(activity: PlannedActivity, goal: string, requestedType: QuizRequestedType): QuestionDraft {
  const direction = plannedDirection(activity.prompt, goal)
  const count = activity.count && activity.count !== 'auto' ? Number(activity.count) : null
  return {
    type: 'custom_quiz', options: [], allowMultiple: false, promptText: direction,
    quizSettings: {
      direction,
      requestedCount: Number.isFinite(count) ? count : null,
      requestedType,
      coaching: requestedType === 'writing' && activity.coaching === true,
    },
    prepareSeconds: null, answerSeconds: null,
  }
}

function realtimeRetryDelay(message: string) {
  const match = message.match(/try again in\s+([\d.]+)\s*(ms|s)/i)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value)) return null
  return Math.min(65_000, Math.max(500, match[2].toLowerCase() === 's' ? value * 1000 : value) + 350)
}

function readableRealtimeError(message: string, t: PresenterT) {
  if (/tokens per min|TPM/i.test(message)) return t('realtimeQuota')
  if (/rate limit reached/i.test(message)) return t('realtimeRateLimited')
  return message
}

// joined_at is not guaranteed to be there. The realtime handler below already
// knows this — it logs participant_without_joined_at when a row arrives
// without one — and the sort that used to sit inline at the call site read the
// field straight off every row, so one such row took the entire presenter
// screen down mid-lesson with "Cannot read properties of undefined". Missing
// values sort last and the comparison is made on strings that always exist.
function sortedByJoinedAt(participants: Participant[]) {
  return [...participants].sort((left, right) => {
    const a = left.joined_at || ""
    const b = right.joined_at || ""
    if (!a !== !b) return a ? -1 : 1
    return a.localeCompare(b)
  })
}

export function PresenterPage() {
  const { sessionId = '' } = useParams()
  const [session, setSession] = useState<Session | null>(null)
  // The provider below is inside this component's own tree, so the context is
  // not readable from here — the locale comes from the session row directly.
  const locale = presenterLocaleFor(session?.teaching_language, session?.system_language, session?.guidance_language)
  const t = presenterLookup(locale)
  const w = workspaceText(locale)
  const [workspaceView, setWorkspaceView] = useState<'activities' | 'current' | 'history'>('activities')
  const [plannedPrompt, setPlannedPrompt] = useState('')
  const [plannedActivity, setPlannedActivity] = useState<PlannedActivity | null>(null)
  const [activityFocus] = useState(createPresenterActivityFocus)
  const [serializedReload] = useState(createSerializedReload)
  const [participants, setParticipants] = useState<Participant[]>([])
  const participantSnapshot = useRef(createRealtimeSnapshot())
  const [questions, setQuestions] = useState<Question[]>([])
  const [answerCounts, setAnswerCounts] = useState<Record<string, number>>({})
  const [selectedQuestionId, setSelectedQuestionId] = useState<string | null>(null)
  const [question, setQuestion] = useState<Question | null>(null)
  const [answers, setAnswers] = useState<Answer[]>([])
  const [audioResponses, setAudioResponses] = useState<AudioResponse[]>([])
  const [exitTickets, setExitTickets] = useState<ExitTicket[]>([])
  const [analysis, setAnalysis] = useState<QuestionAnalysis | null>(null)
  const [quizResults, setQuizResults] = useState<PresenterQuizResults | null>(null)
  const [quizLoadFailure, setQuizLoadFailure] = useState<{ questionId: string; message: string } | null>(null)
  const [analysisBusy, setAnalysisBusy] = useState(false)
  const [analysisError, setAnalysisError] = useState('')
  const [exitTicketError, setExitTicketError] = useState('')
  const [dispatchWarning, setDispatchWarning] = useState('')
  const [endClassConfirmOpen, setEndClassConfirmOpen] = useState(false)
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false)
  const [closingSession, setClosingSession] = useState(false)
  // A class opens on the one thing students need first: the join code. The
  // teacher opens the larger workspace when they are ready to start an activity.
  const [controlsOpen, setControlsOpen] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [textDispatchOpen, setTextDispatchOpen] = useState(false)
  const [reuseListeningClipId, setReuseListeningClipId] = useState<string | null>(null)
  const [listeningOpen, setListeningOpen] = useState(false)
  const [pictureOpen, setPictureOpen] = useState(false)
  const [writingProcessOpen, setWritingProcessOpen] = useState(false)
  const [readingOpen, setReadingOpen] = useState(false)
  const [readingCapture, setReadingCapture] = useState<File | null>(null)
  const [pictureInitialMode, setPictureInitialMode] = useState<'spoken' | 'written' | 'ordering'>('spoken')
  const [sentenceWallOpen, setSentenceWallOpen] = useState(false)
  const [sentenceWallError, setSentenceWallError] = useState('')
  const [photoTaskOpen, setPhotoTaskOpen] = useState(false)
  const [photoTaskError, setPhotoTaskError] = useState('')
  const [wallComposition, setWallComposition] = useState<SentenceWallComposition | null>(null)
  // Pre-filled when 造句牆 hands its write-up to 文字派送; empty for a plain send.
  const [textDispatchDraft, setTextDispatchDraft] = useState('')
  const [textDispatchError, setTextDispatchError] = useState('')
  const [fileTransferOpen, setFileTransferOpen] = useState(false)
  const [quizComposer, setQuizComposer] = useState<{ fileId?: string; settings?: CustomQuizSettings | null; targets?: string[] } | null>(null)
  const [quizCapture, setQuizCapture] = useState<string | null>(null)
  const [quizCaptureError, setQuizCaptureError] = useState('')
  const [plannedFileQuizSettings, setPlannedFileQuizSettings] = useState<CustomQuizSettings | null>(null)
  const [sharedFiles, setSharedFiles] = useState<SharedFile[]>([])
  const [rawFileResponses, setRawFileResponses] = useState<FileResponse[]>([])
  // The panel re-reads the uploads every ten seconds while a question is open,
  // and every read signs the spoken 說明 again. Handing the <audio> a new src
  // is what stopped a recording a few seconds after the teacher pressed play.
  const fileResponses = useStableSignedUrls(rawFileResponses, 'caption_audio_url')
  const [collectQuestion, setCollectQuestion] = useState<Question | null>(null)
  const [fileBusyId, setFileBusyId] = useState('')
  // Read by the polling timer, which must not overwrite a row mid-marking.
  const markingRef = useRef(false)
  const gradingFiles = useRef(false)
  const [gradeProgress, setGradeProgress] = useState<{ done: number; total: number } | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsBusy, setSettingsBusy] = useState(false)
  const [settingsError, setSettingsError] = useState('')
  const [captionError, setCaptionError] = useState('')
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([])
  const [selectedMicrophoneId, setSelectedMicrophoneId] = useState(() => localStorage.getItem('lingoact:caption-microphone') || '')
  const [lotteryEvent, setLotteryEvent] = useState<LotterySessionEvent | null>(null)
  const [buzzerEvent, setBuzzerEvent] = useState<BuzzerSessionEvent | null>(null)
  const [captureFile, setCaptureFile] = useState<File | null>(null)
  // Which 課堂活動 button started the capture, so the editor opens on it
  // instead of on a generic multiple choice.
  const [capturePreset, setCapturePreset] = useState<QuizRequestedType | null>(null)
  const [captureInitialDraft, setCaptureInitialDraft] = useState<Partial<QuestionDraft> | null>(null)
  const [capturePreviewUrl, setCapturePreviewUrl] = useState<string | null>(null)
  const [captureSource, setCaptureSource] = useState<LingoActCaptureSource | null>(null)
  // Where the cropped image goes. 聽力播音室 reads the same drag-select capture
  // as 截圖派題 — a teacher with a textbook page on screen should not have to
  // save it as a file first — so the selection has to know which of the two
  // asked for it before it opens anything.
  const [captureTarget, setCaptureTarget] = useState<'question' | 'listening' | 'picture' | 'reading' | 'quiz'>('question')
  const [listeningCapture, setListeningCapture] = useState<File | null>(null)
  const [pictureCapture, setPictureCapture] = useState<File | null>(null)
  const [selectionRect, setSelectionRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
  const [selectionMode, setSelectionMode] = useState(false)
  const activeSelectionPointerId = useRef<number | null>(null)
  const selectionStartRef = useRef<{ x: number; y: number } | null>(null)
  const selectionRectRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [liveCaptions, setLiveCaptions] = useState<Record<string, string>>({})
  const captionConnectionsRef = useRef<Array<{ close: () => void }>>([])
  const interpretationBroadcastersRef = useRef<Array<{ close: () => void }>>([])
  const captionWriteQueueRef = useRef<Promise<void>>(Promise.resolve())
  const captionRetryTimersRef = useRef<number[]>([])
  const captionDisplayTimersRef = useRef<Map<string, number>>(new Map())
  const captionHideTimersRef = useRef<Map<string, number>>(new Map())
  const pendingDisplayCaptionsRef = useRef<Map<string, string>>(new Map())
  const captionRunIdRef = useRef(0)
  const captionStreamRef = useRef<MediaStream | null>(null)
  const captionChannelRef = useRef<RealtimeChannel | null>(null)
  const interpretationAudioContextRef = useRef<AudioContext | null>(null)
  const recordingStateRecoveredRef = useRef(false)

  function prepareInterpretationAudioContext() {
    const current = interpretationAudioContextRef.current
    const audioContext = current && current.state !== 'closed'
      ? current
      : new AudioContext({ sampleRate: 24_000 })
    interpretationAudioContextRef.current = audioContext
    if (audioContext.state !== 'running') void audioContext.resume()
    return audioContext
  }
  const guoyuJoin = (session?.teaching_language || APP_PROFILE.defaultTrack) === 'guoyu'
  const fallbackJoinUrl = buildJoinUrl(session?.code || sessionId, guoyuJoin)
  const [joinUrl, setJoinUrl] = useState(fallbackJoinUrl)
  const { onlineParticipantIds } = useSessionPresence(sessionId, { role: 'presenter' })
  // Worked out here rather than in the roster window, which is only open when
  // the teacher opens it, and sent to each student as their own line.
  useStandingsBroadcast(sessionId, `${participants.length}:${onlineParticipantIds.join('|')}`, session?.classroom_groups)
  const raisedCount = useMemo(
    () => participants.filter((participant) => participant.hand_raised_at && !participant.removed_at).length,
    [participants],
  )
  const onlineParticipants = useMemo(
    () => { const ids = new Set(onlineClassIds(participants, onlineParticipantIds)); return participants.filter(participant => ids.has(participant.id)) },
    [onlineParticipantIds, participants],
  )

  const clearCaptionDisplayTimers = useCallback(() => {
    for (const timer of captionDisplayTimersRef.current.values()) window.clearTimeout(timer)
    for (const timer of captionHideTimersRef.current.values()) window.clearTimeout(timer)
    captionDisplayTimersRef.current.clear()
    captionHideTimersRef.current.clear()
    pendingDisplayCaptionsRef.current.clear()
  }, [])

  const publishLiveCaption = useCallback((language: string, text: string, final: boolean) => {
    pendingDisplayCaptionsRef.current.set(language, text)
    const flush = (isFinal: boolean) => {
      const latest = pendingDisplayCaptionsRef.current.get(language) || ''
      pendingDisplayCaptionsRef.current.delete(language)
      setLiveCaptions((current) => ({ ...current, [language]: latest }))
      void captionChannelRef.current?.send({
        type: 'broadcast',
        event: 'caption',
        payload: { language, text: latest, final: isFinal, createdAt: new Date().toISOString() },
      })

      window.clearTimeout(captionHideTimersRef.current.get(language))
      captionHideTimersRef.current.set(language, window.setTimeout(() => {
        setLiveCaptions((current) => current[language] === latest ? { ...current, [language]: '' } : current)
        captionHideTimersRef.current.delete(language)
      }, 2000))
    }

    if (final) {
      window.clearTimeout(captionDisplayTimersRef.current.get(language))
      captionDisplayTimersRef.current.delete(language)
      flush(true)
      return
    }
    if (captionDisplayTimersRef.current.has(language)) return
    captionDisplayTimersRef.current.set(language, window.setTimeout(() => {
      captionDisplayTimersRef.current.delete(language)
      flush(false)
    }, 180))
  }, [])

  // A participant row changing used to mean reloading the entire class.
  //
  // Every student reports "still here" every 30 seconds, which writes their own
  // participants row. With the presenter subscribed to every change on that
  // table, a room of 145 produced 4.8 full reloads a second — 40 queries and
  // 700 rows a second, none of it because anybody had done anything.
  // Dispatching then had to queue behind all of it, which is what the room
  // actually noticed.
  //
  // The row we need is in the payload, so apply it and ask for nothing.
  const applyParticipantChange = useCallback((payload: {
    eventType: string
    new: Record<string, unknown>
    old: Record<string, unknown>
  }) => {
    participantSnapshot.current.update('participants', payload)
    setParticipants((current) => {
      if (payload.eventType === 'DELETE') {
        const goneId = payload.old?.id as string | undefined
        return goneId ? current.filter((entry) => entry.id !== goneId) : current
      }
      const row = payload.new as unknown as Participant
      if (!row?.id) return current
      const at = current.findIndex((entry) => entry.id === row.id)
      // Appended, not sorted. The list arrives ordered by joined_at and someone
      // we have not seen before joined last, so the order holds — and sorting
      // read joined_at off every row to achieve nothing. In InterAct one row
      // somewhere had no joined_at and the whole presenter screen died on it
      // mid-dispatch, hence the note rather than a sort.
      if (at < 0) {
        if (!row.joined_at) {
          logDiagnostic('participant_without_joined_at', {
            eventType: payload.eventType,
            keys: Object.keys(payload.new || {}).sort().join(','),
          })
        }
        return [...current, row]
      }
      const next = [...current]
      next[at] = row
      return next
    })
  }, [])

  const loadSnapshot = useCallback(async () => {
    if (!isSupabaseConfigured || !sessionId) return

    const snapshot = activityFocus.snapshot()
    participantSnapshot.current.begin()
    const supabase = requireSupabase()
    const presenterToken = getPresenterToken(sessionId) || ''
    const canPresent = Boolean(presenterToken || hasOwnerKey())
    const [{ data: sessionData, error: sessionError }, { data: participantData }, { data: questionListData, error: questionsError }, { data: answerQuestionData }, { data: boardPostData }, { data: exitTicketData }] = await Promise.all([
      supabase.from('sessions').select('*').eq('id', sessionId).single(),
      supabase.from('participants').select('*').eq('session_id', sessionId).order('joined_at'),
      supabase.from('questions').select('*').eq('session_id', sessionId).order('created_at'),
      supabase.from('answers').select('question_id').eq('session_id', sessionId),
      canPresent
        ? supabase.functions.invoke('presenter-action', {
          body: { action: 'get_session_board_posts', sessionId, presenterToken },
        })
        : Promise.resolve({ data: { posts: [] }, error: null }),
      supabase.from('exit_tickets').select('*').eq('session_id', sessionId).order('submitted_at'),
    ])

    if (sessionError) throw sessionError
    if (questionsError) throw questionsError
    if (!activityFocus.accepts(snapshot)) return
    const nextSession = sessionData as Session | null
    const nextQuestions = (questionListData || []) as Question[]
    const focus = activityFocus.reconcile(snapshot, nextSession?.current_question_id || null, nextQuestions.map(item => item.id))
    if (!focus) return
    setSelectedQuestionId(focus.questionId)
    setWorkspaceView(focus.view)
    setSession(nextSession)
    participantSnapshot.current.replace({ participants: participantData || [] })
    setParticipants(participantSnapshot.current.rows<Participant>('participants'))
    setQuestions(nextQuestions)
    setExitTickets((exitTicketData || []) as ExitTicket[])
    const nextAnswerCounts = (answerQuestionData || []).reduce<Record<string, number>>((counts, answer) => {
      counts[answer.question_id] = (counts[answer.question_id] || 0) + 1
      return counts
    }, {})
    // A board post is the discussion activity's answer. Count people rather
    // than cards so one enthusiastic student replying three times is still one
    // respondent, exactly like the live board tally.
    const boardResponders = new Map<string, Set<string>>()
    for (const post of (boardPostData?.posts || []).filter((item: { deleted_at?: string | null }) => !item.deleted_at)) {
      const responders = boardResponders.get(post.question_id) || new Set<string>()
      responders.add(post.participant_id)
      boardResponders.set(post.question_id, responders)
    }
    for (const [questionId, responders] of boardResponders) nextAnswerCounts[questionId] = responders.size
    setAnswerCounts(nextAnswerCounts)

    const targetQuestionId = focus.questionId

    if (targetQuestionId) {
      const [{ data: questionData, error: questionError }, { data: answerData }, { data: summaryData }, { data: wallData }] = await Promise.all([
        supabase.from('questions').select('*').eq('id', targetQuestionId).single(),
        supabase.from('answers').select('*').eq('question_id', targetQuestionId).order('submitted_at'),
        supabase
          .from('ai_summaries')
          .select('*')
          .eq('question_id', targetQuestionId)
          .eq('type', 'question_analysis')
          .eq('status', 'success')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
        // Stored rather than held in the page, so switching questions and
        // coming back does not throw away a write-up that cost an AI call.
        supabase
          .from('ai_summaries')
          .select('*')
          .eq('question_id', targetQuestionId)
          .eq('type', 'sentence_wall')
          .eq('status', 'success')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ])
      if (!activityFocus.accepts(snapshot)) return
      if (questionError) throw questionError
      setQuestion(questionData as Question | null)
      setAnswers((answerData || []) as Answer[])
      setAnalysis(((summaryData as AiSummary | null)?.output_json as QuestionAnalysis | undefined) || null)
      setWallComposition(((wallData as AiSummary | null)?.output_json as SentenceWallComposition | undefined) || null)
      const loadedQuestion = questionData as Question | null
      if (loadedQuestion?.type === 'custom_quiz') {
        const presenterToken = getPresenterToken(sessionId) || ''
        if (presenterToken || hasOwnerKey()) {
          const { data: quizData, error: quizError } = await supabase.functions.invoke('presenter-action', {
            body: { action: 'get_custom_quiz_results', sessionId, presenterToken, questionId: targetQuestionId },
          })
          const message = quizError ? await edgeFunctionErrorMessage(quizError, '') : ''
          if (!activityFocus.accepts(snapshot)) return
          setQuizResults((quizData as PresenterQuizResults | null) || null)
          setQuizLoadFailure(quizError ? { questionId: targetQuestionId, message } : null)
        } else {
          setQuizResults(null)
          setQuizLoadFailure({ questionId: targetQuestionId, message: '' })
        }
        setAudioResponses([])
      } else if (loadedQuestion && ['pronunciation', 'oral_response'].includes(loadedQuestion.type)) {
        setQuizResults(null)
        const presenterToken = getPresenterToken(sessionId) || ''
        if (presenterToken || hasOwnerKey()) {
          const { data: recordingData } = await supabase.functions.invoke('presenter-action', {
            body: { action: 'get_recording_results', sessionId, presenterToken, questionId: targetQuestionId },
          })
          if (!activityFocus.accepts(snapshot)) return
          setAudioResponses((recordingData?.responses || []) as AudioResponse[])
        }
      } else {
        setQuizResults(null)
        setAudioResponses([])
      }
    } else {
      setQuestion(null)
      setAnswers([])
      setAudioResponses([])
      setQuizResults(null)
      setAnalysis(null)
      setWallComposition(null)
    }
  }, [activityFocus, sessionId])

  const loadAll = useCallback(() => serializedReload(loadSnapshot).catch((error: unknown) => {
    logDiagnostic('presenter_reload_failed', { message: error instanceof Error ? error.message : String(error) })
  }), [loadSnapshot, serializedReload])

  // Every successful question dispatch uses the returned row immediately. It
  // must not wait for Realtime or retain a historical selection/old result.
  function showDispatchedQuestion(created: Question | string) {
    const target = typeof created === 'string' ? null : screenDispatchQuestion(created, questions)
    const id = typeof created === 'string' ? created : target!.id
    activityFocus.dispatch(id)
    setDispatchWarning('')
    setSelectedQuestionId(id)
    setWorkspaceView('current')
    setControlsOpen(true)
    setSession(current => current ? { ...current, current_question_id: id } : current)
    setQuestion(target)
    setQuestions(current => {
      const stopped = current.map(item => (typeof created === 'string' || created.type !== 'send_screen')
        && item.type !== 'board' && item.id !== id && item.status === 'active' ? { ...item, status: 'stopped' as const } : item)
      return typeof created === 'string' ? stopped : [...stopped.filter(item => item.id !== created.id), created]
    })
    setAnswers([])
    setAudioResponses([])
    setQuizResults(null)
    setQuizLoadFailure(null)
    setAnalysis(null)
    setWallComposition(null)
    void loadAll()
  }

  function navigateWorkspace(view: WorkspaceView, questionId: string | null = session?.current_question_id || null) {
    activityFocus.select(view, questionId)
    setWorkspaceView(view)
    setSelectedQuestionId(questionId)
    void loadAll()
  }

  // Everything that is not a participant row still reloads, but a whole class
  // answering at once is a hundred writes inside a few seconds and every one of
  // them used to mean another full reload. They all want the same thing, so the
  // first one waits a moment and the rest join it.
  const reloadTimer = useRef<number | null>(null)
  const scheduleReload = useCallback(() => {
    if (reloadTimer.current !== null) return
    reloadTimer.current = window.setTimeout(() => {
      reloadTimer.current = null
      void loadAll()
    }, 400)
  }, [loadAll])

  useEffect(() => () => {
    if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current)
  }, [])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  // Quizzes become current before their items and keys are ready. The quiz
  // tables don't publish changes to this window while generation is pending.
  const currentQuizFailure = quizLoadFailure?.questionId === question?.id ? quizLoadFailure : null
  const currentQuizResults = quizResults?.quiz && quizResults.quiz.question_id !== question?.id ? null : quizResults
  useEffect(() => {
    if (question?.type !== 'custom_quiz' || currentQuizResults?.quiz || currentQuizFailure) return
    const timer = window.setInterval(() => void loadAll(), 1_500)
    return () => window.clearInterval(timer)
  }, [loadAll, question?.id, question?.type, currentQuizResults?.quiz, currentQuizFailure])

  // 自訂測驗檢視 opens as its own desktop window with its own React root, and it
  // never loads the session row. Leaving the locale where that window can find
  // it is cheaper than teaching it to authenticate and fetch the class again.
  useEffect(() => {
    if (session) savePresenterLocale(sessionId, locale)
  }, [locale, session, sessionId])

  useEffect(() => {
    if (!session || recordingStateRecoveredRef.current) return
    recordingStateRecoveredRef.current = true
    if (!session.recording_enabled || captionConnectionsRef.current.length) return
    const presenterToken = getPresenterToken(session.id)
    if (!presenterToken) return
    void requireSupabase().functions.invoke('presenter-action', {
      body: {
        action: 'update_session',
        sessionId: session.id,
        presenterToken,
        recordingEnabled: false,
        captionsEnabled: false,
        captionStatus: 'idle',
      },
    }).then(({ error }) => {
      if (error) throw error
      return loadAll()
    }).catch((error: unknown) => {
      setCaptionError(error instanceof Error ? error.message : t('recordingResetFailed'))
    })
  }, [loadAll, session, t])

  useEffect(() => {
    if (session?.id && window.lingoActDesktop) {
      window.lingoActDesktop.enterPresenterMode(session.id)
    }
  }, [session?.id])

  const activeJoinSessionId = session?.id
  const localStudentPreview = fallbackJoinUrl.startsWith('http://127.0.0.1:')
  const cachedJoinUrl = guoyuJoin || localStudentPreview ? null : session?.short_join_url
  useEffect(() => {
    if (!activeJoinSessionId) return
    setJoinUrl(cachedJoinUrl || fallbackJoinUrl)
    if (cachedJoinUrl || localStudentPreview) return

    const presenterToken = getPresenterToken(activeJoinSessionId)
    if (!presenterToken) return
    let cancelled = false

    requireSupabase().functions.invoke('shorten-url', {
      body: { sessionId: activeJoinSessionId, presenterToken, url: fallbackJoinUrl },
    }).then(({ data, error }) => {
      const verified = !guoyuJoin || data?.destination === fallbackJoinUrl || data?.cached === false
      if (!cancelled && !error && verified && typeof data?.shortUrl === 'string') {
        setJoinUrl(data.shortUrl)
      }
    })

    return () => {
      cancelled = true
    }
  }, [activeJoinSessionId, cachedJoinUrl, fallbackJoinUrl, guoyuJoin, localStudentPreview])

  const wallProjected = Boolean(window.lingoActDesktop && session?.sentence_wall_enabled && questions.some(item => item.id === session.current_question_id && item.type === 'short_answer' && item.teaching_mode !== 'reading_evidence'))
  const wasWallProjected = useRef(false)
  useEffect(() => {
    if (wallProjected) setControlsOpen(false)
    else if (wasWallProjected.current) setControlsOpen(true)
    wasWallProjected.current = wallProjected
  }, [wallProjected])

  useEffect(() => {
    if (!window.lingoActDesktop || !session?.id || selectionMode) return
    window.lingoActDesktop.setPresenterExpanded(
      wallProjected ? false
        : controlsOpen || editorOpen || textDispatchOpen || settingsOpen || endClassConfirmOpen || closeConfirmOpen || fileTransferOpen || Boolean(quizComposer) || listeningOpen || pictureOpen || sentenceWallOpen || photoTaskOpen || readingOpen || writingProcessOpen,
      settingsOpen,
      editorOpen || fileTransferOpen,
    )
  }, [closeConfirmOpen, controlsOpen, editorOpen, endClassConfirmOpen, fileTransferOpen, listeningOpen, photoTaskOpen, pictureOpen, readingOpen, quizComposer, selectionMode, sentenceWallOpen, session?.id, wallProjected, settingsOpen, textDispatchOpen, writingProcessOpen])

  useEffect(() => {
    if (!isSupabaseConfigured || !sessionId) return
    const supabase = requireSupabase()
    const channel = supabase
      .channel(`presenter:${sessionId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sessions', filter: `id=eq.${sessionId}` }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'participants', filter: `session_id=eq.${sessionId}` }, applyParticipantChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'questions', filter: `session_id=eq.${sessionId}` }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'answers', filter: `session_id=eq.${sessionId}` }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'board_posts', filter: `session_id=eq.${sessionId}` }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'screenshots', filter: `session_id=eq.${sessionId}` }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'exit_tickets', filter: `session_id=eq.${sessionId}` }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'session_events', filter: `session_id=eq.${sessionId}` }, (payload) => {
        const event = payload.new as SessionEvent
        if (event.event_type === 'buzzer') {
          setBuzzerEvent(event)
          setLotteryEvent(null)
        } else if (event.event_type === 'lottery') {
          setLotteryEvent(event)
          setBuzzerEvent(null)
        }
      })
      .subscribe(status => { if (status === 'SUBSCRIBED') scheduleReload() })
    return () => {
      supabase.removeChannel(channel)
    }
  }, [applyParticipantChange, loadAll, scheduleReload, sessionId])

  // Reconnection and one low-frequency correction recover missed events. A
  // confirmed dispatch itself updates immediately and never waits for this timer.
  useEffect(() => {
    if (!isSupabaseConfigured || !sessionId) return
    const refresh = () => { if (document.visibilityState !== 'hidden') scheduleReload() }
    const timer = window.setInterval(refresh, 30_000)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [scheduleReload, sessionId])

  useEffect(() => {
    if (!isSupabaseConfigured || !sessionId) return
    const supabase = requireSupabase()
    const channel = supabase.channel(`captions:${sessionId}`).subscribe()
    captionChannelRef.current = channel
    return () => {
      captionChannelRef.current = null
      supabase.removeChannel(channel)
    }
  }, [sessionId])

  const refreshMicrophones = useCallback(async () => {
    setSettingsError('')
    try {
      const permissionStream = await navigator.mediaDevices.getUserMedia({ audio: true })
      permissionStream.getTracks().forEach((track) => track.stop())
      const devices = (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === 'audioinput')
      setMicrophones(devices)
      if (selectedMicrophoneId && !devices.some((device) => device.deviceId === selectedMicrophoneId)) {
        setSelectedMicrophoneId('')
        localStorage.removeItem('lingoact:caption-microphone')
      }
    } catch (error) {
      setSettingsError(microphoneErrorMessage(error, t))
    }
  }, [selectedMicrophoneId, t])

  useEffect(() => {
    if (!settingsOpen) return
    const handleDeviceChange = () => void refreshMicrophones()
    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange)
    return () => navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange)
  }, [refreshMicrophones, settingsOpen])

  function openPresenterSettings() {
    setSettingsError('')
    setSettingsOpen(true)
    void refreshMicrophones()
  }

  useEffect(() => {
    if (!lotteryEvent || lotteryEvent.payload.finalized !== false) return
    const timer = window.setTimeout(() => {
      void finalizeLottery(sessionId, lotteryEvent.id, lotteryEvent.payload.winner_id, t)
        .then(setLotteryEvent)
        .catch((error) => setAnalysisError(error instanceof Error ? error.message : t('lotteryStopFailed')))
    }, lotteryEvent.payload.duration_ms)
    return () => window.clearTimeout(timer)
  }, [lotteryEvent, sessionId, t])

  async function updateSession(values: Partial<Session>) {
    if (!session) return
    const presenterToken = getPresenterToken(session.id)
    if (!presenterToken) {
      setAnalysisError(t('noRightsRejoin'))
      return
    }
    setBusy(true)
    try {
      const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
        body: {
          action: 'update_session',
          sessionId: session.id,
          presenterToken,
          danmakuEnabled: values.danmaku_enabled,
          anonymousEnabled: values.anonymous_enabled,
          sentenceWallEnabled: values.sentence_wall_enabled,
          recordingEnabled: values.recording_enabled,
          captionsEnabled: values.captions_enabled,
          captionStatus: values.caption_status,
        },
      })
      if (error) throw error
      if (!data?.session) throw new Error(data?.message || t('sessionUpdateFailed'))
      setSession(data.session as Session)
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : t('sessionUpdateFailed'))
    } finally {
      setBusy(false)
    }
  }

  const stopCourseRecording = useCallback(async (persistState = true, waitForWrites = true) => {
    captionRunIdRef.current += 1
    for (const timer of captionRetryTimersRef.current) window.clearTimeout(timer)
    captionRetryTimersRef.current = []
    for (const broadcaster of interpretationBroadcastersRef.current) broadcaster.close()
    interpretationBroadcastersRef.current = []
    for (const connection of captionConnectionsRef.current) connection.close()
    captionConnectionsRef.current = []
    for (const track of captionStreamRef.current?.getTracks() || []) track.stop()
    captionStreamRef.current = null
    const pendingWrites = captionWriteQueueRef.current
    captionWriteQueueRef.current = Promise.resolve()
    if (waitForWrites) await pendingWrites.catch(() => {})
    clearCaptionDisplayTimers()
    setLiveCaptions({})
    setCaptionError('')
    await captionChannelRef.current?.send({ type: 'broadcast', event: 'caption', payload: { cleared: true } })

    if (persistState) {
      const presenterToken = getPresenterToken(sessionId)
      if (presenterToken) {
        await requireSupabase().functions.invoke('presenter-action', {
          body: { action: 'update_session', sessionId, presenterToken, recordingEnabled: false, captionsEnabled: false, captionStatus: 'idle' },
        })
        await loadAll()
      }
    }
  }, [clearCaptionDisplayTimers, loadAll, sessionId])

  async function startCourseRecording(targetSession: Session | null = session, microphoneId = selectedMicrophoneId) {
    if (!targetSession || captionConnectionsRef.current.length) return
    const presenterToken = getPresenterToken(targetSession.id)
    if (!presenterToken) {
      setAnalysisError(t('noRightsRejoin'))
      return
    }
    const interpretationAudioContext = targetSession.interpretation_audio_enabled
      ? prepareInterpretationAudioContext()
      : null

    setBusy(true)
    setAnalysisError('')
    setCaptionError('')
    setLiveCaptions({})
    const runId = ++captionRunIdRef.current
    let reconnectScheduled = false
    try {
      await captionChannelRef.current?.send({ type: 'broadcast', event: 'caption', payload: { cleared: true } })
      const { error: startingError } = await requireSupabase().functions.invoke('presenter-action', {
        body: { action: 'update_session', sessionId, presenterToken, recordingEnabled: true, captionStatus: 'starting' },
      })
      if (startingError) throw startingError
      const audioConstraints: MediaTrackConstraints = {
        ...(microphoneId ? { deviceId: { exact: microphoneId } } : {}),
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      }
      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints })
      } catch (error) {
        if (!microphoneId || !(error instanceof DOMException) || !['NotFoundError', 'OverconstrainedError'].includes(error.name)) throw error
        setSelectedMicrophoneId('')
        localStorage.removeItem('lingoact:caption-microphone')
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        })
      }
      captionStreamRef.current = stream
      // Choosing 原始語言 is choosing not to be rewritten: the conversion also
      // swaps mainland vocabulary for Taiwanese (視頻 for 影片, 軟件 for 軟體),
      // which is wrong when the words themselves are what the lesson is about.
      const normalizeCaptionText = await createCaptionTextNormalizer(
        targetSession.level_framework !== 'hsk'
        && targetSession.system_language !== 'zh-CN'
        && targetSession.caption_display_language !== SOURCE_CAPTION_LANGUAGE
        && (targetSession.caption_source_language === 'zh-tw'
          || targetSession.caption_display_language === 'zh-tw'
          || targetSession.interpretation_languages.includes('zh-tw')),
      )

      const persistCaption = async (language: string, text: string) => {
        const segmentId = crypto.randomUUID()
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const { error } = await requireSupabase().functions.invoke('presenter-action', {
              body: {
                action: 'append_caption',
                sessionId,
                presenterToken,
                segmentId,
                language,
                sourceLanguage: targetSession.caption_source_language,
                text,
              },
              timeout: 12_000,
            })
            if (error) throw error
            return
          } catch (error) {
            if (attempt === 0) {
              await new Promise((resolve) => window.setTimeout(resolve, 500))
              continue
            }
            console.error('Unable to persist caption segment', error)
            logDiagnostic('caption_persist_failed', {
              sessionId,
              language,
              message: await edgeFunctionErrorMessage(error, t('captionSaveFailed')),
            })
            setCaptionError(t('captionSavePartial'))
          }
        }
      }
      const onCaption = ({ language, text, final }: { language: string; text: string; final: boolean }) => {
        const normalizedText = normalizeCaptionText(language, text)
        publishLiveCaption(language, normalizedText, final)
        if (final) {
          captionWriteQueueRef.current = captionWriteQueueRef.current
            .catch(() => {})
            .then(() => persistCaption(language, normalizedText))
        }
      }
      const onError = (message: string) => {
        logDiagnostic('caption_service_error', { sessionId, message })
        setCaptionError(message)
        void requireSupabase().functions.invoke('presenter-action', {
          body: { action: 'update_session', sessionId, presenterToken, captionStatus: 'error' },
          timeout: 12_000,
        })
      }
      const onDisconnected = (message: string) => {
        if (reconnectScheduled || captionRunIdRef.current !== runId) return
        reconnectScheduled = true
        logDiagnostic('caption_transport_disconnected', { sessionId, message })
        setCaptionError(t('captionReconnecting'))
        const timer = window.setTimeout(() => {
          captionRetryTimersRef.current = captionRetryTimersRef.current.filter((item) => item !== timer)
          if (captionRunIdRef.current !== runId) return
          void (async () => {
            await stopCourseRecording(false, false)
            await startCourseRecording(targetSession, microphoneId)
          })().catch((error: unknown) => {
            const reconnectMessage = error instanceof Error ? error.message : t('captionReconnectFailed')
            logDiagnostic('caption_reconnect_failed', { sessionId, message: reconnectMessage })
            setCaptionError(reconnectMessage)
          })
        }, 2_500)
        captionRetryTimersRef.current.push(timer)
      }

      const useGemini = !targetSession.interpretation_audio_enabled
      const openCaptionConnection = useGemini ? createGeminiCaptionConnection : createRealtimeCaptionConnection

      const targets = [...new Set([
        // "原始語言" means the transcript itself, so there is nothing to translate.
        ...(targetSession.caption_display_language !== SOURCE_CAPTION_LANGUAGE
          && targetSession.caption_display_language !== targetSession.caption_source_language
          ? [targetSession.caption_display_language]
          : []),
        ...(targetSession.interpretation_enabled ? targetSession.interpretation_languages : []),
      ])].filter((language) => language !== targetSession.caption_source_language)
      const transcriptionConnection = await openCaptionConnection({
          sessionId,
          presenterToken,
          mode: 'transcription',
          language: targetSession.caption_source_language,
          sourceLanguage: targetSession.caption_source_language,
          raw: targetSession.caption_display_language === SOURCE_CAPTION_LANGUAGE,
          stream,
          onCaption,
          onError,
          onDisconnected,
          t,
        })
      captionConnectionsRef.current = [transcriptionConnection]
      const connectTranslation = async (language: string, retryCount = 0): Promise<void> => {
        if (captionRunIdRef.current !== runId) return
        let translationConnection: { close: () => void } | null = null
        let retryScheduled = false
        try {
          translationConnection = await openCaptionConnection({
            sessionId,
            presenterToken,
            mode: 'translation',
            language,
            sourceLanguage: targetSession.caption_source_language,
            stream,
            onTranslatedAudio: targetSession.interpretation_audio_enabled && targetSession.interpretation_languages.includes(language)
              ? (translatedStream) => {
                  const audioContext = interpretationAudioContext || prepareInterpretationAudioContext()
                  void createInterpretationAudioBroadcaster(sessionId, language, translatedStream, audioContext, (message) => {
                    setCaptionError(t('interpretationAudioError', { lang: language.toUpperCase(), message }))
                  }, t)
                    .then((broadcaster) => interpretationBroadcastersRef.current.push(broadcaster))
                    .catch((error: unknown) => setCaptionError(error instanceof Error ? error.message : t('interpretationStartFailed')))
                }
              : undefined,
            onCaption,
            onDisconnected,
            onError: (message) => {
              const retryDelay = realtimeRetryDelay(message)
              if (!retryScheduled && retryDelay !== null && retryCount < 2 && captionRunIdRef.current === runId) {
                retryScheduled = true
                setCaptionError(t('interpretationBusy', { lang: language.toUpperCase() }))
                const timer = window.setTimeout(() => {
                  captionRetryTimersRef.current = captionRetryTimersRef.current.filter((item) => item !== timer)
                  translationConnection?.close()
                  if (translationConnection) {
                    captionConnectionsRef.current = captionConnectionsRef.current.filter((item) => item !== translationConnection)
                  }
                  void connectTranslation(language, retryCount + 1)
                }, retryDelay)
                captionRetryTimersRef.current.push(timer)
                return
              }
              setCaptionError(t('interpretationError', { lang: language.toUpperCase(), message: readableRealtimeError(message, t) }))
            },
            t,
          })
          if (captionRunIdRef.current !== runId) {
            translationConnection.close()
            return
          }
          captionConnectionsRef.current.push(translationConnection)
        } catch (error) {
          const message = error instanceof Error ? error.message : t('interpretationConnectFailed')
          const retryDelay = realtimeRetryDelay(message)
          if (retryDelay !== null && retryCount < 2 && captionRunIdRef.current === runId) {
            setCaptionError(t('interpretationBusy', { lang: language.toUpperCase() }))
            const timer = window.setTimeout(() => {
              captionRetryTimersRef.current = captionRetryTimersRef.current.filter((item) => item !== timer)
              void connectTranslation(language, retryCount + 1)
            }, retryDelay)
            captionRetryTimersRef.current.push(timer)
            return
          }
          setCaptionError(t('interpretationError', { lang: language.toUpperCase(), message: readableRealtimeError(message, t) }))
        }
      }
      for (const language of targets) await connectTranslation(language)
      const { error: liveError } = await requireSupabase().functions.invoke('presenter-action', {
        body: { action: 'update_session', sessionId, presenterToken, captionStatus: 'live' },
      })
      if (liveError) throw liveError
      await loadAll()
    } catch (error) {
      await stopCourseRecording(false)
      await requireSupabase().functions.invoke('presenter-action', {
        body: { action: 'update_session', sessionId, presenterToken, recordingEnabled: false, captionsEnabled: false, captionStatus: 'error' },
      })
      const message = microphoneErrorMessage(error, t)
      setCaptionError(message || t('recordingStartFailed'))
      await loadAll()
    } finally {
      setBusy(false)
    }
  }

  async function toggleCourseRecording() {
    if (captionConnectionsRef.current.length) await stopCourseRecording()
    else await startCourseRecording()
  }

  async function toggleCaptionVisibility() {
    if (!session?.recording_enabled) return
    await updateSession({ captions_enabled: !session.captions_enabled })
  }

  async function savePresenterSettings(settings: PresenterCaptionSettings, microphoneId: string, teaching: { teachingLanguage: string; guidanceLanguage: string; levelFramework: string; levelCode: string; readingAnnotation: string }) {
    if (!session) return
    const presenterToken = getPresenterToken(session.id)
    if (!presenterToken) {
      setSettingsError(t('noTeacherRightsRejoin'))
      return
    }
    if (settings.interpretationAudioEnabled) prepareInterpretationAudioContext()

    setSettingsBusy(true)
    setSettingsError('')
    const captionsWereActive = captionConnectionsRef.current.length > 0
    const captionsWereVisible = session.captions_enabled
    try {
      if (captionsWereActive) await stopCourseRecording()
      const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
        body: {
          action: 'update_session',
          sessionId,
          presenterToken,
          teachingLanguage: teaching.teachingLanguage,
          guidanceLanguage: teaching.teachingLanguage === 'guoyu' ? 'zh-TW' : teaching.guidanceLanguage,
          levelFramework: teaching.levelFramework,
          levelCode: teaching.levelCode || null,
          readingAnnotation: teaching.readingAnnotation,
          captionSourceLanguage: settings.sourceLanguage,
          captionDisplayLanguage: settings.displayLanguage,
          captionFontSize: settings.fontSize,
          captionFontBold: settings.fontBold,
          captionPosition: settings.position,
          interpretationAudioEnabled: settings.interpretationAudioEnabled,
          interpretationLanguages: settings.interpretationLanguages,
        },
      })
      if (error) throw error
      if (!data?.session) throw new Error(data?.message || t('captionSettingsSaveFailed'))
      const nextSession = data.session as Session
      setSession(nextSession)
      setSelectedMicrophoneId(microphoneId)
      if (microphoneId) localStorage.setItem('lingoact:caption-microphone', microphoneId)
      else localStorage.removeItem('lingoact:caption-microphone')
      setSettingsOpen(false)
      if (captionsWereActive) {
        await startCourseRecording(nextSession, microphoneId)
        if (captionsWereVisible) {
          await requireSupabase().functions.invoke('presenter-action', {
            body: { action: 'update_session', sessionId, presenterToken, captionsEnabled: true },
          })
          await loadAll()
        }
      } else await loadAll()
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : t('captionSettingsSaveFailed'))
    } finally {
      setSettingsBusy(false)
    }
  }

  useEffect(() => () => {
    clearCaptionDisplayTimers()
    for (const broadcaster of interpretationBroadcastersRef.current) broadcaster.close()
    for (const connection of captionConnectionsRef.current) connection.close()
    for (const track of captionStreamRef.current?.getTracks() || []) track.stop()
    void interpretationAudioContextRef.current?.close()
  }, [clearCaptionDisplayTimers])

  async function uploadQuestionScreenshot(file: File | null, draft: QuestionDraft) {
    const { type, options, allowMultiple, promptText, quizSettings, maxPins } = draft
    const { boardFormats, boardMaxPosts, boardSelfPaced } = draft
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) throw new Error(t('noRightsRejoin'))
    setBusy(true)
    try {
      const supabase = requireSupabase()
      const choiceSource = draft.inferOptions && file ? await fileDataUrl(file) : undefined
      // The crop can be an AI source even when the class never sees it.
      if (file && type === 'custom_quiz' && (draft.interaction || draft.sendScreenshot === false)) {
        const image = await fileDataUrl(file)
        const body = draft.interaction ? {
          action: 'interaction_dispatch', targetParticipantIds: draft.targetParticipantIds, sessionId, presenterToken, image, direction: promptText, useOriginalPrompt: draft.useOriginalPrompt, ...draft.interaction,
        } : {
          action: 'create_custom_quiz',
          targetParticipantIds: draft.targetParticipantIds,
          sessionId,
          presenterToken,
          sourceImage: image,
          direction: quizSettings?.direction || promptText,
          requestedCount: quizSettings?.requestedCount ?? null,
          requestedType: quizSettings?.requestedType || 'random',
          coaching: quizSettings?.coaching === true,
          answerSeconds: draft.answerSeconds,
        }
        const { data, error } = await supabase.functions.invoke('presenter-action', { body })
        if (error) throw new Error(await edgeFunctionErrorMessage(error, t('captureSendFailed')))
        if (!data?.question) throw new Error(data?.message || t('questionCreateFailed'))
        showDispatchedQuestion(data.question as Question)
        return
      }
      if (!file || draft.sendScreenshot === false) {
        const { data, error } = await supabase.functions.invoke('presenter-action', {
          body: {
            action: 'create_question', targetParticipantIds: draft.targetParticipantIds,
            sessionId,
            presenterToken,
            questionType: type,
            choiceSource,
            options,
            allowMultiple,
            promptText,
            useOriginalPrompt: draft.useOriginalPrompt,
            gradeWrittenAnswer: draft.gradeWrittenAnswer,
            audioAiGrading: draft.audioAiGrading,
            promptSuffix: draft.promptSuffix,
            prepareSeconds: draft.prepareSeconds,
            answerSeconds: draft.answerSeconds,
            maxPins,
            boardFormats,
            boardMaxPosts,
            boardSelfPaced,
          },
        })
        if (error) throw new Error(await edgeFunctionErrorMessage(error, t('captureSendFailed')))
        if (!data?.question) throw new Error(data?.message || t('questionCreateFailed'))
        showDispatchedQuestion(data.question as Question)
        return
      }
      const { data: prepared, error: prepareError } = await supabase.functions.invoke('presenter-action', {
        body: {
          action: 'prepare_screenshot_upload',
          sessionId,
          presenterToken,
          fileName: file.name,
        },
      })
      if (prepareError) throw new Error(await edgeFunctionErrorMessage(prepareError, t('shotUploadPrepareFailed')))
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
        body: type === 'custom_quiz' ? {
          action: 'create_custom_quiz',
          targetParticipantIds: draft.targetParticipantIds,
          sessionId,
          presenterToken,
          screenshotId: prepared.screenshotId,
          storagePath: prepared.storagePath,
          direction: quizSettings?.direction || promptText,
          requestedCount: quizSettings?.requestedCount ?? null,
          requestedType: quizSettings?.requestedType || 'random',
          coaching: quizSettings?.coaching === true,
          answerSeconds: draft.answerSeconds,
        } : {
          action: 'create_question', targetParticipantIds: draft.targetParticipantIds,
          sessionId,
          presenterToken,
          screenshotId: prepared.screenshotId,
          storagePath: prepared.storagePath,
          questionType: type,
          choiceSource,
          options,
          allowMultiple,
          promptText,
          useOriginalPrompt: draft.useOriginalPrompt,
          gradeWrittenAnswer: draft.gradeWrittenAnswer,
          audioAiGrading: draft.audioAiGrading,
          promptSuffix: draft.promptSuffix,
          prepareSeconds: draft.prepareSeconds,
          answerSeconds: draft.answerSeconds,
          maxPins, liveHotspot: type === 'hotspot',
          boardFormats,
          boardMaxPosts,
          boardSelfPaced,
        },
      })
      if (error) throw new Error(await edgeFunctionErrorMessage(error, t('captureSendFailed')))
      if (!data?.question) throw new Error(data?.message || t('questionCreateFailed'))
      showDispatchedQuestion(data.question as Question)
    } finally {
      setBusy(false)
    }
  }

  function dataUrlToFile(dataUrl: string, filename: string) {
    const [meta, base64] = dataUrl.split(',')
    const mime = meta.match(/data:(.*);base64/)?.[1] || 'image/png'
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)

    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }

    return new File([bytes], filename, { type: mime })
  }

  async function captureWindowsScreen(
    preset: QuizRequestedType | null = null,
    target: 'question' | 'listening' | 'picture' | 'reading' | 'quiz' = 'question',
    initialDraft: Partial<QuestionDraft> | null = null,
  ) {
    if (!window.lingoActDesktop) return

    setCapturePreset(preset)
    setCaptureInitialDraft(initialDraft)
    setCaptureTarget(target)
    setControlsOpen(false)
    setCapturePreviewUrl(null)
    setCaptureFile(null)
    setAnalysisError('')
    setSelectionRect(null)
    selectionStartRef.current = null
    selectionRectRef.current = null
    activeSelectionPointerId.current = null
    setSelectionMode(true)
    try {
      const source = await window.lingoActDesktop.startCaptureSelection()
      setCaptureSource(source)
    } catch {
      setSelectionMode(false)
      setCaptureSource(null)
      const message = classroomMessage(locale, 'screenCaptureUnavailable')
      if (target === 'quiz') setQuizCaptureError(message)
      else setAnalysisError(message)
      setControlsOpen(true)
    }
  }

  // 派題 without capturing anything. The editor is the same one the capture
  // path opens; only the backdrop is missing.
  function openBlankQuestion() {
    setPlannedActivity(null)
    setCapturePreset(null)
    setCaptureInitialDraft(null)
    setCaptureTarget('question')
    setCaptureFile(null)
    setCapturePreviewUrl(null)
    setAnalysisError('')
    setControlsOpen(false)
    setEditorOpen(true)
  }

  async function cropCapture(rect: { x: number; y: number; width: number; height: number }) {
    if (!captureSource) return

    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const content = await window.lingoActDesktop?.captureSelectionContentBounds()
    if (!content || !captureSource.displayBounds) throw new Error(t('captureSendFailed'))
    const image = new Image()
    image.src = captureSource.thumbnailDataUrl
    await image.decode()

    const crop = captureCrop(rect, viewport, content, captureSource.displayBounds, { width: image.naturalWidth, height: image.naturalHeight })
    const canvas = document.createElement('canvas')
    canvas.width = crop.width
    canvas.height = crop.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error(t('captureSendFailed'))
    context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height)

    const dataUrl = captureTarget === 'quiz' ? canvas.toDataURL('image/jpeg', 0.9) : canvas.toDataURL('image/png')
    const file = dataUrlToFile(dataUrl, `screen-selection-${Date.now()}.png`)
    setSelectionMode(false)
    setCaptureSource(null)
    setSelectionRect(null)
    selectionStartRef.current = null
    selectionRectRef.current = null
    activeSelectionPointerId.current = null
    if (captureTarget === 'quiz') {
      setQuizCapture(dataUrl)
      setQuizCaptureError('')
      setControlsOpen(true)
    } else if (captureTarget === 'listening') {
      setListeningCapture(file)
    } else if (captureTarget === 'reading') {
      setReadingCapture(file)
      setReadingOpen(true)
    } else if (captureTarget === 'picture') {
      setPictureCapture(file)
    } else {
      setCaptureFile(file)
      setCapturePreviewUrl(dataUrl)
      setEditorOpen(true)
    }
    await window.lingoActDesktop?.finishCaptureSelection(true)
  }

  function selectionRectangle(start: { x: number; y: number }, x: number, y: number) {
    return {
      x: Math.min(start.x, x),
      y: Math.min(start.y, y),
      width: Math.abs(x - start.x),
      height: Math.abs(y - start.y),
    }
  }

  function beginSelection(event: ReactPointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || activeSelectionPointerId.current !== null) return
    if (event.pointerType === 'mouse' && event.button !== 0) return

    event.preventDefault()
    activeSelectionPointerId.current = event.pointerId
    selectionStartRef.current = { x: event.clientX, y: event.clientY }
    const rect = { x: event.clientX, y: event.clientY, width: 0, height: 0 }
    selectionRectRef.current = rect
    setSelectionRect(rect)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function updateSelection(event: ReactPointerEvent<HTMLDivElement>) {
    const start = selectionStartRef.current
    if (activeSelectionPointerId.current !== event.pointerId || !start) return

    event.preventDefault()
    const rect = selectionRectangle(start, event.clientX, event.clientY)
    selectionRectRef.current = rect
    setSelectionRect(rect)
  }

  function cancelSelection() {
    activeSelectionPointerId.current = null
    selectionStartRef.current = null
    selectionRectRef.current = null
    setSelectionMode(false)
    setCaptureSource(null)
    setSelectionRect(null)
    if (captureTarget === 'quiz') setControlsOpen(true)
    window.lingoActDesktop?.finishCaptureSelection(captureTarget === 'quiz')
  }

  function finishSelection(event: ReactPointerEvent<HTMLDivElement>) {
    const start = selectionStartRef.current
    if (activeSelectionPointerId.current !== event.pointerId || !start) return

    event.preventDefault()
    const rect = selectionRectangle(start, event.clientX, event.clientY)
    activeSelectionPointerId.current = null
    selectionStartRef.current = null
    selectionRectRef.current = rect
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }

    if (rect.width < 16 || rect.height < 16) {
      cancelSelection()
      return
    }

    setSelectionRect(rect)
    void cropCapture(rect).catch((error: unknown) => {
      cancelSelection()
      const message = error instanceof Error ? error.message : t('captureSendFailed')
      if (captureTarget === 'quiz') setQuizCaptureError(message)
      else setAnalysisError(message)
      setControlsOpen(true)
    })
  }

  async function createScreenshotQuestion(draft: QuestionDraft) {
    setAnalysisError('')
    setCaptureInitialDraft(draft)
    setEditorOpen(false)
    if (draft.type === 'custom_quiz' && !draft.interaction && capturePreviewUrl
      && !['writing', 'flashcard'].includes(draft.quizSettings?.requestedType || '')) {
      openQuizComposer({ settings: { requestedCount: null, requestedType: 'random', direction: draft.promptText, coaching: false,
        ...draft.quizSettings, answerSeconds: draft.answerSeconds }, targets: draft.targetParticipantIds }, capturePreviewUrl)
      return
    }
    try {
      if (draft.targetParticipantIds) await callPresenter({ action: 'check_group_dispatch', sessionId, presenterToken: requirePresenterToken() }, groupText(locale, '請更新 Supabase 後再分組派送。'))
      await uploadQuestionScreenshot(captureFile, draft)
      setCaptureFile(null)
      setCapturePreviewUrl(null)
      setCaptureInitialDraft(null)
    } catch (error) {
      setAnalysisError(t('captureSendFailedWith', { message: error instanceof Error ? error.message : t('tryAgainLater') }))
      setEditorOpen(true)
    }
  }

  function cancelQuestionEditor() {
    setEditorOpen(false)
    setCaptureFile(null)
    setCapturePreviewUrl(null)
    setCaptureInitialDraft(null)
  }

  async function stopQuestion() {
    if (!session?.current_question_id) return
    const presenterToken = getPresenterCredential(sessionId)
    if (presenterToken === null) throw new Error(t('noRightsRejoin'))
    const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
      body: {
        action: 'stop_question',
        sessionId,
        presenterToken,
        questionId: session.current_question_id,
      },
    })
    if (error) throw error
    if (!data?.question) throw new Error(data?.message || t('stopFailed'))
    const stopped = data.question as Question
    setQuestion(stopped)
    setQuestions((current) => current.map((item) => item.id === stopped.id ? stopped : item))
    await loadAll()
  }

  async function resumeQuestion() {
    if (!session?.current_question_id) return
    const presenterToken = getPresenterCredential(sessionId)
    if (presenterToken === null) throw new Error(t('noRightsRejoin'))
    const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
      body: {
        action: 'resume_question',
        sessionId,
        presenterToken,
        questionId: session.current_question_id,
      },
    })
    if (error) throw error
    if (!data?.question) throw new Error(data?.message || t('resumeFailed'))
    const resumed = data.question as Question
    setQuestion(resumed)
    setQuestions((current) => current.map((item) => item.id === resumed.id ? resumed : item))
    await loadAll()
  }

  async function activateQuestion(questionId: string) {
    const presenterToken = getPresenterCredential(sessionId)
    if (presenterToken === null) throw new Error(t('noRightsRejoin'))
    const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
      body: { action: 'activate_question', sessionId, presenterToken, questionId },
    })
    if (error) throw new Error(await edgeFunctionErrorMessage(error, t('resumeFailed')))
    if (!data?.question) throw new Error(data?.message || t('resumeFailed'))
    const activated = data.question as Question
    showDispatchedQuestion(activated)
  }

  async function setCorrectAnswer(answer: string) {
    if (!question || question.status === 'active') return
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) throw new Error(t('noRightsRejoin'))
    const currentCorrectAnswers = question.correct_answers || []
    const correctAnswers = question.allow_multiple
      ? currentCorrectAnswers.includes(answer)
        ? currentCorrectAnswers.filter((option: string) => option !== answer)
        : [...currentCorrectAnswers, answer]
      : [answer]

    const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
      body: {
        action: 'grade_question',
        sessionId,
        presenterToken,
        questionId: question.id,
        correctAnswers,
      },
    })
    if (error) throw error
    if (!Array.isArray(data?.correctAnswers)) throw new Error(data?.message || t('answerSetFailed'))
    setQuestion({
      ...question,
      correct_answer: question.allow_multiple ? null : data.correctAnswers[0] || null,
      correct_answers: data.correctAnswers,
    })
  }

  async function gradePendingFiles(target: Question) {
    if (gradingFiles.current) return
    gradingFiles.current = true
    try {
      const unmarked = fileResponses.filter(item => item.question_id === target.id
        && ['pending', 'failed'].includes(item.analysis_status))
      const pending = target.wants_caption
        ? unmarked.filter(item => item.caption?.trim() || item.caption_audio_duration_ms || item.caption_audio_url)
        : [...new Map(unmarked.map(item => [item.participant_id, item])).values()]
      for (const [index, item] of pending.entries()) {
        setGradeProgress({ done: index, total: pending.length })
        try {
          await analyzeFileResponse(item.id, true)
        } catch {
          // The failure is recorded on the row itself; continue with the rest.
        }
      }
    } finally {
      gradingFiles.current = false
      setGradeProgress(null)
      await refreshFileResponses()
    }
  }

  async function analyzeQuestion() {
    if (!question) return
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) {
      setAnalysisError(t('oldSessionNoAi'))
      return
    }

    setAnalysisBusy(true)
    setAnalysisError('')
    try {
      if (question.type === 'file_upload' || question.type === 'drawing') await gradePendingFiles(question)
      const { data, error } = await requireSupabase().functions.invoke('analyze-question', {
        body: { sessionId, questionId: question.id, presenterToken },
      })
      if (error) {
        const response = (error as Error & { context?: Response }).context
        let responseMessage = ''
        if (response) {
          try {
            const payload = await response.clone().json() as { message?: unknown }
            if (typeof payload.message === 'string') responseMessage = payload.message.trim()
          } catch {
            // Use the SDK message when the response is not JSON.
          }
        }
        if (responseMessage) throw new Error(responseMessage)
        throw error
      }
      if (!data?.analysis) throw new Error(data?.message || t('noAnalysisReturned'))
      setAnalysis(data.analysis as QuestionAnalysis)
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : t('analysisFailed'))
    } finally {
      setAnalysisBusy(false)
      setGradeProgress(null)
    }
  }

  // 寫作教練 AI 批改, one student. The batch loop lives in the results panel so
  // it can show progress; this is the single unit of work it repeats.
  // 單字卡 標音, once per deck and only for the Chinese tracks. Runs when the
  // results first arrive rather than at dispatch, because the cards do not
  // exist until the AI has finished making them.
  const annotatingDeck = useRef('')
  useEffect(() => {
    const quiz = quizResults?.quiz
    const items = quizResults?.items || []
    if (!session || !question || quiz?.requested_type !== 'flashcard' || !items.length) return
    const mode = session.reading_annotation
    if (mode !== 'zhuyin' && mode !== 'pinyin' && mode !== 'furigana') return
    if (!resolveTrack(session.teaching_language).language.startsWith('zh') && session.teaching_language !== 'ja') return
    // Already done, or being done: a deck is annotated once.
    if (items.some((item) => item.option_readings?.length || item.prompt_reading)) return
    if (annotatingDeck.current === question.id) return
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) return
    annotatingDeck.current = question.id
    void annotateCardDeck({ sessionId, presenterToken, questionId: question.id, items, mode }, t)
      .then(() => loadAll())
      .catch((caught) => {
        // The deck still works; the cards just have no 注音 above them.
        setAnalysisError(caught instanceof Error ? t('cardAnnotateFailedWith', { message: caught.message }) : t('cardAnnotateFailed'))
      })
  }, [loadAll, question, quizResults, session, sessionId, t])

  async function editDeck(input: { removeItemId?: string; addCount?: number }) {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken || !question) throw new Error(t('noRightsRejoin'))
    await editQuizItems({ sessionId, presenterToken, questionId: question.id, ...input }, t)
    // A deck that changed needs its 標音 redone: a new card brings characters
    // the font subset was not cut for.
    annotatingDeck.current = ''
    // Adding cards means there is new work to answer. An older deck selected
    // from history becomes the current activity; otherwise the new cards would
    // exist only in the record while students stayed on a different deck.
    if (input.addCount && (question.id !== session?.current_question_id || question.status === 'stopped')) {
      await activateQuestion(question.id)
    } else {
      await loadAll()
    }
  }

  async function reviewWritingAttempt(attemptId: string, force: boolean) {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) throw new Error(t('noRightsRejoin'))
    const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
      body: { action: 'analyze_writing_attempt', sessionId, presenterToken, attemptId, force },
    })
    if (error) throw new Error(await edgeFunctionErrorMessage(error, t('markFailed')))
    if (!data?.answers) throw new Error(data?.message || t('markFailed'))
    await loadAll()
  }

  async function saveWritingReview(input: WritingReviewSaveInput) {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) throw new Error(t('noRightsRejoin'))
    const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
      body: { action: 'save_writing_review', sessionId, presenterToken, ...input },
    })
    if (error) throw new Error(await edgeFunctionErrorMessage(error, t('reviewSaveFailed')))
    if (!data?.attempt) throw new Error(data?.message || t('reviewSaveFailed'))
    await loadAll()
  }

  async function updateCustomQuizAnswer(itemId: string, acceptedAnswers: string[]) {
    if (!question || question.type !== 'custom_quiz') return
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) throw new Error(t('oldSessionNoAnswerEdit'))
    const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
      body: {
        action: 'update_custom_quiz_key',
        sessionId,
        presenterToken,
        questionId: question.id,
        itemId,
        acceptedAnswers,
      },
    })
    if (error) throw new Error(await edgeFunctionErrorMessage(error, t('answerUpdateFailed')))
    if (!data?.success) throw new Error(data?.message || t('answerUpdateFailed'))
    await loadAll()
  }

  async function generateExitTicket(lessonGoal = '') {
    if (session?.exit_ticket_prompt) return
    const presenterToken = getPresenterCredential(sessionId)
    if (presenterToken === null) {
      setExitTicketError(t('oldSessionNoAi'))
      return
    }

    setBusy(true)
    setExitTicketError('')
    try {
      const { data, error } = await requireSupabase().functions.invoke('generate-exit-ticket', {
        body: { sessionId, presenterToken, lessonGoal: lessonGoal.trim().slice(0, 200) },
      })
      if (error) throw new Error(await edgeFunctionErrorMessage(error, t('exitTicketFailed')))
      if (!data?.prompt) throw new Error(data?.message || t('noExitTicket'))
      const locale = presenterLocaleFor(session?.teaching_language, session?.system_language, session?.guidance_language)
      const fallbackNotice = locale === 'zh-TW' ? '已派送備用的退出票題目。'
        : locale === 'zh-CN' ? '已发送备用的退出票题目。'
          : locale === 'ja' ? '予備の振り返り問題を配信しました。' : 'A fallback exit-ticket question was sent.'
      setDispatchWarning(data.fallback ? fallbackNotice : '')
      await loadAll()
      navigateWorkspace('current')
      setControlsOpen(true)
    } catch (error) {
      setExitTicketError(error instanceof Error ? error.message : t('exitTicketFailed'))
    } finally {
      setBusy(false)
    }
  }

  // Every activity this app can start, started in one place.
  //
  // The menu calls it with nothing planned; 授課錦囊 calls it with the activity
  // a teacher saved. Two copies of this switch is exactly how the cheat sheet
  // drifted away from the app — it could open eight things while the menu grew
  // to thirteen — so there is one, and check-lesson-plan.mjs fails the build if
  // an activity is added to the library without a case here.
  const writingProcessRubric = guoyuWritingRubric(session?.teaching_language ?? null, session?.level_framework ?? null, session?.level_code ?? null)

  function openActivity(kind: PlannedActivityKind, planned: PlannedActivity | null = null, goal = '') {
    setPlannedActivity(planned)
    setPlannedPrompt(planned ? plannedDirection(planned.prompt, goal) : '')

    // A question the teacher writes over a capture: the prompt and the timings
    // travel with it, so a planned one arrives ready to send.
    const asQuestion = (type: QuestionType) => {
      const draft: QuestionDraft = {
        type,
        options: planned?.options?.filter((item) => item.trim()) || ['A', 'B', 'C', 'D'],
        allowMultiple: planned?.allowMultiple === true,
        promptText: planned?.prompt || '',
        prepareSeconds: planned?.prepareSeconds ?? null,
        answerSeconds: planned?.answerSeconds ?? null,
      }
      void captureWindowsScreen(null, 'question', draft)
    }

    // A generated set over a capture or a file. The teacher may have planned to
    // use a file instead, in which case the file panel carries the settings.
    const asQuiz = (preset: QuizRequestedType) => {
      const draft = planned
        ? plannedQuizDraft(planned, goal, preset)
        : ({ type: 'custom_quiz', options: [], allowMultiple: false, promptText: '', prepareSeconds: null, answerSeconds: null,
            quizSettings: { direction: '', requestedCount: null, requestedType: preset, coaching: false } } as QuestionDraft)
      if (planned?.source === 'file') {
        setPlannedFileQuizSettings(draft.quizSettings || null)
        setFileTransferOpen(true)
        void refreshSharedFiles()
        return
      }
      void captureWindowsScreen(draft.quizSettings?.requestedType || preset, 'question', draft)
    }

    switch (kind) {
      case 'customQuiz':
        openQuizComposer({ settings: planned ? { ...plannedQuizDraft(planned, goal, planned.quizType || 'random').quizSettings!, answerSeconds: planned.answerSeconds } : null })
        return
      case 'reading':
        setControlsOpen(false)
        setReadingCapture(null)
        if (window.lingoActDesktop) void captureWindowsScreen(null, 'reading')
        else setReadingOpen(true)
        return
      case 'listeningStudio': setListeningOpen(true); return
      case 'flashcards': asQuiz('flashcard'); return
      case 'writingCoach':
        if (!planned && writingProcessRubric) {
          setControlsOpen(false)
          setWritingProcessOpen(true)
        } else asQuiz('writing')
        return
      case 'ordering': asQuiz('ordering'); return
      case 'matching': asQuiz('matching'); return
      case 'pronunciation': asQuestion('pronunciation'); return
      case 'oralResponse': asQuestion('oral_response'); return
      case 'drawing': asQuestion('drawing'); return
      case 'pictureTalk':
        setPictureInitialMode(planned?.pictureMode || 'spoken')
        setPictureOpen(true)
        return
      case 'storyOrdering':
        setPictureInitialMode('ordering')
        setPictureOpen(true)
        return
      case 'sentenceWall': setSentenceWallOpen(true); return
      case 'photoTask': setPhotoTaskOpen(true); return
      case 'captureQuestion':
        if (planned?.questionType === 'custom_quiz') { asQuiz(planned.quizType || 'random'); return }
        if (planned) { asQuestion(planned.questionType || 'multiple_choice'); return }
        if (window.lingoActDesktop) void captureWindowsScreen()
        else openBlankQuestion()
        return
      case 'textDispatch':
        setTextDispatchError('')
        setTextDispatchDraft(planned?.prompt || '')
        setTextDispatchOpen(true)
        return
      case 'wordCloud': void openWordCloud(); return
      case 'fileTransfer':
        setPlannedFileQuizSettings(null)
        setFileTransferOpen(true)
        void refreshSharedFiles()
        return
      case 'exitTicket': void generateExitTicket(goal); return
    }
  }

  async function openWordCloud() {
    if (window.lingoActDesktop) {
      await window.lingoActDesktop.openWordCloud(sessionId)
      return
    }
    const cloudUrl = `${window.location.origin}${window.location.pathname}#/word-cloud/${sessionId}`
    window.open(cloudUrl, `lingoact-word-cloud-${sessionId}`, 'popup,width=1100,height=720')
  }

  // Clearing every raised hand at once, from the count in the panel. Lowering
  // them one at a time lives in the roster, beside the name being answered.
  async function lowerHands() {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) return
    await requireSupabase().functions.invoke('presenter-action', {
      body: { action: 'lower_hands', sessionId, presenterToken },
    })
  }

  async function drawLottery() {
    await runLottery(onlineParticipants.map((participant) => participant.id), t('noStudentsOnlineMsg'))
  }

  async function startBuzzer() {
    if (!onlineParticipants.length) {
      setAnalysisError(t('noStudentsOnlineMsg'))
      return
    }
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) {
      setAnalysisError(t('oldSessionNoControl'))
      return
    }

    setBusy(true)
    setAnalysisError('')
    try {
      const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
        body: {
          action: 'start_buzzer',
          sessionId,
          presenterToken,
          candidateIds: onlineParticipants.map((participant) => participant.id),
        },
      })
      if (error) throw error
      if (!data?.event) throw new Error(data?.message || t('buzzerNotStarted'))
      const nextEvent = data.event as BuzzerSessionEvent
      setLotteryEvent(null)
      setBuzzerEvent(nextEvent)
      await window.lingoActDesktop?.showLottery(nextEvent)
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : t('buzzerStartFailed'))
    } finally {
      setBusy(false)
    }
  }

  // Calling off a round nobody buzzed on, from the button in the middle of
  // the overlay's top edge.
  async function cancelBuzzer() {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) throw new Error(t('noControlRights'))
    const { error } = await requireSupabase().functions.invoke('presenter-action', {
      body: { action: 'cancel_buzzer', sessionId, presenterToken },
    })
    if (error) throw error
    setBuzzerEvent(null)
  }

  async function activateBuzzer(eventId: string) {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) throw new Error(t('noControlRights'))

    const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
      body: { action: 'activate_buzzer', sessionId, presenterToken, eventId },
    })
    if (error) throw error
    if (!data?.event) throw new Error(data?.message || t('buzzerNotStarted'))
    const nextEvent = data.event as BuzzerSessionEvent
    setBuzzerEvent(nextEvent)
    await window.lingoActDesktop?.showLottery(nextEvent)
  }

  async function drawUnanswered(questionId: string) {
    if (!onlineParticipants.length) {
      setAnalysisError(t('noStudentsOnlineMsg'))
      return
    }

    setBusy(true)
    setAnalysisError('')
    try {
      const { data, error } = await requireSupabase()
        .from('answers')
        .select('participant_id')
        .eq('session_id', sessionId)
        .eq('question_id', questionId)
      if (error) throw error

      const answeredParticipantIds = new Set((data || []).map((answer) => answer.participant_id))
      const unansweredIds = onlineParticipants
        .filter((participant) => !answeredParticipantIds.has(participant.id))
        .map((participant) => participant.id)

      if (!unansweredIds.length) {
        setAnalysisError(t('everyoneAnswered'))
        return
      }
      await invokeLottery(unansweredIds)
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : t('drawUnansweredFailed'))
    } finally {
      setBusy(false)
    }
  }

  async function runLottery(candidateIds: string[], emptyMessage: string) {
    if (!candidateIds.length) {
      setAnalysisError(emptyMessage)
      return
    }

    setBusy(true)
    setAnalysisError('')
    try {
      await invokeLottery(candidateIds)
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : t('lotteryFailed'))
    } finally {
      setBusy(false)
    }
  }

  async function invokeLottery(candidateIds: string[]) {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) {
      throw new Error(t('oldSessionNoControl'))
    }

    const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
      body: { action: 'draw_lottery', sessionId, presenterToken, candidateIds },
    })
    if (error) throw error
    if (!data?.event) throw new Error(data?.message || t('lotteryNoResult'))
    const nextEvent = data.event as LotterySessionEvent
    setLotteryEvent(nextEvent)
    await window.lingoActDesktop?.showLottery(nextEvent)
  }

  async function selectLotteryCandidate(winnerId: string) {
    if (!lotteryEvent) return
    try {
      setLotteryEvent(await finalizeLottery(sessionId, lotteryEvent.id, winnerId, t))
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : t('lotteryStopFailed'))
      throw error
    }
  }



  // One fetch feeds both places uploads are shown; each takes the question it
  // is actually displaying rather than assuming they are the same one.
  const questionFileResponses = useMemo(
    () => question ? fileResponses.filter((item) => item.question_id === question.id) : [],
    [fileResponses, question],
  )
  const collectFileResponses = useMemo(
    () => collectQuestion ? fileResponses.filter((item) => item.question_id === collectQuestion.id) : [],
    [collectQuestion, fileResponses],
  )

  // Keep the collection tab pointing at the newest file_upload question so reopening
  // the modal (or reloading the page mid-class) shows what is currently being collected.
  useEffect(() => {
    const latest = questions.filter((item) => item.type === 'file_upload').at(-1) || null
    setCollectQuestion((current) => current?.id === latest?.id ? current : latest)
  }, [questions])

  function requirePresenterToken() {
    const presenterToken = getPresenterCredential(sessionId)
    if (presenterToken === null) throw new Error(t('oldSessionNoControl'))
    return presenterToken
  }

  async function callPresenter(body: Record<string, unknown>, fallback: string) {
    const { data, error } = await requireSupabase().functions.invoke('presenter-action', { body })
    if (error) throw new Error(await edgeFunctionErrorMessage(error, fallback))
    return data as Record<string, unknown>
  }

  const refreshSharedFiles = useCallback(async () => {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) return
    const { data } = await requireSupabase().functions.invoke('presenter-action', {
      body: { action: 'list_shared_files', sessionId, presenterToken },
    })
    setSharedFiles((data?.files || []) as SharedFile[])
  }, [sessionId])

  function openQuizComposer(options: NonNullable<typeof quizComposer> = {}, image: string | null = null) {
    setQuizCapture(image)
    setQuizCaptureError('')
    setQuizComposer(options)
    setControlsOpen(true)
    void refreshSharedFiles()
  }

  async function previewQuiz(input: CustomQuizSettings & { sharedFileId?: string; sourceImage?: string; quizSourceText?: string }) {
    const result = await callPresenter({ action: 'preview_custom_quiz', sessionId, presenterToken: requirePresenterToken(), ...input }, t('quizCreateFailed'))
    if (!result.draft) throw new Error(t('quizCreateFailed'))
    return result.draft as QuizPreview
  }

  async function suggestOriginalExamAnswers(exam: OriginalExamPreview): Promise<QuizPreview> {
    const presenterToken = requirePresenterToken()
    const pending = exam.draft.items.flatMap((item, index) => {
      if (!originalExamNeedsAnswer(item)) return []
      const { number, originalNumber, group } = exam.layout.items[index]
      return [{ item, placement: { number, originalNumber, passage: group === null ? '' : exam.layout.groups[group].text.slice(0, 20000) } }]
    })
    const batches = []
    for (let start = 0; start < pending.length; start += 20) {
      const batch = pending.slice(start, start + 20)
      batches.push(callPresenter({ action: 'suggest_original_exam_answers', sessionId, presenterToken,
        fileId: exam.draft.sourceFileId, draft: { ...exam.draft, items: batch.map(entry => entry.item) },
        placements: batch.map(entry => entry.placement),
      }, t('quizCreateFailed')))
    }
    const results = await Promise.allSettled(batches)
    const suggestions = new Map<string, Pick<QuizPreviewItem, 'accepted_answers' | 'rubric'>>()
    for (const result of results) {
      if (result.status !== 'fulfilled' || !Array.isArray(result.value.answers)) continue
      for (const answer of result.value.answers) suggestions.set(answer.number, answer)
    }
    return { ...exam.draft, items: exam.draft.items.map((item, index) => {
      const answer = suggestions.get(exam.layout.items[index].number)
      return originalExamNeedsAnswer(item) && answer ? {
        ...item, accepted_answers: answer.accepted_answers, rubric: answer.rubric, checkKey: false, aiAnswered: true,
      } : item
    }) }
  }

  async function publishQuiz(draft: QuizPreview, answerSeconds: number | null, targetParticipantIds?: string[], material?: QuizPublishMaterial) {
    const presenterToken = requirePresenterToken()
    if (material && 'originalExam' in material) {
      const pages = []
      for (const page of material.originalExam.pages) {
        const prepared = await callPresenter({
          action: 'prepare_original_exam_page', sessionId, presenterToken, draftId: draft.id, page: page.number,
        }, t('fileUploadPrepareFailed'))
        const { storagePath, uploadToken } = prepared
        if (typeof storagePath !== 'string') throw new Error(t('fileUploadPrepareFailed'))
        if (typeof uploadToken === 'string') {
          const file = dataUrlToFile(page.image, `exam-page-${page.number}.jpg`)
          const { error } = await requireSupabase().storage.from('lingoact-screenshots')
            .uploadToSignedUrl(storagePath, uploadToken, file, { contentType: 'image/jpeg' })
          if (error) throw error
        }
        pages.push({ ...page, image: storagePath })
      }
      const result = await callPresenter({
        action: 'publish_original_exam', sessionId, presenterToken, draft, answerSeconds, targetParticipantIds,
        originalExam: { ...material.originalExam, pages }, collectOnly: material.collectOnly, automaticPoints: true,
      }, t('quizCreateFailed'))
      if (!result.question) throw new Error(t('questionCreateFailed'))
      setQuizComposer(null)
      showDispatchedQuestion(result.question as Question)
      return
    }
    const result = await callPresenter({
      action: material ? 'publish_custom_quiz_with_material' : 'publish_custom_quiz',
      sessionId, presenterToken, draft, answerSeconds, targetParticipantIds, ...material,
    }, t('quizCreateFailed'))
    if (!result.question) throw new Error(t('questionCreateFailed'))
    setQuizComposer(null)
    showDispatchedQuestion(result.question as Question)
  }

  async function loadOriginalExam(fileId: string) {
    const result = await callPresenter({
      action: 'get_original_exam_pdf', sessionId, fileId, presenterToken: requirePresenterToken(),
    }, t('quizCreateFailed'))
    if (typeof result.url !== 'string') throw new Error(t('quizCreateFailed'))
    const response = await fetch(result.url)
    if (!response.ok) throw new Error(t('quizCreateFailed'))
    return response.arrayBuffer()
  }

  async function uploadTeacherFile(file: File): Promise<SharedFile> {
    const presenterToken = requirePresenterToken()
    const prepared = await callPresenter({
      action: 'prepare_shared_file_upload', sessionId, presenterToken,
      fileName: file.name, fileSize: file.size, privateSource: true,
    }, t('fileUploadPrepareFailed'))
    if (prepared.bucket !== 'lingoact-teacher-files') throw new Error(handoffText(locale, 'backendUpdateNeeded'))
    const { error } = await requireSupabase().storage.from(prepared.bucket)
      .uploadToSignedUrl(prepared.storagePath as string, prepared.uploadToken as string, file, {
        contentType: file.type || 'application/octet-stream', upsert: false,
      })
    if (error) throw error
    const result = await callPresenter({
      action: 'submit_shared_file', sessionId, presenterToken, storagePath: prepared.storagePath,
      fileName: file.name, mimeType: file.type, fileSize: file.size, privateSource: true,
    }, t('uploadFailed'))
    if (!result.file) throw new Error(t('uploadFailed'))
    return result.file as SharedFile
  }

  async function shareFiles(files: File[]) {
    setBusy(true)
    try {
      for (const file of files) await uploadTeacherFile(file)
      await refreshSharedFiles()
    } finally {
      setBusy(false)
    }
  }

  async function setSharedFileDownload(fileId: string, downloadable: boolean) {
    const presenterToken = requirePresenterToken()
    await callPresenter({ action: 'set_shared_file_download', sessionId, presenterToken, fileId, downloadable }, t('uploadFailed'))
    await refreshSharedFiles()
  }

  async function deleteSharedFile(fileId: string) {
    const presenterToken = requirePresenterToken()
    setBusy(true)
    try {
      await callPresenter({ action: 'delete_shared_file', sessionId, presenterToken, fileId }, t('fileRemoveFailed'))
      await refreshSharedFiles()
    } finally {
      setBusy(false)
    }
  }

  // Every upload in the session, not just the question the modal happens to be
  // on: the result panel shows whichever upload question the presenter selected.
  const refreshFileResponses = useCallback(async () => {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) return
    const { data } = await requireSupabase().functions.invoke('presenter-action', {
      body: { action: 'get_file_responses', sessionId, presenterToken },
    })
    setRawFileResponses((data?.responses || []) as FileResponse[])
  }, [sessionId])

  useEffect(() => {
    if (question?.type !== 'file_upload' && question?.type !== 'drawing') return
    void refreshFileResponses()
    if (question.status !== 'active') return
    // Skipped while a mark is in flight: a reply issued before the mark landed
    // would put the row back to 「尚未批改」 for a beat.
    const timer = window.setInterval(() => {
      if (!markingRef.current) void refreshFileResponses()
    }, 10_000)
    return () => window.clearInterval(timer)
  }, [question?.id, question?.status, question?.type, refreshFileResponses])

  async function startFileCollect(promptText: string, useOriginalPrompt: boolean, targetParticipantIds?: string[]) {
    const presenterToken = requirePresenterToken()
    setBusy(true)
    try {
      if (targetParticipantIds) await callPresenter({ action: 'check_group_dispatch', sessionId, presenterToken }, groupText(locale, '請更新 Supabase 後再分組派送。'))
      const data = await callPresenter({
        action: 'create_file_request', sessionId, presenterToken, promptText, useOriginalPrompt, targetParticipantIds,
      }, t('collectStartFailed'))
      if (!data.question) throw new Error(t('questionCreateFailed'))
      setCollectQuestion(data.question as Question)
      setRawFileResponses([])
      showDispatchedQuestion(data.question as Question)
      setFileTransferOpen(false)
    } finally {
      setBusy(false)
    }
  }

  async function stopFileCollect() {
    const presenterToken = requirePresenterToken()
    if (!collectQuestion) return
    setBusy(true)
    try {
      await callPresenter({
        action: 'stop_question', sessionId, presenterToken, questionId: collectQuestion.id,
      }, t('collectStopFailed'))
      setCollectQuestion({ ...collectQuestion, status: 'stopped' })
      await refreshFileResponses()
      await loadAll()
    } finally {
      setBusy(false)
    }
  }

  // One press marks the student, not the file: the backend reads all the pages
  // they sent together and returns every row it touched.
  async function analyzeFileResponse(responseId: string, onlyPending = false) {
    const presenterToken = requirePresenterToken()
    setFileBusyId(responseId)
    markingRef.current = true
    try {
      const data = await callPresenter({
        action: 'analyze_file_response', sessionId, presenterToken, responseId, onlyPending,
      }, t('aiMarkFailed'))
      const updated = (data.responses as FileResponse[] | undefined)
        || (data.response ? [data.response as FileResponse] : [])
      if (updated.length) {
        const byId = new Map(updated.map((item) => [item.id, item]))
        setRawFileResponses((current) => current.map((item) => {
          const response = byId.get(item.id)
          return response ? { ...item, ...response } : item
        }))
      }
      return updated
    } finally {
      setFileBusyId('')
      markingRef.current = false
    }
  }
  async function openWall(promptText: string, answerSeconds: number | null, useOriginalPrompt: boolean) {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) {
      setSentenceWallError(t('noRightsRejoin'))
      return
    }
    setBusy(true)
    setSentenceWallError('')
    try {
      const { question: created, session: updated } = await openSentenceWall({
        sessionId, presenterToken, promptText, answerSeconds, useOriginalPrompt,
      }, t)
      if (updated) setSession(updated)
      showDispatchedQuestion(created)
      setWallComposition(null)
      setSentenceWallOpen(false)
    } catch (error) {
      setSentenceWallError(error instanceof Error ? error.message : t('wallOpenFailed'))
    } finally {
      setBusy(false)
    }
  }

  async function openPhotoTask(promptText: string, useOriginalPrompt: boolean) {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) {
      setPhotoTaskError(t('noRightsRejoin'))
      return
    }
    setBusy(true)
    setPhotoTaskError('')
    try {
      const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
        body: { action: 'open_photo_task', sessionId, presenterToken, promptText, useOriginalPrompt },
      })
      if (error) throw new Error(await edgeFunctionErrorMessage(error, t('photoTaskFailed')))
      if (!data?.question) throw new Error(data?.message || t('photoTaskFailed'))
      showDispatchedQuestion(data.question as Question)
      setPhotoTaskOpen(false)
    } catch (error) {
      setPhotoTaskError(error instanceof Error ? error.message : t('photoTaskFailed'))
    } finally {
      setBusy(false)
    }
  }

  async function composeWall() {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken || !question) throw new Error(t('noRightsRejoin'))
    setWallComposition(await composeSentenceWall({ sessionId, presenterToken, questionId: question.id }, t))
  }

  function dispatchWallComposition(composition: SentenceWallComposition) {
    setTextDispatchDraft(dispatchTextFor(composition, t))
    setTextDispatchError('')
    setTextDispatchOpen(true)
  }

  async function sendSharedContent(body: string, url: string) {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) {
      setTextDispatchError(t('oldSessionNoControl'))
      return
    }

    setBusy(true)
    setTextDispatchError('')
    try {
      const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
        body: { action: 'share_content', sessionId, presenterToken, body, url },
        timeout: 15_000,
      })
      if (error) throw new Error(await edgeFunctionErrorMessage(error, t('textDispatchFailed')))
      if (!data?.content) throw new Error(data?.message || t('textDispatchFailed'))
      setTextDispatchOpen(false)
    } catch (error) {
      const message = error instanceof Error ? error.message : t('textDispatchFailed')
      logDiagnostic('shared_content_failed', { sessionId, message })
      setTextDispatchError(message)
    } finally {
      setBusy(false)
    }
  }

  async function endClass() {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) {
      setAnalysisError(t('oldSessionNoAi'))
      return
    }

    setBusy(true)
    try {
      if (captionConnectionsRef.current.length) await stopCourseRecording()
      if (window.lingoActDesktop) {
        await window.lingoActDesktop.openSessionReport(sessionId, true)
      } else {
        window.location.hash = `/session-report/${sessionId}?generate=1`
      }
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : t('reportOpenFailed'))
      setBusy(false)
    }
  }

  async function confirmEndClass() {
    await endClass()
    setEndClassConfirmOpen(false)
  }

  async function closeSessionAndApp() {
    const presenterToken = getPresenterToken(sessionId)
    if (!presenterToken) {
      await window.lingoActDesktop?.close()
      return
    }

    setClosingSession(true)
    setAnalysisError('')
    try {
      await Promise.race([
        (async () => {
          if (captionConnectionsRef.current.length) await stopCourseRecording()
          await endManagedSession(sessionId, presenterToken, t)
        })(),
        new Promise<void>((resolve) => window.setTimeout(resolve, 4000)),
      ])
      await window.lingoActDesktop?.close()
    } catch (error) {
      logDiagnostic('close_backend_failed', { message: error instanceof Error ? error.message : 'End class failed' })
      await window.lingoActDesktop?.close()
    }
  }

  async function suspendSessionAndCloseApp() {
    setClosingSession(true)
    setAnalysisError('')
    try {
      if (captionConnectionsRef.current.length) {
        await Promise.race([stopCourseRecording(), new Promise<void>((resolve) => window.setTimeout(resolve, 4000))])
      }
      await window.lingoActDesktop?.close()
    } catch (error) {
      logDiagnostic('close_recording_failed', { message: error instanceof Error ? error.message : 'Recording stop failed' })
      await window.lingoActDesktop?.close()
    }
  }

  function selectQuestion(questionId: string) {
    setAnalysisError('')
    navigateWorkspace('history', questionId)
  }

  if (!session) {
    return (
      <main className="center-page">
        <SetupNotice />
        <p className="muted">{t('loadingPresenter')}</p>
      </main>
    )
  }

  const compactWorkspace = Boolean(window.lingoActDesktop && controlsOpen && !selectionMode)
  const waitingForQuiz = workspaceView === 'current' && question?.id === session.current_question_id
    && question?.type === 'custom_quiz' && !currentQuizResults?.quiz
  const resultsVisible = workspaceView === 'current'
    || (workspaceView === 'history' && selectedQuestionId !== session.current_question_id)
  const followUp = resultsVisible && question && (question.type !== 'custom_quiz' || currentQuizResults?.quiz) && <TeachingCyclePanel key={question.id} question={question} sessionId={sessionId}
    presenterToken={getPresenterToken(sessionId) || ''} participants={sortedByJoinedAt(participants)}
    active={session.status === 'active'} onDispatched={showDispatchedQuestion} />
  const currentQuestion = questions.find(item => item.id === session.current_question_id) || null
  const showRaisedHands = APP_PROFILE.id !== 'full' && workspaceView !== 'activities' && raisedCount > 0
  const raisedHands = showRaisedHands && <button type="button" className="roster-hand" title={t('lowerAllHands')} onClick={() => void lowerHands()}>✋ {raisedCount}</button>
  const classActive = session.status === 'active'
  const workspaceFooter = (followUp || workspaceView === 'current') && (
    <footer className="workspace-footer">
      {followUp}
      {workspaceView === 'current' && <button className="workspace-next" type="button" onClick={() => navigateWorkspace('activities')}>{w.next}</button>}
    </footer>
  )

  return (
    <PresenterLanguageScope value={presenterLocaleFor(session.teaching_language, session.system_language, session.guidance_language)}>
    <main className={`presenter-page${controlsOpen ? ' controls-open' : ''}${settingsOpen ? ' settings-open' : ''}${selectionMode ? ' selecting-capture' : ''}`}>
      <div className={`presenter-workspace-shell${compactWorkspace ? ' is-compact' : ''}${waitingForQuiz ? ' is-waiting-for-quiz' : ''}`}>
      {!selectionMode && (
        <aside className="qr-floating">
          <QRCodePanel
            joinUrl={joinUrl}
            onProject={window.lingoActDesktop?.openJoinDisplay ? () => {
              void window.lingoActDesktop?.openJoinDisplay(joinUrl, locale).catch((error: unknown) => {
                setAnalysisError(error instanceof Error ? error.message : String(error))
              })
            } : undefined}
            linkable={guoyuJoin || localStudentPreview}
            onClose={window.lingoActDesktop ? () => setCloseConfirmOpen(true) : undefined}
            onMinimize={window.lingoActDesktop ? () => window.lingoActDesktop?.minimize() : undefined}
            qrInteractionProps={{
              onDoubleClick: (event) => {
                event.preventDefault()
                event.stopPropagation()
                setControlsOpen((current) => !current)
              },
            }}
          />
        </aside>
      )}
      {controlsOpen && (
        <aside
          className="presenter-controls-overlay teacher-workspace"
          onDoubleClick={(event) => event.stopPropagation()}
        >
        <nav className={compactWorkspace && showRaisedHands ? "workspace-navigation has-raised-hands" : "workspace-navigation"} aria-label={w.classroom}>
          {(['activities', 'current', 'history'] as const).map((view) => <button
            key={view} type="button" aria-current={workspaceView === view ? 'page' : undefined}
            onClick={() => {
              navigateWorkspace(view)
            }}
          >
            {w[view]}
            {compactWorkspace && view === 'current' && <AssignmentProgress active={classActive} question={currentQuestion} inline />}
          </button>)}
          {compactWorkspace && raisedHands}
        </nav>
        <div className="workspace-content">
        {!compactWorkspace && APP_PROFILE.id !== 'full' && workspaceView !== 'activities' && <div className="assignment-menu-status">
          {raisedHands}
          <AssignmentProgress active={classActive} question={currentQuestion} />
        </div>}
        {!compactWorkspace && <PresenterQuestionClock question={classActive ? currentQuestion : null} />}
        <div hidden={workspaceView !== 'activities'}>
        <PresenterControlPanel
          busy={busy}
          buzzerActive={isBuzzerPending(buzzerEvent)}
          captionError={uiText(captionError)}
          onlineCount={onlineParticipants.length}
          raisedCount={raisedCount}
          assignmentProgress={!compactWorkspace && APP_PROFILE.id !== 'full' && workspaceView === 'activities' && <AssignmentProgress active={classActive} question={currentQuestion} />}
          onLowerHands={() => void lowerHands()}
          session={session}
          onDrawLottery={drawLottery}
          onStartBuzzer={startBuzzer}
          onToggleAnonymous={() => updateSession({ anonymous_enabled: !session.anonymous_enabled })}
          onToggleDanmaku={() => updateSession({ danmaku_enabled: !session.danmaku_enabled })}
          onCaptureScreen={() => openActivity('captureQuestion')}
          onCaptureFlashcards={window.lingoActDesktop ? () => openActivity('flashcards') : undefined}
          onCaptureWriting={window.lingoActDesktop ? () => openActivity('writingCoach') : undefined}
          onCaptureOrdering={window.lingoActDesktop ? () => openActivity('ordering') : undefined}
          onCaptureMatching={window.lingoActDesktop ? () => openActivity('matching') : undefined}
          onCapturePronunciation={window.lingoActDesktop ? () => openActivity('pronunciation') : undefined}
          onCaptureOral={window.lingoActDesktop ? () => openActivity('oralResponse') : undefined}
          onCaptureDrawing={window.lingoActDesktop ? () => openActivity('drawing') : undefined}
          onOpenCustomQuiz={() => openActivity('customQuiz')}
          onOpenPicture={() => openActivity('pictureTalk')}
          onOpenPictureWriting={() => openActivity('storyOrdering')}
          exitTicketError={uiText(exitTicketError)}
          onGenerateExitTicket={() => openActivity('exitTicket')}
          onEndClass={() => setEndClassConfirmOpen(true)}
          onOpenFileTransfer={() => openActivity('fileTransfer')}
          onOpenListeningStudio={() => openActivity('listeningStudio')}
          onOpenSentenceWall={() => openActivity('sentenceWall')}
          onOpenPhotoTask={() => openActivity('photoTask')}
          onOpenTextDispatch={() => openActivity('textDispatch')}
          onOpenSettings={openPresenterSettings}
          onOpenReading={() => openActivity('reading')}
          onCaptureReading={window.lingoActDesktop ? () => openActivity('reading') : undefined}
          onOpenRoster={() => void window.lingoActDesktop?.openRoster(sessionId)}
          onOpenWordCloud={() => openActivity('wordCloud')}
          onToggleRecording={toggleCourseRecording}
          onToggleCaptionVisibility={toggleCaptionVisibility}
        />
        <div className="panel"><LessonPlan key={session.title} courseName={session.title} teachingLanguage={session.teaching_language} busy={busy}
          onStart={(activity, goal) => openActivity(activity.kind, activity, goal)} /></div>
        </div>
        <div hidden={workspaceView !== 'history'}>
        {questions.filter((item) => item.id !== session.current_question_id).length === 0 && <p className="panel muted">{w.historyEmpty}</p>}
        <QuestionHistory
          expanded
          activeQuestionId={session.current_question_id}
          answerCounts={answerCounts}
          questions={questions}
          selectedQuestionId={selectedQuestionId}
          onSelect={selectQuestion}
        />
        </div>
        <div className="presenter-results" hidden={!resultsVisible}>
        {dispatchWarning && workspaceView === 'current' && <p className="panel" role="status">{uiText(dispatchWarning)}</p>}
        {question?.listening_clip_id && <button className="ghost-button" type="button" onClick={() => {
          setReuseListeningClipId(question.listening_clip_id)
          setListeningOpen(true)
        }}>{t('reuseClassAudio')}</button>}
        {question?.type === 'custom_quiz' ? currentQuizFailure ? (
          <section className="panel result-panel">
            <p className="error" role="alert">{uiText(currentQuizFailure.message || t('quizLoadFailed'))}</p>
            <button type="button" className="ghost-button" onClick={() => void loadAll()}>{t('refresh')}</button>
          </section>
        ) : (
          <CustomQuizResult
            key={question.id}
            writingContext={{ track: session.teaching_language, framework: session.level_framework, level: session.level_code }}
            anonymousEnabled={session.anonymous_enabled}
            isCurrentQuestion={question?.id === session.current_question_id}
            onlineCount={onlineParticipants.length}
            question={question}
            results={currentQuizResults}
            onUpdateAnswer={updateCustomQuizAnswer}
            onEditDeck={editDeck}
            onActivateQuestion={activateQuestion}
            onReviewWriting={reviewWritingAttempt}
            onSaveWritingReview={saveWritingReview}
            onStopQuestion={stopQuestion}
            onResumeQuestion={resumeQuestion}
          />
        ) : <QuestionResult
          showStudentPrompt={['en', 'huayu', 'putonghua', 'ja'].includes(session.teaching_language || '')}
          showRecordingClock={compactWorkspace && workspaceView === 'current' && classActive && question?.id === currentQuestion?.id}
          anonymousEnabled={session.anonymous_enabled}
          analysis={analysis}
          analysisBusy={analysisBusy}
          analysisError={uiText(analysisError)}
          answers={answers}
          audioResponses={audioResponses}
          busy={busy}
          fileBusyId={fileBusyId}
          fileResponses={questionFileResponses}
          gradeProgress={gradeProgress}
          isCurrentQuestion={question?.id === session.current_question_id}
          onlineCount={onlineParticipants.length}
          question={question}
          onAnalyze={analyzeQuestion}
          onStopQuestion={stopQuestion}
          onResumeQuestion={resumeQuestion}
          onScoreRecording={async (responseId, score) => {
            await callPresenter({ action: 'score_recording_manually', sessionId, presenterToken: requirePresenterToken(), responseId, score }, t('aiMarkFailed'))
            await loadAll()
          }}
          onGradePending={question ? () => void gradePendingFiles(question) : undefined}
          onAnalyzeFile={(responseId) => void analyzeFileResponse(responseId).catch((error) => {
            setAnalysisError(error instanceof Error ? error.message : t('aiMarkFailed'))
          })}
          onDrawUnanswered={drawUnanswered}
          onSetCorrectAnswer={setCorrectAnswer}
          sentenceWall={question?.type === 'short_answer' ? (
            <SentenceWallPanel
              composition={wallComposition}
              isCurrentQuestion={question.id === session.current_question_id}
              sentenceCount={answers.filter((answer) => (answer.answer_text || '').trim()).length}
              wallEnabled={session.sentence_wall_enabled}
              onCompose={composeWall}
              onDispatch={dispatchWallComposition}
              onToggleWall={(enabled) => updateSession({ sentence_wall_enabled: enabled })}
            />
          ) : undefined}
        />}
        {question && ['custom_quiz', 'reading'].includes(question.type) && session.teaching_language === 'guoyu'
          && session.level_framework === 'guoyu108' && /^g[1-6]$/.test(session.level_code || '') && (
          <HandwritingResults key={`handwriting-${question.id}`} sessionId={sessionId} questionId={question.id}
            presenterToken={getPresenterToken(sessionId) || ''} />
        )}
        {session.exit_ticket_prompt && session.exit_ticket_category && (
          <ExitTicketResult
            anonymousEnabled={session.anonymous_enabled}
            category={session.exit_ticket_category}
            onlineCount={onlineParticipants.length}
            prompt={session.exit_ticket_prompt}
            tickets={exitTickets}
          />
        )}
        </div>
        </div>
        {!compactWorkspace && workspaceFooter}
      </aside>
      )}
      {compactWorkspace && workspaceFooter}
      </div>
      {!window.lingoActDesktop && session.captions_enabled && (
        <LiveCaptionOverlay
          fontBold={session.caption_font_bold}
          fontSize={session.caption_font_size}
          position={session.caption_position}
          status={session.caption_status}
          text={liveCaptions[resolvedCaptionLanguage(session.caption_display_language, session.caption_source_language)] || ''}
        />
      )}
      {selectionMode && (
        <div
          className="capture-selection-layer"
          onLostPointerCapture={(event) => {
            if (activeSelectionPointerId.current === event.pointerId) cancelSelection()
          }}
          onPointerCancel={(event) => {
            if (activeSelectionPointerId.current === event.pointerId) cancelSelection()
          }}
          onPointerDown={beginSelection}
          onPointerMove={updateSelection}
          onPointerUp={finishSelection}
        >
          <p className="capture-selection-hint">{t(captureTarget === 'listening' ? 'captureDragHintRead' : 'captureDragHint')}</p>
          {selectionRect && (
            <div
              className="capture-selection-box"
              style={{
                left: selectionRect.x,
                top: selectionRect.y,
                width: selectionRect.width,
                height: selectionRect.height,
              }}
            />
          )}
        </div>
      )}
      {writingProcessOpen && writingProcessRubric && <GuoyuWritingProcessModal
        rubric={writingProcessRubric}
        onCapture={window.lingoActDesktop ? (direction, requestedCount, coaching) => {
          setWritingProcessOpen(false)
          void captureWindowsScreen('writing', 'question', {
            type: 'custom_quiz', options: [], allowMultiple: false, promptText: '',
            prepareSeconds: null, answerSeconds: null,
            quizSettings: { direction, requestedCount, requestedType: 'writing', coaching },
          })
        } : undefined}
        presenterToken={getPresenterToken(sessionId) || ''}
        sessionId={sessionId}
        onClose={() => setWritingProcessOpen(false)}
        onDispatched={(questionId) => {
          setWritingProcessOpen(false)
          showDispatchedQuestion(questionId)
        }}
      />}
      <ReadingModal
        allowEvidence={session.teaching_language === 'guoyu'}
        teachingLanguage={resolveTrack(session.teaching_language).language}
        framework={session.level_framework}
        levelCode={session.level_code}
        annotation={classAnnotation(session)}
        capture={readingCapture}
        open={readingOpen}
        presenterToken={getPresenterToken(sessionId) || ''}
        sessionId={sessionId}
        onClose={() => { setReadingOpen(false); setReadingCapture(null) }}
        onDispatched={(questionId, warning) => {
          setReadingOpen(false)
          setReadingCapture(null)
          showDispatchedQuestion(questionId)
          setDispatchWarning(warning || '')
        }}
      />

      {editorOpen && (
        <QuestionEditor
          groupRoster={{ sessionId, participants, manual: session.classroom_groups }}
          onGenerateInteraction={async (request) => {
            if (!captureFile) throw new Error(t('captureSendFailed'))
            const data = await callPresenter({ action: 'interaction_generate', sessionId, presenterToken: requirePresenterToken(), image: await fileDataUrl(captureFile), ...request }, t('quizCreateFailed'))
            return data as InteractionGenerated
          }}
          open
          preset={capturePreset}
          initialDraft={captureInitialDraft}
          error={uiText(analysisError)}
          previewUrl={capturePreviewUrl}
          onCancel={cancelQuestionEditor}
          onCreate={createScreenshotQuestion}
          onPictureTalk={() => { setPlannedActivity(null); setEditorOpen(false); setPictureInitialMode('spoken'); setPictureCapture(captureFile); setPictureOpen(true) }}
        />
      )}
      {quizComposer && (
        <CustomQuizComposer capturedImage={quizCapture} captureError={quizCaptureError}
          files={sharedFiles} initialFileId={quizComposer.fileId} initialSettings={quizComposer.settings}
          levelFramework={session.level_framework ?? null} levelCode={session.level_code ?? null}
          initialTargets={quizComposer.targets} captureSelecting={selectionMode}
          roster={{ sessionId, participants, manual: session.classroom_groups }}
          canCapture={Boolean(window.lingoActDesktop)}
          onCapture={() => { setQuizCaptureError(''); void captureWindowsScreen(null, 'quiz') }}
          onClose={() => setQuizComposer(null)} onUpload={uploadTeacherFile}
          onPreview={previewQuiz} onPublish={publishQuiz} onLoadExam={loadOriginalExam} onSuggestExamAnswers={suggestOriginalExamAnswers} />
      )}
      {fileTransferOpen && (
        <FileTransferModal
          groupRoster={{ sessionId, participants, manual: session.classroom_groups }}
          busy={busy}
          collectQuestion={collectQuestion}
          fileBusyId={fileBusyId}
          fileResponses={collectFileResponses}
          sharedFiles={sharedFiles}
          onAnalyzeResponse={async (responseId) => { await analyzeFileResponse(responseId) }}
          onClose={() => setFileTransferOpen(false)}
          onDeleteSharedFile={deleteSharedFile}
          onSetSharedFileDownload={setSharedFileDownload}
          onRefreshResponses={refreshFileResponses}
          onOpenFileQuiz={fileId => { setFileTransferOpen(false); openQuizComposer({ fileId, settings: plannedFileQuizSettings }) }}
          onShareFiles={shareFiles}
          onStartCollect={startFileCollect}
          onStopCollect={stopFileCollect}
        />
      )}
      <ListeningStudioModal
        initialClipId={reuseListeningClipId}
        recentClipIds={questions.slice().reverse().flatMap(item => item.listening_clip_id ? [item.listening_clip_id] : [])}
        initialTranscript={reuseListeningClipId ? '' : plannedPrompt}
        initialKind={plannedActivity?.kind === 'listeningStudio' ? plannedActivity.listeningKind : undefined}
        initialAccent={plannedActivity?.kind === 'listeningStudio' ? plannedActivity.accent : undefined}
        initialReplayLimit={plannedActivity?.kind === 'listeningStudio' ? plannedActivity.replayLimit : undefined}
        initialPrepareSeconds={plannedActivity?.kind === 'listeningStudio' ? plannedActivity.prepareSeconds : undefined}
        initialAnswerSeconds={plannedActivity?.kind === 'listeningStudio' ? plannedActivity.answerSeconds : undefined}
        capturedScreen={listeningCapture}
        open={listeningOpen}
        // Hidden rather than closed while the teacher drags out the crop: the
        // selection layer is this window painted with the screenshot, and
        // closing the studio would throw away the transcript already in it.
        suspended={selectionMode}
        presenterToken={getPresenterToken(sessionId) || ''}
        sessionId={sessionId}
        readingAnnotation={session?.reading_annotation || resolveTrack(session?.teaching_language).annotation}
        teachingLanguage={resolveTrack(session?.teaching_language).language}
        teachingTrack={session?.teaching_language || 'huayu'}
        levelFramework={session?.level_framework || null}
        levelCode={session?.level_code || null}
        onCaptureScreen={window.lingoActDesktop ? () => void captureWindowsScreen(null, 'listening') : undefined}
        onCapturedScreenRead={() => setListeningCapture(null)}
        onClose={() => { setReuseListeningClipId(null); setListeningCapture(null); setListeningOpen(false) }}
        onDispatched={(created) => {
          setReuseListeningClipId(null)
          setListeningCapture(null)
          setListeningOpen(false)
          showDispatchedQuestion(created)
        }}
      />
      <PictureStudioModal
        teachingLanguage={session.teaching_language}
        initialMode={pictureInitialMode}
        initialDirection={(plannedActivity?.kind === 'pictureTalk' || plannedActivity?.kind === 'storyOrdering') ? plannedPrompt : ''}
        initialAiGrading={plannedActivity?.kind === 'storyOrdering' && plannedActivity.aiGrading === true}
        initialPrepareSeconds={plannedActivity?.kind === 'pictureTalk' ? plannedActivity.prepareSeconds : undefined}
        initialAnswerSeconds={plannedActivity?.kind === 'pictureTalk' ? plannedActivity.answerSeconds : undefined}
        capturedScreen={pictureCapture}
        open={pictureOpen}
        suspended={selectionMode}
        presenterToken={getPresenterToken(sessionId) || ''}
        sessionId={sessionId}
        onCaptureScreen={window.lingoActDesktop ? () => void captureWindowsScreen(null, 'picture') : undefined}
        onCapturedScreenRead={() => setPictureCapture(null)}
        onClose={() => { setPictureCapture(null); setPictureOpen(false) }}
        onDispatched={(created) => { setPictureCapture(null); setPictureOpen(false); if (created) showDispatchedQuestion(created) }}
        onDispatch={uploadQuestionScreenshot}
      />
      <SentenceWallModal
        initialPrompt={plannedPrompt}
        initialAnswerSeconds={plannedActivity?.kind === 'sentenceWall' ? plannedActivity.answerSeconds : undefined}
        busy={busy}
        error={uiText(sentenceWallError)}
        open={sentenceWallOpen}
        onCancel={() => setSentenceWallOpen(false)}
        onOpen={openWall}
      />
      <PhotoTaskModal
        initialPrompt={plannedPrompt}
        busy={busy}
        error={uiText(photoTaskError)}
        open={photoTaskOpen}
        onCancel={() => setPhotoTaskOpen(false)}
        onOpen={openPhotoTask}
      />
      <TextDispatchModal
        busy={busy}
        error={uiText(textDispatchError)}
        initialBody={textDispatchDraft}
        initialUrl={plannedActivity?.kind === 'textDispatch' ? plannedActivity.url : undefined}
        open={textDispatchOpen}
        onCancel={() => { setTextDispatchOpen(false); setTextDispatchDraft('') }}
        onSend={sendSharedContent}
      />
      <PresenterSettingsModal
        busy={settingsBusy}
        error={uiText(settingsError)}
        microphones={microphones}
        open={settingsOpen}
        selectedMicrophoneId={selectedMicrophoneId}
        session={session}
        onClose={() => {
          if (!settingsBusy) setSettingsOpen(false)
        }}
        onRefreshMicrophones={() => void refreshMicrophones()}
        onSave={(settings, microphoneId, teaching) => void savePresenterSettings(settings, microphoneId, teaching)}
      />
      <ConfirmDialog
        busy={busy}
        confirmLabel={t('endClassConfirm')}
        description={t('endClassBody', { title: session.title })}
        open={endClassConfirmOpen}
        title={t('endClassTitle')}
        onCancel={() => {
          if (!busy) setEndClassConfirmOpen(false)
        }}
        onConfirm={confirmEndClass}
      />
      <ConfirmDialog
        busy={closingSession}
        confirmLabel={t('leaveConfirm')}
        description={t('leaveBody')}
        open={closeConfirmOpen}
        secondaryLabel={t('leaveSecondary')}
        title={t('leaveTitle', { title: session.title })}
        onCancel={() => {
          if (!closingSession) setCloseConfirmOpen(false)
        }}
        onConfirm={closeSessionAndApp}
        onSecondary={suspendSessionAndCloseApp}
      />
      {!window.lingoActDesktop && <LotteryOverlay event={lotteryEvent} onSelect={selectLotteryCandidate} />}
      {!window.lingoActDesktop && (
        <BuzzerOverlay
          event={buzzerEvent}
          onClose={cancelBuzzer}
          onStart={buzzerEvent ? () => activateBuzzer(buzzerEvent.id) : undefined}
        />
      )}
    </main>
    </PresenterLanguageScope>
  )
}
