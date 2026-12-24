import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Bar, aggregateBars, bareSymbol, cleanBars, tfMinutes } from '../src/shared/chart'
import { mergeTgDocs, sanitizeTgDoc } from '../src/shared/telegram'
import { mergeZlParts } from '../src/shared/zalo'
import { type App, createApp } from '../src/server/app'
import { ChartBars } from '../src/server/chart/bars'
import { decimalsOf, positionChartSvg } from '../src/server/chart/position-chart'
import { svgToPng } from '../src/server/png'
import { TelegramPush } from '../src/server/telegram-push'
import { localTgResolver } from '../src/server/telegram-routes'
import { signBody } from '../src/shared/hmac'
import { EA_KEY, SYNC_KEY, baseCfg, readSource } from './helpers'
import { TOKEN } from './tg-fake'

const quiet = { debug() {}, info() {}, warn() {}, error() {} }
const RAW = 'OCEAN VIP by Duong | BUY ENTRY | OANDA:XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220'

/** Nến M1 giả quanh giá Entry, kết thúc ở phút `end`. */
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

describe('chart-capture: phần dùng chung', () => {
  it('đọc khung thời gian, gộp nến, bỏ tiền tố sàn', () => {
    expect(['M3', '3', 'M15', 'H1', 'H4', '1D', 'D1', 'W1', '240'].map(tfMinutes)).toEqual([3, 3, 15, 60, 240, 1440, 1440, 10080, 240])
    expect(tfMinutes('1M')).toBeNull()
    expect(bareSymbol('OANDA:XAUUSD')).toBe('XAUUSD')
    const m1: Bar[] = [0, 1, 2, 3, 4, 5].map((k) => ({ t: 1800 + k * 60, o: 10 + k, h: 20 + k, l: 5 - k, c: 11 + k }))
    const m3 = aggregateBars(m1, 1, 3)
    expect(m3).toEqual([
      { t: 1800, o: 10, h: 22, l: 3, c: 13 },
      { t: 1980, o: 13, h: 25, l: 0, c: 16 },
    ])
    // Dòng hỏng (cao < đóng, số lạ) bị bỏ; sắp theo giờ, bỏ trùng giờ.
    expect(cleanBars([[120, 1, 2, 0.5, 1.5], [60, 1, 1, 1, 2], [60, 1, 2, 1, 1], ['x'], [180, 1, 2, 0.5, 1]])).toEqual([
      { t: 60, o: 1, h: 2, l: 1, c: 1 },
      { t: 120, o: 1, h: 2, l: 0.5, c: 1.5 },
      { t: 180, o: 1, h: 2, l: 0.5, c: 1 },
    ])
    expect(decimalsOf('4088.700')).toBe(3)
  })

  it('công tắc chart đồng bộ: bản cũ không gửi `chart` thì giữ giá trị bên kia (Telegram và Zalo)', () => {
    const chat = (updated: number, chart?: boolean) => ({ id: 'c_aaaaaaaaaaaa', name: 'G', chat_id: '-1001', bot: null, reply_prev: true, enabled: true, updated, ...(chart === undefined ? {} : { chart }) })
    const mine = sanitizeTgDoc({ v: 1, bots: [], chats: [chat(10, true)] })
    const old = sanitizeTgDoc({ v: 1, bots: [], chats: [chat(20)] })
    expect(mine.chats[0]?.chart).toBe(true)
    expect(old.chats[0]?.chart).toBeUndefined()
    expect(mergeTgDocs(old, mine, 100).chats[0]?.chart).toBe(true)
    expect(mergeTgDocs(sanitizeTgDoc({ v: 1, bots: [], chats: [chat(30, false)] }), mine, 100).chats[0]?.chart).toBe(false)
    const g = (updated: number, chart?: boolean) => ({ id: 'zg_aaaaaaaaaaaa', name: 'Z', chat_id: 'abcdef123456', bot: null, enabled: true, quote_prev: true, card: true, updated, ...(chart === undefined ? {} : { chart }) })
    expect(mergeZlParts({ bots: [], groups: [g(20)] }, { bots: [], groups: [g(10, true)] }, 100)?.groups[0]?.chart).toBe(true)
  })
})

