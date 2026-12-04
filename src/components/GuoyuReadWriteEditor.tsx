import { useState } from 'react'
import { READ_WRITE_TITLE, readWriteQuoteCount, readWriteTargets } from '../../supabase/functions/_shared/guoyu-read-write'
import { readingEvidenceSentences } from '../../supabase/functions/_shared/reading-evidence'
import { edgeFunctionErrorMessage } from '../lib/edgeError'
import { requireSupabase } from '../lib/supabase'

type Task = { reading: string; writing: string; guide: string; evidence: string[] }
type Props = {
  capture: File
  previewUrl: string | null
  presenterToken: string
  sessionId: string
  stage: number
  onDispatched: (questionId: string) => void
}

function imageData(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function GuoyuReadWriteEditor({ capture, previewUrl, presenterToken, sessionId, stage, onDispatched }: Props) {
  const [source, setSource] = useState('')
  const [task, setTask] = useState<Task | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const count = readWriteQuoteCount(stage)
  const sentences = [...new Set(readingEvidenceSentences(source))]

  async function request(action: string) {
    setBusy(true)
    setError('')
    try {
      const { data, error: failure } = await requireSupabase().functions.invoke('presenter-action', {
        body: {
          sessionId, presenterToken, action, source, ...task, confirmed,
          ...(action === 'guoyu_read_write_transcribe' ? { image: await imageData(capture) } : {}),
        },
      })
      if (failure) throw new Error(await edgeFunctionErrorMessage(failure, '讀寫任務處理失敗。'))
      if (data.questionId) onDispatched(data.questionId)
      if (data.source) {
        setSource(data.source)
        setTask(null)
        setConfirmed(false)
      }
      if (data.task) {
        setTask(data.task)
        setConfirmed(false)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '讀寫任務處理失敗。')
    } finally {
      setBusy(false)
    }
  }

  function editTask(next: Task) {
    setTask(next)
    setConfirmed(false)
  }

  return (
    <fieldset className="custom-quiz-item" disabled={busy}>
      <legend>{READ_WRITE_TITLE}</legend>
      <p>{readWriteTargets[stage - 1]}</p>
      {previewUrl && <img alt="教師截圖" className="capture-preview" src={previewUrl} />}
      <button type="button" onClick={() => void request('guoyu_read_write_transcribe')}>分析截圖</button>
      <label>
        核對底本
        <textarea rows={8} maxLength={10000} value={source} onChange={(event) => {
          setSource(event.target.value)
          setTask(null)
          setConfirmed(false)
        }} />
      </label>
      <button type="button" disabled={sentences.length < count} onClick={() => void request('guoyu_read_write_generate')}>確認底本並產生題組</button>
      {task && <>
        <label>閱讀題<textarea maxLength={500} value={task.reading} onChange={(event) => editTask({ ...task, reading: event.target.value })} /></label>
        <label>短文任務<textarea maxLength={1000} value={task.writing} onChange={(event) => editTask({ ...task, writing: event.target.value })} /></label>
        {Array.from({ length: count }, (_, index) => (
          <label key={index}>
            參考原文 {index + 1}
            <select value={task.evidence[index] || ''} onChange={(event) => editTask({
              ...task, evidence: task.evidence.map((quote, position) => position === index ? event.target.value : quote),
            })}>
              {sentences.map((sentence) => <option key={sentence} value={sentence}>{sentence}</option>)}
            </select>
          </label>
        ))}
        <label>教師參考答案與理由<textarea maxLength={2000} value={task.guide} onChange={(event) => editTask({ ...task, guide: event.target.value })} /></label>
        <label className="interaction-check"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />底本、題目、參考原文和答案已核對</label>
        <button type="button" disabled={!confirmed || !task.reading.trim() || !task.writing.trim() || !task.guide.trim() || new Set(task.evidence).size !== count}
          onClick={() => void request('guoyu_read_write_dispatch')}>派送讀寫題組</button>
      </>}
      {busy && <p role="status">處理中…</p>}
      {error && <p role="alert" className="error">{error}</p>}
    </fieldset>
  )
}
