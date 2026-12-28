import { handoffText } from '../lib/handoffText'
import { PronunciationFeedback } from './PronunciationFeedback'
import { OralTaskFeedback } from './OralTaskFeedback'
import { ReadingEvidenceComparison } from './ReadingEvidence'
import { activityNotice, classroomMessage } from '../lib/classroomMessages'
import { RecordingComparison } from './RecordingComparison'
import { uiText } from '../lib/uiText'
import { RecordingPlayer } from './RecordingPlayer'
import { ArrowCounterClockwise, ArrowsOut, CaretLeft, CaretRight, CheckCircle, CircleNotch, DiceFive, DownloadSimple, Eye, EyeSlash, Faders, FileArrowUp, Play, Sparkle, Square, Waveform, X, XSquare } from '@phosphor-icons/react'
import { createPortal } from 'react-dom'
import { BoardWall } from './BoardWall'
import { TimingRow } from './TimingRow'
import { boardAction, loadBoard } from '../lib/boardData'
import type { BoardSnapshot } from '../lib/boardData'
import type { BoardPostKind } from '../types'
import { useHotspotResult } from '../lib/useHotspotResult'
import { HotspotReview } from './HotspotReview'
import { HotspotImage } from './HotspotImage'
import { parsePins, pinColor, pinLabel } from '../lib/hotspot'
import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { correctnessStats, countByAnswer } from '../lib/stats'
import { downloadHref } from '../lib/fileLinks'
import { isImageFile } from '../lib/fileKinds'
import { FileTypeIcon } from './FileTypeIcon'
import { createZip, safeFileName, uniqueName } from '../lib/zip'
import type { ZipEntry } from '../lib/zip'
import { answerDeadline, useSecondsLeft } from '../lib/questionTiming'
import { usePresenterText, usePresenterLocale } from '../lib/presenterI18n'
import type { PresenterMessageKey } from '../lib/presenterI18n'
import type { Answer, AudioResponse, FileResponse, Question, QuestionAnalysis } from '../types'
import { QuestionActivityStatus } from './QuestionActivityStatus'
import { PresenterQuestionClock } from './PresenterQuestionClock'
const drawingDefaultTitles = new Set(['電寫題', '电写题', '手写题', 'Handwritten response'])

type Props = {
  anonymousEnabled: boolean
  showRecordingClock?: boolean
  showStudentPrompt?: boolean
  question: Question | null
  // The capture a 圖上點選 question was answered on. Null for every other type.
  answers: Answer[]
  audioResponses: AudioResponse[]
  fileResponses: FileResponse[]
  // Which upload is being marked right now, and how far a mark-everything run has got.
  fileBusyId: string
  gradeProgress: { done: number; total: number } | null
  analysis: QuestionAnalysis | null
  analysisBusy: boolean
  analysisError: string
  // 造句牆 belongs to a 問答題 but carries its own state and its own calls, so it
  // arrives assembled rather than as six more props to thread through here.
  sentenceWall?: ReactNode
  busy: boolean
  isCurrentQuestion: boolean
  onlineCount: number
  onAnalyze: () => void
  onAnalyzeFile: (responseId: string) => void
  onGradePending?: () => void
  onScoreRecording?: (responseId: string, score: number) => Promise<void>
  onDrawUnanswered: (questionId: string) => void
  onSetCorrectAnswer: (answer: string) => void
  // Stopping and reopening belong to a question, not to the end of the lesson,
  // so they live in its heading rather than in 課堂收尾.
  onStopQuestion: () => Promise<void>
  onResumeQuestion: () => Promise<void>
}

type AnalysisProps = Pick<Props,
  'question' | 'answers' | 'analysis' | 'analysisBusy' | 'analysisError' | 'onAnalyze' | 'onSetCorrectAnswer'
  | 'fileResponses' | 'gradeProgress'>

function ItemList({ items }: { items: string[] }) {
  const t = usePresenterText()
  if (!items.length) return <p className="muted">{t('nothingToList')}</p>
  return (
    <ul className="analysis-list">
      {items.map((item) => <li key={item}>{item}</li>)}
    </ul>
  )
}

function QuestionStatusActions({
  busy,
  isCurrentQuestion,
  onlineCount,
  onDrawUnanswered,
  onStopQuestion,
  onResumeQuestion,
  question,
}: Pick<Props, 'busy' | 'isCurrentQuestion' | 'onlineCount' | 'onDrawUnanswered' | 'onStopQuestion' | 'onResumeQuestion'> & { question: Question }) {
  const t = usePresenterText()
  const [toggling, setToggling] = useState(false)
  const [toggleError, setToggleError] = useState('')

  // Only the question the class is on can be stopped or reopened; an older one
  // in the history is a record, not a control.
  const stoppable = isCurrentQuestion && question.status === 'active'
  const resumable = isCurrentQuestion && question.status === 'stopped' && !question.hotspot_live

  async function toggleAnswering() {
    setToggling(true)
    setToggleError('')
    try {
      await (resumable ? onResumeQuestion() : onStopQuestion())
    } catch (error) {
      setToggleError(error instanceof Error ? error.message : t('actionFailed'))
    } finally {
      setToggling(false)
    }
  }

  const canDrawUnanswered = isCurrentQuestion
    && question.type !== 'send_screen'
    && (question.status === 'stopped' || question.status === 'closed')

  // The teacher is running the clock the class is watching, so they need to see
  // the same number: without it they are deciding when to move on blind, which
  // is the whole reason a timed question was set.
  const secondsLeft = useSecondsLeft(isCurrentQuestion && question.status === 'active' ? answerDeadline(question) : null)

  return (
    <div className="question-heading-actions">
      {secondsLeft !== null && (
        <span className={secondsLeft === 0 ? 'question-clock spent' : 'question-clock'}>
          {secondsLeft === 0 ? t('timeUp') : t('secondsLeft', { n: secondsLeft })}
        </span>
      )}
      {canDrawUnanswered && (
        <button
          aria-label={t('drawUnanswered')}
          className="question-unanswered-draw"
          disabled={busy || !onlineCount}
          title={onlineCount ? t('drawUnansweredHint') : t('noStudentsOnline')}
          type="button"
          onClick={() => onDrawUnanswered(question.id)}
        >
          <DiceFive size={20} />
        </button>
      )}
      {(stoppable || resumable) && (
        <button
          className={resumable ? 'question-answering-toggle is-resume' : 'question-answering-toggle'}
          disabled={busy || toggling}
          title={toggleError || (resumable ? t('resumeHint') : t('stopHint'))}
          type="button"
          onClick={() => void toggleAnswering()}
        >
          {resumable ? <Play size={15} weight="fill" /> : <Square size={15} />}
          {resumable ? t('resumeAnswering') : t('stopAnswering')}
        </button>
      )}
      <QuestionActivityStatus question={question} />
    </div>
  )
}

