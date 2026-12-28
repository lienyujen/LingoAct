import { Fragment, useEffect, useState } from 'react'
import { useSecondsLeft } from '../lib/questionTiming'
import { participantText, type ParticipantLocale } from '../lib/participantI18n'
import { localizedFeedback } from '../lib/localizedContent'
import type { ParticipantQuizData } from '../types'
import { QuizMatchingInput } from './QuizMatchingInput'
import { QuizOrderingInput } from './QuizOrderingInput'
import { OriginalExamMaterial } from './OriginalExamMaterial'
import type { QuizSubmission } from './ParticipantCustomQuiz'

type Props = {
  data: ParticipantQuizData
  locale: ParticipantLocale
  deadline?: number | null
  closed?: boolean
  busy?: boolean
  draftOwner?: string | null
  onSubmit?: (answers: QuizSubmission, composition: string) => Promise<void>
}

type ExamDraft = { responses: Record<string, string[]>; written: Record<string, string> }

function loadDraft(key: string): ExamDraft {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (saved?.responses && saved?.written) return saved
  } catch {
    // A browser that blocks storage can still answer in the current tab.
  }
  return { responses: {}, written: {} }
}

export function ParticipantOriginalExam({ data, locale, deadline = null, closed, busy, draftOwner, onSubmit }: Props) {
  const exam = data.quiz.original_exam
  const t = participantText.bind(null, locale)
  const draftKey = draftOwner ? 'lingoact:original-exam:' + data.quiz.id + ':' + draftOwner : ''
  const [draft, setDraft] = useState(() => draftKey ? loadDraft(draftKey) : { responses: {}, written: {} })
  const { responses, written } = draft
  const seconds = useSecondsLeft(deadline)
  useEffect(() => {
    if (!draftKey) return
    try {
      if (data.attempt) sessionStorage.removeItem(draftKey)
      else sessionStorage.setItem(draftKey, JSON.stringify(draft))
    } catch {
      // Storage availability does not determine whether the quiz can be submitted.
    }
  }, [draft, draftKey, data.attempt])
  if (!exam) return null
  const locked = !onSubmit || Boolean(data.attempt) || closed || seconds === 0
  const feedback = localizedFeedback(data.attempt?.feedback, locale).trim()
  const savedAnswers = new Map(data.answers.map(answer => [answer.item_id, answer]))
  const choose = (id: string, values: string[]) => setDraft(current => ({
    ...current, responses: { ...current.responses, [id]: values },
  }))
  const write = (id: string, answer: string) => setDraft(current => ({
    ...current, written: { ...current.written, [id]: answer },
  }))

  return <form className="panel participant-original-exam" onSubmit={event => {
    event.preventDefault()
    if (locked || busy || !onSubmit) return
    void onSubmit(data.items.map(item => {
      if (item.type === 'ordering') return { itemId: item.id, answerValues: responses[item.id] || item.options }
      if (item.type === 'multiple_choice' || item.type === 'matching') return { itemId: item.id, answerValues: responses[item.id] || [] }
      return { itemId: item.id, answerText: written[item.id] || '' }
    }), '')
  }}>
    <header className="original-exam-header">
      <h2>{data.quiz.title}</h2>
      {!locked && seconds !== null && <span>{t('answerTimeLeft')} {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>}
      {data.attempt && <strong>{t('submittedScoreLabel')}{data.attempt.total_score ?? '–'}/{data.attempt.max_score ?? data.quiz.total_points}</strong>}
      {locked && !data.attempt && onSubmit && <span>{t('answerClosed')}</span>}
    </header>
    {feedback && <p className="original-exam-feedback">{feedback}</p>}
    {data.translation_status === 'pending' && <p className="muted">{t('translating')}</p>}
    {data.items.map((item, index) => {
      const printed = exam.items[index]
      if (!printed) return null
      const saved = savedAnswers.get(item.id)
      const selected = saved?.answer_values || responses[item.id] || []
      const label = t('questionNumber', { n: printed.number })
      return <Fragment key={item.id}>
        <OriginalExamMaterial exam={exam} index={index} imageLabel={t('imageAlt')} />
        <fieldset data-exam-item={printed.number} className="original-exam-question" disabled={locked || busy}>
        <legend>{label}{printed.originalNumber && <small> ({printed.originalNumber})</small>}
          <small className="original-exam-points">{item.points} {t('points')}</small>
        </legend>
        <p className="original-exam-stem">{item.prompt_text}</p>
        {item.type === 'multiple_choice' ? (
          <div className="original-exam-options" role="group" aria-label={label}>
            {item.options.map(option => <button type="button" key={option} aria-pressed={selected.includes(option)}
              onClick={() => choose(item.id, item.allow_multiple
                ? (selected.includes(option) ? selected.filter(value => value !== option) : [...selected, option])
                : (selected.includes(option) ? [] : [option]))}>{option}</button>)}
          </div>
        ) : item.type === 'ordering' ? (
          <QuizOrderingInput values={selected.length ? selected : item.options} labels={selected.length ? selected : item.options}
            locale={locale} onChange={next => choose(item.id, next)} />
        ) : item.type === 'matching' ? (
          <QuizMatchingInput pairPrompts={item.pair_prompts} options={item.options} promptLabels={item.pair_prompts} optionLabels={item.options}
            values={selected} locale={locale} onChange={next => choose(item.id, next)} />
        ) : item.type === 'short_answer' ? (
          <textarea aria-label={label} maxLength={4000} placeholder={t('quizShortPlaceholder')}
            value={saved?.answer_text ?? written[item.id] ?? ''} onChange={event => write(item.id, event.target.value)} />
        ) : (
          <input aria-label={label} maxLength={4000} placeholder={t('quizFillPlaceholder')}
            value={saved?.answer_text ?? written[item.id] ?? ''} onChange={event => write(item.id, event.target.value)} />
        )}
        {saved?.score != null && <small>{saved.score}/{item.points}</small>}
        </fieldset>
      </Fragment>
    })}
    <details className="original-exam-reference">
      <summary>{t('imageAlt')}</summary>
      {exam.pages.map(page => <img key={page.number} loading="lazy" src={page.image}
        width={page.width} height={page.height} alt={t('imageAlt') + ' ' + page.number} />)}
    </details>
    {!locked && <button type="submit" disabled={busy}>{t('submitAnswers')}</button>}
  </form>
}
