import { textbookBody, verifyTextbookLesson } from '../_shared/guoyu-textbook-review.ts'
import { guoyuSchoolAnnotationScope, guoyuSchoolReadings } from '../_shared/guoyu-school-readings.ts'
import { annotateReadingChunks } from '../_shared/reading-annotation-chunks.ts'
import { callAiJson, corsHeaders, errorDetail, jsonResponse } from '../_shared/ai.ts'
import { getAdminClient, presenterAuthorized } from '../_shared/supabase.ts'
import { applyRegionalPinyin, applyRegionalWordPinyin, pinyinToBopomofo, regionalPinyinOverrides, regionalPronunciationInstruction, unavailableRegionalBopomofoReadings } from '../_shared/mandarin-pronunciation.ts'
import type { MandarinAccent } from '../_shared/mandarin-pronunciation.ts'
import { settleWords } from '../_shared/reading.ts'
import { HSK_PRONUNCIATION, applyHskWordPinyin, hskPinyinInstruction } from '../_shared/hsk.ts'
import { JAPANESE_READINGS, settleJapaneseWords } from '../_shared/japanese.ts'

// Deciding how each character should be read, and saying so in a way the font
// understands.
//
// Only polyphonic characters are put to the model. A character with one reading
// has nothing to decide, and asking anyway would invite the model to invent a
// reading the font cannot render. Even for the ambiguous ones the answer is an
// index into the font's own list, never free text: the worst case is the wrong
// reading, never a reading that does not exist.

// The base character alone already shows reading 0, so index n needs this.
const VS_BASE = 0xE01E0

const zhuyinSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    choices: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { at: { type: 'integer' }, index: { type: 'integer' } },
        required: ['at', 'index'],
      },
    },
  },
  required: ['choices'],
}

// Two ways to align a reading, and a caller asks for exactly one.
//
// syllables is one entry per character, which is what a flashcard needs: it
// shows a single character and the sound that character makes. words is the
// text cut into words with 正詞法 spelling, which is what a reader needs —
// 星期六 is xīngqīliù, one word, not three syllables side by side.
const syllableSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    syllables: { type: 'array', items: { type: 'string' } },
  },
  required: ['syllables'],
}

const wordSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    words: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string' }, pinyin: { type: 'string' } },
        required: ['text', 'pinyin'],
      },
    },
  },
  required: ['words'],
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return jsonResponse({ message: 'Method not allowed.' }, 405)

  try {
    const input = await req.json()
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId : ''
    const presenterToken = typeof input.presenterToken === 'string' ? input.presenterToken : ''
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    let mode = input.mode === 'pinyin' ? 'pinyin' : 'zhuyin'
    // Defaults to characters, which is what every caller wanted before 朗讀 and
    // 聽力 began spelling their readings as words.
    const granularity = input.granularity === 'words' ? 'words' : 'characters'
    const headwords = input.headwords === true
    let accent: MandarinAccent = ['standard_guoyu', 'putonghua', 'taiwanese'].includes(input.accent)
      ? input.accent
      : 'standard_guoyu'
    if (!sessionId || !text) return jsonResponse({ message: '缺少標音所需資料。' }, 400)
    if (text.length > 4000) return jsonResponse({ message: '文字過長，請分段標音。' }, 400)

    const supabase = getAdminClient()
    if (!await presenterAuthorized(supabase, input, sessionId, presenterToken)) {
      return jsonResponse({ message: '講者權限驗證失敗。' }, 403)
    }
    const { data: classroom, error: classError } = await supabase.from('sessions').select('level_framework, level_code, teaching_language').eq('id', sessionId).single()
    if (classError) throw classError
    if (input.textbookLessonKey !== undefined) {
      const result = await verifyTextbookLesson(input.textbookLessonKey, textbookBody(text), classroom)
      if ('error' in result) return jsonResponse({ message: result.error }, result.status)
      return jsonResponse({ mode: 'zhuyin', annotationText: result.annotationText, words: [] })
    }
    if (classroom.teaching_language === 'ja') {
      const result = await callAiJson(JAPANESE_READINGS, { text }, wordSchema, null, 'realtime')
      if (result.status !== 'success') throw new Error('読み方を生成できませんでした。')
      const words = settleJapaneseWords((result.output as { words?: unknown }).words, text)
      if (!words.length) throw new Error('読み方が本文と一致しません。')
      return jsonResponse({ mode: 'furigana', annotationText: '', words })
    }
    const hsk = classroom.level_framework === 'hsk'
    if (hsk) { mode = 'pinyin'; accent = 'putonghua' }

    const characters = [...text]

    // A card line is an independent headword or phrase, with dictionary
    // capitalization. Passages use sentence capitalization instead.
    if (mode === 'pinyin' && granularity === 'words') {
      const parts = await annotateReadingChunks(text, async (chunk, context) => {
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await callAiJson(
            [
              'Cut the text into words and give each word its Hanyu Pinyin reading.',
              'Annotate ONLY the text field. preceding_context and following_context are pronunciation hints: never include them in the output. Never change, omit, add or translate characters or punctuation in text.',
              attempt ? 'The previous segmentation did not reassemble to text. Copy every character of text exactly, including punctuation, and return ALL words in order.' : '',
              hsk ? hskPinyinInstruction(chunk) : regionalPronunciationInstruction(chunk, accent),
              'Use word-based Hanyu Pinyin with tone marks. Capitalize proper names. Keep punctuation as separate entries with empty pinyin. Use context for polyphonic characters.',
              headwords ? 'These are independent flashcard headwords, one per line. Never join a span across a newline. Write a standalone common word in lowercase, e.g. 學校 → xuéxiào, 檔案 → dàng\'àn; capitalize actual proper names. Join syllables within a word, separate genuine phrases by word, and insert an apostrophe before a following a/o/e syllable within a word. Use GB/T 16159–2012 spelling with original dictionary tones (including yī and bù). Separate verbs from their objects (kàn diànyǐng), numbers from classifiers (sān gè), and sentence-final particles (ma).' : '',
            ].join('\n'),
            headwords ? { text: chunk }
              : { text: chunk, ...context, instruction: 'Annotate only text. Use neighboring context for polyphonic readings and sentence-start capitalization; do not include context in the output.' },
            wordSchema,
            null,
            'deep',
            undefined,
            { primaryTimeoutMs: attempt ? 20_000 : 30_000, fallbackTimeoutMs: 12_000 },
          )
          if (result.status !== 'success') throw new Error(`${hsk ? 'AI 标音失败' : 'AI 標音失敗'}：${errorDetail(result.output, hsk ? 'AI 暂时没有返回结果，请重试。' : 'AI 暫時沒有返回結果，請重試。')}`)
          const words = settleWords((result.output as { words?: unknown })?.words, chunk, false)
          if (words.length && (!headwords || words.every(word => !word.pinyin || !word.text.includes('\n')))) return words
        }
        throw new Error(hsk ? '拼音分词与原文不一致，请重试。' : '拼音分詞與原文不一致，請重試。')
      }, headwords)
      const segmented = settleWords(parts.flat(), text, !headwords)
      const words = hsk ? applyHskWordPinyin(segmented) : applyRegionalWordPinyin(text, segmented, accent, !headwords)
      if (!words.length) throw new Error('AI 標音的分詞對不上原文。')
      return jsonResponse({ mode, annotationText: '', words })
    }

    if (mode === 'pinyin') {
      // Pinyin needs no font, so there is no fixed list to choose from and the
      // model writes the syllables itself. Alignment is what matters: one entry
      // per character, blank for anything that is not a Han character.
      const parts = await annotateReadingChunks(text, async (chunk, context) => {
        const result = await callAiJson(
          [
            'Give the Hanyu Pinyin reading of every character in the text, in order, one array entry per character.',
            'Use tone marks (nǐ hǎo), not tone numbers. Choose the reading the character takes in THIS context.',
            hsk ? HSK_PRONUNCIATION : regionalPronunciationInstruction(text, accent),
            'For anything that is not a Han character — punctuation, spaces, Latin letters, digits, newlines — return an empty string in its slot.',
            'The array must contain exactly as many entries as the character count given.',
          ].join('\n'),
          { text: chunk, character_count: [...chunk].length, ...context },
          syllableSchema,
          null,
          'deep',
          undefined,
          { primaryTimeoutMs: 30_000, fallbackTimeoutMs: 12_000 },
        )
        if (result.status !== 'success') throw new Error(`${hsk ? 'AI 标音失败' : 'AI 標音失敗'}：${errorDetail(result.output, hsk ? 'AI 暂时没有返回结果，请重试。' : 'AI 暫時沒有返回結果，請重試。')}`)

        const syllables = (result.output as { syllables?: unknown })?.syllables
        const list = Array.isArray(syllables) ? syllables : []
        if (list.length !== [...chunk].length) throw new Error(hsk ? '拼音标注与原文长度不一致，请重试。' : '拼音標注與原文長度不一致，請重試。')
        return list
      })
      const list = parts.flat()
      // A misaligned array would put every reading over the wrong character, so
      // each chunk is validated before its readings are published.
      const readings = characters.map((_, index) => (typeof list[index] === 'string' ? list[index] : ''))
      const aligned = hsk ? readings : applyRegionalPinyin(text, readings, accent)
      return jsonResponse({ mode, annotationText: JSON.stringify(aligned), words: [] })
    }

    const codepoints = [...new Set(characters.map((character) => character.codePointAt(0) as number))]
    const { data: rows, error: readingsError } = await supabase
      .from('bopomofo_readings')
      .select('codepoint, readings')
      .in('codepoint', codepoints)
    if (readingsError) throw readingsError
    // A fresh deployment used to create the table without its dictionary.
    // Returning the unmarked text then silently selected every default glyph.
    if (!rows?.length && characters.some((character) => /\p{Script=Han}/u.test(character))) {
      throw new Error('注音讀音表缺少資料，請使用新版重新部署後端。')
    }

    const readingsBy = new Map<number, string[]>()
    for (const row of rows || []) readingsBy.set(row.codepoint, row.readings)

    const scope = input.schoolPassage === true && classroom.teaching_language === 'guoyu'
      ? guoyuSchoolAnnotationScope(classroom.level_framework, classroom.level_code) : null
    if (scope) {
      const vocabulary = Array.isArray(input.vocabulary)
        ? input.vocabulary.filter((word: unknown): word is string => typeof word === 'string' && word.length > 0 && word.length <= 100).slice(0, 150)
        : []
      const { readings, unresolved } = guoyuSchoolReadings(text, scope === 'full' ? null : vocabulary, readingsBy)
      if (unresolved.length) {
        const samples = unresolved.slice(0, 6).map(({ character, at }) => `${character}（第 ${at + 1} 字）`).join('、')
        return jsonResponse({ message: `這份課文仍有讀音待校訂：${samples}。` }, 422)
      }
      return jsonResponse({ mode: 'zhuyin', annotationText: JSON.stringify({ scheme: 'guoyu-school-zhuyin', readings }), words: [] })
    }

    const unavailable = unavailableRegionalBopomofoReadings(text, accent, readingsBy)
    if (unavailable.length) {
      const examples = [...new Set(unavailable.map(item => `${item.character}（${item.pinyin}）`))].slice(0, 6).join('、')
      return jsonResponse({
        code: 'BOPOMOFO_READING_UNAVAILABLE',
        message: `目前注音字型不支援所選口音的讀音：${examples}。請改用拼音標音。`,
      }, 422)
    }

    // Only the ambiguous ones are worth a question.
    const ambiguous: { at: number; character: string; candidates: string[] }[] = []
    characters.forEach((character, at) => {
      const readings = readingsBy.get(character.codePointAt(0) as number)
      if (readings && readings.length > 1) ambiguous.push({ at, character, candidates: readings })
    })

    let chosen = new Map<number, number>()
    if (ambiguous.length) {
      const result = await callAiJson(
        [
          accent === 'putonghua'
            ? 'This passage must use official Mainland China Putonghua readings.'
            : 'This passage must use official Taiwan Ministry of Education Guoyu readings.',
          'For each position listed in "positions", choose which of its candidate readings is correct IN THAT SENTENCE.',
          'Answer with the candidate index, counting from 0. You may only choose an index that is listed — never invent a reading.',
          regionalPronunciationInstruction(text, accent),
          'Return one entry per listed position, echoing its "at" value.',
        ].join('\n'),
        {
          passage: text,
          positions: ambiguous.map((item) => ({
            at: item.at,
            character: item.character,
            candidates: item.candidates.map((reading, index) => ({ index, reading })),
          })),
        },
        zhuyinSchema,
        null,
        'deep',
      )
      if (result.status !== 'success') throw new Error('AI 讀音判定沒有回應。')
      const choices = (result.output as { choices?: unknown })?.choices
      const list = Array.isArray(choices) ? choices as { at: number; index: number }[] : []

      const byPosition = new Map(ambiguous.map((item) => [item.at, item.candidates.length]))
      chosen = new Map(
        list
          .filter((choice) => {
            const count = byPosition.get(choice.at)
            // An index outside the font's list would select a glyph that is not
            // there; falling back to the first reading is wrong less often than
            // rendering nothing.
            return typeof count === 'number' && Number.isInteger(choice.index) && choice.index >= 0 && choice.index < count
          })
          .map((choice) => [choice.at, choice.index]),
      )

      // The model still resolves ordinary context, but known cross-strait
      // contrasts are deterministic. This is what keeps the visible reading in
      // lockstep with the accent-specific instruction sent to TTS.
      const mandated = regionalPinyinOverrides(text, accent)
      for (const item of ambiguous) {
        const pinyin = mandated.get(item.at)
        if (!pinyin) continue
        const expected = pinyinToBopomofo(pinyin)
        const index = item.candidates.findIndex((reading) => reading === expected)
        if (index >= 0) chosen.set(item.at, index)
      }
    }

    const annotated = characters
      .map((character, at) => {
        const index = chosen.get(at) ?? 0
        return index > 0 ? character + String.fromCodePoint(VS_BASE + index) : character
      })
      .join('')

    return jsonResponse({
      mode,
      annotationText: annotated,
      polyphonic: ambiguous.length,
      decided: chosen.size,
    })
  } catch (error) {
    console.error('annotate-reading failed', error)
    return jsonResponse({ message: errorDetail(error, '標音失敗。') }, 502)
  }
})
