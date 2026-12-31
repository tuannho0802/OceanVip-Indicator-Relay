import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { TelegramPush } from '../src/server/telegram-push'
import { TG_API, type TgRoute } from '../src/shared/telegram-push'
import { ZL_API } from '../src/shared/zalo'
import { type Env, handle } from '../worker/src/handler'
import { type TgResolver, cronTelegram, fastFailover } from '../worker/src/telegram-push'
import { SYNC_KEY, WEBHOOK_KEY, baseCfg, fakeD1 } from './helpers'
import { ZGROUP, ZGROUP2, ZTOKEN, fakeZalo, zfail } from './zalo-fake'

/**
 * Đẩy tín hiệu sang nhóm Zalo song song Telegram, hai đường: VPS chính (Server thật + TelegramPush), Worker dự phòng (mã Worker thật trên D1 giả).
 * Telegram và Zalo đều là bản giả: KHÔNG gọi mạng thật.
 */
const TG_TOKEN = '123456789:AAEhBP0av28d0aDqSaaaaaaaaaaaaaaaaaa'
const TG_CHAT = '-1001111111111'
const BUY = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220'
const BUY_SL = 'OCEAN VIP by Duong | BUY | SL HIT | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP: 4106.220'
const BUY_TP1 = 'OCEAN VIP by Duong | BUY | TP1 HIT | XAUUSD | M3 | Entry: 4094.540 | SL: 4094.540 | TP: 4099.212'
const EUR = 'OCEAN VIP by Duong | BUY ENTRY | EURUSD | M3 | Entry: 1.10000 | SL: 1.09000 | TP1 40%: 1.10400 | TP2 80%: 1.10800 | TP3 100%: 1.11000'

const WORKER = 'https://worker.test'
const VPS = 'https://vps.test'
const quiet = { debug() {}, info() {}, warn() {}, error() {} }

let app: App
let base = ''
let now = 2_000_000
let env: Env & { DB: ReturnType<typeof fakeD1> }
let pending: Promise<unknown>[] = []
let vpsUp = true
let zalo = fakeZalo()
let zplan: Record<string, ReturnType<typeof zfail>[]> = {}
let tgSent: { chat: string; text: string }[] = []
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

const tgFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>
  tgSent.push({ chat: String(body.chat_id), text: String(body.text) })
  return new Response(JSON.stringify({ ok: true, result: { message_id: 500 + tgSent.length, chat: { id: Number(body.chat_id) } } }))
}) as typeof fetch
const ext = (input: string | URL | Request, init?: RequestInit): Promise<Response> | null => {
  const u = String(input)
  if (u.startsWith(TG_API)) return tgFetch(input, init)
  if (u.startsWith(ZL_API)) return zalo.fetchFn(input, init)
  return null
}

