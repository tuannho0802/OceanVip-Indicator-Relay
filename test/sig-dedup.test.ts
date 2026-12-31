import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { normalizeSettings } from '../src/server/settings'
import { SetupController } from '../src/server/setup'
import { TelegramPush } from '../src/server/telegram-push'
import { parseAlert } from '../src/shared/parse'
import { DEDUP_DEFAULT, TG_DUP, dedupOf, dupOfNote, findDup, normalizeDedup, sameEntry } from '../src/shared/sig-dedup'
import { TG_API, type TgRoute } from '../src/shared/telegram-push'
import { normalizeVsEdit, sanitizeVsPart } from '../src/shared/vps-settings'
import { type Env, handle } from '../worker/src/handler'
import { type TgResolver, cronTelegram, fastFailover } from '../worker/src/telegram-push'
import { writeVsPart } from '../worker/src/telegram'
import { closePages, trackPage } from './dom'
import { EA_KEY, SYNC_KEY, WEBHOOK_KEY, baseCfg, fakeD1, readSource } from './helpers'

/**
 * Lọc tín hiệu trùng giá giữa các indicator (0.2.3, src/shared/sig-dedup.ts): tín hiệu vào lệnh ĐẾN SAU trùng symbol + hướng + Entry
 * (lệch ≤ tol) trong `min` phút với một tín hiệu đã giữ thì bị hủy ở cả hai đường (EA của VPS, Telegram của VPS và Worker dự phòng).
 * Telegram là bản giả: KHÔNG gọi mạng thật.
 */
const A = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220'
// Indicator khác, khung khác, cùng giá Entry (SL/TP khác): là "trùng giá".
const B = 'GOLD SNIPER | BUY ENTRY | OANDA:XAUUSD | M5 | Entry: 4094.54 | SL: 4089.000 | TP1 40%: 4098.000 | TP2 80%: 4101.000 | TP3 100%: 4104.000'
const B_TP1 = 'GOLD SNIPER | BUY | TP1 HIT | XAUUSD | M5 | Entry: 4094.54 | SL: 4094.54 | TP: 4098.000'
const A_TP1 = 'OCEAN VIP by Duong | BUY | TP1 HIT | XAUUSD | M3 | Entry: 4094.540 | SL: 4094.540 | TP: 4099.212'
const near = (entry: string) => B.replace('Entry: 4094.54', `Entry: ${entry}`)
const quiet = { debug() {}, info() {}, warn() {}, error() {} }
const SELL = 'GOLD SNIPER | SELL ENTRY | XAUUSD | M5 | Entry: 4094.540 | SL: 4100.000 | TP1 40%: 4090.000 | TP2 80%: 4088.000 | TP3 100%: 4086.000'

