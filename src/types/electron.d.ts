import type { SessionEvent } from './index'

export {}

declare global {
  interface LingoActCaptureSource {
    id: string
    displayBounds?: { x: number; y: number; width: number; height: number }
    displayId: string | null
    name: string
    width: number
    height: number
    thumbnailDataUrl: string
    appIconDataUrl: string | null
  }

  interface LingoActDesktopRelease {
    version: string
    size: number
    assetName: string
  }

  interface Window {
    lingoActDesktop?: {
      isDesktop: boolean
      platform: string
      updateInfo?: { version: string; supported: boolean }
      checkForUpdate?: () => Promise<LingoActDesktopRelease | null>
      installUpdate?: (version: string) => Promise<{ opened: boolean }>
      readBackendRevision?: (ref: string, key: string) => Promise<number>
      portableBackend?: { enabled: boolean; config: { ref: string; url: string; key: string; appUrl?: string } | null; path?: string; error?: string }
      savePortableBackend?: (config: { ref: string; key: string; appUrl?: string } | null) => { ok: true } | { ok: false; message: string }
      enterPresenterMode: (sessionId: string) => Promise<void>
      setPresenterExpanded: (expanded: boolean, settingsOpen?: boolean, interactiveOpen?: boolean) => Promise<void>
      setLotteryInteraction: (enabled: boolean) => Promise<void>
      setSentenceWallVisible?: (visible: boolean) => Promise<void>
      showLottery: (event: SessionEvent) => Promise<void>
      getLatestLottery: () => Promise<SessionEvent | null>
      onLottery: (callback: (event: SessionEvent) => void) => () => void
      openSessionReport: (sessionId: string, generate?: boolean) => Promise<void>
      returnFromSessionReport: () => Promise<boolean>
      openWordCloud: (sessionId: string) => Promise<void>
      openRoster: (sessionId: string) => Promise<void>
      openCustomQuizReview: (sessionId: string, questionId: string) => Promise<void>
      openReadingReview: (sessionId: string, questionId: string) => Promise<void>
      openHotspotReview: (sessionId: string, questionId: string) => Promise<void>
      openJoinDisplay: (joinUrl: string, locale: string) => Promise<void>
      openSubmissionReview: (sessionId: string, questionId: string, responseId?: string) => Promise<void>
      openBoardReview?: (sessionId: string, questionId: string) => Promise<void>
      // Cuts the Bopomofo font down to the characters of one clip. Only the
      // desktop app can do this: the 17 MB source face ships with it.
      subsetBopomofoFont?: (text: string) => Promise<
        { ok: true; woff2: string; bytes: number } | { ok: false; message: string }
      >
      minimize: () => Promise<void>
      close: () => Promise<void>
      listCaptureSources: () => Promise<LingoActCaptureSource[]>
      startCaptureSelection: () => Promise<LingoActCaptureSource>
      captureSelectionContentBounds: () => Promise<{ x: number; y: number; width: number; height: number }>
      finishCaptureSelection: (expanded?: boolean) => Promise<void>
      logDiagnostic: (details: Record<string, string | number | boolean | null | undefined>) => Promise<void>
      supabaseManagement?: (request: {
        path: string
        method?: string
        token: string
        json?: unknown
        files?: Array<{ name: string; contents: string }>
        metadata?: unknown
      }) => Promise<{ ok: boolean; status: number; body: string }>
    }
  }
}
