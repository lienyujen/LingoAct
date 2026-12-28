const electron = require('electron')
const { app, BrowserWindow, ipcMain, screen, shell } = electron
const { workerFlag, captureSources, captureInWorker, runCaptureWorker } = require('./screenCapture.cjs')

const captureWorkerIndex = process.argv.indexOf(workerFlag)
if (captureWorkerIndex !== -1) {
  void runCaptureWorker(electron, process.argv[captureWorkerIndex + 1], process.argv[captureWorkerIndex + 2])
  return
}
const path = require('node:path')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { fitAndCentre, overlayBoundsFor } = require('./windowPlacement.cjs')
const packageMetadata = require('../package.json')
const { configDirectory, readPortableConfig, savePortableConfig } = require('./portableConfig.cjs')
const { registerDesktopUpdates, fetchBackendRevision } = require('./desktopUpdates.cjs')

const APP_PROFILES = {
  sc: { appId: 'org.lingoact.sc.desktop', displayName: 'LingoAct-SC' },
  full: { appId: 'tw.lingoact.presenter.desktop', displayName: 'LingoAct' },
  huayu: { appId: 'tw.lingoact.huayu.desktop', displayName: 'LingoAct 華語教學版' },
  english: { appId: 'tw.lingoact.english.desktop', displayName: 'LingoAct English' },
  japanese: { appId: 'tw.lingoact.japanese.desktop', displayName: 'LingoAct-JP' },
  guoyu: { appId: 'tw.lingoact.guoyu.desktop', displayName: 'LingoAct 國語文教學版' },
  ncacls: { appId: 'org.ncacls.lingoact.desktop', displayName: 'LingoAct TC' },
}
const APP_PROFILE_ID = Object.hasOwn(APP_PROFILES, process.env.APP_PROFILE)
  ? process.env.APP_PROFILE
  : Object.hasOwn(APP_PROFILES, packageMetadata.lingoactProfile)
    ? packageMetadata.lingoactProfile
    : 'full'
const APP_PROFILE = APP_PROFILES[APP_PROFILE_ID]
if (APP_PROFILE_ID === 'japanese') {
  app.setPath('userData', path.join(app.getPath('appData'), 'LingoAct-JP'))
  app.commandLine.appendSwitch('lang', 'ja')
}
// Keep this edition's existing preferences when its visible product name changes.
if (APP_PROFILE_ID === 'sc') app.setPath('userData', path.join(app.getPath('appData'), 'LingoAct-SC'))
if (APP_PROFILE_ID === 'ncacls') app.setPath('userData', path.join(app.getPath('appData'), 'LingoAct-NCACLS'))

function logFatalError(scope, error) {
  const message = `[${new Date().toISOString()}] [${scope}] ${error?.stack || error}\n`
  console.error(message)
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'crash.log'), message)
  } catch {
    // Best-effort logging only; never let logging itself crash the process.
  }
}

