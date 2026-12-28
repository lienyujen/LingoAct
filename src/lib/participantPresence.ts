import { requireSupabase } from './supabase'

// Reports that a student is still here, and how long the page spent in the
// background. Without this last_seen_at keeps the value it was given at join,
// which made the report's "last activity" column a copy of the join time.
const HEARTBEAT_MS = 45_000

type Args = {
  sessionId: string
  participantId: string
  participantToken: string
  // What the page is being read in, asked for at send time. The server
  // translates a dispatch into the languages the room is actually using, so a
  // language nobody reads never costs anything.
  locale: () => string
  onIdentityChange?: (participantId: string) => void
}

export function trackParticipantPresence({ sessionId, participantId, participantToken, locale, onIdentityChange }: Args) {
  let hiddenSince = document.visibilityState === 'hidden' ? Date.now() : 0
  let unreportedMs = 0
  let stopped = false
  let sending = false
  let finalPending = false
  let finalSent = false
  let lastSentAt = -Infinity
  let returnTimer: number | undefined
  // Restarts whenever they leave, so it measures one unbroken stretch of
  // attention rather than the total time they happened to be present.
  let focusedSince = document.visibilityState === 'visible' ? Date.now() : 0

  const settle = () => {
    if (!hiddenSince) return
    unreportedMs += Date.now() - hiddenSince
    hiddenSince = 0
  }

  const send = async (keepalive = false) => {
    if (keepalive && finalSent) return
    if (sending) {
      if (keepalive) finalPending = true
      return
    }
    sending = true
    if (keepalive) finalSent = true
    lastSentAt = Date.now()
    settle()
    const unfocusedMs = unreportedMs
    unreportedMs = 0
    const focusStreakMs = focusedSince ? Date.now() - focusedSince : 0
    try {
      const { data, error } = await requireSupabase().functions.invoke('participant-action', {
        timeout: 10_000,
        body: { action: 'heartbeat', sessionId, participantId, participantToken, unfocusedMs, focusStreakMs, locale: locale() },
        ...(keepalive ? { headers: { 'keep-alive': 'true' } } : {}),
      })
      // Put it back rather than lose it, so a dropped beat does not understate
      // how long the student was away.
      if (error) unreportedMs += unfocusedMs
      else if (!stopped && typeof data?.replacementParticipantId === 'string') onIdentityChange?.(data.replacementParticipantId)
    } catch {
      unreportedMs += unfocusedMs
    } finally {
      sending = false
    }
    if (document.visibilityState === 'hidden' && !hiddenSince) hiddenSince = Date.now()
    if (finalPending) { finalPending = false; void send(true) }
  }

  const onVisibility = () => {
    window.clearTimeout(returnTimer)
    if (document.visibilityState === 'hidden') {
      if (!hiddenSince) hiddenSince = Date.now()
      focusedSince = 0
      return
    }
    settle()
    focusedSince = Date.now()
    // Report as soon as they come back, so a long absence is not held until the
    // next beat — or lost entirely if they close the tab first.
    if (navigator.onLine === false) return
    const delay = Math.max(0, 5000 - (Date.now() - lastSentAt))
    returnTimer = window.setTimeout(() => {
      if (!stopped && document.visibilityState !== 'hidden' && navigator.onLine !== false) void send()
    }, delay)
  }
  const onPageShow = () => { finalSent = false }

  const timer = window.setInterval(() => { if (!stopped && navigator.onLine !== false && document.visibilityState !== 'hidden') void send() }, HEARTBEAT_MS + Math.random() * 15_000)
  const onPageHide = () => { if (!stopped) void send(true) }
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('pageshow', onPageShow)
  const initialTimer = window.setTimeout(() => {
    if (!stopped && navigator.onLine !== false && document.visibilityState !== 'hidden') void send()
  }, 5000 + Math.random() * 10000)

  return () => {
    stopped = true
    window.clearInterval(timer)
    window.clearTimeout(initialTimer)
    window.clearTimeout(returnTimer)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pagehide', onPageHide)
    window.removeEventListener('pageshow', onPageShow)
    void send(true)
  }
}
