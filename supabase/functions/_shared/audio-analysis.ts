import { getAdminClient } from './supabase.ts'
import { geminiThinkingConfig, requestGemini } from './ai.ts'
import { feedbackSystemPrompt, type FeedbackSettings } from './feedback-language.ts'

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

function audioAnalysisSchema(mandarinOral: boolean) {
  const core = mandarinOral ? {
    ...audioAnalysisCoreSchema,
    properties: { ...audioAnalysisCoreSchema.properties, text_type: { type: 'string' } },
    required: [...audioAnalysisCoreSchema.required, 'text_type'],
  } : audioAnalysisCoreSchema
  return {
    ...core,
    properties: {
      ...core.properties,
      translations: {
        type: 'object',
        additionalProperties: false,
        properties: { en: core },
        required: ['en'],
      },
    },
    required: [...core.required, 'translations'],
  }
}

// The ACTFL 2024 speaking guidelines and OPI overview inform these classroom
// observations. A single prompt supplies evidence about this task only.
// https://www.actfl.org/assessments/postsecondary-assessments/opi
const mandarinOralFeedback = [
  '針對這一段華語錄音，先從題目辨認這次的交際目的，再用錄音中的具體證據分四項回饋，每項一至兩句。',
  'completeness（任務功能）：說明學生實際做到了什麼，例如描述、敘述、提出理由或協商，以及這次任務還少了哪一步。',
  'clarity（可理解度）：指出聽者能否理解主要意思，以及哪個用詞、句構、語序、聲調或停頓確實影響理解。能聽懂的地區口音可以接受。',
  'relevance（情境與內容）：說明回答貼不貼題，以及信息與說話對象、場合及語氣是否合適。依照題目實際提供的情境評估。',
  'text_type（語篇型態）：描述錄音中實際聽到的語言單位，例如片語、單句、連貫的句子或段落，並說明內容如何串起來。按這次的任務評估，不以長度本身給分。',
  'strengths 引用能可靠聽出的具體用語或做法。improvements 提供一至兩個下一次能做到的小步驟，可給一個追問讓學生延伸原意。limitations 指出這一題未能觀察到的能力，並說明評語只反映這段錄音。整體分數只用於這一題的課堂表現；輸出限於本題的證據，不推定正式口試等級、其他情境下的能力或課程分級之間的對應。',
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
  // Absent for a read-aloud dispatched from 聽力播音室: the words are on the
  // question, and there is no slide behind them.
  screenshotUrl: string | null
  audioBytes: Uint8Array
  audioMimeType: string
  // What the class is learning and how far along it is. Scoring speech out of
  // 100 against no stated standard is scoring it against a native speaker, and
  // the feedback comes back in language the learner cannot read either.
  classInstruction?: string
  feedbackSettings?: FeedbackSettings
}) {
  let imagePart: Record<string, unknown> | null = null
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
  // Huayu can teach in either Chinese script. Scope the rubric to Mandarin
  // learned as an additional language, since the server stores the teaching track.
  const mandarinOral = input.mode === 'oral_response'
    && ['huayu', 'putonghua'].includes(input.feedbackSettings?.teaching_language || '')
  const modeInstruction = input.mode === 'pronunciation'
    ? `這是發音正確度評測。應朗讀的內容就是${source}所指定的文字，請以它為準，再自動辨識錄音語言，評估讀音、流暢度、漏讀、誤讀與可理解度。relevance 請描述錄音與指定朗讀內容的一致性，completeness 請描述是否完整朗讀。`
    : mandarinOral ? `先從${source}辨認題目。\n${mandarinOralFeedback}` : `這是口語回應評測。先從${source}判讀問題，再自動辨識錄音語言，評估回答與問題的關聯性、表達清楚度與內容完整度；不要把口音本身視為錯誤。`

  const response = await requestGemini(JSON.stringify({
      systemInstruction: {
        parts: [{
          text: feedbackSystemPrompt([
            input.classInstruction || '',
            `你是 LingoAct 的口語學習評測助理。請先使用繁體中文提供具體、尊重且可行的個別回饋，再於 translations.en 提供結構相同且忠實的英文翻譯；英文版不可另行評分或推論。${modeInstruction} transcript 必須忠實轉寫學員實際說出的內容。score 為 0 到 100 的整體表現分數。若沒有可辨識的實際人聲，transcript 必須為空字串、score 為 0，並在 limitations 說明。不可轉寫題目、參考文字、噪音或捏造內容。`,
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
            feedback_focus: input.learningFocus ? 'Give feedback specifically on this teaching focus; it is not part of the text to read: ' + input.learningFocus : null }) },
          ...(imagePart ? [imagePart] : []),
          { inlineData: { mimeType: input.audioMimeType, data: bytesToBase64(input.audioBytes) } },
        ],
      }],
      generationConfig: {
        thinkingConfig: geminiThinkingConfig('realtime'),
        responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: audioAnalysisSchema(mandarinOral) } },
      },
    }), 'realtime', { primaryTimeoutMs: 25_000, fallbackTimeoutMs: 25_000 })
  const output = extractText(await response.json())
  if (!output) throw new Error('Gemini returned no audio analysis.')
  return JSON.parse(output)
}

export async function removeRecording(storagePath: string) {
  await getAdminClient().storage.from('lingoact-recordings').remove([storagePath])
}
