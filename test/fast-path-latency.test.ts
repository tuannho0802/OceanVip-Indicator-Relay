import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { LatencyBook } from '../src/server/latency'
import { WorkerSync } from '../src/server/worker-sync'
import { estimateSkew, isFillResult, quantiles, sanitizeLatItems, skewLevel } from '../src/shared/latency'
import type { TgRoute } from '../src/shared/telegram-push'
import type { D1Like, D1Stmt, Env } from '../worker/src/handler'
import { handle } from '../worker/src/handler'
import { type TgResolver, claimForVps } from '../worker/src/telegram-push'
import { EA_KEY, SYNC_KEY, WEBHOOK_KEY, baseCfg, fakeD1 } from './helpers'

/**
 * Round 2: đường nóng webhook (gộp truy vấn D1, đẩy về VPS ngay sau khi lưu) + đo độ trễ từng chặng + cảnh báo lệch giờ sớm.
 * Không gọi Cloudflare hay Telegram thật: Worker chạy mã thật trên D1 giả (node:sqlite), VPS là Server thật trên cổng ngẫu nhiên.
 */

const WORKER = 'https://worker.test'
const VPS = 'https://vps.test'
const BUY = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220'
const SELL = 'OCEAN VIP by Duong | SELL ENTRY | XAUUSD | M3 | Entry: 4118.000 | SL: 4125.970 | TP1 40%: 4111.624 | TP2 80%: 4105.248 | TP3 100%: 4102.060'
const TOKEN = '123456789:AAEhBP0av28d0aDqSaaaaaaaaaaaaaaaaaa'
const CHAT = '-1001111111111'
const HOOK_KEY = 'hk_0123456789abcdefghij'
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
const quiet = { debug() {}, info() {}, warn() {}, error() {} }

const schema = readFileSync('worker/schema.sql', 'utf8')
/** D1 như trước khi áp 0009 (Worker mới deploy trước khi chạy migration). */
const schemaBefore0009 = readdirSync('worker/migrations')
  .filter((f) => f.endsWith('.sql') && f < '0009')
  .sort()
  .map((f) => readFileSync(`worker/migrations/${f}`, 'utf8'))
  .join('\n')

/** Đếm số lượt đi về D1 (mỗi run/first/all/batch = 1 lượt), để kiểm đường nóng không hỏi D1 tuần tự nhiều lần. */
function counted(db: ReturnType<typeof fakeD1>): D1Like & { trips: () => number; raw: ReturnType<typeof fakeD1>['raw'] } {
  let n = 0
  const wrap = (st: D1Stmt & { sql?: string; params?: unknown[] }): D1Stmt => {
    const w = {
      sql: st.sql,
      params: st.params,
      bind: (...v: unknown[]) => wrap(st.bind(...v) as D1Stmt & { sql?: string; params?: unknown[] }),
      run: () => (n++, st.run()),
      first: <T>() => (n++, st.first<T>()),
      all: <T>() => (n++, st.all<T>()),
    }
    return w as D1Stmt
  }
  return {
    prepare: (sql: string) => wrap(db.prepare(sql) as D1Stmt & { sql?: string; params?: unknown[] }),
    batch: <T>(list: D1Stmt[]) => (n++, (db.batch as NonNullable<D1Like['batch']>)<T>(list)),
    trips: () => n,
    raw: db.raw,
  }
}

const settleAll = async (pending: Promise<unknown>[]) => {
  while (pending.length > 0) await Promise.all(pending.splice(0))
}

