import { getAdminClient } from './supabase.ts'
import { geminiThinkingConfig, requestGemini } from './ai.ts'
import { feedbackSystemPrompt, type FeedbackSettings } from './feedback-language.ts'
import { hasRecordingTranscript } from './recording-validation.ts'

const audioAnalysisCoreSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    mode: { type: 'string', enum: ['pronunciation', 'oral_response'] },
    detected_language: { type: 'string' },
    transcript: { type: 'string' },
    score: { type: 'integer', minimum: 0, maximum: 100 },
    summary: { type: 'string' },
    relevance: { type: 'string' },
    clarity: { type: 'string' },
    completeness: { type: 'string' },
    strengths: { type: 'array', items: { type: 'string' } },
    improvements: { type: 'array', items: { type: 'string' } },
    limitations: { type: 'array', items: { type: 'string' } },
  },
  required: [
    'mode', 'detected_language', 'transcript', 'score', 'summary', 'relevance',
    'clarity', 'completeness', 'strengths', 'improvements', 'limitations',
  ],
}

const estimatedScore = { type: ['integer', 'null'], minimum: 0, maximum: 100 }
const audioEvidence = { type: 'string', enum: ['clear', 'partly_unclear', 'unintelligible_speech', 'no_speech'] }
const oralScoreBands = {
  meets_expectations: [80, 100],
  developing: [40, 79],
  limited: [0, 39],
} as const
const oralScoringProperties = {
  audio_evidence: audioEvidence,
  performance_band: { type: 'string', enum: [...Object.keys(oralScoreBands), 'not_ratable'] },
}
const pronunciationProperties = {
  reference_text: { type: ['string', 'null'] },
  accuracy: estimatedScore,
  fluency: estimatedScore,
  prosody: estimatedScore,
  observations: {
    type: 'array',
    maxItems: 6,
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        excerpt: { type: 'string' },
        observation: { type: 'string' },
        practice: { type: 'string' },
      },
      required: ['excerpt', 'observation', 'practice'],
    },
  },
}

const readAloudFocus = {
  en: ['reference', 'stress', 'pause'],
  ja: ['long_vowel', 'geminate', 'moraic_n', 'rhythm'],
} as const

type ReadAloudLanguage = keyof typeof readAloudFocus
type ReadAloudObservation = {
  excerpt: string
  observation: string
  practice: string
  focus?: string
  status?: 'heard' | 'needs_confirmation'
}

function qualitativePronunciationProperties(language: ReadAloudLanguage) {
  const observations = pronunciationProperties.observations
  return {
    reference_text: pronunciationProperties.reference_text,
    audio_evidence: audioEvidence,
    observations: {
      ...observations,
      items: {
        ...observations.items,
        properties: {
          ...observations.items.properties,
          focus: { type: 'string', enum: readAloudFocus[language] },
          status: { type: 'string', enum: ['heard', 'needs_confirmation'] },
        },
        required: [...observations.items.required, 'focus', 'status'],
      },
    },
  }
}

function audioAnalysisSchema(oral: boolean, pronunciation: Record<string, unknown> | null, qualitative: boolean) {
  const extraProperties = pronunciation
    ? { pronunciation: {
      type: 'object',
      additionalProperties: false,
      properties: pronunciation,
      required: Object.keys(pronunciation),
    } }
    : oral ? { text_type: { type: 'string' } } : {}
  const core = {
    ...audioAnalysisCoreSchema,
    properties: {
      ...audioAnalysisCoreSchema.properties,
      ...(qualitative || oral ? { score: estimatedScore } : {}),
      ...extraProperties,
    },
    required: [...audioAnalysisCoreSchema.required, ...Object.keys(extraProperties)],
  }
  return {
    ...core,
    properties: {
      ...core.properties,
      ...(oral ? oralScoringProperties : {}),
      translations: {
        type: 'object',
        additionalProperties: false,
        properties: { en: core },
        required: ['en'],
      },
    },
    required: [...core.required, ...(oral ? Object.keys(oralScoringProperties) : []), 'translations'],
  }
}