function writeDiagnostic(details) {
  try {
    const logPath = path.join(app.getPath('userData'), 'diagnostics.log')
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > 2 * 1024 * 1024) {
      if (fs.existsSync(`${logPath}.previous`)) fs.rmSync(`${logPath}.previous`)
      fs.renameSync(logPath, `${logPath}.previous`)
    }
    const safeDetails = details && typeof details === 'object' ? details : { event: String(details) }
    fs.appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), ...safeDetails })}\n`)
  } catch {
    // Best-effort logging only; never interrupt a live class.
  }
}

// Without these, any uncaught error anywhere in the main process (e.g. a timer
// callback touching an already-destroyed BrowserWindow) exits the whole app
// instantly with no dialog and no trace — every window vanishes mid-class.
process.on('uncaughtException', (error) => logFatalError('uncaughtException', error))
process.on('unhandledRejection', (reason) => logFatalError('unhandledRejection', reason))

// This app hides/shows several BrowserWindows constantly (overlay keep-alive
// every 750ms, presenter panel expand/collapse). Chromium's native window
// occlusion tracking throttles rendering for windows it thinks are covered,
// which fights that pattern; disable it like other frequently-hidden apps do.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

const isDesktopDev = process.env.LINGOACT_DESKTOP_DEV === '1'
const isSmokeTest = process.argv.includes('--smoke-test')
const APP_USER_MODEL_ID = APP_PROFILE.appId
const APP_WINDOW_ICON_PATH = isDesktopDev
  ? path.join(__dirname, '..', 'build', APP_PROFILE_ID === 'japanese' ? 'LingoAct-JP.ico' : 'icon.ico')
  : path.join(process.resourcesPath, 'icon.ico')
const APP_EXECUTABLE_PATH = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
const PORTABLE_CONFIG_DIRECTORY = configDirectory(APP_EXECUTABLE_PATH, process.platform, isDesktopDev ? path.resolve(__dirname, '..') : undefined)
ipcMain.on('config:portable-read', (event) => { event.returnValue = readPortableConfig(PORTABLE_CONFIG_DIRECTORY) })
ipcMain.on('config:portable-save', (event, config) => { event.returnValue = savePortableConfig(PORTABLE_CONFIG_DIRECTORY, config) })
function taskbarIconPath() {
  if (APP_PROFILE_ID !== 'japanese') return isDesktopDev ? APP_WINDOW_ICON_PATH : APP_EXECUTABLE_PATH
  try {
    // Explorer caches executable icons by path across rebuilds. A content-named
    // ICO gives a changed logo its own cache entry without changing app identity.
    const bytes = fs.readFileSync(APP_WINDOW_ICON_PATH)
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    const directory = path.join(app.getPath('userData'), 'icons')
    const filename = path.join(directory, `taskbar-${digest}.ico`)
    fs.mkdirSync(directory, { recursive: true })
    if (!fs.existsSync(filename)) fs.writeFileSync(filename, bytes)
    return filename
  } catch {
    return APP_WINDOW_ICON_PATH
  }
}
const APP_RELAUNCH_ICON_PATH = taskbarIconPath()
const CONTROL_COLLAPSED = { width: 194, height: 242 }
const CONTROL_EXPANDED = { width: 420, height: 760 }
const CONTROL_WITH_SETTINGS = { width: 1100, height: 760 }
const WINDOW_MARGIN = 12
const TOPMOST_LEVEL = 'screen-saver'
const CONTROL_RELATIVE_LEVEL = 6
const OVERLAY_RELATIVE_LEVEL = 2
const WORD_CLOUD_RELATIVE_LEVEL = 4
const QUIZ_REVIEW_RELATIVE_LEVEL = 5
const ROSTER_RELATIVE_LEVEL = 5

// setAppDetails is Windows-only. On macOS the method does not exist at all, so
// calling it takes down window creation before anything is shown. What it sets
// — taskbar identity and portable-app relaunch details — has no macOS
// counterpart because the app there is an application bundle.
function applyTaskbarIdentity(window) {
  if (process.platform !== 'win32') return
  window.setAppDetails({
    appId: APP_USER_MODEL_ID,
    appIconPath: APP_RELAUNCH_ICON_PATH,
    appIconIndex: 0,
    relaunchCommand: `"${APP_EXECUTABLE_PATH}"`,
    relaunchDisplayName: APP_PROFILE.displayName,
  })
}

app.setAppUserModelId(APP_USER_MODEL_ID)

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function requireUuid(value, label = 'session') {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new Error(`Invalid ${label} identifier.`)
  }
  return value
}

function configureWebContents(window) {
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') void shell.openExternal(parsed.toString())
    } catch {
      // Malformed external URLs are ignored.
    }
    return { action: 'deny' }
  })

  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window.webContents.getURL()) event.preventDefault()
  })
}

let mainWindow = null
let overlayWindow = null
let overlayKeepAliveTimer = null
let overlayVisibilitySuppressed = false
let reportWindow = null
let wordCloudWindow = null
let rosterWindow = null
let quizReviewWindow = null
let lastControlBounds = null
let isQuitting = false
let latestLotteryEvent = null
let presenterTopmostEnabled = false

function appUrl(hash) {
  return isDesktopDev ? `http://127.0.0.1:5173/#${hash}` : null
}

function loadAppRoute(window, hash) {
  if (isDesktopDev) {
    return window.loadURL(appUrl(hash))
  }

  return window.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { hash })
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 540,
    height: 680,
    minWidth: 194,
    minHeight: 242,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    alwaysOnTop: false,
    skipTaskbar: false,
    show: false,
    title: `${APP_PROFILE.displayName}${APP_PROFILE_ID === 'japanese' ? ' 教師用' : ' Presenter'}`,
    icon: APP_WINDOW_ICON_PATH,
    backgroundColor: '#00000000',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })

  mainWindow.once('ready-to-show', () => {
    if (!isSmokeTest && !overlayVisibilitySuppressed) mainWindow?.show()
  })

  applyTaskbarIdentity(mainWindow)
  configureWebContents(mainWindow)

  loadAppRoute(mainWindow, '/presenter/new')

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl) => {
    console.error('LingoAct failed to load', { errorCode, errorDescription, validatedUrl })
  })

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('LingoAct renderer process gone', details)
  })

  mainWindow.on('restore', () => {
    setTimeout(() => bringControlToFront(true), 60)
  })

  mainWindow.on('move', () => {
    if (lastControlBounds) lastControlBounds = mainWindow.getBounds()
    scheduleFollowControlDisplay()
  })

  mainWindow.on('will-resize', (event) => {
    event.preventDefault()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
    closeOverlayWindow()
    wordCloudWindow?.close()
    wordCloudWindow = null
    rosterWindow?.close()
    rosterWindow = null
    quizReviewWindow?.close()
    quizReviewWindow = null
  })
}

function setPresenterTopmost(enabled) {
  presenterTopmostEnabled = Boolean(enabled)
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.setAlwaysOnTop(enabled, TOPMOST_LEVEL, enabled ? CONTROL_RELATIVE_LEVEL : 0)
}

