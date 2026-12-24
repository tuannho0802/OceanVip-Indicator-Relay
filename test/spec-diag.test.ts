import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { LogControl, LogRing, createLogger } from '../src/server/log'
import { TelegramPush } from '../src/server/telegram-push'
import { closePage, trackPage } from './dom'
import { EA_KEY, SYNC_KEY, WEBHOOK_KEY, baseCfg } from './helpers'

/**
 * Spec: gói chẩn đoán của bản cài (/api/diag) — thứ người dùng gửi khi báo lỗi. Phải đủ để tìm lỗi, chỉ người ngồi trên VPS lấy được,
 * và KHÔNG BAO GIỜ chứa khóa (EA key, webhook key, sync key, token bot).
 */
const TOKEN = '987654321:AAFakeTokenFakeTokenFakeTokenFake12'
const BUY = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M15 | Entry: 4100.000 | SL: 4092.000 | TP1 40%: 4106.400 | TP2 80%: 4112.800 | TP3 100%: 4116.000'
const SELL = 'OCEAN VIP by Duong | SELL ENTRY | XAUUSD | M5 | Entry: 4118.000 | SL: 4125.970 | TP1 40%: 4111.624 | TP2 80%: 4105.248 | TP3 100%: 4102.060'

let app: App
let base = ''
let now = 3_000_000
let ring: LogRing
let control: LogControl
let workerStatusThrows = false

const H = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
const hook = (body: string) => fetch(`${base}/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body })
const diag = async (headers: Record<string, string> = {}) => {
  const r = await fetch(`${base}/api/diag`, { headers })
  return { status: r.status, text: await r.text() }
}

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  now = 3_000_000
  workerStatusThrows = false
  ring = new LogRing()
  control = new LogControl('info')
  const log = createLogger('info', null, 'server', { ring, control })
  app = createApp(baseCfg({ syncKey: SYNC_KEY, workerUrl: 'https://worker.example', serverId: 'vps-1', accounts: ['900001'] }), {
    clock: () => now,
    log,
    workerStatus: () => {
      if (workerStatusThrows) throw new Error('hỏng giữa chừng')
      return { lastPollOk: now - 12, lastError: '', pulled: 3 }
    },
    diag: { ring, control, live: { telegram_push: () => ({ sent: 5, last_error: `gửi lỗi bot${TOKEN}` }), broken: () => { throw new Error('phần này hỏng') } } },
  })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
})
afterEach(() => {
  app.close()
  vi.restoreAllMocks()
})

describe('/api/diag', () => {
  it('đủ thông tin để tìm lỗi: tín hiệu (kể cả khuôn lạ kèm lý do), hàng đợi Telegram/Zalo, terminal, log gần đây, phần đang chạy', async () => {
    new TelegramPush({ db: app.store.db, log: { debug() {}, info() {}, warn() {}, error() {} }, resolver: { routes: () => [], migrate() {} }, worker: () => null })
    expect((await hook(BUY)).status).toBe(200)
    expect((await hook(`"${SELL}"`)).status).toBe(200)
    expect((await hook('xin chào, đây không phải tín hiệu | a | b')).status).toBe(200)
    const db = app.store.db
    db.prepare("INSERT INTO tg_outbox (signal_id, chat, grp, kind, state, tries, error, created, updated) VALUES (1, '-1001234567890', 'g1', 'entry', 'failed', 3, ?, ?, ?)").run(`HTTP 401 https://api.telegram.org/bot${TOKEN}/sendMessage`, now, now)
    db.prepare("INSERT INTO tg_outbox (signal_id, chat, grp, kind, state, tries, created, updated) VALUES (1, 'zl:abc123456', 'z1', 'entry', 'sent', 1, ?, ?)").run(now, now)
    db.prepare("INSERT INTO terminals (tid, first_seen, last_seen, login, ea_ver) VALUES ('900001@Demo', ?, ?, '900001', '0.10.0')").run(now - 100, now - 5)

    const r = await diag()
    expect(r.status).toBe(200)
    const d = JSON.parse(r.text)
    expect(d.app.version).toBeTruthy()
    expect(d.config).toMatchObject({ ea_key: { set: true, length: EA_KEY.length }, sync_key: { set: true }, worker_host: 'worker.example', server_id: 'vps-1', accounts: ['…001'] })
    expect(d.signals.last24h).toEqual({ entry: 2, unknown: 1 })
    expect(d.signals.unknown_recent[0].reason).toBe('ít trường hơn khuôn đã biết')
    expect(d.telegram_zalo.last24h).toEqual({ telegram: { failed: 1 }, zalo: { sent: 1 } })
    expect(d.telegram_zalo.problems[0]).toMatchObject({ signal: 1, state: 'failed', tries: 3, chat: '-…890' })
    expect(d.ea.terminals[0]).toMatchObject({ tid: '…001@Demo', ea_ver: '0.10.0', last_seen_ago_sec: 5 })
    expect(d.live.worker).toMatchObject({ last_poll_ago_sec: 12, pulled: 3 })
    expect(d.live.telegram_push.sent).toBe(5)
    expect(d.live.broken).toEqual({ error: 'phần này hỏng' })
    expect(d.chart).toMatchObject({ last24h: {}, pending: 0, problems: [] })
    expect(d.live.telegram_push.last_error).toBe('gửi lỗi bot987654321:***')
    expect(d.logs.counts.warn).toBeGreaterThanOrEqual(1)
    expect(d.logs.recent_problems.some((l: { msg: string }) => l.msg.includes('không đọc được body'))).toBe(true)
  })

  it('KHÔNG chứa khóa nào: EA key, webhook key, sync key, token bot (kể cả trong lỗi đã lưu và trong log)', async () => {
    new TelegramPush({ db: app.store.db, log: { debug() {}, info() {}, warn() {}, error() {} }, resolver: { routes: () => [], migrate() {} }, worker: () => null })
    app.store.db.prepare("INSERT INTO tg_outbox (signal_id, chat, grp, kind, state, tries, error, created, updated) VALUES (9, '-100777', 'g', 'entry', 'failed', 1, ?, ?, ?)").run(`bot${TOKEN}`, now, now)
    await hook(`${BUY}?key=${WEBHOOK_KEY}`)
    await fetch(`${base}/webhook?key=wrong-key-000000000000`, { method: 'POST', body: BUY })
    const { text } = await diag()
    for (const secret of [EA_KEY, WEBHOOK_KEY, SYNC_KEY, TOKEN, TOKEN.split(':')[1] as string]) expect(text).not.toContain(secret)
  })

  it('chỉ từ chính VPS: qua tunnel / proxy là 403', async () => {
    expect((await diag({ 'cf-connecting-ip': '1.2.3.4' })).status).toBe(403)
    expect((await diag({ 'x-forwarded-for': '1.2.3.4' })).status).toBe(403)
    expect((await fetch(`${base}/api/diag/debug`, { method: 'POST', headers: { ...H, 'cf-connecting-ip': '1.2.3.4' }, body: '{"minutes":5}' })).status).toBe(403)
  })

  it('?download=1: tải về thành tệp ocean-diag-<máy>-<giờ>.json', async () => {
    const r = await fetch(`${base}/api/diag?download=1`)
    expect(r.headers.get('content-disposition')).toMatch(/^attachment; filename="ocean-diag-vps-1-\d{8}-\d{6}\.json"$/)
    expect(JSON.parse(await r.text()).diag).toBe(1)
  })

  it('bật log chi tiết N phút: phải POST + x-ocean-setup + JSON, số phút 0..240; gói chẩn đoán ghi tới khi nào', async () => {
    expect((await fetch(`${base}/api/diag/debug`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"minutes":30}' })).status).toBe(400)
    expect((await fetch(`${base}/api/diag/debug`, { method: 'POST', headers: H, body: '{"minutes":999}' })).status).toBe(400)
    expect((await fetch(`${base}/api/diag/debug`, { method: 'POST', headers: H, body: 'abc' })).status).toBe(400)
    expect((await fetch(`${base}/api/diag/debug`)).status).toBe(405)
    const on = (await (await fetch(`${base}/api/diag/debug`, { method: 'POST', headers: H, body: '{"minutes":30}' })).json()) as { level: string; debugUntil: string }
    expect(on.level).toBe('debug')
    expect(JSON.parse((await diag()).text).config.debug_until).toBe(on.debugUntil)
    const off = (await (await fetch(`${base}/api/diag/debug`, { method: 'POST', headers: H, body: '{"minutes":0}' })).json()) as { level: string; debugUntil: null }
    expect(off).toMatchObject({ level: 'info', debugUntil: null })
  })

  it('lỗi nội bộ: trả 500 kèm mã ref, và đúng mã đó nằm trong log (kèm stack) để tìm', async () => {
    workerStatusThrows = true
    const r = await fetch(`${base}/api/info`)
    expect(r.status).toBe(500)
    const { ref } = (await r.json()) as { ref: string }
    expect(ref).toMatch(/^[a-z0-9]{4,8}$/)
    const line = ring.list('error').find((l) => l.msg.includes(`[ref ${ref}]`))
    expect(line?.msg).toContain('hỏng giữa chừng')
    expect(line?.msg).toContain('/api/info')
  })
})