// The ACTFL 2024 speaking guidelines and OPI overview inform these classroom
// observations. A single prompt supplies evidence about this task only.
// https://www.actfl.org/assessments/postsecondary-assessments/opi
const oralFeedback = [
  '先從題目辨認這次的交際目的，再用錄音中的具體證據分四項回饋，每項一至兩句。依這堂課的目標語言評估，接受可理解的地區變體。',
  'completeness（任務功能）：說明學生實際做到了什麼，例如描述、敘述、提出理由或協商，以及這次任務還少了哪一步。',
  'clarity（可理解度）：指出聽者能否理解主要意思，以及用詞、文法、發音或流暢度如何影響理解。依實際能聽見的證據判斷，不以口音本身扣分。',
  'relevance（情境與內容）：說明回答貼不貼題，以及信息與說話對象、場合及語氣是否合適。依照題目實際提供的情境評估。',
  'text_type（語篇型態）：描述錄音中實際聽到的語言單位，例如片語、單句、連貫的句子或段落，並說明內容如何串起來。按這次的任務評估，不以長度本身給分。',
  'strengths 引用能可靠聽出的具體用語或做法。improvements 提供一至兩個下一次能做到的小步驟，可給一個追問讓學生延伸原意。limitations 指出這一題未能觀察到的能力，並說明評語只反映這段錄音。整體分數只用於這一題的課堂表現；輸出限於本題的證據，不推定正式口試等級、其他情境下的能力或課程分級之間的對應。',
  `綜合四項證據後選出 performance_band，再給滿分 100 的整數 score。達到班級程度和本題要求給 meets_expectations（${oralScoreBands.meets_expectations.join('–')}）；有做到部分要求給 developing（${oralScoreBands.developing.join('–')}）；有效語音中幾乎無法完成任務才給 limited（${oralScoreBands.limited.join('–')}）。不要逐項算平均，也不可用 0 或 1 代表分類。`,
  'audio_evidence 判斷錄音：clear 可聽清；partly_unclear 只評可聽清的部分；unintelligible_speech 有人說話但整段聽不清；no_speech 無可辨認的人聲。後兩者 transcript 填空字串。證據不足時 performance_band 填 not_ratable，score 填 null，在 limitations 說明原因及如何重錄；不可從題目、照片或噪音補寫逐字稿。',
].join('\n')

const mandarinReadAloudFeedback = [
  '這是華語朗讀練習。以教師提供的朗讀原文為準，只引用確定要朗讀的段落，排除題目指示和練習重點。有截圖且題目文字沒有原文時，只摘錄截圖中明確指定的文字。reference_text 保留原文的字形，不翻譯。無法確認時填 null，不以逐字稿代替原文，也不判斷漏讀或加讀。',
  '從實際錄音估計 accuracy（聲母、韻母與讀音準確度）、fluency（語速、停頓與連貫性）、prosody（聲調與句子韻律）。分項是 0 到 100 的教學用估計。聽不清楚或缺乏足夠證據的分項填 null 並在 limitations 說明。可接受的地區口音、自然變調和輕聲不扣分。',
  'observations 依錄音順序最多列六個可辨識、可練習的片段。excerpt 引用原文對應的字詞；沒有原文才引用確實聽到的內容。observation 說明具體聽到的讀音、停頓、漏讀或加讀，practice 給出能立即試做的練法。只有逐字稿有差異時，不可判為發音錯誤。聽不清楚時不猜測或補足例子。',
  'relevance 說明與原文的一致性，completeness 說明是否讀完。translations.en 裡的 pronunciation 只翻譯 observation 和 practice，保留原文、片段、分數和片段順序。',
].join('\n')

const qualitativeReadAloudFeedback = {
  en: '英語朗讀。focus 只選 reference（對照原文，指出確實聽到的漏讀、加讀或換字）、stress（單字或句子重音）、pause（自然分句與中斷）。用原文片段指出實際聽見的位置，接受可理解的英式、美式及其他通行變體。重音及停頓必須有音訊證據，不能依文字推斷。不要提供音素分數或精確音長。',
  ja: '日本語音読。focus 只選 long_vowel（長音）、geminate（促音「っ」）、moraic_n（撥音「ん」）、rhythm（拍節與停頓）。以實際可聽出的拍長或節奏為依據，練習建議可以示範分拍或對照例詞。不要從假名或逐字稿推斷學生的拍長，不要評音高重音、給音素分數或聲稱測出精確音長。',
}

const qualitativeEvidenceInstruction = [
  '朗讀原文以教師明確指定的文字為準。若提供 exact_reference_text，照錄這段原文，排除其他題目指示和練習重點。沒有明確文字時才用截圖中確定要朗讀的內容。reference_text 保留原文拼寫，無法確認則填 null，不可用逐字稿冒充原文。只有逐字稿不一致時，不可判定漏讀、加讀、換字或發音錯誤。',
  '最多列六個具體 observations，依朗讀順序。excerpt 優先引用原文中的片段，沒有原文時引用確實聽到的內容。完全無法定位時 excerpt 可空白，不可編造。status=heard 才能陳述確實聽見的現象並提供一項可操作的 practice。被噪音蓋住、口齒不清或辨識不確定時，status=needs_confirmation，observation 只說明待重聽的原因，practice 填空字串，不扣分。不必每類都列，沒有證據時不補例子。',
  'audio_evidence 判斷實際錄音：clear（可聽清）、partly_unclear（部分語音需要確認）、unintelligible_speech（可辨認有人在說話，但整段聽不清楚）、no_speech（沒有可辨認的人聲，例如只有音樂、噪音或沉默）。score 是滿分 100 的整體課堂表現估計。後兩者 transcript 必須為空。unintelligible_speech 的 score 填 null，摘要說明需確認並建議重錄。partly_unclear 的整體分數只依可辨識的部分估計，證據不足時填 null。',
  'translations.en 保持片段、分類、順序與狀態一致，只翻譯說明及練法。引用的英文或日文原樣保留。',
].join('\n')

