import { uiText } from '../lib/uiText'
import { prepareStudentImage } from '../lib/studentImages'
import { classroomMessage } from '../lib/classroomMessages'
import { useEffect, useRef, useState } from 'react'
import { Camera, CircleNotch, DownloadSimple, FileArrowUp, PencilLine, Sparkle, UploadSimple } from '@phosphor-icons/react'
import { BoardDrawing } from './BoardDrawing'
import { requireSupabase } from '../lib/supabase'
import { usePageVisibility } from '../lib/usePageVisibility'
import { participantText } from '../lib/participantI18n'
import type { ParticipantLocale } from '../lib/participantI18n'
import { downloadHref, publicFileUrl } from '../lib/fileLinks'
import { isImageFile } from '../lib/fileKinds'
import { PhotoCaptionCard } from './PhotoCaptionCard'
import { OralTaskFeedback } from './OralTaskFeedback'
import type { FileAnalysis, SharedFile } from '../types'

type Props = {
  sessionId: string
  locale: ParticipantLocale
  live?: boolean
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}


export function ParticipantSharedFiles({ sessionId, locale, live = true }: Props) {
  const [files, setFiles] = useState<SharedFile[]>([])
  const visible = usePageVisibility()

  useEffect(() => {
    if (!sessionId || !visible) return
    const supabase = requireSupabase()
    let active = true

    async function load() {
      const { data } = await supabase.from('shared_files')
        .select('*').eq('session_id', sessionId).order('created_at')
      if (active) setFiles((data || []) as SharedFile[])
    }
    void load()

    const channel = live ? supabase.channel(`shared-files:${sessionId}`)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'shared_files', filter: `session_id=eq.${sessionId}`,
      }, () => void load())
      .subscribe() : null

    // A phone suspends the socket as soon as the browser goes to the background,
    // so every change made while the screen was off is missed. Without this the
    // list keeps offering files the teacher has already removed, and tapping one
    // returns a 404 from Storage.
    const onVisible = () => { if (document.visibilityState === 'visible') void load() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)

    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      if (channel) void supabase.removeChannel(channel)
    }
  }, [live, sessionId, visible])

  if (!files.length) return null

  return (
    <section className="panel participant-shared-files">
      <h2><DownloadSimple size={17} />{participantText(locale, 'teacherFiles')}</h2>
      <ul>
        {files.map((file) => (
          <li key={file.id}>
            <a
              href={file.storage_bucket === 'lingoact-teacher-files' ? '#' : downloadHref(file.file_url || publicFileUrl(file.storage_path), file.name)}
              rel="noreferrer"
              target="_blank"
              onClick={file.storage_bucket === 'lingoact-teacher-files' ? async (event) => {
                event.preventDefault()
                const { data, error } = await requireSupabase().functions.invoke('participant-action', {
                  body: { action: 'get_shared_file_download', sessionId, fileId: file.id },
                })
                if (!error && data?.url) window.location.assign(data.url)
              } : undefined}
            >
              {file.name}
            </a>
            <span className="muted">{formatSize(file.file_size)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

type UploadProps = {
  sessionId: string
  questionId: string
  participantId: string
  participantToken: string
  promptText: string | null
  // A question dispatched from a screenshot lives on the image, so it belongs
  // inside this panel rather than further down the page under everything else.
  imageUrl?: string | null
  // 拍照描述: the teacher asked for a description with each picture.
  wantsCaption?: boolean
  active: boolean
  locale: ParticipantLocale
  // 電寫題 hands in the same thing an upload hands in — one image per student,
  // marked by the same pipeline and read back through the same rows — so it is
  // this panel with the file picker swapped for a canvas, rather than a second
  // panel that would have to be kept in step with this one.
  mode?: 'upload' | 'drawing'
}

type Uploaded = { id: string; name: string; previewUrl: string | null }

// What the student is told back about their own upload. Their rows only, read
// through the Edge Function: file_responses is granted to nobody.
type MyResponse = {
  id: string
  name: string
  mime_type: string | null
  storage_path?: string | null
  caption: string | null
  analysis_status: 'pending' | 'analyzing' | 'success' | 'failed' | 'unsupported'
  analysis_json: FileAnalysis | null
  error_message: string | null
}

// 'success' is absent on purpose: a marked row shows the marking, not a
// status line about it.
const statusKeys: Partial<Record<MyResponse['analysis_status'], 'markPending' | 'markRunning' | 'markFailed' | 'markUnsupported'>> = {
  pending: 'markPending',
  analyzing: 'markRunning',
  failed: 'markFailed',
  unsupported: 'markUnsupported',
}

const verdictKeys = {
  correct: 'fileVerdictCorrect',
  partial: 'fileVerdictPartial',
  incorrect: 'fileVerdictIncorrect',
  unscored: 'fileVerdictUnscored',
} as const

// The marking is written in both languages; which one a student reads follows
// the language they are on, the same as every other AI text on this page.
function inLocale(analysis: FileAnalysis, locale: ParticipantLocale) {
  const translated = analysis.translations?.[locale]
  if (translated) return translated
  const chinese = locale === 'zh-TW' || locale === 'zh-CN'
  return {
    summary: (chinese ? analysis.summary_zh_tw : analysis.summary_en) || analysis.summary_zh_tw || '',
    strengths: (chinese ? analysis.strengths_zh_tw : analysis.strengths_en)?.length
      ? (chinese ? analysis.strengths_zh_tw : analysis.strengths_en)
      : analysis.strengths_zh_tw || [],
    improvements: (chinese ? analysis.improvements_zh_tw : analysis.improvements_en)?.length
      ? (chinese ? analysis.improvements_zh_tw : analysis.improvements_en)
      : analysis.improvements_zh_tw || [],
    oral_feedback: chinese || !analysis.oral_feedback?.en ? analysis.oral_feedback?.zh_tw : analysis.oral_feedback.en,
  }
}

// The marking never reached the student: it was written to file_responses, read
// by the teacher's panel, and that was the end of it — so pressing AI 批改
// changed nothing the class could see. Polled rather than pushed because it
// arrives when the teacher decides to press the button, which may be minutes
// after the upload or not at all.
export function MyUploadMarking({ sessionId, questionId, participantId, participantToken, locale, poll = true }: {
  sessionId: string
  questionId: string
  participantId: string
  participantToken: string
  locale: ParticipantLocale
  // Live, the marking arrives whenever the teacher presses the button, so this
  // watches for it. In the review list the question is long over and one read
  // is the whole story — polling every open item would be asking the same
  // settled question of the server for the rest of the lesson.
  poll?: boolean
}) {
  const [responses, setResponses] = useState<MyResponse[]>([])
  const [translationStatus, setTranslationStatus] = useState<'pending' | 'failed' | undefined>()

  useEffect(() => {
    if (!sessionId || !questionId || !participantId || !participantToken) return
    let active = true
    let retryTimer: number | undefined
    async function load() {
      const { data } = await requireSupabase().functions.invoke('participant-action', {
        body: { action: 'get_my_file_responses', sessionId, questionId, participantId, participantToken, locale },
      })
      if (active) { setResponses((data?.responses || []) as MyResponse[]); setTranslationStatus(data?.translation_status) }
      if (active && !poll && data?.translation_status === 'pending') retryTimer = window.setTimeout(() => void load(), 1800)
    }
    void load()
    if (!poll) return () => { active = false; window.clearTimeout(retryTimer) }
    const timer = window.setInterval(() => void load(), 8000)
    return () => { active = false; window.clearInterval(timer) }
  }, [sessionId, questionId, participantId, participantToken, poll, locale])

  return <>{translationStatus && <p className="muted">{participantText(locale, translationStatus === 'pending' ? 'translating' : 'translationUnavailable')}</p>}<MyUploadList locale={locale} responses={responses} /></>
}

// Just the drawing of it, so what a student sees can be looked at without a
// class, a server and a marked upload to hand.
export function MyUploadList({ responses, locale }: { responses: MyResponse[]; locale: ParticipantLocale }) {
  if (!responses.length) return null

  return (
    <div className="my-upload-marking">
      <h3><Sparkle size={15} />{participantText(locale, 'myUploads')}</h3>
      {responses.map((response) => {
        const analysis = response.analysis_status === 'success' ? response.analysis_json : null
        const picture = response.storage_path && isImageFile(response.mime_type, response.name)
          ? publicFileUrl(response.storage_path)
          : ''
        const text = analysis ? inLocale(analysis, locale) : null
        const verdict = analysis?.verdict
        return (
          <article className="my-upload-row" key={response.id}>
            {/* The picture, not the name it was stored under. A student
                handing in a photograph gets back a filename like
                32e3eaca-23a9-4cae-aab7-3192a3445168.png, which tells them
                nothing about which photograph it was — and the whole point of
                looking at this panel afterwards is to see their own work
                beside the marking of it. */}
            {picture && (
              <img alt={response.caption || participantText(locale, 'myUploads')} className="my-upload-thumb" src={picture} />
            )}
            <div className="my-upload-head">
              {!picture && <strong>{response.name}</strong>}
              {verdict && <span className={`file-verdict is-${verdict}`}>{participantText(locale, verdictKeys[verdict])}</span>}
              {typeof analysis?.score === 'number' && (
                <span className="upload-score">{analysis.oral_feedback && `${classroomMessage(locale, 'oralClassroomScore')} · `}{analysis.score} {participantText(locale, 'points')}</span>
              )}
              {!analysis && (
                <span className="my-upload-status">
                  {participantText(locale, statusKeys[response.analysis_status] || 'markPending')}
                </span>
              )}
            </div>
            {response.caption && <p className="my-upload-caption">{response.caption}</p>}
            {text?.summary && <p className="my-upload-summary">{text.summary}</p>}
            {text?.oral_feedback && <OralTaskFeedback analysis={text.oral_feedback} locale={locale} />}
            {text && text.strengths.length > 0 && (
              <>
                <h4>{participantText(locale, 'fileDidWell')}</h4>
                <ul>{text.strengths.map((item, index) => <li key={index}>{item}</li>)}</ul>
              </>
            )}
            {text && text.improvements.length > 0 && (
              <>
                <h4>{participantText(locale, 'fileCouldImprove')}</h4>
                <ul>{text.improvements.map((item, index) => <li key={index}>{item}</li>)}</ul>
              </>
            )}
          </article>
        )
      })}
    </div>
  )
}

export function ParticipantFileUpload({
  sessionId,
  questionId,
  participantId,
  participantToken,
  promptText,
  imageUrl,
  wantsCaption,
  active,
  locale,
  mode = 'upload',
}: UploadProps) {
  const drawing = mode === 'drawing'
  // A student who wants to change their answer goes back to a blank canvas;
  // sending again replaces what they sent, so there is nothing to undo first.
  const [redrawing, setRedrawing] = useState(false)
  const [uploaded, setUploaded] = useState<Uploaded[]>([])

  // The previews are object URLs over the files the student just picked; the
  // browser holds the blob until they are handed back.
  useEffect(() => () => {
    for (const item of uploaded) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
  }, [uploaded])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<HTMLInputElement>(null)
  // Phones and tablets get a shortcut straight to the camera. On a mouse-driven
  // machine `capture` is ignored, so the button would just be a second file
  // picker — hide it there rather than offer the same thing twice.
  const [hasCamera] = useState(() => (
    typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse)').matches
  ))

  async function upload(files: File[]) {
    if (!files.length) return false
    setBusy(true)
    setError('')
    const supabase = requireSupabase()
    try {
      for (const original of files) {
        const file = await prepareStudentImage(original)
        const { data: prepared, error: prepareError } = await supabase.functions.invoke('participant-action', {
          body: {
            action: 'prepare_file_upload',
            sessionId,
            participantId,
            participantToken,
            questionId,
            fileName: file.name,
            fileSize: file.size,
          },
        })
        if (prepareError) throw prepareError
        if (!prepared?.uploadToken) throw new Error(prepared?.message || participantText(locale, 'uploadFailed'))

        const { error: uploadError } = await supabase.storage
          .from('lingoact-files')
          .uploadToSignedUrl(prepared.storagePath, prepared.uploadToken, file, {
            contentType: file.type || 'application/octet-stream',
            upsert: false,
          })
        if (uploadError) throw uploadError

        const { data: submitted, error: submitError } = await supabase.functions.invoke('participant-action', {
          body: {
            action: 'submit_file_response',
            sessionId,
            participantId,
            participantToken,
            questionId,
            storagePath: prepared.storagePath,
            fileName: file.name,
            mimeType: file.type,
            fileSize: file.size,
          },
        })
        if (submitError) throw submitError
        const item = {
          id: submitted?.response?.id || prepared.fileId,
          name: file.name,
          previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
        }
        // A 電寫題 is one page: sending again replaced the row on the server,
        // so the list here has to replace too rather than grow a second entry.
        setUploaded((current) => (drawing ? [item] : [...current, item]))
      }
    } catch (caught) {
      setError(caught instanceof Error && caught.message.startsWith('PHOTO_')
        ? classroomMessage(locale, caught.message === 'PHOTO_TOO_LARGE' ? 'photoTooLarge' : 'photoConvertFailed')
        : caught instanceof Error ? caught.message : participantText(locale, 'uploadFailed'))
      return false
    } finally {
      setBusy(false)
    }
    return true
  }

  if (drawing) {
    const handedIn = uploaded.length > 0
    return (
      <section className="panel participant-file-upload participant-drawing-answer">
        <h2><PencilLine size={17} />{participantText(locale, 'drawAnswer')}</h2>
        {promptText && <p className="participant-file-prompt">{promptText}</p>}
        {/* The capture is the canvas background, so printing it above as well
            would show the class the same picture twice. */}
        {active && (!handedIn || redrawing) ? (
          <BoardDrawing
            backgroundUrl={imageUrl || null}
            busy={busy}
            locale={locale}
            onSubmit={async (file) => {
              setError('')
              // Thrown rather than swallowed so the canvas keeps the drawing:
              // it clears once a send resolves, and a student who lost five
              // minutes of working to a dropped connection will not draw it a
              // second time.
              if (!await upload([file])) throw new Error('upload failed')
              setRedrawing(false)
            }}
          />
        ) : (
          <>
            {uploaded[0]?.previewUrl
              ? <img alt={participantText(locale, 'drawSubmitted')} className="participant-image participant-drawing-submitted" src={uploaded[0].previewUrl} />
              : <p className="muted"><Sparkle size={13} />{participantText(locale, 'drawSubmitted')}</p>}
            {active
              ? (
                <button className="ghost-button" disabled={busy} type="button" onClick={() => setRedrawing(true)}>
                  <PencilLine size={16} />{participantText(locale, 'drawAgain')}
                </button>
              )
              : <p className="muted">{participantText(locale, 'uploadClosed')}</p>}
          </>
        )}
        {error && <p className="error">{uiText(error)}</p>}
        <MyUploadMarking
          locale={locale}
          participantId={participantId}
          participantToken={participantToken}
          questionId={questionId}
          sessionId={sessionId}
        />
      </section>
    )
  }

  return (
    <section className="panel participant-file-upload">
      <h2><FileArrowUp size={17} />{participantText(locale, 'fileUpload')}</h2>
      {imageUrl && <img alt={participantText(locale, 'imageAlt')} className="participant-image participant-file-image" src={imageUrl} />}
      {promptText && <p className="participant-file-prompt">{promptText}</p>}
      {active ? (
        <>
          <div className="participant-upload-actions">
            <button disabled={busy} type="button" onClick={() => inputRef.current?.click()}>
              {busy ? <CircleNotch className="spin" size={17} /> : <UploadSimple size={17} />}
              {busy ? participantText(locale, 'fileUploading') : participantText(locale, 'chooseFile')}
            </button>
            {hasCamera && (
              <button disabled={busy} type="button" onClick={() => cameraRef.current?.click()}>
                <Camera size={17} />
                {participantText(locale, 'takePhoto')}
              </button>
            )}
          </div>
          <input
            accept="image/*,.pdf,.txt,.md,.csv,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.zip"
            hidden
            multiple
            ref={inputRef}
            type="file"
            onChange={(event) => {
              void upload(Array.from(event.target.files || []))
              event.target.value = ''
            }}
          />
          <input
            accept="image/*"
            capture="environment"
            hidden
            ref={cameraRef}
            type="file"
            onChange={(event) => {
              void upload(Array.from(event.target.files || []))
              event.target.value = ''
            }}
          />
        </>
      ) : <p className="muted">{participantText(locale, 'uploadClosed')}</p>}
      {error && <p className="error">{uiText(error)}</p>}
      <MyUploadMarking
        locale={locale}
        participantId={participantId}
        participantToken={participantToken}
        questionId={questionId}
        sessionId={sessionId}
      />
      {uploaded.length > 0 && (wantsCaption ? (
        // 拍照描述: one card per picture, so a student who sends two describes
        // each of them rather than writing one description for the pair.
        <div className="photo-caption-list">
          {uploaded.map((item) => (
            <PhotoCaptionCard
              fileName={item.name}
              key={item.id}
              locale={locale}
              participantId={participantId}
              participantToken={participantToken}
              previewUrl={item.previewUrl}
              responseId={item.id}
              sessionId={sessionId}
            />
          ))}
        </div>
      ) : (
        <ul className="participant-uploaded-list">
          {uploaded.map((item) => <li key={item.id}><Sparkle size={13} />{item.name}</li>)}
        </ul>
      ))}
    </section>
  )
}
