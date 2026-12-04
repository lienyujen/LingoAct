export const GUOYU_WRITING_PROCESS = 'guoyu_writing_process'
export const WRITING_GENRES = ['記敘', '抒情', '說明', '議論', '應用']
export const WRITING_SCOPES = ['一句或數句', '一個段落', '提綱', '完整短文', '指定段落修訂']

export const MAX_STARTING_PARAGRAPHS = 10
export const MAX_WRITING_PARAGRAPHS = 30
export const MAX_WRITING_LENGTH = 4000

// A single short-answer item stores the article. Its unused pairing metadata
// carries the layout setting, so existing writing activities still load as before.
export function writingParagraphCount(metadata: string[] | undefined) {
  const match = /^paragraphs:([1-9]|10)$/u.exec(metadata?.[0] || '')
  return match ? Number(match[1]) : null
}

export function joinWritingParagraphs(paragraphs: string[]) {
  return paragraphs.map(paragraph => paragraph.trim()).filter(Boolean).join('\n\n')
}
