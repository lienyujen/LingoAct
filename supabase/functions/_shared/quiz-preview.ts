export type QuizPreviewItem = {
  type: 'multiple_choice' | 'fill_blank' | 'short_answer' | 'ordering' | 'matching'
  prompt_text: string
  options: string[]
  pair_prompts: string[]
  points: number
  allow_multiple?: boolean
  prompt_is_word: boolean
  survey_details?: { matrix_rows: string[]; required: boolean; section: string; other_option: string | null } | null
  translations: Record<string, unknown>
  accepted_answers: string[]
  rubric: string
  checkKey?: boolean
  checkPoints?: boolean
  aiAnswered?: boolean
}

export type QuizPreview = {
  id: string
  title: string
  direction: string
  requestedType: string
  sourceFileId: string | null
  graded: boolean
  coaching: boolean
  surveyDescription: string | null
  items: QuizPreviewItem[]
}

const questionTypes = new Set(['multiple_choice', 'fill_blank', 'short_answer', 'ordering', 'matching'])
const requestedTypes = new Set([...questionTypes, 'random', 'writing', 'flashcard'])
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function list(value: unknown, limit: number): value is string[] {
  return Array.isArray(value) && value.length <= limit
    && value.every(part => typeof part === 'string' && part.trim() && part.length <= 2000)
}

export function originalExamNeedsAnswer(item: QuizPreviewItem) {
  return item.type === 'short_answer' ? !item.rubric.trim() : !item.accepted_answers.length
}

export function validateQuizPreview(value: unknown, allowMissingOriginalKeys = false): QuizPreview | null {
  const input = record(value)
  if (!input || typeof input.id !== 'string' || !uuidPattern.test(input.id)
    || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 200
    || typeof input.direction !== 'string' || input.direction.length > 2000
    || typeof input.requestedType !== 'string' || !requestedTypes.has(input.requestedType)
    || (input.sourceFileId !== null && (typeof input.sourceFileId !== 'string' || !uuidPattern.test(input.sourceFileId)))
    || (input.surveyDescription !== null && (typeof input.surveyDescription !== 'string' || input.surveyDescription.length > 5000))
    || !Array.isArray(input.items) || !input.items.length || input.items.length > 100) return null

  const survey = typeof input.surveyDescription === 'string'
  const graded = !survey && !['writing', 'flashcard'].includes(input.requestedType)
  const items: QuizPreviewItem[] = []
  for (const value of input.items) {
    const item = record(value)
    if (!item || typeof item.type !== 'string' || !questionTypes.has(item.type)
      || typeof item.prompt_text !== 'string' || !item.prompt_text.trim() || item.prompt_text.length > 12000
      || !list(item.options, 30) || !list(item.pair_prompts, 30) || !list(item.accepted_answers, 40)
      || typeof item.rubric !== 'string' || item.rubric.length > 4000
      || typeof item.points !== 'number' || !Number.isFinite(item.points)
      || (survey ? item.points !== 0 : item.points <= 0 || item.points > 100000)) return null
    const options = item.options
    const accepted = item.accepted_answers
    const uniqueOptions = new Set(options)
    const uniqueAnswers = new Set(accepted)
    const multiple = item.allow_multiple === true
    const needsKey = graded && !(allowMissingOriginalKeys && !accepted.length)
    if (item.type === 'multiple_choice' && (
      options.length < 2 || uniqueOptions.size !== options.length
      || (!survey && ((!allowMissingOriginalKeys && !accepted.length) || (!multiple && accepted.length > 1)
        || uniqueAnswers.size !== accepted.length || accepted.some(answer => !uniqueOptions.has(answer))))
    )) return null
    if (graded && item.type === 'fill_blank' && needsKey && !accepted.length) return null
    if (graded && item.type === 'ordering' && (
      options.length < 2 || (needsKey && (accepted.length !== options.length || uniqueAnswers.size !== accepted.length
      || accepted.some(answer => !uniqueOptions.has(answer))))
    )) return null
    if (graded && item.type === 'matching' && (
      options.length < 2 || item.pair_prompts.length !== options.length
      || (needsKey && (accepted.length !== item.pair_prompts.length || uniqueAnswers.size !== accepted.length
      || accepted.some(answer => !uniqueOptions.has(answer))))
    )) return null

    const details = record(item.survey_details)
    if (survey && (!details || !list(details.matrix_rows, 30) || typeof details.required !== 'boolean'
      || typeof details.section !== 'string' || details.section.length > 500
      || (details.other_option !== null && (typeof details.other_option !== 'string' || !uniqueOptions.has(details.other_option))))) return null

    items.push({
      type: item.type as QuizPreviewItem['type'],
      prompt_text: item.prompt_text.trim(),
      options,
      pair_prompts: item.pair_prompts,
      points: Math.round(item.points * 100) / 100,
      allow_multiple: multiple,
      prompt_is_word: item.prompt_is_word === true,
      survey_details: survey ? details as QuizPreviewItem['survey_details'] : null,
      translations: record(item.translations) || {},
      accepted_answers: accepted,
      rubric: item.rubric,
    })
    if (!survey && items.at(-1)!.points === 0) return null
  }

  return {
    id: input.id, title: input.title.trim(), direction: input.direction,
    requestedType: input.requestedType, sourceFileId: input.sourceFileId,
    graded, coaching: input.requestedType === 'writing' && input.coaching === true,
    surveyDescription: input.surveyDescription, items,
  }
}
