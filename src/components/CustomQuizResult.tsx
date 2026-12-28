import { GUOYU_WRITING_PROCESS } from '../../supabase/functions/_shared/guoyu-writing-process'
import { READ_WRITE } from '../../supabase/functions/_shared/guoyu-read-write'
import { guoyuWritingRubric } from '../../supabase/functions/_shared/guoyu-writing-rubric'
import { uiText } from '../lib/uiText'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowsOut, Brain, Check, CircleNotch, Clock, FloppyDisk, Play, Plus, Sparkle, Square, Trash, X } from '@phosphor-icons/react'
import type { PresenterQuizResults, Question, QuizItemAnswer, WritingReviewSaveInput } from '../types'
import { usePresenterLocale, usePresenterText } from '../lib/presenterI18n'
import { localizedFeedback } from '../lib/localizedContent'
import { RevisedWriting } from './RevisedWriting'
import { QuestionActivityStatus } from './QuestionActivityStatus'
import { InteractionResults } from './InteractionResults'
import { ListeningPlayer } from './ListeningPlayer'
import { ReadingPassageView } from './ReadingPassageView'
import { QuizItemResponses } from './QuizItemResponses'
import { SurveyResponses } from './SurveyResponses'
import { classroomMessage } from '../lib/classroomMessages'

type Props = {
  anonymousEnabled: boolean
  writingContext?: { track: string | null; framework: string | null; level: string | null }
  question: Question
  results: PresenterQuizResults | null
  onlineCount: number
  isCurrentQuestion: boolean
  onUpdateAnswer: (itemId: string, acceptedAnswers: string[]) => Promise<void>
  // 寫作教練 only: read one student's writing and leave feedback on it.
  onReviewWriting: (attemptId: string, force: boolean) => Promise<void>
  // The teacher's final word on the mark and feedback, whether or not they
  // asked the AI to take a first pass.
  onSaveWritingReview: (input: WritingReviewSaveInput) => Promise<void>
  // 單字卡 only: drop a card, or ask for more from the same screenshot.
  onEditDeck: (input: { removeItemId?: string; addCount?: number }) => Promise<void>
  onActivateQuestion: (questionId: string) => Promise<void>
  // The same pair the plain question panel carries, for the same reason: a
  // quiz is stopped and reopened where it is shown, not from 課堂收尾.
  onStopQuestion: () => Promise<void>
  onResumeQuestion: () => Promise<void>
}

export type QuizReviewProps = {
  anonymousEnabled?: boolean
  // Hidden by default: the presenter reviews these on a screen the class can see.
  showAnswers: boolean
  // A writing exercise has no answer key to reveal or correct, so the review
  // list becomes a plain reading of the fields the class was given.
  writing: boolean
  busyItemId: string
  draftAnswers: Record<string, string>
  results: PresenterQuizResults
  onDraftChange: (itemId: string, value: string) => void
  onUpdateAnswer: (itemId: string, acceptedAnswers: string[]) => Promise<void>
}

function acceptedAnswersFor(results: PresenterQuizResults, itemId: string) {
  return results.keys.find((key) => key.item_id === itemId)?.accepted_answers || []
}

