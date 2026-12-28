import { useRef, useState } from 'react'
import { Cursor, X } from '@phosphor-icons/react'
import { HotspotImage } from './HotspotImage'
import { parsePins, pinColor, pinLabel, type HotspotArea } from '../lib/hotspot'
import { handoffText } from '../lib/handoffText'
import { usePresenterLocale, usePresenterText } from '../lib/presenterI18n'
import { useHotspotResult, type HotspotScores } from '../lib/useHotspotResult'

export function HotspotReview({ sessionId, questionId, anonymousEnabled, onClose }: {
  sessionId: string
  questionId: string
  anonymousEnabled: boolean
  onClose: () => void
}) {
  const t = usePresenterText()
  const locale = usePresenterLocale()
  const stageId = useRef<string | null>(null)
  const { result, loadFailed, request, load } = useHotspotResult(sessionId, questionId)
  const [anonymous, setAnonymous] = useState(false)
  const [actionFailed, setActionFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [areas, setAreas] = useState<HotspotArea[]>([])
  const [redraw, setRedraw] = useState<number | null>(null)
  const [preview, setPreview] = useState<HotspotScores | null>(null)

  const hiddenNames = anonymousEnabled || anonymous
  const answers = result?.answers || []
  const pins = answers.flatMap((entry, index) => parsePins(entry.answer_values).map(point => ({
    ...point,
    participantId: entry.participant_id,
    label: pinLabel(entry.participant_name, hiddenNames, index),
    color: pinColor(entry.participant_id),
  })))
  const locked = result?.question.status === 'stopped'
  const live = Boolean(result?.question.hotspot_live)
  const limit = result?.question.max_pins || 1
  const saved = result?.scorecard
  const visibleAreas = locked ? saved?.areas || areas : [...(saved?.areas || []), ...areas]
  const scores = saved?.scores || preview
  const hitsByStudent = new Map(scores?.map(row => [row.participant_id, row.hits]))
  const editable = live && !busy && (locked ? !saved : (saved?.areas.length ?? 0) < 10)

  function changeAreas(next: HotspotArea[], replace: number | null = null) {
    setPreview(null)
    stageId.current = null
    setAreas(next)
    setRedraw(replace)
  }

  async function run(action: 'pause_hotspot_pins' | 'award_hotspot_stage' | 'preview_hotspot_score' | 'confirm_hotspot_score') {
    setBusy(true)
    setActionFailed(false)
    try {
      const fields = action === 'pause_hotspot_pins' ? { paused: !result?.question.hotspot_pins_paused }
        : action === 'award_hotspot_stage' ? { stageId: stageId.current ??= crypto.randomUUID() } : undefined
      const data = await request(action, areas, fields)
      if (action === 'award_hotspot_stage') changeAreas([])
      if (action === 'preview_hotspot_score') setPreview(data.scores)
      else await load()
    } catch {
      setActionFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <header>
        <div>
          <p className="eyebrow"><Cursor size={17} />{t('typeHotspot')}</p>
          <h2>{result?.question.prompt_text || result?.question.title || t('typeHotspot')}</h2>
        </div>
        <label className="show-answers-toggle">
          <input checked={hiddenNames} disabled={anonymousEnabled} type="checkbox" onChange={event => setAnonymous(event.target.checked)} />
          {t('anonymous')}
        </label>
        <button aria-label={t('close')} className="icon-button" title={t('close')} type="button" onClick={onClose}>
          <X size={24} />
        </button>
      </header>
      <div className="hotspot-review-tools">
        {loadFailed && <div role="alert" className="error">{t('hotspotUpdateFailed')} <button type="button" onClick={() => void load()}>{t('tryAgainLater')}</button></div>}
        {actionFailed && <p role="alert" className="error">{t('hotspotUpdateFailed')}</p>}
        {!result && !loadFailed && <p className="muted">{t('loadingSession')}</p>}
        {result && <p className="muted">{handoffText(locale, 'hotspotRespondents', { n: new Set(pins.map(pin => pin.participantId)).size })}</p>}
        {live && !locked && <>
          <button disabled={busy} type="button" onClick={() => void run('pause_hotspot_pins')}>{handoffText(locale, result?.question.hotspot_pins_paused ? 'resumePins' : 'pausePins')}</button>
          <button disabled={!editable || areas.length !== 1} type="button" onClick={() => void run('award_hotspot_stage')}>{handoffText(locale, 'awardArea')}</button>
        </>}
        {live && locked && (
          <>
            <p>{t(saved ? 'hotspotScoreSaved' : 'hotspotAreaInstructions', { used: visibleAreas.length, limit })}</p>
            {!saved && (
              <>
                <button disabled={busy || !areas.length || redraw !== null} type="button" onClick={() => void run('preview_hotspot_score')}>{t('hotspotPreview')}</button>
                {preview && <button disabled={busy} type="button" onClick={() => void run('confirm_hotspot_score')}>{t('hotspotConfirm')}</button>}
              </>
            )}
          </>
        )}
      </div>
      {result && (
        <div className="hotspot-review-body">
          {result.imageUrl && (
            <div className="hotspot-review-stage">
              <HotspotImage
                alt={t('typeHotspot')}
                imageUrl={result.imageUrl}
                pins={pins}
                areas={visibleAreas}
                onDrawArea={editable && (!locked || areas.length < limit || redraw !== null) ? area => changeAreas(!locked ? [area] :
                  redraw === null ? [...areas, area] : areas.map((previous, index) => index === redraw ? area : previous),
                ) : undefined}
              />
            </div>
          )}
          {(visibleAreas.length > 0 || scores) && (
            <aside className="hotspot-review-scores">
              {visibleAreas.length > 0 && (
                <ol aria-label={t('hotspotAreas')}>
                  {visibleAreas.map((_, index) => (
                    <li key={index}>
                      <span>{t('hotspotArea', { n: index + 1 })}</span>
                      {locked && !saved && <>
                        <button aria-pressed={redraw === index} disabled={!editable} type="button" onClick={() => changeAreas(areas, redraw === index ? null : index)}>{t('hotspotRedraw')}</button>
                        <button disabled={!editable} type="button" onClick={() => changeAreas(areas.filter((_, at) => at !== index))}>{t('hotspotRemoveArea')}</button>
                      </>}
                    </li>
                  ))}
                </ol>
              )}
              {scores && <>
                <h3>{t(saved ? 'hotspotScoreSaved' : 'hotspotPreview')}</h3>
                <ul className="hotspot-score-list" aria-label={t('hotspotPreview')}>
                  {answers.map((answer, index) => (
                    <li key={answer.participant_id}>
                      <span>{hiddenNames ? t('hotspotAnonymousStudent', { n: index + 1 }) : answer.participant_name}</span>
                      <strong>+{2 * (hitsByStudent.get(answer.participant_id) || 0)}</strong>
                    </li>
                  ))}
                </ul>
              </>}
            </aside>
          )}
        </div>
      )}
    </>
  )
}
