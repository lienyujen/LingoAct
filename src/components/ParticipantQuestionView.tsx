import { handoffText } from '../lib/handoffText'
import { isBopomofoReading } from '../../supabase/functions/_shared/zhuyin-ruby.ts'
import { activityNotice } from '../lib/classroomMessages'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { PaperPlaneTilt } from '@phosphor-icons/react'
import { AudioRecorder } from './AudioRecorder'
import { HotspotImage } from './HotspotImage'
import { ParticipantLiveHotspot } from './ParticipantLiveHotspot'
import { parsePins, serialisePins } from '../lib/hotspot'
import { RubyText } from './RubyText'
import { participantText } from '../lib/participantI18n'
import type { ParticipantLocale, ParticipantMessageKey } from '../lib/participantI18n'
import { listSeparator } from '../lib/localizedContent'
import { useReadingFont } from '../lib/readingFont'
import { answerDeadline, useSecondsLeft } from '../lib/questionTiming'
import type { Answer, AudioResponse, Question } from '../types'

type Props = {
  question: Question | null
  answer: Answer | null
  // The dispatched capture, which a 圖上點選 question is answered on.
  imageUrl?: string | null
  audioBusy: boolean
  audioResponse: AudioResponse | null
  onSubmit: (value: string | string[]) => void
  onSubmitAudio: (file: File, durationMs: number) => Promise<void>
  onDiscardAudio: () => Promise<void>
  locale?: ParticipantLocale
  hotspotCredentials?: { sessionId: string; participantId: string; participantToken: string }
  sessionActive?: boolean
}

