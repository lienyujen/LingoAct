import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { backendRevision, backendUpdatePlan } from '../supabase/functions/_shared/backend-revision.ts'

const require = createRequire(import.meta.url)
const { downloadRelease, selectRelease, fetchBackendRevision } = require('../electron/desktopUpdates.cjs')
const huayu = 'LingoAct-Huayu.zip'
const bytes = 'fixture'
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
function release(tag, name = huayu) {
  return {
    tag_name: tag, draft: false, prerelease: false,
    assets: [{ name, state: 'uploaded', size: bytes.length, digest, browser_download_url: `https://github.com/lienyujen/LingoAct/releases/download/${tag}/${name}` }],
  }
}

test('desktop updates choose the latest stable release for the installed edition and platform', () => {
  const releases = [
    { ...release('v1.0.15'), draft: true },
    { ...release('v1.0.14'), prerelease: true },
    release('v1.0.13', 'LingoAct-English.zip'),
    release('v1.0.12', 'LingoAct-Huayu.dmg'),
    release('v1.0.9'),
    release('v1.0.10'),
  ]
  assert.equal(selectRelease(releases, '1.0.8', huayu).version, '1.0.10')
  assert.equal(selectRelease(releases, '1.0.10', huayu), null)
  assert.equal(selectRelease(releases, '1.0.10', 'LingoAct-Huayu.dmg').version, '1.0.12')
  releases.at(-1).assets[0].browser_download_url = 'https://untrusted.example/fake.zip'
  assert.equal(selectRelease(releases, '1.0.8', huayu).version, '1.0.9')
})

test('an update requires the published size and digest before installation', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'lingoact-download-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const candidate = selectRelease([release('v1.0.10')], '1.0.9', huayu)
  await downloadRelease(candidate, path.join(directory, 'ok.zip'), async () => new Response(bytes))
  assert.equal(await readFile(path.join(directory, 'ok.zip'), 'utf8'), bytes)
  await assert.rejects(downloadRelease(candidate, path.join(directory, 'wrong-size.zip'), async () => new Response('too long')), /大小/)
  await assert.rejects(downloadRelease(candidate, path.join(directory, 'wrong-digest.zip'), async () => new Response('corrupt')), /驗證失敗/)
})

test('backend work is selected by the installed revision rather than desktop version', () => {
  const originalExamLayout = '原卷圖文題組與配分'
  const originalExamFeedback = '原卷學生總評'
  const originalSurvey = '原問卷照派'
  const localizedQuiz = '多語測驗及程度設定'
  assert.deepEqual(backendUpdatePlan(0), {
    functions: ['presenter-action', 'participant-action', 'analyze-question', 'analyze-session'], schema: true,
    features: ['拍照描述', '自訂測驗', '口語表達', '圖上點選', '分組加分', '檔案分享', '問卷', '同名裝置重新合併', '自訂測驗預覽', '自訂測驗素材', '原卷重派', '混合題型與出題方向', '原卷 AI 補答', originalExamLayout, originalExamFeedback, originalSurvey, localizedQuiz],
  })
  assert.deepEqual(backendUpdatePlan(3), { functions: ['presenter-action', 'participant-action', 'analyze-session'], schema: true, features: ['自訂測驗預覽', '自訂測驗素材', '原卷重派', '混合題型與出題方向', '原卷 AI 補答', originalExamLayout, originalExamFeedback, originalSurvey, localizedQuiz] })
  assert.deepEqual(backendUpdatePlan(4), { functions: ['presenter-action', 'participant-action', 'analyze-session'], schema: true, features: ['自訂測驗素材', '原卷重派', '混合題型與出題方向', '原卷 AI 補答', originalExamLayout, originalExamFeedback, originalSurvey, localizedQuiz] })
  assert.deepEqual(backendUpdatePlan(5), { functions: ['presenter-action', 'participant-action', 'analyze-session'], schema: true, features: ['原卷重派', '混合題型與出題方向', '原卷 AI 補答', originalExamLayout, originalExamFeedback, originalSurvey, localizedQuiz] })
  assert.deepEqual(backendUpdatePlan(6), { functions: ['presenter-action', 'participant-action', 'analyze-session'], schema: false, features: ['混合題型與出題方向', '原卷 AI 補答', originalExamLayout, originalExamFeedback, originalSurvey, localizedQuiz] })
  assert.deepEqual(backendUpdatePlan(7), { functions: ['presenter-action', 'participant-action', 'analyze-session'], schema: false, features: ['原卷 AI 補答', originalExamLayout, originalExamFeedback, originalSurvey, localizedQuiz] })
  assert.deepEqual(backendUpdatePlan(8), { functions: ['presenter-action', 'participant-action', 'analyze-session'], schema: false, features: [originalExamLayout, originalExamFeedback, originalSurvey, localizedQuiz] })
  assert.deepEqual(backendUpdatePlan(9), { functions: ['participant-action', 'presenter-action', 'analyze-session'], schema: false, features: [originalExamFeedback, originalSurvey, localizedQuiz] })
  assert.deepEqual(backendUpdatePlan(10), { functions: ['presenter-action', 'participant-action', 'analyze-session'], schema: false, features: [originalSurvey, localizedQuiz] })
  assert.deepEqual(backendUpdatePlan(11), { functions: ['presenter-action', 'participant-action'], schema: false, features: [localizedQuiz] })
  const upToDate = { functions: [], schema: false, features: [] }
  assert.deepEqual(backendUpdatePlan(backendRevision), upToDate)
  assert.deepEqual(backendUpdatePlan(backendRevision + 1), upToDate)
})

