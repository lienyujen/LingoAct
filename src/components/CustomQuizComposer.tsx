import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, CircleNotch, MonitorArrowUp, Sparkle, X } from '@phosphor-icons/react'
import { isAnalyzableFile, quizSettingsFrom, type CustomQuizSettings } from '../lib/customQuiz'
import { groupText } from '../lib/groupText'
import { quizComposerText } from '../lib/quizComposerText'
import { uiText } from '../lib/uiText'
import { handoffText } from '../lib/handoffText'
import { usePresenterLocale, usePresenterText } from '../lib/presenterI18n'
import { CustomQuizFields } from './CustomQuizFields'
import { GroupDispatchPicker, type GroupDispatchRoster } from './GroupDispatchPicker'
import { OriginalExamMaterial } from './OriginalExamMaterial'
import { originalExamNeedsAnswer, validateQuizPreview, type QuizPreview, type QuizPreviewItem } from '../../supabase/functions/_shared/quiz-preview'
import type { QuizRequestedType, SharedFile } from '../types'
import { originalExamPoints, type OriginalExam } from '../../supabase/functions/_shared/original-exam'
import type { OriginalExamPreview } from '../lib/originalExamPdf'
import { dispatchLevelCode, resolveLevel } from '../../supabase/functions/_shared/proficiency'

type Source = 'screen' | 'text' | 'file'
type Props = {
  capturedImage: string | null
  captureError: string
  captureSelecting: boolean
  initialTargets?: string[]
  files: SharedFile[]
  initialFileId?: string
  initialSettings?: CustomQuizSettings | null
  levelFramework: string | null
  levelCode: string | null
  roster: GroupDispatchRoster
  canCapture: boolean
  onCapture: () => void
  onClose: () => void
  onUpload: (file: File) => Promise<SharedFile>
  onLoadExam: (fileId: string) => Promise<ArrayBuffer>
  onSuggestExamAnswers: (exam: OriginalExamPreview) => Promise<QuizPreview>
  onPreview: (input: CustomQuizSettings & { sharedFileId?: string; sourceImage?: string; quizSourceText?: string }) => Promise<QuizPreview>
  onPublish: (draft: QuizPreview, answerSeconds: number | null, targets?: string[], material?: QuizPublishMaterial) => Promise<void>
}

export type QuizPublishMaterial = { quizSourceText: string } | { sourceImage: string } | { originalExam: OriginalExam; collectOnly: boolean }