function reinforcePresenterTopmost() {
  if (
    !presenterTopmostEnabled
    || !mainWindow
    || mainWindow.isDestroyed()
    || mainWindow.isMinimized()
    || !mainWindow.isVisible()
    || reportWindow
    || (quizReviewWindow && !quizReviewWindow.isDestroyed())
  ) return
  mainWindow.setAlwaysOnTop(true, TOPMOST_LEVEL, CONTROL_RELATIVE_LEVEL)
  mainWindow.moveTop()
}

function bringControlToFront(focus = false) {
  if (!mainWindow || mainWindow.isDestroyed() || reportWindow || (quizReviewWindow && !quizReviewWindow.isDestroyed())) return

  if (mainWindow.isMinimized()) mainWindow.restore()
  if (focus) mainWindow.show()
  else mainWindow.showInactive()
  mainWindow.moveTop()
  if (focus) mainWindow.focus()
}

function showOverlayInactive() {
  if (overlayVisibilitySuppressed || !overlayWindow || overlayWindow.isDestroyed()) return

  overlayWindow.setAlwaysOnTop(true, TOPMOST_LEVEL, OVERLAY_RELATIVE_LEVEL)
  overlayWindow.showInactive()
  overlayWindow.moveTop()
}

function stopOverlayKeepAlive() {
  if (overlayKeepAliveTimer) clearInterval(overlayKeepAliveTimer)
  overlayKeepAliveTimer = null
}

function startOverlayKeepAlive() {
  stopOverlayKeepAlive()
  overlayKeepAliveTimer = setInterval(() => {
    // Raising windows on a timer cancels whatever native popup the teacher has
    // open: a <select> dropdown in the panel lives at most 750ms, which is why
    // every dropdown in the desktop app appeared to close the moment it opened.
    //
    // While the panel is the focused window there is nothing here to defend
    // against — it is already in front, and the slide deck this is fighting for
    // z-order is not the window being used. The tick resumes the instant focus
    // moves away, which is exactly when it matters.
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) return

    reinforcePresenterTopmost()
    if (overlayVisibilitySuppressed || !overlayWindow || overlayWindow.isDestroyed()) return
    followControlDisplay(false)
    showOverlayInactive()
  }, 750)
}

// The danmaku overlay follows the screen the controls are on.
//
// It used to be positioned once, when the session started, and then only
// re-checked inside the keep-alive tick — which returns early while the control
// panel has focus, so during a lesson it never ran. Drag the controls to the
// projector and the danmaku stayed on the laptop, flying for nobody. The
// capture path has never had this bug because it works the target display out
// afresh every time.
//
// Compares bounds rather than display ids, so a resolution change on the screen
// it is already on moves it too.
function followControlDisplay(animate = true) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  const targetDisplay = displayForBounds(safeBounds(mainWindow))
  if (!targetDisplay) return
  const wanted = overlayBoundsFor(targetDisplay.bounds, safeBounds(overlayWindow))
  if (wanted) overlayWindow.setBounds(wanted, animate)
}

// 'move' fires continuously while a window is dragged, and setBounds on another
// window during that is both wasteful and visibly jittery. Settle first.
let followTimer = null
function scheduleFollowControlDisplay() {
  if (followTimer) clearTimeout(followTimer)
  followTimer = setTimeout(() => {
    followTimer = null
    followControlDisplay()
  }, 150)
}

function closeOverlayWindow() {
  sentenceWallVisible = false
  stopOverlayKeepAlive()
  const target = overlayWindow
  overlayWindow = null
  if (target && !target.isDestroyed()) target.close()
}

function createOverlayWindow(sessionId) {
  closeOverlayWindow()
  overlayVisibilitySuppressed = false
  latestLotteryEvent = null
  const targetDisplay = displayForBounds(safeBounds(mainWindow))

  const nextOverlayWindow = new BrowserWindow({
    ...targetDisplay.bounds,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    focusable: false,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      contextIsolation: true,
      backgroundThrottling: false,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })
  overlayWindow = nextOverlayWindow
  configureWebContents(nextOverlayWindow)

  nextOverlayWindow.setIgnoreMouseEvents(true, { forward: true })
  nextOverlayWindow.setAlwaysOnTop(true, TOPMOST_LEVEL, OVERLAY_RELATIVE_LEVEL)
  nextOverlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  loadAppRoute(nextOverlayWindow, `/desktop-overlay/${sessionId}`)
  nextOverlayWindow.once('ready-to-show', () => {
    showOverlayInactive()
    startOverlayKeepAlive()
    setTimeout(bringControlToFront, 60)
  })
  nextOverlayWindow.on('closed', () => {
    if (overlayWindow === nextOverlayWindow) {
      overlayWindow = null
      stopOverlayKeepAlive()
    }
  })
}

