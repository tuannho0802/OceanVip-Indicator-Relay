import type { Env } from './handler'
import { json } from './http'

/**
 * Chẩn đoán của Worker (tab Hướng dẫn → "Tải chẩn đoán Worker", `GET /api/diag`, chỉ Admin).
 *
 * Trước đây lỗi trong Worker trả `{"error":"internal"}` mà KHÔNG ghi log nào (thông báo bảo "xem Observability" nhưng ở đó trống),
 * và một bước lỗi trong Cron làm các bước sau (Telegram dự phòng, cảnh báo sức khỏe, dọn dẹp) không chạy, cũng không để lại dấu vết.
 * Giờ:
 *  - lỗi 500 ghi một dòng JSON có `ref` (người dùng thấy cùng `ref` trong trả lời) và lưu 20 lỗi gần nhất vào kv `diag:errors`;
 *  - mỗi bước Cron chạy riêng, kết quả từng bước (ok/lỗi, thời gian) lưu ở kv `diag:cron`;
 *  - `GET /api/diag` gom các số liệu đó + hàng đợi giao VPS / Telegram / Zalo theo trạng thái + tình trạng từng VPS.
 * Không chứa khóa: chỉ đọc bảng, không đọc secret; chuỗi lỗi đi qua `redact`.
 */

const KEY_ERRORS = 'diag:errors'
const KEY_CRON = 'diag:cron'
const MAX_ERRORS = 20

export type ErrEntry = { at: number; ref: string; method: string; path: string; error: string }
export type CronStep = { ok: boolean; ms: number; error?: string }
export type CronRun = { at: number; cron: string; steps: Record<string, CronStep> }

/** Che token bot (<số>:<chuỗi>), khóa trong query, Bearer. Giống redactSecrets của bản cài nhưng không kéo node:fs vào Worker. */
export function redact(s: string): string {
  return s
    .replace(/(\d{5,15}):[A-Za-z0-9_-]{20,}/g, '$1:***')
    .replace(/([?&](?:key|token|secret|sig|signature|code|password)=)[^&\s"'#]+/gi, '$1***')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1***')
    .replace(/\b(ocean1\.)[A-Za-z0-9._~+/=-]{8,}/g, '$1***')
}

export const newRef = (): string => {
  const b = crypto.getRandomValues(new Uint8Array(4))
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
}

async function readJson<T>(env: Env, k: string, fallback: T): Promise<T> {
  try {
    const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first<{ v: string }>()
    return r ? (JSON.parse(r.v) as T) : fallback
  } catch {
    return fallback
  }
}

async function writeJson(env: Env, k: string, v: unknown): Promise<void> {
  await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, JSON.stringify(v)).run()
}

/** Ghi lỗi 500 vào kv (giữ 20 lỗi mới nhất). Lỗi khi ghi (chính D1 đang hỏng) thì bỏ qua: log Observability vẫn có. */
export async function recordError(env: Env, e: ErrEntry): Promise<void> {
  try {
    const list = await readJson<ErrEntry[]>(env, KEY_ERRORS, [])
    const next = [...(Array.isArray(list) ? list : []), { ...e, error: redact(e.error).slice(0, 400) }].slice(-MAX_ERRORS)
    await writeJson(env, KEY_ERRORS, next)
  } catch {
    /* bỏ qua */
  }
}

/**
 * Chạy các bước của Cron, mỗi bước cô lập: bước trước lỗi không chặn bước sau (trước đây flushPending lỗi là Telegram dự phòng và
 * cảnh báo sức khỏe phút đó không chạy). Ghi log JSON từng bước lỗi và lưu kết quả lượt chạy vào kv `diag:cron`.
 */
export async function runSteps(
  env: Env,
  cron: string,
  now: number,
  steps: [string, () => Promise<unknown>][],
  log: (o: Record<string, unknown>) => void = (o) => console.log(JSON.stringify(o)),
): Promise<CronRun> {
  const run: CronRun = { at: now, cron, steps: {} }
  for (const [name, fn] of steps) {
    const t0 = Date.now()
    try {
      await fn()
      run.steps[name] = { ok: true, ms: Date.now() - t0 }
    } catch (e) {
      const error = redact(String((e as Error)?.message ?? e)).slice(0, 300)
      run.steps[name] = { ok: false, ms: Date.now() - t0, error }
      log({ ev: 'cron_error', cron, step: name, error })
    }
  }
  try {
    const all = await readJson<Record<string, CronRun>>(env, KEY_CRON, {})
    await writeJson(env, KEY_CRON, { ...(all && typeof all === 'object' ? all : {}), [cron]: run })
  } catch {
    /* bỏ qua */
  }
  return run
}

async function section<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn()
  } catch (e) {
    return { error: redact(String((e as Error)?.message ?? e)).slice(0, 300) }
  }
}

