import { ParticipantSurvey } from '../components/ParticipantSurvey'
import { groupText } from '../lib/groupText'
import { ParticipantGroupChoice } from '../components/ParticipantGroupChoice'
import type { ClassroomGroupState } from '../types'
import { answerDeadline } from '../lib/questionTiming'
import { usesTraditionalFlashcardHandwriting } from '../lib/hanStrokePractice'
import { readingVocabularyContext } from '../../supabase/functions/_shared/chinese-word-matching.ts'
import { classroomChanges, createClassroomReconnect } from '../lib/classroomBroadcast'
import { classroomRetryDelay, createClassroomReadCache } from '../lib/classroomReadCache'
import { createMessageSubmission } from '../lib/messageSubmission'
import { screenDispatchQuestion, supportingScreenQuestion } from '../lib/screenDispatch'
import { createRevisionGuard } from '../lib/realtimeSnapshot'
import { useClassChineseFont } from '../lib/classChineseFont'
import { createSerializedReload } from '../lib/serializedReload'
import { uiText } from '../lib/uiText'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { BookOpen, Coffee, Confetti, PaperPlaneTilt, Sparkle, Waves } from '@phosphor-icons/react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ParticipantQuestionView } from '../components/ParticipantQuestionView'
import { ListeningPlayer } from '../components/ListeningPlayer'
import { Hand } from '@phosphor-icons/react'
import { useMyStanding } from '../lib/standings'
import { ParticipantBoard } from '../components/ParticipantBoard'
import { edgeFunctionErrorMessage } from '../lib/edgeError'
import { ReadingEvidence } from '../components/ReadingEvidence'
import { ReadingPassageView } from '../components/ReadingPassageView'
import type { ReadingPassage as ReadingPassageRow } from '../types'
import { ParticipantQuestionHistory } from '../components/ParticipantQuestionHistory'
import { ParticipantCustomQuiz } from '../components/ParticipantCustomQuiz'
import { ParticipantOriginalExam } from '../components/ParticipantOriginalExam'
import { ParticipantTeachingContext } from '../components/ParticipantTeachingContext'
import { participantQuizPayload } from '../lib/participantQuizPayload'
import { ParticipantFlashcards } from '../components/ParticipantFlashcards'
import type { QuizSubmission } from '../components/ParticipantCustomQuiz'
import { ParticipantInterpretationAudio } from '../components/ParticipantInterpretationAudio'
import { ParticipantFileUpload, ParticipantSharedFiles } from '../components/ParticipantFilePanel'
import { BuzzerOverlay } from '../components/BuzzerOverlay'
import { ExitTicketForm } from '../components/ExitTicketForm'
import { LotteryOverlay } from '../components/LotteryOverlay'
import { SharedContentPanel } from '../components/SharedContentPanel'
import { SetupNotice } from '../components/SetupNotice'
import { StudentSocialLinks } from '../components/StudentSocialLinks'
import { ParticipantLanguageSwitcher } from '../components/ParticipantLanguageSwitcher'
import { isBuzzerAccepting } from '../lib/buzzer'
import {
  MESSAGE_MAX_DENSE_CHARACTERS,
  MESSAGE_MAX_RAW_CHARACTERS,
  messageFitsLimit,
  messageUsage,
} from '../lib/messageLimit'
import { isSupabaseConfigured, requireSupabase } from '../lib/supabase'
import { useSessionPresence } from '../lib/useSessionPresence'
import { trackParticipantPresence } from '../lib/participantPresence'
import { usePageVisibility } from '../lib/usePageVisibility'
import { contentLocaleKey, localeForDispatchedGuidance, participantLocaleFromStorage, participantText, rememberParticipantLocale } from '../lib/participantI18n'
import { exitTicketPrompt } from '../lib/sessionContent'
import { fetchListeningClip } from '../lib/listening'
import type { ParticipantLocale } from '../lib/participantI18n'
import { setUiLanguage } from '../lib/uiText'
import type { AiSummary, Answer, AudioResponse, BuzzerSessionEvent, ExitTicket, ListeningClip, LotterySessionEvent, Participant, ParticipantQuizData, Question, QuestionAnalysis, Screenshot, Session, SessionAnalysis, SessionEvent, SharedContent, WritingCoachTurn } from '../types'

async function participantFunctionMessage(error: unknown, fallback: string) {
  const context = (error as { context?: Response } | null)?.context
  if (context) {
    try {
      const payload = await context.clone().json() as { message?: unknown }
      if (typeof payload.message === 'string' && payload.message.trim()) return payload.message.trim()
    } catch {
      // Use the localized fallback for non-JSON gateway errors.
    }
  }
  return fallback
}

