import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { TelegramPush } from '../src/server/telegram-push'
import { localTgResolver } from '../src/server/telegram-routes'
import { deriveServerKey } from '../src/shared/connect'
import { parseAlert } from '../src/shared/parse'
import {
  DEFAULT_REACT_EMOJIS,
  TG_REACTION_EMOJIS,
  fitsTgCaption,
  parseSendOptsInput,
  pickReaction,
  reactAllowed,
  reactCheckItem,
  routeSendOpts,
  sanitizeSendOpts,
  sendOptsOfJson,
  tgReactionEmoji,
  usableReactions,
} from '../src/shared/send-options'
import { checkTgChat, mergeTgDocs, sanitizeTgDoc, tgRoutesOf } from '../src/shared/telegram'
import { mergeZlParts, zlCreateBot, zlCreateGroup, zlUpdateGroup, emptyZlPart, zlRoutesOf } from '../src/shared/zalo'
import { zaloTgRoutes } from '../src/shared/telegram-push'
import { type Env, handle } from '../worker/src/handler'
import { SEND_OPTS_JS } from '../worker/src/ui-send-opts'
import { closePages, trackPage } from './dom'
import { EA_KEY, SYNC_KEY, baseCfg, fakeD1, readSource } from './helpers'
import { TOKEN, fakeTelegram, me, ok } from './tg-fake'
import { ZGROUP, ZTOKEN } from './zalo-fake'

/**
 * send-options (bản 0.2.2 Beta): kiểu gửi ảnh chart theo nhóm (gửi riêng / gửi chung với tin Entry) và tự thả emoji ngẫu nhiên.
 * Phần dùng chung, lưu ở bản cài + Worker (D1 0026), đồng bộ hai chiều, ảnh thật của ChartService, giao diện. Không gọi Telegram/Zalo thật.
 * Đường đẩy VPS + Worker: test/send-options-push.test.ts.
 */
const quiet = { debug() {}, info() {}, warn() {}, error() {} }
const RAW = 'OCEAN VIP by Duong | BUY ENTRY | OANDA:XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220'
const SL = 'OCEAN VIP by Duong | BUY | SL HIT | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP: 4106.220'
const TP1 = 'OCEAN VIP by Duong | BUY | TP1 HIT | XAUUSD | M3 | Entry: 4094.540 | SL: 4094.540 | TP: 4099.212'

