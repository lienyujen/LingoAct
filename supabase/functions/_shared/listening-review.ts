import { cachedLearningValues } from './learning-translation.ts'
import { hskProtectSpeakerNames, hskSpokenText, requireHskReview, reviewHsk } from './hsk-review.ts'
import { overLevelWords } from './tbcl-check.ts'
import type { getAdminClient } from './supabase.ts'

export async function reviewListeningScript(
  db: ReturnType<typeof getAdminClient>, sessionId: string, framework: string | null | undefined,
  level: number, transcript: string, speakers: unknown,
): Promise<string[]> {
  if (!level || (framework !== 'hsk' && framework !== 'tbcl')) return []
  const text = hskProtectSpeakerNames(hskSpokenText(transcript, speakers), speakers).trim()
  const policy = framework === 'hsk' ? 'hsk-2025-11-review-v1' : 'tbcl-2026-vocabulary-v1'
  const result = await cachedLearningValues(db, sessionId, framework, JSON.stringify([policy, level, text]), async () => {
    const issues = framework === 'hsk'
      ? await reviewHsk(text, level)
      : overLevelWords(text, level).filter(word => !word.characterBased).map(word => `「${word.word}」屬 TBCL 第${word.level}級`)
    return { issues: JSON.stringify(issues) }
  })
  if (result.status || !result.values.issues) {
    throw new Error(framework === 'hsk' ? 'HSK 音稿检查暂未完成，请稍后重试。' : 'TBCL 音稿檢查暫未完成，請稍後重試。')
  }
  return JSON.parse(result.values.issues) as string[]
}

export function requireListeningReview(framework: string | null | undefined, issues: string[]) {
  if (framework === 'hsk') requireHskReview(issues)
  else if (issues.length) throw new Error('TBCL 音稿含有超級詞彙，請調整後再派送。' + issues.join('、'))
}
