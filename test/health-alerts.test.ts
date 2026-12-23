import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Gateway } from '../src/gateway/gateway'
import { type App, createApp } from '../src/server/app'
import { HealthMonitor, termLabel } from '../src/server/health'
import { deriveServerKey } from '../src/shared/connect'
import {
  ALERT_COOLDOWN_SEC,
  type AlertMsg,
  type HealthCfg,
  applyHealthEdit,
  buildAlertText,
  defaultHealthCfg,
  flushAlerts,
  maskLogin,
  sanitizeHealthCfg,
  stepAlert,
} from '../src/shared/health'
import { type TgDoc, mergeTgDocs, sanitizeTgDoc } from '../src/shared/telegram'
import { type Env, handle } from '../worker/src/handler'
import { cronHealth } from '../worker/src/health'
import { EA_KEY, SYNC_KEY, baseCfg, fakeD1 } from './helpers'
import { closePage, trackPage } from './dom'

/** Telegram KHÔNG BAO GIỜ được gọi thật: mọi request tới api.telegram.org đi vào bản giả này. */
const TOKEN = '7123456789:AAEhBP0av28lTtrb3XjVbWPAbzzRgN8Ab3x'
const CHAT = '-1001111111111'
type Beh = 'ok' | 'timeout' | { code: number; retry_after?: number; migrate?: string; description?: string }
function fakeTg() {
  const sent: { chat: string; text: string; quiet: boolean }[] = []
  const calls: { method: string; chat: string }[] = []
  const plan: Beh[] = []
  let id = 500
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    if (u.origin !== 'https://api.telegram.org') throw new Error(`gọi lạ: ${u.href}`)
    const m = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(u.pathname) as RegExpExecArray
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    calls.push({ method: m[2] as string, chat: String(body.chat_id) })
    if (m[2] !== 'sendMessage') return new Response(JSON.stringify({ ok: false, error_code: 400, description: 'không dùng' }), { status: 400 })
    const b = plan.shift() ?? 'ok'
    if (b === 'timeout') throw Object.assign(new Error('t'), { name: 'TimeoutError' })
    if (b !== 'ok')
      return new Response(JSON.stringify({ ok: false, error_code: b.code, description: b.description ?? 'Bad', parameters: { ...(b.retry_after ? { retry_after: b.retry_after } : {}), ...(b.migrate ? { migrate_to_chat_id: Number(b.migrate) } : {}) } }), { status: b.code })
    sent.push({ chat: String(body.chat_id), text: String(body.text), quiet: body.disable_notification === true })
    return new Response(JSON.stringify({ ok: true, result: { message_id: id++, chat: { id: Number(body.chat_id) } } }))
  }) as typeof fetch
  return { fetchFn, sent, calls, plan }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const nullLog = { debug() {}, info() {}, warn() {}, error() {} }

