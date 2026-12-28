// Deploys the backend straight from the app, so nobody has to install the
import { testBackendConfig } from './supabase'
import type { BackendConfig } from './supabase'
import { backendRevision, backendStatusSlug, backendUpdatePlan } from '../../supabase/functions/_shared/backend-revision'
// Supabase CLI to get started. The request shape mirrors what the CLI sends:
// multipart/form-data with one JSON `metadata` part and a `file` part per
// source file, named by its path relative to the project root.
//
// The Management API sends no CORS headers, so every call goes through the
// Electron main process. That also means this only works in the desktop app.

// Vite inlines these at build time, so the sources travel inside the app.
const functionSources = import.meta.glob('/supabase/functions/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const schemaSql = Object.values(
  import.meta.glob('/supabase/schema.sql', { query: '?raw', import: 'default', eager: true }),
)[0] as string | undefined

// Read off the sources above rather than listed by hand. The hand-written
// list had fallen three behind what the app calls — synthesize-listening,
// annotate-reading and analyze-listening-source were in the bundle and on
// disk but never deployed, so a freshly set up project answered a non-2xx the
// first time anyone pressed 轉成語音, and 注音／拼音 標注 was dead on arrival.
// The glob that carries the code is now the same thing that decides what gets
// deployed, so the two cannot drift apart again.
//
// create-session leads because it is the one the setup screen verifies next;
// the rest follow in a stable order so the progress list does not reshuffle
// between runs.
const FIRST = 'create-session'
export const deployableFunctions: string[] = (() => {
  const slugs = new Set<string>()
  for (const path of Object.keys(functionSources)) {
    const slug = path.replace('/supabase/functions/', '').split('/')[0]
    // _shared holds helpers that every function imports, not a function.
    if (slug && !slug.startsWith('_')) slugs.add(slug)
  }
  slugs.delete(FIRST)
  slugs.delete(backendStatusSlug)
  return [FIRST, ...[...slugs].sort(), backendStatusSlug]
})()

export type DeployStep = {
  slug: string
  status: 'pending' | 'running' | 'done' | 'failed'
  message?: string
}

export const canDeployBackend = typeof window !== 'undefined' && Boolean(window.lingoActDesktop?.supabaseManagement)

type ManagementRequest = {
  path: string
  method?: string
  token: string
  json?: unknown
  files?: Array<{ name: string; contents: string }>
  metadata?: unknown
}

async function call(request: ManagementRequest) {
  const bridge = window.lingoActDesktop?.supabaseManagement
  if (!bridge) throw new Error('自動部署只能在 LingoAct 桌面版使用。')
  return bridge(request)
}

function describe(body: string, fallback: string, status: number) {
  try {
    const parsed = JSON.parse(body) as { message?: unknown; error?: unknown }
    const detail = typeof parsed.message === 'string' ? parsed.message
      : typeof parsed.error === 'string' ? parsed.error
        : ''
    if (detail) return detail
  } catch {
    // Not JSON — fall through to the generic message.
  }
  return status ? `${fallback}（HTTP ${status}）` : `${fallback}：${body.slice(0, 120)}`
}

function sourcesFor(slug: string) {
  const prefix = `/supabase/functions/${slug}/`
  const own = Object.entries(functionSources).filter(([path]) => path.startsWith(prefix))
  const shared = Object.entries(functionSources).filter(([path]) => path.startsWith('/supabase/functions/_shared/'))
  return [...own, ...shared]
}

