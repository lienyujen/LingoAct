import { classroomMessage } from '../lib/classroomMessages'
import type { AudioAnalysis } from '../types'

export function MandarinOralFeedback({ analysis, locale }: { analysis: AudioAnalysis; locale: string }) {
  return (
    <>
      <div className="audio-analysis-grid">
        <div><strong>{classroomMessage(locale, 'oralTask')}</strong><p>{analysis.completeness}</p></div>
        <div><strong>{classroomMessage(locale, 'oralIntelligibility')}</strong><p>{analysis.clarity}</p></div>
        <div><strong>{classroomMessage(locale, 'oralContext')}</strong><p>{analysis.relevance}</p></div>
        <div><strong>{classroomMessage(locale, 'oralTextType')}</strong><p>{analysis.text_type}</p></div>
      </div>
      {analysis.limitations.length > 0 && (
        <div className="audio-feedback-section">
          <strong>{classroomMessage(locale, 'oralEvidenceLimits')}</strong>
          <ul>{analysis.limitations.map(item => <li key={item}>{item}</li>)}</ul>
        </div>
      )}
    </>
  )
}