function createReportWindow(sessionId, generate = false) {
  if (reportWindow && !reportWindow.isDestroyed()) {
    if (reportWindow.isMinimized()) reportWindow.restore()
    reportWindow.show()
    reportWindow.moveTop()
    reportWindow.focus()
    return
  }

  mainWindow?.hide()
  overlayVisibilitySuppressed = true
  overlayWindow?.hide()

  const reportPlacement = fitAndCentre(displayForBounds(safeBounds(mainWindow)).workArea, 1120, 820, 12)
  reportWindow = new BrowserWindow({
    ...reportPlacement,
    minWidth: 840,
    minHeight: 620,
    frame: false,
    show: false,
    resizable: true,
    maximizable: true,
    backgroundColor: '#f7f8fb',
    title: APP_PROFILE_ID === 'japanese' ? 'LingoAct 授業レポート' : 'LingoAct 課堂互動報告',
    icon: APP_WINDOW_ICON_PATH,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })

  applyTaskbarIdentity(reportWindow)
  configureWebContents(reportWindow)

  loadAppRoute(reportWindow, `/session-report/${sessionId}${generate ? '?generate=1' : ''}`)
  reportWindow.once('ready-to-show', () => {
    reportWindow?.show()
    reportWindow?.focus()
  })
  reportWindow.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    isQuitting = true
    app.quit()
  })
  reportWindow.on('closed', () => {
    reportWindow = null
  })
}

function createRosterWindow(sessionId) {
  if (rosterWindow && !rosterWindow.isDestroyed()) {
    // Minimised means it was put aside rather than finished with, so bring it
    // back instead of closing something the presenter cannot see.
    if (rosterWindow.isMinimized()) {
      rosterWindow.restore()
      rosterWindow.setAlwaysOnTop(true, TOPMOST_LEVEL, ROSTER_RELATIVE_LEVEL)
      rosterWindow.show()
      rosterWindow.moveTop()
      rosterWindow.focus()
      return
    }
    // Otherwise the count behaves like the toggle it looks like: a second click
    // puts the roster away again.
    rosterWindow.close()
    return
  }

  const control = safeBounds(mainWindow)
  const targetDisplay = displayForBounds(control)
  const area = targetDisplay.workArea
  const width = 380
  const height = Math.min(700, Math.max(400, area.height - 120))
  // Sits beside the control panel rather than over it, so the roster can stay
  // open while the presenter keeps working. Falls to the right only when there
  // is no room on the left.
  const gap = 12
  const leftX = control.x - width - gap
  const x = leftX >= area.x ? leftX : Math.min(control.x + control.width + gap, area.x + area.width - width)
  const y = Math.min(Math.max(control.y, area.y), area.y + area.height - height)

  rosterWindow = new BrowserWindow({
    width,
    height,
    x: Math.round(x),
    y: Math.round(y),
    minWidth: 260,
    minHeight: 280,
    frame: false,
    show: false,
    resizable: true,
    alwaysOnTop: true,
    backgroundColor: '#ffffff',
    title: APP_PROFILE_ID === 'japanese' ? 'LingoAct 参加者一覧' : 'LingoAct 線上名單',
    icon: APP_WINDOW_ICON_PATH,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })

  applyTaskbarIdentity(rosterWindow)
  configureWebContents(rosterWindow)
  rosterWindow.setAlwaysOnTop(true, TOPMOST_LEVEL, ROSTER_RELATIVE_LEVEL)

  loadAppRoute(rosterWindow, `/roster/${sessionId}`)
  rosterWindow.once('ready-to-show', () => {
    rosterWindow?.show()
    rosterWindow?.moveTop()
  })
  rosterWindow.on('closed', () => {
    rosterWindow = null
  })
}

function createWordCloudWindow(sessionId) {
  if (wordCloudWindow && !wordCloudWindow.isDestroyed()) {
    if (wordCloudWindow.isMinimized()) wordCloudWindow.restore()
    wordCloudWindow.setAlwaysOnTop(true, TOPMOST_LEVEL, WORD_CLOUD_RELATIVE_LEVEL)
    wordCloudWindow.show()
    wordCloudWindow.moveTop()
    wordCloudWindow.focus()
    return
  }

  const targetDisplay = displayForBounds(safeBounds(mainWindow))
  // Capped as it always was: a word cloud stretched across a 2560 wide
  // projector is mostly whitespace.
  const placement = fitAndCentre(
    targetDisplay.workArea,
    Math.min(1180, Math.max(860, targetDisplay.workArea.width - 120)),
    Math.min(780, Math.max(600, targetDisplay.workArea.height - 120)),
    12,
  )
  wordCloudWindow = new BrowserWindow({
    ...placement,
    minWidth: 760,
    minHeight: 520,
    frame: false,
    show: false,
    resizable: true,
    maximizable: true,
    alwaysOnTop: true,
    backgroundColor: '#0b1020',
    title: APP_PROFILE_ID === 'japanese' ? 'LingoAct ワードクラウド' : 'LingoAct 文字雲',
    icon: APP_WINDOW_ICON_PATH,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })

  applyTaskbarIdentity(wordCloudWindow)
  configureWebContents(wordCloudWindow)
  wordCloudWindow.setAlwaysOnTop(true, TOPMOST_LEVEL, WORD_CLOUD_RELATIVE_LEVEL)

  loadAppRoute(wordCloudWindow, `/word-cloud/${sessionId}`)
  wordCloudWindow.once('ready-to-show', () => {
    overlayVisibilitySuppressed = true
    overlayWindow?.hide()
    // The control panel and the QR go away entirely while the cloud is up. It
    // is a full-screen thing the whole room is looking at, and the panel sitting
    // on top of it is the presenter’s own workspace, not something the class
    // should be reading.
    mainWindow?.hide()
    wordCloudWindow?.show()
    wordCloudWindow?.moveTop()
    wordCloudWindow?.focus()
  })
  wordCloudWindow.on('closed', () => {
    wordCloudWindow = null
    overlayVisibilitySuppressed = false
    showOverlayInactive()
    // Focused, not merely shown: closing the cloud is the presenter asking for
    // the controls back, and they were hidden rather than sent behind, so they
    // return to whatever screen they were left on.
    setTimeout(() => bringControlToFront(true), 60)
  })
}

