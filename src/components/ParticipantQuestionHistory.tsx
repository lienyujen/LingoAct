import { PronunciationFeedback } from './PronunciationFeedback'
import { RecordingComparison } from './RecordingComparison'
import { useEffect, useMemo, useRef, useState } from 'react'
import { RecordingPlayer } from './RecordingPlayer'
import { CaretDown, CaretUp, CheckCircle, Clock, ClockCounterClockwise, MicrophoneStage } from '@phosphor-icons/react'
import type { ParticipantLocale } from '../lib/participantI18n'
import { participantText } from '../lib/participantI18n'
import { listSeparator, localizedFeedback, localizedFields } from '../lib/localizedContent'
import type { Answer, AudioResponse, ListeningClip, ParticipantQuizData, Question, QuestionAnalysis, ReadingPassage, Screenshot } from '../types'
import { StrokePracticeLinks } from './StrokePracticeLinks'
import { ReadingPassageView } from './ReadingPassageView'
import { MyUploadMarking } from './ParticipantFilePanel'
import { ParticipantFlashcards } from './ParticipantFlashcards'
import { ParticipantOriginalExam } from './ParticipantOriginalExam'
import { ParticipantSurvey } from './ParticipantSurvey'
import { ListeningPlayer } from './ListeningPlayer'
import { ParticipantTeachingContext } from './ParticipantTeachingContext'
import { participantQuizPayload } from '../lib/participantQuizPayload'
import { InteractionReadout } from './InteractionReadout'
import { RevisedWriting } from './RevisedWriting'
import { HotspotImage } from './HotspotImage'
import { parsePins } from '../lib/hotspot'

type Props = {
  // What the AI read the question as, and what it thought the answer was.
  // Kept per question so it stays with the answer it belongs to.
  analyses: Record<string, QuestionAnalysis>
  teachingCredentials?: { sessionId: string; participantId: string; participantToken: string }
  activeQuestionId?: string | null
  answers: Answer[]
  audioResponses: Record<string, AudioResponse | null>
  defaultExpandAll?: boolean
  loadingQuestionIds: Set<string>
  listeningClips: Record<string, ListeningClip | null>
  locale: ParticipantLocale
  onLoadDetails: (question: Question) => Promise<void>
  questions: Question[]
  quizData: Record<string, ParticipantQuizData | null>
  screenshots: Record<string, Screenshot>
  // The article behind a reading, kept so the class can go back to it. Nothing
  // is locked here: history only holds questions that are over, and the words
  // and grammar notes are the entire reason to return to a passage.
  passages: Record<string, ReadingPassage>
  flashcardStrokePractice?: boolean
  strokePractice?: boolean
  unlimitedListening?: boolean
}

function answerText(question: Question, answer: Answer, locale: ParticipantLocale) {
  if (question.teaching_mode === 'reading_evidence') return [answer.answer_value, answer.answer_text].filter(Boolean).join(' \u2014 ')
  const translatedOptions = question.options
  const display = (value: string) => {
    const index = question.options.indexOf(value)
    return index >= 0 ? translatedOptions[index] : value
  }
  if (answer.answer_values?.length) return answer.answer_values.map(display).join(listSeparator(locale))
  if (answer.answer_value) return display(answer.answer_value)
  return answer.answer_text || ''
}

function questionTitle(question: Question, locale: ParticipantLocale) {
  // Audio-only questions now carry the whole transcript for the optional KTV
  // view. Putting that paragraph in the collapsed history row would turn the
  // navigation label into a wall of text.
  if (question.type === 'listening') return participantText(locale, 'listening')
  return question.prompt_text || question.title
}

