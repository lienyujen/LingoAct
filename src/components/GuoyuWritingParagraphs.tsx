import { useState } from 'react'
import { Plus } from '@phosphor-icons/react'
import { joinWritingParagraphs, MAX_WRITING_LENGTH, MAX_WRITING_PARAGRAPHS } from '../../supabase/functions/_shared/guoyu-writing-process'

export function GuoyuWritingParagraphs({ count, draft = '', hints = [], disabled = false, onChange }: {
  count: number
  draft?: string
  hints?: string[]
  disabled?: boolean
  onChange?: (draft: string) => void
}) {
  const [paragraphs, setParagraphs] = useState(() => {
    const saved = draft ? draft.split(/\n\s*\n/u) : []
    return Array.from({ length: Math.max(count, saved.length) }, (_, index) => saved[index] || '')
  })
  const [limitReached, setLimitReached] = useState(false)
  return <div className="guoyu-writing-paragraphs">
    {paragraphs.map((paragraph, index) => <label key={index}>第 {index + 1} 段
      {hints[index] && <span className="muted">{hints[index]}</span>}
      <textarea rows={3} value={paragraph} disabled={disabled} readOnly={!onChange}
        onChange={event => {
          const next = paragraphs.map((text, at) => at === index ? event.target.value : text)
          const combined = joinWritingParagraphs(next)
          setLimitReached(combined.length > MAX_WRITING_LENGTH)
          if (combined.length > MAX_WRITING_LENGTH) return
          setParagraphs(next)
          onChange?.(combined)
        }} />
    </label>)}
    <button className="ghost-button" type="button" disabled={disabled || !onChange || paragraphs.length >= MAX_WRITING_PARAGRAPHS}
      onClick={() => setParagraphs(current => [...current, ''])}><Plus size={16} />新增段落</button>
    {limitReached && <p role="status">全文最多 {MAX_WRITING_LENGTH} 字，請先刪減內容。</p>}
  </div>
}
