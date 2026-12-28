import type { ParticipationAudio } from '../lib/participation'
import { handoffText } from '../lib/handoffText'
import { groupText } from '../lib/groupText'
import { groupStandings } from '../lib/classroomGroups'
import { ManualClassroomGroups } from '../components/ManualClassroomGroups'
import { onlineClassIds } from '../lib/classroomProjection'
import { createBatchedRefresh, createRealtimeSnapshot, readScoreRows } from '../lib/realtimeSnapshot'
import { createSerializedReload } from '../lib/serializedReload'
import { uiText } from '../lib/uiText'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { CheckCircle, ClipboardText, Hand, LinkSimpleHorizontalIcon, Network, Plus, SortDescending, UserMinus, Users, X } from '@phosphor-icons/react'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { RosterManager } from '../components/RosterManager'
import { edgeFunctionErrorMessage } from '../lib/edgeError'
import { getPresenterCredential } from '../lib/presenterAuth'
import { isSupabaseConfigured, requireSupabase } from '../lib/supabase'
import { useSessionPresence } from '../lib/useSessionPresence'
import { answerableQuestions, buzzerWinsFrom, participationRows, questionExpectsAnswer } from '../lib/participation'
import { getRoster, getSessionRosterId, matchRoster } from '../lib/classRoster'
import type { ClassRoster } from '../lib/classRoster'
import type { ParticipationRow } from '../lib/participation'
import type {
  Answer,
  BoardPost,
  ClassroomGroup,
  FileResponse,
  Message,
  Participant,
  ParticipantPoint,
  Question,
  Session,
  SessionCustomQuizResults,
  SessionEvent,
} from '../types'
import {
  PresenterLanguageScope,
  presenterLocaleFor,
  presenterLookup,
  storedPresenterLocale,
} from '../lib/presenterI18n'
import type { PresenterMessageKey } from '../lib/presenterI18n'

const sortModes = ['engagement', 'name', 'joined', 'group'] as const
type SortMode = typeof sortModes[number]

const sortLabels: Record<SortMode, PresenterMessageKey> = {
  engagement: 'sortEngagement',
  name: 'sortName',
  joined: 'sortJoined',
  group: 'sortGroup',
}

function minutes(ms: number) {
  return Math.round(ms / 60_000)
}

// One line of the window. A class list adds a second kind of line to what used
// to be a straight rendering of the participants table: someone who is on the
// list and has not turned up has no participant row at all, so everything that
// hangs off one has to be optional here.
type RosterRow = {
  key: string
  name: string
  studentNo: string
  unit: string
  group?: ClassroomGroup & { order: number }
  // Null for a name on the list that nobody has joined under.
  participation: ParticipationRow | null
  online: boolean
  onRoster: boolean
  score: number
  manualPoints: number
}