export function ParticipantQuestionHistory({ analyses,
  teachingCredentials,
  activeQuestionId,
  answers,
  audioResponses,
  defaultExpandAll = false,
  loadingQuestionIds,
  listeningClips,
  locale,
  onLoadDetails,
  questions,
  quizData,
  screenshots,
  passages,
  strokePractice = false,
  flashcardStrokePractice = strokePractice,
  unlimitedListening = false,
}: Props) {
  const history = useMemo(() => questions.filter((item) => item.status !== 'draft' && item.id !== activeQuestionId).slice().reverse(), [activeQuestionId, questions])
  const [sectionExpanded, setSectionExpanded] = useState(true)
  const [openIds, setOpenIds] = useState<Set<string>>(new Set())
  const requestedDetails = useRef(new Set<string>())
  const previousQuizData = useRef(quizData)
  const previousLocale = useRef(locale)
  useEffect(() => {
    if (previousLocale.current === locale) return
    previousLocale.current = locale
    requestedDetails.current.clear()
    for (const question of history) if (openIds.has(question.id)) void onLoadDetails(question)
  }, [locale, history, openIds, onLoadDetails])
  const newestId = history[0]?.id || ''
  const loadDetailsRef = useRef(onLoadDetails)

  useEffect(() => {
    const pending = history.filter(question => openIds.has(question.id)
      && (quizData[question.id]?.translation_status === 'pending' || audioResponses[question.id]?.translation_status === 'pending'))
    if (!pending.length) return
    const timer = window.setTimeout(() => { for (const question of pending) void loadDetailsRef.current(question) }, 1800)
    return () => window.clearTimeout(timer)
  }, [history, openIds, quizData, audioResponses])

  useEffect(() => {
    loadDetailsRef.current = onLoadDetails
  }, [onLoadDetails])

  useEffect(() => {
    if (!newestId) return
    const visible = defaultExpandAll ? history : history.slice(0, 1)
    const unopened = visible.filter(question => !requestedDetails.current.has(question.id))
    if (unopened.length) setOpenIds(current => new Set([...current, ...unopened.map(question => question.id)]))
    for (const question of visible) {
      if (requestedDetails.current.has(question.id)) continue
      requestedDetails.current.add(question.id)
      void loadDetailsRef.current(question)
    }
  // Detail payloads arrive after the row opens. They must not reset openIds:
  // that was why an unanswered read-aloud flashed "loading" and immediately
  // folded itself before the model recording could be played.
  }, [defaultExpandAll, history, newestId])

  useEffect(() => {
    for (const question of history) {
      if (question.type !== 'custom_quiz' || !openIds.has(question.id)) continue
      // A teacher save deliberately removes this one cached payload in the
      // parent. Only a defined -> missing transition is an invalidation; the
      // initial missing state is already handled by opening the row.
      if (!(question.id in previousQuizData.current) || quizData[question.id] !== undefined) continue
      requestedDetails.current.delete(question.id)
      requestedDetails.current.add(question.id)
      void loadDetailsRef.current(question)
    }
    previousQuizData.current = quizData
  }, [history, openIds, quizData])

  if (!history.length) return null

  async function toggleQuestion(question: Question) {
    const opening = !openIds.has(question.id)
    setOpenIds((current) => {
      const next = new Set(current)
      if (opening) next.add(question.id)
      else next.delete(question.id)
      return next
    })
    if (opening && !requestedDetails.current.has(question.id)) {
      requestedDetails.current.add(question.id)
      await onLoadDetails(question)
    }
  }

  return (
    <section className="participant-history-section" aria-label={participantText(locale, 'questionHistory')}>
      <div className="participant-history-heading">
        <div><ClockCounterClockwise size={19} /><h2>{participantText(locale, 'questionHistory')}</h2></div>
        <button className="ghost-button" type="button" aria-expanded={sectionExpanded} onClick={() => setSectionExpanded((current) => !current)}>
          {sectionExpanded ? <CaretUp size={17} /> : <CaretDown size={17} />}
          {sectionExpanded ? participantText(locale, 'collapseShort') : `${participantText(locale, 'expandShort')} ${history.length}`}
        </button>
      </div>
      {sectionExpanded && (
        <div className="participant-history-list">
          {history.map((question, index) => {
            const open = openIds.has(question.id)
            const answer = answers.find((item) => item.question_id === question.id)
            const screenshot = question.screenshot_id ? screenshots[question.screenshot_id] : null
            const passage = passages[question.id] || null
            const audio = audioResponses[question.id]
            const listeningClip = listeningClips[question.id]
            const quiz = participantQuizPayload(quizData[question.id], question.id)
            const writingQuiz = Boolean(quiz && quiz.quiz.graded === false
              && quiz.quiz.requested_type !== 'flashcard'
              && quiz.quiz.requested_type !== 'picture_writing'
              && !quiz.quiz.interaction_mode)
            const loading = loadingQuestionIds.has(question.id)
            return (
              <article className="participant-history-item" key={question.id}>
                <button className="participant-history-toggle" type="button" aria-expanded={open} onClick={() => void toggleQuestion(question)}>
                  <span>{participantText(locale, 'questionNumber', { n: history.length - index })}</span>
                  <strong>{questionTitle(question, locale)}</strong>
                  {open ? <CaretUp size={18} /> : <CaretDown size={18} />}
                </button>
                {open && (
                  <div className="participant-history-body">
                    {question.teaching_mode && teachingCredentials && <ParticipantTeachingContext key={question.id} question={question} {...teachingCredentials} locale={locale} active={false} />}
                    {/* A passage draws its own capture above the text, so
                        showing it here as well is the same picture twice. */}
                    {screenshot && !passage && question.type !== 'hotspot' && <img alt={participantText(locale, 'dispatchedQuestion')} src={screenshot.public_url} />}
                    {screenshot && question.type === 'hotspot' && answer && (
                      <div className="participant-hotspot participant-history-hotspot">
                        <HotspotImage
                          alt={participantText(locale, 'dispatchedQuestion')}
                          imageUrl={screenshot.public_url}
                          pins={parsePins(answer.answer_values).map((pin, pinIndex) => ({
                            ...pin,
                            label: String(pinIndex + 1),
                            own: true,
                          }))}
                        />
                      </div>
                    )}
                    {passage && (
                      <ReadingPassageView
                        strokePractice={strokePractice}
                        learningCredentials={teachingCredentials}
                        imageUrl={screenshot?.public_url || null}
                        locale={locale}
                        passage={passage}
                      />
                    )}
                    {/* What this student handed in, with the marking of it.
                        The upload panel belongs to the question the class is
                        on, so the moment the teacher moved to the next one a
                        student lost the picture they sent and everything the
                        AI said about it — which is the part worth going back
                        to. */}
                    {(question.type === 'file_upload' || question.type === 'drawing') && teachingCredentials && (
                      <MyUploadMarking
                        locale={locale}
                        participantId={teachingCredentials.participantId}
                        participantToken={teachingCredentials.participantToken}
                        poll={false}
                        questionId={question.id}
                        sessionId={teachingCredentials.sessionId}
                      />
                    )}
                    {loading && <p className="muted"><Clock size={16} />{participantText(locale, 'loadingYourAnswer')}</p>}
                    {question.type === 'custom_quiz' && !quiz && !loading && <button className="ghost-button" type="button" onClick={() => void onLoadDetails(question)}>
                      {participantText(locale, 'tryAgain')}
                    </button>}
                    {listeningClip && (
                      <ListeningPlayer
                        clip={listeningClip}
                        questionId={question.id}
                        replayLimit={unlimitedListening ? null : question.replay_limit}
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
                    {question.type === 'custom_quiz' && quiz?.quiz.original_exam ? (
                      <ParticipantOriginalExam data={quiz} locale={locale} closed />
                    ) : question.type === 'custom_quiz' && quiz && typeof quiz.quiz.survey_description === 'string' ? (
                      <ParticipantSurvey data={quiz} locale={locale} closed />
                    ) : question.type === 'custom_quiz' && quiz?.quiz.requested_type === 'flashcard' ? (
                      <ParticipantFlashcards
                        strokePractice={flashcardStrokePractice}
                        learningCredentials={teachingCredentials}
                        active={false}
                        cardFontUrl={question.card_font_url}
                        data={quiz}
                        locale={locale}
                        onTry={async () => ({ correct: false, correctAnswer: null })}
                      />
                    ) : question.type === 'custom_quiz' && quiz?.attempt ? (
                      <div className="participant-history-quiz">
                        {strokePractice && Boolean(quiz.missedWords?.length) && (
                          <StrokePracticeLinks text={quiz.missedWords!.join(' ')} locale={locale} credentials={teachingCredentials ? { ...teachingCredentials, questionId: question.id } : undefined} />
                        )}
                        <p><CheckCircle size={17} />{quiz.quiz.interaction_mode && !quiz.quiz.graded ? participantText(locale, 'submittedAnswer') : writingQuiz && quiz.attempt.total_score === null ? participantText(locale, 'writingSubmitted') : <>{participantText(locale, 'submittedScoreLabel')}{quiz.attempt.total_score ?? '-'}/{quiz.attempt.max_score ?? 100}</>}</p>
                        {writingQuiz && quiz.attempt.feedback && <p className="quiz-overall-feedback">{localizedFeedback(quiz.attempt.feedback, locale)}</p>}
                        {writingQuiz && quiz.attempt.composition && (
                          <article className="quiz-graded-item writing-composition-result">
                            <div><strong>{participantText(locale, 'composeHeading')}</strong></div>
                            {quiz.attempt.revision?.zh_tw ? (
                              <RevisedWriting
                                labels={{
                                  added: participantText(locale, 'revisionAdded'),
                                  removed: participantText(locale, 'revisionRemoved'),
                                  unchanged: participantText(locale, 'revisionUnchanged'),
                                  notesHeading: participantText(locale, 'revisionNotes'),
                                }}
                                notes={quiz.attempt.revision.notes}
                                original={quiz.attempt.composition}
                                revised={quiz.attempt.revision.zh_tw}
                              />
                            ) : <p className="quiz-written-back">{quiz.attempt.composition}</p>}
                          </article>
                        )}
                        {quiz.items.map((item, itemIndex) => {
                          const response = quiz.answers.find((entry) => entry.item_id === item.id)
                          const prompt = item.prompt_text
                          const submitted = response?.answer_values?.join(', ') || response?.answer_text || '-'
                          const feedback = localizedFeedback(response?.feedback, locale)
                          // 圖片排序: the values are panel ids, so the order the
                          // student chose is only legible as the pictures again.
                          const pictures = item.option_images?.length === item.options.length
                            ? (response?.answer_values || []).map((value) => item.option_images[item.options.indexOf(value)])
                            : []
                          let pictureWriting: Array<{ panelId: string; text: string }> = []
                          if (quiz.quiz.requested_type === 'picture_writing') {
                            try { pictureWriting = JSON.parse(response?.answer_text || '[]') } catch { pictureWriting = [] }
                          }
                          return <div key={item.id}><strong>{itemIndex + 1}. {prompt}</strong>
                            {quiz.quiz.interaction_mode ? <InteractionReadout item={item} values={response?.answer_values || []} /> : pictureWriting.length
                              ? <div className="participant-picture-writing-review">{pictureWriting.map((segment, at) => <article key={segment.panelId}><div><b>{at + 1}</b><img alt="" src={item.option_images[item.options.indexOf(segment.panelId)]} /></div><p>{segment.text}</p></article>)}</div>
                              : pictures.length
                              ? <p className="participant-history-panels">{pictures.map((src, at) => <img alt="" key={`${src}-${at}`} src={src} />)}</p>
                              : <p>{participantText(locale, 'yourAnswerLabel')}{submitted}</p>}
                            {feedback && <small>{feedback}</small>}</div>
                        })}
                      </div>
                    ) : question.type === 'pronunciation' || question.type === 'oral_response' ? (
                      audio && <div className="participant-history-audio">
                        <p><MicrophoneStage size={17} />{participantText(locale, 'recordingSubmitted')}{audio.score !== null ? ` · ${audio.score} ${participantText(locale, 'points')}` : ''}</p>
                        <RecordingComparison response={audio} locale={locale} student />
                        <RecordingPlayer recording={audio} locale={locale} student />
                        {audio.analysis_json?.summary && <p>{localizedFields(audio.analysis_json.translations, locale)?.summary || audio.analysis_json.summary}</p>}
                        <PronunciationFeedback analysis={audio.analysis_json} locale={locale} translated={localizedFields(audio.analysis_json?.translations, locale)} />
                        {audio.transcript && <small>{participantText(locale, 'transcriptLabel')}{audio.transcript}</small>}
                      </div>
                    ) : answer && question.type !== 'hotspot' ? (
                      <p className="participant-history-answer"><CheckCircle size={17} />{participantText(locale, 'yourAnswerLabel')}<strong>{answerText(question, answer, locale)}</strong></p>
                    ) : null}
                    {!loading && !answer && !audio && !quiz?.attempt && !passage && !listeningClip
                      && ['poll', 'multiple_choice', 'true_false', 'short_answer', 'pronunciation', 'oral_response', 'hotspot'].includes(question.type) && (
                      <p className="muted">{participantText(locale, 'noAnswerSubmitted')}</p>
                    )}
                    {/* Sits below what the student handed in, never instead of
                        it: this is what the AI made of the question, and it is
                        worth reading precisely because their own answer is
                        still there above it to compare against. */}
                    {(() => {
                      const analysis = analyses[question.id]?.question_understanding
                      if (!analysis || (!analysis.detected_question && !analysis.suggested_correct_answer)) return null
                      return (
                        <div className="participant-ai-answer">
                          <p className="eyebrow">{participantText(locale, 'aiReadingOfQuestion')}</p>
                          {analysis.detected_question && <p>{analysis.detected_question}</p>}
                          {analysis.suggested_correct_answer && (
                            <p className="participant-ai-suggested">
                              <span className="participant-review-label">{participantText(locale, 'aiSuggestedAnswer')}</span>
                              <strong>{analysis.suggested_correct_answer}</strong>
                            </p>
                          )}
                          {analysis.reasoning && <small>{analysis.reasoning}</small>}
                        </div>
                      )
                    })()}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
