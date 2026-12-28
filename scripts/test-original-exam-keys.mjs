import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseOriginalExamPages } from '../src/lib/originalExamParser.ts'
import { normalizeExamSuggestions } from '../supabase/functions/_shared/original-exam-answers.ts'
import { originalExamNeedsAnswer, validateQuizPreview } from '../supabase/functions/_shared/quiz-preview.ts'
import { dispatchLevelCode } from '../supabase/functions/_shared/proficiency.ts'

const sourceId = '44444444-4444-4444-8444-444444444444'
const page = (number, texts) => ({ number, width: 600, height: 800,
  lines: texts.map((text, index) => ({ text, x: 0.1, y: 0.1 + index * 0.07 })),
})
const questions = ['閱讀測驗', '每題 10 分', '1. 第一題', '(A) 甲 (B) 乙', '2. 第二題', '(A) 丁 (B) 丙']

test('reads a compact answer line and masks it on the question page', () => {
  const exam = parseOriginalExamPages([page(1, [...questions, '參考答案: 1 B 2 A'])], sourceId)
  assert.deepEqual(exam.draft.items.map(item => item.accepted_answers), [['(B) 乙'], ['(A) 丁']])
  assert(exam.draft.items.every(item => !item.checkKey && item.points === 50))
  assert(exam.visible.get(1) < 0.52)
  assert.deepEqual(exam.excludedPages, [1])
})

test('reads the answer table in a separate teacher PDF without adding any student pages', () => {
  const exam = parseOriginalExamPages([page(1, questions)], sourceId, [page(1, ['答案對照表', '題號 | 1 | 2', '答案 | A | B'])])
  assert.deepEqual(exam.draft.items.map(item => item.accepted_answers), [['(A) 甲'], ['(B) 丙']])
  assert.deepEqual([...exam.visible], [[1, 1]])
})

test('AI keys preserve printed option values and reject invalid or ambiguous suggestions', () => {
  const tasks = [
    { number: '1', type: 'multiple_choice', options: ['(A) 甲', '(B) 乙'] },
    { number: '2', type: 'ordering', options: ['下雨', '今天'] },
    { number: '3', type: 'short_answer', options: [] },
    { number: '4', type: 'multiple_choice', options: ['(A) 甲', '(B) 乙'] },
  ]
  const result = normalizeExamSuggestions(tasks, { answers: [
    { number: '1', option_numbers: [2], rubric: '文章有提到乙。' },
    { number: '2', option_numbers: [2, 1], rubric: '先寫時間。' },
    { number: '3', answers: ['It is raining.'], rubric: '譯出「正在下雨」的意思。' },
    { number: '4', option_numbers: [3] }, { number: '5', option_numbers: [1] },
  ] })
  assert.deepEqual(result.map(item => [item.number, item.accepted_answers]), [
    ['1', ['(B) 乙']], ['2', ['今天', '下雨']], ['3', ['It is raining.']],
  ])
})

test('missing original keys can collect submissions while normal graded quizzes still require keys', () => {
  const { draft } = parseOriginalExamPages([page(1, questions)], sourceId)
  assert(draft.items.every(originalExamNeedsAnswer))
  assert.equal(validateQuizPreview(draft), null)
  assert(validateQuizPreview(draft, true))
  draft.items[0].accepted_answers = ['(D) absent']
  assert.equal(validateQuizPreview(draft, true), null)
})

test('groups original reading passages, preserves four printed choices, and mixes matching and translation at 100 points', () => {
  const exam = parseOriginalExamPages([
    page(1, ['(一)', '第一段原文。', '19. 看完上面的文字後作答。', '( A )甲 ( B )乙 ( C )丙 ( D )丁',
      '(二)', '第二段原文。', '20. 【配對】請配對左右兩欄。', '(1) 一', '(2) 二', '(A) 貓', '(B) 狗']),
    page(2, ['21. 【翻譯】Say hello in Chinese.', '答案: _____']),
    page(3, ['參考答案', '19. C', '20. B A', '21. 你好。']),
  ], sourceId)
  assert.deepEqual(exam.draft.items.map(item => item.type), ['multiple_choice', 'matching', 'short_answer'])
  assert.deepEqual(exam.draft.items.map(item => item.points), [33.34, 33.33, 33.33])
  assert.deepEqual(exam.draft.items[0].options, ['(A) 甲', '(B) 乙', '(C) 丙', '(D) 丁'])
  assert.deepEqual(exam.draft.items[1].accepted_answers, ['(B) 狗', '(A) 貓'])
  assert.deepEqual(exam.groups.map(group => group.beforeItem), [0, 1])
  assert.deepEqual(exam.excludedPages, [3])
})

test('recognizes Japanese kana options, Simplified Chinese question numbers, and English printed groups', () => {
  const japanese = parseOriginalExamPages([
    page(1, ['読解資料1: 図書館', '図書館は火曜日に開きます。', '問1 図書館はいつ開きますか。', '(ア) 月曜日 (イ) 火曜日 (ウ) 水曜日 (エ) 木曜日']),
    page(2, ['模範解答', '1. イ']),
  ], sourceId, [], 'ja')
  assert.deepEqual(japanese.draft.items[0].accepted_answers, ['(イ) 火曜日'])
  assert.deepEqual(japanese.excludedPages, [2])
  const simplified = parseOriginalExamPages([page(1, ['中文测验', '第1题：选出正确答案。'.normalize('NFKC'), '(A) 火车 (B) 汽车', '参考答案: 1 A'])], sourceId, [], 'zh-CN')
  assert.deepEqual(simplified.draft.items[0].accepted_answers, ['(A) 火车'])
  const english = parseOriginalExamPages([page(1, ['Reading Quiz', 'Reading passage 1: City buses', 'The bus leaves at noon.', 'Question 1: When does it leave?', '(A) At noon (B) At nine', 'Answer key: 1 A'])], sourceId, [], 'en')
  assert.equal(english.groups[0].title, 'City buses')
  assert.deepEqual(english.draft.items[0].accepted_answers, ['(A) At noon'])
  assert.throws(() => parseOriginalExamPages([], sourceId, [], 'ja'), /問題番号/)
})

test('one-off difficulty stays within the selected teaching framework', () => {
  for (const [framework, saved, direction, expected] of [
    ['jlpt', 'N3', 'ＪＬＰＴ Ｎ５に変更してください。', 'N5'],
    ['cefr', 'B1', 'Set CEFR A1 for this quiz.', 'A1'],
    ['guoyu108', 'j3', '這次調整到國中一年級。', 'j1'],
    ['collegeChinese', 'advanced', '這次改成大一國文。', 'freshman'],
    ['hsk', '4', '请改成 HSK 1。', '1'],
    ['tocfl', 'level3', '改用 TOCFL A1。', 'level1'],
    ['tbcl', '4', '改為 TBCL 第２級。', '2'],
  ]) assert.equal(dispatchLevelCode(framework, saved, direction), expected)
  assert.equal(dispatchLevelCode('guoyu108', 'g5', '改用 HSK 1。'), 'g5')
})
