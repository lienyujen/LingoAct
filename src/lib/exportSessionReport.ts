import { surveyOtherOption } from '../../supabase/functions/_shared/survey-options'
import { readAloudFocusLabel } from './classroomMessages'
import ExcelJS from 'exceljs'
import type { QuestionAnalysis, QuizAttempt, QuizItemAnswer, SessionAnalysis, SessionMetrics, SessionReportData } from '../types'
import { badgeText, buzzerWinsFrom, participationRows } from './participation'

const COLORS = {
  primary: '1463FF',
  header: '172033',
  border: 'D8DDE8',
  paleBlue: 'EEF5FF',
  paleGreen: 'ECFDF5',
  white: 'FFFFFF',
}

const quizReportLabels = {
  'zh-TW': {
    surveySheet: '問卷填答', survey: '問卷', name: '姓名', participantId: '學員 ID', sentAt: '送出時間', other: '其他補充',
    submitted: (filled: number, total: number) => `已填 ${filled}／${total} 人`,
    surveyNote: (filled: number, total: number) => `應填 ${total} 人，已填 ${filled} 人${total ? `，填答率 ${(100 * filled / total).toFixed(1)}%` : ''}。空白表示未送出。`,
    checks: '1＝勾選，0＝未勾選，空白＝這題未作答。', examSheet: '原卷測驗明細', total: '總分', pending: '待批改', blank: '未作答',
    examHeaders: ['本卷題號', '原題號', '頁碼', '題目', '選項', '正解／評分參考', '配分'], answer: '作答', score: '得分',
  },
  'zh-CN': {
    surveySheet: '问卷填写', survey: '问卷', name: '姓名', participantId: '学员 ID', sentAt: '提交时间', other: '其他补充',
    submitted: (filled: number, total: number) => `已填 ${filled}／${total} 人`,
    surveyNote: (filled: number, total: number) => `应填 ${total} 人，已填 ${filled} 人${total ? `，填写率 ${(100 * filled / total).toFixed(1)}%` : ''}。空白表示未提交。`,
    checks: '1＝勾选，0＝未勾选，空白＝该题未作答。', examSheet: '原卷测验明细', total: '总分', pending: '待批改', blank: '未作答',
    examHeaders: ['本卷题号', '原题号', '页码', '题目', '选项', '正解／评分参考', '分值'], answer: '作答', score: '得分',
  },
  ja: {
    surveySheet: 'アンケート回答', survey: 'アンケート', name: '氏名', participantId: '学習者 ID', sentAt: '送信日時', other: 'その他の記述',
    submitted: (filled: number, total: number) => `回答済み ${filled}／${total} 人`,
    surveyNote: (filled: number, total: number) => `対象 ${total} 人、回答 ${filled} 人${total ? `、回答率 ${(100 * filled / total).toFixed(1)}%` : ''}。空欄は未送信です。`,
    checks: '1＝選択、0＝未選択、空欄＝この質問は未回答。', examSheet: '原題テスト明細', total: '合計点', pending: '採点待ち', blank: '未回答',
    examHeaders: ['問題番号', '原題番号', 'ページ', '問題', '選択肢', '正解／採点基準', '配点'], answer: '回答', score: '得点',
  },
  en: {
    surveySheet: 'Survey Responses', survey: 'Survey', name: 'Name', participantId: 'Student ID', sentAt: 'Submitted at', other: 'Other response',
    submitted: (filled: number, total: number) => `${filled} of ${total} submitted`,
    surveyNote: (filled: number, total: number) => `${filled} of ${total} submitted${total ? ` (${(100 * filled / total).toFixed(1)}%)` : ''}. Blank means no submission.`,
    checks: '1 = selected, 0 = not selected, blank = unanswered.', examSheet: 'Original Exam Details', total: 'Total', pending: 'Awaiting grading', blank: 'Unanswered',
    examHeaders: ['Question no.', 'Source question no.', 'Page', 'Question', 'Options', 'Answer key / rubric', 'Points'], answer: 'Response', score: 'Score',
  },
}
type QuizReportLabels = typeof quizReportLabels.en

const fileAnalysisLabels: Record<string, string> = {
  pending: '尚未批改',
  analyzing: '批改中',
  success: '已批改',
  failed: '批改失敗',
  unsupported: 'AI 無法讀取此格式',
}

const fileVerdictLabels: Record<string, string> = {
  correct: '正確',
  partial: '部分正確',
  incorrect: '不正確',
  unscored: '未評分',
}

const boardKindLabels = {
  text: '文字',
  link: '連結',
  image: '圖片',
  file: '檔案',
  audio: '錄音',
  drawing: '手寫',
}

const questionTypeLabels = {
  send_screen: '派送畫面',
  poll: '投票題',
  multiple_choice: '選擇題',
  true_false: '是非題',
  short_answer: '問答題',
  pronunciation: '朗讀發音',
  oral_response: '口語表達',
  custom_quiz: '自訂測驗',
  file_upload: '上傳作答',
  drawing: '電寫題',
  hotspot: '圖上點選',
  board: '討論板',
  listening: '聽力',
  reading: '閱讀',
}

const quizItemTypeLabels = {
  multiple_choice: '選擇題',
  fill_blank: '填充題',
  short_answer: '簡答題',
  ordering: '排序題',
  matching: '配對題',
}

const exitTicketCategoryLabels = {
  lesson_summary: '課程總結',
  learning_assessment: '學習程度評估',
  course_satisfaction: '課程回饋',
  student_question: '提出疑問',
}

function formatDate(value: string | null) {
  if (!value) return null
  const moment = new Date(value)
  if (Number.isNaN(moment.getTime())) return null
  return new Date(moment.getTime() - moment.getTimezoneOffset() * 60_000)
}

function minutes(ms: number | null | undefined) {
  if (!ms || ms <= 0) return 0
  return Math.round(ms / 60_000 * 10) / 10
}

function listText(values: string[]) {
  return values.length ? values.map((value, index) => `${index + 1}. ${value}`).join('\n') : '無'
}

function questionAnalysisMap(data: SessionReportData) {
  const map = new Map<string, QuestionAnalysis>()
  for (const summary of data.aiSummaries) {
    if (summary.type !== 'question_analysis' || !summary.question_id) continue
    const output = summary.output_json as Partial<QuestionAnalysis>
    if (output.question_understanding && output.response_analysis) {
      map.set(summary.question_id, output as QuestionAnalysis)
    }
  }
  return map
}

