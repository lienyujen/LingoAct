import { handoffText } from '../lib/handoffText'
import { MAX_RECORDING_SECONDS } from '../../supabase/functions/_shared/recording-limits'
import { OriginalPromptOption } from './OriginalPromptOption'
import type { Question } from '../types'
import { uiText } from '../lib/uiText'
import { pictureStudentPrompt } from '../lib/pictureStudentPrompt'
import { useEffect, useId, useState } from 'react'
import { ArrowsClockwise, CardsThree, Crop, Image as ImageIcon, Microphone, PaperPlaneTilt, PencilSimpleLine, Sparkle, X } from '@phosphor-icons/react'
import { TimingRow } from './TimingRow'
import { dispatchPictureWriting, describePicture, generatePicture } from '../lib/picture'
import type { GeneratedPicture, PictureStoryboard } from '../lib/picture'
import { presenterLookup, usePresenterLocale, usePresenterText } from '../lib/presenterI18n'
import type { QuestionDraft } from './QuestionEditor'

type Props = {
  open: boolean
  initialMode?: Mode
  initialDirection?: string
  initialAiGrading?: boolean
  initialPrepareSeconds?: number | null
  initialAnswerSeconds?: number | null
  sessionId: string
  presenterToken: string
  teachingLanguage: string | null
  // A picture the teacher grabbed off their own screen — a textbook page, a
  // photograph in a slide. Read by the AI rather than drawn by it, so it comes
  // with prompts but no storyboard.
  // Kept mounted but out of sight while the drag-select capture is running.
  suspended?: boolean
  capturedScreen?: File | null
  onCapturedScreenRead?: () => void
  // The desktop app's drag-select capture, absent in the browser.
  onCaptureScreen?: () => void
  onClose: () => void
  onDispatched: (question?: Question) => void
  onDispatch: (file: File, draft: QuestionDraft) => Promise<void>
}

// What to do with the picture. 口說 and 打字 send it whole as an ordinary
// question that happens to carry an image; 排序寫作 cuts it into four panels
// and lets every learner choose an order and write a story beneath them.
type Mode = 'written' | 'spoken' | 'ordering'

const ANSWER_PRESETS: Array<number | null> = [null, 60, 120, 180]
const PREPARE_PRESETS: Array<number | null> = [null, 10, 20, 30]

function promptFor(mode: Mode, storyboard: PictureStoryboard) {
  if (mode === 'spoken') return storyboard.spokenPrompt
  if (mode === 'written') return storyboard.writtenPrompt
  // Only a drawn picture comes with an ordering prompt, because only a drawn
  // one was composed as four panels. A teacher who brings their own four-panel
  // picture gets the writing prompt to edit rather than an empty box.
  return storyboard.orderPrompt || storyboard.writtenPrompt
}

