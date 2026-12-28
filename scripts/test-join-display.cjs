const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { fitAndCentre } = require('../electron/windowPlacement.cjs')

const source = fs.readFileSync(path.join(__dirname, '../electron/main.cjs'), 'utf8').replaceAll('\r\n', '\n')
const start = source.indexOf('function createDetailWindow(')
const end = source.indexOf('\n}\n', start) + 3

async function verifyProjection(controlsOpen, failLoad) {
  const workArea = { x: -1920, y: 40, width: 1920, height: 1040 }
  const events = new Map()
  const calls = []
  let options
  const presenter = {
    controlsOpen, isDestroyed: () => false, moveTop() {}, focus() {},
    hide() { calls.push('hide presenter') }, show() { calls.push('show presenter') },
  }
  const detail = {
    isDestroyed: () => false, setAlwaysOnTop() {}, webContents: { on() {} },
    on(event, listener) { events.set(event, listener) },
    once(event, listener) { events.set(event, listener) },
    close() { events.get('closed')() },
  }
  const context = {
    __dirname, path, fitAndCentre, mainWindow: presenter, quizReviewWindow: null,
    overlayWindow: { hide() { calls.push('hide overlay') } }, overlayVisibilitySuppressed: false,
    safeBounds: win => { assert.equal(win, presenter); return workArea },
    displayForBounds: bounds => { assert.equal(bounds, workArea); return { workArea } },
    BrowserWindow: function (input) { options = input; return detail },
    applyTaskbarIdentity() {}, configureWebContents() {}, writeDiagnostic() {},
    showOverlayInactive() { calls.push('show overlay') },
    async loadAppRoute(window, route) {
      assert.equal(window, detail)
      assert.match(route, /^\/join-display\?/)
      if (failLoad) throw new Error('fixture load failure')
    },
    TOPMOST_LEVEL: 'floating', QUIZ_REVIEW_RELATIVE_LEVEL: 1, APP_WINDOW_ICON_PATH: '',
  }
  vm.runInNewContext(source.slice(start, end), context)
  context.createDetailWindow('/join-display?url=https%3A%2F%2Fexample.test', '加入場次', true)
  assert.deepEqual([options.x, options.y, options.width, options.height], [-1728, 144, 1536, 832])
  assert.deepEqual(calls, ['hide overlay', 'hide presenter'])
  assert.equal(context.overlayVisibilitySuppressed, true)
  if (failLoad) await Promise.resolve()
  else detail.close()
  assert.deepEqual(calls, ['hide overlay', 'hide presenter', 'show overlay', 'show presenter'])
  assert.equal(context.overlayVisibilitySuppressed, false)
  assert.equal(context.quizReviewWindow, null)
  assert.equal(presenter.controlsOpen, controlsOpen)
}

Promise.all([verifyProjection(false, false), verifyProjection(true, false), verifyProjection(true, true)])
  .then(() => console.log('PASS: QR projection fits the presenter monitor and restores both presenter states, including on load failure'))
  .catch(error => { console.error(error); process.exitCode = 1 })