// Its own window so the presenter can keep the roster in view while working,
// rather than a panel that covers the controls it sits on.
export function RosterPage() {
  const { sessionId = '' } = useParams()
  const [participants, setParticipants] = useState<Participant[]>([])
  const [questions, setQuestions] = useState<Question[]>([])
  const [answers, setAnswers] = useState<Answer[]>([])
  const [messages, setMessages] = useState<Message[]>([])
  const [points, setPoints] = useState<ParticipantPoint[]>([])
  const [quiz, setQuiz] = useState<SessionCustomQuizResults | null>(null)
  const [boardPosts, setBoardPosts] = useState<BoardPost[]>([])
  // The session row carries two things this window needs and nothing else
  // knows: which question the class is actually on, and which language it is
  // being taught in.
  const [groupsOpen, setGroupsOpen] = useState(false)
  const [session, setSession] = useState<Session | null>(null)
  const [audioMarks, setAudioMarks] = useState<ParticipationAudio[]>([])
  const [uploadMarks, setUploadMarks] = useState<FileResponse[]>([])
  const [events, setEvents] = useState<SessionEvent[]>([])
  const [sort, setSort] = useState<SortMode>('engagement')
  const [roster, setRoster] = useState<ClassRoster | null>(null)
  const [managerOpen, setManagerOpen] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [pendingRemoval, setPendingRemoval] = useState<{ id: string; name: string } | null>(null)
  const [error, setError] = useState('')
  const { onlineParticipantIds } = useSessionPresence(sessionId, { role: 'presenter' })

  // Its own window, so it resolves the class's teaching language itself. The
  // presenter's window already wrote it down when it opened this one, which
  // saves the first paint from arriving in the wrong language and then
  // switching once the session row lands.
  const locale = session
    ? presenterLocaleFor(session.teaching_language, session.system_language, session.guidance_language)
    : storedPresenterLocale(sessionId)
  const t = presenterLookup(locale)

  // Read from this computer rather than the database; see lib/classRoster.ts.
  const readRoster = useCallback(() => {
    const rosterId = getSessionRosterId(sessionId)
    setRoster(rosterId ? getRoster(rosterId) : null)
  }, [sessionId])

  useEffect(() => { readRoster() }, [readRoster])

  const participantSnapshot = useRef(createRealtimeSnapshot())
  const [serializedRosterLoad] = useState(createSerializedReload)
  const load = useCallback(() => serializedRosterLoad(async () => {
    if (!isSupabaseConfigured || !sessionId) return
    const supabase = requireSupabase()
    participantSnapshot.current.begin()
    const [p, q, a, m, e, pt, s] = await Promise.all([
      readScoreRows((start, end) => supabase.from('participants').select('*').eq('session_id', sessionId).order('joined_at').order('id').range(start, end)).then(data => ({ data, error: null }), error => ({ data: null, error })),
      readScoreRows((start, end) => supabase.from('questions').select('*').eq('session_id', sessionId).order('created_at').order('id').range(start, end)).then(data => ({ data, error: null }), error => ({ data: null, error })),
      readScoreRows((start, end) => supabase.from('answers').select('*').eq('session_id', sessionId).order('id').range(start, end)).then(data => ({ data, error: null }), error => ({ data: null, error })),
      readScoreRows((start, end) => supabase.from('messages').select('*').eq('session_id', sessionId).order('id').range(start, end)).then(data => ({ data, error: null }), error => ({ data: null, error })),
      readScoreRows((start, end) => supabase.from('session_events').select('*').eq('session_id', sessionId).eq('event_type', 'buzzer').order('id').range(start, end)).then(data => ({ data, error: null }), error => ({ data: null, error })),
      readScoreRows((start, end) => supabase.from('participant_points').select('*').eq('session_id', sessionId).order('id').range(start, end)).then(data => ({ data, error: null }), error => ({ data: null, error })),
      supabase.from('sessions').select('*').eq('id', sessionId).maybeSingle(),
    ])
    // Someone the presenter removed keeps their row, because everything they
    // answered hangs off it, but they are no longer in the class.
    if (p.error) participantSnapshot.current.abort()
    else participantSnapshot.current.replace({ participants: p.data || [] })
    setParticipants(participantSnapshot.current.rows<Participant>('participants').filter(entry => !entry.removed_at))
    if (!q.error) setQuestions((q.data || []) as Question[])
    if (!a.error) setAnswers((a.data || []) as Answer[])
    if (!m.error) setMessages((m.data || []) as Message[])
    if (!e.error) setEvents((e.data || []) as SessionEvent[])
    if (!pt.error) setPoints((pt.data || []) as ParticipantPoint[])
    setSession((s.data || null) as Session | null)
    // Say so rather than showing a zero. A missing grant on this table comes back
    // as an error here and an empty array, so the + button appeared to do nothing
    // while every tap was in fact being recorded — the failure looked like a
    // broken button instead of a database that had not been brought up to date.
    if (pt.error) {
      setError(presenterLookup(presenterLocaleFor((s.data as Session | null)?.teaching_language, (s.data as Session | null)?.system_language, (s.data as Session | null)?.guidance_language))('pointsUnavailable'))
      return
    }

    // Quiz attempts, marked uploads and board cards only come back through the
    // presenter action — file_responses is private to the presenter — and the
    // score would be wrong without them.
    const presenterToken = getPresenterCredential(sessionId)
    if (presenterToken === null) return
    const [quizResult, uploadResult, boardResult, audioResult] = await Promise.all([
      supabase.functions.invoke('presenter-action', {
        body: { action: 'get_session_custom_quiz_results', sessionId, presenterToken, attemptsOnly: true },
      }),
      supabase.functions.invoke('presenter-action', {
        body: { action: 'get_file_responses', sessionId, presenterToken },
      }),
      supabase.functions.invoke('presenter-action', {
        body: { action: 'get_session_board_posts', sessionId, presenterToken },
      }),
      supabase.functions.invoke('presenter-action', { body: { action: 'get_session_audio_scores', sessionId, presenterToken } }),
    ])
    if (quizResult.data) setQuiz(quizResult.data as SessionCustomQuizResults)
    if (uploadResult.data) setUploadMarks((uploadResult.data.responses || []) as FileResponse[])
    if (audioResult.data) setAudioMarks((audioResult.data.responses || []) as ParticipationAudio[])
    if (boardResult.data) setBoardPosts((boardResult.data.posts || []) as BoardPost[])
  }), [sessionId, serializedRosterLoad])

  // A class of 145 writes last_seen_at 4.8 times a second between them, and
  // every one of those used to pull the whole session back — participants,
  // answers, messages, questions and events — and then recompute attention for
  // everyone. The changed row is already in the payload, so it is applied
  // straight to the list instead.
  const applyParticipant = useCallback((payload: {
    eventType: string
    new: Record<string, unknown>
    old: Record<string, unknown>
  }) => {
    participantSnapshot.current.update('participants', payload)
    setParticipants((current) => {
      if (payload.eventType === 'DELETE') {
        const goneId = payload.old?.id as string | undefined
        return goneId ? current.filter((entry) => entry.id !== goneId) : current
      }
      const row = payload.new as unknown as Participant
      if (!row?.id) return current
      // Removing someone is an UPDATE that sets removed_at, and this list is
      // built with those filtered out — so applying the row verbatim would put
      // them straight back.
      if (row.removed_at) return current.filter((entry) => entry.id !== row.id)
      // Appended rather than sorted: the list already arrives in joined_at
      // order and somebody we have not seen before joined last, so the order
      // holds without reading that field off every row.
      const at = current.findIndex((entry) => entry.id === row.id)
      if (at < 0) return [...current, row]
      const next = [...current]
      next[at] = row
      return next
    })
  }, [])

  // Answers, points and board cards arrive in bursts — a whole class at once —
  // and they all want the same reload.
  const rosterBatch = useRef<ReturnType<typeof createBatchedRefresh> | null>(null)
  const scheduleLoad = useCallback(() => rosterBatch.current?.request(), [])
  useEffect(() => {
    const batch = createBatchedRefresh(async () => { try { await load() } catch { /* Reconnect/correction retries a failed snapshot. */ } })
    rosterBatch.current = batch
    return () => { batch.stop(); rosterBatch.current = null }
  }, [load])

  useEffect(() => {
    void load()
    if (!isSupabaseConfigured || !sessionId) return
    const supabase = requireSupabase()
    const channel = supabase.channel(`roster:${sessionId}`)
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'participants', filter: `session_id=eq.${sessionId}` }, applyParticipant)
    for (const table of ['answers', 'messages', 'questions', 'session_events', 'participant_points', 'board_posts', 'sessions']) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table, filter: table === 'sessions' ? `id=eq.${sessionId}` : `session_id=eq.${sessionId}` }, scheduleLoad)
    }
    channel.subscribe(status => { if (status === 'SUBSCRIBED') scheduleLoad() })
    window.addEventListener('online', scheduleLoad)
    // Attention is reported on a heartbeat rather than as a row change, so the
    // figures need a nudge to stay current.
    const timer = window.setInterval(scheduleLoad, 30_000)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', scheduleLoad)
      void supabase.removeChannel(channel)
    }
  }, [applyParticipant, load, scheduleLoad, sessionId])

  const activeQuestion = useMemo(() => {
    const current = session?.current_question_id
      ? questions.find((question) => question.id === session.current_question_id && question.status === 'active')
      : null
    if (current && questionExpectsAnswer(current)) return current
    // Nothing current, or it has been stopped: fall back to an open question
    // that is not the board, and only then to the board itself.
    const openOnes = answerableQuestions(questions.filter((question) => question.status === 'active'))
    return openOnes.find((question) => question.type !== 'board') || openOnes[0] || null
  }, [questions, session?.current_question_id])

  const pointsByParticipant = useMemo(() => {
    const totals = new Map<string, { total: number; manual: number }>()
    for (const award of points) {
      const points = totals.get(award.participant_id) || { total: 0, manual: 0 }
      points.total += award.points
      if (!award.hotspot_question_id && !award.group_award_id) points.manual += award.points
      totals.set(award.participant_id, points)
    }
    return totals
  }, [points])

  const groupState = session?.classroom_groups
  const [groupAwards, setGroupAwards] = useState<Record<string, string> | null>(null)
  const awardRequest = useRef<string | null>(null)
  const separateNumbers = useMemo(() => {
    const sameName = new Map<string, Participant[]>()
    for (const person of participants) {
      if (!person.identity_separated || person.removed_at) continue
      const name = person.name.trim().toLowerCase()
      const peers = sameName.get(name) || []
      peers.push(person)
      sameName.set(name, peers)
    }
    const numbers = new Map<string, number>()
    for (const peers of sameName.values()) {
      if (peers.length < 2) continue
      peers.sort((a, b) => a.joined_at.localeCompare(b.joined_at) || a.id.localeCompare(b.id))
        .forEach((person, index) => numbers.set(person.id, index + 1))
    }
    return numbers
  }, [participants])

  async function awardGroups() {
    const awards = Object.fromEntries(Object.entries(groupAwards || {}).filter(([, value]) => value.trim()).map(([id, value]) => [id, Number(value)]))
    if (!Object.keys(awards).length) return
    awardRequest.current ??= crypto.randomUUID()
    setBusyId('group-awards')
    try {
      if (await callPresenter({ action: 'award_group_points', requestId: awardRequest.current, awards }, t('awardFailed'))) {
        awardRequest.current = null
        setGroupAwards(null)
        await load()
      }
    } finally {
      setBusyId('')
    }
  }

  async function splitDevices(participantId: string) {
    setBusyId(participantId)
    try {
      if (await callPresenter({ action: 'split_participant_devices', participantId }, handoffText(locale, 'splitDevices'))) await load()
    } finally {
      setBusyId('')
    }
  }

  const rows = useMemo(() => {
    const computed = participationRows({
      participants,
      questions,
      answers,
      messages,
      quizAttempts: quiz?.attempts || [],
      audioMarks,
      surveyQuestionIds: quiz?.quizzes.filter(item => typeof item.survey_description === 'string').map(item => item.question_id),
      buzzerWins: buzzerWinsFrom(events),
      uploadMarks,
      boardPosts,
    }, t)
    const byParticipantId = new Map(computed.map((row) => [row.participant.id, row]))
    const groupsById = new Map(groupState?.groups.map((group, order) => [group.id, { ...group, order }]))
    const liveIds = new Set(onlineClassIds(participants, onlineParticipantIds))
    const online = (participantId: string | null) => Boolean(participantId) && liveIds.has(participantId as string)

    const toRow = (
      participation: ParticipationRow | null,
      name: string,
      studentNo: string,
      unit: string,
      onRoster: boolean,
      key: string,
    ): RosterRow => {
      const participantId = participation?.participant.id || ''
      const awards = pointsByParticipant.get(participantId)
      const groupId = groupState?.members[participantId]
      return {
        key,
        name,
        studentNo,
        unit,
        group: groupId ? groupsById.get(groupId) : undefined,
        participation,
        online: online(participation?.participant.id || null),
        onRoster,
        score: (participation?.score || 0) + (awards?.total || 0),
        manualPoints: awards?.manual || 0,
      }
    }

    if (!roster) {
      return computed.map((row) => toRow(row, row.participant.name, '', '', false, row.participant.id))
    }

    const { matches, matchedParticipantIds } = matchRoster(roster.entries, participants)
    // The class list first, in the order the presenter put it in, so a teacher
    // reading down it is reading their own list. The name shown is the one on
    // the list, not the one the student typed — that is the whole point of
    // matching, and the two differ by exactly the spacing being ignored.
    const listed = matches.map(({ entry, participantId }) => toRow(
      participantId ? byParticipantId.get(participantId) || null : null,
      entry.name,
      entry.studentNo,
      entry.unit,
      true,
      entry.id,
    ))
    // Whoever typed something that is not on the list still joined, under what
    // they typed. They are not an error, just not identified.
    const unlisted = computed
      .filter((row) => !matchedParticipantIds.has(row.participant.id))
      .map((row) => toRow(row, row.participant.name, '', '', false, row.participant.id))

    return [...listed, ...unlisted]
  // boardPosts belongs here: the cards arrive from their own call, so a memo
  // that did not watch them left 未作答 wrong until something else happened to
  // change and force a recompute.
  }, [answers, audioMarks, boardPosts, events, groupState, messages, onlineParticipantIds, participants, pointsByParticipant, questions, quiz, roster, t, uploadMarks])

  const sortedRows = useMemo(() => {
    const scored = rows.some(row => row.score > 0)
    return [...rows].sort((a, b) => {
      // A raised hand outranks every sort, because it is a question waiting to
      // be taken and a teacher scanning for one should never have to look past
      // the top of the list. Longest wait first among them, which is the order
      // the hands actually went up in.
      const aHand = a.participation?.participant.hand_raised_at || ''
      const bHand = b.participation?.participant.hand_raised_at || ''
      if (Boolean(aHand) !== Boolean(bHand)) return aHand ? -1 : 1
      if (aHand && bHand && aHand !== bHand) return aHand.localeCompare(bHand)
      // Whoever is not here is not actionable, so they sink regardless of sort —
      // and someone on the list who never turned up sinks furthest.
      if (a.online !== b.online) return a.online ? -1 : 1
      if (Boolean(a.participation) !== Boolean(b.participation)) return a.participation ? -1 : 1
      if (sort === 'group') {
        const order = (a.group?.order ?? Number.MAX_SAFE_INTEGER) - (b.group?.order ?? Number.MAX_SAFE_INTEGER)
        return order || a.name.localeCompare(b.name, locale)
      }
      if (sort === 'name') return a.name.localeCompare(b.name, 'zh-Hant')
      if (sort === 'joined') {
        const left = a.participation?.participant.joined_at || ''
        const right = b.participation?.participant.joined_at || ''
        return left.localeCompare(right)
      }
      // Before anyone has done anything the scores are all zero and the order
      // would be arbitrary, so fall back to something stable and readable.
      if (!scored) return a.name.localeCompare(b.name, 'zh-Hant')
      return b.score - a.score
    })
  }, [locale, rows, sort])

  const onlineCount = sortedRows.filter((row) => row.online).length
  const raisedCount = sortedRows.filter((row) => row.participation?.participant.hand_raised_at).length
  const joinedCount = participants.length

  async function callPresenter(body: Record<string, unknown>, failure: string) {
    const presenterToken = getPresenterCredential(sessionId)
    if (presenterToken === null) { setError(t('rosterNoRights')); return false }
    try {
      const { data, error: callError } = await requireSupabase().functions.invoke('presenter-action', {
        body: { ...body, sessionId, presenterToken },
      })
      if (callError) throw new Error(await edgeFunctionErrorMessage(callError, failure))
      if (data?.message && !data?.ok && !data?.point) throw new Error(data.message)
      setError('')
      return true
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : failure)
      return false
    }
  }

  // One hand, or every hand at once when the presenter has finished taking
  // questions. Omitting the id is what means "all of them".
  async function lowerHands(participantId?: string) {
    setBusyId(participantId || 'all')
    if (await callPresenter({ action: 'lower_hands', participantId }, t('lowerHandsFailed'))) {
      setParticipants(current => current.map(row => {
        if (participantId && row.id !== participantId) return row
        const next = { ...row, hand_raised_at: null }
        participantSnapshot.current.update('participants', { eventType: 'UPDATE', new: next, old: {} })
        return next
      }))
      scheduleLoad()
    }
    setBusyId('')
  }

  async function award(participantId: string) {
    setBusyId(participantId)
    if (await callPresenter({ action: 'award_participant_point', participantId, points: 1 }, t('awardFailed'))) {
      await load()
    }
    setBusyId('')
  }

  async function revoke(participantId: string) {
    setBusyId(participantId)
    if (await callPresenter({ action: 'revoke_participant_point', participantId }, t('revokeFailed'))) {
      await load()
    }
    setBusyId('')
  }

  async function removeParticipant() {
    if (!pendingRemoval) return
    const { id } = pendingRemoval
    setBusyId(id)
    if (await callPresenter({ action: 'remove_participant', participantId: id }, t('removeFailed'))) {
      applyParticipant({ eventType: 'DELETE', old: { id }, new: {} })
      await load()
    }
    setBusyId('')
    setPendingRemoval(null)
  }

  function cycleSort() {
    setSort(current => sortModes[(sortModes.indexOf(current) + 1) % sortModes.length])
  }

  return (
    <PresenterLanguageScope value={locale}>
    <main className="roster-window">
      <header className="roster-heading">
        <h1><Users size={17} />{t('rosterTitle')}</h1>
        <span className="roster-heading-actions">
          <button
            aria-expanded={groupsOpen}
            aria-label={groupText(locale, "手動分組")}
            className="icon-button ghost-button"
            title={groupText(locale, "手動分組")}
            type="button"
            onClick={() => setGroupsOpen(open => !open)}
          >
            <Network aria-hidden="true" size={18} />
          </button>
          <button
            aria-label={t('rosterManageLabel')}
            className="icon-button ghost-button"
            title={t('rosterManage')}
            type="button"
            onClick={() => setManagerOpen(true)}
          >
            <ClipboardText size={18} />
          </button>
          <button
            aria-label={t('closeRoster')}
            className="icon-button ghost-button"
            title={t('close')}
            type="button"
            onClick={() => window.lingoActDesktop?.close()}
          >
            <X size={18} />
          </button>
        </span>
      </header>
      {groupsOpen && <ManualClassroomGroups sessionId={sessionId} participants={participants} onlineIds={[...onlineParticipantIds]} state={session?.classroom_groups} onUpdate={groups => setSession(current => current ? { ...current, classroom_groups: groups } : current)} />}
      {groupsOpen && session?.classroom_groups && (
        <ol className="classroom-group-ranks" aria-label={groupText(locale, "小組排行榜")}>
          {Array.from(groupStandings(session.classroom_groups, rows.flatMap(row => row.participation ? [{
            id: row.participation.participant.id, score: row.score,
          }] : [])).values()).map(group => (
            <li key={group.id}>{group.rank}. {session.classroom_groups?.groups.find(item => item.id === group.id)?.name} · {group.average.toFixed(1)}</li>
          ))}
        </ol>
      )}

      <div className="roster-toolbar">
        <span className="roster-count">
          {roster
            ? t('rosterCountListed', { online: onlineCount, joined: joinedCount, listed: roster.entries.length })
            : t('rosterCountJoined', { online: onlineCount, joined: joinedCount })}
        </span>
        {raisedCount > 0 && (
          <button
            className="roster-hand is-clear"
            disabled={busyId === 'all'}
            title={t('lowerAllHands')}
            type="button"
            onClick={() => void lowerHands()}
          >
            <Hand size={14} />{raisedCount}
          </button>
        )}
        <div className="roster-toolbar-actions">
          {!!groupState?.groups.length && <button className="roster-sort" type="button" aria-expanded={groupAwards !== null} disabled={busyId === 'group-awards'} onClick={() => setGroupAwards(current => current ? null : {})}>{handoffText(locale, 'groupPoints')}</button>}
          <button className="roster-sort" type="button" title={t('toggleSort')} onClick={cycleSort}>
          <SortDescending size={14} />{t(sortLabels[sort])}
        </button>
        </div>
      </div>

      {activeQuestion && (
        <p className="roster-hint">{t('rosterPendingHint')}</p>
      )}
      {error && <p className="error roster-error">{uiText(error)}</p>}

      {groupAwards && groupState?.groups.length ? <form onSubmit={event => { event.preventDefault(); void awardGroups() }}>
        <ol className="roster-list">{groupState.groups.map(group => (
          <li className="roster-row" key={group.id}>
            <label htmlFor={'group-award-' + group.id}>{group.icon} {group.name}</label>
            <input className="roster-group-award" id={'group-award-' + group.id} type="number" min={1} max={2147483647} step={1}
              value={groupAwards[group.id] || ''} disabled={busyId === 'group-awards'} onChange={event => {
                awardRequest.current = null
                setGroupAwards({ ...groupAwards, [group.id]: event.target.value })
              }} />
          </li>
        ))}</ol>
        <div className="modal-actions">
          <button type="button" className="ghost-button" disabled={busyId === 'group-awards'} onClick={() => setGroupAwards(null)}>{t('cancel')}</button>
          <button type="submit" disabled={busyId === 'group-awards' || !Object.values(groupAwards).some(Boolean)}>{handoffText(locale, 'confirmPoints')}</button>
        </div>
      </form> : sortedRows.length ? (
        <ol className="roster-list">
          {sortedRows.map((row) => {
            const participation = row.participation
            const pending = Boolean(activeQuestion) && row.online
              && !participation?.answeredQuestionIds.has(activeQuestion?.id || '')
            // Away for a stretch rather than a moment between tabs.
            const awayMinutes = minutes(participation?.unfocusedMs || 0)
            const distracted = row.online && (participation?.unfocusedMs || 0) >= 2 * 60_000
            const splitLabel = handoffText(locale, 'splitDevices')
            const classes = ['roster-row']
            if (!participation) classes.push('is-absent')
            else if (!row.online) classes.push('is-offline')
            if (pending) classes.push('is-pending')
            if (distracted) classes.push('is-distracted')
            const busy = busyId === participation?.participant.id
            return (
              <li className={classes.join(' ')} key={row.key}>
                {/* The dot's place is taken by the hand while one is up, so the
                    line reads as "waiting" rather than merely "here", and the
                    same spot is what the presenter taps to answer it. */}
                {participation?.participant.hand_raised_at ? (
                  <button
                    aria-label={t('lowerHandFor', { name: row.name })}
                    className="roster-hand"
                    disabled={busy}
                    title={t('lowerHand')}
                    type="button"
                    onClick={() => void lowerHands(participation.participant.id)}
                  >
                    <Hand size={15} />
                  </button>
                ) : (
                  <span className={`roster-dot${row.online ? ' is-online' : ''}`} />
                )}
                <span className="roster-name">
                  <span className="roster-name-text" title={row.name}>{row.name}</span>
                  {participation && separateNumbers.has(participation.participant.id) && <span className="roster-tag is-quiet">{separateNumbers.get(participation.participant.id)}</span>}
                  {participation && (participation.participant.device_count || 1) > 1 && (
                    <button className="roster-device-link" type="button" disabled={busy}
                      title={splitLabel} aria-label={splitLabel + ' · ' + row.name}
                      onClick={() => void splitDevices(participation.participant.id)}>
                      <LinkSimpleHorizontalIcon size={15} weight="regular" aria-hidden="true" />
                    </button>
                  )}
                  {row.group && <span role="img" aria-label={row.group.name} title={row.group.name}>{row.group.icon}</span>}
                  {/* A green tick means this line on the class list was claimed by
                      somebody who actually joined — the one thing a teacher is
                      scanning for when they take attendance. */}
                  {row.onRoster && participation && (
                    <CheckCircle aria-label={t('rosterPresent')} className="roster-present" size={14} />
                  )}
                  {participation && participation.badges.length > 0 && (
                    <span className="roster-badges" title={participation.badges.map((badge) => `${badge.label}：${badge.detail}`).join('\n')}>
                      {participation.badges.map((badge) => <span key={badge.key}>{badge.icon}</span>)}
                    </span>
                  )}
                </span>
                <span className="roster-tags">
                  {row.studentNo && <span className="roster-tag is-quiet">{row.studentNo}</span>}
                  {!row.onRoster && roster && <span className="roster-tag is-unlisted">{t('tagUnlisted')}</span>}
                  {!participation && <span className="roster-tag is-absent">{t('tagAbsent')}</span>}
                  {pending && <span className="roster-tag is-pending">{t('tagPending')}</span>}
                  {distracted && <span className="roster-tag is-distracted" title={t('tagAway', { n: awayMinutes })}>{t('minutes', { n: awayMinutes })}</span>}
                </span>

                {/* Nothing below this point applies to a name nobody has joined
                    under: there is no participant to score, credit or remove. */}
                {participation && (
                  <>
                    {/* One number, because pressing + has to move the number the
                        presenter is looking at. The split that matters — earned
                        against awarded — is kept where it can be audited: its own
                        columns in the exported report. */}
                    <span
                      className="roster-score"
                      title={[
                        t('statAnswers', { n: participation.answerCount }),
                        t('statCorrect', { n: participation.correctCount }),
                        t('statMessages', { n: participation.messageCount }),
                        t('statBuzzes', { n: participation.quickCount }),
                        participation.uploadScore !== null ? t('statUploadScore', { n: participation.uploadScore }) : '',
                        row.manualPoints > 0 ? t('statTeacherPoints', { n: row.manualPoints }) : '',
                      ].filter(Boolean).join('．')}
                    >
                      {row.score}
                    </span>
                    {row.manualPoints > 0 && (
                      <button
                        className="roster-bonus"
                        disabled={busy}
                        title={t('bonusHint', { n: row.manualPoints })}
                        type="button"
                        onClick={() => void revoke(participation.participant.id)}
                      >
                        +{row.manualPoints}
                      </button>
                    )}
                    <button
                      aria-label={t('awardLabel', { name: row.name })}
                      className="roster-award"
                      disabled={busy}
                      title={t('awardHint')}
                      type="button"
                      onClick={() => void award(participation.participant.id)}
                    >
                      <Plus size={14} />
                    </button>
                    <button
                      aria-label={t('removeLabel', { name: row.name })}
                      className="roster-remove"
                      disabled={busy}
                      title={t('removeHint')}
                      type="button"
                      onClick={() => setPendingRemoval({ id: participation.participant.id, name: row.name })}
                    >
                      <UserMinus size={14} />
                    </button>
                  </>
                )}
              </li>
            )
          })}
        </ol>
      ) : <p className="muted roster-empty">{t('noStudentsJoined')}</p>}

      <RosterManager
        open={managerOpen}
        sessionId={sessionId}
        onChanged={readRoster}
        onClose={() => { setManagerOpen(false); readRoster() }}
      />

      <ConfirmDialog
        busy={Boolean(busyId)}
        confirmLabel={t('removeConfirm')}
        description={t('removeConfirmBody', { name: pendingRemoval?.name || '' })}
        open={Boolean(pendingRemoval)}
        title={t('removeConfirmTitle')}
        onCancel={() => setPendingRemoval(null)}
        onConfirm={() => void removeParticipant()}
      />
    </main>
    </PresenterLanguageScope>
  )
}
