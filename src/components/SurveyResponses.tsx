import { usePresenterLocale, usePresenterText } from '../lib/presenterI18n'
import { classroomMessage } from '../lib/classroomMessages'
import type { PresenterQuizResults, QuizItemAnswer } from '../types'

export function SurveyResponses({ results, anonymousEnabled }: { results: PresenterQuizResults; anonymousEnabled: boolean }) {
  const t = usePresenterText()
  const locale = usePresenterLocale()
  const answersByAttempt = new Map<string, Map<string, QuizItemAnswer>>()
  for (const answer of results.answers) {
    let answers = answersByAttempt.get(answer.attempt_id)
    if (!answers) {
      answers = new Map()
      answersByAttempt.set(answer.attempt_id, answers)
    }
    answers.set(answer.item_id, answer)
  }
  return <div className="presenter-quiz-review-list">
    {results.quiz.survey_description && <p>{results.quiz.survey_description}</p>}
    {!results.attempts.length && <p className="muted">{t('noSubmissionsYet')}</p>}
    {results.attempts.map((attempt, index) => <details className="presenter-quiz-review-item" key={attempt.id}>
      <summary>{anonymousEnabled ? t('anonymousStudent', { n: index + 1 }) : attempt.participant_name}</summary>
      <dl>
        {results.items.map(item => {
          const answer = answersByAttempt.get(attempt.id)?.get(item.id)
          const values = answer?.answer_values || []
          const matrixRows = item.survey_details?.matrix_rows || []
          return <div key={item.id}>
            <dt><strong>{item.prompt_text}</strong></dt>
            <dd>{matrixRows.length ? <ul>{matrixRows.map((row, rowIndex) => <li key={rowIndex}>{row} · {values[rowIndex] || '—'}</li>)}</ul>
              : [...values.filter(Boolean), answer?.answer_text].filter(Boolean).join(' · ') || classroomMessage(locale, 'noAnswer')}</dd>
          </div>
        })}
      </dl>
    </details>)}
  </div>
}
