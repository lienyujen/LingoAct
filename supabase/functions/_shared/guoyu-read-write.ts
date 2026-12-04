export const READ_WRITE = 'guoyu_read_write'
export const READ_WRITE_TITLE = '讀一組材料，寫一篇有依據的短文'

export function readWriteStage(level: string | null | undefined) {
  if (/^g[1-6]$/.test(level || '')) return Math.ceil(Number(level?.[1]) / 2)
  if (/^j[1-3]$/.test(level || '')) return 4
  if (/^h[1-3]$/.test(level || '')) return 5
  return 0
}

export const readWriteTargets = [
  '第一學習階段（小一、二）：找人物、事件或順序的線索，用常用字寫一至數句完整的話。',
  '第二學習階段（小三、四）：找段落重點或因果，依據線索寫一個有具體細節的段落。',
  '第三學習階段（小五、六）：統整兩處訊息，寫一段有重點、順序與依據的說明或建議。',
  '第四學習階段（國中）：結合兩處訊息解釋推論、觀點或文本手法，依讀者與目的短寫並說明引用的意義。',
  '第五學習階段（普高）：比較兩處材料的觀點、說法或證據，短寫出有依據的判斷並說明限制或可能的異議。',
]

export function readWriteQuoteCount(stage: number) {
  return stage >= 3 ? 2 : 1
}

/** The teacher verifies the transcript with one paragraph per line. */
export function readWriteParagraphs(source: string) {
  return source.trim().split(/\r?\n/u).map(paragraph => paragraph.trim()).filter(Boolean)
}

export const READ_WRITE_MAX_OPTIONS = 150

export function readWriteRangeOptions(source: string, paragraphs: number[]) {
  return [...new Set([...paragraphs].sort((a, b) => a - b)
    .flatMap((paragraph) => readWriteOptions(source, paragraph)))]
}

export function readWriteRangeLabel(paragraphs: number[]) {
  return `第 ${[...paragraphs].sort((a, b) => a - b).map((index) => index + 1).join('、')} 段`
}

export function readWriteOptions(source: string, paragraph: number) {
  const text = readWriteParagraphs(source)[paragraph]
  if (!text || /^(?:[「【［]?\s*(?:學習叮嚀|引導問題|問題討論|想一想|閱讀提問|延伸思考))/u.test(text)) return []
  return [...new Set([...text.matchAll(/[^。！？!?]+[。！？!?]+[」』”’]*/gu)]
    .map(match => match[0].trim())
    .filter(sentence => !/[？?]/u.test(sentence) && (sentence.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 4))]
}

/** Existing activities used the class stage. New activities freeze their count. */
export function readWriteStoredCount(item: { options: string[]; pair_prompts: string[] } | undefined, stage: number) {
  if (!item?.options.length) return readWriteQuoteCount(stage)
  const count = Number(item.pair_prompts?.[0])
  return Number.isInteger(count) && count > 0 && count <= item.options.length ? count : 1
}