describe('phần dùng chung: lệch giờ và thống kê', () => {
  it('mức cảnh báo lệch giờ: dưới 30s ổn, từ 30s vàng, từ 120s đỏ (trước ngưỡng từ chối 300s)', () => {
    expect(skewLevel(29_000)).toBe('ok')
    expect(skewLevel(-30_000)).toBe('warn')
    expect(skewLevel(119_999)).toBe('warn')
    expect(skewLevel(-120_000)).toBe('alert')
    expect(skewLevel(null)).toBe('ok')
  })
  it('ước lượng lệch giờ kiểu Cristian; dữ liệu vô lý thì bỏ', () => {
    expect(estimateSkew(1000, 1200, 61_100)).toBe(60_000)
    expect(estimateSkew(1000, 900, 5000)).toBeNull()
    expect(estimateSkew(1000, 1200, 'x')).toBeNull()
  })
  it('trung vị/p95 bỏ giá trị âm (đồng hồ chỉnh ngược) và rỗng', () => {
    expect(quantiles([])).toEqual({ n: 0, p50: null, p95: null, max: null })
    const q = quantiles([100, 200, 300, -5, null, 400, 5000])
    expect(q).toMatchObject({ n: 5, p50: 300, max: 5000 })
    expect(q.p95).toBe(5000)
  })
  it('kết quả "đã vào lệnh" và lọc báo cáo độ trễ', () => {
    expect(isFillResult('opened:3')).toBe(true)
    expect(isFillResult('opened:2+pending:1')).toBe(true)
    expect(isFillResult('partial:2/3_no_connection')).toBe(true)
    expect(isFillResult('pending:3')).toBe(false)
    expect(isFillResult('received')).toBe(false)
    expect(isFillResult('skipped_symbol')).toBe(false)
    expect(sanitizeLatItems([{ wid: 1, ea: 10, fill: 20 }, { wid: -1, ea: 1 }, { wid: 2 }, { wid: 3, ea: 'x', fill: 9e9 }, { wid: 4, ea: 5, fill: null }])).toEqual([
      { wid: 1, ea: 10, fill: 20 },
      { wid: 4, ea: 5, fill: null },
    ])
  })
})

