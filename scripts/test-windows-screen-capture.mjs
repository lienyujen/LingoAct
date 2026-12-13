import assert from 'node:assert/strict'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { captureInWorker, captureSources } from '../electron/screenCapture.cjs'
import { captureWithGdi, createWindowsCapture } from '../electron/windowsScreenCapture.cjs'

test('capture serializes only the selected monitor at the requested display scale', async () => {
  const first = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }
  const second = { id: 2, bounds: { x: -2560, y: 0, width: 2560, height: 1440 }, size: { width: 2560, height: 1440 }, scaleFactor: 1.5 }
  const thumbnail = {
    isEmpty: () => false,
    getSize: () => ({ width: 3840, height: 2160 }),
    toDataURL: () => 'data:image/png;base64,test',
  }
  const result = await captureSources({
    screen: { getAllDisplays: () => [first, second] },
    desktopCapturer: { getSources: async (options) => {
      assert.deepEqual(options, {
        types: ['screen'], thumbnailSize: { width: 3840, height: 2160 }, fetchWindowIcons: false,
      })
      return [
        { display_id: '2', id: 'screen:0:0', name: 'Second', thumbnail },
        { display_id: '1', id: 'screen:1:0', thumbnail: { toDataURL: () => assert.fail('Encoded the wrong display') } },
      ]
    } },
  }, 2)
  assert.deepEqual(result.displayBounds, second.bounds)
  assert.equal(result.width, 3840)
  assert.equal(result.displayId, '2')
})

test('an isolated capture process can return a screenshot, exit unexpectedly or time out', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lingoact-capture-test-'))
  const appPath = path.join(directory, 'worker.cjs')
  try {
    await writeFile(appPath, `
      const { writeFileSync } = require('node:fs')
      const { join } = require('node:path')
      const [flag, directory, display] = process.argv.slice(2)
      if (flag !== '--lingoact-screen-capture') process.exit(2)
      if (display === '2') process.exit(7)
      if (display === '3') setInterval(() => {}, 1000)
      else writeFileSync(join(directory, 'result.json'), JSON.stringify({ capture: { display } }))
    `)
    const executable = process.execPath
    assert.deepEqual(await captureInWorker({ executable, appPath, displayId: 1 }), { display: '1' })
    await assert.rejects(captureInWorker({ executable, appPath, displayId: 2 }), /capture process exited \(7\)/)
    await assert.rejects(captureInWorker({ executable, appPath, displayId: 3, timeout: 250 }), /capture timed out/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('an Electron crash switches only that monitor to the working Windows fallback', async () => {
  const nativeCalls = [], gdiCalls = [], diagnostics = []
  const capture = createWindowsCapture(
    async id => {
      nativeCalls.push(id)
      if (id === 1) throw new Error('The screen capture process exited (3221226505).')
      return 'electron-image'
    },
    async id => {
      gdiCalls.push(id)
      return 'gdi-image'
    },
    event => diagnostics.push(event),
  )
  assert.equal(await capture(1), 'gdi-image')
  assert.equal(await capture(1), 'gdi-image')
  assert.equal(await capture(2), 'electron-image')
  assert.deepEqual(nativeCalls, [1, 2])
  assert.deepEqual(gdiCalls, [1, 1])
  assert.deepEqual(diagnostics.map(event => event.event), ['screen-capture-fallback', 'screen-capture-fallback-succeeded'])
  assert.match(diagnostics[0].reason, /3221226505/)
})

test('Windows fallback passes physical coordinates and returns the original display bounds', async () => {
  const display = { id: 2, label: 'Monitor', bounds: { x: -1920, y: -80, width: 1920, height: 1080 } }
  let temporaryFile
  const result = await captureWithGdi({
    getAllDisplays: () => [display],
    dipToScreenRect(window, bounds) {
      assert.equal(window, null)
      assert.equal(bounds, display.bounds)
      return { x: -2400, y: -100, width: 2400, height: 1350 }
    },
  }, 2, async (executable, args, options) => {
    assert.match(executable, /WindowsPowerShell.*powershell\.exe$/i)
    assert.match(Buffer.from(args.at(-1), 'base64').toString('utf16le'), /CopyFromScreen/)
    assert.equal(options.env.LINGOACT_CAPTURE_X, '-2400')
    assert.equal(options.env.LINGOACT_CAPTURE_Y, '-100')
    assert.equal(options.env.LINGOACT_CAPTURE_WIDTH, '2400')
    assert.equal(options.env.LINGOACT_CAPTURE_HEIGHT, '1350')
    const png = Buffer.alloc(24)
    Buffer.from('89504e470d0a1a0a', 'hex').copy(png)
    png.writeUInt32BE(2400, 16)
    png.writeUInt32BE(1350, 20)
    temporaryFile = options.env.LINGOACT_CAPTURE_FILE
    await writeFile(temporaryFile, png)
  })
  assert.deepEqual(result.displayBounds, display.bounds)
  assert.equal(result.width, 2400)
  assert.equal(result.height, 1350)
  assert.match(result.thumbnailDataUrl, /^data:image\/png;base64,/)
  await assert.rejects(access(temporaryFile), { code: 'ENOENT' })
})