describe('send-options: phần dùng chung', () => {
  it('mặc định: gửi ảnh riêng, tắt emoji; bản ghi không có trường nào = bản cũ (undefined)', () => {
    expect(sanitizeSendOpts({ id: 'x' })).toBeUndefined()
    expect(sanitizeSendOpts({ chart_send_mode: 'with_entry' })).toEqual({ chart_send_mode: 'with_entry', auto_react_enabled: false, auto_react_emojis: [...DEFAULT_REACT_EMOJIS] })
    expect(sanitizeSendOpts({ chart_send_mode: 'lạ', auto_react_enabled: 'yes', auto_react_emojis: ['🔥', '🚀', '❤️', '🔥'] })).toEqual({ chart_send_mode: 'separate', auto_react_enabled: false, auto_react_emojis: ['🔥', '❤'] })
    expect(sendOptsOfJson('{hỏng')).toBeUndefined()
    expect(sendOptsOfJson(null)).toBeUndefined()
  })

  it('ô người dùng: chuỗi emoji dính liền, ❤️ có ký tự kiểu, emoji Telegram không cho bot thì báo lỗi; Zalo không bật được emoji', () => {
    const r = parseSendOptsInput({ auto_react_enabled: true, auto_react_emojis: '🔥👍 💯,❤️ ❤‍🔥' }, undefined)
    expect(r).toMatchObject({ ok: true, touched: true, value: { chart_send_mode: 'separate', auto_react_enabled: true, auto_react_emojis: ['🔥', '👍', '💯', '❤', '❤‍🔥'] } })
    expect(parseSendOptsInput({ auto_react_emojis: '🚀' }, undefined)).toMatchObject({ ok: false })
    expect(parseSendOptsInput({ auto_react_emojis: [] , auto_react_enabled: true }, undefined)).toMatchObject({ ok: false })
    expect(parseSendOptsInput({ auto_react_emojis: TG_REACTION_EMOJIS.slice(0, 13) }, undefined)).toMatchObject({ ok: false })
    expect(parseSendOptsInput({ chart_send_mode: 'both' }, undefined)).toMatchObject({ ok: false })
    expect(parseSendOptsInput({ name: 'x' }, undefined)).toEqual({ ok: true, value: undefined, touched: false })
    expect(parseSendOptsInput({ chart_send_mode: 'with_entry' }, undefined, 'zl')).toMatchObject({ ok: true, value: { chart_send_mode: 'with_entry', auto_react_enabled: false } })
    expect(parseSendOptsInput({ auto_react_enabled: true }, undefined, 'zl')).toMatchObject({ ok: false, error: expect.stringContaining('Zalo') })
    // null = về mặc định; send_opts: null = về mặc định cả khối.
    const cur = { chart_send_mode: 'with_entry' as const, auto_react_enabled: true, auto_react_emojis: ['🔥'] }
    expect(parseSendOptsInput({ auto_react_emojis: null }, cur)).toMatchObject({ ok: true, value: { chart_send_mode: 'with_entry', auto_react_enabled: true, auto_react_emojis: [...DEFAULT_REACT_EMOJIS] } })
    expect(parseSendOptsInput({ send_opts: null }, cur)).toMatchObject({ ok: true, value: { chart_send_mode: 'separate', auto_react_enabled: false } })
  })

  it('đường đẩy: nhóm Telegram có react, Zalo không; chọn emoji ngẫu nhiên trong danh sách; không thả vào tin SL', () => {
    const o = { chart_send_mode: 'with_entry' as const, auto_react_enabled: true, auto_react_emojis: ['🔥', '👍'] }
    expect(routeSendOpts(o, 'tg')).toEqual({ chartSendMode: 'with_entry', react: ['🔥', '👍'] })
    expect(routeSendOpts(o, 'zl')).toEqual({ chartSendMode: 'with_entry' })
    expect(routeSendOpts(undefined, 'tg')).toEqual({})
    expect(pickReaction(['🔥', '👍'], () => 0.99)).toBe('👍')
    expect(pickReaction(['🔥', '👍'], () => 0)).toBe('🔥')
    expect(pickReaction(['🚀'])).toBeNull()
    expect(reactAllowed(RAW, parseAlert(RAW))).toBe(true)
    expect(reactAllowed(TP1, parseAlert(TP1))).toBe(true)
    expect(reactAllowed(SL, parseAlert(SL))).toBe(false)
    expect(tgReactionEmoji('👍🏻')).toBeNull()
  })

  it('chú thích ảnh Telegram: tính ký tự sau khi bỏ thẻ HTML, tối đa 1024', () => {
    expect(fitsTgCaption(`<b>${'a'.repeat(1024)}</b>`)).toBe(true)
    expect(fitsTgCaption(`<b>${'a'.repeat(1025)}</b>`)).toBe(false)
    expect(fitsTgCaption(`${'&amp;'.repeat(1024)}`)).toBe(true)
  })

  it('nút Kiểm tra: nhóm giới hạn reaction thì báo emoji nào không dùng được', async () => {
    expect(reactCheckItem(undefined, ['🔥'])).toBeNull()
    expect(reactCheckItem([{ type: 'emoji', emoji: '🔥' }, { type: 'emoji', emoji: '❤️' }], ['🔥', '❤'])).toMatchObject({ ok: true })
    expect(reactCheckItem([{ type: 'emoji', emoji: '🔥' }], ['🔥', '💯'])).toMatchObject({ ok: null, text: expect.stringContaining('💯') })
    expect(reactCheckItem([], ['🔥'])).toMatchObject({ ok: null, text: expect.stringContaining('không chạy') })
    expect(usableReactions([{ type: 'emoji', emoji: '🔥' }], ['🔥', '💯'])).toEqual(['🔥'])
    // checkTgChat chỉ ĐỌC: getMe, getChat, getChatMember; emoji bị tắt thành lưu ý, không thành lỗi.
    const t = fakeTelegram((m) =>
      m === 'getMe' ? me : m === 'getChat' ? ok({ id: -1001, type: 'supergroup', title: 'VIP', available_reactions: [{ type: 'emoji', emoji: '👍' }] }) : ok({ status: 'administrator', can_post_messages: true }),
    )
    const c = await checkTgChat(t.fetchFn, TOKEN, '-1001', 1_800_000_000, { react: ['🔥', '👍'] })
    expect(c.ok).toBe(true)
    expect(c.level).toBe('warn')
    expect(c.items.find((i) => i.key === 'react')?.text).toContain('🔥')
    expect(t.calls.map((x) => x.method)).toEqual(['getMe', 'getChat', 'getChatMember'])
    const c2 = await checkTgChat(t.fetchFn, TOKEN, '-1001', 1_800_000_000)
    expect(c2.items.find((i) => i.key === 'react')).toBeUndefined()
  })

  it('đồng bộ: bản cũ không gửi ba trường thì giữ phần của bên kia (Telegram và Zalo); bản mới thắng thì đổi theo', () => {
    const chat = (updated: number, extra: Record<string, unknown> = {}) => ({ id: 'c_aaaaaaaaaaaa', name: 'G', chat_id: '-1001', bot: null, reply_prev: true, enabled: true, updated, ...extra })
    const mine = sanitizeTgDoc({ v: 1, bots: [], chats: [chat(10, { chart_send_mode: 'with_entry', auto_react_enabled: true, auto_react_emojis: ['🔥'] })] })
    const old = sanitizeTgDoc({ v: 1, bots: [], chats: [chat(20)] })
    expect(mergeTgDocs(old, mine, 100).chats[0]).toMatchObject({ updated: 20, chart_send_mode: 'with_entry', auto_react_enabled: true, auto_react_emojis: ['🔥'] })
    const newer = sanitizeTgDoc({ v: 1, bots: [], chats: [chat(30, { chart_send_mode: 'separate', auto_react_enabled: false, auto_react_emojis: ['👍'] })] })
    expect(mergeTgDocs(newer, mine, 100).chats[0]).toMatchObject({ chart_send_mode: 'separate', auto_react_enabled: false, auto_react_emojis: ['👍'] })
    const g = (updated: number, extra: Record<string, unknown> = {}) => ({ id: 'zg_aaaaaaaaaaaa', name: 'Z', chat_id: 'abcdef123456', bot: null, enabled: true, quote_prev: true, card: true, updated, ...extra })
    expect(mergeZlParts({ bots: [], groups: [g(20)] }, { bots: [], groups: [g(10, { chart_send_mode: 'with_entry' })] }, 100)?.groups[0]).toMatchObject({ updated: 20, chart_send_mode: 'with_entry' })
  })

  it('Zalo: sửa nhóm lưu kiểu gửi ảnh; route có chartSendMode, không bao giờ có react', () => {
    const b = zlCreateBot(emptyZlPart(), { name: 'Bot', token: ZTOKEN }, 100, 'zb_aaaaaaaaaaaa')
    if (!b.ok) throw new Error(b.error)
    const c = zlCreateGroup(b.part, { name: 'Nhóm', chat_id: ZGROUP, bot: b.id, chart: true }, 100, 'zg_aaaaaaaaaaaa')
    if (!c.ok) throw new Error(c.error)
    expect(zlUpdateGroup(c.part, c.id, { auto_react_enabled: true }, 110)).toMatchObject({ ok: false, status: 400 })
    const u = zlUpdateGroup(c.part, c.id, { chart_send_mode: 'with_entry' }, 110)
    if (!u.ok) throw new Error(u.error)
    expect(u.changed).toBe(true)
    expect(zlUpdateGroup(u.part, c.id, { chart_send_mode: 'with_entry' }, 120)).toMatchObject({ ok: true, changed: false })
    const r = zaloTgRoutes(zlRoutesOf(u.part), undefined)
    expect(r[0]).toMatchObject({ chart: true, chartSendMode: 'with_entry', channel: 'zl' })
    expect(r[0]?.react).toBeUndefined()
  })

  it('migration D1 0026 thêm cột cho tg_chats và zl_groups; schema.sql có cột', () => {
    expect(readSource('worker/migrations/0026_send_options.sql')).toMatch(/ALTER TABLE tg_chats ADD COLUMN send_opts_json TEXT;[\s\S]*ALTER TABLE zl_groups ADD COLUMN send_opts_json TEXT;/)
    expect((readSource('worker/schema.sql').match(/send_opts_json TEXT/g) ?? []).length).toBe(2)
  })
})