describe('luật trùng giá (src/shared/sig-dedup.ts)', () => {
  const cfg = { on: true, tol: 0, min: 15 }
  const cand = { id: 1, at: 1000, symbol: 'XAUUSD', side: 'buy', entry: 4094.54, tf: 'M3' }
  it('cùng symbol + hướng + Entry trong cửa sổ: trùng; khác hướng / khác symbol / quá giờ / lệch quá ngưỡng: không', () => {
    expect(findDup({ at: 1060, symbol: 'XAUUSD', side: 'buy', entry: 4094.54 }, [cand], cfg)?.id).toBe(1)
    expect(findDup({ at: 1060, symbol: 'xauusd', side: 'buy', entry: 4094.540000000001 }, [cand], cfg)?.id).toBe(1)
    expect(findDup({ at: 1060, symbol: 'XAUUSD', side: 'sell', entry: 4094.54 }, [cand], cfg)).toBeNull()
    expect(findDup({ at: 1060, symbol: 'EURUSD', side: 'buy', entry: 4094.54 }, [cand], cfg)).toBeNull()
    expect(findDup({ at: 1000 + 15 * 60 + 1, symbol: 'XAUUSD', side: 'buy', entry: 4094.54 }, [cand], cfg)).toBeNull()
    expect(findDup({ at: 1060, symbol: 'XAUUSD', side: 'buy', entry: 4094.6 }, [cand], cfg)).toBeNull()
    expect(findDup({ at: 1060, symbol: 'XAUUSD', side: 'buy', entry: 4094.6 }, [cand], { ...cfg, tol: 0.1 })?.id).toBe(1)
    expect(findDup({ at: 1060, symbol: 'XAUUSD', side: 'buy', entry: 4094.54 }, [cand], { ...cfg, on: false })).toBeNull()
    // Nhiều tín hiệu được giữ: lấy cái đến sớm nhất.
    expect(findDup({ at: 1060, symbol: 'XAUUSD', side: 'buy', entry: 4094.54 }, [{ ...cand, id: 5, at: 1030 }, cand], cfg)?.id).toBe(1)
    expect(sameEntry(1.1, 1.1000000000001, 0)).toBe(true)
    expect(sameEntry(Number.NaN, 1, 1)).toBe(false)
  })
  it('cài đặt: mặc định bật, lệch 0, 15 phút; kiểm ô nhập (chuỗi như trang Cài đặt); null = về mặc định', () => {
    expect(dedupOf(undefined)).toEqual(DEDUP_DEFAULT)
    expect(dedupOf({ dedupOn: false, dedupTol: 0.5, dedupMin: 30 })).toEqual({ on: false, tol: 0.5, min: 30 })
    expect(dedupOf({ dedupTol: -1, dedupMin: 0 })).toEqual(DEDUP_DEFAULT)
    expect(normalizeDedup({ dedupTol: '0,5', dedupMin: '20', dedupOn: false })).toEqual({ ok: true, value: { dedupTol: 0.5, dedupMin: 20, dedupOn: false }, remove: [] })
    expect(normalizeDedup({ dedupTol: null, dedupMin: '', dedupOn: null })).toEqual({ ok: true, value: {}, remove: ['dedupOn', 'dedupTol', 'dedupMin'] })
    for (const bad of [{ dedupTol: 'abc' }, { dedupTol: -1 }, { dedupMin: '0' }, { dedupMin: 1441 }, { dedupMin: 1.5 }, { dedupOn: 'yes' }]) {
      const r = normalizeDedup(bad)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toMatch(/[ộàá]/)
    }
    // Đi chung luật kiểm của trang Cài đặt VPS, trang Worker và bản đồng bộ.
    expect(normalizeSettings({ dedupMin: '30' })).toMatchObject({ ok: true, value: { dedupMin: 30 } })
    expect(normalizeVsEdit({ dedupTol: '0.3' })).toMatchObject({ ok: true, value: { dedupTol: 0.3 } })
    expect(sanitizeVsPart({ v: { dedupOn: false, dedupTol: 'x' }, at: { dedupOn: 5, dedupTol: 5 }, eff: { accounts: [], dedup: { on: true, tol: 0.2, min: 10 } } })).toMatchObject({ v: { dedupOn: false }, at: { dedupOn: 5 }, eff: { dedup: { on: true, tol: 0.2, min: 10 } } })
    expect(dupOfNote('trùng #12: hủy vì trùng giá')).toBe(12)
    expect(dupOfNote('lý do khác')).toBeNull()
  })
  it('EA không đổi: không tệp EA nào biết đến lọc trùng (việc của Server và Worker)', () => {
    for (const f of ['ea/OceanRelay.mq5', 'ea/OceanRelay.mq4']) expect(readSource(f)).not.toMatch(/sig-dedup|dup_signal|dedupOn/i)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
// Bản cài trên VPS một mình (webhook gọi thẳng): EA chỉ thấy tín hiệu đến trước.

describe('bản cài trên VPS: hủy tín hiệu trùng giá đến sau', () => {
  let app: App
  let base = ''
  let now = 3_000_000
  const post = async (body: string) => (await fetch(`${base}/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body })).json() as Promise<Record<string, unknown>>
  const kinds = () => app.store.db.prepare('SELECT id, kind, note FROM signals ORDER BY id').all() as { id: number; kind: string; note: string | null }[]
  const forEa = () => app.store.pending('t1', 0, 0, 50).map((s) => s.id)
  const start = async (over: Parameters<typeof baseCfg>[0] = {}) => {
    app = createApp(baseCfg(over), { clock: () => now })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  }
  beforeEach(() => {
    now = 3_000_000
  })
  afterEach(() => {
    app?.close()
    app = undefined as unknown as App
  })

  it('indicator khác, khung khác, cùng giá: tín hiệu đến sau lưu với kind dup, không giao EA; tin TP của nó cũng hủy, tin TP của lệnh giữ vẫn giao', async () => {
    await start()
    expect(await post(A)).toMatchObject({ ok: true, kind: 'entry' })
    now += 40
    expect(await post(B)).toMatchObject({ ok: true, kind: 'dup', dup_of: 1 })
    now += 300
    expect(await post(B_TP1)).toMatchObject({ kind: 'dup', dup_of: 1 })
    expect(await post(A_TP1)).toMatchObject({ kind: 'update' })
    expect(kinds().map((x) => x.kind)).toEqual(['entry', 'dup', 'dup', 'update'])
    expect(kinds()[1]?.note).toMatch(/^trùng #1: hủy vì trùng giá với tín hiệu đến trước, lệch 0, sau 40 giây, khung M3$/)
    expect(forEa()).toEqual([1, 4])
    // Giao diện: dòng bị hủy có đủ giá để xem lại, không có lượt giao EA.
    const st = (await (await fetch(`${base}/api/state`)).json()) as { signals: { id: number; kind: string; entry: number; tp1: number | null; note: string; deliveries: unknown[] }[] }
    const b = st.signals.find((s) => s.id === 2)
    expect(b).toMatchObject({ kind: 'dup', entry: 4094.54, tp1: 4098, deliveries: [] })
  })

  it('khác hướng, khác symbol, Entry lệch quá ngưỡng, quá thời gian xét: đều giữ', async () => {
    await start()
    await post(A)
    now += 10
    expect(await post(SELL)).toMatchObject({ kind: 'entry' })
    expect(await post(near('4094.60'))).toMatchObject({ kind: 'entry' })
    now += 16 * 60
    expect(await post(B)).toMatchObject({ kind: 'entry' })
    expect(forEa()).toHaveLength(4)
  })

  it('ngưỡng lệch và thời gian xét chỉnh được; tắt thì giữ cả hai (như bản cũ)', async () => {
    await start({ dedup: { on: true, tol: 0.5, min: 30 } })
    await post(A)
    now += 20 * 60
    expect(await post(near('4094.90'))).toMatchObject({ kind: 'dup', dup_of: 1 })
    app.close()
    app = undefined as unknown as App
    await start({ dedup: { on: false, tol: 0, min: 15 } })
    await post(A)
    expect(await post(B)).toMatchObject({ kind: 'entry' })
  })

  it('tín hiệu đến sau so với tín hiệu đã GIỮ: tín hiệu thứ ba trùng một tín hiệu đã hủy nhưng cách tín hiệu giữ quá lâu thì được giữ', async () => {
    await start()
    await post(A)
    now += 10 * 60
    expect(await post(B)).toMatchObject({ kind: 'dup' })
    now += 10 * 60
    // Cách A 20 phút (> 15), cách B 10 phút: B đã hủy nên không tính.
    expect(await post(B.replace('GOLD SNIPER', 'THIRD'))).toMatchObject({ kind: 'entry' })
  })

  it('TradingView gửi lại cùng alert vẫn theo chống trùng cũ (không lưu dòng mới)', async () => {
    await start()
    await post(A)
    expect(await post(A)).toMatchObject({ duplicate: true, id: 1 })
    expect(kinds()).toHaveLength(1)
  })

  it('trang Cài đặt của VPS: lưu ba ô vào settings.json, áp ngay vào cấu hình đang chạy; sai thì báo lỗi tiếng Việt, không ghi gì', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-dd-'))
    const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
    const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: quiet, apply: async () => null })
    expect(ctl.view()).toMatchObject({ dedup: DEDUP_DEFAULT, defaultDedup: DEDUP_DEFAULT })
    expect(await ctl.save({ dedupOn: false, dedupTol: '0.5', dedupMin: '30' })).toMatchObject({ ok: true, view: { dedup: { on: false, tol: 0.5, min: 30 } } })
    expect(cfg.dedup).toEqual({ on: false, tol: 0.5, min: 30 })
    expect(JSON.parse(readFileSync(path.join(dir, 'settings.json'), 'utf8'))).toMatchObject({ dedupOn: false, dedupTol: 0.5, dedupMin: 30 })
    expect(ctl.sharedSettings()).toMatchObject({ dedupOn: false, dedupTol: 0.5, dedupMin: 30 })
    expect(await ctl.save({ dedupMin: '0' })).toMatchObject({ ok: false, error: expect.stringContaining('phút') })
    // Worker sửa (đồng bộ): áp vào cấu hình đang chạy.
    expect(ctl.applyRemote({ dedupOn: null, dedupTol: null, dedupMin: 5 })).toBe(true)
    expect(cfg.dedup).toEqual({ on: true, tol: 0, min: 5 })
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
// Đường đầy đủ: TradingView → Worker (D1 giả) → VPS (Server thật) → Telegram giả. Mỗi nhóm chỉ nhận tin của tín hiệu đến trước,
// dù VPS gửi (đường chính) hay Worker gửi thay (VPS sập).

const TG_TOKEN = '123456789:AAEhBP0av28d0aDqSaaaaaaaaaaaaaaaaaa'
const TG_CHAT = '-1001111111111'
const WORKER = 'https://worker.test'
const VPS = 'https://vps.test'

describe('Worker + VPS: không bên nào gửi tín hiệu trùng giá đến sau', () => {
  let app: App
  let base = ''
  let now = 2_000_000
  let env: Env & { DB: ReturnType<typeof fakeD1> }
  let pending: Promise<unknown>[] = []
  let vpsUp = true
  let tgSent: { chat: string; text: string }[] = []
  let push: TelegramPush
  const routes: TgRoute[] = [{ group: 'c_aaaaaaaaaaaa', chat: TG_CHAT, thread: null, token: TG_TOKEN, reply: true, symbols: [] }]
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
  const resolver: TgResolver = { routes: async () => routes, migrate: async () => undefined }
  const toVps = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith(TG_API)) return tgFetch(input, init)
    if (!vpsUp) throw new Error('VPS sập')
    return fetch(String(input).replace(VPS, base), init)
  }) as typeof fetch
  const worker = (path: string, init: RequestInit = {}) => handle(new Request(`${WORKER}${path}`, init), env, ctx, { now: () => now, fetchFn: toVps, retryMs: [0], tg: resolver, tgWaitMs: -1 })
  const toWorker = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith(TG_API)) return tgFetch(input, init)
    return worker(String(input).slice(WORKER.length), init)
  }) as typeof fetch
  const hook = (body: string) => worker(`/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body })
  const auth = { authorization: `Bearer ${SYNC_KEY}`, 'content-type': 'application/json' }
  const rows = () => env.DB.raw.prepare('SELECT sid, chat, state, error FROM tg_deliveries ORDER BY sid').all() as { sid: number; chat: string; state: string; error: string | null }[]
  const step = async (alert: string) => {
    await hook(alert)
    await settle()
    await push.tick()
    await push.tick()
    now += 5
  }
  const start = async (vpsDedup = { ...DEDUP_DEFAULT }) => {
    app = createApp(baseCfg({ syncKey: SYNC_KEY, workerUrl: WORKER, dedup: vpsDedup }), { clock: () => now, onSignal: (id) => push?.enqueue(id), onDup: (id) => push?.markDup(id) })
    push = new TelegramPush({ db: app.store.db, log: quiet, resolver: { routes: () => routes, migrate: () => undefined }, worker: () => ({ url: WORKER, key: SYNC_KEY, serverId: '' }), fetchFn: toWorker, clock: () => now, autoKick: false })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    expect((await worker('/api/tunnel', { method: 'POST', headers: auth, body: JSON.stringify({ url: VPS }) })).status).toBe(200)
  }

  beforeEach(() => {
    now = 2_000_000
    vpsUp = true
    pending = []
    tgSent = []
    env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), WEBHOOK_KEY, SYNC_KEY }
  })
  afterEach(() => {
    app?.close()
    app = undefined as unknown as App
  })

  it('VPS online: nhóm nhận đúng một tin vào lệnh và tin TP của lệnh giữ; EA chỉ thấy tín hiệu đến trước; Cron của Worker không gửi bù', async () => {
    await start()
    await step(A)
    await step(B)
    await step(B_TP1)
    await step(A_TP1)
    expect(tgSent).toHaveLength(2)
    expect(tgSent[0]?.text).toContain('4094.540')
    expect(tgSent[1]?.text).toMatch(/TP1/)
    expect(rows()).toMatchObject([
      { sid: 1, state: 'sent' },
      { sid: 2, state: 'skipped', error: TG_DUP },
      { sid: 3, state: 'skipped', error: TG_DUP },
      { sid: 4, state: 'sent' },
    ])
    expect(app.store.pending('t1', 0, 0, 50).map((s) => s.kind)).toEqual(['entry', 'update'])
    now += 300
    expect(await cronTelegram(env, resolver, toVps, now)).toBe(0)
    expect(tgSent).toHaveLength(2)
  })

  it('VPS sập: Worker gửi thay đúng tín hiệu đến trước, bỏ tín hiệu trùng giá đến sau (Worker tự xét theo cài đặt đồng bộ)', async () => {
    await start()
    vpsUp = false
    await hook(A)
    await settle()
    now += 30
    await hook(B)
    await settle()
    now += 20
    expect(await cronTelegram(env, resolver, toVps, now)).toBe(1)
    expect(await fastFailover(env, resolver, toVps, 2, now, 0)).toBe(0)
    expect(tgSent).toHaveLength(1)
    expect(rows()).toMatchObject([
      { sid: 1, state: 'sent' },
      { sid: 2, state: 'skipped', error: TG_DUP },
    ])
  })

  it('Worker tắt lọc trùng nhưng VPS bật: VPS báo Worker bỏ lượt giao, Worker dự phòng không gửi tin đã hủy', async () => {
    await writeVsPart(env, '', { v: { dedupOn: false }, at: { dedupOn: 1 } })
    await start()
    await step(A)
    await step(B)
    expect(rows().find((r) => r.sid === 2)).toMatchObject({ state: 'skipped', error: TG_DUP })
    now += 300
    expect(await cronTelegram(env, resolver, toVps, now)).toBe(0)
    expect(tgSent).toHaveLength(1)
  })

  it('VPS tắt nhưng Worker bật (cài đặt chưa đồng bộ): Worker trả "bỏ" khi VPS xin giữ chỗ, nhóm không nhận tin trùng', async () => {
    await start({ ...DEDUP_DEFAULT, on: false })
    await step(A)
    await step(B)
    expect(tgSent).toHaveLength(1)
    const out = app.store.db.prepare('SELECT signal_id, state, error FROM tg_outbox ORDER BY signal_id').all()
    expect(out).toMatchObject([{ state: 'sent' }, { state: 'skipped', error: TG_DUP }])
  })

  it('tắt lọc trùng ở cả hai nơi: gửi cả hai như bản cũ', async () => {
    await writeVsPart(env, '', { v: { dedupOn: false }, at: { dedupOn: 1 } })
    await start({ ...DEDUP_DEFAULT, on: false })
    await step(A)
    await step(B)
    expect(tgSent).toHaveLength(2)
  })

  it('trang Worker (tab Cài đặt VPS) có ba ô lọc trùng và gửi đúng khóa', () => {
    const ui = readSource('worker/src/ui-parity.ts')
    for (const k of ["name: 'dedupOn'", "name: 'dedupTol'", "name: 'dedupMin'", "'data-form': 'vsDedup'", 'forms.vsDedup']) expect(ui).toContain(k)
    const html = readSource('ui/index.html')
    for (const id of ['fDdOn', 'fDdTol', 'fDdMin']) expect(html).toContain(`id="${id}"`)
    const js = readSource('ui/setup.js')
    for (const k of ['b.dedupOn', 'b.dedupTol', 'b.dedupMin']) expect(js).toContain(k)
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
// Giao diện bản cài (trình duyệt giả jsdom): ô lọc trùng ở mục Nâng cao, nhãn TRÙNG ở danh sách tín hiệu.

describe('giao diện bản cài: lọc tín hiệu trùng giá', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  let dir = ''
  let app: App
  let base = ''
  const windows: { close: () => void }[] = []
  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-ddui-'))
    const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
    const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: quiet, apply: async () => null })
    app = createApp(cfg, { setup: ctl })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  })
  afterEach(async () => {
    await closePages(windows)
    app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const open = async () => {
    const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/`, pretendToBeVisual: true })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean }
    trackPage(w)
    w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
    w.confirm = () => true
    w.eval(readFileSync('ui/app.js', 'utf8'))
    w.eval(readFileSync('ui/setup.js', 'utf8'))
    await sleep(500)
    windows.push(w)
    return dom.window.document
  }

  it('mục Nâng cao: tắt lọc + lệch 0.5 + 30 phút lưu vào settings.json; để trống về mặc định', async () => {
    const doc = await open()
    doc.defaultView?.eval("location.hash='#setup'")
    await sleep(300)
    const on = doc.getElementById('fDdOn') as HTMLInputElement
    const tol = doc.getElementById('fDdTol') as HTMLInputElement
    const min = doc.getElementById('fDdMin') as HTMLInputElement
    expect(on.checked).toBe(true)
    expect(tol.placeholder).toBe('mặc định 0')
    expect(min.placeholder).toBe('mặc định 15')
    on.checked = false
    tol.value = '0.5'
    min.value = '30'
    ;(doc.getElementById('btnSave') as HTMLButtonElement).click()
    await sleep(600)
    expect(JSON.parse(readFileSync(path.join(dir, 'settings.json'), 'utf8'))).toMatchObject({ dedupOn: false, dedupTol: 0.5, dedupMin: 30 })
    expect((doc.getElementById('adv') as HTMLDetailsElement).open).toBe(true)
    on.checked = true
    tol.value = ''
    min.value = ''
    ;(doc.getElementById('btnSave') as HTMLButtonElement).click()
    await sleep(600)
    const saved = JSON.parse(readFileSync(path.join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>
    expect(saved.dedupOn).toBeUndefined()
    expect(saved.dedupTol).toBeUndefined()
    expect(saved.dedupMin).toBeUndefined()
  })

  it('danh sách tín hiệu: tín hiệu bị hủy hiện nhãn TRÙNG và lý do, không ghi "Chưa terminal nào nhận"', async () => {
    const t = Math.floor(Date.now() / 1000)
    app.store.insertSignal(parseAlert(A), A, null, t - 30, 0, undefined, DEDUP_DEFAULT)
    app.store.insertSignal(parseAlert(B), B, null, t - 10, 0, undefined, DEDUP_DEFAULT)
    const doc = await open()
    await sleep(300)
    const cards = [...doc.querySelectorAll('.card.sig')]
    const dup = cards.find((c) => c.classList.contains('dup'))
    expect(dup?.querySelector('.badge')?.textContent).toBe('TRÙNG · BUY ENTRY')
    expect(dup?.textContent).toContain('Đã hủy: trùng #1')
    expect(dup?.textContent).not.toContain('Chưa terminal nào nhận')
  })
})
