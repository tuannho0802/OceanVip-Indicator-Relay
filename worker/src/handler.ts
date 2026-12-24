import { SERVER_ID_RE } from '../../src/shared/connect'
import { sameSecret } from '../../src/shared/hmac'
import { appRoute, ensureAdmin } from './app'
import { FAST_POLL_SEC, type HookHit, type Target, broadcastTargetList, hookLookup, lockedAmong, normalizeOrigin, notMigrated, pollHint, saveLat, serverKey, storeAndDeliver } from './deliver'
import { pendingParams, pendingSwitches, reportAccounts } from './ea'
import { sanitizeLatItems } from '../../src/shared/latency'
import { json } from './http'
import { newRef, recordError, redact } from './diag'
import { tgPullRev, tgSyncRoute } from './telegram'
import { type TgResolver, claimForVps, doneFromVps } from './telegram-push'
import { defaultTgResolver } from './telegram-routes'
import { appPage, helpPage } from './ui'

/**
 * Cloudflare Worker của OCEAN Relay: "hộp thư" công khai đứng trước VPS.
 *
 * Nhiều Server: mỗi VPS một Server ID + khóa riêng (suy ra từ SYNC_KEY gốc, xem src/shared/connect.ts).
 * Phân quyền (app.ts): Admin tạo tài khoản User, cấp hạn mức, khóa/mở khóa. Mỗi User tự tạo VPS + Webhook URL của mình (trong hạn mức);
 * Webhook của User CHỈ giao cho VPS của chính User đó. Khóa chung WEBHOOK_KEY (đời cũ) chỉ giao cho VPS của Admin/VPS đời cũ,
 * thêm `&to=id1,id2` để chỉ giao cho Server nêu tên.
 *
 *  TradingView ──POST /webhook?key=…──► Worker (lưu D1, trả 200 ngay) ──push ký HMAC (khóa riêng)──► VPS /api/ingest
 *                                                    ▲
 *                              VPS kéo bù GET /api/pull + POST /api/ack khi push hụt (VPS/tunnel sập đúng lúc alert bắn)
 *
 * EA KHÔNG BAO GIỜ gọi Worker. Worker không phân tích alert (việc của Server) nên đổi khuôn thông báo không phải deploy lại Worker.
 */

/** Phần tối thiểu của D1 mà Worker dùng (khai báo tại chỗ để khỏi cần gói kiểu của Cloudflare; test dùng bản giả trên node:sqlite). */
export interface D1Stmt {
  bind(...values: unknown[]): D1Stmt
  run(): Promise<unknown>
  first<T = unknown>(): Promise<T | null>
  all<T = unknown>(): Promise<{ results: T[] }>
}
export interface D1Like {
  prepare(sql: string): D1Stmt
  /**
   * Nhiều câu lệnh trong MỘT lượt đi về D1, chạy như một transaction (lỗi một câu thì cả lô bị hủy). Có trên D1 thật;
   * bản giả nào không có thì `runBatch` (deliver.ts) chạy tuần tự.
   */
  batch?<T = unknown>(stmts: D1Stmt[]): Promise<{ results: T[] }[]>
}
export type Env = {
  DB: D1Like
  /** Khóa nằm trong URL webhook của TradingView (?key=...). */
  WEBHOOK_KEY?: string
  /** Khóa GỐC của Worker: chỉ dùng để suy ra khóa riêng từng Server (không đưa cho người dùng). */
  SYNC_KEY?: string
  /** Địa chỉ VPS đặt tay cho Server đời cũ (không có Server ID). Server mới tự báo địa chỉ. */
  VPS_ORIGIN?: string
  /** Mật khẩu ban đầu của Admin (secret). Chỉ dùng khi CHƯA có tài khoản nào: tạo Admin rồi bắt đổi mật khẩu ngay. */
  ADMIN_PASSWORD?: string
  /** Tên Admin ban đầu (mặc định `admin`). */
  ADMIN_USER?: string
  /** Địa chỉ https công khai của Worker (domain riêng). Trống = lấy từ địa chỉ đang truy cập. */
  PUBLIC_URL?: string
  /** Trang tải bộ cài VPS hiện ở tab Hướng dẫn (mặc định: trang Releases của repo). */
  INSTALLER_URL?: string
}
export type Ctx = { waitUntil(p: Promise<unknown>): void }

const MAX_BODY = 16 * 1024
const PULL_WINDOW_SEC = 3600
const SEEN_EVERY_SEC = 60

const bearer = (req: Request): string => {
  const h = req.headers.get('authorization') ?? ''
  return h.startsWith('Bearer ') ? h.slice(7) : ''
}