describe('cảnh báo: phần dùng chung', () => {
  it('máy trạng thái: báo khi đủ ngưỡng, báo hồi phục một lần, chập chờn không báo lặp trong 15 phút', () => {
    const t = { downAfter: 30, upAfter: 20 }
    let r = stepAlert(undefined, true, 1000, t)
    expect(r.event).toBeNull()
    r = stepAlert(r.st, true, 1029, t)
    expect(r.event).toBeNull()
    r = stepAlert(r.st, true, 1030, t)
    expect(r.event).toBe('down')
    r = stepAlert(r.st, true, 1100, t)
    expect(r.event).toBeNull() // đã báo, không báo lại
    r = stepAlert(r.st, false, 1110, t)
    expect(r.event).toBeNull() // chưa đủ upAfter
    r = stepAlert(r.st, false, 1130, t)
    expect(r.event).toBe('up')
    // Lại sự cố ngay (tunnel chập chờn): chưa qua cooldown thì im lặng.
    r = stepAlert(r.st, true, 1140, t)
    r = stepAlert(r.st, true, 1200, t)
    expect(r.event).toBeNull()
    // Hết sự cố trước khi qua cooldown: không có tin nào (không cả "hồi phục" vì chưa báo).
    r = stepAlert(r.st, false, 1300, t)
    r = stepAlert(r.st, false, 1400, t)
    expect(r.event).toBeNull()
    // Sự cố kéo dài qua cooldown: báo, và ghi số lần trong 1 giờ.
    r = stepAlert(r.st, true, 1500, t)
    r = stepAlert(r.st, true, 1030 + ALERT_COOLDOWN_SEC, t)
    expect(r.event).toBe('down')
    expect(r.st.downs).toHaveLength(2)
  })

  it('cấu hình: mặc định không có nhóm; sửa sai ngưỡng / nhóm lạ bị từ chối; dữ liệu hỏng thì lấy mặc định', () => {
    const d = defaultHealthCfg()
    expect(d.chats).toEqual([])
    const live = new Set(['c_aaaaaaaaaaaa'])
    expect(applyHealthEdit(d, { vps_min: 1 }, live, 100)).toMatchObject({ ok: false })
    expect(applyHealthEdit(d, { chats: ['c_bbbbbbbbbbbb'] }, live, 100)).toMatchObject({ ok: false })
    expect(applyHealthEdit(d, { algo: 'yes' }, live, 100)).toMatchObject({ ok: false })
    const r = applyHealthEdit(d, { chats: ['c_aaaaaaaaaaaa'], vps_min: '7', algo: false }, live, 100)
    expect(r).toMatchObject({ ok: true, cfg: { chats: ['c_aaaaaaaaaaaa'], vps_min: 7, algo: false, updated: 100 } })
    expect(sanitizeHealthCfg({ updated: 5, chats: ['x', 'c_aaaaaaaaaaaa'], vps_min: 999, term: 'x' })).toMatchObject({ chats: ['c_aaaaaaaaaaaa'], vps_min: 5, term: true })
    expect(sanitizeHealthCfg('x')).toBeNull()
  })

  it('đồng bộ: bản mới hơn thắng; bản cài đời cũ (không có health) không xóa cấu hình đang có', () => {
    const h1: HealthCfg = { ...defaultHealthCfg(), updated: 10, chats: ['c_aaaaaaaaaaaa'] }
    const h2: HealthCfg = { ...h1, updated: 20, vps_min: 9 }
    const doc = (h?: HealthCfg): TgDoc => sanitizeTgDoc({ v: 1, bots: [], chats: [], ...(h ? { health: h } : {}) })
    expect(mergeTgDocs(doc(h1), doc(h2), 30).health?.vps_min).toBe(9)
    expect(mergeTgDocs(doc(h2), doc(h1), 30).health?.vps_min).toBe(9)
    expect(mergeTgDocs(doc(h1), doc(), 30).health).toEqual(h1)
    expect(mergeTgDocs(doc(), doc(), 30).health).toBeUndefined()
  })

  it('nội dung tin: thoát HTML, gộp nhiều sự cố, che số tài khoản', () => {
    const t = buildAlertText('Ocean <VPS>', [{ key: 'a', kind: 'down', text: 'X', flaps: 3 }, { key: 'b', kind: 'up', text: 'Y', flaps: 0 }], 1_800_000_000) as string
    expect(t).toContain('<b>Ocean &lt;VPS&gt;</b>')
    expect(t).toContain('🔴 X <i>(chập chờn: 3 lần trong 1 giờ)</i>')
    expect(t).toContain('🟢 Y')
    expect(maskLogin('12345678')).toBe('…678')
    expect(termLabel({ tid: '12345678@Exness-MT5', login: '12345678', server: 'Exness-MT5' })).toBe('TK …678 (Exness-MT5)')
    expect(termLabel({ tid: 'may-<1>-99887766', login: '99887766', server: 'X' })).toBe('TK …766 (X) [may-&lt;1&gt;-…766]')
  })

  it('gửi: 429 chờ retry_after, hết giờ thì thử lại, lỗi vĩnh viễn thì bỏ nhóm đó, nhóm lên supergroup thì gửi vào chat mới', async () => {
    const tg = fakeTg()
    const targets = new Map([
      ['c_aaaaaaaaaaaa', { id: 'c_aaaaaaaaaaaa', name: 'A', chat_id: CHAT, token: TOKEN }],
      ['c_bbbbbbbbbbbb', { id: 'c_bbbbbbbbbbbb', name: 'B', chat_id: '-1002', token: TOKEN }],
      ['c_cccccccccccc', { id: 'c_cccccccccccc', name: 'C', chat_id: '-1003', token: TOKEN }],
    ])
    const out: AlertMsg[] = [{ id: 'm', text: 'x', quiet: false, chats: ['c_aaaaaaaaaaaa', 'c_bbbbbbbbbbbb', 'c_cccccccccccc'], tries: 0, next_at: 100, created: 100 }]
    tg.plan.push({ code: 429, retry_after: 40 }, { code: 403, description: 'Forbidden: bot was kicked' }, { code: 400, migrate: '-1009' })
    const moved: string[] = []
    const r = await flushAlerts(out, targets, tg.fetchFn, 100, 10, (id, c) => moved.push(`${id}>${c}`))
    expect(r.sent).toBe(1)
    expect(moved).toEqual(['c_cccccccccccc>-1009'])
    expect(tg.sent.map((s) => s.chat)).toEqual(['-1009'])
    expect(r.errors.c_bbbbbbbbbbbb?.error).toContain('tg_403')
    expect(out[0]).toMatchObject({ chats: ['c_aaaaaaaaaaaa'], next_at: 140 })
    expect(await flushAlerts(out, targets, tg.fetchFn, 120, 10)).toMatchObject({ calls: 0 })
    tg.plan.push('timeout')
    await flushAlerts(out, targets, tg.fetchFn, 140, 10)
    expect(out).toHaveLength(1)
    await flushAlerts(out, targets, tg.fetchFn, 200, 10)
    expect(out).toHaveLength(0)
    expect(tg.sent.map((s) => s.chat)).toEqual(['-1009', CHAT])
  })
})

