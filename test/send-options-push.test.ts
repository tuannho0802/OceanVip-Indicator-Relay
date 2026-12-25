import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { TelegramPush } from '../src/server/telegram-push'
import { TG_API, type TgRoute } from '../src/shared/telegram-push'
import { ZL_API } from '../src/shared/zalo'
import { type Env, handle } from '../worker/src/handler'
import { type TgResolver, cronTelegram } from '../worker/src/telegram-push'
import { SYNC_KEY, WEBHOOK_KEY, baseCfg, fakeD1 } from './helpers'
import { ZGROUP, ZTOKEN, fakeZalo } from './zalo-fake'

/**
 * send-options (0.2.2 Beta) trên đường đẩy thật: VPS chính (Server + TelegramPush) và Worker dự phòng (mã Worker thật trên D1 giả).
 *  - Ảnh chart gửi chung tin Entry: VPS giữ chỗ ở Worker rồi chờ ảnh (gia hạn mỗi vòng), Worker không gửi thay; ảnh xong thì MỘT tin ảnh.
 *  - Không có ảnh / quá giờ chờ / ảnh bị từ chối: tin Entry vẫn đi bằng chữ (không mất tin).
 *  - Tự thả emoji: bên nào gửi tin thì bên đó thả, một lần; không thả vào tin SL; Zalo không thả.
 * Telegram, Zalo đều là bản giả: KHÔNG gọi mạng thật.
 */
const TG_TOKEN = '123456789:AAEhBP0av28d0aDqSaaaaaaaaaaaaaaaaaa'
const TG_CHAT = '-1001111111111'
const BUY = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220'
const BUY_TP1 = 'OCEAN VIP by Duong | BUY | TP1 HIT | XAUUSD | M3 | Entry: 4094.540 | SL: 4094.540 | TP: 4099.212'
const BUY_SL = 'OCEAN VIP by Duong | BUY | SL HIT | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP: 4106.220'
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])

const WORKER = 'https://worker.test'
const VPS = 'https://vps.test'
const quiet = { debug() {}, info() {}, warn() {}, error() {} }

type TgCall = { method: string; params: Record<string, unknown> }
let app: App
let base = ''
let now = 2_000_000
let env: Env & { DB: ReturnType<typeof fakeD1> }
let pending: Promise<unknown>[] = []
let vpsUp = true
let zalo = fakeZalo()
let tg: TgCall[] = []
let tgPlan: Record<string, { status: number; body: Record<string, unknown> }[]> = {}
let push: TelegramPush
let routes: TgRoute[]
let photo: { state: 'wait' } | { state: 'ready'; png: Uint8Array; tf: string } | { state: 'none'; reason: string } = { state: 'wait' }
let photoAsks = 0
let entrySent: { photo?: boolean; messageId: number | null }[] = []
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
const settle = async () => {
  while (pending.length > 0) {
    const p = pending
    pending = []
    await Promise.all(p)
  }
}

let mid = 500
const tgFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const method = String(input).split('/').pop() as string
  const params: Record<string, unknown> = {}
  if (init?.body instanceof FormData) for (const [k, v] of init.body.entries()) params[k] = typeof v === 'string' ? v : `<file ${(v as File).name}>`
  else Object.assign(params, JSON.parse(String(init?.body ?? '{}')))
  tg.push({ method, params })
  const planned = tgPlan[method]?.shift()
  if (planned) return new Response(JSON.stringify(planned.body), { status: planned.status })
  if (method === 'setMessageReaction') return new Response(JSON.stringify({ ok: true, result: true }))
  return new Response(JSON.stringify({ ok: true, result: { message_id: ++mid, chat: { id: Number(params.chat_id) } } }))
}) as typeof fetch
const ext = (input: string | URL | Request, init?: RequestInit): Promise<Response> | null => {
  const u = String(input)
  if (u.startsWith(TG_API)) return tgFetch(input, init)
  if (u.startsWith(ZL_API)) return zalo.fetchFn(input, init)
  return null
}