export function QuizAnswerEditor({ showAnswers, writing, busyItemId, draftAnswers, results, onDraftChange, onUpdateAnswer, anonymousEnabled = true }: QuizReviewProps) {
  const t = usePresenterText()
  const locale = usePresenterLocale()
  const [namesVisible, setNamesVisible] = useState<boolean | null>(null)
  return (
    <div className="presenter-quiz-review-list">
      {!writing && <label className="show-answers-toggle"><input type="checkbox" checked={namesVisible ?? !anonymousEnabled} onChange={event => setNamesVisible(event.target.checked)} />{classroomMessage(locale, 'showNames')}</label>}
      {results.items.map((item, index) => {
        const acceptedAnswers = acceptedAnswersFor(results, item.id)
        return (
          <article className="presenter-quiz-review-item" key={item.id}>
            <div className="presenter-quiz-question-heading">
              <span>{index + 1}</span>
              <strong>{item.prompt_text}</strong>
              {!writing && <small>{t('points', { n: item.points })}</small>}
            </div>
            {!writing && <QuizItemResponses results={results} itemId={item.id} anonymousEnabled={!(namesVisible ?? !anonymousEnabled)} />}
            {writing ? null : item.type === 'matching' ? (
              !showAnswers ? (
                <p className="muted presenter-answer-hidden">{t('matchingAnswerHidden')}</p>
              ) : (
                <div className="presenter-quiz-pairs">
                  {item.pair_prompts.map((prompt, pairIndex) => (
                    <div className="presenter-quiz-pair" key={prompt}>
                      <span>{prompt}</span>
                      <strong>{acceptedAnswers[pairIndex] || '—'}</strong>
                    </div>
                  ))}
                </div>
              )
            ) : item.option_images?.length === item.options.length && item.options.length > 0 ? (
              // 圖片排序. There is no reference answer to type here — the
              // sequence is the answer, and it only means anything as pictures.
              !showAnswers ? (
                <p className="muted presenter-answer-hidden">{t('orderAnswerHidden')}</p>
              ) : (
                <ol className="presenter-quiz-panels">
                  {acceptedAnswers.map((value, panelIndex) => (
                    <li key={value}>
                      <span>{panelIndex + 1}</span>
                      <img alt="" src={item.option_images[item.options.indexOf(value)]} />
                    </li>
                  ))}
                </ol>
              )
            ) : item.type === 'multiple_choice' ? (
              <div className="presenter-quiz-options">
                {item.options.map((option) => {
                  const selected = showAnswers && acceptedAnswers.includes(option)
                  return (
                    <button
                      className={selected ? 'selected' : ''}
                      disabled={busyItemId === item.id}
                      key={option}
                      type="button"
                      onClick={() => void onUpdateAnswer(item.id, [option])}
                    >
                      <span className="presenter-answer-marker">{selected && <Check size={16} />}</span>
                      <span>{option}</span>
                    </button>
                  )
                })}
              </div>
            ) : !showAnswers ? (
              <p className="muted presenter-answer-hidden">{t('referenceAnswerHidden')}</p>
            ) : (
              <div className="presenter-reference-answer">
                <label htmlFor={`quiz-key-${item.id}`}>{t('referenceAnswerLabel')}</label>
                <textarea
                  id={`quiz-key-${item.id}`}
                  value={draftAnswers[item.id] ?? acceptedAnswers.join('\n')}
                  onChange={(event) => onDraftChange(item.id, event.target.value)}
                />
                <button
                  disabled={busyItemId === item.id || !(draftAnswers[item.id] ?? acceptedAnswers.join('\n')).trim()}
                  type="button"
                  onClick={() => void onUpdateAnswer(item.id, (draftAnswers[item.id] ?? acceptedAnswers.join('\n')).split('\n').map((answer) => answer.trim()).filter(Boolean))}
                >
                  <FloppyDisk size={16} />{t('saveReferenceAnswer')}
                </button>
              </div>
            )}
          </article>
        )
      })}
    </div>
  )
}

