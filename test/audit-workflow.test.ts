import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Gateway } from '../src/gateway/gateway'
import { type App, createApp } from '../src/server/app'
import { MIGRATIONS, SCHEMA_VERSION, Store } from '../src/server/db'
import { FRESH_EXTRA_SEC, protectSec, purgeNow } from '../src/server/retention'
import { TelegramPush } from '../src/server/telegram-push'
import { WorkerSync } from '../src/server/worker-sync'
import { MAX_MAKEUP_SEC } from '../src/shared/makeup'
import { bareSymbol, dedupeKey, parseAlert } from '../src/shared/parse'
import { TG_API, type TgRoute, buildMessage } from '../src/shared/telegram-push'
import { type Env, handle } from '../worker/src/handler'
import { type TgResolver, claimForVps, cronTelegram } from '../worker/src/telegram-push'
import { EA_KEY, SYNC_KEY, WEBHOOK_KEY, baseCfg, fakeD1 } from './helpers'

/**
 * Rà lỗi luồng tín hiệu (vòng 2): mỗi nhóm `describe` ở đây là một lỗi đã chứng minh được (test hỏng trên bản ffbba14, qua sau khi sửa)
 * hoặc một hành vi của luồng chính chưa có test nào giữ. Xem docs/WORKFLOW-SPEC.md và round2/reports/audit-tests.md.
 * Telegram và Cloudflare KHÔNG BAO GIỜ được gọi thật: mọi request ra ngoài đi vào bản giả.
 */

const TOKEN = '123456789:AAEhBP0av28d0aDqSaaaaaaaaaaaaaaaaaa'
const CHAT = '-1001111111111'
const CHAT2 = '-1002222222222'
const BUY = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220'
const SELL = 'OCEAN VIP by Duong | SELL ENTRY | XAUUSD | M3 | Entry: 4118.000 | SL: 4125.970 | TP1 40%: 4111.624 | TP2 80%: 4105.248 | TP3 100%: 4102.060'

type Sent = { chat: string; text: string; reply: number | null; id: number }
type Behaviour = 'ok' | { code: number; migrate?: string }

/** Bot API giả: ghi lại mọi sendMessage; `plan[chat]` = phản ứng cho các lần gửi kế tiếp vào chat đó (hết hàng = ok). */
function fakeTelegram() {
  let nextId = 100
  const sent: Sent[] = []
  const plan: Record<string, Behaviour[]> = {}
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    expect(String(input).startsWith(`${TG_API}/bot${TOKEN}/sendMessage`)).toBe(true)
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    const chat = String(body.chat_id)
    const b = plan[chat]?.shift() ?? 'ok'
    if (b !== 'ok') {
      return new Response(JSON.stringify({ ok: false, error_code: b.code, description: 'Bad Request', parameters: b.migrate ? { migrate_to_chat_id: Number(b.migrate) } : {} }), { status: b.code })
    }
    const id = nextId++
    const rp = body.reply_parameters as { message_id?: number } | undefined
    sent.push({ chat, text: String(body.text), reply: rp?.message_id ?? null, id })
    return new Response(JSON.stringify({ ok: true, result: { message_id: id, chat: { id: Number(chat) } } }), { status: 200 })
  }) as typeof fetch
  return { fetchFn, sent, plan }
}

// ---------- Khung chạy: Worker thật (D1 giả trên node:sqlite) ↔ Server thật (+ TelegramPush) ----------
const WORKER = 'https://worker.test'
const VPS = 'https://vps.test'
const quiet = { debug() {}, info() {}, warn() {}, error() {} }

