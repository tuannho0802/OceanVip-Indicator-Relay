import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { TelegramPush } from '../src/server/telegram-push'
import { WorkerSync } from '../src/server/worker-sync'
import { TG_API, type TgRoute } from '../src/shared/telegram-push'
import { type Env, handle } from '../worker/src/handler'
import { type TgResolver, cronTelegram, fastFailover } from '../worker/src/telegram-push'
import { SYNC_KEY, WEBHOOK_KEY, baseCfg, fakeD1 } from './helpers'

/** Telegram KHÔNG BAO GIỜ được gọi thật: mọi request tới api.telegram.org đi vào bản giả này. */
const TOKEN = '123456789:AAEhBP0av28d0aDqSaaaaaaaaaaaaaaaaaa'
const CHAT = '-1001111111111'
const CHAT2 = '-1002222222222'

// Bộ test này dựng lại khung hai đường của test/telegram-push.test.ts (Server thật + mã Worker thật trên D1 giả, Telegram giả).
const BUY = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220'
const SELL = 'OCEAN VIP by Duong | SELL ENTRY | XAUUSD | M3 | Entry: 4118.000 | SL: 4125.970 | TP1 40%: 4111.624 | TP2 80%: 4105.248 | TP3 100%: 4102.060'
const BUY_SL = 'OCEAN VIP by Duong | BUY | SL HIT | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP: 4106.220'
const SELL_TP1 = 'OCEAN VIP by Duong | SELL | TP1 HIT | XAUUSD | M3 | Entry: 4118.000 | SL: 4118.000 | TP: 4111.624'
const EUR = 'OCEAN VIP by Duong | BUY ENTRY | EURUSD | M3 | Entry: 1.10000 | SL: 1.09000 | TP1 40%: 1.10400 | TP2 80%: 1.10800 | TP3 100%: 1.11000'

type Sent = { chat: string; text: string; reply: number | null; id: number }
type Behaviour = 'ok' | { code: number; retry_after?: number; migrate?: string; description?: string } | 'timeout'

/** Bản giả của Bot API: ghi lại mọi sendMessage; `plan[chat]` = hàng đợi phản ứng cho các lần gửi kế tiếp vào chat đó (hết hàng = ok). */
function fakeTelegram() {
  let nextId = 100
  const sent: Sent[] = []
  const calls: { chat: string; body: Record<string, unknown> }[] = []
  const plan: Record<string, Behaviour[]> = {}
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    expect(url.startsWith(`${TG_API}/bot${TOKEN}/sendMessage`)).toBe(true)
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    const chat = String(body.chat_id)
    calls.push({ chat, body })
    const b = plan[chat]?.shift() ?? 'ok'
    if (b === 'timeout') {
      const e = new Error('timeout')
      e.name = 'TimeoutError'
      throw e
    }
    if (b !== 'ok') {
      return new Response(JSON.stringify({ ok: false, error_code: b.code, description: b.description ?? 'Bad Request', parameters: { ...(b.retry_after ? { retry_after: b.retry_after } : {}), ...(b.migrate ? { migrate_to_chat_id: Number(b.migrate) } : {}) } }), { status: b.code })
    }
    const id = nextId++
    const rp = body.reply_parameters as { message_id?: number } | undefined
    sent.push({ chat, text: String(body.text), reply: rp?.message_id ?? null, id })
    return new Response(JSON.stringify({ ok: true, result: { message_id: id, chat: { id: Number(chat) } } }), { status: 200 })
  }) as typeof fetch
  return { fetchFn, sent, calls, plan }
}

// ---------- Hai đường: VPS (Server thật + TelegramPush) và Worker (mã Worker thật trên D1 giả) ----------
const WORKER = 'https://worker.test'
const VPS = 'https://vps.test'
const quiet = { debug() {}, info() {}, warn() {}, error() {} }

let app: App
let base = ''
let now = 2_000_000
let env: Env & { DB: ReturnType<typeof fakeD1> }
let pending: Promise<unknown>[] = []
let vpsUp = true
let workerUp = true
let tg: ReturnType<typeof fakeTelegram>
let push: TelegramPush
let routes: TgRoute[]
let migrated: { group: string; chat: string }[]
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
const settle = async () => {
  while (pending.length > 0) {
    const p = pending
    pending = []
    await Promise.all(p)
  }
}

const route = (over: Partial<TgRoute> = {}): TgRoute => ({ group: 'c_aaaaaaaaaaaa', chat: CHAT, thread: null, token: TOKEN, reply: true, symbols: [], ...over })
/** Phần quản lý giả: Worker và VPS cùng một bộ nhóm (như sau khi đồng bộ). */
const resolver: TgResolver = {
  routes: async () => routes,
  migrate: async (_e, _s, group, chat) => void migrated.push({ group, chat }),
}

