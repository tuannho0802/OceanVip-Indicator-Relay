import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { TelegramPush } from '../src/server/telegram-push'
import { WorkerSync } from '../src/server/worker-sync'
import { parseAlert } from '../src/shared/parse'
import { TG_API, type TgRoute, buildMessage, escapeHtml, positionKeys, sendPayload, tgSend } from '../src/shared/telegram-push'
import { type Env, handle } from '../worker/src/handler'
import { type TgResolver, claimForVps, cronTelegram, doneFromVps, fastFailover } from '../worker/src/telegram-push'
import { SYNC_KEY, WEBHOOK_KEY, baseCfg, fakeD1 } from './helpers'

/** Telegram KHÔNG BAO GIỜ được gọi thật: mọi request tới api.telegram.org đi vào bản giả này. */
const TOKEN = '123456789:AAEhBP0av28d0aDqSaaaaaaaaaaaaaaaaaa'
const CHAT = '-1001111111111'
const CHAT2 = '-1002222222222'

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

describe('Telegram: phần dùng chung', () => {
  it('nội dung tin: giữ nguyên số thập phân của indicator, thoát HTML, cập nhật có biểu tượng', () => {
    const t = buildMessage(BUY, parseAlert(BUY)) as string
    expect(t).toContain('<b>BUY XAUUSD</b> · M3')
    expect(t).toContain('SL: <code>4088.700</code>')
    // R:R gọn: "R:R 1:2" thay vì "1:2.00" (yêu cầu 23/12/2026).
    expect(t).toContain('R:R 1:2\n')
    // Tên indicator "OCEAN VIP by Duong": bỏ " by Duong" (bản 0.1.6).
    expect(t.endsWith('<i>OCEAN VIP</i>')).toBe(true)
    expect(t).not.toContain('Duong')
    expect(t).not.toContain('2.00')
    const evil = 'X<b>&Y | BUY | SL <HIT> | XAUUSD | M3 | Entry: 1 | SL: 0.5 | TP: 2'
    const u = buildMessage(evil, parseAlert(evil)) as string
    expect(u).toContain('SL &lt;HIT&gt;')
    expect(u).toContain('<i>X&lt;b&gt;&amp;Y</i>')
    expect(u.startsWith('🛑')).toBe(true)
    expect(buildMessage('rác', parseAlert('rác'))).toBeNull()
    expect(buildMessage(BUY, parseAlert(BUY), 600)).toContain('Gửi trễ 10 phút')
    expect(escapeHtml('a<b>&c')).toBe('a&lt;b&gt;&amp;c')
  })

  it('khóa vị thế: tin cập nhật nối đúng tin vào lệnh cùng symbol/khung/hướng/Entry', () => {
    expect(positionKeys(parseAlert(BUY))).toEqual({ pkey: 'XAUUSD|M3|buy|4094.54', pbase: 'XAUUSD|M3|buy' })
    expect(positionKeys(parseAlert(BUY_SL))).toEqual({ pkey: 'XAUUSD|M3|buy|4094.54', pbase: 'XAUUSD|M3|buy' })
    expect(positionKeys(parseAlert(SELL_TP1))?.pkey).toBe('XAUUSD|M3|sell|4118')
  })

  it('sendMessage dùng reply_parameters (allow_sending_without_reply) và tắt xem trước liên kết', () => {
    expect(sendPayload({ chat: CHAT, thread: null }, 'x', 55)).toEqual({ chat_id: CHAT, text: 'x', parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_parameters: { message_id: 55, allow_sending_without_reply: true } })
    expect(sendPayload({ chat: CHAT, thread: 7 }, 'x', null)).toEqual({ chat_id: CHAT, message_thread_id: 7, text: 'x', parse_mode: 'HTML', link_preview_options: { is_disabled: true } })
  })

  it('phân loại phản hồi Telegram: ok, 429 retry_after, lên siêu nhóm, lỗi vĩnh viễn, hết giờ, token sai dạng', async () => {
    const tg = fakeTelegram()
    const body = sendPayload({ chat: CHAT, thread: null }, 'x', null)
    expect(await tgSend(tg.fetchFn, TOKEN, body)).toEqual({ kind: 'ok', messageId: 100, chat: CHAT })
    tg.plan[CHAT] = [{ code: 429, retry_after: 7 }, { code: 400, migrate: CHAT2 }, { code: 403, description: 'Forbidden: bot was kicked' }, 'timeout', { code: 502 }]
    expect(await tgSend(tg.fetchFn, TOKEN, body)).toEqual({ kind: 'retry', after: 7, error: 'tg_429' })
    expect(await tgSend(tg.fetchFn, TOKEN, body)).toEqual({ kind: 'migrate', chat: CHAT2 })
    expect(await tgSend(tg.fetchFn, TOKEN, body)).toEqual({ kind: 'fatal', error: 'tg_403: Forbidden: bot was kicked' })
    expect(await tgSend(tg.fetchFn, TOKEN, body)).toEqual({ kind: 'unknown', error: 'timeout' })
    expect((await tgSend(tg.fetchFn, TOKEN, body)).kind).toBe('retry')
    expect(await tgSend(tg.fetchFn, 'sai', body)).toEqual({ kind: 'fatal', error: 'bad_token_format' })
    expect(await tgSend(tg.fetchFn, TOKEN, { ...body, chat_id: '1; drop' })).toEqual({ kind: 'fatal', error: 'bad_chat_id' })
  })
})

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