describe('send-options: bản cài lưu, hiện, đồng bộ với Worker', () => {
  const SERVER = 'vps-send-opts'
  let app: App
  let now = 1_800_000_000
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  afterEach(() => app.close())

  it('tạo/sửa nhóm Telegram: lưu, sai thì lỗi tiếng Việt, đi vào route; sửa ở VPS → Worker → sửa ở Worker → VPS', async () => {
    const workerEnv: Env & { DB: ReturnType<typeof fakeD1> } = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY }
    const key = await deriveServerKey(SYNC_KEY, SERVER)
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input))
      if (u.origin === 'https://api.telegram.org' || u.origin === 'https://bot-api.zaloplatforms.com') throw new Error('không gọi Telegram/Zalo trong test này')
      return handle(new Request(String(input), init), workerEnv, { waitUntil() {} }, { now: () => now })
    }) as typeof fetch
    app = createApp(baseCfg({ workerUrl: 'https://worker.test', syncKey: key, serverId: SERVER }), { clock: () => now, telegramFetch: fetchFn })
    const b = app.telegram.createBot({ name: 'Bot', token: TOKEN })
    expect(app.telegram.createChat({ name: 'X', chat_id: '-1002', bot: b.ok ? b.id : null, auto_react_emojis: '🚀' })).toMatchObject({ ok: false, status: 400 })
    const c = app.telegram.createChat({ name: 'Nhóm VIP', chat_id: '-1001', bot: b.ok ? b.id : null, chart: true })
    const cid = (c.ok ? c.id : '') as string
    expect(app.telegram.view().chats.find((x) => x.id === cid)).toMatchObject({ chart_send_mode: 'separate', auto_react_enabled: false, auto_react_emojis: [...DEFAULT_REACT_EMOJIS], send_opts_default: true, auto_react_supported: true })
    expect(app.telegram.doc().chats.find((x) => x.id === cid)?.chart_send_mode).toBeUndefined()
    expect(app.telegram.updateChat(cid, { chart_send_mode: 'with_entry', auto_react_enabled: true, auto_react_emojis: ['🔥', '💯'] })).toMatchObject({ ok: true, changed: true })
    expect(app.telegram.updateChat(cid, { chart_send_mode: 'with_entry' })).toMatchObject({ ok: true, changed: false })
    expect(app.telegram.updateChat(cid, { auto_react_emojis: ['🍺'] })).toMatchObject({ ok: false, status: 400 })
    const route = localTgResolver(() => app.telegram).routes()[0]
    expect(route).toMatchObject({ chart: true, chartSendMode: 'with_entry', react: ['🔥', '💯'] })
    await sleep(400)
    await app.telegram.syncNow()
    expect(JSON.parse((workerEnv.DB.raw.prepare('SELECT send_opts_json FROM tg_chats').get() as { send_opts_json: string }).send_opts_json)).toEqual({ chart_send_mode: 'with_entry', auto_react_enabled: true, auto_react_emojis: ['🔥', '💯'] })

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
    expect((await send('GET', `/api/tg/${SERVER}`)).json.chats[0]).toMatchObject({ chart_send_mode: 'with_entry', auto_react_enabled: true, auto_react_emojis: ['🔥', '💯'], send_opts_default: false })
    now += 10
    expect((await send('PATCH', `/api/tg/${SERVER}/chats/${cid}`, { auto_react_emojis: '🚀' })).status).toBe(400)
    expect((await send('PATCH', `/api/tg/${SERVER}/chats/${cid}`, { chart_send_mode: 'separate', auto_react_emojis: ['👍'] })).json).toMatchObject({ ok: true, changed: true })
    expect((await send('PATCH', `/api/tg/${SERVER}/chats/${cid}`, { chart_send_mode: 'separate' })).json).toMatchObject({ ok: true, changed: false })
    now += 20
    app.telegram.onPull({ tg_rev: 99 })
    await sleep(400)
    await app.telegram.syncNow()
    expect(app.telegram.doc().chats[0]).toMatchObject({ chart_send_mode: 'separate', auto_react_enabled: true, auto_react_emojis: ['👍'] })
    // Zalo trên Worker: đặt gửi chung được, emoji thì không.
    const zb = await send('POST', `/api/zl/${SERVER}/bots`, { name: 'Bot Zalo', token: ZTOKEN })
    const zg = await send('POST', `/api/zl/${SERVER}/groups`, { name: 'Nhóm Zalo', chat_id: ZGROUP, bot: zb.json.id })
    expect((await send('PATCH', `/api/zl/${SERVER}/groups/${zg.json.id}`, { auto_react_enabled: true })).status).toBe(400)
    expect((await send('PATCH', `/api/zl/${SERVER}/groups/${zg.json.id}`, { chart_send_mode: 'with_entry' })).json).toMatchObject({ ok: true, changed: true })
    expect((await send('GET', `/api/zl/${SERVER}`)).json.groups[0]).toMatchObject({ chart_send_mode: 'with_entry', auto_react_enabled: false, auto_react_supported: false })
    now += 20
    app.telegram.onPull({ tg_rev: 100 })
    await sleep(400)
    await app.telegram.syncNow()
    expect(app.telegram.zalo.view().groups[0]).toMatchObject({ chart_send_mode: 'with_entry', auto_react_supported: false })
    expect(tgRoutesOf(app.telegram.doc()).length).toBe(1)
  })
})