describe('Gateway: chuyển cờ Algo Trading và kết nối sàn của EA lên Server', () => {
  it('algo=0, conn=1 → {algo:false, conn:true}; EA cũ không gửi thì không có', async () => {
    const bodies: Record<string, unknown>[] = []
    const f = (async (_u: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ now: 1, signals: [] }))
    }) as unknown as typeof fetch
    const gw = new Gateway({ port: 0, serverUrl: 'http://127.0.0.1:1', key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 1000 }, f)
    await gw.handlePing('login=123456\nserver=X\nalgo=0\nconn=1\n')
    await gw.handlePing('login=123456\nserver=X\n')
    expect(bodies[0]).toMatchObject({ algo: false, conn: true })
    expect(bodies[1]?.algo).toBeUndefined()
    expect(bodies[1]?.conn).toBeUndefined()
  })
})

describe('bản cài (VPS): theo dõi terminal, Algo Trading, gửi Telegram khi chạy một mình', () => {
  let app: App
  let base = ''
  let now = 1_800_000_000
  let tg = fakeTg()
  const J = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
  const req = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}${path}`, { method, headers: { ...(method === 'GET' ? {} : J), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json()) as Record<string, any> }
  }
  const ping = (tid: string, extra: Record<string, unknown> = {}) =>
    fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ tid, login: tid.split('@')[0], server: 'Broker-Live', ...extra }) }).then((r) => r.text())
  const monitor = () =>
    new HealthMonitor({ db: app.store.db, terminals: () => app.store.terminals(), flags: app.eaFlags, tg: app.telegram, log: nullLog, title: () => 'Ocean Relay · vps-a', standalone: () => true, clock: () => now, fetchFn: tg.fetchFn })

  beforeEach(async () => {
    now = 1_800_000_000
    tg = fakeTg()
    app = createApp(baseCfg(), { clock: () => now, telegramFetch: tg.fetchFn })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  })
  afterEach(() => app.close())

  async function setupGroup(cfg: Record<string, unknown> = {}) {
    const b = (await req('POST', '/api/tg/bots', { name: 'Bot', token: TOKEN })).json.id as string
    const c = (await req('POST', '/api/tg/chats', { name: 'Quản trị', chat_id: CHAT, bot: b, enabled: false })).json.id as string
    const r = await req('PATCH', '/api/tg/health', { chats: [c], ...cfg })
    expect(r.status).toBe(200)
    return c
  }

  it('cấu hình qua trang Cài đặt: chỉ từ chính VPS, kiểm dữ liệu, vào bản đồng bộ; Gửi thử gửi một tin im lặng', async () => {
    expect((await req('GET', '/api/tg/health')).json.health.chats).toEqual([])
    expect((await req('POST', '/api/tg/health/test')).status).toBe(400)
    const c = await setupGroup()
    expect((await req('PATCH', '/api/tg/health', { term_min: 0 })).json.error).toContain('từ 1 đến 120')
    expect((await req('PATCH', '/api/tg/health', { chats: ['c_zzzzzzzzzzzz'] })).status).toBe(400)
    expect((await req('PATCH', '/api/tg/health', { term_min: 4 }, { 'cf-connecting-ip': '8.8.8.8' })).status).toBe(403)
    expect(app.telegram.doc().health).toMatchObject({ chats: [c], term_min: 3 })
    const t = await req('POST', '/api/tg/health/test')
    expect(t.json.results).toEqual([expect.objectContaining({ ok: true, name: 'Quản trị' })])
    expect(tg.sent).toEqual([expect.objectContaining({ chat: CHAT, quiet: true })])
    expect(tg.sent[0]?.text).toContain('Tin thử')
  })

  it('chưa chọn nhóm: không theo dõi, không gọi Telegram', async () => {
    await ping('111111@Broker-Live')
    const m = monitor()
    now += 3600
    await m.tick()
    expect(tg.calls).toHaveLength(0)
  })

  it('terminal mất liên lạc: chờ ân hạn sau khi chạy lại, báo một lần, báo hồi phục (im lặng); chạy lại Server không báo lặp', async () => {
    await setupGroup({ term_min: 3 })
    await ping('111111@Broker-Live', { algo: true, conn: true })
    await ping('222222@Broker-Live', { algo: true, conn: true })
    const m = monitor()
    // Terminal 1 tiếp tục ping, terminal 2 im lặng.
    for (let i = 0; i < 11; i++) {
      now += 15
      await ping('111111@Broker-Live', { algo: true, conn: true })
      await m.tick()
    }
    expect(tg.sent).toHaveLength(0) // chưa đủ 3 phút ân hạn + ngưỡng
    now += 15
    await ping('111111@Broker-Live', { algo: true, conn: true })
    await m.tick()
    expect(tg.sent).toHaveLength(1)
    expect(tg.sent[0]?.text).toContain('🔴 Terminal TK …222 (Broker-Live) mất liên lạc')
    expect(tg.sent[0]?.text).not.toContain('222222')
    expect(tg.sent[0]?.quiet).toBe(false)
    // Chạy lại Server: trạng thái lưu trong DB nên không báo lặp.
    const m2 = monitor()
    now += 300
    await ping('111111@Broker-Live', { algo: true, conn: true })
    await m2.tick()
    expect(tg.sent).toHaveLength(1)
    // Terminal 2 quay lại.
    await ping('222222@Broker-Live', { algo: true, conn: true })
    now += 15
    await ping('222222@Broker-Live', { algo: true, conn: true })
    await ping('111111@Broker-Live', { algo: true, conn: true })
    await m2.tick()
    expect(tg.sent).toHaveLength(1) // tốt liên tục ≥ 10 giây mới báo hồi phục
    now += 15
    await ping('222222@Broker-Live', { algo: true, conn: true })
    await m2.tick()
    expect(tg.sent).toHaveLength(2)
    expect(tg.sent[1]).toMatchObject({ quiet: true })
    expect(tg.sent[1]?.text).toContain('🟢 Terminal TK …222 (Broker-Live) đã liên lạc lại.')
    expect(m2.status().active).toEqual([])
  })

  it('Algo Trading tắt quá 30 giây thì báo; tắt bật nhanh thì không; EA cũ không báo cờ thì không đoán', async () => {
    await setupGroup({ term: false })
    const m = monitor()
    await ping('111111@Broker-Live', { algo: false, conn: true })
    await ping('333333@Broker-Live') // EA đời cũ
    await m.tick()
    now += 15
    await ping('111111@Broker-Live', { algo: true, conn: true }) // bật lại ngay
    await ping('333333@Broker-Live')
    await m.tick()
    now += 15
    await ping('111111@Broker-Live', { algo: false, conn: true })
    await m.tick()
    now += 20
    await ping('111111@Broker-Live', { algo: false, conn: true })
    await m.tick()
    expect(tg.sent).toHaveLength(0)
    now += 15
    await ping('111111@Broker-Live', { algo: false, conn: true })
    await m.tick()
    expect(tg.sent).toHaveLength(1)
    expect(tg.sent[0]?.text).toContain('Algo Trading đang TẮT ở terminal TK …111')
    expect(tg.sent[0]?.text).not.toContain('…333')
  })

  it('VPS chạy một mình: tin tín hiệu ứ quá ngưỡng thì báo, hết ứ thì báo hồi phục sau 10 phút', async () => {
    await setupGroup({ term: false, algo: false, tg_min: 2 })
    app.store.db.exec(`CREATE TABLE IF NOT EXISTS tg_outbox (signal_id INTEGER, chat TEXT, grp TEXT, wid INTEGER, kind TEXT, pkey TEXT, pbase TEXT, state TEXT, tries INTEGER, next_at INTEGER,
      message_id INTEGER, sent_chat TEXT, error TEXT, report TEXT, created INTEGER, updated INTEGER, PRIMARY KEY (signal_id, chat))`)
    app.store.db.prepare("INSERT INTO tg_outbox VALUES (1, '-1005', 'c_x', NULL, 'entry', NULL, NULL, 'pending', 3, 0, NULL, NULL, 'tg_429', NULL, ?, ?)").run(now - 200, now)
    const m = monitor()
    await m.tick()
    expect(tg.sent).toHaveLength(1)
    expect(tg.sent[0]?.text).toContain('1 tin tín hiệu chờ gửi quá')
    app.store.db.exec("UPDATE tg_outbox SET state = 'sent'")
    now += 60
    await m.tick()
    now += 600
    await m.tick()
    expect(tg.sent).toHaveLength(2)
    expect(tg.sent[1]?.text).toContain('đã bình thường lại')
  })

  it('cảnh báo không gửi được (bot bị đuổi khỏi nhóm): ghi lỗi để trang Cài đặt hiện, không thử lại mãi', async () => {
    await setupGroup({ term: false })
    const m = monitor()
    app.telegram.healthStatus = () => m.status()
    await ping('111111@Broker-Live', { algo: false })
    await m.tick()
    now += 31
    await ping('111111@Broker-Live', { algo: false })
    tg.plan.push({ code: 403, description: 'Forbidden: bot was kicked from the supergroup chat' })
    await m.tick()
    const v = await req('GET', '/api/tg/health')
    expect(Object.values(v.json.status.errors as Record<string, { error: string }>)[0]?.error).toContain('tg_403')
    expect(v.json.status.queued).toBe(0)
  })
})

describe('Worker: VPS mất liên lạc, gửi Telegram lỗi/ứ, cấu hình đồng bộ với VPS', () => {
  const WORKER = 'https://relay.example.workers.dev'
  const VPS_URL = 'https://abc-def.trycloudflare.com'
  let now = 1_800_000_000
  let env: Env & { DB: ReturnType<typeof fakeD1> }
  let tg = fakeTg()
  let probe: 'ok' | 'down' = 'ok'
  let probes = 0
  let pending: Promise<unknown>[] = []
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    if (u.origin === 'https://api.telegram.org') return tg.fetchFn(input, init)
    if (u.pathname === '/api/health') {
      probes++
      if (probe === 'down') return new Response('', { status: 530 })
      return new Response('{"status":"ok"}')
    }
    return new Response('{"ok":true}')
  }) as typeof fetch
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
  const call = (path: string, init: RequestInit = {}) => handle(new Request(`${WORKER}${path}`, init), env, ctx, { now: () => now, fetchFn })
  const send = async (method: string, path: string, body: unknown, cookie: string) => {
    const r = await call(path, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json()) as Record<string, any> }
  }
  let admin = ''
  let chatId = ''

  beforeEach(async () => {
    now = 1_800_000_000
    tg = fakeTg()
    probe = 'ok'
    probes = 0
    pending = []
    env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: 'admin-initial-pass' }
    const lr = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-initial-pass' }) })
    const c = (lr.headers.get('set-cookie') ?? '').split(';')[0] as string
    await send('POST', '/api/password', { current: 'admin-initial-pass', next: 'admin-real-pass-9' }, c)
    admin = c
    env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, ?, ?, ?)').run('vps-a', VPS_URL, now, 1, 'VPS Nam', now)
    const b = (await send('POST', '/api/tg/vps-a/bots', { name: 'Bot', token: TOKEN }, admin)).json.id as string
    chatId = (await send('POST', '/api/tg/vps-a/chats', { name: 'Quản trị', chat_id: CHAT, bot: b }, admin)).json.id as string
    const r = await send('PATCH', '/api/tg/vps-a/health', { chats: [chatId], vps_min: 5 }, admin)
    expect(r.status).toBe(200)
    await Promise.all(pending)
  })

  it('VPS sống (tunnel trả lời) dù lâu không kéo: không báo; tunnel chết + VPS im lặng quá 6 phút: báo một lần; VPS gọi lại: báo hồi phục', async () => {
    now += 600
    await cronHealth(env, fetchFn, now)
    expect(probes).toBe(1)
    expect(tg.sent).toHaveLength(0)
    // VPS sập lúc now (tunnel chết).
    probe = 'down'
    const dead = now
    for (let i = 1; i <= 5; i++) {
      now = dead + i * 60
      await cronHealth(env, fetchFn, now)
    }
    expect(tg.sent).toHaveLength(0) // 5 phút: chưa tới max(5 phút, 360 giây) khi tunnel dò không được
    now = dead + 360
    await cronHealth(env, fetchFn, now)
    expect(tg.sent).toHaveLength(1)
    expect(tg.sent[0]?.text).toContain('<b>Ocean Relay · VPS Nam</b>')
    expect(tg.sent[0]?.text).toContain('VPS mất liên lạc với Worker 6 phút')
    now += 120
    await cronHealth(env, fetchFn, now)
    expect(tg.sent).toHaveLength(1)
    // VPS gọi Worker lại (kéo bù).
    const key = await deriveServerKey(SYNC_KEY, 'vps-a')
    await call('/api/pull', { headers: { authorization: `Bearer ${key}`, 'x-ocean-server': 'vps-a' } })
    now += 60
    await cronHealth(env, fetchFn, now)
    expect(tg.sent).toHaveLength(2)
    expect(tg.sent[1]).toMatchObject({ quiet: true })
    expect(tg.sent[1]?.text).toContain('VPS đã liên lạc lại với Worker.')
  })

  it('không có địa chỉ tunnel: báo theo ngưỡng người dùng đặt; VPS bị Admin khóa: không theo dõi', async () => {
    env.DB.raw.prepare('UPDATE servers SET url = NULL').run()
    now += 5 * 60
    await cronHealth(env, fetchFn, now)
    expect(probes).toBe(0)
    expect(tg.sent).toHaveLength(1)
    expect(tg.sent[0]?.text).toContain('VPS chưa báo địa chỉ tunnel')
    env.DB.raw.prepare('UPDATE servers SET locked = 1').run()
    now += 3600
    await cronHealth(env, fetchFn, now)
    expect(tg.sent).toHaveLength(1)
  })

  it('gửi tín hiệu sang Telegram lỗi: báo tên nhóm và lỗi (không lộ token), tự hết thì báo bình thường lại', async () => {
    env.DB.raw
      .prepare("INSERT INTO tg_deliveries (sid, chat, grp, kind, state, error, created, updated) VALUES (1, '-1009', ?, 'entry', 'failed', 'tg_403: Forbidden bot was kicked', ?, ?)")
      .run(`vps-a:${chatId}`, now, now)
    await cronHealth(env, fetchFn, now)
    expect(tg.sent).toHaveLength(1)
    expect(tg.sent[0]?.text).toContain('nhóm “Quản trị”: 1 tin gửi lỗi (tg_403: Forbidden bot was kicked)')
    expect(tg.sent[0]?.text).not.toContain(TOKEN.split(':')[1])
    now += 1801
    env.DB.raw.prepare('UPDATE servers SET seen = ?').run(now)
    await cronHealth(env, fetchFn, now)
    now += 600
    env.DB.raw.prepare('UPDATE servers SET seen = ?').run(now)
    await cronHealth(env, fetchFn, now)
    expect(tg.sent).toHaveLength(2)
    expect(tg.sent[1]?.text).toContain('Gửi tín hiệu sang Telegram đã bình thường lại.')
  })

  it('cấu hình đi cùng bản đồng bộ: VPS tải về có health; VPS đời cũ gửi bản không có health thì không bị xóa; bỏ hết nhóm thì dọn trạng thái', async () => {
    const key = await deriveServerKey(SYNC_KEY, 'vps-a')
    const h = { authorization: `Bearer ${key}`, 'x-ocean-server': 'vps-a', 'content-type': 'application/json' }
    const g = (await (await call('/api/telegram', { headers: h })).json()) as { rev: number; doc: TgDoc }
    expect(g.doc.health).toMatchObject({ chats: [chatId], vps_min: 5 })
    const old = { ...g.doc }
    delete old.health
    const p = (await (await call('/api/telegram', { method: 'PUT', headers: h, body: JSON.stringify({ base_rev: g.rev, doc: old }) })).json()) as { doc: TgDoc }
    expect(p.doc.health).toMatchObject({ chats: [chatId] })
    // Xem trên trang quản lý.
    const v = await send('GET', '/api/tg/vps-a', undefined, admin)
    expect(v.json.health.cfg.chats).toEqual([chatId])
    // Gửi thử.
    const t = await send('POST', '/api/tg/vps-a/health/test', undefined, admin)
    expect(t.json.results).toEqual([expect.objectContaining({ ok: true })])
    // Bỏ hết nhóm.
    now += 3600
    probe = 'down'
    await cronHealth(env, fetchFn, now)
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM kv WHERE k = 'hstate:vps-a'").get()).toEqual({ n: 1 })
    await send('PATCH', '/api/tg/vps-a/health', { chats: [] }, admin)
    await cronHealth(env, fetchFn, now + 60)
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM kv WHERE k = 'hstate:vps-a'").get()).toEqual({ n: 0 })
  })

  it('ngân sách subrequest mỗi lượt Cron được giữ (nhiều VPS cùng sập)', async () => {
    for (let i = 0; i < 6; i++) {
      const id = `vps-${i}x`
      env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, 1, ?, ?)').run(id, VPS_URL, now, id, now)
      env.DB.raw.prepare('INSERT INTO kv (k, v) VALUES (?, ?)').run(`hcfg:${id}`, JSON.stringify({ ...defaultHealthCfg(), updated: 1, chats: ['c_aaaaaaaaaaaa'] }))
    }
    probe = 'down'
    now += 3600
    const before = tg.calls.length
    await cronHealth(env, fetchFn, now)
    expect(probes).toBeLessThanOrEqual(4)
    expect(tg.calls.length - before).toBeLessThanOrEqual(6)
  })

  it('trang quản lý: chọn nhóm nhận cảnh báo, Lưu, Gửi thử (giao diện thật)', async () => {
    const page = await (await call('/', { headers: { cookie: admin } })).text()
    const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
    const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/` })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; Event: typeof Event }
    trackPage(w)
    w.fetch = (async (u: string, o: RequestInit = {}) => handle(new Request(`${WORKER}${u}`, { ...o, headers: { ...(o.headers as object), origin: WORKER, cookie: admin } }), env, ctx, { now: () => now, fetchFn })) as typeof fetch
    w.eval(script)
    const doc = dom.window.document
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300; i++) {
        if (cond()) return
        await sleep(15)
      }
      throw new Error(`Chờ quá lâu: ${what}\n${doc.body.textContent?.slice(0, 600)}`)
    }
    try {
      await until(() => doc.querySelector('button[data-act="tab"][data-v="tg"]') !== null, 'tab Telegram')
      ;(doc.querySelector('button[data-act="tab"][data-v="tg"]') as HTMLElement).click()
      await until(() => doc.querySelector('form[data-form="hcSave"]') !== null, 'phần cảnh báo')
      const f = doc.querySelector('form[data-form="hcSave"]') as HTMLFormElement
      expect((f.querySelector('input[name="hcChat"]') as HTMLInputElement).checked).toBe(true)
      ;(f.elements.namedItem('hc_algo') as HTMLInputElement).checked = false
      ;(f.elements.namedItem('vps_min') as HTMLInputElement).value = '8'
      f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
      await until(() => JSON.parse((env.DB.raw.prepare("SELECT v FROM kv WHERE k = 'hcfg:vps-a'").get() as { v: string }).v).vps_min === 8, 'đã lưu')
      expect(JSON.parse((env.DB.raw.prepare("SELECT v FROM kv WHERE k = 'hcfg:vps-a'").get() as { v: string }).v)).toMatchObject({ algo: false, chats: [chatId] })
      await until(() => doc.querySelector('button[data-act="hcTest"]') !== null, 'nút gửi thử')
      ;(doc.querySelector('button[data-act="hcTest"]') as HTMLButtonElement).click()
      await until(() => tg.sent.length === 1, 'tin thử')
      expect(doc.getElementById('toast')?.textContent).toContain('Đã gửi tin thử')
    } finally {
      await closePage(w)
    }
  })
})

