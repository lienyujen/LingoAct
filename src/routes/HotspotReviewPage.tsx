import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { HotspotReview } from '../components/HotspotReview'
import { PresenterLanguageScope, storedPresenterLocale } from '../lib/presenterI18n'
import { requireSupabase } from '../lib/supabase'

export function HotspotReviewPage() {
  const { sessionId = '', questionId = '' } = useParams()
  const [anonymous, setAnonymous] = useState(true)

  useEffect(() => {
    const supabase = requireSupabase()
    let active = true
    const load = async () => {
      const { data } = await supabase.from('sessions').select('anonymous_enabled').eq('id', sessionId).maybeSingle()
      if (active && data) setAnonymous(Boolean(data.anonymous_enabled))
    }
    const channel = supabase.channel(`hotspot-session:${questionId}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'sessions', filter: `id=eq.${sessionId}` }, () => void load())
      .subscribe(status => { if (status === 'SUBSCRIBED') void load() })
    void load()
    return () => { active = false; void supabase.removeChannel(channel) }
  }, [sessionId, questionId])

  return (
    <PresenterLanguageScope value={storedPresenterLocale(sessionId)}>
      <main className="hotspot-review-window">
        <HotspotReview key={questionId} sessionId={sessionId} questionId={questionId} anonymousEnabled={anonymous} onClose={() => window.lingoActDesktop?.close()} />
      </main>
    </PresenterLanguageScope>
  )
}