let app: App
let base = ''
let now = 2_000_000
/** Đồng hồ VPS lệch so với Worker bao nhiêu giây (dương = VPS chạy nhanh). */
let vpsSkew = 0
let env: Env & { DB: ReturnType<typeof fakeD1> }
let pending: Promise<unknown>[] = []
let vpsUp = true
let tg: ReturnType<typeof fakeTelegram>
let push: TelegramPush
let routes: TgRoute[]
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
const settle = async () => {
  while (pending.length > 0) {
    const p = pending
    pending = []
    await Promise.all(p)
  }
}
const route = (over: Partial<TgRoute> = {}): TgRoute => ({ group: 'c_aaaaaaaaaaaa', chat: CHAT, thread: null, token: TOKEN, reply: true, symbols: [], ...over })
const resolver: TgResolver = { routes: async () => routes, migrate: async () => undefined }
const toVps = (async (input: string | URL | Request, init?: RequestInit) => {
  const u = String(input)
  if (u.startsWith(TG_API)) return tg.fetchFn(input, init)
  if (!vpsUp) throw new Error('VPS sập')
  return fetch(u.replace(VPS, base), init)
}) as typeof fetch
const worker = (p: string, init: RequestInit = {}) => handle(new Request(`${WORKER}${p}`, init), env, ctx, { now: () => now, fetchFn: toVps, retryMs: [0], tg: resolver, tgWaitMs: -1 })
const toWorker = (async (input: string | URL | Request, init?: RequestInit) => {
  const u = String(input)
  if (u.startsWith(TG_API)) return tg.fetchFn(input, init)
  return worker(u.slice(WORKER.length), init)
}) as typeof fetch
const hook = (body: string) => worker(`/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body })
const auth = { authorization: `Bearer ${SYNC_KEY}`, 'content-type': 'application/json' }
const vpsNow = () => now + vpsSkew
const mkSync = () => new WorkerSync({ workerUrl: WORKER, syncKey: SYNC_KEY, pollSec: 30, log: quiet, ingest: app.ingestFromWorker, fetchFn: toWorker, clock: vpsNow })
const serverSignals = () => app.store.db.prepare('SELECT id, wid, received_at, kind FROM signals ORDER BY id').all() as { id: number; wid: number | null; received_at: number; kind: string }[]
const pushedFlags = () => (env.DB.raw.prepare('SELECT sid, pushed FROM deliveries ORDER BY sid').all() as { sid: number; pushed: number }[]).map((r) => [r.sid, r.pushed])

async function boot(): Promise<void> {
  app = createApp(baseCfg({ syncKey: SYNC_KEY, workerUrl: WORKER }), { clock: vpsNow, onSignal: (id) => push?.enqueue(id) })
  push = new TelegramPush({
    db: app.store.db,
    log: quiet,
    // Phần quản lý thật đổi chat_id của nhóm khi nhóm lên siêu nhóm: bản giả làm y như vậy.
    resolver: { routes: () => routes, migrate: (group, chat) => void (routes = routes.map((r) => (r.group === group ? { ...r, chat } : r))) },
    worker: () => ({ url: WORKER, key: SYNC_KEY, serverId: '' }),
    fetchFn: toWorker,
    clock: vpsNow,
    autoKick: false,
  })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  expect((await worker('/api/tunnel', { method: 'POST', headers: auth, body: JSON.stringify({ url: VPS }) })).status).toBe(200)
}

beforeEach(async () => {
  now = 2_000_000
  vpsSkew = 0
  vpsUp = true
  pending = []
  tg = fakeTelegram()
  routes = [route()]
  env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), WEBHOOK_KEY, SYNC_KEY }
  await boot()
})
afterEach(() => app.close())

describe('Lỗi 1: chống trùng phía Server tính theo giờ Worker nhận, không theo giờ kéo bù', () => {
  it('Store: hai tín hiệu giống hệt (TradingView bắn hai lần) kéo bù muộn hơn cửa sổ chống trùng vẫn chỉ thành một dòng', () => {
    const p = parseAlert(BUY)
    const key = dedupeKey(p as Exclude<typeof p, { kind: 'unknown' }>)
    const T = 5_000_000
    // VPS sập 400 giây (> dedupeSec 300), sống lại và kéo bù cả hai wid trong một lượt.
    const a = app.store.insertSignal(p, BUY, key, T + 400, 300, { wid: 10, receivedAt: T })
    const b = app.store.insertSignal(p, BUY, key, T + 400, 300, { wid: 11, receivedAt: T + 1 })
    expect('id' in a).toBe(true)
    expect(b).toEqual({ duplicateOf: (a as { id: number }).id })
  })

  it('Store: webhook trực tiếp giữ nguyên hành vi cũ (trong 300 giây = trùng, quá 300 giây = tín hiệu mới)', () => {
    const p = parseAlert(SELL)
    const key = dedupeKey(p as Exclude<typeof p, { kind: 'unknown' }>)
    const a = app.store.insertSignal(p, SELL, key, 1000, 300)
    expect(app.store.insertSignal(p, SELL, key, 1300, 300)).toEqual({ duplicateOf: (a as { id: number }).id })
    expect('id' in app.store.insertSignal(p, SELL, key, 1301, 300)).toBe(true)
  })

  it('đường thật: VPS sập 400 giây, alert bắn hai lần → Server một dòng, nhóm Telegram một tin (trước đây VPS gửi thêm tin trùng)', async () => {
    vpsUp = false
    await hook(BUY)
    await hook(BUY)
    await settle()
    // Worker chỉ tạo một lượt Telegram (chống trùng phía Worker) và tự gửi thay khi VPS sập.
    now += 30
    expect(await cronTelegram(env, resolver, toVps, now)).toBe(1)
    now += 370
    vpsUp = true
    expect(await mkSync().pullOnce()).toBe(true)
    expect(serverSignals()).toHaveLength(1)
    await push.tick()
    await push.tick()
    expect(tg.sent).toHaveLength(1)
    // Cả hai wid đều được ack để Worker không kéo bù lại mãi.
    expect(pushedFlags()).toEqual([
      [1, 1],
      [2, 1],
    ])
  })
})

describe('Lỗi 2: "Xóa tất cả đã xong" không được xóa tín hiệu EA đang bù lệnh', () => {
  it('cửa sổ bảo vệ = max(maxAgeSec, cửa sổ bù lệnh tối đa) + 60 giây', () => {
    expect(protectSec({ maxAgeSec: 120 })).toBe(MAX_MAKEUP_SEC + FRESH_EXTRA_SEC)
    expect(protectSec({ maxAgeSec: 3600 })).toBe(3600 + FRESH_EXTRA_SEC)
  })

  it('tín hiệu 400 giây tuổi (EA bù lệnh mặc định 300 giây, tối đa 1800 giây) được giữ; tín hiệu 2000 giây thì xóa', () => {
    const at = (age: number, raw: string) => {
      const r = app.store.insertSignal(parseAlert(raw), raw, null, now - age, 0)
      return (r as { id: number }).id
    }
    const old = at(2000, SELL)
    const making = at(400, BUY)
    app.store.ack('t1', making, 'partial:1/3_price_dev', now - 390)
    app.store.ack('t1', old, 'opened:3', now - 1990)
    const r = purgeNow(app.store, { maxAgeSec: 120, retentionDays: 7, retentionHour: 3 }, { kind: 'all' }, now, false)
    expect(r).toEqual({ deleted: 1, kept_fresh: 1 })
    const left = app.store.db.prepare('SELECT id FROM signals').all() as { id: number }[]
    expect(left.map((x) => x.id)).toEqual([making])
    // Bản ghi giao nhận dở dang vẫn còn để Server biết mà giao lại cho EA bù.
    expect(app.store.deliveriesFor([making])).toMatchObject([{ result: 'partial:1/3_price_dev' }])
  })
})

describe('Lỗi 3: Gateway không làm mất ack khi EA ping chồng nhau', () => {
  it('ping A hụt (cất ack opened:3) trong lúc ping B đang chờ Server: B xong không được xóa ack của A', async () => {
    const bodies: { acks: { id: number; result: string }[] }[] = []
    let releaseB: () => void = () => {}
    let call = 0
    const fetchFn = (async (_u: string | URL | Request, init?: RequestInit) => {
      const n = ++call
      bodies.push(JSON.parse(String(init?.body)))
      if (n === 1) {
        // Ping B: Server chậm, trả lời sau khi ping A đã hụt.
        await new Promise<void>((r) => (releaseB = r))
        return new Response(JSON.stringify({ now, signals: [] }), { status: 200 })
      }
      if (n === 2) throw new Error('mạng chập') // Ping A
      return new Response(JSON.stringify({ now, signals: [] }), { status: 200 })
    }) as typeof fetch
    const gw = new Gateway({ port: 0, serverUrl: 'http://srv.test', key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 1500 }, fetchFn, () => now)
    const ea = (acks = '') => `login=900001\nserver=Demo\nver=0.1.0\nacks=${acks}`
    const b = gw.handlePing(ea())
    await new Promise((r) => setImmediate(r))
    expect((await gw.handlePing(ea('7:opened:3'))).status).toBe(502)
    releaseB()
    expect((await b).status).toBe(200)
    await gw.handlePing(ea())
    expect(bodies[2]?.acks).toEqual([{ id: 7, result: 'opened:3' }])
  })

  it('ack tự sinh (bad_sig/skipped_tf) gộp với ack đang chờ, không ghi đè', async () => {
    const bodies: { acks: { id: number; result: string }[] }[] = []
    let call = 0
    const fetchFn = (async (_u: string | URL | Request, init?: RequestInit) => {
      call++
      bodies.push(JSON.parse(String(init?.body)))
      if (call === 2) throw new Error('mạng chập')
      // Lần 1 trả về một tín hiệu chữ ký sai → Gateway tự sinh ack bad_sig.
      const signals = call === 1 ? [{ id: 3, kind: 'entry', side: 'buy', symbol: 'XAUUSD', tf: 'M3', entry: 1, sl: 0.5, tp1: 2, tp2: 3, tp3: 4, tp: null, status: null, received_at: now, sig: 'x' }] : []
      return new Response(JSON.stringify({ now, signals }), { status: 200 })
    }) as typeof fetch
    const gw = new Gateway({ port: 0, serverUrl: 'http://srv.test', key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 1500 }, fetchFn, () => now)
    const ea = (acks = '') => `login=900001\nserver=Demo\nver=0.1.0\nacks=${acks}`
    await gw.handlePing(ea())
    expect((await gw.handlePing(ea('9:opened:3'))).status).toBe(502)
    await gw.handlePing(ea())
    expect(bodies[2]?.acks).toEqual([
      { id: 3, result: 'bad_sig' },
      { id: 9, result: 'opened:3' },
    ])
    // Gửi được rồi thì không gửi lại nữa.
    await gw.handlePing(ea())
    expect(bodies[3]?.acks).toEqual([])
  })
})

describe('Lỗi 4: nhóm lên siêu nhóm khi còn tín hiệu chờ gửi → không gửi trùng', () => {
  it('VPS gửi tin 1 gặp migrate; tin 2 (đang chờ, khóa chat cũ ở VPS) vẫn được Worker cho giữ chỗ, Worker không gửi lần hai', async () => {
    tg.plan[CHAT] = [{ code: 400, migrate: CHAT2 }]
    await hook(BUY)
    await hook(SELL)
    await settle()
    await push.tick()
    expect(tg.sent.map((s) => s.chat)).toEqual([CHAT2, CHAT2])
    // Worker: cả hai lượt đã chuyển sang chat mới và ghi "đã gửi bởi VPS".
    const rows = env.DB.raw.prepare('SELECT sid, chat, state, sent_by FROM tg_deliveries ORDER BY sid').all()
    expect(rows).toMatchObject([
      { sid: 1, chat: CHAT2, state: 'sent', sent_by: 'vps:' },
      { sid: 2, chat: CHAT2, state: 'sent', sent_by: 'vps:' },
    ])
    now += 60
    expect(await cronTelegram(env, resolver, toVps, now)).toBe(0)
    expect(tg.sent).toHaveLength(2)
  })

  it('giữ chỗ theo khóa chat cũ trả về đúng khóa VPS đã hỏi; chat lạ vẫn là unknown', async () => {
    vpsUp = false
    await hook(BUY)
    await settle()
    // Worker tự gửi và gặp migrate → chuyển lượt giao sang chat mới, ghi bí danh.
    tg.plan[CHAT] = [{ code: 400, migrate: CHAT2 }]
    await hook(SELL)
    await settle()
    env.DB.raw.prepare("UPDATE tg_deliveries SET state = 'sent', message_id = 1 WHERE sid = 1").run()
    now += 30
    await cronTelegram(env, resolver, toVps, now)
    expect(tg.sent).toMatchObject([{ chat: CHAT2 }])
    const res = (await (await claimForVps(env, '', { items: [{ wid: 2, chat: CHAT }, { wid: 2, chat: '-100999' }] }, now)).json()) as { results: { chat: string; state?: string; message_id?: number }[] }
    expect(res.results).toMatchObject([
      { chat: CHAT, state: 'sent', message_id: 100 },
      { chat: '-100999', state: 'unknown' },
    ])
  })
})

describe('Đồng hồ lệch giữa Worker và VPS', () => {
  it('VPS chạy nhanh 400 giây: Worker đẩy bị bad_time (dừng ngay, không thử thừa), kéo bù vẫn giao, tuổi tín hiệu tính theo Worker', async () => {
    app.close()
    vpsSkew = 400
    await boot()
    expect((await hook(BUY)).status).toBe(200)
    await settle()
    expect(pushedFlags()).toEqual([[1, 0]])
    const diag = env.DB.raw.prepare("SELECT v FROM kv WHERE k = 'push:'").get() as { v: string }
    expect(JSON.parse(diag.v)).toMatchObject({ ok: false, tries: 1, status: 401, error: 'bad_time' })
    now += 5
    expect(await mkSync().pullOnce()).toBe(true)
    // received_at = giờ VPS - tuổi do Worker tính (5 giây), nên EA vẫn thấy tín hiệu còn mới dù đồng hồ VPS lệch.
    expect(serverSignals()).toMatchObject([{ wid: 1, received_at: vpsNow() - 5 }])
    const gw = new Gateway({ port: 0, serverUrl: base, key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 1500 }, fetch, vpsNow)
    await gw.handlePing('login=900001\nserver=Demo\nver=0.1.0\nacks=')
    app.store.db.prepare('UPDATE terminals SET cursor = 0').run()
    const out = await gw.handlePing('login=900001\nserver=Demo\nver=0.1.0\nacks=')
    expect(out.text.split('\n').find((l) => l.startsWith('S|'))?.split('|').at(-1)).toBe('5')
    expect(pushedFlags()).toEqual([[1, 1]])
  })
})

describe('Kéo bù: cửa sổ và cách ly giữa các VPS', () => {
  it('Worker chỉ cho kéo tín hiệu trong 1 giờ; ack chỉ đánh dấu tín hiệu của chính VPS đó', async () => {
    vpsUp = false
    await hook(BUY)
    await settle()
    now += 3601
    const r = (await (await worker('/api/pull', { headers: auth })).json()) as { items: unknown[] }
    expect(r.items).toEqual([])
    // ack của một wid không thuộc VPS này (hoặc không tồn tại) không làm gì sai.
    const a = (await (await worker('/api/ack', { method: 'POST', headers: auth, body: JSON.stringify({ ids: [1, 99, -1, 'x'] }) })).json()) as { acked: number }
    expect(a.acked).toBe(2)
    expect(pushedFlags()).toEqual([[1, 1]])
  })
})

describe('Nâng cấp SQLite của bản cài từ mọi phiên bản cũ', () => {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
  const shape = (db: InstanceType<typeof DatabaseSync>) => {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((t) => t.name)
    return tables.map((t) => `${t}(${(db.prepare(`PRAGMA table_info(${t})`).all() as { name: string; type: string }[]).map((c) => `${c.name}:${c.type}`).join(',')})`)
  }
  let dir = ''
  // Mọi kết nối SQLite mở trong test đều được ghi lại và đóng ở afterEach, kể cả khi test hỏng giữa chừng: trên Windows,
  // kết nối còn mở giữ khóa tệp .db/-wal/-shm và rmSync ném EBUSY, che mất lỗi thật của test.
  let handles: { close: () => void }[] = []
  const track = <T extends { close: () => void }>(db: T): T => (handles.push(db), db)
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-upgrade-'))
    handles = []
  })
  afterEach(() => {
    for (const h of handles.splice(0).reverse()) {
      try { h.close() } catch { /* đã đóng */ }
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('mỗi phiên bản schema 1..N-1 nâng lên N: giữ dữ liệu, cấu trúc giống hệt cài mới, mở lại không chạy migration lần hai', () => {
    const fresh = new Store(path.join(dir, 'fresh.db'))
    track(fresh.db)
    const want = shape(fresh.db)
    fresh.db.close()
    for (let v = 1; v < SCHEMA_VERSION; v++) {
      const file = path.join(dir, `v${v}.db`)
      const old = track(new DatabaseSync(file))
      for (let i = 0; i < v; i++) old.exec(MIGRATIONS[i] as string)
      old.exec(`PRAGMA user_version = ${v}`)
      old.prepare("INSERT INTO signals (received_at, dedupe, kind, raw) VALUES (1, 'k', 'entry', 'raw')").run()
      old.prepare("INSERT INTO terminals (tid, first_seen, last_seen, cursor) VALUES ('t', 1, 1, 0)").run()
      old.close()
      const st = new Store(file)
      track(st.db)
      expect((st.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
      expect(shape(st.db)).toEqual(want)
      expect(st.recentSignals(5)).toMatchObject([{ raw: 'raw', src: 'hook', wid: null }])
      expect(st.terminals()).toMatchObject([{ tid: 't', orders: '[]', positions: '[]' }])
      st.db.close()
      // Mở lại: không lỗi (ALTER TABLE chạy lần hai sẽ ném "duplicate column").
      track(new Store(file).db).close()
    }
  })

  it('migration hỏng giữa chừng thì quay lui, user_version giữ nguyên (lần sau chạy lại được)', () => {
    const file = path.join(dir, 'broken.db')
    const old = track(new DatabaseSync(file))
    old.exec(MIGRATIONS[0] as string)
    old.exec('PRAGMA user_version = 1')
    // Bảng meta đã có sẵn (người dùng tự tạo / bản lỗi) → migration 2 hỏng ở CREATE TABLE meta.
    old.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)')
    old.close()
    // Store mở hỏng phải tự đóng kết nối của nó (nếu không, trên Windows tệp bị khóa tới khi tiến trình thoát).
    expect(() => new Store(file)).toThrow()
    // Đã đóng thật: kết nối WAL còn mở thì tệp -wal/-shm vẫn nằm đó.
    expect(existsSync(`${file}-wal`) || existsSync(`${file}-shm`)).toBe(false)
    const db = track(new DatabaseSync(file))
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(1)
    expect((db.prepare('PRAGMA table_info(signals)').all() as { name: string }[]).some((c) => c.name === 'wid')).toBe(false)
    db.close()
  })
})

describe('Lỗi 5: symbol kèm tiền tố sàn TradingView (OANDA:XAUUSD) chỉ lấy symbol trần', () => {
  const pfx = (raw: string, sym: string) => raw.replace('| XAUUSD |', `| ${sym} |`)

  it('bộ đọc: OANDA:XAUUSD, FX:EURUSD, chữ thường, khoảng trắng thừa đều ra symbol trần; tiền tố rỗng/symbol rỗng thì không đoán', () => {
    expect(bareSymbol('OANDA:XAUUSD')).toBe('XAUUSD')
    expect(bareSymbol('  oanda : xauusd ')).toBe('XAUUSD')
    expect(bareSymbol('FX:EURUSD')).toBe('EURUSD')
    expect(bareSymbol('BINANCE:BTCUSDT.P')).toBe('BTCUSDT.P')
    expect(bareSymbol('XAUUSD')).toBe('XAUUSD')
    expect(parseAlert(pfx(BUY, 'OANDA:XAUUSD'))).toMatchObject({ kind: 'entry', symbol: 'XAUUSD', tf: 'M3' })
    expect(parseAlert(pfx(BUY, ' oanda:xauusd  '))).toMatchObject({ kind: 'entry', symbol: 'XAUUSD' })
    const upd = 'OCEAN VIP by Duong | BUY | SL HIT | FX:EURUSD | M3 | Entry: 1.1 | SL: 1.09 | TP: 1.11'
    expect(parseAlert(upd)).toMatchObject({ kind: 'update', symbol: 'EURUSD' })
    // Không có gì sau dấu ':' hoặc phần sau có ký tự lạ: vẫn là khuôn lạ (lưu để xem, không giao), không đoán.
    expect(parseAlert(pfx(BUY, 'OANDA:')).kind).toBe('unknown')
    expect(parseAlert(pfx(BUY, 'OANDA:XAU;USD')).kind).toBe('unknown')
  })

  it('chống trùng và Telegram thấy symbol trần: OANDA:XAUUSD và XAUUSD cùng nội dung là một tín hiệu', () => {
    const a = parseAlert(pfx(BUY, 'OANDA:XAUUSD'))
    const b = parseAlert(BUY)
    expect(dedupeKey(a as Exclude<typeof a, { kind: 'unknown' }>)).toBe(dedupeKey(b as Exclude<typeof b, { kind: 'unknown' }>))
    const text = buildMessage(pfx(BUY, 'OANDA:XAUUSD'), a) as string
    expect(text).toContain('BUY XAUUSD')
    expect(text).not.toContain('OANDA')
  })

  it('đường thật: Worker → Server → Gateway: EA nhận dòng S với symbol trần (qua ánh xạ symbol), bộ lọc symbol và nhóm Telegram lọc XAUUSD đều nhận', async () => {
    routes = [route({ symbols: ['XAUUSD'] })]
    app.close()
    // Cấu hình như người dùng thật: ánh xạ XAUUSD → XAUUSDm của sàn, bộ lọc của bản cài chỉ nhận XAUUSD.
    app = createApp(baseCfg({ syncKey: SYNC_KEY, workerUrl: WORKER, symbolMap: { XAUUSD: 'XAUUSDm' }, symbolFilter: { '*': ['XAUUSD'] } } as Parameters<typeof baseCfg>[0]), {
      clock: vpsNow,
      onSignal: (id) => push?.enqueue(id),
    })
    push = new TelegramPush({ db: app.store.db, log: quiet, resolver: { routes: () => routes, migrate: () => undefined }, worker: () => ({ url: WORKER, key: SYNC_KEY, serverId: '' }), fetchFn: toWorker, clock: vpsNow, autoKick: false })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const gw = new Gateway({ port: 0, serverUrl: base, key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 1500 }, fetch, vpsNow)
    const ping = () => gw.handlePing('login=900001\nserver=Demo\nver=0.1.0\nacks=')
    await ping()
    expect((await hook(pfx(BUY, 'OANDA:XAUUSD'))).status).toBe(200)
    await settle()
    expect(app.store.recentSignals(5)).toMatchObject([{ kind: 'entry', symbol: 'XAUUSD' }])
    const line = (await ping()).text.split('\n').find((l) => l.startsWith('S|'))
    expect(line?.split('|')[3]).toBe('XAUUSDm')
    await push.tick()
    expect(tg.sent).toHaveLength(1)
    expect(tg.sent[0]?.text).toContain('BUY XAUUSD')
  })
})