export function ParticipantQuestionView({ question, answer, imageUrl, audioBusy, audioResponse, onSubmit, onSubmitAudio, onDiscardAudio, locale = 'zh-TW', hotspotCredentials, sessionActive }: Props) {
  const [pins, setPins] = useState<Array<{ x: number; y: number }>>([])
  const [textAnswer, setTextAnswer] = useState('')
  const [selectedOptions, setSelectedOptions] = useState<string[]>([])
  // A read-aloud line comes with its reading shown, because seeing how a word
  // sounds is the point of the exercise — but a learner practising without the
  // crutch has to be able to put it away, the same as in a passage.
  const [showReading, setShowReading] = useState(true)

  useEffect(() => {
    setPins([])
    setTextAnswer('')
    setSelectedOptions([])
    setShowReading(true)
  }, [question?.id])

  // Above the early return below: a hook that runs only on some renders changes
  // the hook order between them, which React refuses outright.
  const readingFamily = useReadingFont(question?.reading_font_url)
  const deadline = question ? answerDeadline(question) : null
  const secondsLeft = useSecondsLeft(deadline)

  // file_upload has its own panel further up the page, carrying the same prompt
  // and the screenshot; rendering here as well would print the question twice.
  if (!question || ['send_screen', 'custom_quiz', 'file_upload', 'drawing', 'listening'].includes(question.type)) return null
  const isAudioQuestion = question.type === 'pronunciation' || question.type === 'oral_response'
  // The clock having run out is a separate thing from the teacher having stopped
  // the question: both close answering, and the student is told which happened.
  const timeUp = secondsLeft === 0
  const acceptingAnswers = question.status === 'active' && !timeUp
  // A question with no title of its own is described by its kind, and that
  // description belongs to whoever is reading rather than to English.
  const typeTitles: Partial<Record<Question['type'], ParticipantMessageKey>> = {
    poll: 'typePoll',
    multiple_choice: 'typeMultipleChoice',
    true_false: 'typeTrueFalse',
    short_answer: 'typeShortAnswer',
    pronunciation: 'typePronunciation',
    oral_response: 'typeOralResponse',
  }
  const typeKey = typeTitles[question.type]
  const fallbackTitle = question.title || (typeKey ? participantText(locale, typeKey) : '')
  const adapted = question.translations?.adapted
  const prompt = activityNotice(adapted?.prompt_text || question.prompt_text || fallbackTitle || participantText(locale, 'interactiveQuestion'), locale)
  // Something to put away: 注音 set into the font, or 拼音 above the line.
  const hasZhuyin = Boolean(readingFamily || question.reading_ruby?.some(isBopomofoReading))
  const hasReading = Boolean(readingFamily || question.reading_words?.length || question.reading_ruby?.length)
  const translatedOptions = adapted?.options?.length === question.options.length ? adapted.options : question.options
  const displayAnswer = (value: string) => {
    const index = question.options.indexOf(value)
    return index >= 0 ? translatedOptions[index] : value
  }

  function submitShortAnswer(event: FormEvent) {
    event.preventDefault()
    const value = textAnswer.trim()
    if (value) onSubmit(value)
  }

  return (
    <section className="panel participant-question">
      {/* Three ways a read-aloud line can be shown, and only one applies at a
          time: 注音 inside the font, 拼音 above the characters, or plain. */}
      {readingFamily && showReading
        ? <h2 className="reading-text" style={{ fontFamily: readingFamily }}>{prompt}</h2>
        : (question.reading_words?.length || question.reading_ruby?.length) && showReading
          ? <h2 className="reading-text reading-ruby"><RubyText ruby={question.reading_ruby || []} text={prompt} words={question.reading_words} /></h2>
          : <h2 style={{ whiteSpace: 'pre-line' }}>{prompt}</h2>}
      {hasReading && (
        <label className="listening-transcript-toggle">
          <input checked={!showReading} type="checkbox" onChange={(event) => setShowReading(!event.target.checked)} />
          <span>{participantText(locale, hasZhuyin ? 'listeningHideZhuyin' : 'listeningHidePinyin')}</span>
        </label>
      )}
      {question.status !== 'active' && <p className="muted">{participantText(locale, 'questionEnded')}</p>}
      {question.status === 'active' && secondsLeft !== null && !answer && (
        <p className={timeUp ? 'answer-countdown spent' : 'answer-countdown'} aria-live="off">
          <span>{participantText(locale, timeUp ? 'answerClosed' : 'answerTimeLeft')}</span>
          {!timeUp && <strong>{secondsLeft}</strong>}
        </p>
      )}
      {isAudioQuestion && (
        <AudioRecorder busy={audioBusy} locale={locale} question={question} response={audioResponse} onDiscard={onDiscardAudio} onSubmit={onSubmitAudio} />
      )}
      {answer && question.type === 'hotspot' && !question.hotspot_live && <p className="success">{participantText(locale, 'answerSent')}</p>}
      {answer && !isAudioQuestion && question.type !== 'hotspot' && <p className="success">{participantText(locale, 'submittedAnswer')}{answer.answer_values?.map(displayAnswer).join(listSeparator(locale)) || (answer.answer_value ? displayAnswer(answer.answer_value) : answer.answer_text)}</p>}
      {question.type === 'hotspot' && question.hotspot_live && imageUrl && hotspotCredentials && (
        <ParticipantLiveHotspot
          {...hotspotCredentials}
          key={question.id}
          active={acceptingAnswers && Boolean(sessionActive) && !question.hotspot_pins_paused}
          imageUrl={imageUrl}
          limit={question.max_pins || 1}
          locale={locale}
          questionId={question.id}
        />
      )}
      {question.type === 'hotspot' && !question.hotspot_live && imageUrl && (
        <div className="participant-hotspot">
          <HotspotImage
            alt={participantText(locale, 'imageAlt')}
            imageUrl={imageUrl}
            pins={(answer ? parsePins(answer.answer_values) : pins).map((pin, index) => ({ ...pin, label: String(index + 1), own: true }))}
            onPlace={!answer && acceptingAnswers
              ? (point) => setPins((current) => (
                // Full is full. Silently dropping the oldest to make room reads as
                // "my first mark jumped to where I tapped", because a pin sits above
                // the spot it marks — so a student aiming at their own mark hits the
                // picture instead and loses one they meant to keep.
                current.length >= (question.max_pins || 1) ? current : [...current, point]
              ))
              : undefined}
            onRemove={!answer && acceptingAnswers
              ? (index) => setPins((current) => current.filter((_, at) => at !== index))
              : undefined}
          />
          {!answer && acceptingAnswers && (
            <div className="participant-hotspot-actions">
              {/* What is left, not what is used: the student is deciding whether
                  to spend another tap, and 還可以點 1 次 answers that where 2 / 3
                  does not. */}
              <span className="muted">
                {pins.length < (question.max_pins || 1)
                  ? participantText(locale, 'pinsLeft').replace('{n}', String((question.max_pins || 1) - pins.length))
                  : participantText(locale, 'pinsUsed')}
              </span>
              <button disabled={!pins.length} type="button" onClick={() => onSubmit(serialisePins(pins))}>
                <PaperPlaneTilt size={18} />{participantText(locale, 'submitAnswer')}
              </button>
            </div>
          )}
        </div>
      )}
      {!answer && acceptingAnswers && question.type === 'short_answer' && (
        <form className="short-answer-form" onSubmit={submitShortAnswer}>
          <textarea
            maxLength={1000}
            value={textAnswer}
            onChange={(event) => setTextAnswer(event.target.value)}
            placeholder={participantText(locale, 'answerPlaceholder')}
          />
          <button type="submit"><PaperPlaneTilt size={18} />{participantText(locale, 'submitAnswer')}</button>
        </form>
      )}
      {!answer && !isAudioQuestion && acceptingAnswers && question.type !== 'short_answer' && question.allow_multiple && (
        <form
          className="multi-choice-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (selectedOptions.length) onSubmit(selectedOptions)
          }}
        >
          <div className="multi-choice-list">
            {question.options.map((option, index) => {
              const selected = selectedOptions.includes(option)
              return (
                <label className={`multi-choice-option${selected ? ' selected' : ''}`} key={option}>
                  <input
                    checked={selected}
                    type="checkbox"
                    onChange={() => {
                      setSelectedOptions((current) =>
                        current.includes(option) ? current.filter((value) => value !== option) : [...current, option],
                      )
                    }}
                  />
                  <span>{translatedOptions[index]}</span>
                </label>
              )
            })}
          </div>
          <button disabled={!selectedOptions.length} type="submit"><PaperPlaneTilt size={18} />{participantText(locale, 'submitAnswer')}</button>
        </form>
      )}
      {answer && question.type === 'multiple_choice' && question.status !== 'active' && typeof answer.is_correct === 'boolean'
        && Boolean(question.correct_answer || question.correct_answers?.length) && (
          <p className={answer.is_correct ? 'success' : 'muted'}>
            {handoffText(locale, answer.is_correct ? 'correct' : 'tryAgain')}
            {!answer.is_correct && ' · ' + (question.correct_answers?.length ? question.correct_answers : [question.correct_answer])
              .map(option => translatedOptions[question.options.indexOf(option || '')] || option).join(' / ')}
          </p>
        )}
      {!answer && !isAudioQuestion && acceptingAnswers && question.type !== 'short_answer' && !question.allow_multiple && (
        <div className="choice-list">
          {question.options.map((option, index) => (
            <button key={option} type="button" onClick={() => onSubmit(option)}>
              {translatedOptions[index]}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
