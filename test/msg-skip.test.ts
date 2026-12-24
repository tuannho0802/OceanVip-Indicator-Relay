import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { TelegramPush } from '../src/server/telegram-push'
import { localTgResolver } from '../src/server/telegram-routes'
import { deriveServerKey } from '../src/shared/connect'
import { SKIP_KINDS, SKIP_LABEL, cardSkipKind, isSkipped, parseSkipInput, sanitizeSkip, signalSkipKind, skipJson, skipOfJson } from '../src/shared/msg-skip'
import { parseAlert } from '../src/shared/parse'
import { type TgDoc, mergeTgDocs, sanitizeTgDoc, tgRoutesOf } from '../src/shared/telegram'
import { TG_API, type TgRoute, zaloTgRoutes } from '../src/shared/telegram-push'
import { defaultTgFormat } from '../src/shared/tg-format'
import { emptyZlPart, mergeZlParts, zlCreateBot, zlCreateGroup, zlRoutesOf, zlUpdateGroup } from '../src/shared/zalo'
import { type Env, handle } from '../worker/src/handler'
import { tgChanged } from '../worker/src/telegram'
import { type TgResolver, cronTelegram, fastFailover } from '../worker/src/telegram-push'
import { defaultTgResolver } from '../worker/src/telegram-routes'
import { SKIP_JS } from '../worker/src/ui-skip'
import { zlUpdateGroupW, zlView } from '../worker/src/zalo'
import { closePages, trackPage } from './dom'
import { EA_KEY, SYNC_KEY, WEBHOOK_KEY, baseCfg, fakeD1 } from './helpers'
import { TOKEN as TG_TOKEN, fakeTelegram as fakeTgCheck, me } from './tg-fake'
import { ZGROUP, ZTOKEN, fakeZalo } from './zalo-fake'

/**
 * Bỏ qua từng loại tin theo nhóm (bản 0.1.7, round 6 "msg-skip"): mỗi nhóm Telegram/Zalo tắt được tin 30%, TP1, TP2, TP3, SL, tin cập nhật
 * khác, ảnh tổng kết định kỳ, ảnh chạm mốc. Tin Entry không bao giờ tắt được. Telegram/Zalo KHÔNG BAO GIỜ được gọi thật trong bộ test này.
 */

const S_ENTRY = 'OCEAN VIP by Duong | SELL ENTRY | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245 | TP1 40%: 3597.828 | TP2 80%: 3591.976 | TP3 100%: 3589.050'
const S_PROT = 'OCEAN VIP by Duong | SELL | TP 30% PROTECTED | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245'
const S_TP1 = 'OCEAN VIP by Duong | SELL | TP1 40% | XAUUSD | M3 | Entry: 3603.680 | SL: 3603.680 | TP: 3597.828'
const S_TP2 = 'OCEAN VIP by Duong | SELL | TP2 80% | XAUUSD | M3 | Entry: 3603.680 | SL: 3603.680 | TP: 3591.976'
const S_SL = 'OCEAN VIP by Duong | SELL | SL HIT | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245 | TP: 3589.050'
const S_ODD = 'OCEAN VIP by Duong | SELL | TRAILING MOVED | XAUUSD | M3 | Entry: 3603.680 | SL: 3600.000 | TP: 3589.050'

