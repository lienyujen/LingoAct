import { useState } from 'react'
import { READ_WRITE_MAX_OPTIONS, READ_WRITE_TITLE, readWriteOptions, readWriteParagraphs, readWriteRangeLabel, readWriteRangeOptions, readWriteTargets } from '../../supabase/functions/_shared/guoyu-read-write'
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
  const [selectedParagraphs, setSelectedParagraphs] = useState([0])
  const [count, setCount] = useState(1)
  const paragraphs = readWriteParagraphs(source)
  const sentences = readWriteRangeOptions(source, selectedParagraphs)
  const validRange = sentences.length >= count && sentences.length <= READ_WRITE_MAX_OPTIONS

  function toggleParagraph(index: number) {
    const next = selectedParagraphs.includes(index)
      ? selectedParagraphs.filter((paragraph) => paragraph !== index)
      : [...selectedParagraphs, index]
    setSelectedParagraphs(next)
    setCount(Math.min(count, Math.max(1, readWriteRangeOptions(source, next).length)))
    setTask((current) => current ? { ...current, evidence: [] } : null)
    setConfirmed(false)
  }

  function updateSource(next: string) {
    const first = readWriteParagraphs(next).findIndex((_, index) => readWriteOptions(next, index).length > 0)
    setSource(next)
    setSelectedParagraphs(first >= 0 ? [first] : [])
    setCount(1)
    setTask(null)
    setConfirmed(false)
  }

  async function request(action: string) {
    setBusy(true)
    setError('')
    try {
      const { data, error: failure } = await requireSupabase().functions.invoke('presenter-action', {
        body: {
          sessionId, presenterToken, action, source, paragraphs: selectedParagraphs, quoteCount: count, ...task, confirmed,
          ...(action === 'guoyu_read_write_transcribe' ? { image: await imageData(capture) } : {}),
        },
      })
      if (failure) {
        const message = await edgeFunctionErrorMessage(failure, '讀寫任務處理失敗。')
        const oldBackend = validRange && message.includes('請指定含有完整原句的正文段落')
        throw new Error(oldBackend ? '目前的後端仍用舊版的段落設定。請以新版「後端部署精靈」更新後再派題。' : message)
      }
      if (data.questionId) onDispatched(data.questionId)
      if (data.source) updateSource(data.source)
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
        核對完整正文（每段一行，刪除提示與提問）
        <textarea rows={8} maxLength={10000} value={source} onChange={(event) => updateSource(event.target.value)} />
      </label>
      {paragraphs.length > 0 && (
        <fieldset className="quiz-choice-list quiz-evidence-list">
          <legend>圈選範圍（可選多段）</legend>
          {paragraphs.map((text, index) => (
            <label key={index} className={selectedParagraphs.includes(index) ? 'selected' : ''}>
              <input type="checkbox" checked={selectedParagraphs.includes(index)} onChange={() => toggleParagraph(index)}
                disabled={!selectedParagraphs.includes(index) && !readWriteOptions(source, index).length} />
              <span>第 {index + 1} 段　{text}</span>
            </label>
          ))}
        </fieldset>
      )}
      {sentences.length > READ_WRITE_MAX_OPTIONS && <p className="error">圈選範圍最多 {READ_WRITE_MAX_OPTIONS} 句，請縮小範圍。</p>}
      {sentences.length > 0 && <label>應選佐證句數
        <select value={count} onChange={event => {
          setCount(Number(event.target.value))
          setTask((current) => current ? { ...current, evidence: [] } : null)
          setConfirmed(false)
        }}>
          {Array.from({ length: Math.min(sentences.length, READ_WRITE_MAX_OPTIONS) }, (_, index) => (
            <option key={index} value={index + 1}>{index + 1} 句</option>
          ))}
        </select>
      </label>}
      {validRange && <p className="muted">學生會從 {sentences.length} 句原文中選 {count} 句，並說明理由。</p>}
      <div className="modal-actions">
        <button type="button" disabled={!validRange} onClick={() => void request('guoyu_read_write_generate')}>請 AI 擬題</button>
        {!task && <button type="button" className="ghost-button" disabled={!validRange}
          onClick={() => { setError(''); editTask({ reading: '', writing: '', guide: '', evidence: [] }) }}>手動出題</button>}
      </div>
      {task && <>
        <label>閱讀題<textarea maxLength={500} value={task.reading} onChange={(event) => editTask({ ...task, reading: event.target.value })} /></label>
        <label>短文任務<textarea maxLength={1000} value={task.writing} onChange={(event) => editTask({ ...task, writing: event.target.value })} /></label>
        {Array.from({ length: count }, (_, index) => (
          <label key={index}>
            參考原文 {index + 1}
            <select value={task.evidence[index] || ''} onChange={(event) => editTask({
              ...task, evidence: Array.from({ length: count }, (_, position) => position === index ? event.target.value : task.evidence[position] || ''),
            })}>
              <option value="">選擇參考原句</option>
              {sentences.map((sentence) => <option key={sentence} value={sentence}
                disabled={task.evidence.some((quote, position) => position !== index && quote === sentence)}>{sentence}</option>)}
            </select>
          </label>
        ))}
        <label>教師參考答案與理由<textarea maxLength={2000} value={task.guide} onChange={(event) => editTask({ ...task, guide: event.target.value })} /></label>
        <section className="custom-quiz-item" aria-label="學生畫面預覽">
          <h3>學生畫面預覽</h3>
          <h4>完整正文</h4>
          <p style={{ whiteSpace: 'pre-wrap' }}>{source.trim()}</p>
          <h4>閱讀題｜{readWriteRangeLabel(selectedParagraphs)}</h4>
          <p>【{readWriteRangeLabel(selectedParagraphs)}】{task.reading.replace(/請請/gu, '請')}</p>
          <p>圈選 {count} 處原文，再說明理由</p>
          <ul>{sentences.map(sentence => <li key={sentence}>{sentence}</li>)}</ul>
          <h4>短文任務</h4>
          <p>{task.writing}</p>
        </section>
        <label className="interaction-check"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />底本、題目、參考原文和答案及學生畫面已核對</label>
        <button type="button" disabled={!validRange || !confirmed || !task.reading.trim() || !task.writing.trim() || !task.guide.trim() || new Set(task.evidence).size !== count || task.evidence.some(quote => !sentences.includes(quote))}
          onClick={() => void request('guoyu_read_write_dispatch')}>派送讀寫題組</button>
      </>}
      {busy && <p role="status">處理中…</p>}
      {error && <p role="alert" className="error">{error}</p>}
    </fieldset>
  )
}
