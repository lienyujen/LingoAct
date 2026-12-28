import { useCallback, useEffect, useState } from 'react'
import { getPresenterCredential } from './presenterAuth'
import type { HotspotArea } from './hotspot'
import { createBatchedRefresh } from './realtimeSnapshot'
import { createSerializedReload } from './serializedReload'
import { requireSupabase } from './supabase'

export type HotspotScores = Array<{ participant_id: string; hits: number }>
type HotspotResult = {
  question: { id: string; title: string; prompt_text: string | null; max_pins: number | null; status?: string; hotspot_live?: boolean; hotspot_pins_paused?: boolean }
  answers: Array<{ participant_id: string; participant_name: string; answer_values: string[] | null }>
  imageUrl: string | null
  scorecard?: { areas: HotspotArea[]; scores: HotspotScores; staged?: boolean } | null
}

export function useHotspotResult(sessionId: string, questionId: string) {
  const [result, setResult] = useState<HotspotResult | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reload] = useState(createSerializedReload)
  const request = useCallback(async (action: string, requestedAreas?: HotspotArea[], fields?: Record<string, unknown>) => {
    const presenterToken = getPresenterCredential(sessionId)
    if (presenterToken === null) throw new Error('Presenter authorization required.')
    const { data, error } = await requireSupabase().functions.invoke('presenter-action', {
      body: { action, sessionId, presenterToken, questionId, areas: requestedAreas, ...fields },
    })
    if (error || !data) throw error || new Error('Missing hotspot result.')
    return data
  }, [questionId, sessionId])

  const load = useCallback(() => reload(async () => {
    try {
      const next = await request('get_hotspot_result') as HotspotResult
      if (next.question.id === questionId) setResult(next)
      setLoadFailed(false)
    } catch {
      setLoadFailed(true)
    }
  }), [reload, request])

  useEffect(() => {
    const supabase = requireSupabase()
    let connected = false
    const batch = createBatchedRefresh(async () => { if (document.visibilityState !== 'hidden') await load() })
    const refresh = () => { if (document.visibilityState !== 'hidden') batch.request() }
    const channel = supabase.channel(`hotspot:${questionId}`)
      .on('broadcast', { event: 'refresh' }, refresh)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'questions', filter: `id=eq.${questionId}` }, refresh)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'answers', filter: `question_id=eq.${questionId}` }, refresh)
      .subscribe(status => {
        connected = status === 'SUBSCRIBED'
        if (connected) refresh()
      })
    refresh()
    // A visible review catches up after a dropped connection. Connected
    // viewers read only when the database reports changed positions.
    const timer = window.setInterval(() => { if (!connected) refresh() }, 15_000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('online', refresh)
    return () => {
      batch.stop()
      window.clearInterval(timer)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
      void supabase.removeChannel(channel)
    }
  }, [load, questionId])

  return { result: result?.question.id === questionId ? result : null, loadFailed, request, load }
}