describe('msg-skip: phần dùng chung', () => {
  it('loại tin: Entry luôn là entry (không bỏ được), 30%/TP/SL theo từ khóa, tin lạ là "other"', () => {
    const k = (raw: string) => signalSkipKind(raw, parseAlert(raw), defaultTgFormat())
    expect(k(S_ENTRY)).toBe('entry')
    expect(k(S_PROT)).toBe('protect')
    expect(k(S_TP1)).toBe('tp1')
    expect(k(S_TP2)).toBe('tp2')
    expect(k(S_SL)).toBe('sl')
    expect(k(S_ODD)).toBe('other')
    expect(k('rác không đọc được')).toBeNull()
    // Danh sách có cả "entry" (dữ liệu lạ) cũng không bao giờ bỏ tin Entry.
    expect(isSkipped(['entry', 'tp1'], 'entry')).toBe(false)
    expect(isSkipped(['tp1'], 'tp1')).toBe(true)
    expect(isSkipped(undefined, 'sl')).toBe(false)
    expect(cardSkipKind('period')).toBe('card_period')
    expect(cardSkipKind('goal')).toBe('card_goal')
    expect(cardSkipKind('test')).toBeNull()
  })

  it('đọc/ghi: bỏ loại lạ và entry, giữ thứ tự chuẩn; ô người dùng gửi có entry thì báo lỗi; NULL ≠ []', () => {
    expect(sanitizeSkip(['sl', 'entry', 'x', 'tp1', 'tp1'])).toEqual(['tp1', 'sl'])
    expect(sanitizeSkip('tp1')).toBeUndefined()
    expect(parseSkipInput(['sl', 'protect'])).toEqual({ ok: true, value: ['protect', 'sl'] })
    expect(parseSkipInput({ tp2: true, tp3: false })).toEqual({ ok: true, value: ['tp2'] })
    expect(parseSkipInput(null)).toEqual({ ok: true, value: [] })
    expect(parseSkipInput(['entry'])).toMatchObject({ ok: false, error: expect.stringContaining('Entry') })
    expect(parseSkipInput(['tp9'])).toMatchObject({ ok: false })
    expect(skipJson(undefined)).toBeNull()
    expect(skipJson([])).toBe('[]')
    expect(skipOfJson(null)).toBeUndefined()
    expect(skipOfJson('[]')).toEqual([])
    expect(skipOfJson('{hỏng')).toBeUndefined()
    expect(SKIP_KINDS).not.toContain('entry')
    expect(Object.keys(SKIP_LABEL)).toContain('entry')
  })

  it('gộp hai bản: bản thắng chưa biết `skip` (bản cũ) thì giữ của bên kia; [] mới hơn thắng (bật lại được hết)', () => {
    const bot = { id: 'b_aaaaaaaaaaaa', name: 'B', token: TG_TOKEN, updated: 1 }
    const chat = { id: 'c_aaaaaaaaaaaa', name: 'A', chat_id: '-1001', bot: bot.id, reply_prev: true, enabled: true, updated: 10 }
    const set: TgDoc = sanitizeTgDoc({ v: 1, bots: [bot], chats: [{ ...chat, skip: ['tp1', 'entry'] }] })
    expect(set.chats[0]?.skip).toEqual(['tp1'])
    expect(tgRoutesOf(set)[0]?.chat.skip).toEqual(['tp1'])
    const oldRenamed = sanitizeTgDoc({ v: 1, bots: [bot], chats: [{ ...chat, name: 'A2', updated: 20 }] })
    expect(mergeTgDocs(oldRenamed, set, 30).chats[0]).toMatchObject({ name: 'A2', skip: ['tp1'] })
    const cleared = sanitizeTgDoc({ v: 1, bots: [bot], chats: [{ ...chat, skip: [], updated: 25 }] })
    expect(mergeTgDocs(cleared, set, 30).chats[0]?.skip).toEqual([])
    expect(tgRoutesOf(mergeTgDocs(cleared, set, 30))[0]?.chat.skip).toBeUndefined()
  })

  it('nhóm Zalo: sửa skip qua zlUpdateGroup, đi vào lượt giao chung; gộp giữ skip khi bên thắng chưa biết', () => {
    const b = zlCreateBot(emptyZlPart(), { name: 'Bot', token: ZTOKEN }, 100, 'zb_aaaaaaaaaaaa')
    if (!b.ok) throw new Error(b.error)
    const g = zlCreateGroup(b.part, { name: 'Nhóm', chat_id: ZGROUP, bot: b.id }, 100, 'zg_aaaaaaaaaaaa')
    if (!g.ok) throw new Error(g.error)
    expect(zlUpdateGroup(g.part, g.id, { skip: ['entry'] }, 101)).toMatchObject({ ok: false, status: 400 })
    const s = zlUpdateGroup(g.part, g.id, { skip: ['sl', 'card_goal'] }, 101)
    if (!s.ok) throw new Error(s.error)
    expect(s.changed).toBe(true)
    expect(zlUpdateGroup(s.part, g.id, { skip: ['card_goal', 'sl'] }, 102)).toMatchObject({ ok: true, changed: false })
    expect(zlRoutesOf(s.part)[0]?.group.skip).toEqual(['sl', 'card_goal'])
    expect(zaloTgRoutes(zlRoutesOf(s.part), undefined)[0]?.skip).toEqual(['sl', 'card_goal'])
    const old = { bots: s.part.bots, groups: s.part.groups.map((x) => ({ ...x, name: 'Đổi', updated: 200, skip: undefined })) }
    expect(mergeZlParts(old, s.part, 300)?.groups[0]).toMatchObject({ name: 'Đổi', skip: ['sl', 'card_goal'] })
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
// Đường giao tín hiệu: VPS (Server thật + TelegramPush) và Worker (mã Worker thật trên D1 giả), Telegram giả — khung như test/tg-anchor.test.ts.

const TOKEN = '123456789:AAEhBP0av28d0aDqSaaaaaaaaaaaaaaaaaa'
const CHAT = '-1001111111111'
type Sent = { chat: string; text: string; reply: number | null; id: number }
function fakeTelegram() {
  let nextId = 100
  const sent: Sent[] = []
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    expect(String(input).startsWith(`${TG_API}/bot${TOKEN}/sendMessage`)).toBe(true)
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    const id = nextId++
    const rp = body.reply_parameters as { message_id?: number } | undefined
    sent.push({ chat: String(body.chat_id), text: String(body.text), reply: rp?.message_id ?? null, id })
    return new Response(JSON.stringify({ ok: true, result: { message_id: id, chat: { id: Number(body.chat_id) } } }), { status: 200 })
  }) as typeof fetch
  return { fetchFn, sent }
}

const WORKER = 'https://worker.test'
const VPS = 'https://vps.test'
const quiet = { debug() {}, info() {}, warn() {}, error() {} }

describe('đường giao: bỏ đúng loại tin, không trùng, không đứt chuỗi trả lời', () => {
  let app: App
  let base = ''
  let now = 2_000_000
  let env: Env & { DB: ReturnType<typeof fakeD1> }
  let pending: Promise<unknown>[] = []
  let vpsUp = true
  let tg: ReturnType<typeof fakeTelegram>
  let push: TelegramPush
  /** Nhóm theo Worker; `vpsRoutes` (nếu đặt) = nhóm theo VPS khi hai bản lệch nhau. */
  let routes: TgRoute[]
  let vpsRoutes: TgRoute[] | null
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
  const rows = () => env.DB.raw.prepare('SELECT sid, kind, state, error FROM tg_deliveries ORDER BY sid, chat').all() as { sid: number; kind: string; state: string; error: string | null }[]
  const step = async (alert: string) => {
    await hook(alert)
    await settle()
    await push.tick()
    now += 5
  }
  function boot(linked: boolean) {
    app = createApp(baseCfg(linked ? { syncKey: SYNC_KEY, workerUrl: WORKER } : {}), { clock: () => now, onSignal: (id) => push?.enqueue(id) })
    push = new TelegramPush({
      db: app.store.db,
      log: quiet,
      resolver: { routes: () => vpsRoutes ?? routes, migrate: () => undefined },
      worker: () => (linked ? { url: WORKER, key: SYNC_KEY, serverId: '' } : null),
      fetchFn: toWorker,
      clock: () => now,
      autoKick: false,
    })
  }
  const start = async (linked = true) => {
    boot(linked)
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    expect((await worker('/api/tunnel', { method: 'POST', headers: auth, body: JSON.stringify({ url: VPS }) })).status).toBe(200)
  }
  beforeEach(() => {
    now = 2_000_000
    vpsUp = true
    pending = []
    tg = fakeTelegram()
    routes = [route()]
    vpsRoutes = null
    env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), WEBHOOK_KEY, SYNC_KEY }
  })
  afterEach(() => app?.close())

  it('nhóm tắt 30% và TP1: Entry đi, 30%/TP1 bị bỏ (skip_kind ở cả D1 và VPS), SL vẫn trả lời đúng tin Entry; Cron không gửi lại', async () => {
    await start()
    routes = [route({ skip: ['protect', 'tp1'] })]
    await step(S_ENTRY)
    await step(S_PROT)
    await step(S_TP1)
    await step(S_SL)
    expect(tg.sent.map((s) => [s.id, s.reply])).toEqual([
      [100, null],
      [101, 100],
    ])
    expect(tg.sent[1]?.text).toContain('SL')
    expect(rows()).toMatchObject([
      { sid: 1, kind: 'entry', state: 'sent' },
      { sid: 2, kind: 'update', state: 'skipped', error: 'skip_kind' },
      { sid: 3, kind: 'update', state: 'skipped', error: 'skip_kind' },
      { sid: 4, kind: 'update', state: 'sent' },
    ])
    expect(push.statusFor([2, 3]).map((x) => [x.state, x.error])).toEqual([
      ['skipped', 'skip_kind'],
      ['skipped', 'skip_kind'],
    ])
    now += 300
    expect(await cronTelegram(env, resolver, toVps, now)).toBe(0)
    expect(tg.sent).toHaveLength(2)
  })

  it('VPS sập: đường dự phòng của Worker cũng bỏ đúng loại tin, tin sau vẫn trả lời tin Entry', async () => {
    await start()
    vpsUp = false
    routes = [route({ skip: ['tp2', 'other'] })]
    await hook(S_ENTRY)
    await settle()
    now += 12
    expect(await fastFailover(env, resolver, toVps, 1, now, 0)).toBe(1)
    for (const [i, a] of [S_TP2, S_ODD, S_TP1].entries()) {
      await hook(a)
      await settle()
      now += 12
      await fastFailover(env, resolver, toVps, i + 2, now, 0)
    }
    expect(tg.sent.map((s) => [s.id, s.reply])).toEqual([
      [100, null],
      [101, 100],
    ])
    expect(tg.sent[1]?.text).toContain('TP1')
    expect(rows().map((r) => r.state)).toEqual(['sent', 'skipped', 'skipped', 'sent'])
  })

  it('không có Worker (chỉ VPS): VPS tự xét; tắt hết mọi loại vẫn gửi Entry', async () => {
    boot(false)
    routes = [route({ skip: [...SKIP_KINDS] })]
    // Đưa tín hiệu vào bằng đường nhận của Server (như webhook gửi thẳng tới VPS).
    for (const a of [S_ENTRY, S_PROT, S_TP1, S_SL]) {
      await new Promise<void>((r) => setImmediate(r))
      const id = app.ingestFromWorker({ wid: Math.floor(Math.random() * 1e9), age: 0, raw: a })
      expect(id).toBe('new')
      await push.tick()
      now += 5
    }
    expect(tg.sent.map((s) => s.reply)).toEqual([null])
    expect(tg.sent[0]?.text).toContain('SELL')
    const st = app.store.db.prepare('SELECT state, error FROM tg_outbox ORDER BY signal_id').all() as { state: string; error: string | null }[]
    expect(st).toEqual([
      { state: 'sent', error: null },
      { state: 'skipped', error: 'skip_kind' },
      { state: 'skipped', error: 'skip_kind' },
      { state: 'skipped', error: 'skip_kind' },
    ])
  })

  it('hai bản cấu hình lệch nhau vài giây: chỉ Worker quyết (lúc nhận alert), không vừa bỏ vừa gửi, không gửi trùng', async () => {
    await start()
    // VPS đã tắt TP1 nhưng Worker chưa nhận bản mới: Worker cấp chỗ, VPS gửi đúng một lần.
    vpsRoutes = [route({ skip: ['tp1'] })]
    await step(S_ENTRY)
    await step(S_TP1)
    expect(tg.sent.map((s) => [s.id, s.reply])).toEqual([
      [100, null],
      [101, 100],
    ])
    // Ngược lại: Worker đã tắt SL, VPS chưa biết → VPS nhận "skipped" khi xin giữ chỗ, không tự gửi.
    vpsRoutes = [route()]
    routes = [route({ skip: ['sl'] })]
    await step(S_SL)
    expect(tg.sent).toHaveLength(2)
    expect(push.statusFor([3])[0]).toMatchObject({ state: 'skipped', error: 'skip_kind' })
    now += 300
    expect(await cronTelegram(env, resolver, toVps, now)).toBe(0)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
// Lưu và đồng bộ hai chiều (bản cài ⇄ Worker), Telegram + Zalo

describe('lưu và đồng bộ hai chiều', () => {
  const SERVER = 'vps-msg-skip'
  let app: App
  let now = 1_800_000_000
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  afterEach(() => app.close())

  it('bản cài: PATCH skip (Entry bị từ chối), sửa ở VPS → Worker có skip_json → sửa ở Worker → VPS tải về; nhóm Zalo cũng vậy', async () => {
    const zalo = fakeZalo()
    const workerEnv: Env & { DB: ReturnType<typeof fakeD1> } = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY }
    const key = await deriveServerKey(SYNC_KEY, SERVER)
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input))
      if (u.origin === 'https://bot-api.zaloplatforms.com') return zalo.fetchFn(input, init)
      if (u.origin === 'https://api.telegram.org') throw new Error('không gọi Telegram trong test này')
      return handle(new Request(String(input), init), workerEnv, { waitUntil() {} }, { now: () => now })
    }) as typeof fetch
    app = createApp(baseCfg({ workerUrl: 'https://worker.test', syncKey: key, serverId: SERVER }), { clock: () => now, telegramFetch: fetchFn })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const J = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
    const req = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(`${base}${p}`, { method, headers: method === 'GET' ? {} : J, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    const b = await req('POST', '/api/tg/bots', { name: 'Bot', token: TOKEN })
    const c = await req('POST', '/api/tg/chats', { name: 'Nhóm VIP', chat_id: '-1001', bot: b.json.id })
    const cid = c.json.id as string
    expect((await req('GET', '/api/tg')).json.chats[0]).toMatchObject({ skip: [] })
    expect((await req('PATCH', `/api/tg/chats/${cid}`, { skip: ['entry'] })).status).toBe(400)
    expect((await req('PATCH', `/api/tg/chats/${cid}`, { skip: ['tp1', 'card_period'] })).json).toMatchObject({ ok: true, changed: true })
    expect((await req('PATCH', `/api/tg/chats/${cid}`, { skip: ['card_period', 'tp1'] })).json).toMatchObject({ changed: false })
    expect(localTgResolver(() => app.telegram).routes()[0]?.skip).toEqual(['tp1', 'card_period'])
    // Nhóm Zalo
    const zs = app.telegram.zalo
    const zb = zs.createBot({ name: 'Bot Zalo', token: ZTOKEN })
    const zg = zs.createGroup({ name: 'Nhóm Zalo', chat_id: ZGROUP, bot: zb.ok ? zb.id : null })
    const gid = (zg.ok ? zg.id : '') as string
    expect((await req('PATCH', `/api/zl/groups/${gid}`, { skip: ['sl'] })).status).toBe(200)
    expect(zs.view().groups[0]).toMatchObject({ skip: ['sl'] })
    expect(localTgResolver(() => app.telegram).routes().find((r) => r.channel === 'zl')?.skip).toEqual(['sl'])

    await sleep(400)
    await app.telegram.syncNow()
    expect(workerEnv.DB.raw.prepare('SELECT skip_json FROM tg_chats').all()).toEqual([{ skip_json: '["tp1","card_period"]' }])
    expect(workerEnv.DB.raw.prepare('SELECT skip_json FROM zl_groups').all()).toEqual([{ skip_json: '["sl"]' }])
    expect((await defaultTgResolver.routes(workerEnv, SERVER)).map((r) => r.skip)).toEqual([['tp1', 'card_period'], ['sl']])
    expect(((await zlView(workerEnv, SERVER)) as { groups: Record<string, unknown>[] }).groups[0]).toMatchObject({ skip: ['sl'] })

    // Sửa ở Worker: Telegram qua trang quản lý (admin), Zalo qua hàm của route.
    workerEnv.DB.raw.prepare('UPDATE servers SET owner = 1 WHERE id = ?').run(SERVER)
    const call = (p: string, init: RequestInit & { cookie?: string } = {}) => {
      const { cookie, ...rest } = init
      return handle(new Request(`https://worker.test${p}`, { ...rest, headers: { ...(rest.headers as Record<string, string>), ...(cookie ? { cookie } : {}) } }), { ...workerEnv, ADMIN_PASSWORD: 'admin-initial-pass' }, { waitUntil() {} }, { now: () => now, fetchFn })
    }
    const lr = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-initial-pass' }) })
    const cookie = (lr.headers.get('set-cookie') ?? '').split(';')[0] as string
    const send = async (method: string, p: string, body?: unknown) => {
      const r = await call(p, { method, cookie, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    await send('POST', '/api/password', { current: 'admin-initial-pass', next: 'admin-real-pass-9' })
    now += 10
    expect((await send('PATCH', `/api/tg/${SERVER}/chats/${cid}`, { skip: ['entry'] })).status).toBe(400)
    expect((await send('PATCH', `/api/tg/${SERVER}/chats/${cid}`, { skip: [] })).json).toMatchObject({ ok: true, changed: true })
    expect((await send('GET', `/api/tg/${SERVER}`)).json.chats[0]).toMatchObject({ skip: [] })
    const w = await zlUpdateGroupW(workerEnv, SERVER, gid, { skip: ['protect', 'card_goal'] }, { now, fetchFn: zalo.fetchFn, ctx: { waitUntil() {} }, changed: tgChanged })
    expect(w.ok).toBe(true)
    now += 20
    app.telegram.onPull({ tg_rev: 99 })
    await sleep(400)
    await app.telegram.syncNow()
    expect(app.telegram.doc().chats[0]?.skip).toEqual([])
    expect((await req('GET', '/api/tg')).json.chats[0]).toMatchObject({ skip: [] })
    expect(zs.view().groups[0]).toMatchObject({ skip: ['protect', 'card_goal'] })
    expect(zalo.calls).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
// Ảnh tổng kết

describe('ảnh tổng kết: nhóm tắt ảnh định kỳ / ảnh chạm mốc', () => {
  let app: App
  let base = ''
  let now = 0
  let photos: string[] = []
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    if (u.origin !== 'https://api.telegram.org' || !u.pathname.endsWith('/sendPhoto')) throw new Error(`gọi lạ: ${u.href}`)
    photos.push(String((init?.body as FormData).get('chat_id')))
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1, chat: { id: -1001 } } }))
  }) as typeof fetch
  const J = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
  const req = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`${base}${p}`, { method, headers: method === 'GET' ? {} : J, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json()) as Record<string, any> }
  }
  const deal = (ticket: number, close_time: number, profit: number) => ({ ticket, symbol: 'XAUUSD', side: 'sell' as const, volume: 1, open_price: 3600, close_price: 3595, open_time: close_time - 300, close_time, profit, ea: 1 })
  let a = ''
  let b = ''
  beforeEach(async () => {
    now = Date.UTC(2026, 11, 22, 22, 50) / 1000
    photos = []
    app = createApp(baseCfg(), { clock: () => now, telegramFetch: fetchFn, renderPng: async (svg) => new TextEncoder().encode(svg) })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const bot = app.telegram.createBot({ name: 'Bot', token: TOKEN })
    const ca = app.telegram.createChat({ name: 'Nhóm A', chat_id: '-1001', bot: bot.ok ? bot.id : null })
    const cb = app.telegram.createChat({ name: 'Nhóm B', chat_id: '-1002', bot: bot.ok ? bot.id : null })
    a = String(ca.ok ? ca.id : '')
    b = String(cb.ok ? cb.id : '')
    app.store.upsertTerminal({ tid: 't1', now, login: '111', server: 'Demo', balance: 10_000, currency: 'USD' })
    expect((await req('PATCH', '/api/profit', { login: '111', chats: [a, b] })).status).toBe(200)
  })
  afterEach(() => app.close())

  it('định kỳ: nhóm B tắt "Ảnh định kỳ" thì chỉ nhóm A nhận; Gửi ngay cũng bỏ nhóm B và báo rõ', async () => {
    app.telegram.updateChat(b, { skip: ['card_period'] })
    app.store.upsertDeals('111', [deal(1, now - 3600, 30)], now)
    expect(await app.profit.tick()).toEqual([])
    now += 11 * 60
    expect(await app.profit.tick()).toEqual(['period'])
    expect(photos).toEqual(['-1001'])
    const r = await req('POST', '/api/profit/send', { kind: 'period' })
    expect(r.json).toMatchObject({ ok: true, off: ['Nhóm B'] })
    expect(photos).toEqual(['-1001', '-1001'])
    app.telegram.updateChat(a, { skip: ['card_period'] })
    const r2 = await req('POST', '/api/profit/send', { kind: 'period' })
    expect(r2.status).toBe(400)
    expect(r2.json.error).toContain('tắt loại ảnh này')
  })

  it('chạm mốc: nhóm tắt "Ảnh chạm mốc" không nhận, và khi bật lại không gửi dồn lệnh từ lúc còn tắt', async () => {
    await req('PATCH', '/api/profit', { every_h: 0 })
    app.telegram.updateChat(b, { skip: ['card_goal'] })
    await app.profit.tick()
    now += 60
    app.store.upsertDeals('111', [deal(10, now - 10, 500)], now)
    expect(await app.profit.tick()).toEqual(['goal'])
    expect(photos).toEqual(['-1001'])
    now += 60
    app.telegram.updateChat(b, { skip: [] })
    expect(await app.profit.tick()).toEqual([])
    expect(photos).toEqual(['-1001'])
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
// Giao diện

describe('giao diện: công tắc từng loại tin, Entry khóa bật', () => {
  let app: App
  let base = ''
  const windows: { close: () => void }[] = []
  let dir = ''
  const tgc = fakeTgCheck(() => me)
  afterEach(async () => {
    await closePages(windows)
    app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('bản cài: nhóm Telegram và nhóm Zalo có khối "Loại tin gửi vào nhóm"; tắt TP2 lưu skip, Entry không bấm được', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-skip-'))
    const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
    const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: quiet, apply: async () => ({ ok: true, error: '' }) })
    app = createApp(cfg, { setup: ctl, telegramFetch: tgc.fetchFn })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const bot = app.telegram.createBot({ name: 'Bot', token: TG_TOKEN })
    const c = app.telegram.createChat({ name: 'Nhóm', chat_id: '-1001', bot: bot.ok ? bot.id : null })
    const cid = String(c.ok ? c.id : '')
    const zb = app.telegram.zalo.createBot({ name: 'Bot Zalo', token: ZTOKEN })
    const zg = app.telegram.zalo.createGroup({ name: 'Nhóm Zalo', chat_id: ZGROUP, bot: zb.ok ? zb.id : null })
    const gid = String(zg.ok ? zg.id : '')
    const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/#setup`, pretendToBeVisual: true })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean }
    trackPage(w)
    windows.push(w)
    w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
    w.confirm = () => true
    for (const f of ['fx.js', 'app.js', 'setup.js', 'telegram.js', 'zalo.js']) w.eval(readFileSync(`ui/${f}`, 'utf8'))
    const doc = dom.window.document
    const until = async (cond: () => boolean) => {
      for (let i = 0; i < 250 && !cond(); i++) await new Promise((r) => setTimeout(r, 20))
      expect(cond()).toBe(true)
    }
    const tgBox = () => doc.querySelector(`.tg-skip[data-skip="${cid}"]`)
    await until(() => tgBox() !== null)
    expect(tgBox()?.textContent).toContain('Gửi mọi loại tin (mặc định)')
    const entry = tgBox()?.querySelector('input[data-skip-kind="entry"]') as HTMLInputElement
    expect(entry.checked).toBe(true)
    expect(entry.disabled).toBe(true)
    expect([...(tgBox()?.querySelectorAll('input') ?? [])].map((i) => (i as HTMLInputElement).dataset.skipKind)).toEqual(['entry', ...SKIP_KINDS])
    const tp2 = tgBox()?.querySelector('input[data-skip-kind="tp2"]') as HTMLInputElement
    tp2.checked = false
    tp2.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    await until(() => (tgBox()?.textContent ?? '').includes('Đang bỏ: TP2'))
    expect(app.telegram.doc().chats[0]?.skip).toEqual(['tp2'])
    // Nhóm Zalo (khối dùng chung).
    const zlBox = () => doc.querySelector(`.tg-skip[data-skip="${gid}"]`)
    await until(() => zlBox() !== null)
    const sl = zlBox()?.querySelector('input[data-skip-kind="sl"]') as HTMLInputElement
    sl.checked = false
    sl.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    await until(() => (zlBox()?.textContent ?? '').includes('Đang bỏ: SL'))
    expect(app.telegram.zalo.view().groups[0]?.skip).toEqual(['sl'])
  })
})

describe('giao diện: danh sách loại tin', () => {
  it('danh sách loại tin của giao diện bản cài và Worker khớp src/shared/msg-skip.ts', () => {
    const js = readFileSync('ui/telegram.js', 'utf8')
    for (const k of ['entry', ...SKIP_KINDS]) expect(js).toContain(`['${k}',`)
    const m = /var SKIP_META = (\[.*\])\n/.exec(SKIP_JS)
    expect(m).not.toBeNull()
    expect((JSON.parse(m?.[1] ?? '[]') as string[][]).map((x) => x[0])).toEqual(['entry', ...SKIP_KINDS])
    expect(readFileSync('worker/src/ui-telegram.ts', 'utf8')).toContain("skipBlockW(c, 'tg')")
    expect(readFileSync('worker/src/ui-zalo.ts', 'utf8')).toContain("skipBlockW(g, 'zl')")
    // Mã JS chèn vào String.raw không được có dấu huyền hay "${".
    const raw = SKIP_JS.slice(SKIP_JS.indexOf('\n') + 1)
    expect(raw).not.toContain('`')
    expect(raw).not.toContain('${')
  })})


describe('giao diện Worker (trang thật): khối "Loại tin gửi vào nhóm" ở tab Telegram và tab Zalo', () => {
  const windows: { close: () => void }[] = []
  afterEach(async () => {
    await closePages(windows)
  })

  it('tắt SL ở nhóm Telegram và 30% ở nhóm Zalo: lưu vào D1; Entry khóa bật', async () => {
    const W = 'https://relay.example.workers.dev'
    const now = 1_800_000_000
    const env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: 'admin-initial-pass' } as Env & { DB: ReturnType<typeof fakeD1> }
    const ctx = { waitUntil: (_p: Promise<unknown>) => undefined }
    const fetchFn = (async () => new Response('{"ok":true}')) as unknown as typeof fetch
    const call = (p: string, init: RequestInit & { cookie?: string } = {}) => {
      const { cookie, ...rest } = init
      return handle(new Request(`${W}${p}`, { ...rest, headers: { ...(rest.headers as Record<string, string>), ...(cookie ? { cookie } : {}) } }), env, ctx, { now: () => now, fetchFn })
    }
    const lr = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-initial-pass' }) })
    let cookie = (lr.headers.get('set-cookie') ?? '').split(';')[0] as string
    const pw = await call('/api/password', { method: 'POST', cookie, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ current: 'admin-initial-pass', next: 'admin-real-pass-9' }) })
    cookie = (pw.headers.get('set-cookie') ?? '').split(';')[0] || cookie
    const send = async (method: string, p: string, body?: unknown) => (await call(p, { method, cookie, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).json() as Promise<Record<string, any>>
    env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, ?, ?, ?)').run('vps-a', 'https://x.trycloudflare.com', now, 1, 'VPS a', now)
    const b = await send('POST', '/api/tg/vps-a/bots', { name: 'Bot', token: TOKEN })
    await send('POST', '/api/tg/vps-a/chats', { name: 'Kênh VIP', chat_id: '-1001234567890', bot: b.id })
    const zb = zlCreateBot(emptyZlPart(), { name: 'Bot Zalo', token: ZTOKEN }, now, 'zb_aaaaaaaaaaaa')
    if (!zb.ok) throw new Error(zb.error)
    const zg = zlCreateGroup(zb.part, { name: 'Nhóm Zalo', chat_id: ZGROUP, bot: zb.id }, now, 'zg_aaaaaaaaaaaa')
    if (!zg.ok) throw new Error(zg.error)
    const { writeZlPart } = await import('../worker/src/zalo')
    await writeZlPart(env, 'vps-a', zg.part)

    const page = await (await call('/')).text()
    const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
    const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${W}/` })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event }
    trackPage(w)
    windows.push(w)
    w.confirm = () => true
    w.fetch = (async (u: string, o: RequestInit = {}) => handle(new Request(`${W}${u}`, { ...o, headers: { ...(o.headers as object), origin: W, cookie } }), env, ctx, { now: () => now, fetchFn })) as typeof fetch
    w.eval(script)
    const doc = dom.window.document
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300; i++) {
        if (cond()) return
        await new Promise((r) => setTimeout(r, 15))
      }
      throw new Error(`Chờ quá lâu: ${what}\n${doc.body.textContent?.slice(0, 600)}`)
    }
    await until(() => doc.querySelector('button[data-act="tab"][data-v="tg"]') !== null, 'tab Telegram')
    ;(doc.querySelector('button[data-act="tab"][data-v="tg"]') as HTMLElement).click()
    await until(() => doc.querySelector('[data-tg-chat] [data-skip]') !== null, 'khối loại tin')
    const box = doc.querySelector('[data-tg-chat] [data-skip]') as HTMLElement
    expect(box.textContent).toContain('Gửi mọi loại tin (mặc định)')
    const entry = box.querySelector('input[data-skip-kind="entry"]') as HTMLInputElement
    expect([entry.checked, entry.disabled]).toEqual([true, true])
    const sl = box.querySelector('input[data-skip-kind="sl"]') as HTMLInputElement
    sl.checked = false
    sl.dispatchEvent(new w.Event('change', { bubbles: true }))
    await until(() => (env.DB.raw.prepare('SELECT skip_json FROM tg_chats').get() as { skip_json: string | null }).skip_json === '["sl"]', 'lưu skip Telegram')
    await until(() => (doc.querySelector('[data-tg-chat] [data-skip]')?.textContent ?? '').includes('Đang bỏ: SL'), 'hiện Đang bỏ: SL')

    await until(() => doc.querySelector('button[data-act="tab"][data-v="zl"]') !== null, 'tab Zalo')
    ;(doc.querySelector('button[data-act="tab"][data-v="zl"]') as HTMLElement).click()
    await until(() => doc.querySelector('[data-zl-group] [data-skip]') !== null, 'khối loại tin Zalo')
    const zp = doc.querySelector('[data-zl-group] input[data-skip-kind="protect"]') as HTMLInputElement
    zp.checked = false
    zp.dispatchEvent(new w.Event('change', { bubbles: true }))
    await until(() => (env.DB.raw.prepare('SELECT skip_json FROM zl_groups').get() as { skip_json: string | null }).skip_json === '["protect"]', 'lưu skip Zalo')
  })
})