function styleTableSheet(sheet: ExcelJS.Worksheet) {
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columnCount } }
  const header = sheet.getRow(1)
  header.height = 28
  header.font = { bold: true, color: { argb: COLORS.white } }
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.header } }
  header.alignment = { vertical: 'middle' }

  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1 && rowNumber % 2 === 0) {
      row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'F7F8FB' } }
    }
    row.eachCell((cell) => {
      cell.alignment = { vertical: 'top', wrapText: true }
      cell.border = {
        bottom: { style: 'hair', color: { argb: COLORS.border } },
      }
    })
  })
}

function addSurveySheet(workbook: ExcelJS.Workbook, data: SessionReportData, surveyIds: Set<string>, labels: QuizReportLabels) {
  if (!surveyIds.size) return
  const { quizzes, items, attempts, answers } = data.customQuizResults
  const respondents = new Map<string, string>()
  const attemptsByQuiz = new Map<string, Map<string, QuizAttempt>>()
  for (const attempt of attempts) {
    if (!surveyIds.has(attempt.quiz_id)) continue
    respondents.set(attempt.participant_id, attempt.participant_name)
    const byParticipant = attemptsByQuiz.get(attempt.quiz_id) ?? new Map<string, QuizAttempt>()
    const previous = byParticipant.get(attempt.participant_id)
    if (!previous || attempt.submitted_at >= previous.submitted_at) byParticipant.set(attempt.participant_id, attempt)
    attemptsByQuiz.set(attempt.quiz_id, byParticipant)
  }
  const answersByAttempt = new Map<string, Map<string, QuizItemAnswer>>()
  for (const answer of answers) {
    const byItem = answersByAttempt.get(answer.attempt_id) ?? new Map<string, QuizItemAnswer>()
    byItem.set(answer.item_id, answer)
    answersByAttempt.set(answer.attempt_id, byItem)
  }

  const sheet = workbook.addWorksheet(labels.surveySheet)
  const columns: Array<{
    header: string; width: number; note?: string; date?: boolean
    read: (id: string) => string | number | Date | null
  }> = [
    { header: labels.name, width: 20, read: id => respondents.get(id) ?? null },
    { header: labels.participantId, width: 38, read: id => id },
  ]
  for (const [index, quiz] of quizzes.entries()) {
    if (!surveyIds.has(quiz.id)) continue
    const questionIndex = data.questions.findIndex(question => question.id === quiz.question_id)
    const question = data.questions[questionIndex]
    const byParticipant = attemptsByQuiz.get(quiz.id)
    const recipients = question?.target_participant_ids
    const expected = recipients?.length ?? data.participants.length
    const submitted = recipients ? recipients.filter(id => byParticipant?.has(id)).length : byParticipant?.size ?? 0
    const prefix = `${labels.survey} ${questionIndex < 0 ? `#${index + 1}` : questionIndex + 1}｜${quiz.title}`
    columns.push({
      header: `${prefix}｜${labels.sentAt}\n${labels.submitted(submitted, expected)}`, width: 34, date: true,
      note: labels.surveyNote(submitted, expected),
      read: id => formatDate(byParticipant?.get(id)?.submitted_at ?? null),
    })
    for (const item of items.filter(entry => entry.quiz_id === quiz.id).sort((a, b) => a.position - b.position)) {
      const title = `${prefix}｜Q${item.position} ${item.prompt_text}`
      const answerFor = (id: string) => {
        const attempt = byParticipant?.get(id)
        return attempt ? answersByAttempt.get(attempt.id)?.get(item.id) : undefined
      }
      if (item.type !== 'multiple_choice') {
        columns.push({ header: title, width: 48, read: id => answerFor(id)?.answer_text ?? null })
        continue
      }
      const details = item.survey_details
      const matrix = details?.matrix_rows ?? []
      const choiceCodes = new Map(item.options.map((option, position) => [option, position + 1]))
      const codeNote = item.options.map((option, position) => `${position + 1}＝${option}`).join('\n')
      if (matrix.length || !item.allow_multiple) {
        for (const [position, row] of (matrix.length ? matrix : ['']).entries()) {
          columns.push({
            header: matrix.length ? `${title}｜${position + 1}. ${row}` : title, width: 42, note: codeNote,
            read: id => choiceCodes.get(answerFor(id)?.answer_values?.[position] ?? '') ?? null,
          })
        }
      } else {
        for (const [position, option] of item.options.entries()) {
          columns.push({
            header: `${title}｜${position + 1}. ${option}`, width: 42,
            note: labels.checks,
            read: id => {
              const values = answerFor(id)?.answer_values
              return values?.some(value => choiceCodes.has(value)) ? Number(values.includes(option)) : null
            },
          })
        }
      }
      const other = matrix.length ? undefined : surveyOtherOption(item.options, details?.other_option)
      if (other) columns.push({ header: `${title}｜${labels.other}`, width: 48, read: id => answerFor(id)?.answer_text ?? null })
    }
  }
  sheet.columns = columns.map(({ header, width }) => ({ header, width }))
  for (const id of respondents.keys()) sheet.addRow(columns.map(column => column.read(id)))
  styleTableSheet(sheet)
  sheet.views = [{ state: 'frozen', xSplit: 2, ySplit: 1 }]
  sheet.getRow(1).height = 72
  columns.forEach((column, index) => {
    if (column.note) sheet.getCell(1, index + 1).note = column.note
    if (column.date) sheet.getColumn(index + 1).numFmt = 'yyyy-mm-dd hh:mm:ss'
  })
}

function addOverviewSection(sheet: ExcelJS.Worksheet, title: string, rows: Array<[string, string | number | Date | null]>) {
  const titleRow = sheet.addRow([title])
  sheet.mergeCells(titleRow.number, 1, titleRow.number, 2)
  titleRow.height = 26
  titleRow.font = { bold: true, color: { argb: COLORS.white } }
  titleRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.primary } }
  titleRow.alignment = { vertical: 'middle' }

  for (const [label, value] of rows) {
    const row = sheet.addRow([label, value])
    row.getCell(1).font = { bold: true, color: { argb: COLORS.header } }
    row.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.paleBlue } }
    row.getCell(2).alignment = { vertical: 'top', wrapText: true }
    row.eachCell((cell) => {
      cell.border = {
        bottom: { style: 'hair', color: { argb: COLORS.border } },
      }
    })
  }
  sheet.addRow([])
}