test('legacy backend detection requires a LingoAct project and treats service failures separately', async () => {
  const ref = 'abcdefghijklmnopqrst'
  const key = 'sb_publishable_test_public_key'
  const calls = []
  const query = (fingerprintStatus) => async (url, options) => {
    calls.push(url)
    assert.equal(options.headers.apikey, key)
    return url.includes('/functions/')
      ? Response.json({ code: 'NOT_FOUND' }, { status: 404 })
      : Response.json([], { status: fingerprintStatus })
  }
  assert.equal(await fetchBackendRevision(ref, key, query(200)), 0)
  assert.match(calls[1], /\/rest\/v1\/sessions.*&limit=0$/)
  await assert.rejects(fetchBackendRevision(ref, key, query(400)), /無法辨識/)
  await assert.rejects(fetchBackendRevision(ref, key, async () => Response.json({}, { status: 503 })), /503/)
  assert.equal(await fetchBackendRevision(ref, key, async () => Response.json({ product: 'LingoAct', revision: 3 })), 3)
})

test('backend update uses the selected project and records its version only after deploying changed functions', async () => {
  const { createServer } = await import('vite')
  const previousWindow = globalThis.window
  const ref = 'abcdefghijklmnopqrst'
  const key = 'sb_publishable_test_public_key'
  const config = { ref, key, url: `https://${ref}.supabase.co` }
  const calls = []
  let installed = 0
  let failParticipant = true
  globalThis.window = {
    location: { hash: '#/presenter/new' },
    localStorage: { getItem: () => null },
    lingoActDesktop: {
      readBackendRevision: async (target, publicKey) => {
        assert.equal(target, ref)
        assert.equal(publicKey, key)
        return installed
      },
      supabaseManagement: async (request) => {
        assert.equal(request.token, 'fixture-token')
        assert.equal(request.method, 'POST')
        if (request.path.endsWith('/database/query')) {
          calls.push('schema')
          return { ok: true, status: 200, body: '[]' }
        }
        if (request.path.endsWith('/cli/login-role')) return { ok: true, status: 200, body: '{}' }
        assert.match(request.path, new RegExp(`^/v1/projects/${ref}/functions/deploy\\?slug=`))
        const slug = request.path.split('slug=')[1]
        calls.push(slug)
        assert.ok(request.files.some((entry) => entry.name === `supabase/functions/${slug}/index.ts`))
        if (slug === 'participant-action' && failParticipant) return { ok: false, status: 403, body: '{"message":"Permission denied"}' }
        if (slug === 'backend-update-status') installed = backendRevision
        return { ok: true, status: 200, body: '{}' }
      },
    },
  }
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } })
  try {
    const { updateBackend, deployableFunctions } = await server.ssrLoadModule('/src/lib/backendDeploy.ts')
    assert.equal(deployableFunctions.at(-1), 'backend-update-status')
    await assert.rejects(updateBackend(config, 'fixture-token', () => {}), /Permission denied/)
    assert.equal(installed, 0)
    assert.deepEqual(calls.splice(0), ['schema', 'presenter-action', 'participant-action'])
    failParticipant = false
    await updateBackend(config, 'fixture-token', () => {})
    assert.deepEqual(calls.splice(0), ['schema', 'presenter-action', 'participant-action', 'analyze-question', 'analyze-session', 'backend-update-status'])
    await updateBackend(config, 'fixture-token', () => {})
    assert.deepEqual(calls, [])
  } finally {
    await server.close()
    globalThis.window = previousWindow
  }
})

