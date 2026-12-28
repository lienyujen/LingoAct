import { useEffect } from 'react'
import { ArrowsIn } from '@phosphor-icons/react'
import { QRCodeSVG } from 'qrcode.react'
import { useSearchParams } from 'react-router-dom'
import { handoffText } from '../lib/handoffText'
import { presenterLookup, type PresenterLocale } from '../lib/presenterI18n'

const headings: Record<PresenterLocale, string> = {
  'zh-TW': '請掃 QR Code 或輸入下方網址加入互動教室',
  'zh-CN': '请扫二维码或输入下方网址加入互动教室',
  ja: 'QRコードを読み取るか、下のURLを入力して参加してください',
  en: 'Scan the QR code or enter the link below to join the class',
  ko: 'QR 코드를 스캔하거나 아래 주소를 입력해 수업에 참여하세요',
  es: 'Escanea el código QR o escribe el enlace de abajo para unirte a la clase',
  fr: 'Scannez le code QR ou saisissez le lien ci-dessous pour rejoindre le cours',
  de: 'Scanne den QR-Code oder gib den Link unten ein, um am Unterricht teilzunehmen',
  vi: 'Quét mã QR hoặc nhập đường dẫn bên dưới để vào lớp',
}

export function JoinDisplayPage() {
  const [params] = useSearchParams()
  const joinUrl = params.get('url') || ''
  const requested = params.get('locale') || ''
  const locale = Object.hasOwn(headings, requested) ? requested as PresenterLocale : 'en'
  const t = presenterLookup(locale)

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') void window.lingoActDesktop?.close()
    }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [])

  return <main className="join-display">
    <header className="join-display-heading">
      <h1>{headings[locale]}</h1>
      <button className="ghost-button" type="button" onClick={() => void window.lingoActDesktop?.close()}>
        <ArrowsIn size={18} aria-hidden />{handoffText(locale, 'restore')}
      </button>
    </header>
    <div className="join-display-code">
      {joinUrl && <QRCodeSVG marginSize={4} value={joinUrl} size={600} title={t('joinClass')} />}
    </div>
    <p className="join-display-url">{joinUrl}</p>
  </main>
}