function createCustomQuizReviewWindow(sessionId, questionId, route = 'custom-quiz-review', query = '') {
  const title = route === 'reading-review' ? APP_PROFILE.displayName
    : APP_PROFILE_ID === 'japanese' ? 'LingoAct クイズの回答' : 'LingoAct 自訂測驗檢視'
  createDetailWindow(`/${route}/${sessionId}/${questionId}${query}`, title)
}

function createDetailWindow(route, title, projection = false) {
  const workArea = displayForBounds(safeBounds(mainWindow)).workArea
  const width = Math.round(workArea.width * 0.8)
  const height = Math.round(workArea.height * 0.8)
  const bounds = projection ? fitAndCentre(workArea, width, height)
    : fitAndCentre(workArea, Math.max(800, width), Math.max(600, height), 12)
  const minWidth = projection ? 0 : 760
  const minHeight = projection ? 0 : 520
  const loadDetail = (window) => {
    void loadAppRoute(window, route).catch((error) => {
      if (error?.code === 'ERR_ABORTED' || window.isDestroyed()) return
      writeDiagnostic({ event: 'detail-window-load-failed', message: error?.message })
      window.close()
    })
  }
  if (quizReviewWindow && !quizReviewWindow.isDestroyed()) {
    quizReviewWindow.setTitle(title)
    quizReviewWindow.setMinimumSize(minWidth, minHeight)
    quizReviewWindow.setBounds(bounds)
    loadDetail(quizReviewWindow)
    if (quizReviewWindow.isMinimized()) quizReviewWindow.restore()
    quizReviewWindow.show()
    quizReviewWindow.moveTop()
    quizReviewWindow.focus()
    return
  }

  overlayVisibilitySuppressed = true
  overlayWindow?.hide()
  mainWindow?.hide()

  const nextQuizReviewWindow = new BrowserWindow({
    ...bounds,
    minWidth,
    minHeight,
    frame: false,
    show: false,
    resizable: true,
    maximizable: true,
    alwaysOnTop: true,
    backgroundColor: '#f7f8fb',
    title,
    icon: APP_WINDOW_ICON_PATH,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })
  quizReviewWindow = nextQuizReviewWindow
  applyTaskbarIdentity(nextQuizReviewWindow)
  configureWebContents(nextQuizReviewWindow)
  nextQuizReviewWindow.setAlwaysOnTop(true, TOPMOST_LEVEL, QUIZ_REVIEW_RELATIVE_LEVEL)
  loadDetail(nextQuizReviewWindow)
  nextQuizReviewWindow.webContents.on('render-process-gone', () => {
    if (!nextQuizReviewWindow.isDestroyed()) nextQuizReviewWindow.close()
  })
  nextQuizReviewWindow.once('ready-to-show', () => {
    nextQuizReviewWindow.show()
    nextQuizReviewWindow.moveTop()
    nextQuizReviewWindow.focus()
  })
  nextQuizReviewWindow.on('closed', () => {
    if (quizReviewWindow === nextQuizReviewWindow) quizReviewWindow = null
    overlayVisibilitySuppressed = false
    showOverlayInactive()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show()
      mainWindow.moveTop()
      mainWindow.focus()
    }
  })
}

// A destroyed BrowserWindow still passes a truthy/non-null check, but calling
// any method on it (e.g. getBounds) throws. Route every bounds read through
// here so a window torn down mid-tick can never throw an uncaught exception.
function safeBounds(window) {
  return window && !window.isDestroyed() ? window.getBounds() : null
}

function displayForBounds(bounds) {
  return screen.getDisplayMatching(bounds || safeBounds(mainWindow) || screen.getPrimaryDisplay().bounds)
}

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(value, maximum))
}

