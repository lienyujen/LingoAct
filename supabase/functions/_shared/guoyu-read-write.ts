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
