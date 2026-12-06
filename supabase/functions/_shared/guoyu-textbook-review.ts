import { guoyuSchoolAnnotationScope, parseGuoyuSchoolAnnotation } from './guoyu-school-readings.ts'
import { reviewedTextbookLessons } from './guoyu-textbook-reviewed-lessons.ts'

export type ReviewedTextbookLesson = {
  key: string
  level: string
  title: string
  edition: string
  textbookUrl: string
  vocabularyUrl: string
  dictionaryUrl: string
  humanReadingUrl: string
  reader: string
  reviewedOn: string
  sentenceChecks: { start: number; end: number; textbookPage: string; humanStartMs: number; moeEntries: string[] }[]
  bodySha256: string
  vocabulary: { start: number; text: string }[]
  readings: string[]
  audio: { file: string; sha256: string; durationMs: number }
}

const sha256Pattern = /^[a-f0-9]{64}$/
const isHan = (point: string) => /\p{Script=Han}/u.test(point)

export function textbookBody(body: string) {
  return body.replace(/\r\n?/g, '\n').normalize('NFC').trim()
}

export async function textbookSha256(bytes: BufferSource) {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function storedTextbookLessonKey(annotation: string | null | undefined) {
  try {
    const value = JSON.parse(annotation ?? '')
    return value?.scheme === 'guoyu-school-zhuyin' && typeof value.textbookLessonKey === 'string'
      ? value.textbookLessonKey : null
  } catch {
    return null
  }
}

export async function verifyTextbookLesson(key: unknown, body: string, classroom: {
  teaching_language?: string | null
  level_framework?: string | null
  level_code?: string | null
} | null) {
  const scope = classroom?.teaching_language === 'guoyu'
    ? guoyuSchoolAnnotationScope(classroom.level_framework, classroom.level_code) : null
  if (!scope || typeof key !== 'string' || !key.trim()) {
    return { error: '請在對應年級的國語文場次選擇課本課次。', status: 400 } as const
  }

  const lesson = reviewedTextbookLessons.find((item) => item.key === key && item.level === classroom?.level_code)
  if (!lesson) return { error: '這個課次尚未完成底本、注音及真人朗讀校訂。', status: 409 } as const
  if (await textbookSha256(new TextEncoder().encode(body)) !== lesson.bodySha256) {
    return { error: '貼上的正文與本課校訂底本不符。請核對出版社、版次、用字、標點和換行。', status: 422 } as const
  }

  const annotationText = JSON.stringify({ scheme: 'guoyu-school-zhuyin', readings: lesson.readings, textbookLessonKey: lesson.key })
  const characters = [...body]
  const vocabularyOffsets = new Set<number>()
  let validVocabulary = true
  for (const { start, text } of lesson.vocabulary) {
    const end = start + [...text].length
    if (!Number.isSafeInteger(start) || start < 0 || !text || characters.slice(start, end).join('') !== text) {
      validVocabulary = false
      break
    }
    for (let index = start; index < end; index++) vocabularyOffsets.add(index)
  }
  const sources = [lesson.textbookUrl, lesson.vocabularyUrl, lesson.dictionaryUrl, lesson.humanReadingUrl]
  let lastEnd = 0
  let lastTime = -1
  const checkedOffsets = new Set<number>()
  const sentenceChecksValid = lesson.sentenceChecks.length > 0 && lesson.sentenceChecks.every((check) => {
    if (!Number.isSafeInteger(check.start) || !Number.isSafeInteger(check.end) ||
      check.start < lastEnd || check.end <= check.start || check.end > characters.length ||
      !Number.isSafeInteger(check.humanStartMs) || check.humanStartMs <= lastTime ||
      !check.textbookPage.trim() || !check.moeEntries.every((entry) => /^\d{4,9}$/.test(entry))) return false
    for (let at = check.start; at < check.end; at++) checkedOffsets.add(at)
    lastEnd = check.end
    lastTime = check.humanStartMs
    return true
  })
  if (!lesson.edition || !lesson.reader.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(lesson.reviewedOn) ||
    sources.some((source) => !source.startsWith('https://')) || !sentenceChecksValid ||
    !parseGuoyuSchoolAnnotation(annotationText, body) || !validVocabulary ||
    (scope === 'vocabulary' && !vocabularyOffsets.size) ||
    !characters.every((character, index) =>
      (!isHan(character) || checkedOffsets.has(index)) &&
      Boolean(lesson.readings[index]) === (isHan(character) && (scope === 'full' || vocabularyOffsets.has(index)))) ||
    !/^[a-z0-9][a-z0-9-]*\.wav$/.test(lesson.audio.file) ||
    !Number.isSafeInteger(lesson.audio.durationMs) || lesson.audio.durationMs <= 0 ||
    !sha256Pattern.test(lesson.audio.sha256)) {
    return { error: '課本校訂資料不完整，請先核對讀音與朗讀檔。', status: 422 } as const
  }
  return { lesson, annotationText } as const
}