const toVps = (async (input: string | URL | Request, init?: RequestInit) => {
  const u = String(input)
  if (u.startsWith(TG_API)) return tg.fetchFn(input, init)
  if (!vpsUp) throw new Error('VPS sập')
  return fetch(u.replace(VPS, base), init)
}) as typeof fetch
const worker = (path: string, init: RequestInit = {}) => handle(new Request(`${WORKER}${path}`, init), env, ctx, { now: () => now, fetchFn: toVps, retryMs: [0], tg: resolver, tgWaitMs: -1 })
const toWorker = (async (input: string | URL | Request, init?: RequestInit) => {
  const u = String(input)
  if (u.startsWith(TG_API)) return tg.fetchFn(input, init)
  if (!workerUp) throw new Error('Worker không gọi được')
  return worker(u.slice(WORKER.length), init)
}) as typeof fetch
const hook = (body: string) => worker(`/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body })
const auth = { authorization: `Bearer ${SYNC_KEY}`, 'content-type': 'application/json' }
const setTunnel = (url: string | null) => worker('/api/tunnel', { method: 'POST', headers: auth, body: JSON.stringify({ url }) })
const mkSync = () => new WorkerSync({ workerUrl: WORKER, syncKey: SYNC_KEY, pollSec: 30, log: quiet, ingest: app.ingestFromWorker, fetchFn: toWorker, clock: () => now })
const tgRows = () => env.DB.raw.prepare('SELECT sid, chat, state, holder, sent_by, message_id FROM tg_deliveries ORDER BY sid, chat').all() as { sid: number; chat: string; state: string; holder: string | null; sent_by: string | null; message_id: number | null }[]
/** Worker tự gửi những gì còn treo (như Cron mỗi phút) tại thời điểm `now`. */
const cron = () => cronTelegram(env, resolver, toVps, now)

function boot(over: Parameters<typeof baseCfg>[0] = { syncKey: SYNC_KEY, workerUrl: WORKER }) {
  const linked = Boolean(over.workerUrl)
  app = createApp(baseCfg(over), { clock: () => now, onSignal: (id) => push?.enqueue(id) })
  push = new TelegramPush({
    db: app.store.db,
    log: quiet,
    resolver: { routes: () => routes, migrate: (group, chat) => void migrated.push({ group, chat }) },
    worker: () => (linked ? { url: WORKER, key: SYNC_KEY, serverId: '' } : null),
    fetchFn: toWorker,
    clock: () => now,
    autoKick: false,
  })
}

beforeEach(async () => {
  now = 2_000_000
  vpsUp = true
  workerUp = true
  pending = []
  migrated = []
  tg = fakeTelegram()
  routes = [route()]
  env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), WEBHOOK_KEY, SYNC_KEY }
  boot()
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  expect((await setTunnel(VPS)).status).toBe(200)
})
afterEach(() => app.close())

// Mẫu THẬT trong ảnh nhóm "Ocean Gold sigal" 23/12/2026: tin 30% và TP1 tới nhóm khi nhóm chưa có tin Entry của lệnh SELL XAUUSD M3 này.
const S_ENTRY = 'OCEAN VIP by Duong | SELL ENTRY | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245 | TP1 40%: 3597.828 | TP2 80%: 3591.976 | TP3 100%: 3589.050'
const S_PROT = 'OCEAN VIP by Duong | SELL | TP 30% PROTECTED | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245'
const S_TP1 = 'OCEAN VIP by Duong | SELL | TP1 40% | XAUUSD | M3 | Entry: 3603.680 | SL: 3603.680 | TP: 3597.828'
const S_SL = 'OCEAN VIP by Duong | SELL | SL HIT | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245 | TP: 3589.050'
const rowsFull = () => env.DB.raw.prepare('SELECT sid, chat, kind, state, error, anchor FROM tg_deliveries ORDER BY sid, chat').all() as { sid: number; chat: string; kind: string; state: string; error: string | null; anchor: number }[]
const step = async (alert: string) => {
  await hook(alert)
  await settle()
  await push.tick()
  now += 5
}

describe('Không gửi tin 30%/TP/SL khi nhóm chưa có tin Entry làm mốc', () => {
  it('ví dụ trong ảnh: Entry tới trước khi thêm nhóm → tin 30% và TP1 bị bỏ, ghi lý do no_entry (VPS và Worker)', async () => {
    routes = []
    await step(S_ENTRY)
    routes = [route()]
    await step(S_PROT)
    await step(S_TP1)
    expect(tg.calls).toHaveLength(0)
    expect(rowsFull()).toMatchObject([
      { sid: 2, kind: 'update', state: 'skipped', error: 'no_entry', anchor: 1 },
      { sid: 3, kind: 'update', state: 'skipped', error: 'no_entry', anchor: 1 },
    ])
    expect(push.statusFor([2, 3])).toMatchObject([{ state: 'skipped', error: 'no_entry' }, { state: 'skipped', error: 'no_entry' }])
    // Cron của Worker cũng không gửi lại.
    now += 120
    expect(await cron()).toBe(0)
    // Lệnh mới có Entry đầy đủ thì mọi tin đều đi, tin sau trả lời tin Entry.
    const E2 = S_ENTRY.replace(/3603\.680/g, '3610.000')
    await step(E2)
    await step(S_PROT.replace('3603.680', '3610.000'))
    await step(S_TP1.replace(/3603\.680/g, '3610.000'))
    await step(S_SL.replace('3603.680', '3610.000'))
    expect(tg.sent.map((s) => [s.id, s.reply])).toEqual([[100, null], [101, 100], [102, 100], [103, 100]])
  })

  it('Entry đang bị Telegram bắt chờ (429): tin TP1 đợi Entry (kể cả quá 90 giây), Entry đi trước rồi TP1 trả lời Entry', async () => {
    tg.plan[CHAT] = [{ code: 429, retry_after: 200 }]
    await step(S_ENTRY)
    expect(tg.sent).toHaveLength(0)
    await step(S_TP1)
    now += 100 // quá TG_ORDER_WAIT_SEC (90 giây): trước đây tin TP1 sẽ đi một mình
    await push.tick()
    expect(tg.sent).toHaveLength(0)
    expect(rowsFull()[1]).toMatchObject({ state: 'pending' })
    // Hợp đồng giữ chỗ của VPS đã hết hạn: Worker gửi thay, vẫn đúng thứ tự (Entry trước, TP1 trả lời Entry).
    expect(await cron()).toBe(2)
    await push.tick()
    await push.tick()
    expect(tg.sent.map((s) => [s.id, s.reply])).toEqual([[100, null], [101, 100]])
  })

  it('Entry hỏng hẳn (Telegram từ chối vĩnh viễn): tin cập nhật sau đó bị bỏ, không gọi Telegram', async () => {
    tg.plan[CHAT] = [{ code: 400, description: 'Bad Request: message is too long' }]
    await step(S_ENTRY)
    await step(S_PROT)
    expect(tg.calls).toHaveLength(1)
    expect(rowsFull().map((r) => [r.kind, r.state, r.error])).toEqual([
      ['entry', 'failed', 'vps: tg_400: Bad Request: message is too long'],
      ['update', 'skipped', 'no_entry'],
    ])
  })

  it('VPS sập: Worker gửi thay cũng bỏ tin không có Entry; có Entry thì trả lời đúng tin', async () => {
    vpsUp = false
    routes = []
    await hook(S_ENTRY)
    await settle()
    routes = [route()]
    await hook(S_PROT)
    await settle()
    now += 12
    expect(await fastFailover(env, resolver, toVps, 2, now, 0)).toBe(0)
    expect(rowsFull()[0]).toMatchObject({ sid: 2, state: 'skipped', error: 'no_entry' })
    await hook(S_ENTRY.replace(/3603\.680/g, '3611.000'))
    await settle()
    now += 12
    expect(await fastFailover(env, resolver, toVps, 3, now, 0)).toBe(1)
    await hook(S_SL.replace('3603.680', '3611.000'))
    await settle()
    now += 12
    expect(await fastFailover(env, resolver, toVps, 4, now, 0)).toBe(1)
    expect(tg.sent.map((s) => [s.id, s.reply])).toEqual([[100, null], [101, 100]])
  })

  it('tắt "Cần tin Entry làm mốc" ở nhóm: tin cập nhật không có Entry vẫn gửi như trước (không trả lời)', async () => {
    routes = []
    await step(S_ENTRY)
    routes = [route({ needEntry: false })]
    await step(S_PROT)
    expect(tg.sent.map((s) => [s.id, s.reply])).toEqual([[100, null]])
    expect(rowsFull()[0]).toMatchObject({ anchor: 0, state: 'sent' })
  })

  it('mỗi nhóm một công tắc: nhóm A cần mốc (bỏ), nhóm B không cần (gửi)', async () => {
    routes = []
    await step(S_ENTRY)
    routes = [route(), route({ group: 'c_bbbbbbbbbbbb', chat: CHAT2, needEntry: false })]
    await step(S_TP1)
    expect(tg.sent.map((s) => s.chat)).toEqual([CHAT2])
    expect(rowsFull().map((r) => [r.chat, r.state])).toEqual([
      [CHAT, 'skipped'],
      [CHAT2, 'sent'],
    ])
  })

  it('nhóm đổi chat ID (lên siêu nhóm, nút Kiểm tra tự cập nhật): tin Entry gửi ở chat cũ vẫn là mốc, tin TP1 vẫn đi', async () => {
    await step(S_ENTRY)
    routes = [route({ chat: CHAT2 })]
    await step(S_TP1)
    expect(tg.sent.map((s) => [s.chat, s.id, s.reply])).toEqual([
      [CHAT, 100, null],
      [CHAT2, 101, 100],
    ])
  })

  it('nhóm lên siêu nhóm ngay lúc gửi Entry (migrate_to_chat_id): tin SL sau đó vẫn có mốc và trả lời Entry', async () => {
    tg.plan[CHAT] = [{ code: 400, migrate: CHAT2 }]
    await step(S_ENTRY)
    routes = [route({ chat: CHAT2 })]
    await step(S_SL)
    expect(tg.sent.map((s) => [s.chat, s.id, s.reply])).toEqual([
      [CHAT2, 100, null],
      [CHAT2, 101, 100],
    ])
  })
})

describe('Bản cài chạy một mình (không Worker): cũng cần tin Entry làm mốc', () => {
  beforeEach(async () => {
    app.close()
    boot({})
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  })
  const direct = (body: string) => fetch(`${base}/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body })

  it('không có Entry → bỏ; Entry đang chờ → đợi; có Entry → trả lời', async () => {
    await direct(S_PROT)
    await push.tick()
    expect(tg.calls).toHaveLength(0)
    expect(push.statusFor([1])).toMatchObject([{ state: 'skipped', error: 'no_entry' }])
    tg.plan[CHAT] = [{ code: 429, retry_after: 200 }]
    now += 5
    await direct(S_ENTRY.replace(/3603\.680/g, '3605.000'))
    await push.tick()
    now += 5
    await direct(S_TP1.replace(/3603\.680/g, '3605.000'))
    await push.tick()
    expect(push.statusFor([3])).toMatchObject([{ state: 'pending' }])
    now += 100 // quá 90 giây giữ thứ tự: tin TP1 vẫn đợi vì Entry còn đang chờ gửi
    await push.tick()
    expect(push.statusFor([3])).toMatchObject([{ state: 'pending', error: 'wait_entry' }])
    expect(tg.sent).toHaveLength(0)
    now += 120
    await push.tick()
    await push.tick()
    expect(tg.sent.map((s) => [s.id, s.reply])).toEqual([[100, null], [101, 100]])
  })
})

