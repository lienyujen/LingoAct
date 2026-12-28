import { Fragment, useState } from 'react'
import { CheckCircle, PaperPlaneTilt } from '@phosphor-icons/react'
import { surveyOtherNeedsText, surveyOtherOption } from '../../supabase/functions/_shared/survey-options'
import { handoffText } from '../lib/handoffText'
import { participantText, type ParticipantLocale } from '../lib/participantI18n'
import { localizedFields } from '../lib/localizedContent'
import { formatSeconds, useSecondsLeft } from '../lib/questionTiming'
import type { ParticipantQuizData } from '../types'
import type { QuizSubmission } from './ParticipantCustomQuiz'

const surveyLabels = {
  'zh-TW': { sent: '已送出回覆', instruction: '完成必填題後送出回覆。', closed: '已停止作答。', time: '剩餘', optional: '選填', other: '請說明其他', specify: '請說明' },
  'zh-CN': { sent: '已提交回复', instruction: '完成必填题后提交回复。', closed: '已停止作答。', time: '剩余', optional: '选填', other: '请说明其他', specify: '请说明' },
  ja: { sent: '回答を送信しました', instruction: '必須項目に回答して送信してください。', closed: '回答の受付は終了しました。', time: '残り時間', optional: '任意', other: 'その他の内容', specify: '内容を入力' },
  en: { sent: 'Response submitted', instruction: 'Answer the required questions and submit once.', closed: 'Answering is closed.', time: 'Time left', optional: 'Optional', other: 'Please specify other', specify: 'Please specify' },
}

export function ParticipantSurvey({ data, busy = false, locale, closed, deadline = null, onSubmit }: {
  data: ParticipantQuizData
  busy?: boolean
  locale: ParticipantLocale
  closed: boolean
  deadline?: number | null
  onSubmit?: (responses: QuizSubmission) => Promise<void>
}) {
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [text, setText] = useState<Record<string, string>>({})
  const left = useSecondsLeft(closed ? null : deadline)
  const locked = closed || left === 0 || !onSubmit
  const label = surveyLabels[locale as keyof typeof surveyLabels] ?? surveyLabels.en
  if (data.attempt) return <section className="panel participant-question participant-custom-quiz">
    <h2>{data.quiz.title}</h2>
    <p><CheckCircle size={17} /> {label.sent}</p>
  </section>

  const done = data.items.every(item => {
    const details = item.survey_details
    const choices = selected[item.id] || []
    const rows = details?.matrix_rows || []
    if (rows.length) return (details?.required === false && !choices.some(Boolean)) || rows.every((_, index) => Boolean(choices[index]))
    const other = surveyOtherOption(item.options, details?.other_option)
    if (other && surveyOtherNeedsText(other) && choices.includes(other) && !text[item.id]?.trim()) return false
    return details?.required === false || (item.type === 'multiple_choice' ? choices.length > 0 : Boolean(text[item.id]?.trim()))
  })

  return <section className="panel participant-question participant-custom-quiz participant-survey">
    <h2>{data.quiz.title}</h2>
    {data.quiz.survey_description && <p className="survey-description">{data.quiz.survey_description}</p>}
    <p className="muted">{label.instruction}</p>
    {locked ? <p className="muted">{label.closed}</p> : left !== null && <p className="answer-countdown">{label.time} {formatSeconds(left, locale)}</p>}
    <form className="custom-quiz-form" onSubmit={event => {
      event.preventDefault()
      if (locked || busy || !done || !onSubmit) return
      void onSubmit(data.items.map(item => ({
        itemId: item.id,
        answerValues: item.survey_details?.matrix_rows.length
          ? item.survey_details.matrix_rows.map((_, index) => selected[item.id]?.[index] || '')
          : selected[item.id] || [],
        answerText: (text[item.id] || '').trim(),
      })))
    }}>
      {data.items.map((item, index) => {
        const details = item.survey_details
        const rows = details?.matrix_rows || []
        const choices = selected[item.id] || []
        const translation = localizedFields(item.translations, locale)
        const options = translation?.options?.length === item.options.length ? translation.options : item.options
        const other = item.type === 'multiple_choice' && !rows.length ? surveyOtherOption(item.options, details?.other_option) : undefined
        const updateText = (value: string) => setText(current => ({ ...current, [item.id]: value }))

        return <Fragment key={item.id}>
          {details?.section && <h3 className="survey-section">{details.section}</h3>}
          <fieldset className="custom-quiz-item" disabled={locked}>
            <legend>
              {!/^Q\s*\d+/i.test(item.prompt_text) && <span>{index + 1}</span>}
              {translation?.prompt_text || item.prompt_text}
              <small>{details?.required === false ? label.optional : handoffText(locale, 'required')}</small>
            </legend>
            {rows.length ? <div className="survey-matrix">
              <table>
                <thead><tr><td />{options.map(option => <th scope="col" key={option}>{option}</th>)}</tr></thead>
                <tbody>{rows.map((row, rowIndex) => <tr key={row}>
                  <th scope="row">{row}</th>
                  {item.options.map((option, optionIndex) => <td key={option}>
                    <label><input type="radio" name={`${item.id}-${rowIndex}`} aria-label={`${row} · ${options[optionIndex]}`}
                      checked={choices[rowIndex] === option} onChange={() => setSelected(current => ({
                        ...current, [item.id]: rows.map((_, at) => at === rowIndex ? option : current[item.id]?.[at] || ''),
                      }))} /></label>
                  </td>)}
                </tr>)}</tbody>
              </table>
            </div> : item.type === 'multiple_choice' ? <div className="quiz-choice-list">
              {item.options.map((option, optionIndex) => {
                const checked = choices.includes(option)
                const isOther = option === other
                function choose() {
                  const next = item.allow_multiple ? checked ? choices.filter(value => value !== option) : [...choices, option] : [option]
                  setSelected(current => ({ ...current, [item.id]: next }))
                  if (other && !next.includes(other)) updateText('')
                }
                return <div className={`quiz-choice-option${checked ? ' selected' : ''}${isOther ? ' has-other' : ''}`} key={option}>
                  <label><input type={item.allow_multiple ? 'checkbox' : 'radio'} name={item.id} value={option} checked={checked} onChange={choose} />
                    <span>{options[optionIndex]}</span>
                  </label>
                  {isOther && <input className="quiz-other-input" type="text" aria-label={label.other} placeholder={label.specify} maxLength={4000}
                    value={text[item.id] || ''} onChange={event => {
                      updateText(event.target.value)
                      if (event.target.value.trim() && !checked) choose()
                    }} />}
                </div>
              })}
            </div> : item.type === 'fill_blank'
              ? <input aria-label={item.prompt_text} placeholder={participantText(locale, 'quizFillPlaceholder')} maxLength={4000}
                  value={text[item.id] || ''} onChange={event => updateText(event.target.value)} />
              : <textarea aria-label={item.prompt_text} placeholder={participantText(locale, 'quizShortPlaceholder')} maxLength={4000}
                  value={text[item.id] || ''} onChange={event => updateText(event.target.value)} />}
          </fieldset>
        </Fragment>
      })}
      <button type="submit" disabled={locked || busy || !done}><PaperPlaneTilt size={18} />{participantText(locale, busy ? 'submitting' : 'submitAnswers')}</button>
    </form>
  </section>
}