async function countBy(env: Env, sql: string, ...bind: unknown[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  for (const r of (await env.DB.prepare(sql).bind(...bind).all<{ k: string | null; n: number }>()).results) out[r.k ?? '(trống)'] = r.n
  return out
}

const maskChat = (c: string): string => (c.length > 6 ? `${c.startsWith('zl:') ? 'zl:' : c.startsWith('-') ? '-' : ''}…${c.slice(-3)}` : c)

/** Gói chẩn đoán của Worker (chỉ Admin). */
export async function diagReport(env: Env, now: number): Promise<Record<string, unknown>> {
  const since = now - 86400
  return {
    diag: 1,
    generated_at: new Date(now * 1000).toISOString(),
    secrets: { webhook_key: Boolean(env.WEBHOOK_KEY), sync_key: Boolean(env.SYNC_KEY), admin_password: Boolean(env.ADMIN_PASSWORD), public_url: env.PUBLIC_URL ?? null },
    signals: await section(async () => {
      const last = await env.DB.prepare('SELECT id, created FROM signals ORDER BY id DESC LIMIT 1').first<{ id: number; created: number }>()
      const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM signals WHERE created >= ?').bind(since).first<{ n: number }>()
      return { last24h: n?.n ?? 0, last: last ? { id: last.id, ago_sec: Math.max(0, now - last.created) } : null }
    }),
    servers: await section(async () =>
      (
        await env.DB.prepare(
          `SELECT s.id, s.seen, s.locked, s.url IS NOT NULL AS has_url,
                  (SELECT COUNT(*) FROM deliveries d JOIN signals g ON g.id = d.sid WHERE d.server = s.id AND d.pushed = 0 AND g.created >= ?) AS waiting,
                  (SELECT COUNT(*) FROM deliveries d JOIN signals g ON g.id = d.sid WHERE d.server = s.id AND g.created >= ?) AS total
           FROM servers s ORDER BY s.seen DESC LIMIT 50`,
        )
          .bind(since, since)
          .all<{ id: string; seen: number; locked: number; has_url: number; waiting: number; total: number }>()
      ).results.map((r) => ({ id: r.id || '(đời cũ)', seen_ago_sec: r.seen > 0 ? Math.max(0, now - r.seen) : null, locked: r.locked === 1, has_tunnel: r.has_url === 1, signals_24h: r.total, not_received_24h: r.waiting })),
    ),
    push: await section(async () => {
      const out: Record<string, unknown> = {}
      for (const r of (await env.DB.prepare("SELECT k, v FROM kv WHERE k LIKE 'push:%' LIMIT 50").all<{ k: string; v: string }>()).results) {
        try {
          const d = JSON.parse(r.v) as { at?: number; ok?: boolean; tries?: number; status?: number | null; error?: string | null; ms?: number }
          out[r.k.slice(5) || '(đời cũ)'] = { ago_sec: typeof d.at === 'number' ? Math.max(0, now - d.at) : null, ok: d.ok, tries: d.tries, status: d.status, error: d.error ? redact(String(d.error)).slice(0, 160) : null, ms: d.ms }
        } catch {
          /* bỏ qua dòng hỏng */
        }
      }
      return out
    }),
    telegram_zalo: await section(async () => {
      const by: Record<string, Record<string, number>> = {}
      for (const r of (
        await env.DB.prepare("SELECT CASE WHEN chat LIKE 'zl:%' THEN 'zalo' ELSE 'telegram' END AS ch, state AS k, COUNT(*) AS n FROM tg_deliveries WHERE created >= ? GROUP BY ch, state").bind(since).all<{ ch: string; k: string; n: number }>()
      ).results) {
        by[r.ch] = { ...(by[r.ch] ?? {}), [r.k]: r.n }
      }
      const problems = (
        await env.DB.prepare("SELECT sid, chat, state, tries, error, sent_by, updated FROM tg_deliveries WHERE state = 'failed' OR (state = 'pending' AND tries > 0) ORDER BY updated DESC LIMIT 10").all<{
          sid: number
          chat: string
          state: string
          tries: number
          error: string | null
          sent_by: string | null
          updated: number
        }>()
      ).results.map((r) => ({ sid: r.sid, chat: maskChat(r.chat), state: r.state, tries: r.tries, error: r.error ? redact(r.error).slice(0, 160) : null, sent_by: r.sent_by, ago_sec: Math.max(0, now - r.updated) }))
      const pending = await env.DB.prepare("SELECT COUNT(*) AS n, MIN(created) AS oldest FROM tg_deliveries WHERE state = 'pending'").first<{ n: number; oldest: number | null }>()
      return { last24h: by, sent_by_24h: await countBy(env, "SELECT COALESCE(sent_by, '-') AS k, COUNT(*) AS n FROM tg_deliveries WHERE created >= ? AND state = 'sent' GROUP BY k", since), pending: pending?.n ?? 0, oldest_pending_age_sec: pending?.oldest ? Math.max(0, now - pending.oldest) : null, problems }
    }),
    cron: await readJson<Record<string, CronRun>>(env, KEY_CRON, {}),
    errors: await readJson<ErrEntry[]>(env, KEY_ERRORS, []),
  }
}

/** `GET /api/diag` (Admin). `?download=1` = tải tệp. */
export async function diagRoute(req: Request, env: Env, url: URL, admin: boolean, now: number): Promise<Response> {
  if (!admin) return json(403, { error: 'forbidden', message: 'Chỉ Admin xem được chẩn đoán Worker' })
  if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' })
  const body = await diagReport(env, now)
  const headers: Record<string, string> = {}
  if (url.searchParams.get('download') === '1') {
    const d = new Date(now * 1000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    headers['content-disposition'] = `attachment; filename="ocean-worker-diag-${d}.json"`
  }
  return json(200, body, headers)
}