/** Đọc body có trần kích thước, kể cả khi client không báo Content-Length. null = quá lớn. */
async function readCapped(req: Request, max: number): Promise<string | null> {
  const len = Number(req.headers.get('content-length') ?? '0')
  if (len > max) return null
  if (!req.body) return ''
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const all = new Uint8Array(size)
  let o = 0
  for (const c of chunks) {
    all.set(c, o)
    o += c.length
  }
  return new TextDecoder().decode(all)
}

type Deps = {
  now?: () => number
  fetchFn?: typeof fetch
  /** Chỉ test dùng: chờ giữa các lần thử đẩy (mặc định PUSH_RETRY_MS). */
  retryMs?: readonly number[]
  /** Chỉ test dùng: nguồn nhóm Telegram giả và thời gian chờ trước khi Worker tự gửi Telegram (mặc định TG_FAST_GRACE_SEC). */
  tg?: TgResolver
  tgWaitMs?: number
}

export async function handle(req: Request, env: Env, ctx: Ctx, deps: Deps = {}): Promise<Response> {
  try {
    return await route(req, env, ctx, deps)
  } catch (e) {
    const msg = String((e as Error)?.message ?? e)
    // Trước đây lỗi bị nuốt ở đây mà không ghi gì (Observability trống). Giờ: một dòng JSON có `ref` + lưu vào kv (tab chẩn đoán của Admin).
    const ref = newRef()
    let path = ''
    try {
      path = new URL(req.url).pathname
    } catch {
      path = '?'
    }
    const stack = redact(String((e as Error)?.stack ?? msg)).slice(0, 800)
    try {
      console.error(JSON.stringify({ ev: 'error', ref, method: req.method, path, error: redact(msg).slice(0, 300), stack }))
    } catch {
      /* không bao giờ làm hỏng trả lời vì log */
    }
    try {
      ctx.waitUntil(recordError(env, { at: Math.floor(Date.now() / 1000), ref, method: req.method, path, error: msg }))
    } catch {
      /* bỏ qua */
    }
    // Quên chạy migration sau khi cập nhật mã: báo thẳng cách sửa thay vì "internal error" khó hiểu.
    if (/no such (table|column)|has no column named/i.test(msg)) {
      return json(500, { error: 'db_not_migrated', ref, message: 'D1 chưa được cập nhật bảng mới. Admin vào GitHub → Actions → Deploy Worker → Run workflow: workflow tự áp migration (không cần gõ lệnh).' })
    }
    return json(500, { error: 'internal', ref, message: `Lỗi nội bộ của Worker (mã ${ref}: Admin xem ở tab Hướng dẫn → Chẩn đoán Worker, hoặc Observability trên Cloudflare)` })
  }
}

