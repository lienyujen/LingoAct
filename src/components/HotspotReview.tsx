import { useCallback, useEffect, useState } from 'react'
import { Cursor, X } from '@phosphor-icons/react'
import { HotspotImage } from './HotspotImage'
import { getPresenterCredential } from '../lib/presenterAuth'
import { parsePins, pinColor, pinLabel, type HotspotArea } from '../lib/hotspot'
import { usePresenterText } from '../lib/presenterI18n'
import { createSerializedReload } from '../lib/serializedReload'
import { requireSupabase } from '../lib/supabase'

type Scores = Array<{ participant_id: string; hits: number }>
type HotspotResult = {
  question: { id: string; title: string; prompt_text: string | null; max_pins: number | null; status?: string; hotspot_live?: boolean }
  answers: Array<{ participant_id: string; participant_name: string; answer_values: string[] | null }>
  imageUrl: string | null
  scorecard?: { areas: HotspotArea[]; scores: Scores } | null
}

export function HotspotReview({ sessionId, questionId, anonymousEnabled, onClose }: {
  sessionId: string
  questionId: string
  anonymousEnabled: boolean
  onClose: () => void
}) {
  const t = usePresenterText()
  const [result, setResult] = useState<HotspotResult | null>(null)
  const [reload] = useState(createSerializedReload)
  const [anonymous, setAnonymous] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [actionFailed, setActionFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [areas, setAreas] = useState<HotspotArea[]>([])
  const [redraw, setRedraw] = useState<number | null>(null)
  const [preview, setPreview] = useState<Scores | null>(null)

  const request = useCallback(async (action: string, requestedAreas?: HotspotArea[]) => {
    const presenterToken = getPresenterCredential(sessionId)
    if (presenterToken === null) throw new Error('Presenter authorization required.')
    const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
      body: { action, sessionId, presenterToken, questionId, areas: requestedAreas },
    })
    if (error || !data) throw error || new Error('Missing hotspot result.')
    return data
  }, [questionId, sessionId])

  const load = useCallback(() => reload(async () => {
    try {
      setResult(await request('get_hotspot_result'))
      setLoadFailed(false)
    } catch {
      setLoadFailed(true)
    }
  }), [reload, request])

  useEffect(() => {
    const supabase = requireSupabase()
    const refresh = () => { void load() }
    const channel = supabase.channel(`hotspot:${questionId}`)
      .on('broadcast', { event: 'refresh' }, refresh)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'questions', filter: `id=eq.${questionId}` }, refresh)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'answers', filter: `question_id=eq.${questionId}` }, refresh)
      .subscribe(status => { if (status === 'SUBSCRIBED') refresh() })
    refresh()
    // A disconnected room can still catch up; a connected room refreshes on
    // the broadcast, including when the last pin is removed.
    const timer = window.setInterval(refresh, 15_000)
    window.addEventListener('online', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', refresh)
      void supabase.removeChannel(channel)
    }
  }, [load, questionId])

  const hiddenNames = anonymousEnabled || anonymous
  const answers = result?.answers || []
  const pins = answers.flatMap((entry, index) => parsePins(entry.answer_values).map(point => ({
    ...point,
    label: pinLabel(entry.participant_name, hiddenNames, index),
    color: pinColor(entry.participant_id),
  })))
  const locked = result?.question.status === 'stopped'
  const live = Boolean(result?.question.hotspot_live)
  const limit = result?.question.max_pins || 1
  const saved = result?.scorecard
  const visibleAreas = saved?.areas || areas
  const scores = saved?.scores || preview
  const hitsByStudent = new Map(scores?.map(row => [row.participant_id, row.hits]))
  const editable = live && locked && !saved && !busy

  function changeAreas(next: HotspotArea[], replace: number | null = null) {
    setPreview(null)
    setAreas(next)
    setRedraw(replace)
  }

  async function run(action: 'lock_hotspot_pins' | 'preview_hotspot_score' | 'confirm_hotspot_score') {
    setBusy(true)
    setActionFailed(false)
    try {
      const data = await request(action, areas)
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
        {result && <p className="muted">{t(live ? 'hotspotLiveTally' : 'hotspotTally', { people: answers.length, pins: pins.length })}</p>}
        {live && !locked && <button disabled={busy} type="button" onClick={() => void run('lock_hotspot_pins')}>{t('hotspotLock')}</button>}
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
                onDrawArea={editable && (areas.length < limit || redraw !== null) ? area => changeAreas(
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
                      {!saved && <>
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