function addOriginalExamDetails(workbook: ExcelJS.Workbook, data: SessionReportData, labels: QuizReportLabels) {
  const { quizzes, items, keys, attempts, answers } = data.customQuizResults
  const exams = quizzes.filter(quiz => quiz.original_exam)
  if (!exams.length) return
  const sheet = workbook.addWorksheet(labels.examSheet, { views: [{ state: 'frozen', xSplit: 4 }] })
  for (const [index, width] of [10, 11, 10, 43, 42, 34, 10].entries()) sheet.getColumn(index + 1).width = width
  const wrappedLines = (text: string, width: number) => text.split('\n').reduce((lines, line) => {
    const units = [...line].reduce((sum, char) => sum + (/[^\x00-\x7f]/.test(char) ? 2 : 1), 0)
    return lines + Math.max(1, Math.ceil(units / width))
  }, 0)
  const keyByItem = new Map(keys.map(key => [key.item_id, key]))
  const answersByAttempt = new Map<string, Map<string, (typeof answers)[number]>>()
  for (const answer of answers) {
    const byItem = answersByAttempt.get(answer.attempt_id) || new Map()
    byItem.set(answer.item_id, answer)
    answersByAttempt.set(answer.attempt_id, byItem)
  }
  for (const quiz of exams) {
    const exam = quiz.original_exam!
    const question = data.questions.find(entry => entry.id === quiz.question_id)
    const attemptByParticipant = new Map(attempts.filter(attempt => attempt.quiz_id === quiz.id).map(attempt => [attempt.participant_id, attempt]))
    const targets = new Set(question?.target_participant_ids || data.participants.map(person => person.id))
    const roster = data.participants.filter(person => targets.has(person.id)).map(person => ({ id: person.id, name: person.name }))
    for (const attempt of attemptByParticipant.values()) {
      if (!roster.some(person => person.id === attempt.participant_id)) roster.push({ id: attempt.participant_id, name: attempt.participant_name })
    }
    const quizItems = items.filter(item => item.quiz_id === quiz.id).sort((left, right) => left.position - right.position)
    const title = sheet.addRow([quiz.title])
    sheet.mergeCells(title.number, 1, title.number, 7)
    title.font = { bold: true, size: 14 }
    const totals = sheet.addRow([labels.total, '', '', '', '', '', Number(quiz.total_points), ...roster.flatMap(person => {
      const attempt = attemptByParticipant.get(person.id)
      return [person.name, attempt?.total_score ?? (attempt ? labels.pending : labels.blank)]
    })])
    totals.font = { bold: true }
    const header = sheet.addRow([...labels.examHeaders, ...roster.flatMap(person => [
      `${person.name}｜${labels.answer}`, labels.score,
    ])])
    header.font = { bold: true }
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8E2EE' } }
    for (const [index, person] of roster.entries()) {
      sheet.getColumn(8 + index * 2).width = 24
      sheet.getColumn(9 + index * 2).width = 10
      header.getCell(8 + index * 2).note = person.id
    }
    const printedGroups = new Set<number>()
    const addGroup = (index: number) => {
      printedGroups.add(index)
      const group = exam.groups[index]
      const row = sheet.addRow([group.title, '', '', group.text])
      sheet.mergeCells(row.number, 1, row.number, 3)
      sheet.mergeCells(row.number, 4, row.number, 7)
      row.font = { bold: true }
      row.alignment = { vertical: 'top', wrapText: true }
      row.height = Math.min(409, Math.max(30, wrappedLines(group.text, 117) * 17 + 5))
    }
    const referencedGroups = new Set(exam.items.map(item => item.group))
    if (exam.groups.some((_, index) => !referencedGroups.has(index))) exam.groups.forEach((_, index) => addGroup(index))
    for (const item of quizItems) {
      const printed = exam.items[item.position - 1]
      if (!printed) continue
      if (printed.group !== null && !printedGroups.has(printed.group)) addGroup(printed.group)
      const key = keyByItem.get(item.id)
      const row = sheet.addRow([
        printed.number, printed.originalNumber, printed.page, item.prompt_text, item.options.join('\n'),
        key?.accepted_answers.join('\n') || key?.rubric || '', Number(item.points),
        ...roster.flatMap(person => {
          const attempt = attemptByParticipant.get(person.id)
          const answer = attempt ? answersByAttempt.get(attempt.id)?.get(item.id) : undefined
          const response = answer?.answer_values?.join('、') || answer?.answer_text || ''
          return [response || labels.blank, answer?.score ?? (response ? labels.pending : '')]
        }),
      ])
      if (printed.group !== null) row.getCell(4).note = exam.groups[printed.group].title
      row.alignment = { vertical: 'top', wrapText: true }
      let lineCount = 1
      row.eachCell((cell, index) => {
        lineCount = Math.max(lineCount, wrappedLines(cell.text, Math.max(4, (sheet.getColumn(index).width || 10) - 3)))
      })
      row.height = Math.min(409, lineCount * 17 + 5)
    }
    sheet.addRow([])
  }
}