// ---------------- Worker: đường nóng ----------------
describe('Worker: đường nóng webhook', () => {
  let now = 3_000_000
  let pending: Promise<unknown>[]
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
  const noTg: TgResolver = { routes: async () => [], migrate: async () => {} }

  function seed(db: ReturnType<typeof fakeD1>) {
    db.raw.exec(`INSERT INTO users (id, username, pass_hash, role, must_change) VALUES (1, 'u1', 'x', 'user', 0);
      INSERT INTO servers (id, url, seen, owner, created) VALUES ('vps-a', '${VPS}', ${now}, 1, ${now}), ('vps-b', '${VPS}', ${now}, 1, ${now}), ('vps-locked', '${VPS}', ${now}, 1, ${now});
      UPDATE servers SET locked = 1 WHERE id = 'vps-locked';
      INSERT INTO hooks (owner, name, key, server) VALUES (1, 'h', '${HOOK_KEY}', NULL);`)
  }

  beforeEach(() => {
    now = 3_000_000
    pending = []
  })

  it('chỉ 2 lượt D1 trước khi bắt đầu đẩy về VPS (tra khóa + đích + địa chỉ, rồi một batch lưu), giao cho mọi VPS đang hoạt động', async () => {
    const base = fakeD1(schema)
    seed(base)
    const db = counted(base)
    const env: Env = { DB: db, SYNC_KEY }
    let tripsAtFirstPush = -1
    const calls: { url: string; body: Record<string, unknown> }[] = []
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      if (tripsAtFirstPush < 0) tripsAtFirstPush = db.trips()
      calls.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> })
      return new Response(JSON.stringify({ ok: true, now_ms: Date.now() }), { status: 200 })
    }) as typeof fetch
    const before = Date.now()
    const r = await handle(new Request(`${WORKER}/webhook?key=${HOOK_KEY}`, { method: 'POST', body: BUY }), env, ctx, { now: () => now, fetchFn, retryMs: [0], tg: noTg, tgWaitMs: -1 })
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ ok: true, id: 1, servers: 2 })
    await settleAll(pending)
    expect(tripsAtFirstPush).toBe(2)
    expect(calls.map((c) => c.url).sort()).toEqual([`${VPS}/api/ingest`, `${VPS}/api/ingest`])
    // Thân đẩy mang giờ Worker nhận (ms) để VPS tính chặng Worker → VPS.
    expect(calls[0]?.body.wt).toBeGreaterThanOrEqual(before)
    const sig = base.raw.prepare('SELECT recv_ms FROM signals WHERE id = 1').get() as { recv_ms: number }
    expect(sig.recv_ms).toBe(calls[0]?.body.wt)
    const del = base.raw.prepare('SELECT server, pushed, via, at_ms FROM deliveries ORDER BY server').all() as { server: string; pushed: number; via: string; at_ms: number }[]
    expect(del.map((d) => [d.server, d.pushed, d.via])).toEqual([
      ['vps-a', 1, 'push'],
      ['vps-b', 1, 'push'],
    ])
    expect(del[0]?.at_ms).toBeGreaterThanOrEqual(sig.recv_ms)
    // Lượt dùng Webhook vẫn được tính (nay nằm trong cùng batch).
    expect(base.raw.prepare('SELECT hits, last_used FROM hooks').get()).toEqual({ hits: 1, last_used: now })
  })

  it('đẩy hụt thì tín hiệu vẫn nằm trong D1 chờ Cron/kéo bù (không mất), và lưu lỗi thì không trả 200', async () => {
    const db = fakeD1(schema)
    seed(db)
    const env: Env = { DB: db, SYNC_KEY }
    const down = (async () => {
      throw new Error('tunnel chết')
    }) as typeof fetch
    const r = await handle(new Request(`${WORKER}/webhook?key=${HOOK_KEY}`, { method: 'POST', body: BUY }), env, ctx, { now: () => now, fetchFn: down, retryMs: [0], tg: noTg, tgWaitMs: -1 })
    expect(r.status).toBe(200)
    await settleAll(pending)
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM deliveries WHERE pushed = 0').get()).toEqual({ n: 2 })

    // Batch là transaction: một câu hỏng thì không để lại tín hiệu "mồ côi" không có dòng giao.
    const broken = fakeD1(schema)
    seed(broken)
    broken.raw.exec("CREATE TRIGGER no_del BEFORE INSERT ON deliveries BEGIN SELECT RAISE(ABORT, 'disk full'); END;")
    const r2 = await handle(new Request(`${WORKER}/webhook?key=${HOOK_KEY}`, { method: 'POST', body: BUY }), { DB: broken, SYNC_KEY }, ctx, { now: () => now, fetchFn: down, retryMs: [0], tg: noTg, tgWaitMs: -1 })
    expect(r2.status).toBe(500)
    expect(broken.raw.prepare('SELECT COUNT(*) AS n FROM signals').get()).toEqual({ n: 0 })
    expect(broken.raw.prepare('SELECT hits FROM hooks').get()).toEqual({ hits: 0 })
  })

  it('D1 chưa áp migration 0009: webhook, đẩy, ack, trang quản lý vẫn chạy như cũ (không mất tín hiệu)', async () => {
    const db = fakeD1(schemaBefore0009)
    seed(db)
    const env: Env = { DB: db, SYNC_KEY }
    const ok = (async () => new Response(JSON.stringify({ ok: true, now_ms: Date.now(), lat: [{ wid: 1, ea: 5, fill: 9 }] }), { status: 200 })) as typeof fetch
    const r = await handle(new Request(`${WORKER}/webhook?key=${HOOK_KEY}`, { method: 'POST', body: BUY }), env, ctx, { now: () => now, fetchFn: ok, retryMs: [0], tg: noTg, tgWaitMs: -1 })
    expect(r.status).toBe(200)
    await settleAll(pending)
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM deliveries WHERE pushed = 1').get()).toEqual({ n: 2 })
    // Kéo bù + ack đời cũ.
    db.raw.exec('UPDATE deliveries SET pushed = 0')
    const ack = await handle(new Request(`${WORKER}/api/ack`, { method: 'POST', headers: { authorization: `Bearer ${SYNC_KEY}` }, body: JSON.stringify({ ids: [1], lat: [{ wid: 1, ea: 1 }] }) }), env, ctx, { now: () => now })
    expect(ack.status).toBe(200)
    // Server đời cũ (id rỗng) không có dòng giao nào ở đây: chỉ kiểm không lỗi; VPS thật dùng Server ID.
    expect(await ack.json()).toEqual({ ok: true, acked: 1 })
    // Trang quản lý: số đo bỏ trống thay vì lỗi.
    const { latencyByServer, signalHops } = await import('../worker/src/latency')
    expect((await latencyByServer(env, ['vps-a'], now)).size).toBe(0)
    expect((await signalHops(env, [1])).size).toBe(0)
  })

  it('/api/ack: một câu cho cả danh sách, ghi giờ xác nhận + đường kéo bù, và lưu số đo EA gửi kèm', async () => {
    const db = fakeD1(schema)
    seed(db)
    const env: Env = { DB: db, SYNC_KEY }
    db.raw.exec(`INSERT INTO signals (id, created, raw, recv_ms) VALUES (1, ${now}, 'x', 1000), (2, ${now}, 'y', 1000), (3, ${now}, 'z', 1000);
      INSERT INTO deliveries (sid, server, pushed) VALUES (1, '', 0), (2, '', 0), (3, '', 1);`)
    const res = await handle(
      new Request(`${WORKER}/api/ack`, { method: 'POST', headers: { authorization: `Bearer ${SYNC_KEY}` }, body: JSON.stringify({ ids: [1, 2, 2, 3, -4, 'x'], lat: [{ wid: 1, ea: 120, fill: 900 }, { wid: 99, ea: 1 }] }) }),
      env,
      ctx,
      { now: () => now },
    )
    expect(await res.json()).toEqual({ ok: true, acked: 3 })
    const rows = db.raw.prepare('SELECT sid, pushed, via, ea_ms, fill_ms, at_ms IS NOT NULL AS has_at FROM deliveries ORDER BY sid').all()
    expect(rows).toEqual([
      { sid: 1, pushed: 1, via: 'pull', ea_ms: 120, fill_ms: 900, has_at: 1 },
      { sid: 2, pushed: 1, via: 'pull', ea_ms: null, fill_ms: null, has_at: 1 },
      // Đã giao bằng đường đẩy từ trước: không ghi đè.
      { sid: 3, pushed: 1, via: null, ea_ms: null, fill_ms: null, has_at: 0 },
    ])
  })

  it('đẩy: đọc giờ VPS để ước lượng lệch giờ (trang quản lý cảnh báo từ 30 giây) và lưu số đo EA VPS gửi kèm', async () => {
    const db = fakeD1(schema)
    seed(db)
    db.raw.exec(`INSERT INTO signals (id, created, raw, recv_ms) VALUES (7, ${now - 30}, 'old', 1); INSERT INTO deliveries (sid, server, pushed, at_ms, via) VALUES (7, 'vps-a', 1, 500, 'push');`)
    const env: Env = { DB: db, SYNC_KEY }
    const skewed = (async () => new Response(JSON.stringify({ ok: true, now_ms: Date.now() + 45_000, lat: [{ wid: 7, ea: 300, fill: 1800 }] }), { status: 200 })) as typeof fetch
    await handle(new Request(`${WORKER}/webhook?key=${HOOK_KEY}`, { method: 'POST', body: BUY }), env, ctx, { now: () => now, fetchFn: skewed, retryMs: [0], tg: noTg, tgWaitMs: -1 })
    await settleAll(pending)
    const d = JSON.parse((db.raw.prepare("SELECT v FROM kv WHERE k = 'push:vps-a'").get() as { v: string }).v) as { ok: boolean; skew_ms: number }
    expect(d.ok).toBe(true)
    expect(d.skew_ms).toBeGreaterThan(40_000)
    expect(d.skew_ms).toBeLessThan(50_000)
    expect(db.raw.prepare("SELECT ea_ms, fill_ms FROM deliveries WHERE sid = 7 AND server = 'vps-a'").get()).toEqual({ ea_ms: 300, fill_ms: 1800 })
  })

  it('kéo bù trả kèm now_ms (ms) để VPS ước lượng lệch giờ', async () => {
    const db = fakeD1(schema)
    const env: Env = { DB: db, SYNC_KEY }
    const r = await handle(new Request(`${WORKER}/api/pull`, { headers: { authorization: `Bearer ${SYNC_KEY}` } }), env, ctx, { now: () => now })
    const j = (await r.json()) as { now: number; now_ms: number }
    expect(Math.abs(j.now_ms - Date.now())).toBeLessThan(5000)
  })
})

