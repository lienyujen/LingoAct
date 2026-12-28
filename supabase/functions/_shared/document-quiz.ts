import { requestGemini, geminiThinkingConfig } from './ai.ts'
import { surveyOtherOption } from './survey-options.ts'

export type DocumentQuizMode = 'exam' | 'survey'

const itemFields = {
  type: { type: 'string', enum: ['multiple_choice', 'fill_blank', 'short_answer'] },
  prompt_text: { type: 'string' },
  options: { type: 'array', items: { type: 'string' } },
  allow_multiple: { type: 'boolean' },
}
const surveyFields = {
  required: { type: 'boolean' }, matrix_rows: { type: 'array', items: { type: 'string' } }, section: { type: 'string' },
}
const examFields = {
  points: { type: ['number', 'null'] }, suggested_weight: { type: 'number' }, accepted_answers: { type: 'array', items: { type: 'string' } }, rubric: { type: 'string' },
}

function strings(value: unknown, limit: number) {
  if (!Array.isArray(value) || value.length > limit || value.some(part => typeof part !== 'string' || !part.trim() || part.length > 500)) {
    throw new Error('Invalid options in the document.')
  }
  return value.map((part: string) => part.trim())
}

function matchChoiceAnswer(answer: string, options: string[]) {
  if (options.includes(answer)) return answer

  const labelPattern = /^\s*(?:\(([A-Z0-9]+)\)|([A-Z0-9]+)[.、):：])\s*/i
  const choices = options.map(option => ({ option, label: option.normalize('NFKC').match(labelPattern) }))
  const reference = answer.normalize('NFKC').match(/^\(?([A-Z]|\d{1,2})[.、):：]?$/i)?.[1]?.toUpperCase()
  const matches = choices.filter(({ option, label }) =>
    (reference && (label?.[1] ?? label?.[2])?.toUpperCase() === reference)
    || (label && option.normalize('NFKC').slice(label[0].length) === answer.normalize('NFKC')),
  )
  if (matches.length === 1) return matches[0].option
  if (!matches.length && reference && /^[A-Z]$/.test(reference) && choices.every(choice => !choice.label)) {
    return options[reference.charCodeAt(0) - 'A'.charCodeAt(0)]
  }
}

function base64(bytes: Uint8Array) {
  let result = ''
  for (let index = 0; index < bytes.length; index += 32768) result += String.fromCharCode(...bytes.subarray(index, index + 32768))
  return btoa(result)
}