async function route(req: Request, env: Env, ctx: Ctx, deps: Deps): Promise<Response> {
  const now = (deps.now ?? (() => Math.floor(Date.now() / 1000)))()
  const fetchFn = deps.fetchFn ?? fetch
  const url = new URL(req.url)
  const p = url.pathname

  // 1) Webhook của TradingView. Lưu trước, trả lời ngay (TradingView chỉ chờ ~3 giây và không gửi lại), đẩy về VPS sau.
  //    Đường nóng chỉ còn 2 lượt hỏi D1 trước khi bắt đầu đẩy: (1) tra khóa + danh sách VPS đích + địa chỉ tunnel, (2) một batch lưu.
  if (p === '/webhook' && req.method === 'POST') {
    const recvMs = Date.now()
    const key = url.searchParams.get('key') ?? ''
    const legacy = Boolean(env.WEBHOOK_KEY) && (await sameSecret(key, env.WEBHOOK_KEY ?? ''))
    let hook: HookHit | null = null
    if (!legacy) {
      if (key.length >= 16 && key.length <= 128) hook = await hookLookup(env, key)
      if (!hook) return json(401, { error: 'bad_key', message: 'Khóa trong Webhook URL sai hoặc đã bị xoay/xóa. Lấy lại URL ở trang quản lý.' })
      if (hook.owner_locked === 1) return json(403, { error: 'user_locked', message: 'Tài khoản đang bị Admin khóa' })
      if (hook.locked === 1) return json(403, { error: 'hook_locked', message: 'Webhook này đang bị Admin khóa' })
    }
    const raw = await readCapped(req, MAX_BODY)
    if (raw === null) return json(413, { error: 'too_large' })
    if (raw.trim() === '') return json(400, { error: 'empty', message: 'Nội dung alert trống: kiểm tra ô Message của alert trên TradingView' })

    let targets: Target[]
    if (hook) {
      targets = hook.targets
    } else {
      const toRaw = url.searchParams.get('to')
      if (toRaw !== null && toRaw.trim() !== '') {
        const ids = [...new Set(toRaw.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean))]
        if (ids.length > 20 || ids.some((t) => !SERVER_ID_RE.test(t))) return json(400, { error: 'bad_to' })
        const locked = await lockedAmong(env, ids)
        targets = ids.filter((t) => !locked.has(t)).map((id) => ({ id }))
      } else {
        targets = await broadcastTargetList(env)
      }
    }
    const id = await storeAndDeliver(env, ctx, fetchFn, { raw, owner: hook?.owner ?? null, hook: hook?.id ?? null, targets, now, recvMs, touchHook: hook !== null, retryMs: deps.retryMs, tg: deps.tg, tgWaitMs: deps.tgWaitMs })
    if (id === null) return json(500, { error: 'store_failed' })
    // Dọn tín hiệu cũ do Cron Trigger mỗi ngày làm (retention.ts), theo số ngày Admin chọn ở tab Tín hiệu.
    return json(200, { ok: true, id, servers: targets.length, ...(targets.length === 0 ? { warning: 'no_active_server', message: 'Đã nhận alert nhưng chưa có VPS nào đang hoạt động để giao' } : {}) })
  }

  // 2) Server ↔ Worker: header x-ocean-server = Server ID, Bearer = khóa riêng của Server đó (suy ra từ SYNC_KEY gốc).
  if (p === '/api/pull' || p === '/api/ack' || p === '/api/tunnel' || p === '/api/accounts' || p === '/api/telegram' || p.startsWith('/api/tgpush/')) {
    if (!env.SYNC_KEY) return json(503, { error: 'sync_disabled' })
    const server = (req.headers.get('x-ocean-server') ?? '').trim().toLowerCase()
    if (server !== '' && !SERVER_ID_RE.test(server)) return json(400, { error: 'bad_server_id' })
    if (!(await sameSecret(bearer(req), await serverKey(env, server)))) return json(401, { error: 'bad_key' })
    if (server !== '') {
      if (await env.DB.prepare('SELECT 1 AS x FROM revoked_servers WHERE id = ?').bind(server).first()) return json(403, { error: 'server_revoked', message: 'VPS này đã bị xóa khỏi Worker' })
      const row = await env.DB.prepare('SELECT s.locked, (SELECT locked FROM users WHERE id = s.owner) AS owner_locked FROM servers s WHERE s.id = ?').bind(server).first<{ locked: number; owner_locked: number | null }>()
      if (row && (row.locked === 1 || row.owner_locked === 1)) return json(403, { error: 'server_locked', message: 'VPS hoặc tài khoản đang bị Admin khóa' })
    }
    // Heartbeat: chỉ ghi D1 khi `seen` đã cũ hơn SEEN_EVERY_SEC (đăng ký lần đầu vẫn ghi ngay). Nhờ vậy poll dày cũng không ăn hạn mức ghi.
    await env.DB.prepare('INSERT INTO servers (id, seen, created) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET seen = excluded.seen WHERE excluded.seen - servers.seen >= ?').bind(server, now, now, SEEN_EVERY_SEC).run()

    if (p === '/api/pull' && req.method === 'GET') {
      const rows = (
        await env.DB.prepare('SELECT s.id, s.created, s.raw FROM deliveries d JOIN signals s ON s.id = d.sid WHERE d.server = ? AND d.pushed = 0 AND s.created >= ? ORDER BY s.id ASC LIMIT 50')
          .bind(server, now - PULL_WINDOW_SEC)
          .all<{ id: number; created: number; raw: string }>()
      ).results
      // Kèm địa chỉ tunnel Worker đang giữ cho VPS này (Server so với địa chỉ thật của nó và tự báo lại nếu lệch: chữa địa chỉ cũ/đã chết)
      // và gợi ý nhịp kéo dày hơn khi đường đẩy đang hụt.
      const known = await env.DB.prepare('SELECT url FROM servers WHERE id = ?').bind(server).first<{ url: string | null }>()
      const url = normalizeOrigin(known?.url) ?? null
      // Công tắc bật/tắt tài khoản MT mà đường đẩy trực tiếp chưa tới được VPS: gửi kèm để VPS áp (và báo lại qua /api/accounts), kéo dày trong lúc chờ.
      const switches = await pendingSwitches(env, server)
      // Bộ input EA ghi đè mà đường đẩy chưa tới được VPS: gửi kèm, cùng cách với công tắc.
      const params = await pendingParams(env, server)
      const poll = (await pollHint(env, server, url, now)) ?? (switches.some((x) => now - x.at < 900) || params.some((x) => now - x.at < 900) ? FAST_POLL_SEC : null)
      // Rev cấu hình Telegram của VPS này (VPS so với bản đang giữ, cũ hơn thì tải lại: telegram.ts).
      const tgRev = await tgPullRev(env, server)
      // now_ms: VPS dùng để ước lượng lệch giờ (giờ Worker − giờ VPS) ở mỗi lần kéo bù, cảnh báo trước khi chạm ngưỡng 300 giây.
      return json(200, { now, now_ms: Date.now(), tunnel: url, ...(tgRev !== null ? { tg_rev: tgRev } : {}), ...(poll !== null ? { poll } : {}), ...(switches.length > 0 ? { switches } : {}), ...(params.length > 0 ? { params } : {}), items: rows.map((r) => ({ wid: r.id, age: Math.max(0, now - r.created), raw: r.raw })) })
    }

    if (p === '/api/ack' && req.method === 'POST') {
      let b: { ids?: unknown; lat?: unknown }
      try {
        b = (await req.json()) as { ids?: unknown; lat?: unknown }
      } catch {
        return json(400, { error: 'bad_json' })
      }
      const ids = b?.ids
      const list = Array.isArray(ids) ? [...new Set(ids.filter((x): x is number => Number.isInteger(x) && x > 0))].slice(0, 100) : []
      if (list.length > 0) {
        // Một câu cho cả danh sách (trước đây mỗi id một câu). Ghi giờ xác nhận (ms, giờ Worker) cho những dòng chưa giao.
        const idsJson = JSON.stringify(list)
        try {
          await env.DB.prepare("UPDATE deliveries SET pushed = 1, at_ms = COALESCE(at_ms, ?), via = COALESCE(via, 'pull') WHERE server = ? AND pushed = 0 AND sid IN (SELECT value FROM json_each(?))").bind(Date.now(), server, idsJson).run()
        } catch (e) {
          if (!notMigrated(e)) throw e
          await env.DB.prepare('UPDATE deliveries SET pushed = 1 WHERE server = ? AND sid IN (SELECT value FROM json_each(?))').bind(server, idsJson).run()
        }
      }
      // VPS gửi kèm số đo EA của các tín hiệu trước (không tốn request riêng).
      await saveLat(env, server, sanitizeLatItems(b?.lat))
      return json(200, { ok: true, acked: list.length })
    }

    // VPS báo danh sách tài khoản MT + công tắc đang áp dụng (để Admin cấp quyền, người dùng thấy đúng tài khoản được cấp).
    if (p === '/api/accounts' && req.method === 'POST') {
      const raw = await req.text()
      if (raw.length > 64 * 1024) return json(413, { error: 'too_large' })
      let b: unknown
      try {
        b = JSON.parse(raw)
      } catch {
        return json(400, { error: 'bad_json' })
      }
      return reportAccounts(env, server, b, now)
    }

    // Đồng bộ bot + nhóm Telegram giữa VPS và Worker (telegram.ts).
    if (p === '/api/telegram') return tgSyncRoute(req, env, server, now)
    // Đẩy Telegram: VPS giữ chỗ trước khi gửi và báo kết quả sau khi gửi (telegram-push.ts).
    if ((p === '/api/tgpush/claim' || p === '/api/tgpush/done') && req.method === 'POST') {
      const raw = await req.text()
      if (raw.length > 64 * 1024) return json(413, { error: 'too_large' })
      let b: unknown
      try {
        b = JSON.parse(raw)
      } catch {
        return json(400, { error: 'bad_json' })
      }
      return p === '/api/tgpush/claim' ? claimForVps(env, server, b, now, deps.tg ?? defaultTgResolver) : doneFromVps(env, server, b, now)
    }

    if (p === '/api/tunnel' && req.method === 'POST') {
      let u: unknown
      try {
        u = ((await req.json()) as { url?: unknown }).url
      } catch {
        return json(400, { error: 'bad_json' })
      }
      if (u === null) {
        await env.DB.prepare('UPDATE servers SET url = NULL WHERE id = ?').bind(server).run()
        return json(200, { ok: true, url: null })
      }
      const origin = typeof u === 'string' ? normalizeOrigin(u) : null
      if (!origin) return json(400, { error: 'bad_url' })
      await env.DB.prepare('UPDATE servers SET url = ? WHERE id = ?').bind(origin, server).run()
      return json(200, { ok: true, url: origin })
    }
    return json(405, { error: 'method_not_allowed' })
  }

  // 3) API quản lý (đăng nhập, người dùng, VPS, Webhook, tín hiệu) — xem app.ts.
  const managed = await appRoute(req, env, ctx, url, { now, fetchFn, retryMs: deps.retryMs })
  if (managed) return managed

  // 4) Công khai: kiểm tra sống, hướng dẫn (không chứa khóa) và trang quản lý (phải đăng nhập mới có dữ liệu).
  if (req.method === 'GET') {
    if (p === '/api/health') return json(200, { status: 'ok', now })
    if (p === '/help') return helpPage()
    if (p === '/') {
      await ensureAdmin(env, now)
      return appPage()
    }
  }
  return json(404, { error: 'not_found' })
}
