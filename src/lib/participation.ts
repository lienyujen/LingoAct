import { presenterLookup } from './presenterI18n'
import type { PresenterT } from './presenterI18n'
import type { Answer, AudioResponse, BoardPost, FileResponse, Message, Participant, Question, QuizAttempt } from '../types'

// One definition of "how involved was this student", shared by the live roster
// and the exported report so the two can never disagree.
//
// The numbers are deliberately plain arithmetic rather than a weighting anyone
// would have to take on trust: a teacher asked why someone scored 85 should be
// able to point at the rows that produced it.

export type BadgeKey = 'perfect' | 'quick' | 'accurate' | 'vocal' | 'focused'

export type Badge = {
  key: BadgeKey
  icon: string
  label: string
  detail: string
}

const BADGE_POINTS = 15

export type ParticipationRow = {
  participant: Participant
  score: number
  badges: Badge[]
  answeredQuestionIds: Set<string>
  answerCount: number
  messageCount: number
  gradedCount: number
  correctCount: number
  quickCount: number
  buzzerWins: number
  // Average AI mark across the upload questions this student was marked on,
  // and how many of those there were. Null before anything has been marked.
  uploadScore: number | null
  uploadCount: number
  unfocusedMs: number
  focusStreakMs: number
  onlineMs: number
}

export type ParticipationQuiz = Pick<QuizAttempt, 'question_id' | 'participant_id' | 'submitted_at' | 'status' | 'total_score' | 'max_score'>
export type ParticipationUpload = Pick<FileResponse, 'question_id' | 'participant_id' | 'submitted_at' | 'analysis_status' | 'analysis_json'>
export type ParticipationAudio = Pick<AudioResponse, 'question_id' | 'participant_id' | 'score' | 'analysis_status'>
export type ParticipationPost = Pick<BoardPost, 'question_id' | 'participant_id' | 'deleted_at' | 'reply_to'>

type Input = {
  endedAt?: string | null
  participants: Participant[]
  questions: Question[]
  answers: Answer[]
  messages: Message[]
  quizAttempts: ParticipationQuiz[]
  audioMarks?: ParticipationAudio[]
  surveyQuestionIds?: string[]
  // Wins from the buzzer round, which live in session_events rather than in
  // answers — being first on the buzzer is the same kind of quick as being
  // first to submit.
  buzzerWins?: Map<string, number>
  // Marked uploads. Only rows the presenter actually paid to mark carry a
  // score, so an unmarked class simply scores as it did before.
  uploadMarks?: ParticipationUpload[]
  // Cards on a 討論板. They are answers — a student who put three things on the
  // wall has taken part in that question — but they live in their own table, so
  // without them the roster reported everyone as 未作答 no matter how much they
  // had written.
  boardPosts?: ParticipationPost[]
}

// Questions a student could actually have answered. A screen that was only
// pushed out asks nothing, so counting it would punish everyone equally.
const answerableTypes = new Set(['poll', 'multiple_choice', 'true_false', 'short_answer', 'pronunciation', 'oral_response', 'custom_quiz', 'file_upload'])

export function questionExpectsAnswer(question: Question) {
  return answerableTypes.has(question.type)
}

export function answerableQuestions(questions: Question[]) {
  return questions.filter(questionExpectsAnswer)
}

