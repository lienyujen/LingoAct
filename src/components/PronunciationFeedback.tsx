import { classroomMessage } from '../lib/classroomMessages'
import type { AudioAnalysis } from '../types'

export function PronunciationFeedback({ analysis, locale, translated = analysis?.translations?.[locale] }: {
  analysis: AudioAnalysis | null | undefined
  locale: string
  translated?: Omit<AudioAnalysis, 'translations'>
}) {
  const details = analysis?.pronunciation
  if (!details) return null

  const observations = translated?.pronunciation?.observations ?? details.observations
  const limitations = translated?.limitations ?? analysis.limitations
  const scores = [
    { label: 'pronunciationAccuracy', score: details.accuracy },
    { label: 'pronunciationFluency', score: details.fluency },
    { label: 'pronunciationProsody', score: details.prosody },
  ] as const

  return (
    <section className="audio-feedback-section pronunciation-feedback">
      <strong>{classroomMessage(locale, 'pronunciationAnalysis')}</strong>
      <dl className="audio-analysis-grid">
        {scores.map(({ label, score }) => (
          <div key={label}>
            <dt>{classroomMessage(locale, label)}</dt>
            <dd>{score === null ? classroomMessage(locale, 'pronunciationUnassessed') : `${score}/100`}</dd>
          </div>
        ))}
      </dl>
      {details.reference_text && (
        <details>
          <summary>{classroomMessage(locale, 'pronunciationReference')}</summary>
          <p>{details.reference_text}</p>
        </details>
      )}
      {observations.length > 0 && (
        <ul>
          {observations.map(({ excerpt, observation, practice }, index) => (
            <li key={index}>
              <strong>{excerpt}</strong>
              <p>{observation}</p>
              <p>{classroomMessage(locale, 'pronunciationPractice')} · {practice}</p>
            </li>
          ))}
        </ul>
      )}
      {limitations.length > 0 && <p className="muted">{limitations.join(' · ')}</p>}
    </section>
  )
}