function AiAnalysisPanel({
  question, answers, analysis, analysisBusy, analysisError, fileResponses, gradeProgress, onAnalyze, onSetCorrectAnswer,
}: AnalysisProps) {
  const t = usePresenterText()
  if (!question || ['send_screen', 'pronunciation', 'oral_response'].includes(question.type)) return null

  // 電寫題 hands in the same thing an upload does — one image per student,
  // through the same rows — so it reads back through the same panel.
  const isUpload = question.type === 'file_upload' || question.type === 'drawing'
  // Counted in students, because that is what a press costs: one call covers
  // every page one student sent.
  const unmarked = isUpload
    ? new Set(fileResponses
      .filter((response) => ['pending', 'failed'].includes(response.analysis_status))
      .map((response) => response.participant_id)).size
    : 0
  const canAnalyze = question.status !== 'active'
    && (isUpload ? fileResponses.length > 0 : answers.length > 0)
  const suggestion = analysis?.question_understanding.suggested_correct_answer
  const canApplySuggestion = Boolean(
    suggestion
    && (question.type === 'multiple_choice' || question.type === 'true_false')
    && !question.allow_multiple
    && question.options.includes(suggestion),
  )

  return (
    <section className="panel ai-analysis-panel">
      <div className="panel-heading">
        <h2><Sparkle size={18} />{t('fullAnalysis')}</h2>
        <button disabled={!canAnalyze || analysisBusy} type="button" onClick={onAnalyze}>
          <Sparkle size={16} />
          {analysisBusy
            ? gradeProgress ? t('marking', { done: gradeProgress.done, total: gradeProgress.total }) : t('analysing')
            : isUpload
              ? unmarked ? t('markRestAndAnalyse', { n: unmarked }) : analysis ? t('analyseAgain') : t('analyseClass')
              : analysis ? t('analyseAgain') : t('aiAnalyse')}
        </button>
      </div>
      {!canAnalyze && (
        <p className="muted">{t('analysisNeedsStop')}</p>
      )}
      {canAnalyze && isUpload && (
        // Marking is the expensive half, so say plainly what this button will and
        // will not spend: work already paid for is never redone.
        <p className="muted">
          {unmarked
            ? t('markRestNote', { n: unmarked })
            : t('allMarkedNote')}
        </p>
      )}
      {analysisError && <p className="error">{uiText(analysisError)}</p>}
      {analysis && (
        <div className="analysis-content">
          <section>
            <h3>{t('questionRead')}</h3>
            <p>{analysis.question_understanding.detected_question}</p>
            <p className="muted">
              {analysis.question_understanding.subject} · {analysis.question_understanding.concepts.join('、')}
            </p>
            {suggestion && (
              <div className="ai-suggestion">
                <span>{t('suggestedAnswer')}<strong>{suggestion}</strong></span>
                <span>{t('confidence')}{analysis.question_understanding.confidence}</span>
                {canApplySuggestion && (
                  <button className="ghost-button" type="button" onClick={() => onSetCorrectAnswer(suggestion)}>
                    <CheckCircle size={16} />{t('useAsAnswer')}
                  </button>
                )}
              </div>
            )}
            <p>{analysis.question_understanding.reasoning}</p>
          </section>

          <details open>
            <summary>{t('responseUnderstanding')}</summary>
            <p>{analysis.response_analysis.understanding_summary}</p>
            <p className="muted">
              {t('answeredCount', { n: analysis.response_analysis.response_count })} · {t('responseRate', { rate: analysis.response_analysis.response_rate })}
            </p>
            <h4>{t('grasped')}</h4>
            <ItemList items={analysis.response_analysis.strengths} />
            <h4>{t('misconceptions')}</h4>
            <ItemList items={analysis.response_analysis.misconceptions} />
            <h4>{t('responsePatterns')}</h4>
            <ItemList items={analysis.response_analysis.representative_patterns} />
          </details>

          <details open>
            <summary>{t('teachingAdvice')}</summary>
            <h4>{t('immediateActions')}</h4>
            <ItemList items={analysis.teaching_recommendations.immediate_actions} />
            <h4>{t('explanationPoints')}</h4>
            <ItemList items={analysis.teaching_recommendations.explanation_points} />
            <h4>{t('followUpQuestions')}</h4>
            <ItemList items={analysis.teaching_recommendations.follow_up_questions} />
          </details>

          {analysis.limitations.length > 0 && (
            <details>
              <summary>{t('analysisLimits')}</summary>
              <ItemList items={analysis.limitations} />
            </details>
          )}
        </div>
      )}
    </section>
  )
}