function setControlBounds(expanded, snapToTopRight = false, settingsOpen = false) {
  if (!mainWindow || mainWindow.isDestroyed()) return

  const size = settingsOpen ? CONTROL_WITH_SETTINGS : expanded ? CONTROL_EXPANDED : CONTROL_COLLAPSED
  const current = lastControlBounds || safeBounds(mainWindow) || screen.getPrimaryDisplay().workArea
  const display = displayForBounds(current)
  const workArea = display.workArea
  const width = Math.min(size.width, workArea.width - WINDOW_MARGIN * 2)
  const height = Math.min(size.height, workArea.height - WINDOW_MARGIN * 2)
  const right = snapToTopRight ? workArea.x + workArea.width - WINDOW_MARGIN : current.x + current.width
  const x = clamp(right - width, workArea.x + WINDOW_MARGIN, workArea.x + workArea.width - width - WINDOW_MARGIN)
  const y = snapToTopRight
    ? workArea.y + WINDOW_MARGIN
    : clamp(current.y, workArea.y + WINDOW_MARGIN, workArea.y + workArea.height - height - WINDOW_MARGIN)

  const bounds = { x, y, width, height }
  mainWindow.setBounds(bounds, true)
  lastControlBounds = bounds
}

function captureFromDesktop(displayId) {
  if (process.platform !== 'win32') return captureSources(electron, displayId)
  return captureInWorker({
    executable: process.execPath,
    appPath: app.isPackaged ? undefined : app.getAppPath(),
    displayId,
  })
}

ipcMain.handle('window:presenter-mode', (_event, sessionId) => {
  if (!mainWindow) return
  requireUuid(sessionId)
  setPresenterTopmost(true)
  setControlBounds(false, true)
  createOverlayWindow(sessionId)
})

function fromPresenterHome(event) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return false
  const senderUrl = event.sender.getURL()
  return Boolean(senderUrl && event.senderFrame === event.sender.mainFrame && new URL(senderUrl).hash.split('?')[0] === '#/presenter/new')
}

registerDesktopUpdates({
  app, ipcMain, shell,
  profile: APP_PROFILE_ID,
  productName: packageMetadata.productName,
  portable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
  fromHome: fromPresenterHome,
})

ipcMain.handle('update:backend-revision', (event, ref, key) => {
  if (!fromPresenterHome(event)) throw new Error('請回到首頁再檢查課堂功能。')
  return fetchBackendRevision(ref, key)
})

ipcMain.handle('diagnostics:write', (_event, details) => {
  writeDiagnostic(details)
})

// The Supabase Management API sends no CORS headers, so the renderer cannot call
// it. Proxy those requests through the main process, which is not subject to
// CORS — restricted to that one host so this cannot become a general fetch hole.
ipcMain.handle('supabase:management', async (_event, request) => {
  const { path: requestPath, method = 'GET', token, json, files, metadata } = request || {}
  if (typeof requestPath !== 'string' || !requestPath.startsWith('/v1/projects/')) {
    return { ok: false, status: 0, body: 'Refused: unsupported management path.' }
  }
  if (typeof token !== 'string' || !token) {
    return { ok: false, status: 0, body: 'Refused: missing token.' }
  }

  let body
  const headers = { Authorization: `Bearer ${token}` }
  if (Array.isArray(files)) {
    const form = new FormData()
    form.append('metadata', JSON.stringify(metadata || {}))
    for (const file of files) {
      form.append('file', new File([file.contents], file.name))
    }
    body = form
  } else if (json !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(json)
  }

  try {
    const response = await fetch(`https://api.supabase.com${requestPath}`, { method, headers, body })
    return { ok: response.ok, status: response.status, body: await response.text() }
  } catch (error) {
    return { ok: false, status: 0, body: error instanceof Error ? error.message : 'request failed' }
  }
})


// Cutting a font down to one clip's characters.
//
// This runs here rather than in an Edge Function because the source face is
// 17 MB: shipping it to a server and back for every clip would cost more than
// the class ever downloads. The teacher's machine already has it, harfbuzz
// takes about 130 ms, and what leaves the building is the ~20 KB the students
// actually need.
//
// The subset keeps the font's IVS table, which is the whole point — the
// transcript selects readings with variation selectors, and a subset that
// dropped them would silently render every polyphonic character with its
// default reading.
const bopomofoFontPath = () => (
  app.isPackaged
    ? path.join(process.resourcesPath, 'fonts', 'BpmfZihiKaiStd-Regular.ttf')
    : path.join(__dirname, '..', 'resources', 'fonts', 'BpmfZihiKaiStd-Regular.ttf')
)

ipcMain.handle('bopomofo:subset', async (_event, text) => {
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, message: '沒有要嵌入字型的文字。' }
  }
  const fontPath = bopomofoFontPath()
  if (!fs.existsSync(fontPath)) {
    return { ok: false, message: '找不到注音字型檔，請執行 node scripts/fetch-bopomofo-font.mjs。' }
  }
  try {
    const subsetFont = require('subset-font')
    const source = fs.readFileSync(fontPath)
    const subset = await subsetFont(source, text, { targetFormat: 'woff2' })
    return { ok: true, woff2: subset.toString('base64'), bytes: subset.length }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '字型子集化失敗。' }
  }
})

