import { classroomMessage, readAloudFocusLabel } from '../lib/classroomMessages'
import type { AudioAnalysis } from '../types'

export function PronunciationFeedback({ analysis, locale, translated = analysis?.translations?.[locale] }: {
  analysis: AudioAnalysis | null | undefined
  locale: string
  translated?: Omit<AudioAnalysis, 'translations'>
}) {
  const details = analysis?.pronunciation
  if (!details) return null

  const translatedObservations = translated?.pronunciation?.observations
  const needsConfirmation = details.kind && details.audio_evidence !== 'clear'
  const heading = details.kind ? 'readAloudFeedback' : 'pronunciationAnalysis'
  const limitations = translated?.limitations ?? analysis.limitations
  const scores = details.kind ? [] : [
    { label: 'pronunciationAccuracy', score: details.accuracy },
    { label: 'pronunciationFluency', score: details.fluency },
    { label: 'pronunciationProsody', score: details.prosody },
  ] as const

  return (
    <section className="audio-feedback-section pronunciation-feedback">
      <strong>{classroomMessage(locale, heading)}</strong>
      {needsConfirmation && <p>{classroomMessage(locale, 'readAloudNeedsConfirmation')}</p>}
      {scores.length > 0 && <dl className="audio-analysis-grid">
        {scores.map(({ label, score }) => (
          <div key={label}>
            <dt>{classroomMessage(locale, label)}</dt>
            <dd>{score === null ? classroomMessage(locale, 'pronunciationUnassessed') : `${score}/100`}</dd>
          </div>
        ))}
      </dl>}
      {details.reference_text ? (
        <details>
          <summary>{classroomMessage(locale, 'pronunciationReference')}</summary>
          <p>{details.reference_text}</p>
        </details>
      ) : details.kind === 'en' && <p>{classroomMessage(locale, 'readAloudReferenceUnavailable')}</p>}
      {details.observations.length > 0 && (
        <ul>
          {details.observations.map((item, index) => {
            const localized = translatedObservations?.[index] ?? item
            const focus = 'focus' in item ? readAloudFocusLabel(locale, item.focus) : ''
            const uncertain = 'status' in item && item.status === 'needs_confirmation'
            const label = [focus, item.excerpt, uncertain && classroomMessage(locale, 'readAloudNeedsConfirmation')]
              .filter(Boolean).join(' · ')
            return (
              <li key={index}>
                {label && <strong>{label}</strong>}
                {localized.observation && <p>{localized.observation}</p>}
                {!uncertain && localized.practice && <p>{classroomMessage(locale, 'pronunciationPractice')} · {localized.practice}</p>}
              </li>
            )
          })}
        </ul>
      )}
      {limitations.length > 0 && <p className="muted">{limitations.join(' · ')}</p>}
    </section>
  )
}