const verdictLabels: Record<string, PresenterMessageKey> = {
  correct: 'verdictCorrect',
  partial: 'verdictPartial',
  incorrect: 'verdictIncorrect',
  unscored: 'verdictUnscored',
}

const uploadStatusLabels: Record<FileResponse['analysis_status'], PresenterMessageKey> = {
  pending: 'statusPending',
  analyzing: 'statusAnalyzing',
  success: 'statusSuccess',
  failed: 'statusFailed',
  unsupported: 'statusUnsupported',
}

// One row per student, not per file: an essay photographed as three pages is
// one answer, and the marker treats it that way too.
type Plate = { url: string; name: string; owner: string; verdict: string; score: number | null }

// The same pages full-screen, for a browser where there is no second window to
// open. The desktop app has one, and uses it instead.
function SubmissionViewer({ plates, index, onClose, onMove }: {
  plates: Plate[]
  index: number
  onClose: () => void
  onMove: (delta: number) => void
}) {
  const t = usePresenterText()
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
      if (event.key === 'ArrowRight') onMove(1)
      if (event.key === 'ArrowLeft') onMove(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, onMove])

  const plate = plates[index]
  if (!plate) return null

  return createPortal(
    <div className="submission-viewer" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="submission-viewer-inner" onClick={(event) => event.stopPropagation()}>
        <header>
          <strong>{plate.owner}</strong>
          {plate.verdict && <span className={`file-verdict is-${plate.verdict}`}>{verdictLabels[plate.verdict] ? t(verdictLabels[plate.verdict]) : plate.verdict}</span>}
          {typeof plate.score === 'number' && <span className="upload-score">{t('points', { n: plate.score })}</span>}
          <span className="muted">{index + 1} / {plates.length}</span>
          <button aria-label={t('close')} className="ghost-button icon-button" type="button" onClick={onClose}><X size={18} /></button>
        </header>
        <div className="submission-viewer-stage">
          <button aria-label={t('reviewPrevious')} className="ghost-button icon-button" disabled={plates.length < 2} type="button" onClick={() => onMove(-1)}>
            <CaretLeft size={22} />
          </button>
          <img alt={plate.name} src={plate.url} />
          <button aria-label={t('reviewNext')} className="ghost-button icon-button" disabled={plates.length < 2} type="button" onClick={() => onMove(1)}>
            <CaretRight size={22} />
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function UploadResults({
  anonymousEnabled, fileBusyId, fileResponses, question, onAnalyzeFile, onGradePending, gradeProgress,
}: Pick<Props, 'anonymousEnabled' | 'fileBusyId' | 'fileResponses' | 'onAnalyzeFile' | 'onGradePending' | 'gradeProgress'> & { question: Question }) {
  const t = usePresenterText()
  const locale = usePresenterLocale()
  const [expanded, setExpanded] = useState('')

  const submissions = useMemo(() => {
    if (question.wants_caption) return fileResponses.map((response) => [response])
    const groups = new Map<string, FileResponse[]>()
    for (const response of fileResponses) {
      const existing = groups.get(response.participant_id)
      if (existing) existing.push(response)
      else groups.set(response.participant_id, [response])
    }
    // A student's own files are ordered so the one carrying the mark leads:
    // a stray .docx first would otherwise present the whole submission as
    // unreadable and hide the button that would have marked their photo.
    const rank = (response: FileResponse) => response.analysis_status === 'success' ? 0
      : response.analysis_status === 'unsupported' ? 2 : 1
    return [...groups.values()].map((files) => [...files].sort((left, right) => rank(left) - rank(right)))
  }, [fileResponses, question.wants_caption])

  const [zipping, setZipping] = useState(false)
  const [zipDone, setZipDone] = useState(0)
  const [zipError, setZipError] = useState('')
  const [viewing, setViewing] = useState<number | null>(null)

  // 電寫題 is answered, not uploaded. Same panel, but a teacher who asked the
  // class to write on screen did not ask them to hand a file in.
  const drawn = question.type === 'drawing'

  // Every readable page in the class, in the order they are listed, so the
  // arrows in the viewer walk the same sequence the presenter sees.
  const plates = useMemo<Plate[]>(() => submissions.flatMap((files, index) => files
    .filter((file) => isImageFile(file.mime_type, file.name) && file.file_url)
    .map((file) => ({
      url: file.file_url as string,
      name: file.name,
      owner: anonymousEnabled ? t('anonymousUpload', { n: index + 1 }) : file.participant_name,
      verdict: files[0].analysis_json?.verdict || '',
      score: typeof files[0].analysis_json?.score === 'number' ? files[0].analysis_json.score : null,
    }))), [anonymousEnabled, submissions, t])

  // One archive rather than a click per student. A class of thirty hands back
  // thirty-odd files and saving them one at a time is most of a break.
  async function downloadAll() {
    const wanted = submissions.flatMap((files, index) => files
      .filter((file) => file.file_url)
      .map((file) => ({ file, owner: anonymousEnabled ? t('anonymousUpload', { n: index + 1 }) : file.participant_name })))
    if (!wanted.length) return
    setZipping(true)
    setZipDone(0)
    setZipError('')
    try {
      const taken = new Set<string>()
      const entries: ZipEntry[] = []
      // Sequentially, not Promise.all: thirty parallel fetches of photographs
      // is how a classroom wifi connection starts dropping them.
      for (const { file, owner } of wanted) {
        const response = await fetch(file.file_url as string)
        if (!response.ok) throw new Error(`${file.name}（${response.status}）`)
        const data = new Uint8Array(await response.arrayBuffer())
        entries.push({ name: uniqueName(taken, safeFileName(`${owner}-${file.name}`)), data })
        setZipDone((done) => done + 1)
      }
      const stamp = new Date().toISOString().slice(0, 10)
      const url = URL.createObjectURL(createZip(entries))
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${safeFileName(question.prompt_text || question.title)}-${stamp}.zip`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      // Revoked late: Chromium reads the blob after the click returns.
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (caught) {
      setZipError(caught instanceof Error ? t('zipFailed', { message: caught.message }) : t('zipFailedPlain'))
    } finally {
      setZipping(false)
    }
  }

  const marked = submissions.filter((files) => files[0].analysis_status === 'success').length
  const totalFiles = submissions.reduce((sum, files) => sum + files.filter((file) => file.file_url).length, 0)

  if (!submissions.length) {
    return (
      <p className="muted">
        {drawn
          ? question.status === 'active' ? t('noDrawingsYet') : t('noDrawingsAtAll')
          : question.status === 'active' ? t('noUploadsYet') : t('noUploadsAtAll')}
      </p>
    )
  }

  return (
    <>
      <div className="upload-summary-row">
        <p className="muted">{t(drawn ? 'drawnCount' : 'uploadedCount', { n: submissions.length })} · {t('markedCount', { n: marked })}</p>
        <button className="ghost-button" disabled={zipping} type="button" onClick={() => void downloadAll()}>
          {zipping ? <CircleNotch className="spin" size={15} /> : <DownloadSimple size={15} />}
          {zipping ? t('zipping', { done: zipDone, total: totalFiles }) : t('downloadAll', { n: totalFiles })}
        </button>
        {onGradePending && <button type="button" disabled={Boolean(gradeProgress || fileBusyId) || !fileResponses.some(file => ['pending', 'failed'].includes(file.analysis_status)
          && (!question.wants_caption || file.caption || file.caption_audio_duration_ms))} onClick={onGradePending}>
          {gradeProgress ? t('marking', gradeProgress) : handoffText(locale, 'markRemaining')}
        </button>}
      </div>
      {zipError && <p className="error">{uiText(zipError)}</p>}
      <ul className="file-list upload-answer-list">
        {submissions.map((files, index) => {
          const lead = files[0]
          const result = lead.analysis_json
          const groupId = question.wants_caption ? lead.id : lead.participant_id
          const hasDescription = Boolean(lead.caption?.trim() || lead.caption_audio_duration_ms || lead.caption_audio_url)
          const verdict = result?.verdict || ''
          const busy = files.some((file) => fileBusyId === file.id || file.analysis_status === 'analyzing')
          const preview = files.find((file) => isImageFile(file.mime_type, file.name) && file.file_url)
          const failure = files.find((file) => file.error_message && file.analysis_status !== 'success')
          return (
            <li key={groupId}>
              <div className="file-response-row">
                {preview ? (
                  <button
                    aria-label={t('enlargeAnswer', { who: anonymousEnabled ? t('anonymousUpload', { n: index + 1 }) : lead.participant_name })}
                    className="file-response-thumb-button"
                    type="button"
                    onClick={() => {
                      // A real window on the desktop, where marking a class
                      // means looking at each page at the size it was written.
                      if (window.lingoActDesktop?.openSubmissionReview) {
                        void window.lingoActDesktop.openSubmissionReview(question.session_id, question.id, preview.id)
                        return
                      }
                      const at = plates.findIndex((plate) => plate.url === preview.file_url)
                      // -1 would open the viewer on nothing; leaving it closed
                      // is at least honest about having nothing to show.
                      if (at >= 0) setViewing(at)
                    }}
                  >
                    <img alt={preview.name} className="file-response-thumb" src={preview.file_url} />
                    <ArrowsOut size={14} />
                  </button>
                ) : (
                  <span className="file-response-thumb is-placeholder">
                    <FileTypeIcon mimeType={lead.mime_type} name={lead.name} size={24} />
                  </span>
                )}
                <div className="file-list-meta">
                  <strong>{anonymousEnabled ? t('anonymousUpload', { n: index + 1 }) : lead.participant_name}</strong>
                  <span className="muted">
                    {files.map((file) => file.name).join('、')}
                    {files.length > 1 && ` · ${t('fileCount', { n: files.length })}`}
                  </span>
                  <span className="upload-verdict-line">
                    {verdict && <span className={`file-verdict is-${verdict}`}>{verdictLabels[verdict] ? t(verdictLabels[verdict]) : verdict}</span>}
                    {typeof result?.score === 'number' && <span className="upload-score">{result.oral_feedback && `${classroomMessage(locale, 'oralClassroomScore')} · `}{t('points', { n: result.score })}</span>}
                    {!verdict && !result?.oral_feedback && (
                      <span className={`file-analysis-status is-${lead.analysis_status}`}>
                        {t(uploadStatusLabels[lead.analysis_status])}
                      </span>
                    )}
                  </span>
                </div>
                <div className="file-list-actions">
                  {files.filter((file) => file.file_url).map((file, fileIndex) => (
                    <a
                      className="ghost-button"
                      href={downloadHref(file.file_url as string, file.name)}
                      key={file.id}
                      rel="noreferrer"
                      target="_blank"
                    >
                      <DownloadSimple size={15} />{t('download')}{files.length > 1 ? ` ${fileIndex + 1}` : ''}
                    </a>
                  ))}
                  {lead.analysis_status !== 'unsupported' && (!question.wants_caption || hasDescription) && (
                    <button disabled={busy} type="button" onClick={() => onAnalyzeFile(lead.id)}>
                      {busy ? <CircleNotch className="spin" size={15} /> : <Sparkle size={15} />}
                      {lead.analysis_status === 'success' ? t('markAgain') : t('aiMark')}
                    </button>
                  )}
                  {lead.analysis_status === 'success' && (
                    <button
                      className="ghost-button"
                      type="button"
                      onClick={() => setExpanded(expanded === groupId ? '' : groupId)}
                    >
                      {expanded === groupId ? t('collapse') : t('seeMarking')}
                    </button>
                  )}
                </div>
              </div>
              {/* 拍照描述: the description belongs beside its own picture, and
                  it is what the teacher actually reads here — the photograph is
                  only what the student had to talk about. */}
              {files.filter((file) => file.caption || file.caption_audio_url).map((file) => (
                <div className="photo-caption-review" key={`caption-${file.id}`}>
                  {files.length > 1 && <span className="muted">{file.name}</span>}
                  {file.caption && <p>{file.caption}</p>}
                  {file.caption_audio_url && <audio controls preload="metadata" src={file.caption_audio_url} />}
                </div>
              ))}
              {failure && <p className="muted file-analysis-error">{failure.error_message}</p>}
              {expanded === groupId && result && (
                <div className="file-analysis-detail">
                  <p>{result.summary_zh_tw}</p>
                  {result.oral_feedback && <OralTaskFeedback analysis={result.oral_feedback.zh_tw} locale={locale} />}
                  {result.strengths_zh_tw.length > 0 && (
                    <>
                      <h4>{t('didWell')}</h4>
                      <ul>{result.strengths_zh_tw.map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}</ul>
                    </>
                  )}
                  {result.improvements_zh_tw.length > 0 && (
                    <>
                      <h4>{t('couldImprove')}</h4>
                      <ul>{result.improvements_zh_tw.map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}</ul>
                    </>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {viewing !== null && (
        <SubmissionViewer
          index={viewing}
          plates={plates}
          onClose={() => setViewing(null)}
          // Wraps rather than stopping: going past the last one lands on the
          // first, which is what a presenter flicking through a class expects.
          onMove={(delta) => setViewing((current) => (
            current === null ? null : (current + delta + plates.length) % plates.length
          ))}
        />
      )}
    </>
  )
}

// Every tap the class made, back on the picture they were looking at. What a
// teacher wants here is not how many were wrong but where they all went —
// eighteen pins in one place is the next thing to explain.
function HotspotResults(props: Props & { question: Question }) {
  const { anonymousEnabled, question } = props
  const { result, loadFailed, load } = useHotspotResult(question.session_id, question.id)
  const answers = result?.answers ?? (question.hotspot_live ? [] : props.answers)
  const screenshotUrl = result?.imageUrl
  const locale = usePresenterLocale()
  const t = usePresenterText()
  const [expanded, setExpanded] = useState(false)

  const pins = answers.flatMap((entry, index) => parsePins(entry.answer_values).map((point) => ({
    ...point,
    participantId: entry.participant_id,
    label: pinLabel(entry.participant_name, anonymousEnabled, index),
    color: pinColor(entry.participant_id),
  })))

  // The panel is a column beside the class list, so the picture in it is a
  // thumbnail. Same gesture as 自訂測驗: a real window in the desktop app, a
  // full-screen overlay everywhere else.
  function enlarge() {
    if (window.lingoActDesktop) {
      void window.lingoActDesktop.openHotspotReview(question.session_id, question.id)
      return
    }
    setExpanded(true)
  }

  return (
    <section className="panel result-panel hotspot-results-panel">
      <div className="panel-heading">
        <h2>{question.title}</h2>
        {screenshotUrl && (
          <span className="hotspot-heading-actions">
            <button aria-label={t('hotspotEnlarge')} className="icon-button" title={t('hotspotEnlarge')} type="button" onClick={enlarge}>
              <ArrowsOut size={20} />
            </button>
          </span>
        )}
      </div>
      {question.prompt_text && <p className="detected-question">{activityNotice(question.prompt_text, locale)}</p>}
      {loadFailed && <p role="alert" className="error">{t('hotspotUpdateFailed')} <button type="button" onClick={() => void load()}>{t('tryAgainLater')}</button></p>}
      <p className="muted">{handoffText(locale, 'hotspotRespondents', { n: new Set(pins.map(pin => pin.participantId)).size })}</p>
      {screenshotUrl
        ? (
          <button className="hotspot-thumb-button" title={t('hotspotEnlarge')} type="button" onClick={enlarge}>
            <HotspotImage alt={t('hotspotEnlarge')} imageUrl={screenshotUrl} pins={pins} />
          </button>
        )
        : <p className="muted">{t('hotspotNobody')}</p>}
      {expanded && screenshotUrl && createPortal(
        <div className="custom-quiz-review-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setExpanded(false) }}>
          <section aria-label={t('hotspotEnlarge')} aria-modal="true" className="hotspot-review-modal" role="dialog">
            <HotspotReview
              anonymousEnabled={anonymousEnabled}
              onClose={() => setExpanded(false)}
              questionId={question.id}
              sessionId={question.session_id}
            />
          </section>
        </div>,
        document.body,
      )}
    </section>
  )
}

const BOARD_FORMAT_LABELS: Array<[BoardPostKind, PresenterMessageKey]> = [
  ['text', 'boardFormatText'], ['link', 'boardFormatLink'], ['image', 'boardFormatImage'],
  ['file', 'boardFormatFile'], ['audio', 'boardFormatAudio'], ['drawing', 'boardFormatDrawing'],
]

// The wall as the presenter sees it, beside the class list.
function BoardResults(props: Props & { question: Question }) {
  const { question } = props
  const locale = usePresenterLocale()
  const t = usePresenterText()
  const [snapshot, setSnapshot] = useState<BoardSnapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)

  // Polled rather than subscribed: the presenter's copy comes through the edge
  // function on the service role, because before the reveal the table is closed
  // even to them through the ordinary client, and realtime obeys the same
  // policy. Ten seconds is well inside the pace a teacher reads a wall at.
  useEffect(() => {
    let live = true
    const read = async () => {
      try {
        const next = await loadBoard(question.session_id, question.id)
        if (live) { setSnapshot(next); setError('') }
      } catch (caught) {
        if (live) setError(caught instanceof Error ? caught.message : t('boardLoadFailed'))
      }
    }
    void read()
    const timer = window.setInterval(() => void read(), 10_000)
    return () => { live = false; window.clearInterval(timer) }
  }, [question.id, question.session_id, t])

  const live = snapshot?.question
  const revealed = Boolean(live ? live.board_revealed_at : question.board_revealed_at)
  const open = (live?.status ?? question.status) === 'active'
  const formats = (live?.board_formats ?? question.board_formats ?? []) as BoardPostKind[]
  const maxPosts = live ? live.board_max_posts : question.board_max_posts
  const cards = (snapshot?.posts || []).filter((post) => !post.reply_to)
  const contributors = new Set(cards.filter((post) => !post.deleted_at).map((post) => post.participant_id)).size

  async function run(body: Record<string, unknown>) {
    setBusy(true)
    setError('')
    try {
      await boardAction(question.session_id, body)
      setSnapshot(await loadBoard(question.session_id, question.id))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('boardActionFailed'))
    } finally {
      setBusy(false)
    }
  }

  function enlarge() {
    if (!window.lingoActDesktop?.openBoardReview) return
    window.lingoActDesktop.openBoardReview(question.session_id, question.id)
      .catch((caught: unknown) => {
        setError(t('boardEnlargeFailed', { message: caught instanceof Error ? caught.message : '' }))
      })
  }

  return (
    <section className="panel result-panel board-results-panel">
      <div className="panel-heading">
        <h2>{question.title}</h2>
        <span className="hotspot-heading-actions">
          {window.lingoActDesktop?.openBoardReview && (
            <button aria-label={t('boardEnlarge')} className="icon-button" title={t('boardEnlarge')} type="button" onClick={enlarge}>
              <ArrowsOut size={20} />
            </button>
          )}
        </span>
      </div>
      {question.prompt_text && <p className="detected-question">{activityNotice(question.prompt_text, locale)}</p>}
      <p className="muted">
        {t('boardTally', { cards: cards.filter((post) => !post.deleted_at).length, people: contributors })}
        {maxPosts === null ? t('boardCapNone') : t('boardCapSome', { n: maxPosts })}
      </p>
      {error && <p className="error">{uiText(error)}</p>}

      <div className="board-results-actions">
        {/* Both ways. A presenter may want the class to think alone and then
            look together, or to share from the start and then close the wall
            again to settle the room. */}
        <button className="ghost-button" disabled={busy} type="button"
          onClick={() => void run({ action: 'set_board_visibility', questionId: question.id, shared: !revealed })}>
          {revealed ? <><EyeSlash size={16} />{t('boardMakeSelfPaced')}</> : <><Eye size={16} />{t('boardReveal')}</>}
        </button>
        <button className="ghost-button" disabled={busy} type="button"
          onClick={() => void run({ action: 'set_board_open', questionId: question.id, open: !open })}>
          {open ? <><XSquare size={16} />{t('boardClose')}</> : <><ArrowCounterClockwise size={16} />{t('boardReopen')}</>}
        </button>
        <button className="ghost-button" disabled={busy} type="button" onClick={() => setEditing((current) => !current)}>
          <Faders size={16} />{t('boardAdjust')}
        </button>
      </div>
      {editing && (
        <div className="board-settings">
          {/* A discussion that has started is exactly when a presenter finds
              out that words were not enough, or that one card each was too
              few. Changing either does not disturb what is already up. */}
          <div className="board-format-grid">
            {BOARD_FORMAT_LABELS.map(([kind, label]) => {
              const on = formats.includes(kind)
              return (
                <button
                  aria-pressed={on}
                  className={`board-format-chip${on ? ' is-selected' : ''}`}
                  disabled={busy}
                  key={kind}
                  type="button"
                  onClick={() => {
                    const next = on ? formats.filter((item) => item !== kind) : [...formats, kind]
                    if (!next.length) return
                    void run({ action: 'update_board_settings', questionId: question.id, boardFormats: next })
                  }}
                >
                  <strong>{t(label)}</strong>
                </button>
              )
            })}
          </div>
          <TimingRow
            formatValue={(value: number) => t('boardPostCount', { n: value })}
            label={t('boardPerStudent')}
            offLabel={t('boardUnlimitedShort')}
            presets={[1, 2, 3, 5, null]}
            value={maxPosts}
            onChange={(value: number | null) => void run({ action: 'update_board_settings', questionId: question.id, boardMaxPosts: value })}
          />
        </div>
      )}
      {!revealed && <p className="muted">{t('boardOnlyOwn')}</p>}
      {!open && <p className="muted">{t('boardEnded')}</p>}

      <BoardWall
        anonymous={props.anonymousEnabled}
        busy={busy}
        posts={snapshot?.posts || []}
        reactions={snapshot?.reactions || []}
        onSetState={(postId, patch) => void run({ action: 'set_board_post_state', postId, ...patch })}
      />
    </section>
  )
}

function ManualRecordingScore({ response, locale, onSave }: {
  response: AudioResponse
  locale: string
  onSave: (responseId: string, score: number) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const t = usePresenterText()
  return <form className="manual-recording-score" onSubmit={async event => {
    event.preventDefault()
    const score = Number(new FormData(event.currentTarget).get('score'))
    setBusy(true)
    setFailed(false)
    try { await onSave(response.id, score) } catch { setFailed(true) } finally { setBusy(false) }
  }}>
    <label>{handoffText(locale, 'manualScore')} <input name="score" type="number" min={0} max={100} step={1} required defaultValue={response.score ?? ''} disabled={busy} /></label>
    <button type="submit" disabled={busy}>{handoffText(locale, 'saveScore')}</button>
    {failed && <p role="alert">{t('aiMarkFailed')}</p>}
  </form>
}

export function QuestionResult(props: Props) {
  const t = usePresenterText()
  const locale = usePresenterLocale()
  const { anonymousEnabled, question, answers, audioResponses, analysis, onSetCorrectAnswer } = props

  if (!question) {
    return (
      <section className="panel">
        <h2>{t('noQuestionYet')}</h2>
        <p className="muted">{t('noQuestionHint')}</p>
      </section>
    )
  }

  if (question.type === 'send_screen') {
    return (
      <section className="panel result-panel">
        <div className="panel-heading">
          <h2>{t('typeSendScreen')}</h2>
          <QuestionActivityStatus question={question} />
        </div>
        <p className="muted">{t('screenOnly')}</p>
      </section>
    )
  }

  if (question.type === 'reading') {
    return (
      <section className="panel result-panel">
        <div className="result-heading">
          <h2>{question.title}</h2>
          <div>
            <QuestionActivityStatus audioOnly question={question} />
            <button aria-label={t('expandReading')} className="icon-button" title={t('expandReading')} type="button"
              onClick={() => void window.lingoActDesktop?.openReadingReview(question.session_id, question.id)}>
              <ArrowsOut size={20} />
            </button>
          </div>
        </div>
        {question.prompt_text && <p className="muted">{uiText(question.prompt_text)}</p>}
      </section>
    )
  }

  if (question.type === 'listening') {
    return (
      <section className="panel result-panel">
        <div className="panel-heading">
          <h2>{question.title}</h2>
          <QuestionActivityStatus question={question} />
        </div>
        <p className="muted">{t('listeningOnly')}</p>
      </section>
    )
  }

  if (question.teaching_mode === 'reading_evidence') {
    return <section className="panel result-panel">
      <div className="panel-heading">
        <h2>圈選原文證據</h2>
        <QuestionStatusActions {...props} question={question} />
      </div>
      <p>{question.prompt_text}</p>
      <ReadingEvidenceComparison key={question.id} answers={answers} prompt={question.prompt_text || ''} />
    </section>
  }

  if (question.type === 'short_answer') {
    return (
      <>
        <section className="panel result-panel">
          <div className="panel-heading">
            <h2>{t('typeShortAnswer')}</h2>
            <QuestionStatusActions {...props} question={question} />
          </div>
          {props.showStudentPrompt && question.prompt_text && <p className="detected-question">{activityNotice(question.prompt_text, locale)}</p>}
          <p className="muted">{t('answeredPeople', { n: answers.length })}</p>
          <div className="answer-list">
            {answers.map((answer, index) => (
              <article className="answer-item" key={answer.id}>
                <strong>{anonymousEnabled ? t('anonymousAnswer', { n: index + 1 }) : answer.participant_name}</strong>
                <p>{answer.answer_text}</p>
              </article>
            ))}
          </div>
        </section>
        {props.sentenceWall}
        <AiAnalysisPanel {...props} />
      </>
    )
  }

  // 電寫題 hands in the same thing an upload does — one image per student,
  // through the same rows — so it reads back through the same panel.
  // 圖上點選 hands back coordinates rather than answers, so it reads nothing
  // like the other panels and gets its own.
  if (question.type === 'board') return <BoardResults key={question.id} {...props} question={question} />

  if (question.type === 'hotspot') return <HotspotResults key={question.id} {...props} question={question} />

  if (question.type === 'file_upload' || question.type === 'drawing') {
    return (
      <>
        <section className="panel result-panel upload-results-panel">
          <div className="panel-heading">
            <h2><FileArrowUp size={20} />{question.type === 'drawing' && (!question.title || drawingDefaultTitles.has(question.title)) ? t('typeDrawing') : question.title}</h2>
            <QuestionStatusActions {...props} question={question} />
          </div>
          {question.prompt_text && <p className="detected-question">{activityNotice(question.prompt_text, locale)}</p>}
          <UploadResults
            anonymousEnabled={anonymousEnabled}
            fileBusyId={props.fileBusyId}
            fileResponses={props.fileResponses}
            question={question}
            onAnalyzeFile={props.onAnalyzeFile}
            onGradePending={props.onGradePending}
            gradeProgress={props.gradeProgress}
          />
        </section>
        <AiAnalysisPanel {...props} />
      </>
    )
  }

  if (question.type === 'pronunciation' || question.type === 'oral_response') {
    return (
      <section className="panel result-panel audio-results-panel">
        <div className="panel-heading">
          <h2><Waveform size={20} />{question.title}</h2>
          <QuestionStatusActions {...props} question={question} />
        </div>
        {question.prompt_text && <p className="detected-question">{activityNotice(question.prompt_text, locale)}</p>}
        {props.showRecordingClock && <PresenterQuestionClock question={question} compact />}
        <p className="muted">{t('recordedPeople', { n: answers.length })}</p>
        {audioResponses.length ? (
          <div className="audio-result-list">
            {audioResponses.map((response, index) => {
              const result = response.analysis_json
              return (
                <article className="audio-result-item" key={response.id}>
                  <div className="audio-result-heading">
                    <strong>{anonymousEnabled ? t('anonymousAnswer', { n: index + 1 }) : response.participant_name}</strong>
                    {typeof response.score === 'number' && <span className="audio-result-score">{result?.text_type && `${classroomMessage(locale, 'oralClassroomScore')} · `}{t('points', { n: response.score })}</span>}
                  </div>
                  <RecordingComparison response={response} locale={locale} />
                  <RecordingPlayer recording={response} locale={locale} />
                  {question.audio_ai_grading === false && props.onScoreRecording && <ManualRecordingScore response={response} locale={locale} onSave={props.onScoreRecording} />}
                  {question.audio_ai_grading === false ? null : response.analysis_status === 'success' && result ? (
                    <>
                      <p className="audio-feedback-summary">{result.summary}</p>
                      {result.text_type ? <OralTaskFeedback analysis={result} locale={locale} /> : (
                        <div className="audio-analysis-grid">
                          <div><strong>{t('audioRelevance')}</strong><p>{result.relevance}</p></div>
                          <div><strong>{t('audioClarity')}</strong><p>{result.clarity}</p></div>
                          <div><strong>{t('audioCompleteness')}</strong><p>{result.completeness}</p></div>
                        </div>
                      )}
                      <PronunciationFeedback analysis={result} locale={locale} />
                      <div className="audio-feedback-section"><strong>{t('audioStrengths')}</strong><ul>{result.strengths.map((item) => <li key={item}>{item}</li>)}</ul></div>
                      <div className="audio-feedback-section"><strong>{t('audioImprovements')}</strong><ul>{result.improvements.map((item) => <li key={item}>{item}</li>)}</ul></div>
                      <details><summary>{t('seeTranscript')}</summary><p>{result.transcript || t('noSpeechFound')}</p></details>
                    </>
                  ) : response.analysis_status === 'failed' ? (
                    <p className="error">{t('audioMarkFailed')}</p>
                  ) : (
                    <p className="muted">{t('audioMarking')}</p>
                  )}
                </article>
              )
            })}
          </div>
        ) : (
          <p className="muted">{t('noRecordings')}</p>
        )}
      </section>
    )
  }

  const counts = countByAnswer(answers, t('blankAnswer'))
  const correctness = correctnessStats(question, answers)
  const correctAnswers = question.correct_answers?.length
    ? question.correct_answers
    : question.correct_answer
      ? [question.correct_answer]
      : []

  return (
    <>
      <section className="panel result-panel">
        <div className="panel-heading">
          <h2>{question.title}</h2>
          <QuestionStatusActions {...props} question={question} />
        </div>
        {(analysis?.question_understanding.detected_question || question.prompt_text) && (
          <p className="detected-question">{analysis?.question_understanding.detected_question || question.prompt_text}</p>
        )}
        <p className="muted">{t('answeredPeople', { n: answers.length })}</p>
        <div className="option-results">
          {question.options.map((option) => {
            const count = counts[option] || 0
            const rate = answers.length ? Math.round((count / answers.length) * 100) : 0
            const canSetCorrectAnswer = question.status !== 'active'
              && (question.type === 'multiple_choice' || question.type === 'true_false')

            return (
              <div className="bar-row" key={option}>
                <button
                  className={correctAnswers.includes(option) ? 'correct-option' : 'ghost-button'}
                  disabled={!canSetCorrectAnswer}
                  type="button"
                  onClick={() => onSetCorrectAnswer(option)}
                >
                  {option}
                </button>
                <div className="bar-track">
                  <div className="bar-fill" style={{ width: `${rate}%` }} />
                </div>
                <span>{count} / {rate}%</span>
              </div>
            )
          })}
        </div>
        {correctness ? (
          <div className="correctness">
            <strong>{t('correctRate', { rate: correctness.correctRate })}</strong>
            <span>{t('incorrectRate', { rate: correctness.incorrectRate })}</span>
          </div>
        ) : (
          <p className="muted">
            {question.type === 'poll'
              ? t('pollNeedsNoAnswer')
              : question.status === 'active'
                ? t('answerAfterStop')
                : question.allow_multiple
                  ? t('pickMultipleCorrect')
                  : t('pickCorrect')}
          </p>
        )}
      </section>
      <AiAnalysisPanel {...props} />
    </>
  )
}
