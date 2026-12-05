// Source entries verified against the Ministry of Education's 20260929
// Concised Mandarin Dictionary download. The number identifies the source entry.
export const GUOYU_MOE_DICTIONARY = 'https://language.moe.gov.tw/001/Upload/Files/site_content/M0001/respub/dict_concised_download.html'
export const GUOYU_SCHOOL_READINGS = {
  博物館: ['004600012', 'ㄅㄛˊ ㄨˋ ㄍㄨㄢˇ'],
  得意: ['101600037', 'ㄉㄜˊ ㄧˋ'],
  調查: ['119000022', 'ㄉㄧㄠˋ ㄔㄚˊ'],
  調整: ['146800028', 'ㄊㄧㄠˊ ㄓㄥˇ'],
  快樂: ['259800008', 'ㄎㄨㄞˋ ㄌㄜˋ'],
  集合: ['305600003', 'ㄐㄧˊ ㄏㄜˊ'],
  攜帶: ['385700001', 'ㄒㄧ ㄉㄞˋ'],
  校長: ['397200014', 'ㄒㄧㄠˋ ㄓㄤˇ'],
  行走: ['409700051', 'ㄒㄧㄥˊ ㄗㄡˇ'],
  朝陽: ['435400012', 'ㄓㄠ ㄧㄤˊ'],
  長大: ['445300002', 'ㄓㄤˇ ㄉㄚˋ'],
  重要: ['461700035', 'ㄓㄨㄥˋ ㄧㄠˋ'],
  朝代: ['468800002', 'ㄔㄠˊ ㄉㄞˋ'],
  重新: ['488200019', 'ㄔㄨㄥˊ ㄒㄧㄣ'],
  上午: ['508000090', 'ㄕㄤˋ ㄨˇ'],
  參觀: ['546800005', 'ㄘㄢ ㄍㄨㄢ'],
  音樂: ['613200020', 'ㄧㄣ ㄩㄝˋ'],
  銀行: ['614100011', 'ㄧㄣˊ ㄏㄤˊ'],
} as const

export function guoyuSchoolAnnotationScope(framework: string | null | undefined, level: string | null | undefined) {
  if (framework !== 'guoyu108') return null
  if (/^g[1-6]$/.test(level || '')) return 'full'
  if (/^[jh][1-3]$/.test(level || '')) return 'vocabulary'
  return null
}

const isHan = (point: string) => /\p{Script=Han}/u.test(point)
const validReading = /^[˙]?[ㄅ-ㄩ]+[ˊˇˋ˙]?$/u

export function guoyuSchoolReadings(text: string, targetWords: string[] | null, glyphReadings: ReadonlyMap<number, string[]>) {
  const characters = [...text]
  const readings = characters.map(() => '')
  const covered = characters.map(() => targetWords === null)
  const targets = targetWords && [...new Set(targetWords)].filter(Boolean).sort((a, b) => b.length - a.length)
  const words = Object.entries(GUOYU_SCHOOL_READINGS).sort(([first], [second]) => second.length - first.length)
  for (let at = 0; at < characters.length; at++) {
    const here = characters.slice(at, at + (targets?.[0]?.length || 4)).join('')
    const target = targets?.find((word) => here.startsWith(word))
    if (targets && !target) continue
    const match = words.find(([word]) => targets ? word === target : here.startsWith(word))
    if (target) [...target].forEach((_, index) => { covered[at + index] = true })
    if (!match) {
      if (!targets && isHan(characters[at])) {
        const candidates = [...new Set(glyphReadings.get(characters[at].codePointAt(0)!) || [])]
        if (candidates.length === 1 && validReading.test(candidates[0])) readings[at] = candidates[0]
      }
      if (target) at += [...target].length - 1
      continue
    }
    const sounds = match[1][1].split(' ')
    sounds.forEach((sound, index) => { readings[at + index] = sound })
    at += sounds.length - 1
  }
  const unresolved = characters.flatMap((character, at) => covered[at] && isHan(character) && !readings[at]
    ? [{ character, at }] : [])
  return { readings, unresolved }
}

export function parseGuoyuSchoolAnnotation(text: string, body: string) {
  try {
    const parsed = JSON.parse(text)
    if (parsed?.scheme !== 'guoyu-school-zhuyin' || !Array.isArray(parsed.readings)) return null
    const points = [...body]
    if (parsed.readings.length !== points.length || parsed.readings.some((reading: unknown, index: number) =>
      typeof reading !== 'string' || (reading && (!isHan(points[index]) || !validReading.test(reading))))) return null
    return parsed.readings as string[]
  } catch {
    return null
  }
}
