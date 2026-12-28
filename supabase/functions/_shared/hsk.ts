import { HSK_SYLLABUS } from './hsk-syllabus.generated.ts'
import { chineseReadingKey, chineseVocabularySegments } from './chinese-word-matching.ts'
import { hskLevelOf, hskWordLevel } from './hsk-word-level.ts'
export { hskWordLevel, hskLevelOf } from './hsk-word-level.ts'
import type { OverLevelWord } from './tbcl-check.ts'

const pronunciations = new Map<string, Set<string>>()
for (const entry of HSK_SYLLABUS.vocabulary) {
  if (/^[A-Za-z\u00C0-\u024F\u1E00-\u1EFF'’\s-]+$/u.test(entry.pinyin)) {
    if (!pronunciations.has(entry.word)) pronunciations.set(entry.word, new Set())
    pronunciations.get(entry.word)!.add(entry.pinyin)
  }
}
// Only unambiguous entries are fixed. Homographs retain the contextual reading.
export function applyHskWordPinyin<T extends { text: string; pinyin: string }>(words: T[]): T[] {
  return words.map((word) => {
    const readings = pronunciations.get(word.text)
    if (readings?.size !== 1) return word
    let pinyin = [...readings][0]
    if (/^\p{Lu}/u.test(word.pinyin)) pinyin = pinyin[0].toUpperCase() + pinyin.slice(1)
    return { ...word, pinyin }
  })
}
export function hskPinyinInstruction(text: string) {
  const entries = [...pronunciations].filter(([word]) => text.includes(word))
    .sort((a, b) => b[0].length - a[0].length).slice(0, 128)
  return [HSK_PRONUNCIATION, 'Reference readings from the official HSK syllabus (for multiple readings choose by context):',
    entries.map(([word, readings]) => `${word}: ${[...readings].join(' / ')}`).join('; ')].join('\n')
}
export const HSK_PRONUNCIATION = 'Use standard Mainland Putonghua pronunciations and Hanyu Pinyin orthography. Use contextual readings for polyphonic characters. Do not use Taiwan pronunciation or cross-strait vocabulary substitutions. Keep the original text unchanged.'
export const HSK_GRAMMAR: Record<number, { point: string; example: string }[]> = {}
for (const entry of HSK_SYLLABUS.grammar) {
  (HSK_GRAMMAR[entry.level] ||= []).push({ point: entry.point, example: entry.pattern })
}
export function hskOverLevelWords(text: string, ceiling: number): OverLevelWord[] {
  if (!text || ceiling <= 0) return []
  const result = new Map<string, OverLevelWord>()
  for (const { word, level: listed } of chineseVocabularySegments(text.replace(/写(?=作业)/gu, '写 '), 'zh-CN', hskWordLevel)) {
    if (listed) {
      if (listed > ceiling) result.set(word, { word, level: listed })
      continue
    }
    const hardest = Math.max(...[...word].map((character) => HSK_SYLLABUS.characters[character as keyof typeof HSK_SYLLABUS.characters] || 8))
    if (hardest > ceiling) result.set(word, { word, level: hardest === 8 ? 0 : hardest, characterBased: true })
  }
  return [...result.values()].sort((a, b) => (b.level || 8) - (a.level || 8))
}
export function hskOverLevelComplaint(offenders: OverLevelWord[], label: string, ceiling: number) {
  const band = (level: number) => level === 7 ? '7–9' : level
  const terms = offenders.slice(0, 24).map(({ word, level, characterBased }) => (
    characterBased
      ? `${word} (unlisted word, ${level ? `contains an HSK ${band(level)} character` : 'contains an unlisted character'})`
      : `${word} (HSK ${band(level)})`
  )).join(', ')
  return `These words exceed ${label}: ${terms}. Rewrite with vocabulary and grammar at HSK ${ceiling === 7 ? '7–9' : ceiling} or below. Do not use TBCL or TOCFL to judge them. Preserve the JSON shape and item count.`
}

const senseRows = new Map<string, typeof HSK_SYLLABUS.vocabulary>()
for (const entry of HSK_SYLLABUS.vocabulary) {
  if (!senseRows.has(entry.word)) senseRows.set(entry.word, [])
  senseRows.get(entry.word)!.push(entry)
}

export function hskSenseLevel(word: string, pinyin: string, pos: string, contextualLevel?: number) {
  const matches = []
  for (const row of senseRows.get(word) || []) {
    if (chineseReadingKey(row.pinyin) !== chineseReadingKey(pinyin)) continue
    const primary = row.pos.split('（')[0]
    if (primary.split(/[、，,]/u).includes(pos)) matches.push(row.level)
    const groups = [...row.pos.matchAll(/（([^）]+)）/gu)]
    const bands = row.additionalLevels.filter(level => level !== 9)
    for (const [index, group] of groups.entries()) {
      if (group[1].split(/[、，,]/u).includes(pos)) matches.push(bands[index] ?? bands[0] ?? row.level)
    }
  }
  const bands = [...new Set(matches)]
  if (bands.length === 1) return bands[0]
  return contextualLevel !== undefined && bands.includes(contextualLevel) ? contextualLevel : 0
}

export function hskActivityReference(framework: string | null | undefined, code: string | null | undefined) {
  const band = hskLevelOf(framework, code)
  if (!band) return ''
  const level = String(band) as keyof typeof HSK_SYLLABUS.tasks
  const tasks = HSK_SYLLABUS.tasks[level].map(task => task.title)
  const topics = [...new Set(HSK_SYLLABUS.topics[level].map(topic => topic.subcategory))]
  return [
    'For a classroom activity, use an official communicative task and topic only when they fit the teacher’s material and the activity’s skill. Do not replace the source or copy a syllabus heading verbatim into a student prompt.',
    'Communicative tasks: ' + tasks.join('；'),
    'Topic categories: ' + topics.join('；'),
  ].join('\n')
}