describe('trang Cài đặt (VPS): phần Cảnh báo hệ thống (giao diện thật)', () => {
  it('chọn nhóm, đổi ngưỡng, Lưu, Gửi thử; nhóm chưa gán bot không chọn được', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { SetupController } = await import('../src/server/setup')
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-hc-'))
    const tg = fakeTg()
    const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
    const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: nullLog, apply: async () => ({ ok: true, error: '' }) })
    const app = createApp(cfg, { setup: ctl, telegramFetch: tg.fetchFn })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const J = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
    const post = (p: string, b: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: J, body: JSON.stringify(b) }).then((r) => r.json() as Promise<Record<string, any>>)
    const bot = (await post('/api/tg/bots', { name: 'Bot', token: TOKEN })).id as string
    const c1 = (await post('/api/tg/chats', { name: 'Quản trị', chat_id: CHAT, bot })).id as string
    await post('/api/tg/chats', { name: 'Chưa có bot', chat_id: '-1002' })
    const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/#setup`, pretendToBeVisual: true })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean }
    trackPage(w)
    w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
    w.confirm = () => true
    const doc = dom.window.document
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 200; i++) {
        if (cond()) return
        await sleep(20)
      }
      throw new Error(`Chờ quá lâu: ${what}\n${doc.getElementById('tgCard')?.textContent?.slice(-800)}`)
    }
    try {
      for (const f of ['app.js', 'setup.js', 'telegram.js', 'health.js']) w.eval(readFileSync(`ui/${f}`, 'utf8'))
      await until(() => doc.querySelectorAll('#tgHealth input[data-chat]').length === 2, 'danh sách nhóm')
      const boxes = [...doc.querySelectorAll('#tgHealth input[data-chat]')] as HTMLInputElement[]
      expect(boxes.find((b) => b.dataset.chat !== c1)?.disabled).toBe(true)
      ;(boxes.find((b) => b.dataset.chat === c1) as HTMLInputElement).checked = true
      ;(doc.querySelector('#tgHealth input[data-min="term_min"]') as HTMLInputElement).value = '4'
      const btn = (t: string) => [...doc.querySelectorAll('#tgHealth button')].find((b) => b.textContent === t) as HTMLButtonElement
      btn('Lưu cảnh báo').click()
      await until(() => (doc.getElementById('hcMsg')?.textContent ?? '').includes('Đã lưu'), 'đã lưu')
      expect(app.telegram.healthCfg()).toMatchObject({ chats: [c1], term_min: 4 })
      await until(() => btn('Gửi thử') !== undefined, 'nút gửi thử')
      btn('Gửi thử').click()
      await until(() => (doc.getElementById('hcMsg')?.textContent ?? '').includes('Đã gửi tin thử tới 1 nhóm'), 'gửi thử')
      expect(tg.sent).toHaveLength(1)
      expect(doc.documentElement.outerHTML).not.toContain(TOKEN.split(':')[1])
    } finally {
      await closePage(w)
      app.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })
})
