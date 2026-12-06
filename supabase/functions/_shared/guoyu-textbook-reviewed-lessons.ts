import type { ReviewedTextbookLesson } from './guoyu-textbook-review.ts'

// A source index entry can be queried before the textbook edition, contextual
// readings and licensed narration have all been reviewed. Only this list is
// used to publish textbook annotations and play the reviewed recording.
export const reviewedTextbookLessons: readonly ReviewedTextbookLesson[] = []