describe('Telegram hai đường: VPS chính, Worker dự phòng', () => {
  it('VPS sống: VPS giữ chỗ rồi gửi đúng 1 tin; Cron của Worker sau đó không gửi lại', async () => {
    expect((await hook(BUY)).status).toBe(200)
    await settle()
    await push.tick()
    expect(tg.sent).toHaveLength(1)
    expect(tgRows()).toMatchObject([{ state: 'sent', sent_by: 'vps:', message_id: 100, holder: null }])
    now += 120
    expect(await cron()).toBe(0)
    await push.tick()
    expect(tg.calls).toHaveLength(1)
  })

  it('VPS sập: Worker tự gửi sau thời gian ân hạn; VPS sống lại kéo bù thì chỉ ghi nhận, không gửi lần hai', async () => {
    vpsUp = false
    await hook(BUY)
    await settle()
    // Trước thời gian ân hạn: Worker chưa gửi (VPS còn cơ hội).
    expect(await fastFailover(env, resolver, toVps, 1, now, 0)).toBe(0)
    now += 12
    expect(await fastFailover(env, resolver, toVps, 1, now, 0)).toBe(1)
    expect(tgRows()).toMatchObject([{ state: 'sent', sent_by: 'worker', message_id: 100 }])
    vpsUp = true
    now += 30
    await mkSync().pullOnce()
    await push.tick()
    expect(tg.calls).toHaveLength(1)
    expect(push.statusFor([1])).toMatchObject([{ state: 'remote', message_id: 100 }])
  })

  it('ví dụ của bạn: Buy mở, Sell mở, Buy chạm SL → bot trả lời đúng tin Buy (không phải tin Sell)', async () => {
    for (const a of [BUY, SELL]) {
      await hook(a)
      await settle()
      await push.tick()
      now += 5
    }
    await hook(BUY_SL)
    await settle()
    await push.tick()
    expect(tg.sent.map((s) => [s.id, s.reply])).toEqual([[100, null], [101, null], [102, 100]])
    expect(tg.sent[2]?.text.startsWith('🛑')).toBe(true)
  })

  it('trả lời chéo đường: tin Buy do Worker gửi (VPS sập), tin SL HIT do VPS gửi vẫn trả lời đúng tin đó, và ngược lại', async () => {
    vpsUp = false
    await hook(BUY)
    await settle()
    now += 12
    await fastFailover(env, resolver, toVps, 1, now, 0)
    vpsUp = true
    await hook(BUY_SL)
    await settle()
    await push.tick()
    expect(tg.sent.map((s) => [s.id, s.reply])).toEqual([[100, null], [101, 100]])
    // Ngược lại: Sell do VPS gửi, VPS sập, TP1 HIT do Worker gửi → trả lời tin Sell của VPS.
    now += 5
    await hook(SELL)
    await settle()
    await push.tick()
    vpsUp = false
    now += 5
    await hook(SELL_TP1)
    await settle()
    now += 12
    expect(await fastFailover(env, resolver, toVps, 4, now, 0)).toBe(1)
    expect(tg.sent.map((s) => [s.id, s.reply])).toEqual([[100, null], [101, 100], [102, null], [103, 102]])
  })

  it('tắt "trả lời tin trước" ở nhóm: tin cập nhật gửi riêng, không trả lời (cả hai đường)', async () => {
    routes = [route({ reply: false })]
    await hook(BUY)
    await settle()
    await push.tick()
    await hook(BUY_SL)
    await settle()
    await push.tick()
    expect(tg.sent.map((s) => s.reply)).toEqual([null, null])
    expect(tg.calls[1]?.body.reply_parameters).toBeUndefined()
  })

  it('VPS giữ chỗ rồi chết trước khi báo: Worker không gửi khi hợp đồng còn hạn, hết hạn mới gửi (không mất tin)', async () => {
    tg.plan[CHAT] = ['timeout']
    await hook(BUY)
    await settle()
    await push.tick() // giữ chỗ được, gửi hụt (hết giờ) → hẹn thử lại; VPS "chết" từ đây
    expect(tgRows()).toMatchObject([{ state: 'pending', holder: 'vps:' }])
    now += 40
    expect(await cron()).toBe(0)
    now += 30 // quá TG_LEASE_SEC (60 giây) kể từ lúc giữ chỗ
    expect(await cron()).toBe(1)
    expect(tgRows()).toMatchObject([{ state: 'sent', sent_by: 'worker' }])
  })

  it('Telegram 429: chờ đúng retry_after rồi mới gửi lại, chỉ một tin tới nhóm', async () => {
    tg.plan[CHAT] = [{ code: 429, retry_after: 7 }]
    await hook(BUY)
    await settle()
    await push.tick()
    expect(tg.sent).toHaveLength(0)
    now += 3
    await push.tick()
    expect(tg.calls).toHaveLength(1)
    now += 5
    await push.tick()
    expect(tg.sent).toHaveLength(1)
    now += 120
    expect(await cron()).toBe(0)
  })

  it('không gọi được Worker để giữ chỗ: VPS KHÔNG tự gửi, Worker gửi thay sau thời gian ân hạn (không trùng)', async () => {
    workerUp = false
    await hook(BUY)
    await settle()
    await push.tick()
    expect(tg.calls).toHaveLength(0)
    now += 30
    expect(await cron()).toBe(1)
    workerUp = true
    now += 5
    await push.tick()
    expect(tg.calls).toHaveLength(1)
    expect(push.statusFor([1])).toMatchObject([{ state: 'remote' }])
  })

  it('nhóm lên siêu nhóm (migrate_to_chat_id): gửi lại vào chat mới, báo phần quản lý, tin cập nhật sau vẫn trả lời được', async () => {
    tg.plan[CHAT] = [{ code: 400, migrate: CHAT2 }]
    await hook(BUY)
    await settle()
    await push.tick()
    expect(tg.sent).toMatchObject([{ chat: CHAT2, id: 100 }])
    expect(migrated).toEqual([{ group: 'c_aaaaaaaaaaaa', chat: CHAT2 }])
    // Phần quản lý đã đổi chat_id; VPS sập nên Worker gửi tin cập nhật và vẫn trả lời tin cũ ở chat mới.
    routes = [route({ chat: CHAT2 })]
    vpsUp = false
    await hook(BUY_SL)
    await settle()
    now += 12
    expect(await fastFailover(env, resolver, toVps, 2, now, 0)).toBe(1)
    expect(tg.sent[1]).toMatchObject({ chat: CHAT2, reply: 100 })
  })

  it('alert TradingView gửi lại trong 5 phút: không tạo lượt giao thứ hai (Worker), không gửi hai tin', async () => {
    vpsUp = false
    await hook(BUY)
    await hook(BUY)
    await settle()
    expect(tgRows()).toHaveLength(1)
  })

  it('lọc symbol theo nhóm và nhiều nhóm: mỗi nhóm một tin, nhóm không nhận EURUSD thì bỏ', async () => {
    routes = [route(), route({ group: 'c_bbbbbbbbbbbb', chat: CHAT2, symbols: ['XAUUSD'] })]
    await hook(EUR)
    await settle()
    await push.tick()
    expect(tg.sent.map((s) => s.chat)).toEqual([CHAT])
    await hook(BUY)
    await settle()
    await push.tick()
    expect(tg.sent.map((s) => s.chat).sort()).toEqual([CHAT, CHAT, CHAT2].sort())
  })

  it('bot bị đuổi khỏi nhóm (403): ghi lỗi, báo Worker để Worker cũng không gửi', async () => {
    tg.plan[CHAT] = [{ code: 403, description: 'Forbidden: bot was kicked from the supergroup chat' }]
    await hook(BUY)
    await settle()
    await push.tick()
    expect(tgRows()).toMatchObject([{ state: 'failed' }])
    now += 120
    expect(await cron()).toBe(0)
    expect(tg.calls).toHaveLength(1)
  })
})