export async function exportSessionReport(data: SessionReportData, analysis: SessionAnalysis, metrics: SessionMetrics, locale = 'zh-TW') {
  const quizLabels = quizReportLabels[locale as keyof typeof quizReportLabels] ?? quizReportLabels['zh-TW']
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'LingoAct'
  workbook.created = new Date()
  workbook.modified = new Date()
  workbook.calcProperties.fullCalcOnLoad = true

  const overview = workbook.addWorksheet('總覽', { views: [{ state: 'frozen', ySplit: 2 }] })
  overview.columns = [{ width: 28 }, { width: 105 }]
  const reportTitle = overview.addRow([`LingoAct 課堂互動報告｜${data.session.title}`])
  overview.mergeCells('A1:B1')
  reportTitle.height = 36
  reportTitle.font = { bold: true, size: 18, color: { argb: COLORS.white } }
  reportTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: COLORS.header } }
  reportTitle.alignment = { vertical: 'middle' }
  overview.addRow([])

  addOverviewSection(overview, '場次資訊', [
    ['場次名稱', data.session.title],
    ['場次代碼', data.session.code],
    ['開始時間', formatDate(data.session.created_at)],
    ['結束時間', formatDate(data.session.ended_at)],
    ['課堂長度（分鐘）', metrics.duration_minutes],
  ])
  overview.getCell('B6').numFmt = 'yyyy-mm-dd hh:mm'
  overview.getCell('B7').numFmt = 'yyyy-mm-dd hh:mm'

  addOverviewSection(overview, '互動統計', [
    ['參與者人數', metrics.participant_count],
    ['彈幕次數', metrics.message_count],
    ['曾發送彈幕人數', metrics.active_message_participants],
    ['題目數', metrics.question_count],
    ['總作答數', metrics.answer_count],
    ['平均作答率', metrics.average_response_rate / 100],
    ['已判定答案數', metrics.assessed_answer_count],
    ['答對數', metrics.correct_answer_count],
    ['整體正確率', metrics.correct_rate === null ? '尚未設定正確答案' : metrics.correct_rate / 100],
    ['討論板發表則數', metrics.board_post_count ?? 0],
    ['討論板發表人數', metrics.board_post_participants ?? 0],
    ['Exit Ticket 份數', metrics.exit_ticket_count],
    ['錄音作答數', metrics.audio_response_count],
    ['錄音完成分析數', metrics.analyzed_audio_count],
    ['錄音平均分數', metrics.average_audio_score ?? '尚無完成的錄音分析'],
    ['上傳作答人次', metrics.file_submission_count ?? 0],
    ['上傳檔案數', metrics.file_count ?? 0],
    ['已批改人次', metrics.marked_file_submission_count ?? 0],
    ['上傳作答平均分數', metrics.average_file_score ?? '尚無完成的批改'],
    ['文字／連結派送數', data.sharedContents.length],
  ])
  const interactionStart = 11
  overview.getCell(`B${interactionStart + 5}`).numFmt = '0.0%'
  if (metrics.correct_rate !== null) overview.getCell(`B${interactionStart + 8}`).numFmt = '0.0%'

  addOverviewSection(overview, 'AI 整節課分析', [
    ['總結', analysis.executive_summary],
    ...(analysis.lesson_key_points?.length
      ? [['課堂重點整理', listText(analysis.lesson_key_points)] as [string, string]]
      : []),
    ['互動程度', analysis.engagement_analysis.level],
    ['互動分析', analysis.engagement_analysis.summary],
    ['參與觀察', listText(analysis.engagement_analysis.participation_observations)],
    ['彈幕觀察', listText(analysis.engagement_analysis.danmaku_observations)],
    ['整體理解', analysis.learning_analysis.overall_understanding],
    ['學習優勢', listText(analysis.learning_analysis.strengths)],
    ['常見迷思', listText(analysis.learning_analysis.misconceptions)],
    ['立即行動', listText(analysis.teaching_recommendations.immediate_actions)],
    ['下節課建議', listText(analysis.teaching_recommendations.next_lesson_actions)],
    ['追問題目', listText(analysis.teaching_recommendations.follow_up_questions)],
    ['分析限制', listText(analysis.limitations)],
  ])
  overview.eachRow((row) => {
    row.eachCell((cell) => {
      cell.alignment = { vertical: 'top', wrapText: true }
    })
  })

  const surveyIds = new Set(data.customQuizResults.quizzes.filter(quiz => typeof quiz.survey_description === 'string').map(quiz => quiz.id))
  for (const attempt of data.customQuizResults.attempts) {
    // InterAct stored a zero maximum on survey submissions before survey_description was added.
    if (attempt.max_score === 0) surveyIds.add(attempt.quiz_id)
  }
  const surveyQuestions = new Set(data.customQuizResults.quizzes.filter(quiz => surveyIds.has(quiz.id)).map(quiz => quiz.question_id))
  for (const attempt of data.customQuizResults.attempts) {
    if (surveyIds.has(attempt.quiz_id)) surveyQuestions.add(attempt.question_id)
  }
  const messageCountByParticipant = new Map<string, number>()
  for (const message of data.messages) {
    messageCountByParticipant.set(message.participant_id, (messageCountByParticipant.get(message.participant_id) || 0) + 1)
  }
  const answerCountByParticipant = new Map<string, number>()
  for (const answer of data.answers) {
    answerCountByParticipant.set(answer.participant_id, (answerCountByParticipant.get(answer.participant_id) || 0) + 1)
  }
  for (const attempt of data.customQuizResults.attempts) {
    answerCountByParticipant.set(attempt.participant_id, (answerCountByParticipant.get(attempt.participant_id) || 0) + 1)
  }

  const participationByParticipant = new Map(
    participationRows({
      participants: data.participants,
      questions: data.questions,
      answers: data.answers,
      messages: data.messages,
      quizAttempts: data.customQuizResults.attempts,
      audioMarks: data.audioResponses,
      surveyQuestionIds: [...surveyQuestions],
      buzzerWins: buzzerWinsFrom(data.buzzerEvents),
      uploadMarks: data.fileResponses,
    }).map((row) => [row.participant.id, row]),
  )

  const participants = workbook.addWorksheet('參與者')
  participants.columns = [
    { header: '姓名', key: 'name', width: 20 },
    { header: '參與分數', key: 'score', width: 12 },
    { header: '獎章', key: 'badges', width: 26 },
    { header: '加入時間', key: 'joinedAt', width: 22 },
    { header: '最後在線時間', key: 'lastSeenAt', width: 22 },
    { header: '在線時長（分）', key: 'presentMinutes', width: 15 },
    { header: '離開畫面（分）', key: 'unfocusedMinutes', width: 15 },
    { header: '彈幕次數', key: 'messageCount', width: 14 },
    { header: '作答次數', key: 'answerCount', width: 14 },
    { header: '上傳作答分數', key: 'uploadScore', width: 14 },
  ]
  for (const participant of data.participants) {
    const participation = participationByParticipant.get(participant.id)
    participants.addRow({
      name: participant.name,
      score: participation?.score ?? 0,
      badges: participation ? badgeText(participation.badges) : '',
      joinedAt: formatDate(participant.joined_at),
      lastSeenAt: formatDate(participant.last_seen_at),
      presentMinutes: minutes(new Date(participant.last_seen_at).getTime() - new Date(participant.joined_at).getTime()),
      unfocusedMinutes: minutes(participant.unfocused_ms),
      messageCount: messageCountByParticipant.get(participant.id) || 0,
      answerCount: answerCountByParticipant.get(participant.id) || 0,
      // Blank rather than 0 when nothing was marked, so an empty cell always
      // means "no upload marked" instead of "marked and scored nothing".
      uploadScore: participation?.uploadScore ?? '',
    })
  }
  participants.getColumn('joinedAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  participants.getColumn('lastSeenAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  styleTableSheet(participants)

  const analysisMap = questionAnalysisMap(data)
  const screenshotMap = new Map(data.screenshots.map((screenshot) => [screenshot.id, screenshot.public_url]))
  addSurveySheet(workbook, data, surveyIds, quizLabels)
  addOriginalExamDetails(workbook, data, quizLabels)
  const quizByQuestion = new Map(data.customQuizResults.quizzes.map((quiz) => [quiz.question_id, quiz]))
  const quizKeyByItem = new Map(data.customQuizResults.keys.map((key) => [key.item_id, key]))
  const questions = workbook.addWorksheet('題目')
  questions.columns = [
    { header: '題次', key: 'number', width: 8 },
    { header: '類型', key: 'type', width: 14 },
    { header: '題目／AI 辨識', key: 'title', width: 38 },
    { header: '狀態', key: 'status', width: 12 },
    { header: '選項', key: 'options', width: 25 },
    { header: '正確答案', key: 'correctAnswer', width: 14 },
    { header: '作答數', key: 'answerCount', width: 12 },
    { header: '作答率', key: 'responseRate', width: 12 },
    { header: '正確率', key: 'correctRate', width: 12 },
    { header: 'AI 理解摘要', key: 'analysis', width: 50 },
    { header: '常見迷思', key: 'misconceptions', width: 45 },
    { header: '截圖網址', key: 'screenshotUrl', width: 48 },
  ]
  data.questions.forEach((question, index) => {
    if (surveyQuestions.has(question.id)) return
    const recipients = question.target_participant_ids
    const recipientCount = recipients?.length ?? data.participants.length
    const questionAnswers = data.answers.filter(answer => answer.question_id === question.id && (!recipients || recipients.includes(answer.participant_id)))
    const assessed = questionAnswers.filter((answer) => answer.is_correct !== null)
    // A 討論板 is answered by posting to it, and nothing about that reaches the
    // answers table — so this row said 0 about a board the class had filled.
    // Counted in people rather than posts, like every other row here.
    const boardResponders = question.type === 'board'
      ? new Set(data.boardPosts.filter((post) => post.question_id === question.id && !post.deleted_at && (!recipients || recipients.includes(post.participant_id))).map((post) => post.participant_id)).size
      : 0
    const questionAnalysis = analysisMap.get(question.id)
    const quiz = quizByQuestion.get(question.id)
    if (quiz) {
      const quizAttempts = data.customQuizResults.attempts.filter((attempt) => attempt.quiz_id === quiz.id && (!recipients || recipients.includes(attempt.participant_id)))
      const quizItems = data.customQuizResults.items.filter((item) => item.quiz_id === quiz.id)
      for (const item of quizItems) {
        const itemAnswers = data.customQuizResults.answers.filter((answer) => answer.item_id === item.id)
        const scored = itemAnswers.filter((answer) => typeof answer.score === 'number')
        const correct = scored.filter((answer) => Number(answer.score) >= Number(item.points))
        const key = quizKeyByItem.get(item.id)
        // 圖片排序: the options are panel ids, so the sheet lists the panels
        // themselves, in story order — which makes the answer simply 1、2、3、4,
        // and a student's 2、1、3、4 in the answers sheet directly comparable.
        const panels = item.option_images?.length === item.options.length
          ? (key?.accepted_answers || []).map((value, at) => `${at + 1}. ${item.option_images[item.options.indexOf(value)]}`)
          : null
        questions.addRow({
          number: `${index + 1}-${item.position}`,
          type: `自訂測驗／${quizItemTypeLabels[item.type]}`,
          title: item.prompt_text,
          status: question.status,
          options: (panels || item.options).join('\n'),
          correctAnswer: panels
            ? panels.map((_, at) => at + 1).join('、')
            : key?.accepted_answers.join('、') || key?.rubric || '',
          answerCount: itemAnswers.length,
          responseRate: recipientCount ? quizAttempts.length / recipientCount : 0,
          correctRate: scored.length ? correct.length / scored.length : '',
          analysis: questionAnalysis?.response_analysis.understanding_summary || '',
          misconceptions: questionAnalysis?.response_analysis.misconceptions.join('\n') || '',
          screenshotUrl: question.screenshot_id ? screenshotMap.get(question.screenshot_id) || '' : '',
        })
      }
      return
    }
    questions.addRow({
      number: index + 1,
      type: questionTypeLabels[question.type],
      title: questionAnalysis?.question_understanding.detected_question || question.prompt_text || question.title,
      status: question.status,
      options: question.options.join('、'),
      correctAnswer: question.correct_answers?.length ? question.correct_answers.join('、') : question.correct_answer || '',
      answerCount: question.type === 'board' ? boardResponders : questionAnswers.length,
      responseRate: recipientCount
        ? (question.type === 'board' ? boardResponders : new Set(questionAnswers.map(answer => answer.participant_id)).size) / recipientCount
        : 0,
      correctRate: assessed.length ? assessed.filter((answer) => answer.is_correct).length / assessed.length : '',
      analysis: questionAnalysis?.response_analysis.understanding_summary || '',
      misconceptions: questionAnalysis?.response_analysis.misconceptions.join('\n') || '',
      screenshotUrl: question.screenshot_id ? screenshotMap.get(question.screenshot_id) || '' : '',
    })
  })
  questions.getColumn('responseRate').numFmt = '0.0%'
  questions.getColumn('correctRate').numFmt = '0.0%'
  styleTableSheet(questions)

  const questionNumber = new Map(data.questions.map((question, index) => [question.id, index + 1]))
  const questionById = new Map(data.questions.map((question) => [question.id, question]))
  const quizItemById = new Map(data.customQuizResults.items.map((item) => [item.id, item]))
  const quizAttemptById = new Map(data.customQuizResults.attempts.map((attempt) => [attempt.id, attempt]))
  const quizById = new Map(data.customQuizResults.quizzes.map((quiz) => [quiz.id, quiz]))
  const answers = workbook.addWorksheet('答案')
  answers.columns = [
    { header: '題次', key: 'questionNumber', width: 8 },
    { header: '題型', key: 'questionType', width: 14 },
    { header: '姓名', key: 'participantName', width: 20 },
    { header: '選項答案', key: 'answerValue', width: 16 },
    { header: '文字答案', key: 'answerText', width: 55 },
    { header: '正確性', key: 'correctness', width: 14 },
    { header: '得分', key: 'score', width: 12 },
    { header: 'AI 回饋', key: 'feedback', width: 55 },
    { header: '送出時間', key: 'submittedAt', width: 22 },
  ]
  for (const answer of data.answers) {
    if (surveyQuestions.has(answer.question_id)) continue
    const question = questionById.get(answer.question_id)
    answers.addRow({
      questionNumber: questionNumber.get(answer.question_id) || '',
      questionType: question ? questionTypeLabels[question.type] : '',
      participantName: answer.participant_name,
      answerValue: answer.answer_values?.length ? answer.answer_values.join('、') : answer.answer_value || '',
      answerText: answer.answer_text || '',
      correctness: answer.is_correct === null ? '未判定' : answer.is_correct ? '正確' : '錯誤',
      submittedAt: formatDate(answer.submitted_at),
    })
  }
  for (const answer of data.customQuizResults.answers) {
    const attempt = quizAttemptById.get(answer.attempt_id)
    const item = quizItemById.get(answer.item_id)
    if (!attempt || !item || surveyIds.has(attempt.quiz_id)) continue
    const itemPoints = Number(item.points) || 0
    const score = typeof answer.score === 'number' ? answer.score : null
    // 寫作教練 is marked as one complete piece, not by inventing a score for
    // every field. Per-field rows therefore carry the written feedback while
    // the mark itself belongs to the attempt summary below.
    const writing = quizById.get(item.quiz_id)?.graded === false
    // 圖片排序 answers are panel ids, which say nothing in a spreadsheet. The
    // key holds them in the right order, so each one can be reported as the
    // panel number it actually is: 2、1、3、4 shows at a glance what was swapped.
    const panelNumber = item.option_images?.length === item.options.length
      ? new Map((quizKeyByItem.get(item.id)?.accepted_answers || []).map((value, at) => [value, at + 1]))
      : null
    answers.addRow({
      questionNumber: `${questionNumber.get(attempt.question_id) || ''}-${item.position}`,
      questionType: writing ? '寫作教練' : `自訂測驗／${quizItemTypeLabels[item.type]}`,
      participantName: attempt.participant_name,
      answerValue: panelNumber
        ? (answer.answer_values || []).map((value) => panelNumber.get(value) ?? '?').join('、')
        : answer.answer_values?.join('、') || '',
      answerText: answer.answer_text || '',
      correctness: writing ? (answer.feedback ? '已有批改回饋' : '待批改') : score === null ? '評分中' : score >= itemPoints ? '正確／滿分' : score > 0 ? '部分得分' : '錯誤／零分',
      score: writing || score === null ? '' : `${score}/${itemPoints}`,
      feedback: answer.feedback?.zh_tw || answer.feedback?.en || '',
      submittedAt: formatDate(answer.created_at),
    })
  }
  answers.getColumn('submittedAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  styleTableSheet(answers)

  const quizScores = workbook.addWorksheet('自訂測驗總成績')
  quizScores.columns = [
    { header: '題次', key: 'questionNumber', width: 10 },
    { header: '測驗名稱', key: 'quizTitle', width: 42 },
    { header: '姓名', key: 'participantName', width: 20 },
    { header: '狀態', key: 'status', width: 14 },
    { header: '總分', key: 'totalScore', width: 12 },
    { header: '滿分', key: 'maxScore', width: 12 },
    { header: 'AI 總回饋', key: 'feedback', width: 65 },
    { header: '錯誤訊息', key: 'error', width: 42 },
    { header: '送出時間', key: 'submittedAt', width: 22 },
    { header: '評分完成時間', key: 'gradedAt', width: 22 },
  ]
  for (const attempt of data.customQuizResults.attempts) {
    const quiz = quizById.get(attempt.quiz_id)
    if (surveyIds.has(attempt.quiz_id)) continue
    quizScores.addRow({
      questionNumber: questionNumber.get(attempt.question_id) || '',
      quizTitle: quiz?.title || '',
      participantName: attempt.participant_name,
      status: attempt.status === 'submitted'
        ? attempt.total_score === null ? '已回收／待批改' : '已評分'
        : attempt.status === 'graded' ? '已評分' : attempt.status === 'grading' ? '評分中' : '評分失敗',
      totalScore: attempt.total_score ?? '',
      maxScore: attempt.max_score ?? '',
      feedback: attempt.feedback?.zh_tw || attempt.feedback?.en || '',
      error: attempt.error_message || '',
      submittedAt: formatDate(attempt.submitted_at),
      gradedAt: formatDate(attempt.graded_at),
    })
  }
  quizScores.getColumn('submittedAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  quizScores.getColumn('gradedAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  styleTableSheet(quizScores)

  const audioResponses = workbook.addWorksheet('錄音評測')
  audioResponses.columns = [
    { header: '題次', key: 'questionNumber', width: 8 },
    { header: '題型', key: 'questionType', width: 14 },
    { header: '姓名', key: 'participantName', width: 20 },
    { header: '辨識語言', key: 'language', width: 16 },
    { header: '分數', key: 'score', width: 10 },
    { header: '逐字稿', key: 'transcript', width: 55 },
    { header: 'AI 分析', key: 'summary', width: 55 },
    { header: '內容對照／情境與內容', key: 'relevance', width: 45 },
    { header: '表達清晰度／可理解度', key: 'clarity', width: 45 },
    { header: '完成度／任務功能', key: 'completeness', width: 45 },
    { header: '語篇型態', key: 'textType', width: 45 },
    { header: '優點', key: 'strengths', width: 45 },
    { header: '改善建議', key: 'improvements', width: 50 },
    { header: '分析限制', key: 'limitations', width: 40 },
    ...(data.audioResponses.some(response => response.analysis_json?.pronunciation) ? [
      { header: '對照朗讀原文', key: 'referenceText', width: 55 },
      { header: '發音觀察與練習', key: 'pronunciationObservations', width: 60 },
    ] : []),
    ...(data.audioResponses.some(response => response.analysis_json?.pronunciation && !response.analysis_json.pronunciation.kind) ? [
      { header: '發音準確度（AI 估計）', key: 'pronunciationAccuracy', width: 25 },
      { header: '流暢度（AI 估計）', key: 'pronunciationFluency', width: 22 },
      { header: '聲調與韻律（AI 估計）', key: 'pronunciationProsody', width: 25 },
    ] : []),
    { header: '送出時間', key: 'submittedAt', width: 22 },
  ]
  for (const response of data.audioResponses) {
    const question = questionById.get(response.question_id)
    const item = response.analysis_json
    const pronunciation = item?.pronunciation
    const scores = pronunciation?.kind ? undefined : pronunciation
    audioResponses.addRow({
      questionNumber: questionNumber.get(response.question_id) || '',
      questionType: question ? questionTypeLabels[question.type] : '',
      participantName: response.participant_name,
      language: response.detected_language || '',
      score: response.score ?? '',
      transcript: response.transcript || '',
      summary: item?.summary || response.error_message || '',
      relevance: item?.relevance || '',
      clarity: item?.clarity || '',
      completeness: item?.completeness || '',
      textType: item?.text_type || '',
      strengths: item?.strengths.join('\n') || '',
      improvements: item?.improvements.join('\n') || '',
      limitations: item?.limitations.join('\n') || '',
      referenceText: pronunciation?.reference_text ?? '',
      pronunciationAccuracy: scores?.accuracy ?? '',
      pronunciationFluency: scores?.fluency ?? '',
      pronunciationProsody: scores?.prosody ?? '',
      pronunciationObservations: [
        pronunciation?.kind && pronunciation.audio_evidence !== 'clear' ? '待確認' : '',
        ...pronunciation?.observations.map(entry => [
          'focus' in entry && readAloudFocusLabel('zh-TW', entry.focus),
          entry.excerpt,
          'status' in entry && entry.status === 'needs_confirmation' && '待確認',
          entry.observation,
          entry.practice && `練習方式：${entry.practice}`,
        ].filter(Boolean).join(' · ')) || [],
      ].filter(Boolean).join('\n'),
      submittedAt: formatDate(response.submitted_at),
    })
  }
  audioResponses.getColumn('submittedAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  styleTableSheet(audioResponses)

  // The presenter analyses uploads one file at a time during class; without this
  // sheet that work only ever existed on screen and was lost with the session.
  const fileResponses = workbook.addWorksheet('學生檔案上傳')
  fileResponses.columns = [
    { header: '題次', key: 'questionNumber', width: 8 },
    { header: '姓名', key: 'participantName', width: 20 },
    { header: '檔名', key: 'fileName', width: 40 },
    { header: '檔案類型', key: 'mimeType', width: 22 },
    { header: '大小 (KB)', key: 'sizeKb', width: 12 },
    { header: '分析狀態', key: 'status', width: 14 },
    { header: '批改判定', key: 'verdict', width: 12 },
    { header: '分數', key: 'score', width: 8 },
    { header: 'AI 摘要', key: 'summary', width: 60 },
    { header: '優點', key: 'strengths', width: 45 },
    { header: '改善建議', key: 'improvements', width: 50 },
    { header: 'AI Summary (EN)', key: 'summaryEn', width: 60 },
    ...(data.fileResponses.some(response => response.analysis_json?.oral_feedback) ? [
      { header: '任務功能', key: 'oralTask', width: 45 },
      { header: '可理解度', key: 'oralClarity', width: 45 },
      { header: '情境與內容', key: 'oralContext', width: 45 },
      { header: '語篇型態', key: 'oralTextType', width: 45 },
      { header: '錄音評估限制', key: 'oralLimitations', width: 45 },
    ] : []),
    { header: '送出時間', key: 'submittedAt', width: 22 },
    { header: '分析時間', key: 'analyzedAt', width: 22 },
  ]
  for (const response of data.fileResponses) {
    const item = response.analysis_json
    fileResponses.addRow({
      questionNumber: questionNumber.get(response.question_id) || '',
      participantName: response.participant_name,
      fileName: response.name,
      mimeType: response.mime_type,
      sizeKb: Math.max(1, Math.round(response.file_size / 1024)),
      status: fileAnalysisLabels[response.analysis_status] || response.analysis_status,
      verdict: item?.verdict ? fileVerdictLabels[item.verdict] || item.verdict : '',
      score: typeof item?.score === 'number' ? item.score : '',
      // A failure explains itself where the summary would have been, so a blank
      // cell always means nobody asked for the analysis.
      summary: item?.summary_zh_tw || response.error_message || '',
      strengths: item?.strengths_zh_tw.join('\n') || '',
      improvements: item?.improvements_zh_tw.join('\n') || '',
      summaryEn: item?.summary_en || '',
      oralTask: item?.oral_feedback?.zh_tw.completeness || '',
      oralClarity: item?.oral_feedback?.zh_tw.clarity || '',
      oralContext: item?.oral_feedback?.zh_tw.relevance || '',
      oralTextType: item?.oral_feedback?.zh_tw.text_type || '',
      oralLimitations: item?.oral_feedback?.zh_tw.limitations.join('\n') || '',
      submittedAt: formatDate(response.submitted_at),
      analyzedAt: response.analyzed_at ? formatDate(response.analyzed_at) : '',
    })
  }
  fileResponses.getColumn('submittedAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  fileResponses.getColumn('analyzedAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  styleTableSheet(fileResponses)

  // The discussion, in the order it happened, with replies pointing at what
  // they answer. This is student writing and it was in no export before.
  const boardPosts = workbook.addWorksheet('討論板')
  boardPosts.columns = [
    { header: '發表時間', key: 'createdAt', width: 22 },
    { header: '討論板題目', key: 'question', width: 34 },
    { header: '姓名', key: 'participantName', width: 20 },
    { header: '顯示模式', key: 'displayMode', width: 14 },
    { header: '形式', key: 'kind', width: 10 },
    { header: '內容', key: 'body', width: 80 },
    { header: '連結或檔案', key: 'url', width: 46 },
    { header: '回覆對象', key: 'replyTo', width: 20 },
    { header: '狀態', key: 'state', width: 14 },
  ]
  // A card the student took back down is not part of what they wrote. One the
  // teacher hid is — they hid it, and this is their record — so it travels with
  // a note rather than disappearing.
  const keptBoardPosts = data.boardPosts.filter((post) => !post.deleted_at)
  const boardQuestionTitles = new Map(data.questions.map((question) => [question.id, question.prompt_text || question.title || '']))
  const boardAuthors = new Map(data.boardPosts.map((post) => [post.id, post.participant_name]))
  for (const post of keptBoardPosts) {
    boardPosts.addRow({
      createdAt: formatDate(post.created_at),
      question: boardQuestionTitles.get(post.question_id) || '',
      participantName: post.participant_name,
      displayMode: post.anonymous_at_display ? '匿名' : '具名',
      kind: boardKindLabels[post.kind] || post.kind,
      body: post.body || '',
      url: post.url || '',
      replyTo: post.reply_to ? (boardAuthors.get(post.reply_to) || '已刪除的發表') : '',
      state: post.hidden_at ? '教師已隱藏' : '',
    })
  }
  boardPosts.getColumn('createdAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  styleTableSheet(boardPosts)

  const messages = workbook.addWorksheet('彈幕')
  messages.columns = [
    { header: '時間', key: 'createdAt', width: 22 },
    { header: '姓名', key: 'participantName', width: 20 },
    { header: '顯示模式', key: 'displayMode', width: 14 },
    { header: '內容', key: 'content', width: 85 },
  ]
  for (const message of data.messages) {
    messages.addRow({
      createdAt: formatDate(message.created_at),
      participantName: message.participant_name,
      displayMode: message.anonymous_at_display ? '匿名' : '具名',
      content: message.content,
    })
  }
  messages.getColumn('createdAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  styleTableSheet(messages)

  const sharedContents = workbook.addWorksheet('文字派送')
  sharedContents.columns = [
    { header: '派送時間', key: 'createdAt', width: 22 },
    { header: '內容類型', key: 'contentType', width: 16 },
    { header: '文字內容', key: 'body', width: 75 },
    { header: '網址', key: 'url', width: 65 },
  ]
  for (const content of data.sharedContents) {
    sharedContents.addRow({
      createdAt: formatDate(content.created_at),
      contentType: content.body && content.url ? '文字＋連結' : content.url ? '連結' : '文字',
      body: content.body || '',
      url: content.url
        ? { text: content.url, hyperlink: content.url, tooltip: '開啟派送網址' }
        : '',
    })
  }
  sharedContents.getColumn('createdAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  sharedContents.getColumn('url').font = { color: { argb: COLORS.primary }, underline: true }
  styleTableSheet(sharedContents)

  const captions = workbook.addWorksheet('即時字幕逐字稿')
  captions.columns = [
    { header: '時間', key: 'createdAt', width: 22 },
    { header: '語言', key: 'language', width: 14 },
    { header: '類型', key: 'kind', width: 12 },
    { header: '字幕內容', key: 'text', width: 100 },
  ]
  for (const segment of data.captionSegments) {
    captions.addRow({
      createdAt: formatDate(segment.created_at),
      language: segment.language,
      kind: segment.is_translation ? '翻譯' : '原文',
      text: segment.text,
    })
  }
  captions.getColumn('createdAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  styleTableSheet(captions)

  const exitTickets = workbook.addWorksheet('Exit Ticket')
  exitTickets.columns = [
    { header: '姓名', key: 'participantName', width: 20 },
    { header: '類型', key: 'category', width: 18 },
    { header: '題目', key: 'prompt', width: 55 },
    { header: '回答', key: 'response', width: 55 },
    { header: '星等', key: 'rating', width: 12 },
    { header: '送出時間', key: 'submittedAt', width: 22 },
  ]
  for (const ticket of data.exitTickets) {
    const legacyResponse = [
      ticket.most_useful,
      ticket.still_confused,
      ticket.next_suggestion,
    ].filter(Boolean).join('\n')
    exitTickets.addRow({
      participantName: ticket.participant_name,
      category: data.session.exit_ticket_category
        ? exitTicketCategoryLabels[data.session.exit_ticket_category]
        : '舊版綜合回饋',
      prompt: data.session.exit_ticket_prompt || '舊版 Exit Ticket',
      response: ticket.response_text || legacyResponse,
      rating: ticket.rating || ticket.understanding_score || '',
      submittedAt: formatDate(ticket.submitted_at),
    })
  }
  exitTickets.getColumn('submittedAt').numFmt = 'yyyy-mm-dd hh:mm:ss'
  styleTableSheet(exitTickets)

  const aiQuestions = workbook.addWorksheet('AI 題目分析')
  aiQuestions.columns = [
    { header: '題次', key: 'questionNumber', width: 8 },
    { header: '題型', key: 'questionType', width: 14 },
    { header: 'AI 辨識題目', key: 'detectedQuestion', width: 45 },
    { header: '科目', key: 'subject', width: 20 },
    { header: '概念', key: 'concepts', width: 35 },
    { header: '建議答案', key: 'suggestedAnswer', width: 14 },
    { header: '信心', key: 'confidence', width: 12 },
    { header: '理解摘要', key: 'summary', width: 55 },
    { header: '優勢', key: 'strengths', width: 45 },
    { header: '迷思', key: 'misconceptions', width: 45 },
    { header: '立即建議', key: 'recommendations', width: 55 },
  ]
  data.questions.forEach((question, index) => {
    const item = analysisMap.get(question.id)
    if (!item || surveyQuestions.has(question.id)) return
    aiQuestions.addRow({
      questionNumber: index + 1,
      questionType: questionTypeLabels[question.type],
      detectedQuestion: item.question_understanding.detected_question,
      subject: item.question_understanding.subject,
      concepts: item.question_understanding.concepts.join('、'),
      suggestedAnswer: item.question_understanding.suggested_correct_answer || '',
      confidence: item.question_understanding.confidence,
      summary: item.response_analysis.understanding_summary,
      strengths: item.response_analysis.strengths.join('\n'),
      misconceptions: item.response_analysis.misconceptions.join('\n'),
      recommendations: item.teaching_recommendations.immediate_actions.join('\n'),
    })
  })
  styleTableSheet(aiQuestions)

  const buffer = await workbook.xlsx.writeBuffer()
  const blob = new Blob([new Uint8Array(buffer)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  const safeTitle = data.session.title.replace(/[\\/:*?"<>|]/g, '-').slice(0, 60) || '課堂報告'
  anchor.href = url
  anchor.download = `LingoAct-${safeTitle}-${new Date().toISOString().slice(0, 10)}.xlsx`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
