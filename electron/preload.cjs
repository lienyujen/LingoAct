const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('lingoActDesktop', {
  isDesktop: true,
  platform: process.platform,
  updateInfo: ipcRenderer.sendSync('update:info'),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: (version) => ipcRenderer.invoke('update:install', version),
  readBackendRevision: (ref, key) => ipcRenderer.invoke('update:backend-revision', ref, key),
  portableBackend: ipcRenderer.sendSync('config:portable-read'),
  savePortableBackend: (config) => ipcRenderer.sendSync('config:portable-save', config),
  enterPresenterMode: (sessionId) => ipcRenderer.invoke('window:presenter-mode', sessionId),
  setPresenterExpanded: (expanded, settingsOpen = false, interactiveOpen = false) => ipcRenderer.invoke('window:set-expanded', expanded, settingsOpen, interactiveOpen),
  setLotteryInteraction: (enabled) => ipcRenderer.invoke('lottery:set-interactive', enabled),
  setSentenceWallVisible: (visible) => ipcRenderer.invoke('sentence-wall:set-visible', visible),
  showLottery: (event) => ipcRenderer.invoke('lottery:show', event),
  getLatestLottery: () => ipcRenderer.invoke('lottery:get-latest'),
  onLottery: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('lottery:event', listener)
    return () => ipcRenderer.removeListener('lottery:event', listener)
  },
  openSessionReport: (sessionId, generate = false) => ipcRenderer.invoke('window:open-session-report', sessionId, generate),
  returnFromSessionReport: () => ipcRenderer.invoke('window:return-from-session-report'),
  openWordCloud: (sessionId) => ipcRenderer.invoke('window:open-word-cloud', sessionId),
  openRoster: (sessionId) => ipcRenderer.invoke('window:open-roster', sessionId),
  openCustomQuizReview: (sessionId, questionId) => ipcRenderer.invoke('window:open-custom-quiz-review', sessionId, questionId),
  openReadingReview: (sessionId, questionId) => ipcRenderer.invoke('window:open-reading-review', sessionId, questionId),
  openHotspotReview: (sessionId, questionId) => ipcRenderer.invoke('window:open-hotspot-review', sessionId, questionId),
  openJoinDisplay: (joinUrl, locale) => ipcRenderer.invoke('window:open-join-display', joinUrl, locale),
  openSubmissionReview: (sessionId, questionId, responseId) => ipcRenderer.invoke('window:open-submission-review', sessionId, questionId, responseId),
  openBoardReview: (sessionId, questionId) => ipcRenderer.invoke('window:open-board-review', sessionId, questionId),
  subsetBopomofoFont: (text) => ipcRenderer.invoke('bopomofo:subset', text),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  close: () => ipcRenderer.invoke('window:close'),
  listCaptureSources: () => ipcRenderer.invoke('capture:list'),
  startCaptureSelection: () => ipcRenderer.invoke('capture:start-selection'),
  captureSelectionContentBounds: () => ipcRenderer.invoke('capture:selection-content-bounds'),
  finishCaptureSelection: (expanded) => ipcRenderer.invoke('capture:finish-selection', expanded),
  logDiagnostic: (details) => ipcRenderer.invoke('diagnostics:write', details),
  supabaseManagement: (request) => ipcRenderer.invoke('supabase:management', request),
})