describe('Telegram: chỉ bản cài (không Worker), webhook trực tiếp', () => {
  beforeEach(async () => {
    app.close()
    boot({})
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  })
  const direct = (body: string) => fetch(`${base}/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body })

  it('VPS tự gửi và tự trả lời tin cũ; alert lặp không gửi hai lần; khuôn lạ không gửi', async () => {
    await direct(BUY)
    await direct(BUY)
    await direct('rác không phải tín hiệu | x')
    await push.tick()
    await direct(BUY_SL)
    await push.tick()
    expect(tg.sent.map((s) => [s.id, s.reply])).toEqual([[100, null], [101, 100]])
  })
})

describe('Telegram: điểm cuối giữ chỗ của Worker', () => {
  const ins = (sid: number, server: string) => env.DB.raw.prepare('INSERT INTO deliveries (sid, server, pushed) VALUES (?, ?, 0)').run(sid, server)
  const body = (sid: number, chat = CHAT) => ({ items: [{ wid: sid, chat }] })
  const results = async (r: Response) => ((await r.json()) as { results: { grant: boolean; state?: string }[] }).results

  it('hai VPS cùng cấu hình một nhóm: chỉ một VPS được giữ chỗ; VPS không phải đích của tín hiệu thì không biết gì', async () => {
    vpsUp = false
    await hook(BUY)
    await settle()
    ins(1, 'vps-b')
    expect((await results(await claimForVps(env, '', body(1), now)))[0]).toMatchObject({ grant: true })
    expect((await results(await claimForVps(env, 'vps-b', body(1), now)))[0]).toMatchObject({ grant: false, state: 'held' })
    expect((await results(await claimForVps(env, 'vps-x', body(1), now)))[0]).toMatchObject({ grant: false, state: 'unknown' })
    // VPS lạ không ghi đè được kết quả.
    await doneFromVps(env, 'vps-x', { items: [{ wid: 1, chat: CHAT, ok: true, message_id: 999 }] }, now)
    expect(tgRows()).toMatchObject([{ state: 'pending', holder: 'vps:' }])
  })

  it('giữ thứ tự trong nhóm: tin mới phải chờ khi tin cũ hơn cùng nhóm còn chờ gửi', async () => {
    vpsUp = false
    await hook(BUY)
    await hook(SELL)
    await settle()
    expect((await results(await claimForVps(env, '', body(2), now)))[0]).toMatchObject({ grant: false, state: 'wait' })
    expect((await results(await claimForVps(env, '', body(1), now)))[0]).toMatchObject({ grant: true })
  })

  it('đường HTTP /api/tgpush/claim cần đúng khóa VPS', async () => {
    const bad = await worker('/api/tgpush/claim', { method: 'POST', headers: { authorization: 'Bearer sai', 'content-type': 'application/json' }, body: JSON.stringify(body(1)) })
    expect(bad.status).toBe(401)
    const ok = await worker('/api/tgpush/claim', { method: 'POST', headers: auth, body: JSON.stringify(body(1)) })
    expect(ok.status).toBe(200)
  })
})