export async function deployFunction(ref: string, token: string, slug: string) {
  const files = sourcesFor(slug)
  if (!files.length) throw new Error(`找不到 ${slug} 的原始碼。`)

  const result = await call({
    path: `/v1/projects/${ref}/functions/deploy?slug=${encodeURIComponent(slug)}`,
    method: 'POST',
    token,
    metadata: {
      name: slug,
      verify_jwt: false,
      entrypoint_path: `supabase/functions/${slug}/index.ts`,
      import_map_path: '',
      static_patterns: [],
    },
    // Names are anchored at the project root, matching the CLI's own uploads.
    files: files.map(([path, contents]) => ({ name: path.replace(/^\//, ''), contents })),
  })
  if (!result.ok) throw new Error(describe(result.body, `${slug} 部署失敗`, result.status))
}

// The CLI asks for this before every query it runs. Without it the query role
// lacks the rights to write outside `public`, which is where the storage buckets
// live — the schema then appears to apply while creating no buckets at all.
async function elevate(ref: string, token: string) {
  try {
    await call({ path: `/v1/projects/${ref}/cli/login-role`, method: 'POST', token, json: {} })
  } catch {
    // Older projects may not offer it; the query below still reports any failure.
  }
}

async function query(ref: string, token: string, sql: string, whatFailed: string) {
  await elevate(ref, token)
  const result = await call({
    path: `/v1/projects/${ref}/database/query`,
    method: 'POST',
    token,
    json: { query: sql },
  })
  if (!result.ok) throw new Error(describe(result.body, whatFailed, result.status))
  // A SQL error can come back with a 200, which would otherwise look like success
  // and leave the project half-built with nothing to show for it.
  try {
    const parsed = JSON.parse(result.body) as unknown
    const payload = Array.isArray(parsed) ? parsed[0] : parsed
    const detail = (payload as { error?: unknown; message?: unknown })?.error
      ?? (payload as { message?: unknown })?.message
    if (typeof detail === 'string' && detail.trim()) throw new Error(`${whatFailed}：${detail}`)
  } catch (caught) {
    if (caught instanceof Error && caught.message.startsWith(whatFailed)) throw caught
    // A non-JSON body is what a plain successful statement returns.
  }
  return result.body
}

export async function runSchema(ref: string, token: string) {
  if (!schemaSql) throw new Error('找不到 schema.sql。')
  await query(ref, token, schemaSql, '建立資料表失敗')
}

export async function readBackendRevision(config: BackendConfig) {
  const bridge = window.lingoActDesktop?.readBackendRevision
  if (!bridge) throw new Error('請使用 LingoAct 桌面版檢查課堂功能。')
  return bridge(config.ref, config.key)
}

export async function updateBackend(config: BackendConfig, token: string, onProgress: (completed: number, total: number) => void) {
  const revision = await readBackendRevision(config)
  if (revision >= backendRevision) return
  const plan = backendUpdatePlan(revision)
  const tasks = [
    ...(plan.schema ? [() => runSchema(config.ref, token)] : []),
    ...[...plan.functions, backendStatusSlug].map((slug) => () => deployFunction(config.ref, token, slug)),
  ]
  onProgress(0, tasks.length)
  for (const [index, task] of tasks.entries()) {
    await task()
    onProgress(index + 1, tasks.length)
  }
  // A just-deployed worker can take a moment to replace the previous revision.
  for (let attempt = 0; attempt < 4; attempt++) {
    if (await readBackendRevision(config) >= backendRevision) return
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  throw new Error('更新已送出。請稍候，再檢查課堂功能是否已更新。')
}

// Confirms the project really has what the app needs. Without this a schema that
// silently did nothing would only surface later as an unexplained failure the
// first time someone tries to dispatch a screenshot.
// The check below proves the tables are there. It does not prove the class can
// read them, because it asks through the Management API, which answers with the
// project's own authority and sees everything regardless of who has been
// granted what. The publishable key is the only key a student's browser ever
// holds, so it is the one that has to be able to read a row — and PostgREST
// answers a table the key cannot see with a 404, which the setup screen then
// reported as "run schema.sql", sending people off to do by hand what had just
// been done for them. Asking with the real key turns that into a sentence here,
// while the deployment is still on screen.
export async function verifyPublicAccess(ref: string, key: string) {
  if (!key) {
    throw new Error('請先在上面填入 publishable key —— 部署完要用它確認學生端讀得到資料。')
  }
  const result = await testBackendConfig(ref, key)
  if (!result.ok) {
    throw new Error(`資料表建好了，但用 publishable key 讀不到：${result.message}`)
  }
  await verifyClassCanRead(ref, key)
}

// Tables the class reads directly rather than through an edge function. Each
// one needs its own grant, and a missing grant answers 404 — indistinguishable
// from a missing table unless the name is in the message.
const classReadableTables = [
  'participants',
  'questions',
  'answers',
  'messages',
  'ai_summaries',
  'participant_points',
  'board_posts',
  'board_reactions',
]

async function verifyClassCanRead(ref: string, key: string) {
  const missing: string[] = []
  for (const table of classReadableTables) {
    const response = await fetch(
      `https://${ref}.supabase.co/rest/v1/${table}?select=*&limit=1`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` } },
    )
    if (!response.ok) missing.push(`${table} (HTTP ${response.status})`)
  }
  if (missing.length) {
    throw new Error(
      `資料表建好了，但學生端讀不到：${missing.join('、')}。` +
      '這通常是 grant 沒跟上，再按一次自動部署即可補齊。',
    )
  }
}

export async function verifyBackend(ref: string, token: string) {
  const body = await query(
    ref,
    token,
    `select
       (select count(*) from information_schema.tables
          where table_schema = 'public' and table_name in (
            'sessions','questions','participants','shared_files',
            -- The newest tables. A project built by an older release has
            -- everything above and none of these, and until they are counted
            -- here the deployment reported success and the features were
            -- simply missing.
            'participant_points','board_posts','board_reactions'
          )) as tables,
       (select count(*) from storage.buckets
          where id in ('lingoact-screenshots','lingoact-recordings','lingoact-files','lingoact-teacher-files')) as buckets,
       (select count(*) from public.bopomofo_readings) as readings,
       (select array(
          select distinct app_table
          from unnest(array['sessions', 'presenter_session_keys', 'participants', 'participant_session_keys']) app_table
          cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) required_privilege
          where not coalesce(has_table_privilege('service_role', to_regclass('public.' || app_table), required_privilege), false)
          order by app_table
       )) as missing_service_grants,
       (select count(*) from information_schema.columns
          where table_schema = 'public'
            and (table_name, column_name) in (
              ('questions','translations'),
              ('questions','allow_multiple'),
              ('sessions','exit_ticket_prompt_en'),
              ('sessions','interpretation_languages'),
              ('sessions','caption_position'),
              ('participants','removed_at'),
              ('participants','hand_raised_at'),
              ('questions','max_pins'),
              ('questions','target_participant_ids'),
              ('sessions','classroom_groups'),
              ('sessions','classroom_group_revision')
            )) as columns`,
    '檢查部署結果失敗',
  )

  const first = (() => {
    try {
      const parsed = JSON.parse(body) as unknown
      if (Array.isArray(parsed)) return parsed[0] as { tables?: number; buckets?: number; columns?: number; readings?: number; missing_service_grants?: string[] }
      const wrapped = parsed as { rows?: unknown[]; result?: unknown[]; data?: unknown[] }
      const rows = wrapped.rows || wrapped.result || wrapped.data
      return rows?.[0] as { tables?: number; buckets?: number; columns?: number; readings?: number; missing_service_grants?: string[] } | undefined
    } catch {
      return undefined
    }
  })()

  if (!first) throw new Error('無法讀取部署結果，請到 Supabase 後台確認資料表與 Storage 是否建立。')
  if (!Array.isArray(first.missing_service_grants) || first.missing_service_grants.length) {
    const tables = first.missing_service_grants?.join('、') || 'sessions'
    throw new Error(`開課所需的後端資料表權限不足：${tables}。請更新 LingoAct 後重新執行自動部署。`)
  }
  if (Number(first.tables) < 7) throw new Error(`資料表未建立完整（找到 ${first.tables ?? 0}/7），請重新執行部署。`)
  if (!(Number(first.readings) >= 18636)) {
    throw new Error(`注音讀音資料未建立完整（找到 ${first.readings ?? 0}/18636），請使用新版重新部署。`)
  }
  if (Number(first.columns) < 11) {
    throw new Error(`資料表缺少必要欄位（找到 ${first.columns ?? 0}/11）。這通常表示專案是用舊版建立的 —— 再按一次自動部署即可補齊。`)
  }
  if (Number(first.buckets) < 4) {
    throw new Error(`Storage bucket 未建立完整（找到 ${first.buckets ?? 0}/4）。請到 Supabase 後台 → Storage 手動建立 lingoact-screenshots（公開）、lingoact-files（公開）、lingoact-recordings（非公開）與 lingoact-teacher-files（非公開）。`)
  }
}

// Replacing this secret is how a machine loses access: the old value stops
// being accepted the moment the new one lands, so a laptop left behind in a
// classroom cannot keep starting classes on the teacher's account.
export async function setOwnerKey(ref: string, token: string, ownerKey: string) {
  const result = await call({
    path: `/v1/projects/${ref}/secrets`,
    method: 'POST',
    token,
    json: [{ name: 'LINGOACT_OWNER_KEY', value: ownerKey }],
  })
  if (!result.ok) throw new Error(describe(result.body, '設定管理金鑰失敗', result.status))
}

export async function setSecrets(ref: string, token: string, secrets: Record<string, string>) {
  const entries = Object.entries(secrets)
    .map(([name, value]) => ({ name, value: value.trim() }))
    .filter((entry) => entry.value)
  if (!entries.length) return

  const result = await call({
    path: `/v1/projects/${ref}/secrets`,
    method: 'POST',
    token,
    json: entries,
  })
  if (!result.ok) throw new Error(describe(result.body, '設定金鑰失敗', result.status))
}

// Fails fast on a token that cannot do the job, rather than part way through.
export async function checkToken(ref: string, token: string) {
  const result = await call({ path: `/v1/projects/${ref}/functions`, token })
  if (result.ok) return { ok: true as const }
  if (result.status === 401) return { ok: false as const, message: '權杖無效或已過期。' }
  if (result.status === 403) {
    return { ok: false as const, message: '權杖權限不足，請確認已勾選 Edge Functions 的寫入權限。' }
  }
  if (result.status === 404) return { ok: false as const, message: '找不到這個專案，請確認專案識別碼。' }
  if (result.status === 0) return { ok: false as const, message: `無法連線到 Supabase：${result.body.slice(0, 100)}` }
  return { ok: false as const, message: describe(result.body, '權杖檢查失敗', result.status) }
}