describe('send-options: ảnh thật của ChartService (EA trả nến qua Gateway)', () => {
  let app: App | null = null
  afterEach(async () => {
    if (app) await new Promise<void>((r) => app?.server.close(() => r()))
    app?.close()
    app = null
  })
  function m1Bars(end: number, n: number): number[][] {
    const out: number[][] = []
    let p = 4090
    for (let i = n - 1; i >= 0; i--) {
      const t = Math.floor(end / 60) * 60 - i * 60
      const o = p
      const c = o + Math.sin(i / 9) * 0.6
      out.push([t, Number(o.toFixed(3)), Number((Math.max(o, c) + 0.4).toFixed(3)), Number((Math.min(o, c) - 0.4).toFixed(3)), Number(c.toFixed(3))])
      p = c
    }
    return out
  }

  it('nhóm chọn "Gửi chung với tin Entry": photoFor chờ → ảnh xong → MỘT sendPhoto, không sendMessage, không ảnh riêng; trạng thái ảnh = đã gửi', async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = []
    let mid = 700
    const tg = (async (input: string | URL | Request, init?: RequestInit) => {
      const method = String(input).split('/').pop() as string
      const params: Record<string, unknown> = {}
      if (init?.body instanceof FormData) for (const [k, v] of init.body.entries()) params[k] = typeof v === 'string' ? v : '<file>'
      else Object.assign(params, JSON.parse(String(init?.body ?? '{}')))
      calls.push({ method, params })
      return new Response(JSON.stringify({ ok: true, result: { message_id: ++mid, chat: { id: Number(params.chat_id) } } }))
    }) as typeof fetch
    app = createApp(baseCfg({ syncKey: SYNC_KEY }), { log: quiet, chartRetryGapMs: 20, telegramFetch: tg, renderPng: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9]) })
    await new Promise<void>((r) => app?.server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const bot = app.telegram.createBot({ name: 'A', token: TOKEN })
    const chat = app.telegram.createChat({ name: 'VIP', chat_id: '-1001234567890', bot: bot.ok ? bot.id : null, chart: true, chart_send_mode: 'with_entry' })
    expect(chat.ok).toBe(true)
    const a = app
    let kicks = 0
    const push = new TelegramPush({ db: a.store.db, log: quiet, resolver: localTgResolver(() => a.telegram), worker: () => null, fetchFn: tg, autoKick: false, onEntrySent: (x) => a.chart.entrySent(x), entryPhoto: (id, r) => a.chart.photoFor(id, r.chartStyle) })
    a.chart.onImageReady = () => void kicks++
    const ping = async (body: Record<string, unknown>) => {
      const res = await fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ tid: '123@Broker', login: '123', server: 'Broker', ...body }) })
      return (await res.json()) as { bars_req?: { id: number }[] }
    }
    a.ingestFromWorker({ wid: 1, age: 0, raw: RAW })
    const sid = a.store.recentSignals(1)[0]?.id as number
    push.enqueue(sid)
    await push.tick()
    expect(calls).toHaveLength(0)
    const r1 = await ping({ acks: [] })
    const now = Math.floor(Date.now() / 1000)
    await ping({ bars: { id: r1.bars_req?.[0]?.id, tf_min: 1, items: m1Bars(now, 270), meta: { off: 0, bnow: now, gmt: now, tick: now, sync: true } } })
    await vi.waitFor(() => expect(kicks).toBeGreaterThan(0), { timeout: 8000 })
    a.store.db.prepare('UPDATE tg_outbox SET next_at = 0').run()
    await push.tick()
    expect(calls.map((c) => c.method)).toEqual(['sendPhoto'])
    expect(String(calls[0]?.params.caption)).toContain('Entry: <code>4094.540</code>')
    expect(a.chart.statusFor([sid])[0]).toMatchObject({ state: 'sent', candles: 1, error: 'with_entry' })
    await a.chart.tick()
    expect(calls.map((c) => c.method)).toEqual(['sendPhoto'])
  })
})