let sentenceWallVisible = false
ipcMain.handle('window:set-expanded', (_event, expanded, settingsOpen = false, interactiveOpen = false) => {
  // Reapplying always-on-top closes native Windows select popups. Temporarily
  // suspend the presenter topmost reinforcement while settings are interactive.
  setPresenterTopmost(!(settingsOpen || interactiveOpen))
  setControlBounds(sentenceWallVisible ? false : Boolean(expanded), sentenceWallVisible, sentenceWallVisible ? false : settingsOpen)
  setTimeout(() => bringControlToFront(false), 30)
})

ipcMain.handle('sentence-wall:set-visible', (event, visible) => {
  if (!overlayWindow || event.sender !== overlayWindow.webContents) return
  const nextVisible = Boolean(visible)
  // The overlay reports its initial hidden state when a class opens. Only
  // expand the controls when a visible sentence wall actually closes.
  if (nextVisible === sentenceWallVisible) return
  sentenceWallVisible = nextVisible
  setControlBounds(!sentenceWallVisible, sentenceWallVisible)
  if (!sentenceWallVisible) bringControlToFront(false)
})

ipcMain.handle('lottery:set-interactive', (_event, enabled) => {
  if (!overlayWindow || overlayWindow.isDestroyed()) return
  const interactive = Boolean(enabled)
  overlayWindow.setFocusable(interactive)
  overlayWindow.setIgnoreMouseEvents(!interactive, { forward: !interactive })
  if (interactive) {
    overlayWindow.setAlwaysOnTop(true, TOPMOST_LEVEL, OVERLAY_RELATIVE_LEVEL)
    overlayWindow.show()
    overlayWindow.focus()
  } else {
    overlayWindow.setFocusable(false)
    showOverlayInactive()
    setTimeout(bringControlToFront, 60)
  }
})

ipcMain.handle('lottery:show', (_event, lotteryEvent) => {
  if (!overlayWindow || overlayWindow.isDestroyed() || !lotteryEvent?.id) return
  latestLotteryEvent = lotteryEvent
  overlayWindow.webContents.send('lottery:event', lotteryEvent)
})

ipcMain.handle('lottery:get-latest', () => latestLotteryEvent)

ipcMain.handle('window:minimize', (event) => {
  BrowserWindow.fromWebContents(event.sender)?.minimize()
})
ipcMain.handle('window:close', (event) => {
  const targetWindow = BrowserWindow.fromWebContents(event.sender)
  if (!targetWindow) return
  // Only the control panel closing ends the class. Every auxiliary view just
  // goes away — listing them individually meant each new window quit the whole
  // app until someone remembered to add it here.
  if (targetWindow !== mainWindow) {
    targetWindow.close()
    return
  }
  app.quit()
})
ipcMain.handle('window:open-session-report', (_event, sessionId, generate = false) => {
  requireUuid(sessionId)
  createReportWindow(sessionId, Boolean(generate))
})
ipcMain.handle('window:return-from-session-report', async (event) => {
  const targetWindow = BrowserWindow.fromWebContents(event.sender)
  if (!targetWindow || targetWindow !== reportWindow) return false

  reportWindow = null
  targetWindow.destroy()
  closeOverlayWindow()
  setPresenterTopmost(false)

  if (mainWindow && !mainWindow.isDestroyed()) {
    await loadAppRoute(mainWindow, '/presenter/new')
    mainWindow.show()
    mainWindow.moveTop()
    mainWindow.focus()
  }
  return true
})
ipcMain.handle('window:open-roster', (_event, sessionId) => {
  createRosterWindow(sessionId)
})

ipcMain.handle('window:open-word-cloud', (_event, sessionId) => {
  requireUuid(sessionId)
  createWordCloudWindow(sessionId)
})
ipcMain.handle('window:open-custom-quiz-review', (_event, sessionId, questionId) => {
  requireUuid(sessionId)
  requireUuid(questionId, 'question')
  createCustomQuizReviewWindow(sessionId, questionId)
})
ipcMain.handle('window:open-reading-review', (_event, sessionId, questionId) => {
  requireUuid(sessionId)
  requireUuid(questionId, 'question')
  createCustomQuizReviewWindow(sessionId, questionId, 'reading-review')
})
ipcMain.handle('window:open-hotspot-review', (_event, sessionId, questionId) => {
  requireUuid(sessionId)
  requireUuid(questionId, 'question')
  createCustomQuizReviewWindow(sessionId, questionId, 'hotspot-review')
})
ipcMain.handle('window:open-join-display', (event, joinUrl, locale) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
    || event.senderFrame !== event.sender.mainFrame
    || !/^#\/presenter\/[a-f\d-]{36}(?:\?|$)/i.test(new URL(event.sender.getURL()).hash)) return
  const url = typeof joinUrl === 'string' && joinUrl.length <= 2048 ? URL.parse(joinUrl) : null
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid classroom join URL.')
  const search = new URLSearchParams({ url: url.href, locale: typeof locale === 'string' ? locale : '' })
  createDetailWindow('/join-display?' + search, APP_PROFILE.displayName, true)
})

