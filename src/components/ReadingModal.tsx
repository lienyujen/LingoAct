import textbookSources from '../../data/guoyu/textbook-lesson-sources.json'
import { readingEvidenceSentences } from '../../supabase/functions/_shared/reading-evidence'
import { guoyuSchoolAnnotationScope } from '../../supabase/functions/_shared/guoyu-school-readings'
import { READ_WRITE_TITLE, readWriteStage } from '../../supabase/functions/_shared/guoyu-read-write'
import { GuoyuReadWriteEditor } from './GuoyuReadWriteEditor'
import { OriginalPromptOption } from './OriginalPromptOption'
import { readingEvidenceExamples, readingEvidenceText } from '../lib/readingEvidenceExamples'
import { reusableReadingWords } from '../lib/readingAnnotationReuse'
import { accentChoices, speechAccent } from '../lib/speechAccent'
import { uiText } from '../lib/uiText'
import { useEffect, useState } from 'react'
import { BookOpen, SpeakerHigh, X } from '@phosphor-icons/react'
import { requireSupabase } from '../lib/supabase'
import { annotateReading, applyReadingAnnotation } from '../lib/listening'
import type { AnnotationMode } from '../lib/listening'
import { edgeFunctionErrorMessage } from '../lib/edgeError'
import { usePresenterText } from '../lib/presenterI18n'
import type { ReadingPassage } from '../types'

type Props = {
  open: boolean
  sessionId: string
  presenterToken: string
  // The capture the teacher just took, when they came in that way. Uploaded on
  // dispatch rather than on open, so backing out of the panel costs nothing.
  capture?: File | null
  // The capture, when the teacher came here from 截圖派題 rather than by
  // pasting. Its text is read off the image by the same call that writes the
  // passage, so nothing is transcribed twice.
  screenshotId?: string | null
  // 注音 or 拼音, from the class settings. Which system a class reads in is a
  // property of the class, not of one activity, so it is not asked again here.
  annotation?: AnnotationMode
  teachingLanguage?: string
  framework?: string | null
  allowEvidence?: boolean
  levelCode?: string | null
  onClose: () => void
  onDispatched: (questionId: string, warning?: string) => void
}

type Accent = import('../lib/speechAccent').SpeechAccent

// What the teacher chose last time. A reading dispatch has seven switches on it
// and a teacher uses the same six of them every lesson; making them tick the
// same boxes each time is the cost of offering the choice at all. Kept on this
// computer beside the class lists, not in the session: it is how this teacher
// works, not a property of one afternoon.
//
// The source material is deliberately not remembered — that is the one thing
// that is different every time.
const SETTINGS_KEY = 'lingoact:reading-settings'

type Remembered = {
  stretch: number
  withQuiz: boolean
  quizCount: number
  focus: string[]
  withAudio: boolean
  accent: Accent
  useImage: boolean
  shareShot: boolean
  verbatim: boolean
}

function readSettings(): Partial<Remembered> {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY)
    return raw ? JSON.parse(raw) as Partial<Remembered> : {}
  } catch {
    return {}
  }
}

function writeSettings(settings: Remembered) {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    // Choosing again next time is a small price; failing to dispatch is not.
  }
}

// The four reading abilities, in the order they get harder.
const FOCUS = [
  ['retrieve', 'readingRetrieve'],
  ['understand', 'readingUnderstand'],
  ['infer', 'readingInfer'],
  ['evaluate', 'readingEvaluate'],
] as const