const troute = (over: Partial<TgRoute> = {}): TgRoute => ({ group: 'c_aaaaaaaaaaaa', chat: TG_CHAT, thread: null, token: TG_TOKEN, reply: true, symbols: [], ...over })
const zroute = (over: Partial<TgRoute> = {}): TgRoute => ({ group: 'zg_aaaaaaaaaaaa', chat: `zl:${ZGROUP}`, thread: null, token: ZTOKEN, reply: true, symbols: ['XAUUSD'], channel: 'zl', ...over })
const resolver: TgResolver = { routes: async () => routes, migrate: async () => undefined }

const toVps = (async (input: string | URL | Request, init?: RequestInit) => {
  const e = ext(input, init)
  if (e) return e
  if (!vpsUp) throw new Error('VPS sập')
  return fetch(String(input).replace(VPS, base), init)
}) as typeof fetch
const worker = (path: string, init: RequestInit = {}) => handle(new Request(`${WORKER}${path}`, init), env, ctx, { now: () => now, fetchFn: toVps, retryMs: [0], tg: resolver, tgWaitMs: -1 })
const toWorker = (async (input: string | URL | Request, init?: RequestInit) => {
  const e = ext(input, init)
  if (e) return e
  return worker(String(input).slice(WORKER.length), init)
}) as typeof fetch
const hook = async (body: string) => {
  await worker(`/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body })
  await settle()
}
const auth = { authorization: `Bearer ${SYNC_KEY}`, 'content-type': 'application/json' }
const rows = () => env.DB.raw.prepare('SELECT sid, chat, state, sent_by, message_id, holder FROM tg_deliveries ORDER BY sid, chat').all() as { sid: number; chat: string; state: string; sent_by: string | null; message_id: number | null; holder: string | null }[]
const sends = () => tg.filter((c) => c.method === 'sendMessage' || c.method === 'sendPhoto')
const reacts = () => tg.filter((c) => c.method === 'setMessageReaction')

beforeEach(async () => {
  now = 2_000_000
  mid = 500
  vpsUp = true
  pending = []
  tg = []
  tgPlan = {}
  photo = { state: 'wait' }
  photoAsks = 0
  entrySent = []
  zalo = fakeZalo()
  routes = [troute({ chart: true, chartSendMode: 'with_entry' })]
  env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), WEBHOOK_KEY, SYNC_KEY }
  app = createApp(baseCfg({ syncKey: SYNC_KEY, workerUrl: WORKER }), { clock: () => now, onSignal: (id) => push?.enqueue(id) })
  push = new TelegramPush({
    db: app.store.db,
    log: quiet,
    resolver: { routes: () => routes, migrate: () => undefined },
    worker: () => ({ url: WORKER, key: SYNC_KEY, serverId: '' }),
    fetchFn: toWorker,
    clock: () => now,
    autoKick: false,
    entryPhoto: () => (photoAsks++, photo),
    onEntrySent: (x) => void entrySent.push({ photo: x.photo, messageId: x.messageId }),
    reactDelayMs: () => 0,
    reactPick: (l) => l[0] ?? null,
  })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  expect((await worker('/api/tunnel', { method: 'POST', headers: auth, body: JSON.stringify({ url: VPS }) })).status).toBe(200)
})
afterEach(() => app.close())

describe('send-options: ảnh chart gửi chung tin Entry (VPS chính, Worker dự phòng)', () => {
  it('VPS giữ chỗ rồi chờ ảnh: Worker không gửi thay; ảnh xong thì MỘT tin ảnh, chữ Entry làm chú thích; tin TP trả lời đúng tin ảnh', async () => {
    await hook(BUY)
    await push.tick()
    expect(sends()).toHaveLength(0)
    expect(rows()[0]).toMatchObject({ state: 'pending', holder: 'vps:' })
    // 8 giây sau vẫn chờ (VPS giữ chỗ lại = gia hạn), cron Worker sau 40 giây cũng không gửi vì VPS đang giữ chỗ.
    now += 8
    await push.tick()
    expect(sends()).toHaveLength(0)
    expect(await cronTelegram(env, resolver, toVps, now + 32)).toBe(0)
    expect(sends()).toHaveLength(0)
    photo = { state: 'ready', png: PNG, tf: 'M3' }
    now += 1
    await push.tick()
    expect(sends().map((c) => c.method)).toEqual(['sendPhoto'])
    const p = sends()[0]?.params as Record<string, unknown>
    expect(String(p.caption)).toContain('<b>BUY XAUUSD</b>')
    expect(String(p.caption)).toContain('Entry: <code>4094.540</code>')
    expect(p.parse_mode).toBe('HTML')
    expect(p.reply_parameters).toBeUndefined()
    expect(String(p.photo)).toMatch(/^<file chart-\d+\.png>$/)
    const photoMid = mid
    expect(entrySent).toEqual([{ photo: true, messageId: photoMid }])
    expect(rows()[0]).toMatchObject({ state: 'sent', sent_by: 'vps:', message_id: photoMid })
    // Tin cập nhật trả lời tin ảnh (VPS gửi hay Worker gửi đều cùng bản đồ message_id).
    now += 5
    await hook(BUY_TP1)
    await push.tick()
    const tp = sends()[1]
    expect(tp?.method).toBe('sendMessage')
    expect(tp?.params.reply_parameters).toEqual({ message_id: photoMid, allow_sending_without_reply: true })
    expect(await cronTelegram(env, resolver, toVps, now + 120)).toBe(0)
    expect(sends()).toHaveLength(2)
  })

  it('ảnh bị bỏ (nến không đúng giờ): tin Entry đi ngay bằng chữ, ảnh không gửi', async () => {
    photo = { state: 'none', reason: 'no_fresh_bars:stale' }
    await hook(BUY)
    await push.tick()
    expect(sends().map((c) => c.method)).toEqual(['sendMessage'])
    expect(entrySent).toEqual([{ photo: undefined, messageId: mid }])
  })

  it('quá giờ chờ ảnh (15 giây): gửi chữ, ảnh đi riêng sau (phần ảnh chart lập lượt gửi riêng như cũ)', async () => {
    await hook(BUY)
    await push.tick()
    expect(sends()).toHaveLength(0)
    now += 16
    await push.tick()
    expect(sends().map((c) => c.method)).toEqual(['sendMessage'])
    expect(entrySent).toEqual([{ photo: undefined, messageId: mid }])
  })

  it('nhóm gửi ảnh riêng (mặc định): không hỏi ảnh, chữ đi ngay như 0.2.1', async () => {
    routes = [troute({ chart: true })]
    await hook(BUY)
    await push.tick()
    expect(photoAsks).toBe(0)
    expect(sends().map((c) => c.method)).toEqual(['sendMessage'])
  })

  it('Telegram từ chối tin ảnh: tin Entry KHÔNG mất, gửi chữ ngay; ảnh thử đi riêng', async () => {
    photo = { state: 'ready', png: PNG, tf: 'M3' }
    tgPlan.sendPhoto = [{ status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: PHOTO_INVALID_DIMENSIONS' } }]
    await hook(BUY)
    await push.tick()
    expect(sends().map((c) => c.method)).toEqual(['sendPhoto', 'sendMessage'])
    expect(rows()[0]).toMatchObject({ state: 'sent', message_id: mid })
    expect(entrySent).toEqual([{ photo: undefined, messageId: mid }])
  })

  it('chữ Entry dài quá chú thích ảnh Telegram (1024 ký tự): gửi chữ, ảnh đi riêng; không chờ ảnh', async () => {
    routes = [troute({ chart: true, chartSendMode: 'with_entry', tpl: { entry: `{side} {symbol}\n${'Dòng mô tả rất dài. '.repeat(60)}` } })]
    photo = { state: 'ready', png: PNG, tf: 'M3' }
    await hook(BUY)
    await push.tick()
    expect(photoAsks).toBe(0)
    expect(sends().map((c) => c.method)).toEqual(['sendMessage'])
  })

  it('VPS sập lúc đang chờ ảnh: hết hạn giữ chỗ (60 giây) thì Worker gửi chữ thay, đúng một lần', async () => {
    await hook(BUY)
    await push.tick()
    expect(sends()).toHaveLength(0)
    vpsUp = false
    expect(await cronTelegram(env, resolver, toVps, now + 45)).toBe(0)
    expect(await cronTelegram(env, resolver, toVps, now + 75)).toBe(1)
    expect(sends().map((c) => c.method)).toEqual(['sendMessage'])
    expect(rows()[0]).toMatchObject({ state: 'sent', sent_by: 'worker' })
    // VPS sống lại: biết Worker đã gửi, không gửi lại; báo phần ảnh chart (ảnh đi riêng).
    vpsUp = true
    photo = { state: 'ready', png: PNG, tf: 'M3' }
    now += 80
    await push.tick()
    expect(sends()).toHaveLength(1)
    expect(entrySent).toEqual([{ photo: undefined, messageId: mid }])
  })

  it('Zalo: một tin ảnh, chú thích là chữ thường của tin Entry (đỡ 1 tin hạn mức)', async () => {
    routes = [zroute({ chart: true, chartSendMode: 'with_entry' })]
    photo = { state: 'ready', png: PNG, tf: 'M3' }
    await hook(BUY)
    await push.tick()
    const z = zalo.sends()
    expect(z.map((c) => c.method)).toEqual(['sendPhoto'])
    expect(String(z[0]?.params.caption)).toContain('BUY XAUUSD')
    expect(String(z[0]?.params.caption)).toContain('Entry: 4094.540')
    expect(String(z[0]?.params.caption)).not.toMatch(/<\/?[a-z]+>|&lt;|&amp;/)
    expect(entrySent[0]?.photo).toBe(true)
  })
})

describe('send-options: tự thả emoji', () => {
  it('VPS gửi tin thì VPS thả đúng 1 emoji vào đúng tin; tin SL không thả; Worker không thả thêm', async () => {
    routes = [troute({ react: ['🔥', '👍'] })]
    await hook(BUY)
    await push.tick()
    await vi.waitFor(() => expect(reacts()).toHaveLength(1), { timeout: 5000 })
    expect(reacts()[0]?.params).toEqual({ chat_id: TG_CHAT, message_id: mid, reaction: [{ type: 'emoji', emoji: '🔥' }] })
    now += 5
    await hook(BUY_SL)
    await push.tick()
    await new Promise((r) => setTimeout(r, 20))
    expect(sends()).toHaveLength(2)
    expect(reacts()).toHaveLength(1)
    expect(await cronTelegram(env, resolver, toVps, now + 120)).toBe(0)
    expect(reacts()).toHaveLength(1)
    expect(push.reacted).toBe(1)
  })

  it('Worker gửi thay (VPS sập) thì Worker thả emoji, một lần', async () => {
    routes = [troute({ react: ['💯'] })]
    vpsUp = false
    await hook(BUY)
    expect(await cronTelegram(env, resolver, toVps, now + 40)).toBe(1)
    expect(reacts()).toHaveLength(1)
    expect(reacts()[0]?.params).toMatchObject({ message_id: mid, reaction: [{ type: 'emoji', emoji: '💯' }] })
  })

  it('thả emoji lỗi (nhóm tắt reaction) chỉ ghi log, tin vẫn là đã gửi; Zalo không bao giờ thả', async () => {
    routes = [troute({ react: ['🔥'] }), zroute({ react: ['🔥'] })]
    tgPlan.setMessageReaction = [{ status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: REACTION_INVALID' } }]
    await hook(BUY)
    await push.tick()
    await push.tick()
    await vi.waitFor(() => expect(reacts()).toHaveLength(1), { timeout: 5000 })
    expect(rows().map((r) => r.state)).toEqual(['sent', 'sent'])
    expect(push.reacted).toBe(0)
    expect(zalo.calls.map((c) => c.method)).toEqual(['sendMessage'])
  })

  it('tắt (mặc định): không gọi setMessageReaction', async () => {
    routes = [troute()]
    await hook(BUY)
    await push.tick()
    await new Promise((r) => setTimeout(r, 20))
    expect(reacts()).toHaveLength(0)
  })
})
