import { useState } from 'react'
import { X } from '@phosphor-icons/react'
import { MAX_STARTING_PARAGRAPHS } from '../../supabase/functions/_shared/guoyu-writing-process'
import { GuoyuWritingParagraphs } from './GuoyuWritingParagraphs'
import { guoyuWritingRubric } from '../../supabase/functions/_shared/guoyu-writing-rubric'
import { requireSupabase } from '../lib/supabase'
import { edgeFunctionErrorMessage } from '../lib/edgeError'

type Props = {
  sessionId: string
  presenterToken: string
  rubric: NonNullable<ReturnType<typeof guoyuWritingRubric>>
  onCapture?: (task: string, count: number, coaching: boolean) => void
  onClose: () => void
  onDispatched: (id: string) => void
}

export function GuoyuWritingProcessModal({ sessionId, presenterToken, rubric, onCapture, onClose, onDispatched }: Props) {
  const [task, setTask] = useState('')
  const [paragraphCount, setParagraphCount] = useState(3)
  const [paragraphHints, setParagraphHints] = useState<string[]>([])
  const [preview, setPreview] = useState(false)
  const [coaching, setCoaching] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function dispatch() {
    setBusy(true)
    setError('')
    try {
      const { data, error: failure } = await requireSupabase().functions.invoke('presenter-action', {
        body: { action: 'create_guoyu_writing_process', sessionId, presenterToken, task, paragraphCount, coaching, paragraphHints: Array.from({ length: paragraphCount }, (_, index) => paragraphHints[index] || '') },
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
    <div className="modal-backdrop guoyu-writing-backdrop">
      <form className="modal guoyu-writing-modal" role="dialog" aria-modal="true" aria-label="國語文寫作教練"
        onSubmit={(event) => { event.preventDefault(); if (preview && task.trim() && !busy) void dispatch() }}>
        <div className="modal-heading">
          <div><h2>國語文寫作教練</h2><p className="muted">{rubric.label}</p></div>
          <button type="button" aria-label="關閉" className="ghost-button icon-button" disabled={busy} onClick={onClose}><X size={18} /></button>
        </div>
        <div className="guoyu-writing-modal-body">
          {preview ? <section aria-label="學生畫面預覽">
            <h3>學生畫面預覽</h3>
            <p className="quiz-written-back">{task.trim()}</p>
            <GuoyuWritingParagraphs count={paragraphCount} hints={paragraphHints} />
            {coaching && <p className="muted">學生寫完一段後，可以點「請教練看看」，也可直接交稿。</p>}
          </section> : <fieldset className="custom-quiz-item" disabled={busy}>
            {onCapture && <button type="button" className="ghost-button" onClick={() => onCapture(task.trim(), paragraphCount, coaching)}>截圖派寫作</button>}
            <label>寫作指令<textarea required rows={4} maxLength={2000} value={task}
              placeholder="例如：寫一次你改變主意的經過。"
              onChange={event => setTask(event.target.value)} /></label>
            <div className="guoyu-writing-suggestions" aria-label="可加入指令的提示詞">
              {[
                ['記敘一件事', '選一件印象深刻的事，按事情發生的順序寫下來。'],
                ['寫給特定讀者', '請寫給同班同學，讓他們理解你的經驗或看法。'],
                ['補上具體細節', '加入至少一個具體細節，讓讀者能想像當時的情景。'],
                ['交代原因', '說明事情發生的原因，以及你當時是怎麼想的。'],
                ['用原文佐證', '引用教材中的一句原文，並說明它如何支持你的看法。'],
              ].map(([label, hint]) => <button key={label} className="ghost-button" type="button"
                disabled={task.includes(hint) || task.trimEnd().length + hint.length + (task.trimEnd() ? 1 : 0) > 2000}
                onClick={() => setTask(current => [current.trimEnd(), hint].filter(Boolean).join('\n'))}>{label}</button>)}
            </div>
            <label>起始段落數<select value={paragraphCount} onChange={event => setParagraphCount(Number(event.target.value))}>
              {Array.from({ length: MAX_STARTING_PARAGRAPHS }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1} 段</option>)}
            </select></label>
            {Array.from({ length: paragraphCount }, (_, index) => (
              <label key={index}>第 {index + 1} 段寫作提示（選填）
                <input maxLength={250} value={paragraphHints[index] || ''} onChange={event => {
                  const value = event.target.value
                  setParagraphHints(current => Array.from({ length: paragraphCount }, (_, position) => position === index ? value : current[position] || ''))
                }} />
              </label>
            ))}
            <label className="interaction-check"><input type="checkbox" checked={coaching} onChange={event => setCoaching(event.target.checked)} />啟用 AI 寫作引導</label>
          </fieldset>}
          {error && <p className="error" role="alert">{error}</p>}
        </div>
        <div className="modal-actions">
          {preview ? <>
            <button className="ghost-button" type="button" disabled={busy} onClick={() => setPreview(false)}>返回編輯</button>
            <button type="submit" disabled={busy}>{busy ? '派送中…' : '派送寫作任務'}</button>
          </> : <button type="button" disabled={!task.trim()} onClick={() => setPreview(true)}>預覽學生畫面</button>}
        </div>
      </form>
    </div>
  )
}
