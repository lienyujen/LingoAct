import { useState } from 'react'
import { X } from '@phosphor-icons/react'
import { WRITING_GENRES, WRITING_SCOPES } from '../../supabase/functions/_shared/guoyu-writing-process'
import { guoyuWritingRubric } from '../../supabase/functions/_shared/guoyu-writing-rubric'
import { readWriteStage } from '../../supabase/functions/_shared/guoyu-read-write'
import { requireSupabase } from '../lib/supabase'
import { edgeFunctionErrorMessage } from '../lib/edgeError'

type Props = {
  sessionId: string
  presenterToken: string
  rubric: NonNullable<ReturnType<typeof guoyuWritingRubric>>
  levelCode: string | null
  onClose: () => void
  onDispatched: (id: string) => void
}

export function GuoyuWritingProcessModal({ sessionId, presenterToken, rubric, levelCode, onClose, onDispatched }: Props) {
  const [task, setTask] = useState('')
  const [audience, setAudience] = useState('')
  const [purpose, setPurpose] = useState('')
  const [genre, setGenre] = useState(WRITING_GENRES[0])
  const stage = readWriteStage(levelCode)
  const [scope, setScope] = useState(WRITING_SCOPES[stage === 1 ? 0 : stage === 2 ? 1 : 3])
  const [focus, setFocus] = useState<string>(rubric.criteria[0][0])
  const [coaching, setCoaching] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function dispatch() {
    setBusy(true)
    setError('')
    try {
      const { data, error: failure } = await requireSupabase().functions.invoke('presenter-action', {
        body: { action: 'create_guoyu_writing_process', sessionId, presenterToken, task, audience, purpose, genre, scope, focus, coaching },
      })
      if (failure) throw new Error(await edgeFunctionErrorMessage(failure, '寫作任務派送失敗。'))
      if (!data?.questionId) throw new Error('寫作任務派送失敗。')
      onDispatched(data.questionId)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '寫作任務派送失敗。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <form className="modal sentence-wall-modal guoyu-writing-modal" role="dialog" aria-modal="true" aria-label="國語文寫作教練"
        onSubmit={(event) => { event.preventDefault(); void dispatch() }}>
        <div className="modal-heading">
          <div><h2>國語文寫作教練</h2><p className="muted">{rubric.label}</p></div>
          <button type="button" aria-label="關閉" className="ghost-button icon-button" disabled={busy} onClick={onClose}><X size={18} /></button>
        </div>
        <fieldset className="custom-quiz-item" disabled={busy}>
          <label>寫作題目<textarea required rows={4} maxLength={1000} value={task} onChange={(event) => setTask(event.target.value)} /></label>
          <label>讀者<input required maxLength={100} value={audience} onChange={(event) => setAudience(event.target.value)} /></label>
          <label>寫作目的<input required maxLength={150} value={purpose} onChange={(event) => setPurpose(event.target.value)} /></label>
          <label>文體<select value={genre} onChange={(event) => setGenre(event.target.value)}>
            {WRITING_GENRES.map((name) => <option key={name}>{name}</option>)}
          </select></label>
          <label>練習範圍<select value={scope} onChange={(event) => setScope(event.target.value)}>
            {WRITING_SCOPES.map((name) => <option key={name}>{name}</option>)}
          </select></label>
          <label>本次觀察重點<select value={focus} onChange={(event) => setFocus(event.target.value)}>
            {rubric.criteria.map(([name]) => <option key={name}>{name}</option>)}
          </select></label>
          <p className="muted">{rubric.criteria.find(([name]) => name === focus)?.[2]}</p>
          <label>作業模式<select value={coaching ? 'guided' : 'assessment'} onChange={(event) => setCoaching(event.target.value === 'guided')}>
            <option value="guided">寫作練習（初稿、教練回饋、修訂）</option>
            <option value="assessment">正式評量（交稿前關閉提示）</option>
          </select></label>
        </fieldset>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="submit" disabled={busy || !task.trim() || !audience.trim() || !purpose.trim()}>{busy ? '派送中…' : '派送寫作任務'}</button>
        </div>
      </form>
    </div>
  )
}