test('the Windows helper waits for the app to exit, replaces program files and preserves .env', { skip: process.platform !== 'win32', timeout: 30_000 }, async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'lingoact-update-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const install = path.join(directory, '華語班')
  const updateDir = path.join(directory, 'job')
  await mkdir(path.join(install, 'resources'), { recursive: true })
  await mkdir(updateDir)
  const executable = path.join(install, 'LingoAct-Huayu.exe')
  const oldEnv = 'VITE_SUPABASE_URL=https://example.supabase.co\r\n'
  await writeFile(executable, 'old binary')
  await writeFile(path.join(install, 'resources', 'app.asar'), 'old resources')
  await writeFile(path.join(install, '.env'), oldEnv)
  await writeFile(path.join(install, 'teacher-notes.txt'), 'teacher file')
  const archive = path.join(updateDir, 'LingoAct-Huayu.zip')
  const app = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], { windowsHide: true })
  t.after(() => app.kill())
  await writeFile(path.join(updateDir, 'job.json'), JSON.stringify({ archive, executable, pid: app.pid }))
  const installer = await readFile(new URL('../electron/installWindowsUpdate.ps1', import.meta.url), 'utf8')
  const fixture = `
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open((Join-Path (Get-Location).ProviderPath 'LingoAct-Huayu.zip'), 'Create')
foreach ($entry in @{ 'LingoAct-Huayu.exe' = 'new binary'; 'resources/app.asar' = 'new resources'; '.ENV' = 'overwrite attempt' }.GetEnumerator()) {
  $writer = [IO.StreamWriter]::new($zip.CreateEntry($entry.Key).Open())
  $writer.Write($entry.Value)
  $writer.Dispose()
}
$zip.Dispose()
function Start-Process($FilePath, $WorkingDirectory) {
  [IO.File]::WriteAllText((Join-Path (Get-Location).ProviderPath 'reopened'), $FilePath)
}
`
  const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(fixture + installer, 'utf16le').toString('base64')], {
    cwd: updateDir, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  })
  t.after(() => helper.kill())
  const errors = []
  helper.stderr.on('data', (chunk) => errors.push(chunk))
  const exited = new Promise((resolve, reject) => {
    helper.once('error', reject)
    helper.once('exit', resolve)
  })
  let ready = false
  for (let attempt = 0; attempt < 100 && helper.exitCode === null; attempt++) {
    ready = await stat(path.join(updateDir, 'ready')).then(() => true, () => false)
    if (ready) break
    await delay(100)
  }
  assert.ok(ready, await readFile(path.join(updateDir, 'error.txt'), 'utf8').catch(() => Buffer.concat(errors).toString()))
  assert.equal(await readFile(executable, 'utf8'), 'old binary')
  await writeFile(path.join(updateDir, 'install'), '')
  app.kill()
  assert.equal(await exited, 0, Buffer.concat(errors).toString())
  assert.equal(await readFile(executable, 'utf8'), 'new binary')
  assert.equal(await readFile(path.join(install, 'resources', 'app.asar'), 'utf8'), 'new resources')
  assert.equal(await readFile(path.join(install, '.env'), 'utf8'), oldEnv)
  assert.equal(await readFile(path.join(install, 'teacher-notes.txt'), 'utf8'), 'teacher file')
  assert.equal(await readFile(path.join(updateDir, 'reopened'), 'utf8'), executable)
})