describe('chart-capture: ảnh chart (TradingView Lightweight Charts chạy không cần trình duyệt)', () => {
  const sig = { side: 'buy' as const, symbol: 'OANDA:XAUUSD', tf: 'M3', entry: 4094.54, sl: 4088.7, tp1: 4099.212, tp2: 4103.884, tp3: 4106.22, digits: 3, at: 1_766_543_100 }
  const bars = aggregateBars(cleanBars(m1Bars(sig.at, 270)), 1, 3)

  it('ảnh Long có nến, hộp vị thế, đường Entry/SL/TP1-3 đúng giá, symbol không tiền tố sàn, ghi nguồn TradingView', async () => {
    const svg = positionChartSvg(sig, bars, { tz: 420, brand: 'OCEAN VIP' })
    for (const s of ['4094.540', '4088.700', '4099.212', '4103.884', '4106.220', '>TP3<', '>SL<', '>ENTRY<', 'BUY 4094.540', 'R:R 1:2', 'OCEAN VIP', 'TradingView Lightweight Charts™', '>XAUUSD<'])
      expect(svg, s).toContain(s)
    expect(svg).not.toContain('OANDA')
    // Nến: Lightweight Charts vẽ thân nến bằng màu tăng/giảm.
    expect((svg.match(/#089981|rgb\(8, 153, 129\)/g) ?? []).length).toBeGreaterThan(20)
    const png = await svgToPng(svg)
    expect([...png.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
  })

  it('ảnh Short và ảnh khi chưa có nến (vẫn đủ đường giá + ghi chú)', () => {
    const short = positionChartSvg({ ...sig, side: 'sell', sl: 4100.38, tp1: 4089.868, tp2: 4085.196, tp3: 4082.86 }, bars, {})
    expect(short).toContain('SELL 4094.540')
    expect(short).toContain('4082.860')
    const empty = positionChartSvg(sig, null, {})
    for (const s of ['4106.220', '4088.700', 'BUY 4094.540', 'No candle data from the EA yet']) expect(empty, s).toContain(s)
  })
})

describe('chart-capture: xin nến của EA', () => {
  it('yêu cầu → bars_req cho terminal → EA trả M1 → Server gộp M3; trả trùng id bị bỏ; quá giờ chờ trả null', async () => {
    const app = createApp(baseCfg())
    try {
      const hub = new ChartBars({ db: app.store.db })
      const p = hub.fetch('OANDA:XAUUSD', 'M3', 2000, 50)
      const req = hub.forTerminal('t1')
      expect(req).toHaveLength(1)
      expect(req[0]).toMatchObject({ symbol: 'XAUUSD', tf: 'M3', n: 50 })
      // Gửi lại cho cùng terminal chỉ sau vài giây; terminal khác thì nhận ngay.
      expect(hub.forTerminal('t1')).toHaveLength(0)
      expect(hub.forTerminal('t2')).toHaveLength(1)
      expect(hub.accept('t2', { id: req[0]?.id, tf_min: 1, items: m1Bars(1_766_543_100, 150) })).toBe(true)
      const r = await p
      expect(r?.tfMin).toBe(3)
      expect(r?.bars.length).toBe(50)
      expect(((r?.bars[1]?.t ?? 0) - (r?.bars[0]?.t ?? 0))).toBe(180)
      expect(hub.accept('t1', { id: req[0]?.id, tf_min: 1, items: m1Bars(1_766_543_100, 150) })).toBe(false)
      expect(hub.cached('XAUUSD', 'M3', 60)?.bars.length).toBe(50)
      expect(await hub.fetch('EURUSD', 'M15', 30)).toBeNull()
    } finally {
      app.close()
    }
  })
})

/** Telegram giả nhận cả JSON (sendMessage) lẫn multipart (sendPhoto). */
function fakeTg() {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  let mid = 500
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    const m = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(u.pathname)
    if (u.origin !== 'https://api.telegram.org' || !m) throw new Error(`gọi lạ: ${u.href}`)
    const params: Record<string, unknown> = {}
    if (init?.body instanceof FormData) for (const [k, v] of init.body.entries()) params[k] = typeof v === 'string' ? v : `<file ${(v as File).name} ${(v as File).size}>`
    else Object.assign(params, JSON.parse(String(init?.body ?? '{}')))
    calls.push({ method: m[2] as string, params })
    return new Response(JSON.stringify({ ok: true, result: { message_id: ++mid, chat: { id: Number(params.chat_id) } } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { fetchFn, calls }
}

describe('chart-capture: gửi ảnh kèm tin Entry (bản cài)', () => {
  let app: App | null = null
  afterEach(async () => {
    if (app) await new Promise<void>((r) => app?.server.close(() => r()))
    app?.close()
    app = null
  })

  async function setup(chartOn: boolean, chartWaitMs?: number) {
    const tg = fakeTg()
    const svgs: string[] = []
    app = createApp(baseCfg({ syncKey: SYNC_KEY }), { log: quiet, chartWaitMs, chartRetryGapMs: 20, telegramFetch: tg.fetchFn, renderPng: async (svg) => (svgs.push(svg), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])) })
    await new Promise<void>((r) => app?.server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const bot = app.telegram.createBot({ name: 'A', token: TOKEN })
    if (!bot.ok) throw new Error('bot')
    const chat = app.telegram.createChat({ name: 'VIP', chat_id: '-1001234567890', bot: bot.id, chart: chartOn })
    if (!chat.ok) throw new Error('chat')
    const a = app
    const push = new TelegramPush({ db: a.store.db, log: quiet, resolver: localTgResolver(() => a.telegram), worker: () => null, fetchFn: tg.fetchFn, autoKick: false, onEntrySent: (x) => a.chart.entrySent(x) })
    const ping = async (body: Record<string, unknown>) => {
      const res = await fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ tid: '123@Broker', login: '123', server: 'Broker', ...body }) })
      return (await res.json()) as { bars_req?: { id: number; symbol: string; tf: string; n: number }[] }
    }
    return { tg, svgs, push, ping, base, chatId: chat.id as string }
  }

  it('nhóm bật ảnh chart: tin chữ Entry gửi trước, ảnh nến (EA trả qua Gateway) trả lời đúng tin Entry', async () => {
    const { tg, svgs, push, ping } = await setup(true)
    const a = app as App
    a.ingestFromWorker({ wid: 1, age: 0, raw: RAW })
    const sid = a.store.recentSignals(1)[0]?.id as number
    // Ping của Gateway nhận yêu cầu nến (prefetch chạy ngay lúc Entry về), rồi ping kế tiếp mang nến của EA.
    const r1 = await ping({ acks: [] })
    expect(r1.bars_req?.[0]).toMatchObject({ symbol: 'XAUUSD', tf: 'M3' })
    const now = Math.floor(Date.now() / 1000)
    await ping({ bars: { id: r1.bars_req?.[0]?.id, tf_min: 1, items: m1Bars(now, 270), meta: { off: 0, bnow: now, gmt: now, tick: now, sync: true } } })
    push.enqueue(sid)
    await push.tick()
    expect(tg.calls.map((c) => c.method)).toEqual(['sendMessage'])
    const entryMsg = 501
    await a.chart.tick()
    await vi.waitFor(() => expect(a.chart.statusFor([sid])[0]).toMatchObject({ state: 'sent' }))
    const photo = tg.calls.find((c) => c.method === 'sendPhoto')
    expect(photo).toBeDefined()
    expect(JSON.parse(String(photo?.params.reply_parameters))).toEqual({ message_id: entryMsg, allow_sending_without_reply: true })
    expect(String(photo?.params.caption)).toContain('BUY XAUUSD · M3 · Entry 4094.540')
    expect(String(photo?.params.photo)).toMatch(/^<file chart-xauusd-\d+\.png/)
    expect(svgs).toHaveLength(1)
    expect(svgs[0]).not.toContain('No candle data from the EA yet')
    expect(a.chart.statusFor([sid])[0]).toMatchObject({ state: 'sent', candles: 1 })
    // Nến đã lưu theo tín hiệu: xem trước vẽ lại đúng ảnh, không xin EA nữa.
    expect(a.chartBars.stored(sid)?.bars.length).toBeGreaterThan(10)
  })

  it('nhóm tắt ảnh chart (mặc định): chỉ có tin chữ', async () => {
    const { tg, push } = await setup(false)
    const a = app as App
    a.ingestFromWorker({ wid: 2, age: 0, raw: RAW })
    push.enqueue(a.store.recentSignals(1)[0]?.id as number)
    await push.tick()
    await a.chart.tick()
    expect(tg.calls.map((c) => c.method)).toEqual(['sendMessage'])
  })

  it('không có EA nào trả nến: tin chữ không chờ; KHÔNG gửi ảnh (0.1.9: không có nến đúng giờ thì bỏ ảnh), ghi lý do', async () => {
    // Thời gian chờ nến rất ngắn (thay cho 6 giây thật).
    const { tg, svgs, push } = await setup(true, 30)
    const a = app as App
    a.ingestFromWorker({ wid: 3, age: 0, raw: RAW })
    const sid = a.store.recentSignals(1)[0]?.id as number
    const img = a.chart.image(sid)
    push.enqueue(sid)
    const t0 = Date.now()
    await push.tick()
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(tg.calls.map((c) => c.method)).toEqual(['sendMessage'])
    expect((await img)?.png).toBeNull()
    await a.chart.tick()
    await vi.waitFor(() => expect(a.chart.statusFor([sid])[0]).toMatchObject({ state: 'skipped', candles: 0, error: 'no_fresh_bars:no_bars' }))
    expect(tg.calls.map((c) => c.method)).toEqual(['sendMessage'])
    expect(svgs).toHaveLength(0)
  })

  it('xem trước: bản cài chỉ từ chính VPS; Worker phải ký HMAC', async () => {
    const { base } = await setup(true)
    const res = await fetch(`${base}/api/chart/preview`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(JSON.parse(res.headers.get('x-ocean-chart') ?? '{}')).toMatchObject({ sample: true, symbol: 'XAUUSD' })
    const body = JSON.stringify({ op: 'preview' })
    const bad = await fetch(`${base}/api/chart/remote`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-ts': String(Math.floor(Date.now() / 1000)), 'x-ocean-sig': 'x' }, body })
    expect(bad.status).toBe(401)
    const ts = Math.floor(Date.now() / 1000)
    const good = await fetch(`${base}/api/chart/remote`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-ts': String(ts), 'x-ocean-sig': await signBody(SYNC_KEY, ts, body) }, body })
    expect(good.status).toBe(200)
    expect(good.headers.get('content-type')).toBe('image/png')
  })

  it('công tắc chart lưu được ở bản cài và đi trong bản đồng bộ', async () => {
    const { chatId } = await setup(false)
    const a = app as App
    expect(a.telegram.view().chats[0]?.chart).toBe(false)
    expect(a.telegram.updateChat(chatId, { chart: true })).toMatchObject({ ok: true, changed: true })
    expect(a.telegram.view().chats[0]?.chart).toBe(true)
    expect(a.telegram.doc().chats.find((c) => c.id === chatId)?.chart).toBe(true)
    expect(a.telegram.routes()[0]?.chat.chart).toBe(true)
    expect(a.telegram.updateChat(chatId, { chart: true })).toMatchObject({ ok: true, changed: false })
  })
})

describe('chart-capture: giao diện + đóng gói', () => {
  it('bản cài nạp chart.js; trang Worker có khối ảnh chart cho Telegram và Zalo; bản build chép thư viện + giấy phép', () => {
    const html = readSource('ui/index.html')
    expect(html).toContain('<script src="/chart.js"></script>')
    expect(readSource('ui/telegram.js')).toContain('window.oceanChart.row(c,')
    expect(readSource('ui/zalo.js')).toContain('window.oceanChart.row(g,')
    expect(readSource('worker/src/ui-telegram.ts')).toContain("chartBlock('tg'")
    expect(readSource('worker/src/ui-zalo.ts')).toContain("chartBlock('zl'")
    const build = readSource('scripts/build.mjs')
    expect(build).toContain("'dist/assets/lightweight-charts.js'")
    expect(build).toContain('LICENSE-lightweight-charts.txt')
    expect(readSource('worker/migrations/0018_chart.sql')).toMatch(/ALTER TABLE tg_chats ADD COLUMN chart[\s\S]*ALTER TABLE zl_groups ADD COLUMN chart/)
  })
})