ipcMain.handle('window:open-submission-review', (_event, sessionId, questionId, responseId) => {
  requireUuid(sessionId)
  requireUuid(questionId, 'question')
  if (responseId) requireUuid(responseId, 'response')
  const query = responseId ? '?' + new URLSearchParams({ responseId }) : ''
  createCustomQuizReviewWindow(sessionId, questionId, 'submission-review', query)
})
ipcMain.handle('window:open-board-review', (_event, sessionId, questionId) => {
  requireUuid(sessionId)
  requireUuid(questionId, 'question')
  createCustomQuizReviewWindow(sessionId, questionId, 'board-review')
})

ipcMain.handle('capture:list', () => captureFromDesktop())

ipcMain.handle('capture:selection-content-bounds', () => {
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error('Screen selection window is unavailable.')
  return mainWindow.getContentBounds()
})

let capturePending = false
ipcMain.handle('capture:start-selection', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) throw new Error('LingoAct presenter window is unavailable.')
  if (capturePending) throw new Error('Screen capture is already in progress.')

  const presenter = mainWindow
  lastControlBounds = presenter.getBounds()
  const targetDisplay = displayForBounds(lastControlBounds)
  capturePending = true
  try {
    presenter.hide()
    overlayVisibilitySuppressed = true
    overlayWindow?.hide()
    await new Promise((resolve) => setTimeout(resolve, 160))

    const capture = await captureFromDesktop(targetDisplay.id)
    if (presenter.isDestroyed()) throw new Error('The presenter window was closed.')
    const currentDisplay = screen.getAllDisplays().find(display => display.id === targetDisplay.id)
    if (!currentDisplay || ['x', 'y', 'width', 'height'].some(key => currentDisplay.bounds[key] !== capture.displayBounds[key])
      || currentDisplay.scaleFactor !== targetDisplay.scaleFactor) {
      throw new Error('The display changed while capturing the screen.')
    }
    presenter.setBounds(capture.displayBounds)
    presenter.show()
    presenter.focus()
    return capture
  } catch (error) {
    writeDiagnostic({ event: 'screen-capture-failed', platform: process.platform, reason: error.message })
    overlayVisibilitySuppressed = false
    if (!presenter.isDestroyed()) {
      setControlBounds(true)
      bringControlToFront(true)
      showOverlayInactive()
    }
    throw error
  } finally {
    capturePending = false
  }
})

ipcMain.handle('capture:finish-selection', (_event, expanded = true) => {
  setControlBounds(Boolean(expanded))
  overlayVisibilitySuppressed = false
  bringControlToFront(true)
  showOverlayInactive()
  setTimeout(() => {
    showOverlayInactive()
    bringControlToFront(false)
  }, 120)
})

app.whenReady().then(() => {
  createWindow()

  if (isSmokeTest) {
    const timeout = setTimeout(() => {
      console.error('LingoAct smoke test timed out before the presenter loaded.')
      app.exit(1)
    }, 15_000)
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const portable = await mainWindow.webContents.executeJavaScript('window.lingoActDesktop?.portableBackend')
        const expected = readPortableConfig(PORTABLE_CONFIG_DIRECTORY)
        if (!portable || JSON.stringify(portable) !== JSON.stringify(expected)) throw new Error('Portable configuration did not reach the renderer.')
        const update = await mainWindow.webContents.executeJavaScript('window.lingoActDesktop?.updateInfo')
        if (update?.version !== app.getVersion()) throw new Error('The packaged version did not reach the update screen.')
        if (process.platform === 'win32' && update.supported && !fs.existsSync(path.join(__dirname, 'installWindowsUpdate.ps1'))) {
          throw new Error('The packaged Windows update helper is missing.')
        }
        clearTimeout(timeout)
        if (process.platform === 'win32') {
          // A missing display exercises the packaged worker boundary without
          // depending on the CI runner having an unlocked desktop to capture.
          await require('node:assert/strict').rejects(
            captureFromDesktop(Number.MIN_SAFE_INTEGER),
            /The selected display is no longer available/,
          )
          console.log('LINGOACT_CAPTURE_WORKER_SMOKE_TEST_OK')
        }
        console.log(`LINGOACT_SMOKE_TEST_OK platform=${process.platform} profile=${APP_PROFILE_ID} portable=${portable.enabled} project=${portable.config?.ref || 'none'}`)
        app.quit()
      } catch (error) {
        clearTimeout(timeout)
        logFatalError('smoke-test', error)
        app.exit(1)
      }
    })
    return
  }

  for (const eventName of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(eventName, () => {
      // A screen that has just appeared, gone, or changed resolution can leave
      // the overlay sized for a layout that no longer exists.
      followControlDisplay()
      showOverlayInactive()
    })
  }

  app.on('activate', () => {
    if (reportWindow && !reportWindow.isDestroyed()) {
      reportWindow.show()
      reportWindow.focus()
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      bringControlToFront(true)
    } else {
      createWindow()
    }
  })
}).catch((error) => {
  logFatalError('startup', error)
  app.exit(1)
})

app.on('before-quit', () => {
  isQuitting = true
  stopOverlayKeepAlive()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