function bytesToBase64(bytes: Uint8Array) {
  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

function extractText(data: Record<string, unknown>) {
  const candidates = Array.isArray(data.candidates) ? data.candidates : []
  const candidate = candidates[0] as { content?: { parts?: Array<{ text?: string }> } } | undefined
  return candidate?.content?.parts?.map((part) => part.text || '').join('') || ''
}

// 注音 is stored as variation selectors sitting after each Han character, which
// is what makes the reading render inside the glyph. They mean nothing to a
// model reading the sentence, so the reference text is cleaned before it goes
// out — the question keeps them, because the class needs them to see the 注音.
const VARIATION_SELECTORS = /[\u{E0100}-\u{E01EF}︀-️]/gu

export async function analyzeAudioResponse(input: {
  mode: 'pronunciation' | 'oral_response'
  promptText: string | null
  learningFocus?: string | null
  hasExactReference?: boolean
  // Absent for a read-aloud dispatched from 聽力播音室: the words are on the
  // question, and there is no slide behind them.
  screenshotUrl: string | null
  questionImage?: { mimeType: string; bytes: Uint8Array } | null
  studentPhoto?: { mimeType: string; bytes: Uint8Array } | null
  audioBytes: Uint8Array
  audioMimeType: string
  // What the class is learning and how far along it is. Scoring speech out of
  // 100 against no stated standard is scoring it against a native speaker, and
  // the feedback comes back in language the learner cannot read either.
  classInstruction?: string
  feedbackSettings?: FeedbackSettings
}) {
  const inlineImage = (image: { mimeType: string; bytes: Uint8Array }) => ({
    inlineData: { mimeType: image.mimeType, data: bytesToBase64(image.bytes) },
  })
  let imagePart = input.questionImage ? inlineImage(input.questionImage) : null
  if (input.screenshotUrl) {
    const imageResponse = await fetch(input.screenshotUrl)
    if (!imageResponse.ok) throw new Error(`Could not download screenshot (${imageResponse.status}).`)
    const imageBytes = new Uint8Array(await imageResponse.arrayBuffer())
    imagePart = {
      inlineData: {
        mimeType: imageResponse.headers.get('content-type') || 'image/png',
        data: bytesToBase64(imageBytes),
      },
    }
  }
  const reference = (input.promptText || '').replace(VARIATION_SELECTORS, '') || null

  // Two shapes of question reach this. One shows the class a slide and asks
  // them to read what is on it; the other puts the words on the question and
  // gives them a model recording to copy. Telling the model to read a screenshot
  // that was never sent is how it ends up reporting that it cannot tell what
  // should have been read.
  const source = imagePart ? '題目文字與截圖' : '題目文字'
  const oral = input.mode === 'oral_response'
  // system_language is set by Huayu, SC and TC when they create a class.
  const mandarinReadAloud = input.mode === 'pronunciation'
    && Boolean(input.feedbackSettings?.system_language)
    && ['huayu', 'putonghua'].includes(input.feedbackSettings?.teaching_language || '')
  const track = input.feedbackSettings?.teaching_language
  const language = input.mode === 'pronunciation' && (track === 'en' || track === 'ja') ? track : null
  const pronunciationSchema = language ? qualitativePronunciationProperties(language)
    : mandarinReadAloud ? pronunciationProperties : null
  const modeInstruction = language
    ? `${qualitativeReadAloudFeedback[language]}\n${qualitativeEvidenceInstruction}`
    : mandarinReadAloud ? mandarinReadAloudFeedback
    : input.mode === 'pronunciation'
      ? `這是發音正確度評測。應朗讀的內容就是${source}所指定的文字，請以它為準，再自動辨識錄音語言，評估讀音、流暢度、漏讀、誤讀與可理解度。relevance 請描述錄音與指定朗讀內容的一致性，completeness 請描述是否完整朗讀。`
      : `先從${source}辨認題目。\n${oralFeedback}`

  const response = await requestGemini(JSON.stringify({
      systemInstruction: {
        parts: [{
          text: feedbackSystemPrompt([
            input.classInstruction || '',
            '你是 LingoAct 的口語學習評測助理。請先使用繁體中文提供具體、尊重且可行的個別回饋，再於 translations.en 提供結構相同且忠實的英文翻譯；英文版不可另行評分或推論。transcript 必須忠實轉寫學員實際說出的內容，不可轉寫題目、參考文字或噪音。',
            modeInstruction,
            !oral && !language ? 'score 為 0 到 100 的整體表現分數。若沒有可辨識的實際人聲，transcript 為空字串、score 為 0，並在 limitations 說明。' : '',
            input.studentPhoto ? '這是拍照描述。以學生上傳的照片評估口頭說明是否切合情境。評的是錄音中的語言表現，不評照片美觀、照片本身對錯或學生的文字說明。' : '',
            // A beginner who says the sentence clearly has done the task. The
            // score is against this level, not against a native speaker.
            'score 是以這個班的程度為基準：達到這個程度應有的表現就是高分，不要用更高程度的標準扣分。回饋也要用這個程度讀得懂的話寫。',
          ].filter(Boolean).join('\n'), input.feedbackSettings),
        }],
      },
      contents: [{
        role: 'user',
        parts: [
          { text: JSON.stringify({ mode: input.mode, presenter_question: reference,
            ...(language && input.hasExactReference && reference ? { exact_reference_text: reference } : {}),
            feedback_focus: input.learningFocus ? 'Give feedback specifically on this teaching focus; it is not part of the text to read: ' + input.learningFocus : null }) },
          ...(imagePart ? [imagePart] : []),
          ...(input.studentPhoto ? [{ text: '以下是學生描述的照片：' }, inlineImage(input.studentPhoto)] : []),
          { inlineData: { mimeType: input.audioMimeType, data: bytesToBase64(input.audioBytes) } },
        ],
      }],
      generationConfig: {
        thinkingConfig: geminiThinkingConfig('realtime'),
        responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: audioAnalysisSchema(oral, pronunciationSchema, Boolean(language)) } },
      },
    }), 'realtime', { primaryTimeoutMs: 25_000, fallbackTimeoutMs: 25_000 })
  const output = extractText(await response.json())
  if (!output) throw new Error('Gemini returned no audio analysis.')
  const analysis = JSON.parse(output)
  const pronunciation = analysis.pronunciation
  const english = analysis.translations?.en
  if (oral) {
    const band = Object.entries(oralScoreBands).find(([name]) => name === analysis.performance_band)?.[1]
    const clearEnough = analysis.audio_evidence === 'clear' || analysis.audio_evidence === 'partly_unclear'
    if (analysis.audio_evidence === 'unintelligible_speech' || analysis.audio_evidence === 'no_speech') analysis.transcript = ''
    // Both the evidence and the score band must support publishing a number.
    if (!clearEnough || !hasRecordingTranscript(analysis.transcript) || !band || !Number.isInteger(analysis.score)
      || analysis.score < band[0] || analysis.score > band[1]) analysis.score = null
    if (english) {
      english.transcript = analysis.transcript
      english.score = analysis.score
    }
  }
  if (language && pronunciation) {
    // Listening Studio already supplies the exact text the student saw.
    pronunciation.kind = language
    if (input.hasExactReference && reference) pronunciation.reference_text = reference
    if (pronunciation.audio_evidence === 'unintelligible_speech' || pronunciation.audio_evidence === 'no_speech') {
      analysis.transcript = ''
      analysis.score = pronunciation.audio_evidence === 'no_speech' ? 0 : null
    }
    for (const item of pronunciation.observations as ReadAloudObservation[]) {
      if (pronunciation.audio_evidence === 'unintelligible_speech') item.status = 'needs_confirmation'
      if (item.status === 'needs_confirmation') item.practice = ''
    }
    if (english) {
      english.transcript = analysis.transcript
      english.score = analysis.score
    }
  }
  if (pronunciation && english) {
    const translatedObservations = english.pronunciation?.observations
    // The translation can localize the advice while the evidence and scores
    // come from the same assessment in every interface language.
    english.pronunciation = {
      ...pronunciation,
      observations: pronunciation.observations.map((item: ReadAloudObservation, index: number) => {
        const translated = translatedObservations?.[index]
        return {
          ...item,
          observation: translated?.observation || item.observation,
          practice: item.status === 'needs_confirmation' ? '' : translated?.practice || item.practice,
        }
      }),
    }
  }
  return analysis
}

export async function removeRecording(storagePath: string) {
  await getAdminClient().storage.from('lingoact-recordings').remove([storagePath])
}