export function CustomQuizResult({ anonymousEnabled, writingContext, question, results, onlineCount, isCurrentQuestion, onUpdateAnswer, onReviewWriting, onSaveWritingReview, onEditDeck, onActivateQuestion, onStopQuestion, onResumeQuestion }: Props) {
  const t = usePresenterText()
  const locale = usePresenterLocale()
  const [expanded, setExpanded] = useState(false)
  const [readingCue, setReadingCue] = useState(-1)
  const [toggling, setToggling] = useState(false)
  const [busyItemId, setBusyItemId] = useState('')
  const [reviewingId, setReviewingId] = useState('')
  const [savingReviewId, setSavingReviewId] = useState('')
  const [reviewDraft, setReviewDraft] = useState<{
    attemptId: string
    score: string
    overall: string
    fields: Record<string, string>
  } | null>(null)
  const [reviewProgress, setReviewProgress] = useState({ done: 0, total: 0 })
  const [deckBusy, setDeckBusy] = useState('')
  const [deckError, setDeckError] = useState('')

  async function runDeck(label: string, input: { removeItemId?: string; addCount?: number }) {
    setDeckBusy(label)
    setDeckError('')
    try {
      await onEditDeck(input)
    } catch (caught) {
      setDeckError(caught instanceof Error ? caught.message : t('deckEditFailed'))
    } finally {
      setDeckBusy('')
    }
  }
  async function runActivateDeck() {
    setDeckBusy('activate')
    setDeckError('')
    try {
      await onActivateQuestion(question.id)
    } catch (caught) {
      setDeckError(caught instanceof Error ? caught.message : t('actionFailed'))
    } finally {
      setDeckBusy('')
    }
  }
  const [error, setError] = useState('')
  const [draftAnswers, setDraftAnswers] = useState<Record<string, string>>({})
  // Off by default: this panel is on the screen the class is looking at.
  const [showAnswers, setShowAnswers] = useState(false)
  const [selectedAttemptId, setSelectedAttemptId] = useState('')

  useEffect(() => {
    if (!expanded) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [expanded])

  if (!results || (results.quiz && results.quiz.question_id !== question.id)) {
    return <section className="panel result-panel"><p className="muted">{t('loadingQuiz')}</p></section>
  }
  if (!results.quiz) {
    return <section className="panel result-panel"><p className="muted">{t('quizGenerating')}</p></section>
  }
  // 寫作教練 is marked only when the teacher asks for it, so an empty score is
  // still a valid submitted piece rather than one stuck waiting in a grading
  // queue. Its own controls below handle the optional mark.
  const flashcard = results.quiz.requested_type === 'flashcard'
  const pictureOrdering = results.quiz.requested_type === 'picture_ordering'
  const pictureWriting = results.quiz.requested_type === 'picture_writing'
  const readWrite = results.quiz.requested_type === READ_WRITE
  const writingProcess = results.quiz.requested_type === GUOYU_WRITING_PROCESS
  const compareDrafts = readWrite || (writingProcess && results.quiz.coaching === true)
  const coaching = results.quiz.coaching === true
  const coachTurns = results.coachTurns || []
  const unreviewed = results.attempts.filter((attempt) => !attempt.feedback?.zh_tw && attempt.total_score === null)

  async function reviewOne(attemptId: string, force: boolean) {
    setReviewingId(attemptId)
    setError('')
    try {
      await onReviewWriting(attemptId, force)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('markFailed'))
    } finally {
      setReviewingId('')
    }
  }

  // One request per student rather than one for the class: thirty pieces of
  // writing in a single call would outlive the function that sent it.
  async function reviewAll() {
    setReviewingId('all')
    setError('')
    const pending = [...unreviewed]
    for (const [index, attempt] of pending.entries()) {
      setReviewProgress({ done: index, total: pending.length })
      try {
        await onReviewWriting(attempt.id, false)
      } catch {
        // Recorded against that student; the rest of the class still gets read.
      }
    }
    setReviewProgress({ done: 0, total: 0 })
    setReviewingId('')
  }

  function editWritingReview(attemptId: string) {
    if (!results) return
    const attempt = results.attempts.find((value) => value.id === attemptId)
    if (!attempt) return
    setReviewDraft({
      attemptId,
      score: attempt.total_score === null ? '' : String(attempt.total_score),
      overall: attempt.feedback?.zh_tw || '',
      fields: Object.fromEntries((answersByAttempt.get(attemptId) || []).map((answer) => [answer.item_id, answer.feedback?.zh_tw || ''])),
    })
  }

  async function saveWritingReview() {
    if (!reviewDraft) return
    const scoreText = reviewDraft.score.trim()
    const score = scoreText === '' ? null : Number(scoreText)
    if (score !== null && (!Number.isFinite(score) || score < 0 || score > 100)) {
      setError(t('writingScoreInvalid'))
      return
    }
    setSavingReviewId(reviewDraft.attemptId)
    setError('')
    try {
      await onSaveWritingReview({
        attemptId: reviewDraft.attemptId,
        score,
        overall: reviewDraft.overall,
        fields: (answersByAttempt.get(reviewDraft.attemptId) || []).map((answer) => ({
          itemId: answer.item_id,
          text: reviewDraft.fields[answer.item_id] || '',
        })),
      })
      setReviewDraft(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('reviewSaveFailed'))
    } finally {
      setSavingReviewId('')
    }
  }
  // Sorted by round rather than by insert order: the history is only legible
  // read forwards, first draft first.
  function turnsFor(participantId: string, itemId: string) {
    return coachTurns
      .filter((turn) => turn.participant_id === participantId && turn.item_id === itemId)
      .sort((a, b) => a.round - b.round)
  }
  function roundsFor(participantId: string) {
    return coachTurns.filter((turn) => turn.participant_id === participantId).length
  }
  // 寫作教練 and a deck both begin with graded=false, but only the writing can
  // receive a later whole-piece mark. They therefore stay separate branches.
  const writing = results.quiz.graded === false && !results.quiz.original_exam && !flashcard && !pictureWriting && !results.quiz.interaction_mode
  const rubric = writing && writingContext ? guoyuWritingRubric(writingContext.track, writingContext.framework, writingContext.level) : null

  const graded = results.attempts.filter((attempt) => attempt.status === 'graded')
  const grading = results.attempts.filter((attempt) => attempt.status === 'grading')
  const average = graded.length
    ? graded.reduce((sum, attempt) => sum + (attempt.total_score || 0), 0) / graded.length
    : null
  const answersByAttempt = new Map<string, QuizItemAnswer[]>()
  for (const answer of results.answers) {
    const list = answersByAttempt.get(answer.attempt_id)
    if (list) list.push(answer)
    else answersByAttempt.set(answer.attempt_id, [answer])
  }
  const itemPosition = new Map(results.items.map((item) => [item.id, item.position]))

  // Right at the first attempt is what a drill is actually measuring: not
  // whether the deck was finished — everyone finishes, that is the design —
  // but how much of it the student already knew.
  const triesByAttempt = new Map<string, typeof results.tries>()
  for (const attemptTry of results.tries || []) {
    const list = triesByAttempt.get(attemptTry.attempt_id)
    if (list) list.push(attemptTry)
    else triesByAttempt.set(attemptTry.attempt_id, [attemptTry])
  }
  function firstTryRight(attemptId: string) {
    const list = [...(triesByAttempt.get(attemptId) || [])]
      .sort((a, b) => Date.parse(a.tried_at) - Date.parse(b.tried_at))
    const firstSeen = new Set<string>()
    let right = 0
    for (const attemptTry of list) {
      if (firstSeen.has(attemptTry.item_id)) continue
      firstSeen.add(attemptTry.item_id)
      if (attemptTry.correct) right += 1
    }
    return right
  }
  // Which cards the class keeps missing, which is the card to reteach.
  const missesByItem = new Map<string, number>()
  for (const attemptTry of results.tries || []) {
    if (attemptTry.correct) continue
    missesByItem.set(attemptTry.item_id, (missesByItem.get(attemptTry.item_id) || 0) + 1)
  }
  const itemPrompt = new Map(results.items.map((item) => [item.id, item.prompt_text]))
  const pictureItem = pictureWriting ? results.items.find((item) => item.type === 'ordering') : null
  function pictureSegments(attemptId: string) {
    const answer = (answersByAttempt.get(attemptId) || []).find((value) => value.item_id === pictureItem?.id)
    try {
      const parsed = JSON.parse(answer?.answer_text || '[]') as unknown
      if (!Array.isArray(parsed)) return []
      return parsed.filter((segment) => segment.panelId && typeof segment.text === 'string').map((segment) => ({
        panelId: segment.panelId!,
        text: segment.text!,
        image: pictureItem?.option_images[pictureItem.options.indexOf(segment.panelId!)] || '',
      }))
    } catch { return [] }
  }

  const stoppable = isCurrentQuestion && question.status === 'active'
  const resumable = isCurrentQuestion && question.status === 'stopped'

  async function toggleAnswering() {
    setToggling(true)
    setError('')
    try {
      await (resumable ? onResumeQuestion() : onStopQuestion())
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('actionFailed'))
    } finally {
      setToggling(false)
    }
  }

  async function updateAnswer(itemId: string, acceptedAnswers: string[]) {
    setBusyItemId(itemId)
    setError('')
    try {
      await onUpdateAnswer(itemId, acceptedAnswers)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('answerUpdateFailed'))
    } finally {
      setBusyItemId('')
    }
  }

  const reviewProps: QuizReviewProps = {
    anonymousEnabled,
    showAnswers,
    writing,
    busyItemId,
    draftAnswers,
    results,
    onDraftChange: (itemId, value) => setDraftAnswers((current) => ({ ...current, [itemId]: value })),
    onUpdateAnswer: updateAnswer,
  }

  function openExpandedReview() {
    if (window.lingoActDesktop) {
      void window.lingoActDesktop.openCustomQuizReview(question.session_id, question.id)
      return
    }
    setSelectedAttemptId((current) => current || results!.attempts[0]?.id || '')
    setExpanded(true)
  }

  if (typeof results.quiz.survey_description === 'string') return <section className="panel result-panel custom-quiz-result">
    <div className="result-heading"><h2>{results.quiz.title}</h2>
      {(stoppable || resumable) && <button type="button" disabled={toggling} onClick={() => void toggleAnswering()}>{resumable ? t('resumeAnswering') : t('stopAnswering')}</button>}
    </div>
    {error && <p className="error">{error}</p>}
    <QuestionActivityStatus question={question} /> <span>{results.attempts.length} / {onlineCount}</span>
    <SurveyResponses results={results} anonymousEnabled={anonymousEnabled} />
  </section>
  if (results.quiz.interaction_mode) return <section className="panel result-panel custom-quiz-result">
    <div className="result-heading"><h2>{results.quiz.title}</h2><div>
      {(stoppable || resumable) && <button type="button" disabled={toggling} onClick={() => void toggleAnswering()}>{resumable ? t('resumeAnswering') : t('stopAnswering')}</button>}
      <button className="icon-button" type="button" aria-label={t('expandQuiz')} onClick={openExpandedReview}><ArrowsOut size={20} /></button>
    </div></div>
    <InteractionResults results={results} anonymousEnabled={anonymousEnabled} />
    {expanded && createPortal(<div className="modal-backdrop"><div className="modal"><button type="button" onClick={() => setExpanded(false)}>{t('close')}</button><InteractionResults results={results} anonymousEnabled={anonymousEnabled} /></div></div>, document.body)}
    {error && <p className="error">{uiText(error)}</p>}
  </section>
  return (
    <section className="panel result-panel custom-quiz-result">
      <div className="result-heading">
        <div><p className="eyebrow"><Brain size={17} />{writing ? t('writingCoachShort') : flashcard ? t('flashcards') : pictureOrdering || pictureWriting ? t('storyOrdering') : t('typeCustomQuiz')}</p><h2>{results.quiz.title || question.title}</h2></div>
        <div className="custom-quiz-heading-actions">
          <QuestionActivityStatus audioOnly question={question} />
          <span>{t('answeredOf', { n: results.attempts.length, online: onlineCount })}</span>
          {(stoppable || resumable) && (
            <button
              className={resumable ? 'question-answering-toggle is-resume' : 'question-answering-toggle'}
              disabled={toggling}
              title={resumable ? t('resumeHint') : t('stopHint')}
              type="button"
              onClick={() => void toggleAnswering()}
            >
              {resumable ? <Play size={15} weight="fill" /> : <Square size={15} />}
              {resumable ? t('resumeAnswering') : t('stopAnswering')}
            </button>
          )}
          {!flashcard && <button aria-label={t('expandQuiz')} className="icon-button" title={t('expandQuiz')} type="button" onClick={openExpandedReview}><ArrowsOut size={20} /></button>}
        </div>
      </div>
      <div className="quiz-result-stats">
        <div><strong>{results.items.length}</strong><span>{writing ? t('fieldCount') : flashcard ? t('cardCount') : t('itemCount')}</span></div>
        {writing || flashcard
          ? <div><strong>{results.attempts.length}</strong><span>{flashcard ? t('practising') : t('collected')}</span></div>
          : <>
              <div><strong>{average === null ? '—' : average.toFixed(1)}</strong><span>{t('averageScore')}</span></div>
              <div><strong>{grading.length}</strong><span>{t('grading')}</span></div>
            </>}
      </div>
      {!writing && !flashcard && !pictureWriting && (
        <label className="show-answers-toggle">
          <input checked={showAnswers} type="checkbox" onChange={(event) => setShowAnswers(event.target.checked)} />
          {t('showAnswersToggle')}
        </label>
      )}
      {error && <p className="error">{uiText(error)}</p>}
      {!flashcard && !pictureWriting && <div className="presenter-quiz-inline-review"><QuizAnswerEditor {...reviewProps} /></div>}
      {/* The deck the AI produced is a first draft; the teacher is the one who
          knows which words this class actually needs. Removing is immediate,
          adding goes back to the same screenshot and avoids what is already
          there. Both re-cut the 標音, because a new card brings new characters. */}
      {flashcard && (
        <div className="deck-size-bar">
          <span>{t('deckHasN', { n: results.items.length })}</span>
          <div className="deck-size-actions">
            {!isCurrentQuestion && (
              <button disabled={Boolean(deckBusy)} type="button" onClick={() => void runActivateDeck()}>
                <Play size={15} weight="fill" />{t('activateDeck')}
              </button>
            )}
            {(question.screenshot_id || question.listening_clip_id || results.quiz.source_file_id) && [3, 5].map((count) => (
              <button
                disabled={Boolean(deckBusy) || results.items.length + count > 30}
                key={count}
                type="button"
                onClick={() => void runDeck(`add${count}`, { addCount: count })}
              >
                {deckBusy === `add${count}` ? <CircleNotch className="spin" size={15} /> : <Plus size={15} />}
                {t('addNCards', { n: count })}
              </button>
            ))}
          </div>
        </div>
      )}
      {deckError && <p className="error">{uiText(deckError)}</p>}
      {flashcard && (
        <div className="flashcard-card-list">
          {[...results.items]
            .sort((a, b) => (missesByItem.get(b.id) || 0) - (missesByItem.get(a.id) || 0))
            .map((item) => {
              const misses = missesByItem.get(item.id) || 0
              const answer = results.keys.find(key => key.item_id === item.id)?.accepted_answers[0]
              const word = item.prompt_is_word ? item.prompt_text : answer
              const reading = item.prompt_is_word ? item.prompt_reading : item.option_readings?.[item.options.indexOf(answer || '')]
              return (
                <div className={misses ? 'flashcard-card-row is-missed' : 'flashcard-card-row'} key={item.id}>
                  <span>{word || item.prompt_text}</span>
                  {reading && <em className="card-reading">{reading}</em>}
                  <strong>{misses ? t('missedNTimes', { n: misses }) : t('noMisses')}</strong>
                  <button
                    aria-label={t('removeCard')}
                    className="ghost-button icon-button"
                    disabled={Boolean(deckBusy) || results.items.length <= 1}
                    title={t('removeCard')}
                    type="button"
                    onClick={() => void runDeck(item.id, { removeItemId: item.id })}
                  >
                    {deckBusy === item.id ? <CircleNotch className="spin" size={14} /> : <Trash size={14} />}
                  </button>
                </div>
              )
            })}
        </div>
      )}
      {writingProcess && <details className="writing-history">
        <summary>寫作任務與觀察重點</summary>
        <p>{results.items[0]?.prompt_text}</p>
        <p className="quiz-written-back">{results.quiz.direction}</p>
      </details>}
      {readWrite && (
        <details className="writing-history">
          <summary>校訂底本與教師參考答案</summary>
          <p className="writing-history-draft">{results.quiz.direction}</p>
          {results.keys.map((key) => (
            <div key={key.item_id}>
              {key.accepted_answers.map((quote) => <blockquote key={quote}>{quote}</blockquote>)}
              <p>{key.rubric}</p>
            </div>
          ))}
        </details>
      )}
      {!writing && grading.length > 0 && <p className="quiz-grading-note"><Clock size={16} />{t('gradingNote')}</p>}
      {/* AI is a first pass, never the last word. Already reviewed students are
          skipped, so a second press costs nothing; the teacher can also mark a
          piece themselves without spending a call. */}
      {rubric && (
        <details className="writing-history">
          <summary>{rubric.label}寫作批改標準</summary>
          <p>{rubric.guidance}</p>
          <dl>
            {rubric.criteria.map(([criterion, weight, description]) => (
              <div key={criterion}><dt><strong>{criterion} · {weight}%</strong></dt><dd>{description}</dd></div>
            ))}
          </dl>
        </details>
      )}
      {writing && results.attempts.length > 0 && (
        <div className="writing-review-bar">
          <button disabled={Boolean(reviewingId) || !unreviewed.length} type="button" onClick={() => void reviewAll()}>
            {reviewingId === 'all'
              ? <><CircleNotch className="spin" size={16} />{t('marking', { done: reviewProgress.done, total: reviewProgress.total })}</>
              : <><Sparkle size={16} />{unreviewed.length ? t('reviewRest', { n: unreviewed.length }) : t('allReviewed')}</>}
          </button>
          <span className="muted">{t('reviewNote')}</span>
        </div>
      )}
      <div className="quiz-attempt-list">
        {results.attempts.map((attempt, index) => (
          <article key={attempt.id}>
            <div>
              <strong>{anonymousEnabled ? t('anonymousStudent', { n: index + 1 }) : attempt.participant_name}</strong>
              <span>{flashcard
                ? t('firstTryRight', { right: firstTryRight(attempt.id), total: results.items.length })
                : writing
                ? `${coaching ? t('submittedWithCoach', { n: roundsFor(attempt.participant_id) }) : t('submitted')}${attempt.total_score === null ? '' : ` · ${attempt.total_score}/100`}`
                : attempt.status === 'graded'
                  ? `${attempt.total_score}/${attempt.max_score}`
                  : attempt.status === 'failed' ? t('gradeFailed') : t('grading')}</span>
            </div>
            {!writing && !flashcard && <details className="quiz-student-details">
              <summary>{classroomMessage(locale, 'answerDetails')}</summary>
              {results.items.map((item, itemIndex) => {
                const answer = (answersByAttempt.get(attempt.id) || []).find(value => value.item_id === item.id)
                return <div className="quiz-written-answer" key={item.id}>
                  <strong>{itemIndex + 1}. {item.prompt_text}</strong>
                  <p>{answer?.answer_values?.length ? answer.answer_values.join(' → ') : answer?.answer_text || classroomMessage(locale, 'noAnswer')}</p>
                  <span>{answer?.score === null || answer?.score === undefined ? classroomMessage(locale, 'pending') : `${answer.score}/${item.points}`}</span>
                  {answer?.feedback && <p className="muted">{locale === 'en' ? answer.feedback.en || answer.feedback.zh_tw : answer.feedback.zh_tw || answer.feedback.en}</p>}
                </div>
              })}
            </details>}
            {/* The writing itself is the result here — a score would be the one
                thing the teacher did not ask for, and the words are the thing
                they did. */}
            {/* The article first, because it is the piece of work. The fields
                below it are how they got there, which is worth reading second
                and worth reading at all only for that reason. */}
            {compareDrafts && attempt.composition && (
              <div className="quiz-written-answers" aria-label="初稿與修訂稿比較">
                <div className="quiz-written-answer">
                  <span>初稿</span>
                  <p className="writing-history-draft">{turnsFor(attempt.participant_id, results.items.find((item) => item.position === (readWrite ? 2 : 1))?.id || '')[0]?.draft}</p>
                </div>
                <div className="quiz-written-answer">
                  <span>修訂稿</span>
                  <p className="writing-history-draft">{attempt.composition}</p>
                </div>
              </div>
            )}
            {writing && (!compareDrafts || attempt.revision?.zh_tw) && attempt.composition && (
              <div className="quiz-written-answer is-composition">
                <span>{t('composedArticle')}</span>
                {attempt.revision?.zh_tw ? (
                  <RevisedWriting
                    labels={{
                      added: t('revisionAdded'),
                      removed: t('revisionRemoved'),
                      unchanged: t('revisionUnchanged'),
                      notesHeading: t('revisionNotes'),
                    }}
                    notes={attempt.revision.notes}
                    original={attempt.composition}
                    revised={attempt.revision.zh_tw}
                    cleanVersionLabel={writingContext?.track === 'guoyu' ? 'AI 修訂全文' : undefined}
                  />
                ) : <p>{attempt.composition}</p>}
              </div>
            )}
            {writing && (
              <div className="quiz-written-answers">
                {(answersByAttempt.get(attempt.id) || [])
                  .slice()
                  .sort((a, b) => (itemPosition.get(a.item_id) || 0) - (itemPosition.get(b.item_id) || 0))
                  .map((answer) => (
                    <div className="quiz-written-answer" key={answer.id}>
                      <span>{itemPosition.get(answer.item_id)}. {itemPrompt.get(answer.item_id)}</span>
                      {readWrite && itemPosition.get(answer.item_id) === 1 && Boolean(answer.answer_values?.length) &&
                        <ul>{answer.answer_values?.map((quote) => <li key={quote}>{quote}</li>)}</ul>}
                      {!(writingProcess && compareDrafts) && <p>{answer.answer_text}</p>}
                      {reviewDraft?.attemptId === attempt.id ? (
                        <label className="writing-review-field-editor">
                          <span>{t('fieldFeedbackLabel')}</span>
                          <textarea
                            value={reviewDraft.fields[answer.item_id] || ''}
                            onChange={(event) => setReviewDraft((current) => current && current.attemptId === attempt.id ? {
                              ...current,
                              fields: { ...current.fields, [answer.item_id]: event.target.value },
                            } : current)}
                          />
                        </label>
                      ) : answer.feedback?.zh_tw && (
                        <p className="quiz-written-feedback"><Sparkle size={14} />{answer.feedback.zh_tw}</p>
                      )}
                      {/* 寫作歷程: what this field looked like before, and what
                          the coach asked that moved it. The finished paragraph
                          is above; this is how it got there. */}
                      {coaching && turnsFor(attempt.participant_id, answer.item_id).length > 0 && (
                        <details className="writing-history">
                          <summary>{t('writingHistory', { n: turnsFor(attempt.participant_id, answer.item_id).length })}</summary>
                          {turnsFor(attempt.participant_id, answer.item_id).map((turn) => (
                            <div className="writing-history-turn" key={turn.id}>
                              <strong>{t('draftN', { n: turn.round })}</strong>
                              <p className="writing-history-draft">{turn.draft}</p>
                              <ul>{turn.reply.questions.map((q) => <li key={q}>{q}</li>)}</ul>
                              {turn.reply.fix && <p className="writing-history-fix">{turn.reply.fix.point}</p>}
                            </div>
                          ))}
                        </details>
                      )}
                    </div>
                  ))}
              </div>
            )}
            {writing && (
              <div className="writing-review-row">
                {reviewDraft?.attemptId === attempt.id ? (
                  <div className="writing-review-editor">
                    <label className="writing-review-score-editor">
                      <span>{t('scoreOutOf100')}</span>
                      <input
                        inputMode="numeric"
                        max="100"
                        min="0"
                        type="number"
                        value={reviewDraft.score}
                        onChange={(event) => setReviewDraft((current) => current && current.attemptId === attempt.id ? { ...current, score: event.target.value } : current)}
                      />
                    </label>
                    <label>
                      <span>{t('overallFeedbackLabel')}</span>
                      <textarea
                        value={reviewDraft.overall}
                        onChange={(event) => setReviewDraft((current) => current && current.attemptId === attempt.id ? { ...current, overall: event.target.value } : current)}
                      />
                    </label>
                    <div className="writing-review-editor-actions">
                      <button className="ghost-button" disabled={savingReviewId === attempt.id} type="button" onClick={() => setReviewDraft(null)}>{t('cancel')}</button>
                      <button disabled={savingReviewId === attempt.id} type="button" onClick={() => void saveWritingReview()}>
                        {savingReviewId === attempt.id ? <CircleNotch className="spin" size={15} /> : <FloppyDisk size={15} />}
                        {savingReviewId === attempt.id ? t('savingReview') : t('saveReview')}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    {attempt.feedback?.zh_tw && <p className="writing-review-overall">{attempt.feedback.zh_tw}</p>}
                    <div className="writing-review-actions">
                      <button className="ghost-button" disabled={reviewingId === attempt.id || Boolean(reviewDraft)} type="button" onClick={() => editWritingReview(attempt.id)}>
                        <FloppyDisk size={15} />{attempt.feedback?.zh_tw || attempt.total_score !== null ? t('adjustReview') : t('markMyself')}
                      </button>
                      <button
                        className="ghost-button"
                        disabled={reviewingId === attempt.id || Boolean(reviewDraft)}
                        type="button"
                        onClick={() => void reviewOne(attempt.id, Boolean(attempt.feedback?.zh_tw) || attempt.total_score !== null)}
                      >
                        {reviewingId === attempt.id
                          ? <><CircleNotch className="spin" size={15} />{t('markingOne')}</>
                          : <><Sparkle size={15} />{attempt.feedback?.zh_tw ? t('markAgain') : t('aiMark')}</>}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
            {!writing && attempt.feedback && <p>{localizedFeedback(attempt.feedback, locale)}</p>}
            {pictureWriting && (
              <button className="picture-writing-attempt" type="button" onClick={() => { setSelectedAttemptId(attempt.id); setExpanded(true) }}>
                {pictureSegments(attempt.id).map((segment, panelIndex) => (
                  <span key={segment.panelId}><b>{panelIndex + 1}</b><img alt="" src={segment.image} /><small>{segment.text}</small></span>
                ))}
              </button>
            )}
          </article>
        ))}
        {!results.attempts.length && <p className="muted">{writing ? t('noSubmissionsYet') : t('noAnswersYet')}</p>}
      </div>
      {expanded && createPortal(
        <div className="custom-quiz-review-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setExpanded(false) }}>
          <section aria-label={t('quizExpandedView')} aria-modal="true" className="custom-quiz-review-modal" role="dialog">
            <header>
              <div><p className="eyebrow"><Brain size={17} />{writing ? t('writingFieldsView') : t('quizReviewTitle')}</p><h2>{results.quiz.title || question.title}</h2></div>
              <button aria-label={t('closeExpanded')} className="icon-button" title={t('close')} type="button" onClick={() => setExpanded(false)}><X size={22} /></button>
            </header>
            {pictureWriting ? (
              <div className="picture-writing-expanded">
                <aside>
                  {results.attempts.map((attempt, index) => <button className={selectedAttemptId === attempt.id ? 'is-on' : ''} key={attempt.id} type="button" onClick={() => setSelectedAttemptId(attempt.id)}><strong>{anonymousEnabled ? t('anonymousStudent', { n: index + 1 }) : attempt.participant_name}</strong><span>{pictureSegments(attempt.id).map((segment) => <img alt="" key={segment.panelId} src={segment.image} />)}</span></button>)}
                </aside>
                <main>
                  {pictureSegments(selectedAttemptId).map((segment, index) => <article key={segment.panelId}><div><b>{index + 1}</b><img alt="" src={segment.image} /></div><p>{segment.text}</p></article>)}
                  {!selectedAttemptId && <p className="muted">{t('noAnswersYet')}</p>}
                </main>
              </div>
            ) : <div className={`custom-quiz-review-content${results.readingPassage ? ' has-reading' : results.screenshot ? '' : ' is-single'}`}>
              {results.readingPassage ? (
                <aside className="custom-quiz-reading-panel">
                  <ReadingPassageView
                    activeCue={readingCue}
                    cues={results.readingCues}
                    fontControls
                    imageUrl={results.readingImageUrl}
                    locale={locale}
                    passage={results.readingPassage}
                    player={results.readingClip ? (
                      <ListeningPlayer
                        clip={results.readingClip}
                        karaokeCues={results.readingCues}
                        locale={locale}
                        questionId={question.id}
                        replayLimit={null}
                        variant="inline"
                        onActiveCue={setReadingCue}
                      />
                    ) : null}
                  />
                </aside>
              ) : results.screenshot ? (
                <aside className="custom-quiz-source-panel">
                  <h3>{t('sourceScreenshot')}</h3>
                  <img alt={t('sourceScreenshotAlt')} src={results.screenshot.public_url} />
                </aside>
              ) : null}
              <div className="custom-quiz-question-panel">
                <h3>{writing ? t('writingFields') : t('questionsAndAnswers')}</h3>
                {!writing && (
                  <label className="show-answers-toggle">
                    <input checked={showAnswers} type="checkbox" onChange={(event) => setShowAnswers(event.target.checked)} />
                    {t('showAnswersToggle')}
                  </label>
                )}
                {error && <p className="error">{uiText(error)}</p>}
                <QuizAnswerEditor {...reviewProps} />
              </div>
            </div>}
          </section>
        </div>,
        document.body,
      )}
    </section>
  )
}