export function CustomQuizComposer({ capturedImage, captureError, captureSelecting, initialTargets, files, initialFileId, initialSettings, levelFramework, levelCode, roster, canCapture, onCapture, onClose, onUpload, onLoadExam, onSuggestExamAnswers, onPreview, onPublish }: Props) {
  const t = usePresenterText()
  const locale = usePresenterLocale()
  const h = (key: Parameters<typeof quizComposerText>[1]) => quizComposerText(locale, key)
  const [source, setSource] = useState<Source>(initialFileId ? 'file' : capturedImage || canCapture ? 'screen' : 'text')
  const [fileId, setFileId] = useState(initialFileId || '')
  const [uploadedFile, setUploadedFile] = useState<SharedFile | null>(null)
  const [answerFile, setAnswerFile] = useState<File | null>(null)
  const [text, setText] = useState('')
  const [mode, setMode] = useState<NonNullable<CustomQuizSettings['sourceMode']>>(initialSettings?.sourceMode || 'generate')
  const [direction, setDirection] = useState(initialSettings?.direction || '')
  const [count, setCount] = useState(initialSettings?.requestedCount == null ? 'auto' : String(initialSettings.requestedCount))
  const [quizType, setQuizType] = useState<QuizRequestedType>(initialSettings?.requestedType || 'random')
  const [coaching, setCoaching] = useState(initialSettings?.coaching === true)
  const [answerSeconds, setAnswerSeconds] = useState<number | null>(initialSettings?.answerSeconds ?? null)
  const [targets, setTargets] = useState(initialTargets)
  const [draft, setDraft] = useState<QuizPreview | null>(null)
  const [originalExam, setOriginalExam] = useState<OriginalExamPreview | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const [uploadError, setUploadError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [work, setWork] = useState<'preview' | 'publish' | null>(null)
  const busy = work !== null
  const inFlight = useRef(false)
  const reviewHeading = useRef<HTMLHeadingElement>(null)
  const scrollBody = useRef<HTMLDivElement>(null)
  const reviewing = Boolean(draft)
  const eligibleFiles = [...files, ...(uploadedFile && !files.some(file => file.id === uploadedFile.id) ? [uploadedFile] : [])]
    .filter(file => isAnalyzableFile(file.mime_type, file.name))
  const documentMode = source === 'file' ? mode : 'generate'
  const appliedLevel = resolveLevel(levelFramework, dispatchLevelCode(levelFramework, levelCode, direction))
  const isPdf = eligibleFiles.some(file => file.id === fileId && (file.mime_type === 'application/pdf' || /\.pdf$/i.test(file.name)))
  const materialReady = source === 'screen' ? !!capturedImage : source === 'text' ? !!text.trim() : !uploading && eligibleFiles.some(file => file.id === fileId)
  const usingOriginal = documentMode === 'exam'
  const needsReview = !usingOriginal && draft?.items.some(item => item.checkKey || item.checkPoints)
  const validDraft = draft && validateQuizPreview({ ...draft, items: draft.items.map(item => ({
    ...item, accepted_answers: item.accepted_answers.map(value => value.trim()).filter(Boolean),
  })) }, !!originalExam)
  const collectOnly = !!originalExam && !!validDraft?.items.some(originalExamNeedsAnswer)

  useEffect(() => {
    scrollBody.current?.scrollTo({ top: 0 })
  }, [source, reviewing])

  useEffect(() => {
    if (!captureSelecting) reviewHeading.current?.focus({ preventScroll: true })
  }, [captureSelecting])

  async function uploadFile(file: File) {
    if (uploading) return
    setUploadError('')
    if (!isAnalyzableFile(file.type, file.name)) {
      setUploadError(h('quizUnsupportedFile'))
      return
    }
    setUploading(true)
    try {
      const uploaded = await onUpload(file)
      setUploadedFile(uploaded)
      setFileId(uploaded.id)
      setAnswerFile(null)
    } catch (caught) {
      setUploadError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setUploading(false)
    }
  }

  async function run(kind: 'preview' | 'publish', action: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setWork(kind)
    setError('')
    try {
      await action()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      scrollBody.current?.scrollTo({ top: 0 })
    } finally {
      inFlight.current = false
      setWork(null)
    }
  }

  async function preview() {
    if (!materialReady || draft) return
    if (usingOriginal && isPdf) {
      const { readOriginalExamPdf } = await import('../lib/originalExamPdf')
      const [pdf, answers] = await Promise.all([onLoadExam(fileId), answerFile?.arrayBuffer()])
      const exam = await readOriginalExamPdf(pdf, fileId, answers, locale)
      const completedDraft = exam.draft.items.some(originalExamNeedsAnswer) ? await onSuggestExamAnswers(exam) : exam.draft
      setOriginalExam(exam)
      setDraft(completedDraft)
      setAnswerSeconds(exam.answerSeconds)
      setConfirmed(false)
      requestAnimationFrame(() => reviewHeading.current?.focus({ preventScroll: true }))
      return
    }
    setOriginalExam(null)
    const settings = quizSettingsFrom(count, documentMode === 'generate' ? quizType : 'random', direction, coaching)
    const material = source === 'file' ? { sharedFileId: fileId }
      : source === 'screen' ? { sourceImage: capturedImage || undefined } : { quizSourceText: text.trim() }
    const result = await onPreview({ ...settings, ...material, sourceMode: documentMode,
      ...(documentMode !== 'generate' && { requestedCount: null, coaching: false }) })
    setConfirmed(false)
    setDraft(usingOriginal ? { ...result, items: result.items.map((item, index) => ({
      ...item, points: originalExamPoints(index, result.items.length), checkPoints: false,
    })) } : result)
    requestAnimationFrame(() => reviewHeading.current?.focus({ preventScroll: true }))
  }

  function editItem(index: number, changes: Partial<QuizPreviewItem>) {
    setDraft(current => current ? { ...current, items: current.items.map((item, at) => at === index ? { ...item, ...changes } : item) } : current)
  }

  return createPortal(
    <div className="modal-backdrop quiz-composer-backdrop" hidden={captureSelecting}>
      <form className="modal quiz-composer" role="dialog" aria-modal="true" aria-labelledby="quiz-composer-title" onKeyDown={event => {
        if (event.key === 'Escape' && work !== 'publish') {
          event.stopPropagation()
          onClose()
        }
      }} onSubmit={event => {
        event.preventDefault()
        if (!draft) void run('preview', preview)
        else if (validDraft && targets?.length !== 0 && (!needsReview || confirmed)) {
          const material = originalExam ? { originalExam: originalExam.layout, collectOnly }
            : source === 'text' ? { quizSourceText: text }
            : source === 'screen' && capturedImage ? { sourceImage: capturedImage } : undefined
          void run('publish', () => onPublish(validDraft, answerSeconds, targets, material))
        }
      }}>
        <header className="quiz-composer-header">
          <div className="modal-heading">
            <h2 id="quiz-composer-title" ref={reviewHeading} tabIndex={-1}>{draft ? h('quizPreview') : t('typeCustomQuiz')}</h2>
            <button type="button" className="ghost-button icon-button" disabled={work === 'publish'} onClick={onClose} aria-label={t('close')}><X size={18} /></button>
          </div>
          {!draft && <div className="quiz-composer-sources" role="group" aria-label={h('quizMaterial')}>
            {canCapture && <button className="ghost-button" type="button" disabled={busy} aria-pressed={source === 'screen'} onClick={() => { setSource('screen'); setError('') }}>{h('quizFromScreen')}</button>}
            <button className="ghost-button" type="button" disabled={busy} aria-pressed={source === 'text'} onClick={() => { setSource('text'); setError('') }}>{h('quizFromText')}</button>
            <button className="ghost-button" type="button" disabled={busy} aria-pressed={source === 'file'} onClick={() => { setSource('file'); setError('') }}>{h('quizFromFile')}</button>
          </div>}
        </header>
        <div className="quiz-composer-body" ref={scrollBody}>
          {error && <p className="error" role="alert">{error}</p>}
          {!draft ? <fieldset className="quiz-composer-fields" disabled={busy}>
            {source === 'screen' && <>
              <button className="ghost-button" type="button" onClick={onCapture}><MonitorArrowUp size={18} />{t('captureQuestion')}</button>
              {captureError && <p className="error" role="alert">{captureError}</p>}
              {capturedImage && <img className="quiz-composer-capture" alt={h('quizFromScreen')} src={capturedImage} />}
            </>}
            {source === 'text' && <label>{h('quizMaterial')}<textarea required rows={6} maxLength={20000} value={text} onChange={event => setText(event.target.value)} /></label>}
            {source === 'file' && <>
              <label>{h('quizUploadExam')}<input type="file" disabled={uploading} accept=".pdf,.txt,.md,.csv,.png,.jpg,.jpeg,.webp,.heic,.heif" onChange={event => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void uploadFile(file)
              }} /></label>
              {uploading && <p className="muted" role="status">{t('uploadingNow')}</p>}
              {uploadError && <p className="error" role="alert">{uploadError}</p>}
              {eligibleFiles.length > 0 && <label>{h('quizExistingFile')}
                <select value={fileId} disabled={uploading} onChange={event => { setFileId(event.target.value); setAnswerFile(null) }}>
                  <option value="">—</option>
                  {eligibleFiles.map(file => <option key={file.id} value={file.id}>{file.name}</option>)}
                </select>
              </label>}
              <label>{h('quizSourceMode')}<select value={mode} onChange={event => setMode(event.target.value as typeof mode)}>
                <option value="exam">{h('quizOriginal')}</option>
                <option value="generate">{h('quizByLevel')}</option>
                <option value="survey">{h('quizOriginalSurvey')}</option>
              </select></label>
              {usingOriginal && isPdf && <label>{h('quizExamSeparateAnswers')}
                <input key={fileId} type="file" accept="application/pdf,.pdf" onChange={event => setAnswerFile(event.target.files?.[0] || null)} />
                {answerFile && <small>{answerFile.name}</small>}
              </label>}
            </>}
            {documentMode === 'generate' && <>
              <p className="muted">{h('quizLevelNote')}</p>
              {appliedLevel && <p className="muted" data-quiz-level>{h('quizAppliedLevel')} · {uiText(appliedLevel.level.label)}</p>}
              <CustomQuizFields count={count} quizType={quizType} direction={direction} coaching={coaching} directionRequired={false}
                onCountChange={setCount} onTypeChange={setQuizType} onDirectionChange={setDirection} onCoachingChange={setCoaching} />
            </>}
            {documentMode === 'survey' && <label>{h('quizSurveyDirection')}<textarea rows={3} maxLength={2000} value={direction} onChange={event => setDirection(event.target.value)} /></label>}
          </fieldset> : <fieldset className="quiz-composer-fields" disabled={busy}>
            <label>{h('quizTitle')}<input value={draft.title} required maxLength={200} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
            {source === 'text' && <div className="quiz-composer-source-text">{text}</div>}
            {source === 'screen' && capturedImage && <img className="quiz-composer-capture" alt={h('quizFromScreen')} src={capturedImage} />}
            {originalExam && <div className="original-exam-preview">
              {collectOnly && <p role="status">{h('quizExamCollectNote')}</p>}
              <p>{h('quizExamPreview')}</p>
              {originalExam.excludedPages.length > 0 && <p className="muted">{h('quizExamExcluded')} {originalExam.excludedPages.join('、')}</p>}
              <details><summary>{h('quizExamShowPages')}</summary>
                {originalExam.layout.pages.map(page => <img key={page.number} src={page.image} alt={`${h('quizExamPage')} ${page.number}`} />)}
              </details>
            </div>}
            <ol className="quiz-composer-items">
              {draft.items.map((item, index) => <li key={index} className="presenter-quiz-review-item">
                {originalExam && <OriginalExamMaterial exam={originalExam.layout} index={index} imageLabel={h('quizExamPage')} />}
                <div className="presenter-quiz-question-heading">
                  <span>{originalExam?.layout.items[index]?.number || index + 1}</span>
                  <strong>{originalExam?.layout.items[index]?.originalNumber && `(${h('quizExamOriginalNumber')} ${originalExam.layout.items[index].originalNumber}) `}{item.prompt_text}</strong>
                  {draft.surveyDescription === null && <small>{t('points', { n: item.points })}</small>}
                </div>
                {item.pair_prompts.length > 0 && <ul>{item.pair_prompts.map((value, at) => <li key={at}>{value}</li>)}</ul>}
                {item.survey_details?.matrix_rows.length ? <ul>{item.survey_details.matrix_rows.map((value, at) => <li key={at}>{value}</li>)}</ul> : null}
                {item.options.length > 0 && <ol className={originalExam ? 'original-exam-source-options' : undefined}>{item.options.map((value, at) => <li key={at}>{value}</li>)}</ol>}
                {draft.surveyDescription === null && <details open={!usingOriginal || item.checkKey || item.aiAnswered}>
                  <summary>{h('quizExamAnswerDetails')}</summary>
                  {item.aiAnswered && <small className="muted">{h('quizExamAiAnswer')}</small>}
                  {item.checkKey && <small className="muted">{h(originalExam ? 'quizExamUnresolved' : 'quizCheckKey')}</small>}
                  {item.checkPoints && <small className="muted">{h('quizCheckPoints')}</small>}
                  <label>{h('quizKey')}<textarea rows={Math.min(4, Math.max(1, item.accepted_answers.length))}
                    value={item.accepted_answers.join('\n')}
                    onChange={event => editItem(index, { accepted_answers: event.target.value.split('\n') })} /></label>
                  {(item.type === 'short_answer' || item.aiAnswered) && <label>{h('quizRubric')}<textarea rows={2} maxLength={4000} value={item.rubric}
                    onChange={event => editItem(index, { rubric: event.target.value })} /></label>}
                  {!usingOriginal && <label>{h('quizPoints')}<input type="number" min="0.01" max="100000" step="0.01" required
                    value={item.points || ''} onChange={event => editItem(index, { points: Number(event.target.value) })} /></label>}
                </details>}
              </li>)}
            </ol>
            {needsReview && <label className="multi-select-setting"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />{h('quizConfirmReview')}</label>}
            {originalExam ? <label>{h('quizExamTime')}<input type="number" min="1" max="180" value={answerSeconds == null ? '' : answerSeconds / 60}
              onChange={event => setAnswerSeconds(event.target.value ? Number(event.target.value) * 60 : null)} /></label> : <label>{handoffText(locale, 'timeLimit')}<select value={answerSeconds ?? ''} onChange={event => setAnswerSeconds(event.target.value ? Number(event.target.value) : null)}>
              <option value="">{handoffText(locale, 'untimed')}</option>
              {[30, 60, 90, 120, 180, 300, 600].map(seconds => <option key={seconds} value={seconds}>{seconds} s</option>)}
            </select></label>}
            {initialTargets && targets === initialTargets && <p className="muted">{groupText(locale, '派送預覽 · {n} 人（含離線）', { n: initialTargets.length })}</p>}
            <GroupDispatchPicker roster={roster} onChange={setTargets} />
            {!validDraft && <p className="muted" role="status">{h('quizInvalidDraft')}</p>}
          </fieldset>}
        </div>
        <div className="modal-actions">
          {draft && <button type="button" className="ghost-button" disabled={busy} onClick={() => { setDraft(null); setOriginalExam(null); setError('') }}><ArrowLeft size={16} />{h('quizBackToSource')}</button>}
          <button type="submit" disabled={busy || (draft ? !validDraft || targets?.length === 0 || Boolean(needsReview && !confirmed) : !materialReady)}>
            {busy ? <CircleNotch className="spin" size={17} /> : <Sparkle size={17} />}
            {draft ? h(collectOnly ? 'quizExamCollect' : 'quizPublish') : h('quizMakePreview')}
          </button>
        </div>
      </form>
    </div>, document.body)
}
