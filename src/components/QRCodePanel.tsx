import { QRCodeSVG } from 'qrcode.react'
import { Minus, QrCode, X } from '@phosphor-icons/react'
import type { HTMLAttributes } from 'react'
import { handoffText } from '../lib/handoffText'
import { usePresenterLocale, usePresenterText, type PresenterLocale } from '../lib/presenterI18n'

type Props = {
  joinUrl: string
  linkable?: boolean
  onProject?: () => void
  onClose?: () => void
  onMinimize?: () => void
  qrInteractionProps?: Pick<HTMLAttributes<HTMLDivElement>, 'onDoubleClick'>
}

const shortJoinLabels: Partial<Record<PresenterLocale, string>> = {
  en: 'Join class',
  es: 'Unirse',
  fr: 'Rejoindre',
  de: 'Teilnehmen',
}

export function QRCodePanel({ joinUrl, linkable, onProject, onClose, onMinimize, qrInteractionProps }: Props) {
  const t = usePresenterText()
  const locale = usePresenterLocale()
  const label = shortJoinLabels[locale] ?? t('joinClass')
  return (
    <section className="panel qr-panel">
      <div className="panel-heading">
        <h2>
          <button className="qr-expand-button" type="button" disabled={!joinUrl || !onProject}
            aria-label={t('joinClass')} title={handoffText(locale, 'expandJoin')} onClick={onProject}>
            <QrCode size={16} aria-hidden="true" />
            <span>{label}</span>
          </button>
        </h2>
        {(onMinimize || onClose) && (
          <div
            className="qr-window-actions"
            onDoubleClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onPointerUp={(event) => event.stopPropagation()}
          >
            {onMinimize && (
              <button aria-label={t('minimize')} title={t('minimize')} type="button" onClick={onMinimize}>
                <Minus size={18} />
              </button>
            )}
            {onClose && (
              <button aria-label={t('close')} title={t('close')} type="button" onClick={onClose}>
                <X size={18} />
              </button>
            )}
          </div>
        )}
      </div>
      <div className="qr-box" {...qrInteractionProps}>
        <QRCodeSVG marginSize={2} value={joinUrl} size={172} />
      </div>
      {linkable
        ? <a className="join-url" href={joinUrl} target="_blank" rel="noreferrer" title={joinUrl}>{joinUrl}</a>
        : <p className="join-url" title={joinUrl}>{joinUrl}</p>}
    </section>
  )
}