export function PictureStudioModal({
  open,
  initialMode = 'spoken',
  initialDirection = '',
  initialAiGrading = false,
  initialPrepareSeconds = null,
  initialAnswerSeconds = null,
  sessionId,
  presenterToken,
  teachingLanguage,
  suspended = false,
  capturedScreen,
  onCapturedScreenRead,
  onCaptureScreen,
  onClose,
  onDispatched,
  onDispatch,
}: Props) {
  const t = usePresenterText()
  const locale = usePresenterLocale()
  const topicId = useId()
  const [direction, setDirection] = useState('')
  const [picture, setPicture] = useState<GeneratedPicture | null>(null)
  const [mode, setMode] = useState<Mode>('spoken')
  const [promptText, setPromptText] = useState('')
  const [useOriginalPrompt, setUseOriginalPrompt] = useState(false)
  // The teacher may have rewritten the instruction; flipping between speaking
  // and writing should not silently throw that away.
  const [promptTouched, setPromptTouched] = useState(false)
  const [audioAiGrading, setAudioAiGrading] = useState(true)
  const [prepareSeconds, setPrepareSeconds] = useState<number | null>(null)
  const [answerSeconds, setAnswerSeconds] = useState<number | null>(null)
  const selectedAnswerSeconds = mode === 'written' && answerSeconds === MAX_RECORDING_SECONDS ? 180 : answerSeconds
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  // A captured picture is one image, so there are no four panels to cut apart:
  // 排順序 needs the 2x2 grid the drawing prompt produces.
  const [drawn, setDrawn] = useState(true)
  const [caution, setCaution] = useState('')
  const [aiGrading, setAiGrading] = useState(false)

  useEffect(() => {
    if (!open) return
    setDirection(initialDirection)
    setPicture(null)
    setMode(initialMode)
    setPromptText('')
    setUseOriginalPrompt(false)
    setPromptTouched(false)
    setPrepareSeconds(initialPrepareSeconds)
    setAnswerSeconds(initialAnswerSeconds)
    setBusy('')
    setError('')
    setSent(false)
    setDrawn(true)
    setCaution('')
    setAiGrading(initialAiGrading)
  }, [initialAiGrading, initialAnswerSeconds, initialDirection, initialMode, initialPrepareSeconds, open])

  useEffect(() => {
    if (!picture || promptTouched) return
    setPromptText(promptFor(mode, picture.storyboard))
  }, [mode, picture, promptTouched])

  // readCapture is a hoisted function declaration, so it is in scope here even
  // though it is written below the early return.
  useEffect(() => {
    if (!capturedScreen) return
    onCapturedScreenRead?.()
    void readCapture(capturedScreen)
    // readCapture is redefined every render; the captured file is what changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capturedScreen])

  if (!open) return null

  async function readCapture(file: File) {
    setError('')
    setSent(false)
    setCaution('')
    setBusy(t('readingPicture'))
    try {
      const read = await describePicture({ sessionId, presenterToken, direction: direction.trim(), file }, t)
      setPicture(read)
      setDrawn(false)
      setCaution(read.caution)
      // The mode is the teacher's choice and stays theirs. This used to force
      // 排序 back to 口說 whenever the picture was brought rather than drawn,
      // which silently turned 排序寫作題 into 看圖說寫 — the teacher picked one
      // activity from the menu and the class was sent a different one, with
      // nothing said about it.
      setPromptTouched(false)
      setPromptText(promptFor(mode, read.storyboard))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('pictureReadFailed'))
    } finally {
      setBusy('')
    }
  }

  async function draw() {
    setError('')
    setSent(false)
    setCaution('')
    setBusy(t('drawing'))
    try {
      const made = await generatePicture({ sessionId, presenterToken, direction: direction.trim() }, t)
      setPicture(made)
      setDrawn(true)
      setPromptTouched(false)
      setPromptText(promptFor(mode, made.storyboard))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('generateFailed'))
    } finally {
      setBusy('')
    }
  }

  async function dispatch() {
    if (!picture) return
    setError('')
    setBusy(mode === 'ordering' ? t('cuttingPanels') : t('sending'))
    try {
      const adjustsPrompt = ['en', 'huayu', 'putonghua', 'ja'].includes(teachingLanguage || '')
      const studentText = teachingLanguage === 'en' ? presenterLookup('en') : t
      const labels = { words: studentText('pictureVocabulary'), pattern: studentText('picturePattern') }
      const dispatchPrompt = adjustsPrompt ? promptText.trim() : pictureStudentPrompt(promptText, picture.storyboard, labels)
      const promptSuffix = adjustsPrompt ? pictureStudentPrompt('', picture.storyboard, labels) : undefined
      if (mode === 'ordering') {
        const created = await dispatchPictureWriting({
          sessionId,
          presenterToken,
          file: picture.file,
          promptText: dispatchPrompt,
          promptSuffix,
          useOriginalPrompt,
          title: picture.storyboard.title,
          aiGrading,
        }, t)
        onDispatched(created)
        return
      }
      await onDispatch(picture.file, {
        type: mode === 'spoken' ? 'oral_response' : 'short_answer',
        options: [],
        allowMultiple: false,
        promptText: dispatchPrompt,
        promptSuffix,
        useOriginalPrompt,
        audioAiGrading: mode === 'spoken' ? audioAiGrading : undefined,
        prepareSeconds: mode === 'spoken' ? prepareSeconds : null,
        answerSeconds: selectedAnswerSeconds,
      })
      onDispatched()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('sendFailed'))
    } finally {
      setBusy('')
    }
  }

  const storyboard = picture?.storyboard

  return (
    <div
      className="modal-backdrop picture-studio-backdrop"
      role="presentation"
      style={suspended ? { display: 'none' } : undefined}
    >
      <div className="picture-studio">
        <header className="ps-head">
          <span className="ps-mark"><ImageIcon size={19} /></span>
          <h2>{t('pictureTalk')}</h2>
          <span className="ps-spacer" />
          {sent && <span className="ps-sent">{t('sent')}</span>}
          <button className="ps-close" type="button" aria-label={t('close')} onClick={onClose}>
            <X size={17} />
          </button>
        </header>

        <div className="ps-body">
          <div className="ps-topic">
            <label htmlFor={topicId}>{t('pictureTopicLabel')}</label>
            <textarea
              id={topicId}
              rows={2}
              maxLength={200}
              placeholder={t('pictureTopicPlaceholder')}
              value={direction}
              onChange={(event) => setDirection(event.target.value)}
            />
          </div>
          <div className="ps-actions">
            <button className="ps-draw" disabled={Boolean(busy)} type="button" onClick={() => void draw()}>
              {picture && drawn ? <ArrowsClockwise size={17} /> : <Sparkle size={17} />}
              {busy || (picture && drawn ? t('anotherPicture') : t('generatePicture'))}
            </button>
            {/* Two ways to get a picture, side by side: let the AI draw one, or
                grab what is already on the screen. */}
            {onCaptureScreen && (
              <button className="ps-capture" disabled={Boolean(busy)} type="button" onClick={onCaptureScreen}>
                <Crop size={17} />{t('captureFromScreen')}
              </button>
            )}
          </div>
          <p className="ps-note">{onCaptureScreen ? t('pictureHintBoth') : t('pictureHint')}</p>
          {caution && <p className="ps-note is-caution">{caution}</p>}

          {storyboard && picture && (
            <div className={drawn ? 'ps-result' : 'ps-result is-captured'}>
              <img alt={t('picturePreviewAlt')} className="ps-preview" src={picture.previewUrl} />
              <div className="ps-plan">
                <h3>{storyboard.title}</h3>
                {storyboard.targetWords.length > 0 && (
                  <p className="ps-words">
                    {storyboard.targetWords.map((word) => <span key={word}>{word}</span>)}
                  </p>
                )}
                {storyboard.pattern && <p className="ps-pattern">{storyboard.pattern}</p>}
                {storyboard.panels.length > 0 && (
                  <ol className="ps-panels">
                    {storyboard.panels.map((panel, index) => <li key={index}>{panel}</li>)}
                  </ol>
                )}
                <p className="ps-plan-note">{t('planPrivate')}</p>
              </div>
            </div>
          )}

          {picture && (
            <>
              <div className="ps-modes" role="tablist">
                <button
                  aria-selected={mode === 'spoken'}
                  className={mode === 'spoken' ? 'is-on' : ''}
                  role="tab"
                  type="button"
                  onClick={() => setMode('spoken')}
                >
                  <Microphone size={16} />{t('modeSpoken')}
                </button>
                <button
                  aria-selected={mode === 'written'}
                  className={mode === 'written' ? 'is-on' : ''}
                  role="tab"
                  type="button"
                  onClick={() => setMode('written')}
                >
                  <PencilSimpleLine size={16} />{t('modeWritten')}
                </button>
                {/* Offered for a brought picture too. The panels are cut by
                    geometry, not by anything the drawing knows, so a teacher's
                    own four-panel picture from a textbook works exactly as a
                    drawn one does — and withholding the tab was how choosing
                    排序寫作題 quietly produced 看圖寫作 instead. */}
                <button
                  aria-selected={mode === 'ordering'}
                  className={mode === 'ordering' ? 'is-on' : ''}
                  role="tab"
                  type="button"
                  onClick={() => setMode('ordering')}
                >
                  <CardsThree size={16} />{t('modeOrdering')}
                </button>
              </div>

              {mode === 'ordering' && (
                <>
                  <p className="ps-note">{t('pictureOrderingHint')}</p>
                  <label className="ps-ai-grading">
                    <input checked={aiGrading} type="checkbox" onChange={(event) => setAiGrading(event.target.checked)} />
                    <span><strong>{t('pictureAiGrading')}</strong><small>{t(aiGrading ? 'pictureAiGradingOn' : 'pictureAiGradingOff')}</small></span>
                  </label>
                </>
              )}

              <label className="ps-prompt">
                {t('questionLabel')}
                <textarea
                  maxLength={300}
                  rows={2}
                  value={promptText}
                  onChange={(event) => { setPromptTouched(true); setPromptText(event.target.value) }}
                />
              </label>

              {/* An ordering quiz is answered through the attempt flow, which
                  has no clock of its own to set here. */}
              <div className="ps-timing" hidden={mode === 'ordering'}>
                {mode === 'spoken' && <label className="multi-select-setting"><input type="checkbox" checked={audioAiGrading} onChange={event => setAudioAiGrading(event.target.checked)} />{handoffText(locale, 'autoAudio')}</label>}
                {mode === 'spoken' && (
                  <TimingRow
                    label={t('prepareTime')}
                    offLabel={t('noPrepare')}
                    presets={PREPARE_PRESETS}
                    value={prepareSeconds}
                    onChange={setPrepareSeconds}
                  />
                )}
                <TimingRow
                  label={t('answerTime')}
                  offLabel={t('noTimeLimit')}
                  presets={mode === 'spoken' ? [...ANSWER_PRESETS, MAX_RECORDING_SECONDS] : ANSWER_PRESETS}
                  value={selectedAnswerSeconds}
                  onChange={setAnswerSeconds}
                />
              </div>
            </>
          )}

          {picture && <OriginalPromptOption checked={useOriginalPrompt} error={error} onChange={setUseOriginalPrompt} />}
          {error && <p className="ps-error">{uiText(error)}</p>}
        </div>

        <footer className="ps-foot">
          <button className="ps-secondary" type="button" onClick={onClose}>{t('close')}</button>
          <button className="ps-primary" disabled={!picture || Boolean(busy)} type="button" onClick={() => void dispatch()}>
            <PaperPlaneTilt size={17} />{t('send')}
          </button>
        </footer>
      </div>
    </div>
  )
}