// ---------------- Telegram: VPS giữ chỗ trước khi Worker kịp lập lượt ----------------
describe('Worker: Telegram lập lượt sau khi đẩy', () => {
  const now = 4_000_000
  const route: TgRoute = { group: 'c_aaaaaaaaaaaa', chat: CHAT, thread: null, token: TOKEN, reply: true, symbols: [] }
  const resolver: TgResolver = { routes: async () => [route], migrate: async () => {} }

  function stored(created: number) {
    const db = fakeD1(schema)
    db.raw.exec(`INSERT INTO signals (id, created, raw) VALUES (1, ${created}, '${BUY}'); INSERT INTO deliveries (sid, server, pushed) VALUES (1, 'vps-a', 1);`)
    return { DB: db, SYNC_KEY } as Env & { DB: ReturnType<typeof fakeD1> }
  }
  const claim = async (env: Env, r?: TgResolver, at = now) => ((await (await claimForVps(env, 'vps-a', { items: [{ wid: 1, chat: CHAT }] }, at, r)).json()) as { results: Record<string, unknown>[] }).results[0]

  it('VPS xin giữ chỗ khi lượt giao chưa kịp ghi: Worker tự lập lượt rồi cấp chỗ (không trả "unknown" làm mất đường dự phòng)', async () => {
    const env = stored(now)
    expect(await claim(env, resolver)).toMatchObject({ grant: true })
    const rows = env.DB.raw.prepare('SELECT sid, chat, state, holder FROM tg_deliveries').all()
    expect(rows).toEqual([{ sid: 1, chat: CHAT, state: 'pending', holder: 'vps:vps-a' }])
  })

  it('lượt lập muộn trong waitUntil chạy sau đó không tạo dòng thứ hai, không lấy mất chỗ của VPS', async () => {
    const env = stored(now)
    await claim(env, resolver)
    const { planTelegram } = await import('../worker/src/telegram-push')
    await planTelegram(env, resolver, 1, BUY, ['vps-a'], now)
    expect(env.DB.raw.prepare('SELECT COUNT(*) AS n, MAX(holder) AS h FROM tg_deliveries').get()).toEqual({ n: 1, h: 'vps:vps-a' })
  })

  it('tín hiệu đã cũ (quá 60 giây) hoặc không có nguồn nhóm: giữ hành vi cũ ("unknown")', async () => {
    expect(await claim(stored(now - 61), resolver)).toMatchObject({ grant: false, state: 'unknown' })
    expect(await claim(stored(now))).toMatchObject({ grant: false, state: 'unknown' })
  })

  it('VPS không phải đích của tín hiệu thì không được lập lượt hộ', async () => {
    const env = stored(now)
    const r = (await (await claimForVps(env, 'vps-x', { items: [{ wid: 1, chat: CHAT }] }, now, resolver)).json()) as { results: Record<string, unknown>[] }
    expect(r.results[0]).toMatchObject({ grant: false, state: 'unknown' })
    expect(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM tg_deliveries').get()).toEqual({ n: 0 })
  })
})

// ---------------- VPS: đo từng chặng ----------------
describe('VPS: độ trễ từng chặng và lệch giờ', () => {
  let app: App
  let base = ''
  let now = 5_000_000
  let ms = 1_700_000_000_000
  let env: Env & { DB: ReturnType<typeof fakeD1> }
  let pending: Promise<unknown>[] = []
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
  const noTg: TgResolver = { routes: async () => [], migrate: async () => {} }
  const toVps = (async (input: string | URL | Request, init?: RequestInit) => fetch(String(input).replace(VPS, base), init)) as typeof fetch
  const worker = (path: string, init: RequestInit = {}) => handle(new Request(`${WORKER}${path}`, init), env, ctx, { now: () => now, fetchFn: toVps, retryMs: [0], tg: noTg, tgWaitMs: -1 })
  const toWorker = (async (input: string | URL | Request, init?: RequestInit) => worker(String(input).slice(WORKER.length), init)) as typeof fetch
  const auth = { authorization: `Bearer ${SYNC_KEY}`, 'content-type': 'application/json' }
  const ping = async (login: string, extra: Record<string, unknown> = {}) =>
    (await (await fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}` }, body: JSON.stringify({ tid: `${login}@Demo`, login, server: 'Demo', ...extra }) })).json()) as { signals: { id: number }[] }
  const state = async () =>
    (await (await fetch(`${base}/api/state`)).json()) as {
      signals: { id: number; lat: { via: string; wv_ms: number | null; ea_ms: number | null; fill_ms: number | null } | null }[]
      latency: { n: number; ea: { p50: number }; fill: { p50: number }; terms: { tid: string }[] }
      terminals: { lat: { ea: { n: number } } | null }[]
      clock: { level: string; skew_ms: number } | null
    }

  beforeEach(async () => {
    now = 5_000_000
    ms = 1_700_000_000_000
    pending = []
    env = { DB: fakeD1(schema), WEBHOOK_KEY, SYNC_KEY }
    app = createApp(baseCfg({ syncKey: SYNC_KEY, workerUrl: WORKER }), { clock: () => now, msClock: () => ms, log: quiet })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    expect((await worker('/api/tunnel', { method: 'POST', headers: auth, body: JSON.stringify({ url: VPS }) })).status).toBe(200)
  })
  afterEach(() => app.close())

  it('Worker → VPS → EA nhận → EA báo vào lệnh: VPS ghi từng chặng, hiện trên giao diện, rồi báo ngược về Worker kèm lần đẩy sau', async () => {
    await ping('900001')
    await ping('900002')
    expect((await worker(`/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body: BUY })).status).toBe(200)
    await settleAll(pending)
    const vpsAt = ms
    ms += 400
    expect((await ping('900001')).signals.map((s) => s.id)).toEqual([1])
    ms += 300
    await ping('900002')
    ms += 1500
    await ping('900001', { acks: [{ id: 1, result: 'opened:3' }] })
    ms += 100
    await ping('900002', { acks: [{ id: 1, result: 'pending:3' }] })
    const st = await state()
    expect(st.signals[0]?.lat).toMatchObject({ via: 'push', ea_ms: 400, fill_ms: 2200 })
    // Worker → VPS: giờ VPS (ms giả) − giờ Worker (ms thật), chưa có ước lượng lệch giờ nên chỉ kiểm có số.
    expect(typeof st.signals[0]?.lat?.wv_ms).toBe('number')
    expect(st.latency).toMatchObject({ n: 1 })
    expect(st.latency.ea.p50).toBe(400)
    expect(st.latency.fill.p50).toBe(2200)
    expect(st.latency.terms).toHaveLength(2)
    expect(JSON.stringify(st.latency)).not.toContain('900001')
    expect(st.terminals.every((t) => t.lat !== null && t.lat.ea.n === 1)).toBe(true)
    expect(vpsAt).toBe(1_700_000_000_000)

    // Tín hiệu kế tiếp: phản hồi đẩy mang số đo của tín hiệu 1 về Worker (không tốn request nào thêm).
    now += 200
    expect((await worker(`/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body: SELL })).status).toBe(200)
    await settleAll(pending)
    expect(env.DB.raw.prepare("SELECT ea_ms, fill_ms, via FROM deliveries WHERE sid = 1 AND server = ''").get()).toEqual({ ea_ms: 400, fill_ms: 2200, via: 'push' })
    // Đã báo một lần thì không báo lại.
    expect(app.latency.takeReport()).toEqual([])
  })

  it('tín hiệu EA không vào lệnh (lọc symbol, tắt...) được báo sau 2 phút với phần đã có, hoặc bỏ qua nếu không có gì', async () => {
    await ping('900001')
    await worker(`/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body: BUY })
    await settleAll(pending)
    ms += 250
    await ping('900001')
    expect(app.latency.takeReport()).toEqual([])
    ms += 120_000
    expect(app.latency.takeReport()).toEqual([{ wid: 1, ea: 250, fill: null }])
  })

  it('kéo bù: chặng được ghi "pull"; ack gửi kèm số đo EA; lệch giờ đo ở mỗi lần kéo và cảnh báo trên giao diện', async () => {
    // VPS chậm hơn Worker 40 giây: Worker trả now_ms lớn hơn giờ VPS.
    const skewedWorker = (async (input: string | URL | Request, init?: RequestInit) => {
      const res = await toWorker(input, init)
      if (!String(input).endsWith('/api/pull')) return res
      const j = (await res.json()) as Record<string, unknown>
      return new Response(JSON.stringify({ ...j, now_ms: Date.now() + 40_000 }), { status: 200 })
    }) as typeof fetch
    const sync = new WorkerSync({ workerUrl: WORKER, syncKey: SYNC_KEY, pollSec: 30, log: quiet, ingest: app.ingestFromWorker, fetchFn: skewedWorker, clock: () => now, onSkew: (x) => app.latency.noteSkew(x, 'pull'), latReport: () => app.latency.takeReport() })
    await ping('900001')
    // VPS không nhận được lần đẩy (tunnel rớt đúng lúc alert): Worker giữ tín hiệu chờ kéo bù.
    const failing = (async () => {
      throw new Error('tunnel rớt')
    }) as typeof fetch
    await handle(new Request(`${WORKER}/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body: BUY }), env, ctx, { now: () => now, fetchFn: failing, retryMs: [0], tg: noTg, tgWaitMs: -1 })
    await settleAll(pending)
    expect(await sync.pullOnce()).toBe(true)
    const st = await state()
    expect(st.signals[0]?.lat?.via).toBe('pull')
    // Đồng hồ ms của VPS trong test là giả nên chỉ kiểm dấu và mức: VPS chậm hơn Worker (âm), vượt ngưỡng 30 giây.
    expect(st.clock?.level).not.toBe('ok')
    expect(env.DB.raw.prepare("SELECT pushed, via FROM deliveries WHERE sid = 1 AND server = ''").get()).toEqual({ pushed: 1, via: 'pull' })
  })

  it('/api/ping (nút Đo độ trễ) trả kèm now_ms', async () => {
    const r = await worker('/api/pull', { headers: auth })
    expect(r.status).toBe(200)
    const { signBody } = await import('../src/shared/hmac')
    const body = JSON.stringify({ probe: 1 })
    const p = await fetch(`${base}/api/ping`, { method: 'POST', headers: { 'x-ocean-ts': String(now), 'x-ocean-sig': await signBody(SYNC_KEY, now, body) }, body })
    expect(((await p.json()) as { now_ms: number }).now_ms).toBe(ms)
  })
})

describe('VPS: sổ độ trễ', () => {
  it('lệch giờ: ghi log một lần khi đổi mức, hết hạn sau 3 giờ không đo lại', async () => {
    const db = new DatabaseSync(':memory:')
    let t = 1_000_000
    const logs: string[] = []
    const book = new LatencyBook(db, () => t, { debug() {}, info: (m: string) => logs.push(`i ${m}`), warn: (m: string) => logs.push(`w ${m}`), error() {} } as never)
    book.noteSkew(5_000, 'pull')
    expect(book.clock()).toMatchObject({ level: 'ok', skew_ms: 5000 })
    book.noteSkew(-45_000, 'pull')
    book.noteSkew(-46_000, 'pull')
    expect(book.clock()).toMatchObject({ level: 'warn' })
    book.noteSkew(130_000, 'pull')
    expect(book.clock()?.level).toBe('alert')
    book.noteSkew(1_000, 'pull')
    expect(logs).toHaveLength(3)
    expect(logs[0]).toContain('chậm hơn Worker 45 giây')
    expect(logs[2]?.startsWith('i ')).toBe(true)
    t += 3 * 3600 * 1000 + 1
    expect(book.clock()).toBeNull()
  })

  it('chặng Worker → VPS trừ lệch giờ ước lượng; ack lạ (tín hiệu không có trong sổ) bị bỏ qua', async () => {
    const db = new DatabaseSync(':memory:')
    let t = 10_000_000
    const book = new LatencyBook(db, () => t)
    book.noteSkew(60_000, 'pull')
    book.received(1, 'push', 11, t - 60_300)
    expect(book.view([1]).get(1)?.wv_ms).toBe(300)
    book.acked('x@Demo', 999, 'opened:3')
    expect(db.prepare('SELECT COUNT(*) AS n FROM lat_term').get()).toEqual({ n: 0 })
    t += 8 * 86_400_000
    book.takeReport()
    expect(db.prepare('SELECT COUNT(*) AS n FROM lat_sig').get()).toEqual({ n: 0 })
  })
})