export function ParticipantPage() {
  const { sessionId = '' } = useParams()
  const participantId = localStorage.getItem(`lingoact_participant_${sessionId}`)
  const [realtimeReady, setRealtimeReady] = useState(false)
  const participantToken = localStorage.getItem(`lingoact_participant_token_${sessionId}`)
  const [messageSubmission] = useState(createMessageSubmission)
  const [messageBusy, setMessageBusy] = useState(false)
  const messageSending = useRef(false)
  const historyEpoch = useRef(0)
  const loadedHistorySignature = useRef('')
  const readCache = useRef(createClassroomReadCache())
  const [participant, setParticipant] = useState<Participant | null>(null)
  const participantRevision = useRef(createRevisionGuard())
  const handMutation = useRef(false)
  const participantRef = useRef(participant)
  participantRef.current = participant
  const ownRowLoader = useRef(createSerializedReload())
  const handSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => { participantRevision.current.changed() }, [participantId, sessionId])
  const [session, setSession] = useState<Session | null>(null)
  const [searchParams] = useSearchParams()
  const teachingLanguage = session?.teaching_language || (searchParams.get('b') === 'guoyu' ? 'guoyu' : undefined)
  const flashcardStrokePractice = usesTraditionalFlashcardHandwriting(teachingLanguage)
  const strokePractice = teachingLanguage === 'guoyu' && session?.level_framework === 'guoyu108' && /^g[1-6]$/.test(session.level_code || '')
  useClassChineseFont(session)
  const [question, setQuestion] = useState<Question | null>(null)
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [audioResponse, setAudioResponse] = useState<AudioResponse | null>(null)
  const [audioBusy, setAudioBusy] = useState(false)
  const [quizData, setQuizData] = useState<ParticipantQuizData | null>(null)
  const [quizBusy, setQuizBusy] = useState(false)
  const [quizLoadError, setQuizLoadError] = useState('')
  const [screenshot, setScreenshot] = useState<Screenshot | null>(null)
  const [supportingScreen, setSupportingScreen] = useState<Screenshot | null>(null)
  // Which stretch of a passage is being spoken. It lives here because the
  // player produces it and the reader draws it, and they are siblings.
  const [readingCue, setReadingCue] = useState(-1)
  const [listeningClip, setListeningClip] = useState<ListeningClip | null>(null)
  const [exitTicket, setExitTicket] = useState<ExitTicket | null>(null)
  const [sessionSummary, setSessionSummary] = useState<SessionAnalysis | null>(null)
  const [sharedContents, setSharedContents] = useState<SharedContent[]>([])
  const [historyQuestions, setHistoryQuestions] = useState<Question[]>([])
  const [historyAnswers, setHistoryAnswers] = useState<Answer[]>([])
  const [historyScreenshots, setHistoryScreenshots] = useState<Record<string, Screenshot>>({})
  // The passages the class has already read, kept by question. A reading is
  // the one activity whose value outlasts the answer: the article, the new
  // words and the grammar notes are what a student goes back to afterwards.
  const [historyPassages, setHistoryPassages] = useState<Record<string, ReadingPassageRow>>({})
  const [historyListeningClips, setHistoryListeningClips] = useState<Record<string, ListeningClip | null>>({})
  const [historyAudioResponses, setHistoryAudioResponses] = useState<Record<string, AudioResponse | null>>({})
  const [historyQuizData, setHistoryQuizData] = useState<Record<string, ParticipantQuizData | null>>({})
  const [historyLoadingQuestionIds, setHistoryLoadingQuestionIds] = useState<Set<string>>(new Set())
  const [lotteryEvent, setLotteryEvent] = useState<LotterySessionEvent | null>(null)
  const [buzzerEvent, setBuzzerEvent] = useState<BuzzerSessionEvent | null>(null)
  const [buzzerBusy, setBuzzerBusy] = useState(false)
  const [exitTicketBusy, setExitTicketBusy] = useState(false)
  const [message, setMessage] = useState('')
  // One line, sent by the presenter's window. No queries from the class — see
  // the note in lib/standings.
  const pageVisible = usePageVisibility()
  const broadcastSync = (session?.classroom_sync_version || 0) >= 1
  const liveSessionId = pageVisible && session?.status === 'active' ? sessionId : ''
  const refreshParticipantRow = useCallback(() => ownRowLoader.current(async () => {
    if (!isSupabaseConfigured || !participantId || !sessionId || navigator.onLine === false || document.visibilityState === 'hidden') return
    const revision = participantRevision.current.current()
    const { data, error } = await requireSupabase().from('participants').select('*').eq('id', participantId).eq('session_id', sessionId).maybeSingle()
    if (error || !data || handMutation.current || !participantRevision.current.accepts(revision)) return
    readCache.current.invalidate('participants')
    participantRevision.current.changed()
    setParticipant(data as Participant)
  }), [participantId, sessionId])
  const syncLoweredHand = useCallback(() => {
    if (!participantRef.current?.hand_raised_at || handSyncTimer.current !== null) return
    // Invalidation only: an unauthenticated broadcast cannot lower a hand.
    handSyncTimer.current = setTimeout(() => {
      handSyncTimer.current = null
      void refreshParticipantRow()
    }, 100 + Math.random() * 300)
  }, [refreshParticipantRow])
  const standing = useMyStanding(liveSessionId, participant?.id || null, syncLoweredHand)
  useEffect(() => () => { if (handSyncTimer.current !== null) clearTimeout(handSyncTimer.current) }, [])

  const [handBusy, setHandBusy] = useState(false)
  // Keyed by question id, so it survives every reload and every new question.
  const [questionAnalyses, setQuestionAnalyses] = useState<Record<string, QuestionAnalysis>>({})
  // The passage for whatever the class is on, when that question has one.
  const [passage, setPassage] = useState<ReadingPassageRow | null>(null)
  const [passageImageUrl, setPassageImageUrl] = useState<string | null>(null)
  const [boardQuestions, setBoardQuestions] = useState<Question[]>([])
  const [error, setError] = useState('')
  const [sessionChecked, setSessionChecked] = useState(false)
  const [preferredLocale, setLocale] = useState<ParticipantLocale>(() => participantLocaleFromStorage(undefined, sessionId))
  const locale = teachingLanguage === 'guoyu' ? 'zh-TW' : preferredLocale
  useEffect(() => { setUiLanguage(locale) }, [locale])
  const loadSequence = useRef(0)
  const markSessionGone = useCallback(() => {
    loadSequence.current += 1
    readCache.current.invalidate()
    setSession(null)
    setSessionChecked(true)
    setQuestion(null)
  }, [])
  const loadedQuizQuestionId = useRef('')
  const historyDetailLocales = useRef<Record<string, string>>({})
  const navigate = useNavigate()
  const location = useLocation()
  // Also tells the class whether anyone is at the front of the room.
  const { presenterOnline } = useSessionPresence(liveSessionId, {
    role: 'participant',
    participant: session?.status === 'active' ? participant : null,
  })

  // The teacher's danmaku switch. Off means the field greys out rather than
  // disappearing — a student who has just typed something should see why it
  // will not send, which is not the same situation as 下課中, where there is
  // nobody there at all and the field goes away.
  const danmakuOpen = session?.danmaku_enabled !== false

  // Only once it is known. Until then nothing is said, so a page that has just
  // opened never flashes 下課中 at a class that is running.
  const onBreak = presenterOnline === false
  const groupState = session?.classroom_groups
  const myGroup = groupState?.groups.find(group => participantId && group.id === groupState.members[participantId])
  const groupRank = myGroup && standing?.group?.id === myGroup.id ? standing.group : null

  async function chooseClassroomGroup(choice: { groupId?: string; name?: string; round: string }) {
    const { data, error } = await requireSupabase().functions.invoke('participant-action', {
      body: { action: 'choose_classroom_group', sessionId, participantId, participantToken, ...choice },
    })
    if (error || !data?.groups) throw new Error(groupText(locale, await participantFunctionMessage(error, '無法選組。')))
    const next = data.groups as ClassroomGroupState
    setSession(current => current?.classroom_groups?.round === choice.round ? { ...current, classroom_groups: next } : current)
    readCache.current.invalidate('sessions')
    void loadAll()
  }

  // The class's 導引語 is what the page opens in, and it has to win when the
  // teacher changes it. See localeForDispatchedGuidance for why reading it out
  // of storage alone did not.
  useEffect(() => {
    if (!session?.guidance_language) return
    if (teachingLanguage === 'guoyu') return
    setLocale(localeForDispatchedGuidance(sessionId, session.guidance_language))
  }, [session?.guidance_language, teachingLanguage, sessionId])

  // Read through a ref so switching language does not tear down the heartbeat
  // and start a new one; the next beat simply carries the new value.
  const localeRef = useRef(locale)
  localeRef.current = locale

  const replaceParticipant = useCallback((id: string) => {
    if (!/^[a-f\d-]{36}$/i.test(id) || id === participantId) return
    localStorage.setItem(`lingoact_participant_${sessionId}`, id)
    window.location.reload()
  }, [participantId, sessionId])

  useEffect(() => {
    if (!participantId || !participantToken || (participant?.device_count ?? 1) > 1) return
    if (!participant?.identity_separated) return
    let active = true
    void requireSupabase().functions.invoke('participant-action', {
      body: { action: 'sync_device_identity', sessionId, participantId, participantToken },
    }).then(({ data }) => {
      if (active && typeof data?.replacementParticipantId === 'string') replaceParticipant(data.replacementParticipantId)
    })
    return () => { active = false }
  }, [participant?.device_count, participant?.identity_separated, participantId, participantToken, replaceParticipant, sessionId])

  // Presence in the channel is live-only; this is what the report reads later.
  useEffect(() => {
    if (session?.status !== 'active' || !participant?.id || !participantToken) return
    return trackParticipantPresence({ sessionId, participantId: participant.id, participantToken, locale: () => localeRef.current, onIdentityChange: replaceParticipant })
  }, [participant?.id, participantToken, replaceParticipant, session?.status, sessionId])
  const localizedSummary = sessionSummary?.translations?.[contentLocaleKey(locale)] || sessionSummary
  const participantName = participant?.name || localStorage.getItem(`lingoact_name_${sessionId}`) || ''

  function changeLocale(nextLocale: ParticipantLocale) {
    rememberParticipantLocale(sessionId, nextLocale)
    setLocale(nextLocale)
  }

  const [serializedReload] = useState(createSerializedReload)
  const loadSnapshot = useCallback(async () => {
    if (!isSupabaseConfigured || !sessionId || !participantId || navigator.onLine === false) return
    const participantReadRevision = participantRevision.current.current()
    const requestId = ++loadSequence.current
    const supabase = requireSupabase()
    const cache = readCache.current
    cache.scope(JSON.stringify([sessionId, participantId, locale]))
    const read = cache.read.bind(cache)
    const [{ data: sessionData, error: sessionError }, { data: participantData, error: participantError }, { data: exitTicketData, error: exitTicketError }, { data: sharedContentData, error: sharedContentError }, { data: buzzerData, error: buzzerError }, { data: allQuestions, error: questionError }, { data: allAnswers, error: answerError }] = await Promise.all([
      read('sessions', () => supabase.from('sessions').select('*').eq('id', sessionId).maybeSingle(), 15000),
      read('participants', () => supabase.from('participants').select('*').eq('id', participantId).single(), 30000),
      read('exit_tickets', () => supabase.from('exit_tickets').select('*').eq('session_id', sessionId).eq('participant_id', participantId).maybeSingle(), 60000),
      read('shared_contents', () => supabase.from('shared_contents').select('*').eq('session_id', sessionId).order('created_at', { ascending: false }), 60000),
      read('session_events', () => supabase.from('session_events').select('*').eq('session_id', sessionId).eq('event_type', 'buzzer').order('created_at', { ascending: false }).limit(1).maybeSingle(), 60000),
      read('questions', () => supabase.from('questions').select('*').eq('session_id', sessionId).order('created_at'), 60000),
      read('answers', () => supabase.from('answers').select('*').eq('session_id', sessionId).eq('participant_id', participantId).order('submitted_at'), 30000),
    ])
    if (requestId !== loadSequence.current) return
    if (sessionError) return
    if (!sessionData) {
      markSessionGone()
      return
    }
    if (questionError || answerError) return
    const visibleQuestions = ((allQuestions || []) as Question[]).filter(item => !item.target_participant_ids || item.target_participant_ids.includes(participantId))
    const nextSession = sessionData as Session | null
    setSession(nextSession)

    setSessionChecked(true)
    if (!exitTicketError) setExitTicket((exitTicketData as ExitTicket | null) || null)
    if (!sharedContentError) setSharedContents((sharedContentData || []) as SharedContent[])
    if (!buzzerError) setBuzzerEvent((buzzerData as BuzzerSessionEvent | null) || null)
    if (!participantError && !handMutation.current && participantRevision.current.accepts(participantReadRevision)) setParticipant(participantData as Participant | null)
    let activeQuestion: Question | null = null
    if (nextSession?.current_question_id) {
      const cachedQuestion = visibleQuestions.find(item => item.id === nextSession.current_question_id)
      const dispatched = cachedQuestion || (await read(`questions:${nextSession.current_question_id}`, () => supabase.from('questions').select('*').eq('id', nextSession.current_question_id!).single())).data
      const candidate = dispatched as Question | null
      const questionData = screenDispatchQuestion(candidate?.target_participant_ids && !candidate.target_participant_ids.includes(participantId) ? null : candidate, visibleQuestions)
      const supporting = supportingScreenQuestion(questionData, visibleQuestions)
      if (supporting?.screenshot_id) {
        const { data } = await read(`screenshots:${supporting.screenshot_id}`, () => supabase.from('screenshots').select('*').eq('id', supporting.screenshot_id!).single())
        if (requestId !== loadSequence.current) return
        setSupportingScreen((data as Screenshot | null) || null)
      } else setSupportingScreen(null)
      const answerData = ((allAnswers || []) as Answer[]).find(item => item.question_id === questionData?.id)
      if (requestId !== loadSequence.current) return
      const nextQuestion = questionData as Question | null
      activeQuestion = nextQuestion
      setQuestion(nextQuestion)
      setAnswer((answerData as Answer | null) || null)
      if (nextQuestion?.type === 'custom_quiz') {
        if (loadedQuizQuestionId.current !== nextQuestion.id) setQuizData(null)
      }

      if (nextQuestion && ['pronunciation', 'oral_response'].includes(nextQuestion.type) && participantToken) {
        const { data: recordingData, error: recordingError } = await supabase.functions.invoke('participant-action', {
          body: {
            action: 'get_recording_result',
            sessionId,
            participantId,
            participantToken,
            questionId: nextQuestion.id,
            locale,
          },
        })
        if (requestId !== loadSequence.current) return
        setAudioResponse(previous => recordingError
          ? previous?.question_id === nextQuestion.id ? previous : null
          : (recordingData?.response as AudioResponse | null) || null)
      } else {
        setAudioResponse(null)
      }

      if (nextQuestion?.type === 'custom_quiz' && participantToken) {
        const { data: loadedQuiz, error: quizError } = await supabase.functions.invoke('participant-action', {
          body: { action: 'get_custom_quiz', sessionId, participantId, participantToken, questionId: nextQuestion.id, locale, deferFlashcardTranslations: true },
        })
        if (requestId !== loadSequence.current) return
        if (quizError) {
          setQuizData(null)
          setQuizLoadError(await participantFunctionMessage(
            quizError,
            participantText(locale, 'quizLoadFailed'),
          ))
        } else if (loadedQuiz?.generating) {
          setQuizData(null)
          setQuizLoadError('')
        } else {
          loadedQuizQuestionId.current = nextQuestion.id
          const payload = participantQuizPayload(loadedQuiz, nextQuestion.id)
          setQuizData(payload)
          setQuizLoadError(payload ? '' : participantText(locale, 'quizLoadFailed'))
        }
      } else {
        loadedQuizQuestionId.current = ''
        setQuizData(null)
        setQuizLoadError(nextQuestion?.type === 'custom_quiz'
          ? participantText(locale, 'accessExpired')
          : '')
      }

      if (nextQuestion?.screenshot_id && nextQuestion.share_screenshot !== false) {
        const { data } = await read(`screenshots:${nextQuestion.screenshot_id}`, () => supabase.from('screenshots').select('*').eq('id', nextQuestion.screenshot_id!).single())
        if (requestId !== loadSequence.current) return
        setScreenshot(data as Screenshot | null)
      } else {
        setScreenshot(null)
      }

      if (nextQuestion?.listening_clip_id) {
        // Failing to load the clip must not take the rest of the page with it:
        // the student can still read the prompt and answer.
        const clip = await read(`listening:${nextQuestion.listening_clip_id}`, () => fetchListeningClip(nextQuestion.listening_clip_id!), 60_000, 2000).catch(() => null)
        if (requestId !== loadSequence.current) return
        setListeningClip(clip)
      } else {
        setListeningClip(null)
      }
    } else {
      setSupportingScreen(null)
      setQuestion(null)
      setAnswer(null)
      setAudioResponse(null)
      loadedQuizQuestionId.current = ''
      setQuizData(null)
      setQuizLoadError('')
      setScreenshot(null)
    }

    // A reading is the current question rather than something alongside it, so
    // it is looked up from whatever the class is on — including when that
    // question is a custom_quiz, because a reading with questions over it is
    // still a reading and the passage has to be there to answer them from.
    if (activeQuestion) {
      const currentQuestion = activeQuestion
      const { data: passageData } = await read(`reading_passages:${currentQuestion.id}`, () => supabase
        .from('reading_passages').select('*')
        .eq('question_id', currentQuestion.id).maybeSingle(), 60_000, 15_000)
      const nextPassage = passageData ? readingVocabularyContext(passageData as ReadingPassageRow, nextSession) : null
      setPassage(nextPassage)
      // Only when the teacher said so: share_screenshot is their decision about
      // whether the class should see the material or only the passage.
      if (nextPassage) {
        const current = currentQuestion
        if (current?.screenshot_id && current.share_screenshot) {
          const { data: shot } = await read(`screenshots:${current.screenshot_id}`, () => supabase
            .from('screenshots').select('*').eq('id', current.screenshot_id!).maybeSingle())
          setPassageImageUrl((shot as { public_url: string } | null)?.public_url || null)
        } else {
          setPassageImageUrl(null)
        }
      } else {
        setPassageImageUrl(null)
      }
    } else {
      setPassage(null)
      setPassageImageUrl(null)
    }
    const historySignature = JSON.stringify([allQuestions, allAnswers, locale, nextSession?.status, historyEpoch.current])
    if (loadedHistorySignature.current !== historySignature) {
    // What the AI made of each question, kept the way the student's own answers
    // are kept: a newly dispatched question does not take the last one's
    // explanation away, and neither does the end of the class. Read here rather
    // than per question so opening an old one costs nothing.
    //
    // This arrives the moment the teacher presses 批改 rather than at the next
    // dispatch: the row is inserted already marked success, and this page is
    // subscribed to inserts on ai_summaries, so the analysis triggers its own
    // refresh. Ordered oldest first on purpose — a re-analysis writes a new row,
    // and the last one written is the one that should win.
    const { data: analysisData } = await supabase
      .from('ai_summaries')
      .select('question_id, output_json')
      .eq('session_id', sessionId)
      .eq('type', 'question_analysis')
      .eq('status', 'success')
      .order('created_at', { ascending: true })
      .limit(500)
    setQuestionAnalyses(Object.fromEntries(
      ((analysisData || []) as Array<{ question_id: string | null; output_json: unknown }>)
        .filter((row) => row.question_id)
        .map((row) => [row.question_id as string, row.output_json as QuestionAnalysis]),
    ))
    const participantAnswers = (allAnswers || []) as Answer[]
    const dispatched = (visibleQuestions).filter(item => item.status !== 'draft')
    const boards = dispatched.filter(item => item.type === 'board')
    const history = dispatched.filter(item => item.type !== 'board')
    const dispatchedIds = history.map(item => item.id)
    const passagesByQuestion: Record<string, ReadingPassageRow> = {}
    if (dispatchedIds.length) {
      const { data: historyPassageData } = await supabase
        .from('reading_passages').select('*').in('question_id', dispatchedIds)
      if (requestId !== loadSequence.current) return
      for (const row of (historyPassageData || []) as ReadingPassageRow[]) {
        passagesByQuestion[row.question_id] = readingVocabularyContext(row, nextSession)
      }
    }
    setHistoryPassages(passagesByQuestion)

    setHistoryAnswers(participantAnswers)
    setHistoryQuestions(history)
    setBoardQuestions(boards)

    // share_screenshot is the teacher's decision about whether the class may
    // see the material a question was built from, and it does not expire when
    // the question does. History was showing every capture regardless, which
    // handed back the source page of a reading whose teacher had deliberately
    // withheld it.
    const screenshotIds = [...new Set([...history.filter(item => item.share_screenshot !== false), ...boards.filter(item => item.share_screenshot)]
      .map((item) => item.screenshot_id)
      .filter((id): id is string => Boolean(id)))]
    if (screenshotIds.length) {
      const { data: historyScreenshotData } = await supabase.from('screenshots').select('*').in('id', screenshotIds)
      if (requestId !== loadSequence.current) return
      setHistoryScreenshots(Object.fromEntries(((historyScreenshotData || []) as Screenshot[]).map((item) => [item.id, item])))
    } else {
      setHistoryScreenshots({})
    }

    const listeningQuestions = history.filter((item) => Boolean(item.listening_clip_id))
    if (listeningQuestions.length) {
      const clips = await Promise.all(listeningQuestions.map(async (item) => [
        item.id,
        await fetchListeningClip(item.listening_clip_id!).catch(() => null),
      ] as const))
      if (requestId !== loadSequence.current) return
      setHistoryListeningClips(Object.fromEntries(clips))
    } else {
      setHistoryListeningClips({})
    }

    if (nextSession?.status === 'ended') {
      const { data: summaryData } = await supabase
        .from('ai_summaries')
        .select('*')
        .eq('session_id', sessionId)
        .eq('type', 'exit_ticket_summary')
        .eq('status', 'success')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      setSessionSummary(((summaryData as AiSummary | null)?.output_json as SessionAnalysis | undefined) || null)
    } else {
      setSessionSummary(null)
    }

    loadedHistorySignature.current = historySignature
    }

  }, [locale, markSessionGone, participantId, participantToken, sessionId])
  const loadAll = useCallback(() => serializedReload(loadSnapshot).catch(() => { /* Preserve the current round; reconnect/correction retries. */ }), [loadSnapshot, serializedReload])

  const loadHistoryDetails = useCallback(async (historyQuestion: Question) => {
    if (!participantId || !participantToken || !['custom_quiz', 'pronunciation', 'oral_response'].includes(historyQuestion.type)) return
    if ((historyQuizData[historyQuestion.id] || historyAudioResponses[historyQuestion.id]) && historyDetailLocales.current[historyQuestion.id] === locale) return
    setHistoryLoadingQuestionIds((current) => new Set(current).add(historyQuestion.id))
    try {
      const action = historyQuestion.type === 'custom_quiz' ? 'get_custom_quiz' : 'get_recording_result'
      const { data, error: detailError } = await requireSupabase().functions.invoke('participant-action', {
        body: { action, sessionId, participantId, participantToken, questionId: historyQuestion.id, locale, deferFlashcardTranslations: true },
      })
      if (detailError) throw detailError
      if (localeRef.current !== locale) return
      if (!data?.translation_status && !data?.response?.translation_status) historyDetailLocales.current[historyQuestion.id] = locale
      if (historyQuestion.type === 'custom_quiz') {
        setHistoryQuizData((current) => ({ ...current, [historyQuestion.id]: participantQuizPayload(data, historyQuestion.id) }))
      } else {
        setHistoryAudioResponses((current) => ({ ...current, [historyQuestion.id]: (data?.response as AudioResponse | null) || null }))
      }
    } catch {
      if (historyQuestion.type === 'custom_quiz') setHistoryQuizData((current) => ({ ...current, [historyQuestion.id]: null }))
      else setHistoryAudioResponses((current) => ({ ...current, [historyQuestion.id]: null }))
    } finally {
      setHistoryLoadingQuestionIds((current) => {
        const next = new Set(current)
        next.delete(historyQuestion.id)
        return next
      })
    }
  }, [historyAudioResponses, historyQuizData, locale, participantId, participantToken, sessionId])

  useEffect(() => {
    if (!participantId) navigate(`/join/${sessionId}${location.search}`)
  }, [location.search, navigate, participantId, sessionId])

  useEffect(() => {
    if (!pageVisible) return
    const timer = window.setTimeout(() => void loadAll(), Math.random() * 600)
    return () => window.clearTimeout(timer)
  }, [loadAll, pageVisible])

  const quizWaiting = audioResponse?.analysis_status === 'pending' || audioResponse?.translation_status === 'pending' ||
    quizData?.attempt?.status === 'grading' || quizData?.translation_status === 'pending'
    || question?.type === 'custom_quiz' && !quizData && !quizLoadError
  useEffect(() => {
    if (!liveSessionId || !quizWaiting) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const started = Date.now()
    const poll = async () => {
      if (!active) return
      if (navigator.onLine !== false) await loadAll()
      if (active) timer = setTimeout(poll, classroomRetryDelay(Date.now() - started))
    }
    timer = setTimeout(poll, classroomRetryDelay(0))
    return () => { active = false; clearTimeout(timer) }
  }, [liveSessionId, loadAll, question?.id, quizWaiting])

  // Dispatching one question writes a screenshot, a question and the session
  // row, so every student page used to run its queries three times over. In a
  // room of 145 that is thousands of queries for one press of 派送, all landing
  // in the same instant — which is what made 派送 itself feel slow.
  //
  // They coalesce into one reload, and the jitter spreads the herd across a
  // second rather than stacking it on one tick.
  const reloadTimer = useRef<number | null>(null)
  const scheduleLoad = useCallback(() => {
    if (reloadTimer.current !== null) return
    reloadTimer.current = window.setTimeout(() => {
      reloadTimer.current = null
      if (document.visibilityState !== 'hidden') void loadAll()
    }, 250 + Math.random() * 1750)
  }, [loadAll])

  useEffect(() => {
    if (!liveSessionId) return
    const reconnect = () => { scheduleLoad(); void refreshParticipantRow() }
    const timer = window.setInterval(() => void refreshParticipantRow(), 30_000 + Math.random() * 5000)
    window.addEventListener('online', reconnect)
    return () => { window.clearInterval(timer); window.removeEventListener('online', reconnect) }
  }, [liveSessionId, refreshParticipantRow, scheduleLoad])

  useEffect(() => () => {
    if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current)
  }, [])

  useEffect(() => {
    if (!isSupabaseConfigured || !liveSessionId || !participantId) return
    const supabase = requireSupabase()
    const reconnect = createClassroomReconnect(wasConnected => {
      readCache.current.invalidate(...(wasConnected
        ? ['sessions', 'questions', 'quizzes', 'answers', 'participants', 'exit_tickets', 'shared_contents', 'session_events', 'screenshots', 'reading_passages', 'listening']
        : ['sessions', 'questions', 'quizzes']))
      if (wasConnected) historyEpoch.current++
      scheduleLoad()
    })
    const channel = classroomChanges(supabase, sessionId, participantId, broadcastSync)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'questions', filter: `session_id=eq.${sessionId}` }, () => { readCache.current.invalidate('questions', 'quizzes'); scheduleLoad() })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'answers', filter: `participant_id=eq.${participantId}` }, (payload) => {
        readCache.current.invalidate('answers')
        // save_writing_review touches the ordinary answer row to wake this
        // page. Drop only that history cache entry so its full quiz payload —
        // article, revision, comments and score — is fetched again.
        const changed = ((payload.new as { question_id?: string } | null)?.question_id
          || (payload.old as { question_id?: string } | null)?.question_id
          || '')
        if (changed) {
          setHistoryQuizData((current) => {
            if (!(changed in current)) return current
            const next = { ...current }
            delete next[changed]
            return next
          })
        }
        scheduleLoad()
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'screenshots', filter: `session_id=eq.${sessionId}` }, () => { readCache.current.invalidate('screenshots'); scheduleLoad() })
      // The readings and the audio are put on the passage a few seconds after
      // it is dispatched, so a student already looking at it has to be told.
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reading_passages', filter: `session_id=eq.${sessionId}` }, () => { readCache.current.invalidate('reading_passages', 'listening', 'screenshots'); historyEpoch.current++; scheduleLoad() })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'exit_tickets', filter: `participant_id=eq.${participantId}` }, () => { readCache.current.invalidate('exit_tickets'); scheduleLoad() })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'ai_summaries', filter: `session_id=eq.${sessionId}` }, () => { historyEpoch.current++; scheduleLoad() })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'shared_contents', filter: `session_id=eq.${sessionId}` }, () => { readCache.current.invalidate('shared_contents'); scheduleLoad() })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'participants', filter: `id=eq.${participantId}` }, payload => {
        const row = payload.new as Participant
        if (row.id !== participantId || row.session_id !== sessionId) return
        readCache.current.invalidate('participants')
        participantRevision.current.changed()
        setParticipant(current => current ? { ...current, ...row } : current)
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'session_events', filter: `session_id=eq.${sessionId}` }, (payload) => {
        readCache.current.invalidate('session_events')
        const event = payload.new as SessionEvent
        if (event.event_type === 'buzzer') {
          setBuzzerEvent(event)
          setLotteryEvent(null)
          return
        }
        if (event.event_type === 'lottery' || event.event_type === 'lottery_result') {
          setBuzzerEvent(null)
          if (event.payload.finalized !== false && event.payload.winner_id === participantId) {
            setLotteryEvent(event)
          } else {
            setLotteryEvent((current) => current?.id === event.id ? null : current)
          }
        }
      })
      .subscribe(status => {
        setRealtimeReady(status === 'SUBSCRIBED')
        if (status === 'SUBSCRIBED') reconnect.subscribed()
      })

    return () => {
      setRealtimeReady(false)
      reconnect.stop()
      supabase.removeChannel(channel)
    }
  }, [broadcastSync, liveSessionId, loadAll, participantId, scheduleLoad, sessionId])

  const latestSession = useRef(session)
  latestSession.current = session
  // Ended classes still need their lifecycle subscription: deleting one must
  // replace the report with the farewell, even after activity channels close.
  useEffect(() => {
    if (!isSupabaseConfigured || !pageVisible || !sessionId || !participantId) return
    const supabase = requireSupabase()
    const channel = supabase.channel(`participant-session:${sessionId}:${participantId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sessions', filter: `id=eq.${sessionId}` }, payload => {
        if (payload.eventType === 'DELETE') { markSessionGone(); return }
        readCache.current.invalidate('sessions')
        scheduleLoad()
      }).subscribe()
    return () => { void supabase.removeChannel(channel) }
  }, [markSessionGone, pageVisible, participantId, scheduleLoad, sessionId])
  useEffect(() => {
    if (!sessionId || !participantId || (sessionChecked && !session?.status)) return
    const check = async () => {
      if (document.visibilityState === 'hidden' || navigator.onLine === false) return
      const { data, error } = await requireSupabase().from('sessions')
        .select('id,current_question_id,status,sentence_wall_enabled,danmaku_enabled,board_question_id,guidance_language,teaching_language' + (latestSession.current?.classroom_group_revision === undefined ? '' : ',classroom_group_revision'))
        .eq('id', sessionId).maybeSingle()
      if (error) return
      if (!data) {
        markSessionGone()
        return
      }
      const current = latestSession.current
      if (!current || Object.entries(data).some(([key, value]) => current[key as keyof Session] !== value)) { readCache.current.invalidate('sessions', 'questions', 'quizzes'); scheduleLoad() }
    }
    let active = true
    let timer: number
    const schedule = () => {
      const delay = realtimeReady && broadcastSync ? 75_000 + Math.random() * 30_000 : 20_000 + Math.random() * 10_000
      timer = window.setTimeout(() => { void check().finally(() => { if (active) schedule() }) }, delay)
    }
    const visible = () => { if (document.visibilityState === 'visible') void check() }
    schedule()
    document.addEventListener('visibilitychange', visible)
    return () => { active = false; window.clearTimeout(timer); document.removeEventListener('visibilitychange', visible) }
  }, [broadcastSync, markSessionGone, participantId, realtimeReady, session?.status, sessionChecked, sessionId, scheduleLoad])

  useEffect(() => {
    if (session?.status !== 'ended') return
    setMessage('')
    setError('')
    setLotteryEvent(null)
    setBuzzerEvent(null)
  }, [session?.status])

  async function toggleHand() {
    if (!participant || !participantToken || handBusy) return
    const raised = !participant.hand_raised_at
    const previousHand = participant.hand_raised_at
    participantRevision.current.changed()
    const mutationRevision = participantRevision.current.current()
    handMutation.current = true
    setHandBusy(true)
    setParticipant((current) => (
      current ? { ...current, hand_raised_at: raised ? new Date().toISOString() : null } : current
    ))
    try {
      const { data, error: handError } = await requireSupabase().functions.invoke('participant-action', {
        body: { action: 'set_hand', sessionId, participantId: participant.id, participantToken, raised },
      })
      if (handError) throw handError
      if (data?.participantState?.id === participantId && participantRevision.current.accepts(mutationRevision)) {
        participantRevision.current.changed()
        setParticipant(current => current ? { ...current, ...data.participantState } : current)
      }
    } catch {
      if (participantRevision.current.accepts(mutationRevision)) {
        participantRevision.current.changed()
        setParticipant(current => current ? { ...current, hand_raised_at: previousHand } : current)
      }
    } finally {
      readCache.current.invalidate('participants')
      handMutation.current = false
      setHandBusy(false)
    }
  }

  async function sendMessage(event: FormEvent) {
    event.preventDefault()
    const content = message.trim()
    if (!participant || session?.status !== 'active' || !content) return
    if (!danmakuOpen || messageSending.current) return
    if (!messageFitsLimit(content)) {
      setError(participantText(locale, 'limit'))
      return
    }
    setError('')
    messageSending.current = true
    try {
      setMessageBusy(true)
      const sent = await messageSubmission(content, async id => {
        const insert = requireSupabase().from('messages').insert({
          id, session_id: sessionId, participant_id: participant.id,
          participant_name: participant.name, content,
          anonymous_at_display: session?.anonymous_enabled ?? true,
        })
        if (participantToken) insert.setHeader('x-lingoact-participant-token', participantToken)
        const { error } = await insert
        // A lost acknowledgement followed by the same ID is already delivered.
        if (error && error.code !== '23505') throw error
      })
      if (sent) setMessage(current => current.trim() === content ? '' : current)
    } catch (err) {
      setError(err instanceof Error ? err.message : '送出失敗')
    } finally { messageSending.current = false; setMessageBusy(false) }
  }

  async function submitAnswer(value: string | string[]) {
    if (!participant || session?.status !== 'active' || !question || question.status !== 'active') return
    const isShortAnswer = question.type === 'short_answer'
    const answerValues = Array.isArray(value) ? value : null
    const singleValue = Array.isArray(value) ? null : value
    try {
      const insert = requireSupabase()
        .from('answers')
        .insert({
          session_id: sessionId,
          question_id: question.id,
          participant_id: participant.id,
          participant_name: participant.name,
          answer_value: isShortAnswer ? null : singleValue,
          answer_values: isShortAnswer ? null : answerValues,
          answer_text: isShortAnswer ? singleValue : null,
        })
      if (participantToken) insert.setHeader('x-lingoact-participant-token', participantToken)
      const { data, error: insertError } = await insert.select('*').single()
      if (insertError) throw insertError
      readCache.current.invalidate('answers')
      setAnswer(data as Answer)
    } catch (err) {
      setError(err instanceof Error ? err.message : '作答失敗，可能已經提交過。')
    }
  }

  async function submitReadingEvidence(quote: string, explanation: string) {
    if (!participant || !participantToken || !question) throw new Error('Please rejoin the class.')
    const { data, error } = await requireSupabase().functions.invoke('participant-action', {
      body: { action: 'submit_reading_evidence', sessionId, participantId: participant.id, participantToken, questionId: question.id, quote, explanation },
    })
    if (error) throw new Error(await edgeFunctionErrorMessage(error, 'Unable to submit.'))
    readCache.current.invalidate('answers')
    setAnswer(data.answer as Answer)
  }

  async function submitCustomQuiz(answers: QuizSubmission, composition: string) {
    if (!participant || !participantToken || !question || question.type !== 'custom_quiz') return
    setQuizBusy(true)
    setError('')
    try {
      const { data, error: submitError } = await requireSupabase().functions.invoke('participant-action', {
        body: { action: 'submit_custom_quiz', sessionId, participantId: participant.id, participantToken, questionId: question.id, answers, composition },
      })
      if (submitError) throw submitError
      if (!data?.attempt) throw new Error(data?.message || '自訂測驗送出失敗。')
      readCache.current.invalidate('answers', 'exit_tickets')
      await loadAll()
    } catch (caught) {
      setError(await participantFunctionMessage(caught, '自訂測驗送出失敗。'))
    } finally {
      setQuizBusy(false)
    }
  }

  // One coaching round. The reply is merged in rather than reloaded: the
  // student is mid-draft in a textarea, and a full refetch of the quiz would
  // reset what they have typed under their hands.
  async function askWritingCoach(itemId: string, draft: string) {
    if (!participant || !participantToken || !question || question.type !== 'custom_quiz') return
    const { data, error: askError } = await requireSupabase().functions.invoke('participant-action', {
      body: { action: 'ask_writing_coach', sessionId, participantId: participant.id, participantToken, questionId: question.id, itemId, draft },
    })
    if (askError) throw new Error(await participantFunctionMessage(askError, '教練暫時無法回覆，請再試一次。'))
    if (!data?.turn) throw new Error(data?.message || '教練暫時無法回覆，請再試一次。')
    setQuizData((current) => (current
      ? { ...current, coachTurns: [...(current.coachTurns || []), data.turn as WritingCoachTurn] }
      : current))
  }

  async function retryCustomQuiz() {
    if (!participant || !participantToken || !question || question.type !== 'custom_quiz') return
    setQuizBusy(true)
    setError('')
    try {
      const { error: retryError } = await requireSupabase().functions.invoke('participant-action', {
        body: { action: 'retry_custom_quiz_grading', sessionId, participantId: participant.id, participantToken, questionId: question.id },
      })
      if (retryError) throw retryError
      readCache.current.invalidate('answers', 'exit_tickets')
      await loadAll()
    } catch (caught) {
      setError(await participantFunctionMessage(caught, '無法重新評分。'))
    } finally {
      setQuizBusy(false)
    }
  }

  // Throws away the take so the student can go again. 錄音朗讀 is practice:
  // hear the model, hear yourself, try once more.
  // One card, marked by the server. The browser decides only when a missed
  // card comes back, never whether it was right.
  async function submitFlashcardTry(itemId: string, answerValue: string) {
    if (!participant || !participantToken || !question) throw new Error('找不到作答權限。')
    const { data, error: tryError } = await requireSupabase().functions.invoke('participant-action', {
      body: {
        action: 'submit_flashcard_try',
        sessionId,
        participantId: participant.id,
        participantToken,
        questionId: question.id,
        itemId,
        answerValue,
      },
    })
    if (tryError) throw new Error(await participantFunctionMessage(tryError, '無法送出這張卡片。'))
    return data as { correct: boolean; correctAnswer: string | null }
  }

  async function discardAudio() {
    if (!participant || !participantToken || !question) return
    setAudioBusy(true)
    setError('')
    try {
      const { data, error: discardError } = await requireSupabase().functions.invoke('participant-action', {
        body: {
          action: 'discard_recording',
          sessionId,
          participantId: participant.id,
          participantToken,
          questionId: question.id,
        },
      })
      if (discardError) throw new Error(await participantFunctionMessage(discardError, '無法重錄。'))
      if (!data?.discarded) throw new Error(data?.message || '無法重錄。')
      setAudioResponse(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '無法重錄。')
    } finally {
      setAudioBusy(false)
    }
  }

  async function submitAudio(file: File, durationMs: number) {
    if (!participant || !participantToken || !question || !['pronunciation', 'oral_response'].includes(question.type)) {
      setError('找不到錄音權限，請重新掃描 QR Code 加入場次。')
      return
    }
    setAudioBusy(true)
    setError('')
    try {
      const supabase = requireSupabase()
      const { data: prepared, error: prepareError } = await supabase.functions.invoke('participant-action', {
        body: {
          action: 'prepare_recording_upload',
          sessionId,
          participantId: participant.id,
          participantToken,
          questionId: question.id,
          fileSize: file.size,
        },
      })
      if (prepareError) throw prepareError
      if (!prepared?.recordingId || !prepared?.storagePath || !prepared?.uploadToken) {
        throw new Error(prepared?.message || '無法準備錄音上傳。')
      }
      const { error: uploadError } = await supabase.storage
        .from('lingoact-recordings')
        .uploadToSignedUrl(prepared.storagePath, prepared.uploadToken, file, { contentType: 'audio/wav' })
      if (uploadError) throw uploadError

      const { data, error: submitError } = await supabase.functions.invoke('participant-action', {
        body: {
          action: 'submit_recording',
          sessionId,
          participantId: participant.id,
          participantToken,
          questionId: question.id,
          recordingId: prepared.recordingId,
          storagePath: prepared.storagePath,
          durationMs,
        },
      })
      if (submitError) throw submitError
      if (!data?.response) throw new Error(data?.message || '錄音送出失敗。')
      readCache.current.invalidate('answers', 'exit_tickets')
      await loadAll()
    } catch (caught) {
      setError(await participantFunctionMessage(caught, '錄音送出失敗，請稍後再試。'))
    } finally {
      setAudioBusy(false)
    }
  }

  async function submitExitTicket(value: { responseText: string; rating: number }) {
    if (!participant || session?.status !== 'active' || !session.exit_ticket_prompt) return
    setExitTicketBusy(true)
    setError('')
    try {
      const { data, error: insertError } = await requireSupabase()
        .from('exit_tickets')
        .insert({
          session_id: sessionId,
          participant_id: participant.id,
          participant_name: participant.name,
          response_text: value.responseText,
          rating: value.rating,
          understanding_score: value.rating,
          engagement_score: null,
        })
        .select('*')
        .single()
      if (insertError) throw insertError
      setExitTicket(data as ExitTicket)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Exit Ticket 送出失敗，可能已經提交過。')
    } finally {
      setExitTicketBusy(false)
    }
  }

  async function claimBuzzer() {
    const currentBuzzerEvent = buzzerEvent
    if (session?.status !== 'active' || !participant || !currentBuzzerEvent || !isBuzzerAccepting(currentBuzzerEvent)) return
    setBuzzerBusy(true)
    setError('')
    try {
      const { data, error: claimError } = await requireSupabase().functions.invoke('participant-action', {
        body: {
          action: 'claim_buzzer',
          sessionId,
          participantId: participant.id,
          eventId: currentBuzzerEvent.id,
        },
      })
      if (claimError) throw claimError
      if (!data?.event) throw new Error(data?.message || '搶答失敗。')
      setBuzzerEvent(data.event as BuzzerSessionEvent)
    } catch (err) {
      setError(await participantFunctionMessage(err, '搶答失敗，請稍後再試。'))
      throw err
    } finally {
      setBuzzerBusy(false)
    }
  }

  const discussionBoards = participant && participantToken && session && boardQuestions.map(board => (
    <ParticipantBoard
      key={board.id}
      imageUrl={board.screenshot_id && board.share_screenshot ? historyScreenshots[board.screenshot_id]?.public_url ?? null : null}
      locale={locale}
      participant={participant}
      participantToken={participantToken}
      question={board}
      session={session}
    />
  ))

  if (session?.status === 'ended') {
    return (
      <main className="participant-page participant-ended-page">
        <ParticipantLanguageSwitcher teachingLanguage={teachingLanguage} locale={locale} onChange={changeLocale} />
        <SetupNotice />
        <StudentSocialLinks teachingLanguage={teachingLanguage} />
        <section className="participant-ended-hero">
          <span className="participant-ended-icon"><Confetti size={34} /></span>
          <p className="eyebrow">{participantText(locale, 'courseEnded')}</p>
          <h1>{participantText(locale, 'classDismissed')}</h1>
          <p>{participantName ? participantText(locale, 'thankYouNamed', { name: participantName }) : participantText(locale, 'thankYou')}</p>
        </section>
        {sessionSummary && (
          <section className="panel participant-summary-panel" aria-live="polite">
            <div className="participant-summary-heading">
              <span className="heading-icon"><Sparkle size={18} /></span>
              <div>
                <p className="eyebrow">{participantText(locale, 'aiSummary')}</p>
                <h2>{participantText(locale, 'todayHighlights')}</h2>
              </div>
            </div>
            <div className="participant-summary-content">
              {localizedSummary && localizedSummary.lesson_key_points.length > 0 && (
                <div className="participant-summary-section">
                  <h3><BookOpen size={18} />{participantText(locale, 'lessonKeyPoints')}</h3>
                  <ul>
                    {localizedSummary.lesson_key_points.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                </div>
              )}
              <p className="participant-summary-lead">{localizedSummary?.executive_summary}</p>
              <div className="participant-summary-section">
                <h3><BookOpen size={18} />{participantText(locale, 'learningReview')}</h3>
                <p>{localizedSummary?.learning_analysis.overall_understanding}</p>
              </div>
              {localizedSummary && localizedSummary.learning_analysis.strengths.length > 0 && (
                <div className="participant-summary-section">
                  <h3>{participantText(locale, 'strengths')}</h3>
                  <ul>
                    {localizedSummary.learning_analysis.strengths.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                </div>
              )}
              {localizedSummary && localizedSummary.learning_analysis.misconceptions.length > 0 && (
                <div className="participant-summary-section">
                  <h3>{participantText(locale, 'reviewMore')}</h3>
                  <ul>
                    {localizedSummary.learning_analysis.misconceptions.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                </div>
              )}
            </div>
          </section>
        )}
        {sharedContents.length > 0 && (
          <section className="panel participant-ended-shared-panel">
            <SharedContentPanel
              contents={sharedContents}
              defaultExpanded
              heading={participantText(locale, 'sharedResources')}
              locale={locale}
            />
          </section>
        )}
        {discussionBoards}
        {/* Files stay downloadable after class until the presenter deletes the session. */}
        <ParticipantSharedFiles locale={locale} sessionId={sessionId} live={false} />
        <ParticipantQuestionHistory
          flashcardStrokePractice={flashcardStrokePractice}
          strokePractice={strokePractice}
          analyses={questionAnalyses}
          teachingCredentials={participant && participantToken ? { sessionId, participantId: participant.id, participantToken } : undefined}
          answers={historyAnswers}
          audioResponses={historyAudioResponses}
          defaultExpandAll
          loadingQuestionIds={historyLoadingQuestionIds}
          listeningClips={historyListeningClips}
          locale={locale}
          questions={historyQuestions}
          quizData={historyQuizData}
          screenshots={historyScreenshots}
          passages={historyPassages}
          unlimitedListening
          onLoadDetails={loadHistoryDetails}
        />
      </main>
    )
  }

  if (sessionChecked && !session) {
    return (
      <main className="participant-page participant-ended-page">
        <ParticipantLanguageSwitcher teachingLanguage={teachingLanguage} locale={locale} onChange={changeLocale} />
        <SetupNotice />
        <section className="participant-ended-hero">
          <span className="participant-ended-icon"><Waves size={34} /></span>
          <h1>{participantText(locale, 'sessionGoneTitle')}</h1>
          <p>{participantText(locale, 'sessionGoneMessage')}</p>
        </section>
      </main>
    )
  }

  return (
    <main className="participant-page">
      <ParticipantLanguageSwitcher teachingLanguage={teachingLanguage} locale={locale} onChange={changeLocale} />
      <SetupNotice />
      <StudentSocialLinks teachingLanguage={teachingLanguage} />
      <header className="participant-header">
        <h1>
          <strong>{participant?.name || participantText(locale, 'attendee')}</strong>{participantText(locale, 'welcomeToSession', { title: session?.title || participantText(locale, 'session') })}
        </h1>
        {participant && participantToken && (
          <div className="participant-header-side">
            {(standing || myGroup) && (
              <div className="participant-standing">
                {standing && <>
                <span className="participant-score" title={participantText(locale, 'standingScore')}>
                  {standing.score} {participantText(locale, 'standingPoints')}
                </span>
                <span className="participant-rank">
                  {participantText(locale, 'standingRank')} {standing.rank}/{standing.classSize}
                </span>
                {standing.badges.length > 0 && (
                  <span
                    className="participant-badges"
                    title={standing.badges.map((badge) => `${badge.label}：${badge.detail}`).join('\n')}
                  >
                    {standing.badges.map((badge) => <span key={badge.key}>{badge.icon}</span>)}
                  </span>
                )}
                </>}
                {myGroup && (
                  <span className="participant-group-standing">
                    <span aria-hidden="true">{myGroup.icon}</span><strong>{myGroup.name}</strong>
                    {groupRank && <span>{groupText(locale, '平均')} {new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(groupRank.average)}
                      {' · '}{groupText(locale, '組排名')} {groupRank.rank}/{groupRank.total}</span>}
                  </span>
                )}
              </div>
            )}
            <button
              aria-pressed={Boolean(participant.hand_raised_at)}
              className={`participant-hand${participant.hand_raised_at ? ' is-raised' : ''}`}
              disabled={handBusy}
              type="button"
              onClick={() => void toggleHand()}
            >
              <Hand size={18} />
              {participantText(locale, participant.hand_raised_at ? 'handLower' : 'handRaise')}
            </button>
          </div>
        )}
      </header>
      {participantId && participantToken && groupState?.round && session?.status === 'active' && (
        <ParticipantGroupChoice key={groupState.round} state={groupState} participantId={participantId} locale={locale} onChoose={chooseClassroomGroup} />
      )}
      {onBreak && (
        <section className="panel participant-break" aria-live="polite">
          <span className="participant-break-icon"><Coffee size={26} /></span>
          <div>
            <h2>{participantText(locale, 'onBreak')}</h2>
            <p>{participantText(locale, 'teacherAway')}</p>
          </div>
        </section>
      )}
      {session && (
        <ParticipantInterpretationAudio
          enabled={session.interpretation_enabled && session.interpretation_audio_enabled}
          languages={teachingLanguage === 'guoyu' ? session.interpretation_languages?.filter((language) => language === 'en') : session.interpretation_languages}
          sessionId={sessionId}
          locale={locale}
        />
      )}
      <ParticipantSharedFiles locale={locale} sessionId={sessionId} />
      {(question?.type === 'file_upload' || question?.type === 'drawing') && participant && participantToken && (
        <ParticipantFileUpload
          active={question.status === 'active'}
          imageUrl={screenshot?.public_url || null}
          // A new question is a new sheet of paper. This panel is the same
          // component all lesson with only the question id changing, so without
          // its own identity it kept the last question's state and opened on
          // 你送出的作答 instead of a blank canvas.
          key={question.id}
          locale={locale}
          mode={question.type === 'drawing' ? 'drawing' : 'upload'}
          participantId={participant.id}
          participantToken={participantToken}
          promptText={question.translations?.adapted?.prompt_text || question.prompt_text}
          questionId={question.id}
          sessionId={sessionId}
          wantsCaption={question.wants_caption}
        />
      )}
      {session?.exit_ticket_prompt && session.exit_ticket_category && (
        <div className="participant-exit-ticket-priority">
          <ExitTicketForm
            busy={exitTicketBusy}
            category={session.exit_ticket_category}
            teachingLanguage={session.teaching_language}
            prompt={exitTicketPrompt(session, locale) || ''}
            ticket={exitTicket}
            locale={locale}
            onSubmit={submitExitTicket}
          />
        </div>
      )}
      <SharedContentPanel contents={sharedContents} locale={locale} />
      {/* Keep one permanent reconciliation anchor for the current teaching
          round. During the initial participant load, session, participant and
          question arrive in separate updates; inserting this section directly
          among the page's many optional siblings could leave an earlier copy
          behind. The stable slot makes replacement happen inside one parent. */}
      <div className="participant-teaching-context-slot" data-question-id={question?.id || undefined}>
        {question?.teaching_mode && participant && participantToken && <ParticipantTeachingContext
          question={question} sessionId={sessionId} participantId={participant.id} participantToken={participantToken} locale={locale}
          active={session?.status === 'active' && question.status === 'active'} />}
      </div>
      {/* The passage and its picture come before the questions, because the
          questions are about them — and a student scrolling past the questions
          to find the text is being asked to answer from memory. */}
      {passage && question?.teaching_mode === 'reading_evidence' ? (
        <ReadingEvidence key={question.id} body={passage.body} prompt={question.prompt_text || ''}
          active={question.status === 'active' && session?.status === 'active'} answer={answer}
          english={locale === 'en'} onSubmit={submitReadingEvidence} />
      ) : passage && (
        <ReadingPassageView
          strokePractice={strokePractice}
          englishGlossOption={teachingLanguage === 'guoyu'}
          learningCredentials={participantId && participantToken ? { sessionId, participantId, participantToken } : undefined}
          activeCue={readingCue}
          cues={question?.karaoke_cues}
          imageUrl={passageImageUrl}
          locale={locale}
          // Under an unfinished quiz the glosses are the answer key, so they
          // wait. 'submitted' and 'failed' are both ends of the line — nothing
          // more is coming — and a stopped question is over for everyone.
          locked={question?.type === 'custom_quiz'
            && question.status === 'active'
            && quizData?.attempt?.status !== 'graded'
            && quizData?.attempt?.status !== 'submitted'
            && quizData?.attempt?.status !== 'failed'}
          passage={passage}
          // The same passage, read aloud. It belongs in the reader rather than
          // above it, beside the switches that also act on this one text.
          player={listeningClip && question ? (
            <ListeningPlayer
              clip={listeningClip}
              karaokeCues={question.karaoke_cues}
              locale={locale}
              questionId={question.id}
              readingFontUrl={question.reading_font_url}
              readingRuby={question.reading_ruby}
              readingWords={question.reading_words}
              replayLimit={question.replay_limit}
              variant="inline"
              onActiveCue={setReadingCue}
            />
          ) : null}
        />
      )}

      {/* Some activities draw the capture themselves, in the place it belongs
          to — above a passage, behind a board, under the pins. This is for the
          ones that do not, and it has to stay out of their way: every type
          listed here was drawing the same screenshot from the same question
          twice, once by its own component and once here. */}
      {supportingScreen && <img alt={participantText(locale, 'imageAlt')} className="participant-image" src={supportingScreen.public_url} />}
      {screenshot && !passage && question?.type !== 'file_upload' && question?.type !== 'drawing' && question?.type !== 'hotspot' && question?.type !== 'board' && (
        <img alt={participantText(locale, 'imageAlt')} className="participant-image" src={screenshot.public_url} />
      )}
      {listeningClip && question && !passage && (
        <ListeningPlayer
          clip={listeningClip}
          questionId={question.id}
          replayLimit={question.replay_limit}
          variant={question.type === 'pronunciation' ? 'model' : 'listening'}
          prompt={question.type === 'custom_quiz'
            ? null
            : question.prompt_text}
          readingFontUrl={question.reading_font_url}
          readingRuby={question.reading_ruby}
          readingWords={question.reading_words}
          karaokeCues={question.karaoke_cues}
          locale={locale}
        />
      )}
      {/* A board is its own panel. It draws the teacher's topic and the
          capture already, so a question panel above it repeats both — and
          repeats the topic in the language it was written in rather than the
          one this student is reading, because the board heading is translated
          and a stored title is not. */}
      {question?.teaching_mode === 'pair' || question?.teaching_mode === 'reading_evidence' || question?.type === 'board' ? null : question?.type === 'custom_quiz' ? (quizData?.quiz?.question_id === question.id ? (
        quizData.quiz.original_exam
          ? <ParticipantOriginalExam key={`${question.id}:${participantId}`} data={quizData} locale={locale} draftOwner={participantId} busy={quizBusy} deadline={answerDeadline(question)} closed={question.status !== 'active'} onSubmit={submitCustomQuiz} />
          : typeof quizData.quiz.survey_description === 'string'
          ? <ParticipantSurvey key={question.id} data={quizData} busy={quizBusy} locale={locale} closed={question.status !== 'active'} deadline={answerDeadline(question)} onSubmit={responses => submitCustomQuiz(responses, '')} />
          : quizData.quiz.requested_type === 'flashcard'
          ? <ParticipantFlashcards strokePractice={flashcardStrokePractice} learningCredentials={participantId && participantToken ? { sessionId, participantId, participantToken } : undefined} key={question.id} active={question.status === 'active'} cardFontUrl={question?.card_font_url} data={quizData} locale={locale} onTry={submitFlashcardTry} />
          : <ParticipantCustomQuiz adaptedPrompt={quizData.quiz.interaction_mode && quizData.items.length === 1 ? question.translations?.adapted?.prompt_text : undefined} levelCode={session?.level_code} assessmentDeadline={answerDeadline(question)} assessmentClosed={question.status !== 'active'} strokeCredentials={strokePractice && participantId && participantToken ? { sessionId, participantId, participantToken } : undefined} key={question.id} data={quizData} busy={quizBusy} locale={locale} onAskCoach={askWritingCoach} onRetry={retryCustomQuiz} onSubmit={submitCustomQuiz} />
      ) : (
        <section className="panel participant-question quiz-loading-panel" aria-live="polite">
          <h2>{participantText(locale, 'customQuiz')}</h2>
          <p className={quizLoadError ? 'error' : 'muted'}>{uiText(quizLoadError || participantText(locale, 'preparingQuestions'))}</p>
          {quizLoadError && <button type="button" onClick={() => void loadAll()}>{participantText(locale, 'tryAgain')}</button>}
        </section>
      )) : <ParticipantQuestionView
        answer={answer}
        hotspotCredentials={participantId && participantToken ? { sessionId, participantId, participantToken } : undefined}
        sessionActive={session?.status === 'active'}
        imageUrl={screenshot?.public_url || null}
        audioBusy={audioBusy}
        audioResponse={audioResponse}
        question={question}
        locale={locale}
        onSubmit={submitAnswer}
        onDiscardAudio={discardAudio}
        onSubmitAudio={submitAudio}
      />}
      {discussionBoards}
      <ParticipantQuestionHistory
        flashcardStrokePractice={flashcardStrokePractice}
        strokePractice={strokePractice}
        analyses={questionAnalyses}
        teachingCredentials={participant && participantToken ? { sessionId, participantId: participant.id, participantToken } : undefined}
        activeQuestionId={question?.id}
        answers={historyAnswers}
        audioResponses={historyAudioResponses}
        loadingQuestionIds={historyLoadingQuestionIds}
        listeningClips={historyListeningClips}
        locale={locale}
        questions={historyQuestions}
        quizData={historyQuizData}
        screenshots={historyScreenshots}
        passages={historyPassages}
        onLoadDetails={loadHistoryDetails}
      />
      {/* Comments remain independent of answer progress and transient teacher
          Presence. Only the stored classroom switch controls whether to send. */}
      <form className={`panel message-form${danmakuOpen ? '' : ' is-closed'}`} onSubmit={sendMessage}>
        <label>
          {participantText(locale, 'sendFeedback')}
          <textarea
            disabled={!danmakuOpen}
            value={message}
            maxLength={MESSAGE_MAX_RAW_CHARACTERS}
            onChange={(event) => {
              setMessage(event.target.value)
              if (error) setError('')
            }}
            placeholder={participantText(locale, danmakuOpen ? 'messagePlaceholder' : 'danmakuClosed')}
          />
        </label>
        <p className={`message-limit${message && !messageFitsLimit(message) ? ' over-limit' : ''}`}>
          {danmakuOpen ? participantText(locale, 'limit') : participantText(locale, 'danmakuClosed')}
          {danmakuOpen && message && ` · ${participantText(locale, 'used')} ${Math.ceil(messageUsage(message).units)}/${MESSAGE_MAX_DENSE_CHARACTERS}`}
        </p>
        {error && <p className="error">{uiText(error)}</p>}
        <button disabled={messageBusy || !danmakuOpen || !message.trim() || !messageFitsLimit(message)} type="submit"><PaperPlaneTilt size={18} />{participantText(locale, 'send')}</button>
      </form>
      <LotteryOverlay event={lotteryEvent} participantId={participant?.id} />
      <BuzzerOverlay
        busy={buzzerBusy}
        event={buzzerEvent}
        participantId={participant?.id}
        onBuzz={claimBuzzer}
      />
    </main>
  )
}