export async function generateDocumentQuiz(url: string, mode: DocumentQuizMode, direction: string, levelInstruction: string, deadline: AbortSignal, forPreview = false) {
  const downloaded = await fetch(url, { signal: AbortSignal.any([deadline, AbortSignal.timeout(12_000)]) })
  if (!downloaded.ok) throw new Error('Could not open the source document.')
  const mimeType = downloaded.headers.get('content-type')?.split(';')[0] || 'application/pdf'
  const material = mimeType.startsWith('text/') ? { text: await downloaded.text() }
    : { inlineData: { mimeType, data: base64(new Uint8Array(await downloaded.arrayBuffer())) } }
  const survey = mode === 'survey'
  const fields = { ...itemFields, ...(survey ? surveyFields : examFields),
    ...(!survey && forPreview ? { key_printed: { type: 'boolean' } } : {}) }
  const instruction = survey
    ? '來源已有問卷時，依原順序逐題照錄題號、題幹、選項及單選、複選、必填或選填設定，表格中的簡答題亦須收錄，最多 100 題。矩陣題只輸出為一題，type 為 multiple_choice，列名放 matrix_rows，欄選項放 options，每列單選。其他題的 matrix_rows 置空，照錄「其他」選項及其說明。section 只在該段第一題填入原段名。description 只填原卷的受訪者填答說明。排除內部審閱頁、設計目的、分析備註及管理資訊。使用來源語言，不翻譯，不提供答案或分數。僅在原稿沒有現成問卷時，才依教師方向及下列班級設定設計不計分回饋問題。\n' + levelInstruction
    : 'Transcribe the complete original exam (up to 100 questions) without rewriting or translating it. Preserve numbering, shared reading material, instructions and option order. Set points to null only for items without printed marks and assign a positive suggested_weight based on their difficulty and scope. Set suggested_weight to zero when printed marks exist. Supply supported answer keys and grading guidance. For multiple choice, each accepted_answers value must exactly match its full string in options, including any printed option label. Return an empty items array if any required illustration or text cannot be faithfully represented.'
  const response = await requestGemini(JSON.stringify({
    systemInstruction: { parts: [{ text: instruction + (!survey && forPreview
      ? ' Mark key_printed true only when the source includes this answer key. Otherwise suggest an answer if supported, or leave accepted_answers empty when uncertain.' : '') }] },
    contents: [{ role: 'user', parts: [{ text: JSON.stringify({ direction }) }, material] }],
    generationConfig: { thinkingConfig: geminiThinkingConfig('realtime'), responseFormat: { text: {
      mimeType: 'APPLICATION_JSON', schema: {
        type: 'object', required: ['title', 'description', 'items'],
        properties: { title: { type: 'string' }, description: { type: 'string' }, items: {
          type: 'array', items: { type: 'object', required: Object.keys(fields), properties: fields },
        } },
      },
    } } },
  }), 'realtime', { primaryTimeoutMs: 42_000, fallbackTimeoutMs: 26_000, signal: deadline })
  const payload = await response.json()
  const reply = payload.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || '').join('')
  const parsed = JSON.parse(reply || '{}')
  if (!Array.isArray(parsed.items) || !parsed.items.length || parsed.items.length > 100) throw new Error('Could not preserve the whole document.')
  const sourceItems = parsed.items as Record<string, unknown>[]
  const weights = sourceItems.map(item => !survey && item.points == null ? Math.max(1, Math.min(100, Number(item.suggested_weight) || 1)) : 0)
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0)
  const missingCount = weights.filter(weight => weight > 0).length
  const explicitCents = survey ? 0 : sourceItems.reduce((sum, item) => sum + Math.round(Number(item.points || 0) * 100), 0)
  const freeCents = Math.max(0, 10000 - explicitCents - missingCount)
  let assignedWeight = 0
  let lastSection = ''
  const items = sourceItems.map((item: Record<string, unknown>, index: number) => {
    const prompt = typeof item.prompt_text === 'string' ? item.prompt_text.trim() : ''
    if (!prompt || prompt.length > 12000 || !['multiple_choice', 'fill_blank', 'short_answer'].includes(String(item.type))) throw new Error('Invalid question in the document.')
    const options = strings(item.options, 30)
    const matrixRows = survey && item.type === 'multiple_choice' ? strings(item.matrix_rows, 30) : []
    const section = survey ? String(item.section || '').trim().slice(0, 500) : ''
    const sectionHeading = section === lastSection ? '' : section
    if (section) lastSection = section
    const suppliedAnswers = survey ? [] : strings(item.accepted_answers, 30)
    const multiple = !matrixRows.length && item.allow_multiple === true
    let accepted = suppliedAnswers
    if (item.type === 'multiple_choice') {
      if (options.length < 2 || new Set(options).size !== options.length) throw new Error('Invalid choice question in the document.')
      const resolved = suppliedAnswers.map(answer => matchChoiceAnswer(answer, options))
      const unique = [...new Set(resolved.filter((answer): answer is string => answer !== undefined))]
      if (resolved.includes(undefined) || (!multiple && unique.length > 1)) accepted = []
      else accepted = unique
      if (!survey && !forPreview && !accepted.length) throw new Error('Invalid choice question in the document.')
    }
    if (item.type === 'fill_blank' && !survey && !forPreview && !accepted.length) throw new Error('Missing answer key.')
    let points = survey ? 0 : Number(item.points)
    if (weights[index]) {
      const previous = assignedWeight
      assignedWeight += weights[index]
      points = explicitCents >= 10000 ? weights[index] :
        (1 + Math.round(freeCents * assignedWeight / totalWeight) - Math.round(freeCents * previous / totalWeight)) / 100
    }
    if (!Number.isFinite(points) || (!survey && points <= 0) || points > 100000) throw new Error('Invalid points in the document.')
    return {
      id: crypto.randomUUID(), position: index + 1, type: item.type, prompt_text: prompt, options,
      points: Math.round(points * 100) / 100, allow_multiple: multiple,
      survey_details: survey ? { required: item.required !== false, section: sectionHeading,
        matrix_rows: matrixRows, other_option: surveyOtherOption(options) || null } : null,
      pair_prompts: [], prompt_is_word: false, accepted_answers: accepted, rubric: survey ? '' : String(item.rubric || '').slice(0, 4000),
      translations: {},
      ...(!survey && forPreview ? { checkKey: item.key_printed !== true || (item.type === 'multiple_choice' && !accepted.length), checkPoints: item.points == null } : {}),
    }
  })
  return { title: String(parsed.title || (survey ? 'Survey' : 'Exam')).slice(0, 200),
    description: survey ? String(parsed.description || '').slice(0, 5000) : null, items }
}