describe('send-options: giao diện', () => {
  const windows: { close: () => void }[] = []
  let app: App | null = null
  let dir = ''
  afterEach(async () => {
    await closePages(windows)
    app?.close()
    app = null
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('danh sách emoji của giao diện bản cài và Worker khớp src/shared/send-options.ts; mã String.raw sạch; trang nạp send-opts.js', () => {
    const js = readFileSync('ui/send-opts.js', 'utf8')
    const m = /const EMOJIS=(\[[^\]]*\]);/.exec(js)
    expect(JSON.parse((m?.[1] ?? '[]').replace(/'/g, '"'))).toEqual([...TG_REACTION_EMOJIS])
    const w = /var SO_META = (\{.*\})\n/.exec(SEND_OPTS_JS)
    expect(JSON.parse(w?.[1] ?? '{}').emojis).toEqual([...TG_REACTION_EMOJIS])
    const raw = SEND_OPTS_JS.slice(SEND_OPTS_JS.indexOf('\n') + 1)
    expect(raw).not.toContain('`')
    expect(raw).not.toContain('${')
    expect(readFileSync('ui/index.html', 'utf8')).toContain('<script src="/send-opts.js"></script>')
    expect(readFileSync('worker/src/ui-telegram.ts', 'utf8')).toContain("sendOptsBlock('tg', c)")
    expect(readFileSync('worker/src/ui-zalo.ts', 'utf8')).toContain("sendOptsBlock('zl', g)")
  })

  it('bản cài: chọn "Gửi chung với tin Entry", bật emoji, bỏ 1 emoji → lưu đúng; nhóm Zalo chỉ có kiểu gửi ảnh, có chữ Beta', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-sendopts-'))
    const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
    const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: quiet, apply: async () => ({ ok: true, error: '' }) })
    const tgc = fakeTelegram(() => me)
    app = createApp(cfg, { setup: ctl, telegramFetch: tgc.fetchFn })
    const a = app
    await new Promise<void>((r) => a.server.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`
    const bot = a.telegram.createBot({ name: 'Bot', token: TOKEN })
    const c = a.telegram.createChat({ name: 'Nhóm', chat_id: '-1001', bot: bot.ok ? bot.id : null, chart: true })
    const cid = String(c.ok ? c.id : '')
    const zb = a.telegram.zalo.createBot({ name: 'Bot Zalo', token: ZTOKEN })
    const zg = a.telegram.zalo.createGroup({ name: 'Nhóm Zalo', chat_id: ZGROUP, bot: zb.ok ? zb.id : null })
    const gid = String(zg.ok ? zg.id : '')
    const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/#setup`, pretendToBeVisual: true })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean }
    trackPage(w)
    windows.push(w)
    w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
    w.confirm = () => true
    for (const f of ['fx.js', 'app.js', 'setup.js', 'send-opts.js', 'telegram.js', 'zalo.js']) w.eval(readFileSync(`ui/${f}`, 'utf8'))
    const doc = dom.window.document
    const until = async (cond: () => boolean) => {
      for (let i = 0; i < 250 && !cond(); i++) await new Promise((r) => setTimeout(r, 20))
      expect(cond()).toBe(true)
    }
    // Chờ lần lưu trước xong hẳn (trang chỉ chạy một yêu cầu một lúc).
    const idle = async () => {
      await until(() => !(doc.getElementById('tgMsg')?.textContent ?? '').includes('Đang xử lý') && !(doc.getElementById('zlMsg')?.textContent ?? '').includes('Đang xử lý'))
      await new Promise((r) => setTimeout(r, 50))
    }
    const box = () => doc.querySelector(`[data-send-opts="${cid}"]`)
    await until(() => box() !== null)
    expect(box()?.textContent).toContain('Beta')
    expect(box()?.textContent).toContain('Gửi riêng (sau tin Entry)')
    const r = box()?.querySelector('input[data-send-mode="with_entry"]') as HTMLInputElement
    r.checked = true
    r.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    await until(() => a.telegram.doc().chats[0]?.chart_send_mode === 'with_entry')
    await until(() => (box()?.querySelector('input[data-send-mode="with_entry"]') as HTMLInputElement | null)?.checked === true)
    await idle()
    const sw = box()?.querySelector('input[data-k="auto_react_enabled"]') as HTMLInputElement
    sw.checked = true
    sw.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    await until(() => a.telegram.doc().chats[0]?.auto_react_enabled === true)
    await until(() => (box()?.textContent ?? '').includes('Đang thả ngẫu nhiên'))
    await idle()
    ;(box()?.querySelector('button[data-emoji="👍"]') as HTMLButtonElement).click()
    await until(() => JSON.stringify(a.telegram.doc().chats[0]?.auto_react_emojis) === JSON.stringify(['🔥', '💯', '🏆', '⚡', '👏']))
    await idle()
    // Nhóm Zalo: có kiểu gửi ảnh, không có công tắc emoji.
    const zbox = () => doc.querySelector(`[data-send-opts="${gid}"]`)
    await until(() => zbox() !== null)
    expect(zbox()?.querySelector('input[data-k="auto_react_enabled"]')).toBeNull()
    expect(zbox()?.textContent).toContain('Zalo chưa cho bot thả emoji')
    const zr = zbox()?.querySelector('input[data-send-mode="with_entry"]') as HTMLInputElement
    zr.checked = true
    zr.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    await until(() => a.telegram.zalo.view().groups[0]?.chart_send_mode === 'with_entry')
  })
})

