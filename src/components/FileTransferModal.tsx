import { GroupDispatchPicker, type GroupDispatchRoster } from './GroupDispatchPicker'
import { OriginalPromptOption } from './OriginalPromptOption'
import { uiText } from '../lib/uiText'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { CircleNotch, DownloadSimple, FileArrowUp, PaperPlaneTilt, Share, Sparkle, Square, Trash, UploadSimple, X } from '@phosphor-icons/react'
import { downloadHref } from '../lib/fileLinks'
import { isAnalyzableFile } from '../lib/customQuiz'
import type { FileResponse, Question, SharedFile } from '../types'
import { handoffText } from '../lib/handoffText'
import { usePresenterLocale, usePresenterText } from '../lib/presenterI18n'
import { classroomMessage } from '../lib/classroomMessages'
import { OralTaskFeedback } from './OralTaskFeedback'
import type { PresenterMessageKey } from '../lib/presenterI18n'

type Tab = 'share' | 'collect'

type Props = {
  groupRoster?: GroupDispatchRoster
  busy: boolean
  sharedFiles: SharedFile[]
  onSetSharedFileDownload: (fileId: string, downloadable: boolean) => Promise<void>
  collectQuestion: Question | null
  fileResponses: FileResponse[]
  fileBusyId: string
  onClose: () => void
  onShareFiles: (files: File[]) => Promise<void>
  onDeleteSharedFile: (fileId: string) => Promise<void>
  onStartCollect: (promptText: string, useOriginalPrompt: boolean, targetParticipantIds?: string[]) => Promise<void>
  onStopCollect: () => Promise<void>
  onRefreshResponses: () => Promise<void>
  onAnalyzeResponse: (responseId: string) => Promise<void>
  onOpenFileQuiz: (fileId: string) => void
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function isImage(mimeType: string, name: string) {
  return mimeType.startsWith('image/') || /\.(png|jpe?g|webp|gif|heic|heif)$/i.test(name)
}

const analysisLabels: Record<FileResponse['analysis_status'], PresenterMessageKey> = {
  pending: 'statusPending',
  analyzing: 'statusAnalyzing',
  success: 'statusSuccess',
  failed: 'statusFailed',
  unsupported: 'statusUnsupported',
}

const verdictLabels: Record<string, PresenterMessageKey> = {
  correct: 'verdictCorrect',
  partial: 'verdictPartial',
  incorrect: 'verdictIncorrect',
  unscored: 'verdictUnscored',
}

export function FileTransferModal({
  busy,
  sharedFiles,
  onSetSharedFileDownload,
  collectQuestion,
  fileResponses,
  fileBusyId,
  onClose,
  onShareFiles,
  onDeleteSharedFile,
  groupRoster,
  onStartCollect,
  onStopCollect,
  onRefreshResponses,
  onAnalyzeResponse,
  onOpenFileQuiz,
}: Props) {
  const t = usePresenterText()
  const locale = usePresenterLocale()
  const [tab, setTab] = useState<Tab>('share')
  const [dragging, setDragging] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [useOriginalPrompt, setUseOriginalPrompt] = useState(false)
  const [error, setError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [expanded, setExpanded] = useState<string>('')
  const inputRef = useRef<HTMLInputElement>(null)
  const [collectionTargets, setCollectionTargets] = useState<string[]>()

  useEffect(() => { if (tab !== 'collect') setCollectionTargets(undefined) }, [tab])
  const collecting = collectQuestion?.status === 'active'

  useEffect(() => {
    if (tab !== 'collect' || !collectQuestion) return
    void onRefreshResponses()
  }, [collectQuestion, onRefreshResponses, tab])

  const handleFiles = useCallback(async (files: File[]) => {
    if (!files.length) return
    setUploading(true)
    setError('')
    try {
      await onShareFiles(files)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('uploadFailed'))
    } finally {
      setUploading(false)
    }
  }, [onShareFiles, t])

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    void handleFiles(Array.from(event.dataTransfer.files))
  }

  async function guard(run: () => Promise<void>) {
    setError('')
    try {
      await run()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('actionFailed'))
    }
  }

  return (
    <div className="modal-backdrop" role="presentation">
      <section aria-labelledby="file-transfer-title" aria-modal="true" className="modal file-transfer-modal" role="dialog">
        <div className="modal-heading">
          <div>
            <p className="eyebrow">LingoAct</p>
            <h2 id="file-transfer-title">{t('fileTransfer')}</h2>
          </div>
          <button aria-label={t('closeFileTransfer')} className="icon-button ghost-button" type="button" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="file-transfer-tabs">
          <button className={tab === 'share' ? 'is-active' : ''} type="button" onClick={() => setTab('share')}>
            <Share size={16} />{t('teacherShare')}
          </button>
          <button className={tab === 'collect' ? 'is-active' : ''} type="button" onClick={() => setTab('collect')}>
            <FileArrowUp size={16} />{t('studentUpload')}
          </button>
        </div>

        {error && <p className="error">{uiText(error)}</p>}

        {tab === 'share' ? (
          <div className="file-transfer-body">
            <p className="muted">{t('shareHint')}</p>
            <div
              className={`file-dropzone${dragging ? ' is-dragging' : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => inputRef.current?.click()}
              onDragLeave={() => setDragging(false)}
              onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
              onDrop={onDrop}
              onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') inputRef.current?.click() }}
            >
              {uploading ? <CircleNotch className="spin" size={26} /> : <UploadSimple size={26} />}
              <strong>{uploading ? t('uploadingNow') : t('dragHere')}</strong>
              <span className="muted">{t('orPickFiles')}</span>
            </div>
            <input
              hidden
              multiple
              ref={inputRef}
              type="file"
              onChange={(event) => {
                void handleFiles(Array.from(event.target.files || []))
                event.target.value = ''
              }}
            />

            <h3>{t('sharedCount')} <span>{sharedFiles.length}</span></h3>
            {sharedFiles.length ? (
              <ul className="file-list">
                {sharedFiles.map((file) => (
                  <li key={file.id}>
                    <label className="file-download-setting"><input type="checkbox" checked={file.downloadable === true} disabled={busy} onChange={event => { const value = event.target.checked; void guard(() => onSetSharedFileDownload(file.id, value)) }} />{handoffText(locale, 'downloadAllowed')}</label>
                    <div className="file-list-meta">
                      <strong>{file.name}</strong>
                      <span className="muted">{formatSize(file.file_size)}</span>
                    </div>
                    <div className="file-list-actions">
                      {file.file_url && (
                        <a className="ghost-button" href={downloadHref(file.file_url, file.name)} rel="noreferrer" target="_blank">
                          <DownloadSimple size={15} />{t('openFile')}
                        </a>
                      )}
                      <button
                        className="danger-ghost-button"
                        disabled={busy}
                        type="button"
                        onClick={() => void guard(() => onDeleteSharedFile(file.id))}
                      >
                        <Trash size={15} />{t('remove')}
                      </button>
                      {/* Only for formats Gemini can actually read: offering it on a
                          .pptx would fail after the question was already dispatched. */}
                      {isAnalyzableFile(file.mime_type, file.name) && (
                        <button
                          className="ghost-button"
                          disabled={busy}
                          type="button"
                          onClick={() => onOpenFileQuiz(file.id)}
                        >
                          <Sparkle size={15} />{t('typeCustomQuiz')}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            ) : <p className="muted">{t('noSharedFiles')}</p>}
          </div>
        ) : (
          <div className="file-transfer-body">
            <p className="muted">{t('collectHint')}</p>
            <label>
              {t('promptLabel')}
              <textarea
                disabled={collecting}
                placeholder={t('collectPlaceholder')}
                rows={2}
                value={collecting ? collectQuestion?.prompt_text || '' : prompt}
                onChange={(event) => setPrompt(event.target.value)}
              />
            </label>
            {!collecting && prompt.trim() && <OriginalPromptOption checked={useOriginalPrompt} error={error} onChange={setUseOriginalPrompt} />}
            {!collecting && groupRoster && <GroupDispatchPicker roster={groupRoster} onChange={setCollectionTargets} />}
            <div className="file-transfer-controls">
              {collecting ? (
                <button disabled={busy} type="button" onClick={() => void guard(onStopCollect)}>
                  <Square size={16} />{t('stopCollect')}
                </button>
              ) : (
                <button disabled={busy || collectionTargets?.length === 0} type="button" onClick={() => void guard(() => onStartCollect(prompt, useOriginalPrompt, collectionTargets))}>
                  <PaperPlaneTilt size={16} />{t('sendUpload')}
                </button>
              )}
              {collectQuestion && (
                <button className="ghost-button" disabled={busy} type="button" onClick={() => void guard(onRefreshResponses)}>
                  <CircleNotch size={16} />{t('refresh')}
                </button>
              )}
            </div>

            {collectQuestion && (
              <>
                <h3>{t('studentReturns')} <span>{fileResponses.length}</span></h3>
                {fileResponses.length ? (
                  <ul className="file-list">
                    {fileResponses.map((response) => (
                      <li key={response.id}>
                        <div className="file-response-row">
                          {isImage(response.mime_type, response.name) && response.file_url ? (
                            <a href={response.file_url} rel="noreferrer" target="_blank">
                              <img alt={response.name} className="file-response-thumb" src={response.file_url} />
                            </a>
                          ) : <span className="file-response-thumb is-placeholder"><FileArrowUp size={18} /></span>}
                          <div className="file-list-meta">
                            <strong>{response.participant_name}</strong>
                            <span className="muted">{response.name} · {formatSize(response.file_size)}</span>
                            <span className="upload-verdict-line">
                              {response.analysis_json?.verdict && (
                                <span className={`file-verdict is-${response.analysis_json.verdict}`}>
                                  {verdictLabels[response.analysis_json.verdict] ? t(verdictLabels[response.analysis_json.verdict]) : response.analysis_json.verdict}
                                </span>
                              )}
                              {typeof response.analysis_json?.score === 'number' && (
                                <span className="upload-score">{response.analysis_json.oral_feedback && `${classroomMessage(locale, 'oralClassroomScore')} · `}{t('points', { n: response.analysis_json.score })}</span>
                              )}
                              {!response.analysis_json?.verdict && (
                                <span className={`file-analysis-status is-${response.analysis_status}`}>
                                  {t(analysisLabels[response.analysis_status])}
                                </span>
                              )}
                            </span>
                          </div>
                          <div className="file-list-actions">
                            {response.file_url && (
                              <a className="ghost-button" href={downloadHref(response.file_url, response.name)} rel="noreferrer" target="_blank">
                                <DownloadSimple size={15} />{t('download')}
                              </a>
                            )}
                            {response.analysis_status !== 'unsupported' && (!collectQuestion.wants_caption || response.caption?.trim() || response.caption_audio_duration_ms || response.caption_audio_url) && (
                              <button
                                disabled={busy || fileBusyId === response.id || response.analysis_status === 'analyzing'}
                                type="button"
                                onClick={() => void guard(() => onAnalyzeResponse(response.id))}
                              >
                                <Sparkle size={15} />{response.analysis_status === 'success' ? t('markAgain') : t('aiMark')}
                              </button>
                            )}
                            {response.analysis_status === 'success' && (
                              <button
                                className="ghost-button"
                                type="button"
                                onClick={() => setExpanded(expanded === response.id ? '' : response.id)}
                              >
                                {expanded === response.id ? t('collapse') : t('seeMarking')}
                              </button>
                            )}
                          </div>
                        </div>
                        {(response.caption || response.caption_audio_url) && <div className="photo-caption-review">
                          {response.caption && <p>{response.caption}</p>}
                          {response.caption_audio_url && <audio controls preload="metadata" src={response.caption_audio_url} />}
                        </div>}
                        {response.error_message && response.analysis_status !== 'success' && (
                          <p className="muted file-analysis-error">{response.error_message}</p>
                        )}
                        {expanded === response.id && response.analysis_json && (
                          <div className="file-analysis-detail">
                            <p>{response.analysis_json.summary_zh_tw}</p>
                            {response.analysis_json.oral_feedback && <OralTaskFeedback analysis={response.analysis_json.oral_feedback.zh_tw} locale={locale} />}
                            {response.analysis_json.strengths_zh_tw.length > 0 && (
                              <>
                                <h4>{t('didWell')}</h4>
                                <ul>{response.analysis_json.strengths_zh_tw.map((item, index) => <li key={index}>{item}</li>)}</ul>
                              </>
                            )}
                            {response.analysis_json.improvements_zh_tw.length > 0 && (
                              <>
                                <h4>{t('couldImprove')}</h4>
                                <ul>{response.analysis_json.improvements_zh_tw.map((item, index) => <li key={index}>{item}</li>)}</ul>
                              </>
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : <p className="muted">{t('noStudentFiles')}</p>}
              </>
            )}
          </div>
        )}
      </section>

    </div>
  )
}