const zroute = (over: Partial<TgRoute> = {}): TgRoute => ({ group: 'zg_aaaaaaaaaaaa', chat: `zl:${ZGROUP}`, thread: null, token: ZTOKEN, reply: true, symbols: ['XAUUSD'], channel: 'zl', ...over })
const troute = (): TgRoute => ({ group: 'c_aaaaaaaaaaaa', chat: TG_CHAT, thread: null, token: TG_TOKEN, reply: true, symbols: [] })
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
const hook = (body: string) => worker(`/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body })
const auth = { authorization: `Bearer ${SYNC_KEY}`, 'content-type': 'application/json' }
const rows = () => env.DB.raw.prepare('SELECT sid, chat, state, sent_by, error FROM tg_deliveries ORDER BY sid, chat').all() as { sid: number; chat: string; state: string; sent_by: string | null; error: string | null }[]
const zsends = () => zalo.sends().map((c) => ({ chat: String(c.params.chat_id), text: String(c.params.text), styles: c.params.text_styles as { start: number; len: number; st: string[] }[] | undefined }))
const step = async (alert: string) => {
  await hook(alert)
  await settle()
  await push.tick()
  await push.tick()
  now += 5
}

beforeEach(async () => {
  now = 2_000_000
  vpsUp = true
  pending = []
  tgSent = []
  zplan = {}
  zalo = fakeZalo((m, p) => (m === 'sendMessage' ? zplan[String(p.chat_id)]?.shift() : undefined))
  routes = [troute(), zroute()]
  env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), WEBHOOK_KEY, SYNC_KEY }
  app = createApp(baseCfg({ syncKey: SYNC_KEY, workerUrl: WORKER }), { clock: () => now, onSignal: (id) => push?.enqueue(id) })
  push = new TelegramPush({ db: app.store.db, log: quiet, resolver: { routes: () => routes, migrate: () => undefined }, worker: () => ({ url: WORKER, key: SYNC_KEY, serverId: '' }), fetchFn: toWorker, clock: () => now, autoKick: false })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  expect((await worker('/api/tunnel', { method: 'POST', headers: auth, body: JSON.stringify({ url: VPS }) })).status).toBe(200)
})
afterEach(() => app.close())

describe('Zalo song song Telegram: VPS chính, Worker dự phòng', () => {
  it('tín hiệu vào lệnh tới cả Telegram và nhóm Zalo, mỗi nơi đúng một lần, do VPS gửi; định dạng Zalo là chữ thường + text_styles', async () => {
    await step(BUY)
    expect(tgSent).toHaveLength(1)
    const z = zsends()
    expect(z).toHaveLength(1)
    expect(z[0]?.chat).toBe(ZGROUP)
    expect(z[0]?.text).not.toMatch(/<\/?[a-z]+>|&amp;|&lt;/)
    expect(z[0]?.text).toContain('BUY XAUUSD')
    expect(z[0]?.text).toContain('Entry: 4094.540')
    expect(z[0]?.styles?.some((s) => s.st.includes('b'))).toBe(true)
    // Không có tham số reply/HTML của Telegram trong tin Zalo.
    const p = zalo.sends()[0]?.params as Record<string, unknown>
    expect(p.parse_mode).toBeUndefined()
    expect(p.reply_parameters).toBeUndefined()
    expect(rows()).toMatchObject([
      { sid: 1, chat: TG_CHAT, state: 'sent', sent_by: 'vps:' },
      { sid: 1, chat: `zl:${ZGROUP}`, state: 'sent', sent_by: 'vps:' },
    ])
    // Cron của Worker không gửi lại.
    now += 120
    expect(await cronTelegram(env, resolver, toVps, now)).toBe(0)
    expect(zsends()).toHaveLength(1)
  })

  it('tin SL của lệnh: Zalo mở đầu bằng dòng trích tin Entry (Zalo không có reply), nghiêng; tắt công tắc thì không trích', async () => {
    await step(BUY)
    await step(BUY_SL)
    const z = zsends()
    expect(z).toHaveLength(2)
    expect(z[1]?.text.split('\n')[0]).toBe('↪ BUY XAUUSD · M3 · Entry 4094.540')
    expect(z[1]?.styles?.[0]).toEqual({ start: 0, len: '↪ BUY XAUUSD · M3 · Entry 4094.540'.length, st: ['i'] })
    routes = [troute(), zroute({ reply: false })]
    await step(BUY_TP1)
    expect(zsends()[2]?.text.startsWith('↪')).toBe(false)
  })

  it('luật cần tin Entry làm mốc áp riêng nhóm Zalo: tin TP1 không có Entry bị bỏ (no_entry), không gọi Zalo', async () => {
    routes = [troute()]
    await step(BUY)
    routes = [troute(), zroute()]
    await step(BUY_TP1)
    expect(zsends()).toHaveLength(0)
    expect(rows().find((r) => r.chat === `zl:${ZGROUP}`)).toMatchObject({ state: 'skipped', error: 'no_entry' })
  })

  it('lọc symbol riêng nhóm Zalo (mặc định chỉ XAUUSD): EURUSD tới Telegram (ALL) nhưng không tới Zalo', async () => {
    await step(EUR)
    expect(tgSent).toHaveLength(1)
    expect(zsends()).toHaveLength(0)
    routes = [troute(), zroute({ symbols: [] })]
    // Giá Entry khác tín hiệu trước (cùng giá trong 15 phút là trùng giá, bị hủy: sig-dedup 0.2.3).
    await step(EUR.replace('| M3 |', '| M5 |').replace('Entry: 1.10000', 'Entry: 1.10100'))
    expect(zsends()).toHaveLength(1)
  })

  it('VPS sập: Worker tự gửi vào nhóm Zalo sau thời gian ân hạn; VPS sống lại không gửi trùng', async () => {
    vpsUp = false
    await hook(BUY)
    await settle()
    now += 12
    expect(await fastFailover(env, resolver, toVps, 1, now, 0)).toBe(2)
    expect(zsends()).toHaveLength(1)
    expect(rows().find((r) => r.chat === `zl:${ZGROUP}`)).toMatchObject({ state: 'sent', sent_by: 'worker' })
    vpsUp = true
    // VPS nhận tín hiệu (kéo bù), hỏi Worker giữ chỗ: Worker đã gửi → VPS không gửi lại.
    push.enqueue(app.store.db.prepare('SELECT MAX(id) AS id FROM signals').get() ? (app.store.db.prepare('SELECT MAX(id) AS id FROM signals').get() as { id: number }).id : 0)
    await push.tick()
    expect(zsends()).toHaveLength(1)
  })

  it('Zalo 429 (gửi nhanh / hết hạn mức): hẹn thử lại rồi gửi đúng một lần; 422 (bot không còn trong nhóm): bỏ, không thử lại', async () => {
    zplan[ZGROUP] = [zfail(429, 'Too many requests')]
    await step(BUY)
    expect(rows().find((r) => r.chat === `zl:${ZGROUP}`)).toMatchObject({ state: 'pending' })
    now += 65
    await push.tick()
    await push.tick()
    // Hai lần gọi: lần 429 (Zalo chưa nhận) + lần thành công; lượt giao chỉ một.
    expect(zsends().filter((s) => s.chat === ZGROUP)).toHaveLength(2)
    expect(rows().filter((r) => r.chat === `zl:${ZGROUP}`)).toMatchObject([{ state: 'sent' }])
    now += 400
    await push.tick()
    expect(zsends().filter((s) => s.chat === ZGROUP)).toHaveLength(2)

    routes = [troute(), zroute({ group: 'zg_bbbbbbbbbbbb', chat: `zl:${ZGROUP2}` })]
    zplan[ZGROUP2] = [zfail(422, 'bot is not a member')]
    await step(BUY.replace('| M3 |', '| M15 |').replace('Entry: 4094.540', 'Entry: 4095.000'))
    now += 400
    await push.tick()
    expect(await cronTelegram(env, resolver, toVps, now)).toBe(0)
    expect(zalo.calls.filter((c) => c.params.chat_id === ZGROUP2)).toHaveLength(1)
    expect(rows().find((r) => r.chat === `zl:${ZGROUP2}`)?.state).toBe('failed')
  })

  it('Telegram lỗi không chặn Zalo và ngược lại: mỗi nhóm một lượt giao riêng', async () => {
    zplan[ZGROUP] = [zfail(422, 'x')]
    await step(BUY)
    expect(tgSent).toHaveLength(1)
    expect(rows().map((r) => r.state)).toEqual(['sent', 'failed'])
  })
})