describe('Mẫu tin riêng của từng nhóm trên đường gửi thật', () => {
  it('nhóm A có mẫu riêng cho 30% và SL, nhóm B không có: mỗi nhóm nhận đúng định dạng của mình, tin vẫn trả lời Entry', async () => {
    routes = [
      route({ tpl: { protect: '🛡️ <b>{symbol}</b> đã bảo vệ 30% · {side_vn}\nEntry: {entry}', sl: '🛑 Chạm SL {symbol}: {sl}' } }),
      route({ group: 'c_bbbbbbbbbbbb', chat: CHAT2 }),
    ]
    await step(S_ENTRY)
    await push.tick()
    await step(S_PROT)
    await push.tick()
    await step(S_SL)
    await push.tick()
    const a = tg.sent.filter((s) => s.chat === CHAT)
    const b = tg.sent.filter((s) => s.chat === CHAT2)
    expect(a.map((s) => s.text)).toEqual([expect.stringContaining('<b>SELL XAUUSD</b>'), '🛡️ <b>XAUUSD</b> đã bảo vệ 30% · BÁN\nEntry: 3603.680', '🛑 Chạm SL XAUUSD: 3612.245'])
    expect(b[1]?.text).toContain('<b>TP 30% PROTECTED</b>')
    expect(a[1]?.reply).toBe(a[0]?.id)
    expect(a[2]?.reply).toBe(a[0]?.id)
    // Gửi bằng JSON UTF-8 có charset, chữ Việt nguyên dạng NFC.
    expect(tg.calls.find((c) => c.chat === CHAT && String(c.body.text).includes('bảo vệ'))?.body.text).toBe('🛡️ <b>XAUUSD</b> đã bảo vệ 30% · BÁN\nEntry: 3603.680'.normalize('NFC'))
  })
})