describe('send-options: trang Worker (trang thật)', () => {
  const windows: { close: () => void }[] = []
  afterEach(async () => {
    await closePages(windows)
  })

  it('tab Telegram: chọn gửi chung, bật emoji, thêm emoji → lưu vào D1; tab Zalo: chỉ có kiểu gửi ảnh', async () => {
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
    await send('POST', '/api/tg/vps-a/chats', { name: 'Kênh VIP', chat_id: '-1001234567890', bot: b.id, chart: true })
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
    const opts = (t: string) => sendOptsOfJson((env.DB.raw.prepare(`SELECT send_opts_json FROM ${t}`).get() as { send_opts_json: string | null }).send_opts_json)
    await until(() => doc.querySelector('button[data-act="tab"][data-v="tg"]') !== null, 'tab Telegram')
    ;(doc.querySelector('button[data-act="tab"][data-v="tg"]') as HTMLElement).click()
    await until(() => doc.querySelector('[data-send-opts^="tg:"]') !== null, 'khối gửi ảnh & emoji')
    const box = () => doc.querySelector('[data-send-opts^="tg:"]') as HTMLElement
    expect(box().textContent).toContain('Beta')
    const r = box().querySelector('input[data-change="soMode"][value="with_entry"]') as HTMLInputElement
    r.checked = true
    r.dispatchEvent(new w.Event('change', { bubbles: true }))
    await until(() => opts('tg_chats')?.chart_send_mode === 'with_entry', 'lưu kiểu gửi ảnh')
    await until(() => (box().querySelector('input[data-change="soReact"]') as HTMLInputElement | null) !== null, 'công tắc emoji')
    const sw = box().querySelector('input[data-change="soReact"]') as HTMLInputElement
    sw.checked = true
    sw.dispatchEvent(new w.Event('change', { bubbles: true }))
    await until(() => opts('tg_chats')?.auto_react_enabled === true, 'bật emoji')
    await until(() => box().querySelector('button[data-act="soEmoji"][data-emoji="🎉"]') !== null, 'nút emoji')
    ;(box().querySelector('button[data-act="soEmoji"][data-emoji="🎉"]') as HTMLElement).click()
    await until(() => JSON.stringify(opts('tg_chats')?.auto_react_emojis) === JSON.stringify([...DEFAULT_REACT_EMOJIS, '🎉']), 'thêm 🎉')

    ;(doc.querySelector('button[data-act="tab"][data-v="zl"]') as HTMLElement).click()
    await until(() => doc.querySelector('[data-send-opts^="zl:"]') !== null, 'khối Zalo')
    const zbox = doc.querySelector('[data-send-opts^="zl:"]') as HTMLElement
    expect(zbox.querySelector('input[data-change="soReact"]')).toBeNull()
    expect(zbox.textContent).toContain('Zalo chưa cho bot thả emoji')
    const zr = zbox.querySelector('input[data-change="soMode"][value="with_entry"]') as HTMLInputElement
    zr.checked = true
    zr.dispatchEvent(new w.Event('change', { bubbles: true }))
    await until(() => opts('zl_groups')?.chart_send_mode === 'with_entry', 'lưu kiểu gửi ảnh Zalo')
  })
})
