import { groupText } from '../lib/groupText'
import { useState } from 'react'
import type { ClassroomGroupState } from '../types'
import type { ParticipantLocale } from '../lib/participantI18n'

export function ParticipantGroupChoice({ state, participantId, locale, onChoose }: {
  state: ClassroomGroupState
  participantId: string
  locale: ParticipantLocale
  onChoose: (choice: { groupId?: string; name?: string; round: string }) => Promise<void>
}) {
  const [custom, setCustom] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const group = state.groups.find(item => item.id === state.members[participantId])

  async function choose(choice: { groupId?: string; name?: string }) {
    if (busy || !state.round || state.chosen[participantId]) return
    setBusy(true)
    setError('')
    try { await onChoose({ ...choice, round: state.round }) }
    catch (caught) { setError(caught instanceof Error ? caught.message : (groupText(locale, "無法選組。"))) }
    finally { setBusy(false) }
  }

  return (
    <section className="panel participant-group-choice">
      <h2>{groupText(locale, "選擇你的組別")}</h2>
      {state.chosen[participantId] ? (
        <p role="status">{group
          ? <>{groupText(locale, "你的組別")} · {group.icon} {group.name}</>
          : (groupText(locale, "老師已將你調整為未分組。"))}</p>
      ) : (
        <>
          <div className="participant-group-buttons">
            {state.groups.map(item => (
              <button key={item.id} type="button" className="ghost-button" disabled={busy} onClick={() => void choose({ groupId: item.id })}>
                <span aria-hidden="true">{item.icon}</span>{item.name}
              </button>
            ))}
          </div>
          {state.allowCustom && (
            <form className="participant-group-custom" onSubmit={event => { event.preventDefault(); if (custom.trim()) void choose({ name: custom }) }}>
              <input aria-label={groupText(locale, "自訂組名")} placeholder={groupText(locale, "輸入組名，相同名字會分在同組")}
                maxLength={32} value={custom} onChange={event => setCustom(event.target.value)} />
              <button type="submit" disabled={busy || !custom.trim()}>{groupText(locale, "加入組別")}</button>
            </form>
          )}
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  )
}