describe('/api/state chịu được dữ liệu hỏng', () => {
  it('một terminal có positions/orders JSON hỏng (DB hỏng một phần) không làm hỏng cả trang xem', async () => {
    app.store.db.prepare("INSERT INTO terminals (tid, first_seen, last_seen, login, positions, orders) VALUES ('900001@Demo', ?, ?, '900001', '{hỏng', '[1,')").run(now, now)
    const r = await fetch(`${base}/api/state`)
    expect(r.status).toBe(200)
    const s = (await r.json()) as { terminals: { positions: unknown; orders: unknown }[] }
    expect(s.terminals[0]).toMatchObject({ positions: [], orders: [] })
  })
})

describe('giao diện: mục Chẩn đoán ở trang Cài đặt', () => {
  it('hiện tóm tắt, cảnh báo/lỗi gần đây; nút Bật log chi tiết gọi /api/diag/debug', async () => {
    await hook('không phải tín hiệu')
    const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/#setup`, pretendToBeVisual: true })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void }
    trackPage(w)
    w.fetch = ((p: string, o: RequestInit = {}) => fetch(`${base}${p}`, o)) as typeof fetch
    const doc = dom.window.document
    ;(doc.getElementById('setupView') as HTMLElement).hidden = false
    w.eval(readFileSync('ui/diag.js', 'utf8'))
    const until = async (f: () => boolean) => {
      for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 25))
      expect(f()).toBe(true)
    }
    await until(() => (doc.getElementById('diagStatus')?.textContent ?? '').includes('khuôn lạ'))
    expect(doc.getElementById('diagCard')?.hidden).toBe(false)
    expect(doc.getElementById('diagLog')?.textContent).toContain('không đọc được body')
    expect((doc.getElementById('diagDownload') as HTMLAnchorElement).getAttribute('href')).toBe('/api/diag?download=1')
    ;(doc.getElementById('diagDebug') as HTMLButtonElement).click()
    await until(() => control.level() === 'debug')
    await until(() => (doc.getElementById('diagDebug')?.textContent ?? '').includes('Tắt log chi tiết'))
    await closePage(w)
  })
})