// The badge wording is prose about a student, so it takes the teacher's own
// lookup. It defaults to Chinese for the Excel export, whose every heading is
// Chinese: a workbook half in one language reads worse than one wholly in it.
export function participationRows(input: Input, t: PresenterT = presenterLookup('zh-TW')): ParticipationRow[] {
  const surveys = new Set(input.surveyQuestionIds || [])
  const assignments = answerableQuestions(input.questions).filter(question => !surveys.has(question.id)
    && question.status !== 'draft' && (input.endedAt || question.status === 'stopped' || question.status === 'closed'))
  const liveHotspots = new Set(input.questions.filter(question => question.hotspot_live).map(question => question.id))

  // Being among the first to answer is the part of "keen" that a raw count
  // misses, so the earliest few on each question are noted.
  const quickByParticipant = new Map<string, number>()
  const byQuestion = new Map<string, Answer[]>()
  for (const answer of input.answers) {
    if (liveHotspots.has(answer.question_id) || surveys.has(answer.question_id)) continue
    if (!byQuestion.has(answer.question_id)) byQuestion.set(answer.question_id, [])
    byQuestion.get(answer.question_id)?.push(answer)
  }
  for (const list of byQuestion.values()) {
    const ordered = [...list].sort((a, b) => a.submitted_at.localeCompare(b.submitted_at))
    for (const answer of ordered.slice(0, 3)) {
      quickByParticipant.set(answer.participant_id, (quickByParticipant.get(answer.participant_id) || 0) + 1)
    }
  }

  const messageCounts = new Map<string, number>()
  for (const message of input.messages) {
    messageCounts.set(message.participant_id, (messageCounts.get(message.participant_id) || 0) + 1)
  }

  const quizByParticipant = new Map<string, { score: number; max: number }>()
  for (const attempt of input.quizAttempts) {
    if (attempt.status !== 'graded' || attempt.total_score === null) continue
    const current = quizByParticipant.get(attempt.participant_id) || { score: 0, max: 0 }
    current.score += attempt.total_score
    current.max += attempt.max_score || 0
    quizByParticipant.set(attempt.participant_id, current)
  }

  // A student who photographed three pages carries the same mark on all three
  // rows, so each question counts once: an essay is one score, not three.
  const spokenScores = new Map<string, { total: number; count: number }>()
  for (const mark of input.audioMarks || []) {
    if (mark.analysis_status !== 'success' || typeof mark.score !== 'number' || !Number.isFinite(mark.score)) continue
    const previous = spokenScores.get(mark.participant_id) || { total: 0, count: 0 }
    spokenScores.set(mark.participant_id, { total: previous.total + mark.score, count: previous.count + 1 })
  }
  const uploadByParticipant = new Map<string, { total: number; count: number }>()
  const countedUploads = new Set<string>()
  for (const mark of input.uploadMarks || []) {
    if (mark.analysis_status !== 'success') continue
    const marked = mark.analysis_json?.score
    if (typeof marked !== 'number') continue
    const key = `${mark.participant_id}:${mark.question_id}`
    if (countedUploads.has(key)) continue
    countedUploads.add(key)
    const current = uploadByParticipant.get(mark.participant_id) || { total: 0, count: 0 }
    current.total += marked
    current.count += 1
    uploadByParticipant.set(mark.participant_id, current)
  }

  return input.participants.map((participant) => {
    const own = input.answers.filter((answer) => answer.participant_id === participant.id)
    const answeredQuestionIds = new Set(own.map((answer) => answer.question_id))
    for (const attempt of input.quizAttempts) {
      if (attempt.participant_id === participant.id) answeredQuestionIds.add(attempt.question_id)
    }
    // A card on the wall counts as having taken part, and one they deleted does
    // not — the same rule the posting limit uses, so what the roster says and
    // what the student's own page says about their allowance always agree.
    // Replies are excluded for the same reason they do not count against the
    // limit: answering someone else is not answering the question.
    for (const post of input.boardPosts || []) {
      if (post.participant_id !== participant.id) continue
      if (post.deleted_at || post.reply_to) continue
      answeredQuestionIds.add(post.question_id)
    }
    // Answering the question is one thing; answering a classmate is another,
    // and it is the half of a discussion that does not happen on its own. Worth
    // points of its own, therefore, rather than being folded into the card
    // count above — which deliberately ignores replies, because a reply is not
    // a contribution to the topic.
    const replyCount = (input.boardPosts || []).filter((post) => (
      post.participant_id === participant.id && post.reply_to && !post.deleted_at
    )).length
    const gradedCount = own.filter((answer) => answer.is_correct !== null).length
    const correctCount = own.filter((answer) => answer.is_correct === true).length
    const messageCount = messageCounts.get(participant.id) || 0
    const quickCount = quickByParticipant.get(participant.id) || 0
    const buzzerWins = input.buzzerWins?.get(participant.id) || 0
    const unfocusedMs = participant.unfocused_ms || 0
    // The longest unbroken stretch with the page in front of them; leaving
    // starts it over, so this is not the same as "not away for long overall".
    const focusStreakMs = participant.focus_streak_ms || 0
    const onlineMs = Math.max(0, new Date(participant.last_seen_at).getTime() - new Date(participant.joined_at).getTime())
    const quiz = quizByParticipant.get(participant.id)
    const upload = uploadByParticipant.get(participant.id)
    const uploadScore = upload ? Math.round(upload.total / upload.count) : null

    let score = 0
    // A live hotspot is scored by the teacher's areas. Its archived pins
    // still belong in the participation record.
    score += [...answeredQuestionIds].filter(id => !liveHotspots.has(id) && !surveys.has(id)).length * 10
    score += correctCount * 5
    score += quickCount * 5
    score += buzzerWins * 5
    score += Math.min(messageCount * 2, 20)
    // Capped for the same reason danmaku is: without a ceiling the quickest way
    // to the top of the list is thirty one-word replies, which is the opposite
    // of what paying for replies is meant to encourage.
    score += Math.min(replyCount * 2, 30)
    if (quiz && quiz.max > 0) score += Math.round((quiz.score / quiz.max) * 20)
    // A marked upload is worth what a quiz is worth, on the same 20-point
    // scale, so a class assessed on paper is not scored lower than one
    // assessed on screen. Correct uploads also reach correctCount through the
    // answer row the marker writes back, the same as any other question.
    if (uploadScore !== null) score += Math.round((uploadScore / 100) * 20)
    const speaking = spokenScores.get(participant.id)
    if (speaking) score += Math.round(speaking.total / (speaking.count * 5))
    // Attention is worth acknowledging in both directions, but only once the
    // student has been present long enough for the figure to mean anything.
    const endedAt = input.endedAt || participant.removed_at
    const absenceMs = endedAt ? Math.max(0, Date.parse(endedAt) - Date.parse(participant.last_seen_at) - 75_000) : 0
    if (onlineMs + absenceMs >= 10 * 60_000 && unfocusedMs + absenceMs >= 10 * 60_000) score -= 10
    else if (focusStreakMs >= 10 * 60_000) score += 10

    const badges: Badge[] = []
    const assigned = assignments.filter(question => !question.target_participant_ids || question.target_participant_ids.includes(participant.id))
    const askedCount = assigned.length
    if (askedCount >= 3 && assigned.every(question => answeredQuestionIds.has(question.id))) {
      badges.push({ key: 'perfect', icon: '🏅', label: t('badgePerfect'), detail: t('badgePerfectDetail', { n: askedCount }) })
    }
    if (quickCount >= 3 || buzzerWins >= 2) {
      const detail = [
        quickCount >= 3 ? t('badgeQuickFirst', { n: quickCount }) : '',
        buzzerWins >= 2 ? t('badgeQuickBuzz', { n: buzzerWins }) : '',
      ].filter(Boolean).join('、')
      badges.push({ key: 'quick', icon: '⚡', label: t('badgeQuick'), detail })
    }
    if (gradedCount >= 3 && correctCount / gradedCount >= 0.8) {
      badges.push({ key: 'accurate', icon: '🎯', label: t('badgeAccurate'), detail: t('badgeAccurateDetail', { correct: correctCount, total: gradedCount }) })
    }
    if (messageCount > 4) {
      badges.push({ key: 'vocal', icon: '💬', label: t('badgeVocal'), detail: t('badgeVocalDetail', { n: messageCount }) })
    }
    if (focusStreakMs >= 10 * 60_000) {
      badges.push({ key: 'focused', icon: '👀', label: t('badgeFocused'), detail: t('badgeFocusedDetail', { n: Math.floor(focusStreakMs / 60_000) }) })
    }
    score += badges.length * BADGE_POINTS

    return {
      participant,
      score: Math.max(0, score),
      badges,
      answeredQuestionIds,
      answerCount: answeredQuestionIds.size,
      messageCount,
      gradedCount,
      correctCount,
      quickCount,
      buzzerWins,
      uploadScore,
      uploadCount: upload?.count || 0,
      unfocusedMs,
      focusStreakMs,
      onlineMs,
    }
  })
}

// Buzzer results are session events rather than answers, so both callers build
// the tally the same way here instead of each counting them their own way.
export function buzzerWinsFrom(events: Array<{ event_type: string; payload: Record<string, unknown> | null }>) {
  const wins = new Map<string, number>()
  for (const event of events) {
    if (event.event_type !== 'buzzer') continue
    const winnerId = event.payload?.winner_id
    if (typeof winnerId !== 'string') continue
    wins.set(winnerId, (wins.get(winnerId) || 0) + 1)
  }
  return wins
}

export function badgeText(badges: Badge[]) {
  return badges.map((badge) => `${badge.icon}${badge.label}`).join(' ')
}