export function ReadingModal({ open, sessionId, presenterToken, screenshotId, capture, annotation = 'none', framework, levelCode, allowEvidence = false, teachingLanguage = 'zh-tw', onClose, onDispatched }: Props) {
  const t = usePresenterText()
  const [sourceText, setSourceText] = useState('')
  const [textbookLessonKey, setTextbookLessonKey] = useState('')
  const textbookOptions = allowEvidence && guoyuSchoolAnnotationScope(framework, levelCode)
    ? textbookSources.filter((item) => item.level === levelCode) : []
  const textbook = textbookOptions.find((item) => item.key === textbookLessonKey)
  const [direction, setDirection] = useState('')
  const [evidence, setEvidence] = useState(false)
  const [useOriginalPrompt, setUseOriginalPrompt] = useState(false)
  const [stretch, setStretch] = useState(0)
  const [withQuiz, setWithQuiz] = useState(true)
  const [quizCount, setQuizCount] = useState(5)
  // All four by default, which is what 綜合 means — and what the generator was
  // silently not doing when nothing said otherwise.
  const [focus, setFocus] = useState<string[]>(FOCUS.map(([key]) => key))
  const [withAudio, setWithAudio] = useState(false)
  // A photograph is usually worth showing the class; a page of text usually is
  // not, because the passage is the version they can read.
  const [shareShot, setShareShot] = useState(false)
  // On when there is a capture, because that is why they captured. Off means
  // the picture is for the class and the teacher's own text is the material.
  const [useImage, setUseImage] = useState(true)
  const [verbatim, setVerbatim] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [accent, setAccent] = useState<Accent>('standard_guoyu')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [readWrite, setReadWrite] = useState(false)
  const stage = allowEvidence && framework === 'guoyu108' ? readWriteStage(levelCode) : 0
  const [error, setError] = useState('')
  const [passage, setPassage] = useState<ReadingPassage | null>(null)

  useEffect(() => {
    if (!capture) { setPreviewUrl(null); return }
    const url = URL.createObjectURL(capture)
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [capture])

  useEffect(() => {
    if (!open) return
    const saved = readSettings()
    setSourceText('')
    setTextbookLessonKey('')
    setDirection('')
    setEvidence(false)
    setUseOriginalPrompt(false)
    setStretch(saved.stretch ?? 0)
    setWithQuiz(saved.withQuiz ?? true)
    setQuizCount(saved.quizCount ?? 5)
    setFocus(saved.focus?.length ? saved.focus : FOCUS.map(([key]) => key))
    setWithAudio(saved.withAudio ?? false)
    setAccent(speechAccent(framework === 'hsk' ? 'zh-cn' : teachingLanguage, saved.accent))
    setShareShot(saved.shareShot ?? false)
    setUseImage(saved.useImage ?? true)
    setVerbatim(saved.verbatim ?? false)
    setError('')
    setPassage(null)
  }, [open, framework, teachingLanguage])

  useEffect(() => {
    if (!open) setReadWrite(false)
  }, [open])

  if (!open) return null

  if (readWrite && capture && stage) return (
    <div className="modal-backdrop">
      <section className="modal reading-modal" role="dialog" aria-modal="true" aria-label={READ_WRITE_TITLE}>
        <header className="reading-modal-head">
          <h2>{READ_WRITE_TITLE}</h2>
          <button type="button" className="icon-button" aria-label={t('close')} onClick={onClose}><X size={18} /></button>
        </header>
        <button type="button" onClick={() => setReadWrite(false)}>返回閱讀派題</button>
        <GuoyuReadWriteEditor capture={capture} previewUrl={previewUrl} presenterToken={presenterToken}
          sessionId={sessionId} stage={stage} onDispatched={onDispatched} />
      </section>
    </div>
  )

  const readyForEvidence = !evidence || Boolean(direction.trim() && readingEvidenceSentences(sourceText).length)

  async function dispatch() {
    if (busy) return
    if (!readyForEvidence) {
      setError('請貼上原文並填寫題目。')
      return
    }
    if ((verbatim || textbook) && !sourceText.trim()) {
      setError(t('readingNeedsText'))
      return
    }
    if (!sourceText.trim() && !direction.trim() && !screenshotId && !capture) {
      setError(t('readingNeedsSomething'))
      return
    }
    setBusy(true)
    setError('')
    setStatus('')
    try {
      // The clip is made first when it was asked for, so the passage row can
      // point at it: the class gets the text and the voice together rather than
      // the text now and the voice a moment later.
      let clipId: string | null = null
      const supabase = requireSupabase()
      if (textbook && withAudio && !evidence) {
        setStatus(t('readingSpeaking'))
        const { data: audio, error: audioError } = await supabase.functions.invoke('synthesize-listening', {
          body: { sessionId, presenterToken, transcript: sourceText.trim(), kind: 'passage', textbookLessonKey: textbook.key },
        })
        if (audioError) throw new Error(await edgeFunctionErrorMessage(audioError, t('readingAudioFailed')))
        clipId = audio?.clip?.id || null
        if (!clipId) throw new Error(t('readingAudioFailed'))
      }

      // The capture goes to storage first and travels as an id, the same way
      // every other screenshot in the app does — a megabyte of base64 in the
      // request body is how you find the edge function's size limit.
      let shotId = screenshotId || null
      // The path travels with the id: the function needs it to confirm the
      // upload landed and to write the screenshots row the question points at.
      let shotPath: string | null = null
      if (capture && !shotId) {
        setStatus(t('readingUploading'))
        const { data: prepared, error: prepareError } = await supabase.functions.invoke('presenter-action', {
          body: { action: 'prepare_screenshot_upload', sessionId, presenterToken, fileName: capture.name },
        })
        if (prepareError) throw prepareError
        if (!prepared?.screenshotId || !prepared?.storagePath || !prepared?.uploadToken) {
          throw new Error(prepared?.message || t('readingFailed'))
        }
        const { error: uploadError } = await supabase.storage
          .from('lingoact-screenshots')
          .uploadToSignedUrl(prepared.storagePath, prepared.uploadToken, capture, {
            contentType: capture.type || 'image/png',
            upsert: false,
          })
        if (uploadError) throw uploadError
        shotId = prepared.screenshotId as string
        shotPath = prepared.storagePath as string
      }
      setStatus(t('readingWorking'))

      const { data, error: dispatchError } = await supabase.functions.invoke('presenter-action', {
        body: {
          action: 'dispatch_reading',
          sessionId,
          presenterToken,
          sourceText: sourceText.trim(),
          direction: evidence ? '' : direction.trim(),
          evidencePrompt: evidence ? direction.trim() : undefined,
          useOriginalPrompt: evidence && useOriginalPrompt,
          levelStretch: stretch,
          withQuiz: !evidence && withQuiz,
          quizCount,
          comprehension: focus,
          screenshotId: shotId,
          storagePath: shotPath,
          shareScreenshot: shareShot,
          useImage,
          verbatim,
          accent,
          clipId,
          ...(textbook ? { textbookLessonKey: textbook.key, withTextbookAudio: withAudio && !evidence } : {}),
        },
      })
      // The SDK's own message is the same sentence for every failure, with
      // the reason sitting unread on the response.
      if (dispatchError) throw new Error(await edgeFunctionErrorMessage(dispatchError, t('readingFailed')))
      if (data?.message && !data?.passage) throw new Error(data.message)
      const written = (data?.passage || null) as ReadingPassage | null
      setPassage(written)
      // Everything after this is about the passage that was just stored, so it
      // is addressed by the question it hangs off rather than by anything the
      // generator returned.
      const writtenQuestionId = written?.question_id || (data?.question as { id?: string } | undefined)?.id || ''
      if (written && !writtenQuestionId) throw new Error(t('readingFailed'))

      // The passage is out. What follows puts the audio and the readings on
      // top of it, and neither can take it back down — so a failure in one is
      // reported and the other is still attempted. They used to throw, which
      // meant a failed clip also cost the class their 注音.
      const warnings: string[] = []

      if (!textbook && !evidence && withAudio && written?.body) {
        // Read aloud after the fact rather than before: the passage the class
        // hears has to be the passage they were given, and until it is written
        // there is nothing to read.
        setStatus(t('readingSpeaking'))
        try {
          const { data: clip, error: clipError } = await supabase.functions.invoke('synthesize-listening', {
            body: {
              sessionId,
              presenterToken,
              transcript: written.body,
              kind: 'passage',
              language: teachingLanguage,
              accent,
            },
          })
          if (clipError) throw new Error(await edgeFunctionErrorMessage(clipError, t('readingAudioFailed')))
          clipId = clip?.clip?.id || null
          if (!clipId) throw new Error(clip?.message || t('readingAudioFailed'))

          const { error: attachError } = await supabase.functions.invoke('presenter-action', {
            body: { action: 'attach_reading_audio', sessionId, presenterToken, questionId: writtenQuestionId, clipId },
          })
          if (attachError) throw new Error(await edgeFunctionErrorMessage(attachError, t('readingAudioFailed')))
        } catch (caught) {
          warnings.push(caught instanceof Error && caught.message ? caught.message : t('readingAudioFailed'))
        }
      }

      const schoolScope = allowEvidence ? guoyuSchoolAnnotationScope(framework, levelCode) : null
      const annotationMode = schoolScope ? 'zhuyin' : annotation
      if (!textbook && written?.body && (annotationMode === 'zhuyin' || annotationMode === 'pinyin' || annotationMode === 'furigana')) {
        setStatus(t('readingAnnotating'))
        try {
          const marked = (annotationMode === 'furigana' && written.words?.length) || (annotationMode === 'pinyin' && reusableReadingWords(written.body, written.words))
            ? { annotationText: '', words: written.words }
            : await annotateReading({ sessionId, presenterToken, text: written.body, mode: annotationMode, accent, granularity: annotationMode === 'furigana' || annotationMode === 'pinyin' ? 'words' : undefined, schoolPassage: Boolean(schoolScope), vocabulary: schoolScope === 'vocabulary' ? written.vocabulary?.map(({ word }) => word) : undefined })
          await applyReadingAnnotation({
            sessionId,
            presenterToken,
            questionId: writtenQuestionId,
            mode: annotationMode,
            annotationText: marked.annotationText,
            annotationWords: marked.words,
          }, t)
        } catch (caught) {
          warnings.push(caught instanceof Error && caught.message ? t('readingAnnotateFailedWith', { message: caught.message }) : t('readingAnnotateFailed'))
        }
      }

      writeSettings({ stretch, withQuiz, quizCount, focus, withAudio, accent, useImage, shareShot, verbatim })
      onDispatched(writtenQuestionId, warnings.join(' '))
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : t('readingFailed'))
    } finally {
      setBusy(false)
      setStatus('')
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section aria-label={t('readingActivity')} aria-modal="true" className="modal reading-modal" role="dialog">
        <header className="reading-modal-head">
          <BookOpen size={20} />
          <h2>{t('readingActivity')}</h2>
          <button aria-label={t('close')} className="icon-button" title={t('close')} type="button" onClick={onClose}>
            <X size={18} />
          </button>
        </header>

        {capture && stage > 0 && <button type="button" onClick={() => setReadWrite(true)}>{READ_WRITE_TITLE}</button>}

        {/* The capture and the teacher's own words are both here, always.
            Which one the passage is written from is a tick, not a fork in the
            flow — a teacher who captured a page may still want to type the
            paragraph they actually care about. */}
        {(capture || screenshotId) && (
          <div className="reading-capture">
            {previewUrl && <img alt="" className="capture-preview" src={previewUrl} />}
            <label className="interaction-check reading-check">
              <input
                checked={useImage && !verbatim}
                disabled={verbatim}
                type="checkbox"
                onChange={(event) => setUseImage(event.target.checked)}
              />
              {t('readingUseImage')}
            </label>
            <small className="muted">{t('readingUseImageHint')}</small>
            <label className="interaction-check reading-check">
              <input checked={shareShot} type="checkbox" onChange={(event) => setShareShot(event.target.checked)} />
              {t('readingShareShot')}
            </label>
          </div>
        )}

        {textbookOptions.length > 0 && <div className="reading-field">
          <label className="reading-field">
            課本版本與課次
            <select value={textbook?.key ?? ''} disabled={busy} onChange={(event) => { setTextbookLessonKey(event.target.value); setError('') }}>
              <option value="">自備教材</option>
              {textbookOptions.map((item) => <option key={item.key} value={item.key}>
                {item.year} 學年度第 {item.semester} 學期 · {item.publisher} · {item.book} · {item.title}
              </option>)}
            </select>
          </label>
          {textbook && <div className="muted">
            <a href={textbook.source} target="_blank" rel="noreferrer">查本課{textbook.sourceKind}</a>
            <p>{textbook.reviewed ? '請貼上本課校訂底本。' : '底本、注音與真人朗讀待校，完成後開放派送。'}</p>
          </div>}
        </div>}

        <label className="reading-field reading-field-major">
          {t('readingSource')}
          <textarea
            autoFocus={!capture}
            placeholder={t('readingSourcePlaceholder')}
            rows={capture || screenshotId ? 4 : 6}
            value={sourceText}
            onChange={(event) => setSourceText(event.target.value)}
          />
        </label>

        {allowEvidence && (
          <div className="reading-field">
            <label className="interaction-check">
              <input checked={evidence} type="checkbox" onChange={(event) => setEvidence(event.target.checked)} />
              圈選原文證據
            </label>
            {evidence && <p className="muted">貼上課文並填寫一個需要引用原文的問題。學生圈一句並寫理由，收件後可匿名比較兩則作答。若要讓學生跨段圈多句並接續寫作，請使用上方的讀寫題組。</p>}
            {evidence && <div className="segmented-control">
              {readingEvidenceExamples.map(({ label, prompt }) => (
                <button key={label} type="button" onClick={() => { setSourceText(readingEvidenceText); setDirection(prompt) }}>
                  {label}示範
                </button>
              ))}
            </div>}
          </div>
        )}

        {!evidence && !textbook && <><label className="interaction-check reading-check">
          <input checked={verbatim} type="checkbox" onChange={(event) => setVerbatim(event.target.checked)} />
          {t('readingVerbatim')}
        </label>
        <small className="muted">{t('readingVerbatimHint')}</small></>}

        <label className="reading-field">
          {evidence ? '證據題目' : t('readingDirection')}
          <input
            placeholder={t('readingDirectionPlaceholder')}
            value={direction}
            onChange={(event) => setDirection(event.target.value)}
          />
        </label>

        {/* 超綱: i+1 and i+2. Off by default, because a class is set to a level
            for a reason and stretching them is a decision, not a default. */}
        {evidence && <OriginalPromptOption checked={useOriginalPrompt} error={error} onChange={setUseOriginalPrompt} />}
        {!evidence && !verbatim && !textbook && (
        <div className="reading-field">
          {t('readingStretch')}
          <div className="segmented-control">
            {[0, 1, 2].map((value) => (
              <button
                aria-pressed={stretch === value}
                className={stretch === value ? 'selected' : ''}
                key={value}
                type="button"
                onClick={() => setStretch(value)}
              >
                {value === 0 ? t('readingStretchNone') : `i+${value}`}
              </button>
            ))}
          </div>
        </div>
        )}

        {!evidence && <><label className="interaction-check reading-check">
          <input checked={withQuiz} type="checkbox" onChange={(event) => setWithQuiz(event.target.checked)} />
          {t('readingWithQuiz')}
        </label>

        {withQuiz && (
          <div className="reading-quiz-options">
            <div className="reading-field">
              {t('readingCount')}
              <div className="segmented-control">
                {[3, 5, 8].map((value) => (
                  <button
                    aria-pressed={quizCount === value}
                    className={quizCount === value ? 'selected' : ''}
                    key={value}
                    type="button"
                    onClick={() => setQuizCount(value)}
                  >
                    {value}
                  </button>
                ))}
              </div>
            </div>

            <div className="reading-field">
              {t('readingFocus')}
              <div className="reading-focus">
                {FOCUS.map(([key, label]) => {
                  const on = focus.includes(key)
                  return (
                    <button
                      aria-pressed={on}
                      className={on ? 'selected' : ''}
                      key={key}
                      type="button"
                      onClick={() => setFocus((current) => (
                        // Never all off: a quiz has to be testing something, and
                        // an empty list silently means "all four" downstream,
                        // which would not be what the teacher just pressed.
                        current.includes(key)
                          ? (current.length > 1 ? current.filter((entry) => entry !== key) : current)
                          : [...current, key]
                      ))}
                    >
                      {t(label)}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        )}

        <label className="interaction-check reading-check">
          <input checked={withAudio} type="checkbox" onChange={(event) => setWithAudio(event.target.checked)} />
          <SpeakerHigh size={16} />{t('readingWithAudio')}
        </label>

        {withAudio && !textbook && (
          <div className="segmented-control reading-accents">
            {accentChoices(framework === 'hsk' ? 'zh-cn' : teachingLanguage).map(({value, label}) => (
              <button
                aria-pressed={accent === value}
                className={accent === value ? 'selected' : ''}
                key={value}
                type="button"
                onClick={() => setAccent(value)}
              >
                {t(label)}
              </button>
            ))}
          </div>
        )}

        </>}

        {error && <p className="error">{uiText(error)}</p>}
        {passage && <p className="muted">{t('readingSent', { n: passage.vocabulary?.length || 0, g: passage.grammar?.length || 0 })}</p>}

        <div className="reading-modal-actions">
          <button disabled={busy || !readyForEvidence || Boolean(textbook && !textbook.reviewed)} type="button" onClick={() => void dispatch()}>
            {busy ? (status || t('readingWorking')) : t('readingSend')}
          </button>
          <button className="ghost-button" type="button" onClick={onClose}>{t('close')}</button>
        </div>
      </section>
    </div>
  )
}
