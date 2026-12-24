import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseBars } from '../src/gateway/gateway'
import { type App, createApp } from '../src/server/app'
import { type BarsResult, ChartBars } from '../src/server/chart/bars'
import { CHART_FRESH_TRIES, ChartService, type ChartTerminal } from '../src/server/chart/chart-service'
import { TelegramPush } from '../src/server/telegram-push'
import { localTgResolver } from '../src/server/telegram-routes'
import { type Bar, type BarsMeta, CHART_TICK_MAX_AGE, barGaps, barsMetaOf, checkChartBars, crossCheckBars, easterSunday, historyHole, isMarketBreak } from '../src/shared/chart'
import { normalizeVsEdit, sanitizeVsPart } from '../src/shared/vps-settings'
import { normalizeSettings } from '../src/server/settings'
import { EA_KEY, SYNC_KEY, baseCfg, readSource } from './helpers'
import { TOKEN } from './tg-fake'

/**
 * Bản 0.1.9 (chart-candles): ảnh chart CHỈ có nến khi nến chắc chắn đúng tới giờ Entry.
 * Lỗi người dùng gặp ở 0.1.8: Entry BUY XAUUSD M3 13:00 (giờ VN) nhưng nến dừng ở 12:42 ("EA data ends 12:42").
 * Nguyên nhân chính: MT4 đọc lịch sử symbol/khung KHÔNG mở chart (ở đây M1 để gộp M3) trả dữ liệu CŨ (lỗi 4066 chỉ báo một lần,
 * các lần sau "thành công" nhưng dữ liệu sai tới khi terminal tải xong). Bản 0.1.8 xin lại ngay và vẫn nhận dữ liệu cũ, rồi vẫn vẽ.
 */

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
const quiet = { debug() {}, info() {}, warn() {}, error() {} }
/** 13:00:20 giờ VN ngày 24/12/2026 = 06:00:20 UTC. */
const AT = Date.UTC(2026, 11, 24, 6, 0, 20) / 1000
const ENTRY = 3649.095

type Opt = {
  /** Lệch giờ sàn − UTC thật (giây): MT4/MT5 phổ biến UTC+2 (mùa đông) / UTC+3 (mùa hè). */
  brokerOff?: number
  /** Đồng hồ VPS lệch so với giờ thật (giây, + = VPS nhanh). */
  vpsSkew?: number
  /** Giờ THẬT lúc EA dựng câu trả lời. */
  now?: number
  /** Lịch sử terminal dừng ở giờ THẬT này (mặc định = now: lịch sử mới). */
  histEnd?: number
  /** Tick cuối của symbol (giờ THẬT, mặc định now − 2s). */
  tick?: number
  /** Khung EA gửi (1 = MT4 gửi M1 để gộp M3; 3 = MT5 có M3 thật). */
  srcMin?: number
  n?: number
  sync?: boolean
  /** Giá nến (mặc định quanh Entry). */
  base?: number
  /** Cách EA đời cũ (0.1.8) làm tròn lệch giờ: 900 giây, không gửi @. */
  oldEa?: boolean
  /** Số tài khoản của terminal trả lời (kiểm chéo). */
  login?: string
  /** Lỗ trong lịch sử của terminal: các khoảng giờ THẬT [từ, tới) không có nến (MT4 không tự lấp khi không mở chart). */
  holes?: [number, number][]
}

/**
 * Câu trả lời `bars=` như EA MT4 0.10.0 / MT5 0.11.0 (hoặc EA cũ khi oldEa) dựng, đổi qua Gateway (parseBars) — giống hệt đường thật.
 * Nến là của sàn (giờ sàn), EA trừ `off` (làm tròn 30 phút) để ra giờ UTC.
 */
function eaAnswer(id: number, o: Opt = {}): string {
  const brokerOff = o.brokerOff ?? 7200
  const now = o.now ?? AT + 3
  const vps = now + (o.vpsSkew ?? 0)
  const srcMin = o.srcMin ?? 1
  const span = srcMin * 60
  const n = o.n ?? 270
  // Nến cuối là nến chứa tick cuối (như terminal thật: tick tạo nến); mặc định tick lúc now − 2s.
  const histEnd = o.histEnd ?? (o.tick ?? now - 2)
  const bnow = now + brokerOff
  const off = o.oldEa ? Math.round((bnow - vps) / 900) * 900 : Math.round((bnow - vps) / 1800) * 1800
  const rows: string[] = []
  const lastB = Math.floor((histEnd + brokerOff) / span) * span
  let p = (o.base ?? ENTRY) - 3 - 0.012 * (n - 270) // giá cuối luôn quanh `base`, dù nhiều hay ít nến
  for (let i = n - 1; i >= 0; i--) {
    const tb = lastB - i * span
    const op = p
    const c = op + Math.sin(i / 7) * 0.35 + 0.012
    p = c
    const real = tb - brokerOff
    if (o.holes?.some(([a, b]) => real >= a && real < b)) continue
    rows.push(`${tb - off},${op.toFixed(3)},${(Math.max(op, c) + 0.3).toFixed(3)},${(Math.min(op, c) - 0.3).toFixed(3)},${c.toFixed(3)}`)
  }
  const tick = (o.tick ?? now - 2) + brokerOff
  const meta = o.oldEa ? '' : `;@,${off},${bnow},${vps},${tick},${o.sync === false ? 0 : 1}`
  return `${id}|${srcMin}|${rows.join(';')}${meta}`
}

/** Đi hết đường thật: Gateway parseBars → ChartBars.accept (gộp M1 → M3) → kết quả cho checkChartBars. */
async function viaServer(o: Opt & { recvVps?: number } = {}): Promise<BarsResult> {
  const db = new DatabaseSync(':memory:')
  const recv = o.recvVps ?? (o.now ?? AT + 3) + (o.vpsSkew ?? 0) + 1
  const hub = new ChartBars({ db, clock: () => recv })
  const p = hub.fetch('XAUUSD', 'M3', 1000)
  const tid = o.login ? `${o.login}@Broker` : 't1'
  const id = hub.forTerminal(tid)[0]?.id as number
  const gw = parseBars(eaAnswer(id, o))
  expect(gw && 'items' in gw).toBe(true)
  expect(hub.accept(tid, gw, o.login)).toBe(true)
  const r = await p
  db.close()
  return r as BarsResult
}
const verdict = (r: BarsResult, sigAt = AT, entry = ENTRY, window?: number) =>
  checkChartBars({ bars: r.bars, tfMin: r.tfMin, srcMin: r.srcMin ?? r.tfMin, srcLast: r.srcLast ?? 0, meta: r.meta, recvAt: r.at }, { at: sigAt, entry }, window === undefined ? {} : { window })
const hmVN = (t: number) => new Date((t + 7 * 3600) * 1000).toISOString().slice(11, 16)

describe('chart-candles: Gateway đọc dòng @ của EA mới', () => {
  it('dòng @,off,bnow,gmt,tick,sync → meta; nến giữ nguyên', () => {
    const g = parseBars('7|1|100,1,2,0.5,1.5;160,1.5,2,1,1.8;@,7200,8000,800,7990,1')
    expect(g).toEqual({ id: 7, tf_min: 1, items: [[100, 1, 2, 0.5, 1.5], [160, 1.5, 2, 1, 1.8]], meta: { off: 7200, bnow: 8000, gmt: 800, tick: 7990, sync: true } })
    expect(parseBars('7|1|100,1,2,0.5,1.5;@,7200,8000,800,7990,0')).toMatchObject({ meta: { sync: false } })
  })
  it('dòng @ sai dạng bị bỏ (coi như EA cũ); EA cũ không có @ vẫn đọc được', () => {
    expect(parseBars('7|1|100,1,2,0.5,1.5;@,x,8000,800,7990,1')).toEqual({ id: 7, tf_min: 1, items: [[100, 1, 2, 0.5, 1.5]] })
    expect(parseBars('7|1|100,1,2,0.5,1.5;@,1,2,3')).toEqual({ id: 7, tf_min: 1, items: [[100, 1, 2, 0.5, 1.5]] })
    expect(parseBars('7|1|100,1,2,0.5,1.5')).toEqual({ id: 7, tf_min: 1, items: [[100, 1, 2, 0.5, 1.5]] })
  })
  it('Gateway đời cũ (chỉ nhận dòng 5 trường) bỏ qua dòng @ vì nó có 6 trường: EA mới chạy được với bản cài cũ', () => {
    expect('@,7200,8000,800,7990,1'.split(',')).toHaveLength(6)
  })
  it('barsMetaOf: số nguyên hợp lệ; lệch giờ quá ±14,5 giờ bị bỏ', () => {
    expect(barsMetaOf({ off: 7200, bnow: 10, gmt: 5, tick: 9, sync: true })).toEqual({ off: 7200, bnow: 10, gmt: 5, tick: 9, sync: true })
    expect(barsMetaOf({ off: 99 * 3600, bnow: 10, gmt: 5, tick: 9, sync: true })).toBeUndefined()
    expect(barsMetaOf({ off: 1.5, bnow: 10, gmt: 5, tick: 9 })).toBeUndefined()
    expect(barsMetaOf(null)).toBeUndefined()
  })
})

describe('chart-candles: chốt chặn checkChartBars (MT4 M3, MT5 M3, giờ sàn, nến cũ)', () => {
  it('MT4 M3 (EA gửi M1, Server gộp M3), sàn UTC+2: nến tới đúng nến 13:00, Entry đúng giờ', async () => {
    const r = await viaServer({ brokerOff: 7200 })
    expect(r.tfMin).toBe(3)
    expect(r.srcMin).toBe(1)
    const v = verdict(r)
    expect(v.ok).toBe(true)
    if (!v.ok) return
    expect(hmVN(v.kept[v.kept.length - 1]?.t ?? 0)).toBe('13:00')
    expect(v.at).toBe(AT)
    expect(v.clockErr).toBe(0)
    // Mốc M3 theo UTC: 13:00, 12:57, 12:54...
    expect(v.kept.slice(-3).map((b) => hmVN(b.t))).toEqual(['12:54', '12:57', '13:00'])
  })

  it('MT4 M3, sàn UTC+3 (giờ hè) và UTC+0: vẫn đúng', async () => {
    for (const brokerOff of [10800, 0]) {
      const v = verdict(await viaServer({ brokerOff }))
      expect(v.ok, String(brokerOff)).toBe(true)
      if (v.ok) expect(hmVN(v.kept[v.kept.length - 1]?.t ?? 0)).toBe('13:00')
    }
  })

  it('MT5 M3 thật (EA gửi khung 3): đúng giờ', async () => {
    const r = await viaServer({ srcMin: 3, n: 90 })
    expect(r.srcMin).toBe(3)
    const v = verdict(r)
    expect(v.ok).toBe(true)
    if (v.ok) expect(hmVN(v.kept[v.kept.length - 1]?.t ?? 0)).toBe('13:00')
  })

  it('LỖI 0.1.8: MT4 trả lịch sử cũ (dừng 12:42) dù đã có tick 13:00 → chặn (nến cuối không chứa tick cuối), dù EA báo đồng bộ', async () => {
    const histEnd = AT - 18 * 60 // 12:42:20 giờ VN
    for (const sync of [true, false]) {
      const v = verdict(await viaServer({ histEnd, sync }))
      expect(v.ok).toBe(false)
      if (!v.ok) expect(v.reason).toBe('not_synced')
    }
  })

  it('MT5: terminal báo chưa đồng bộ (SERIES_SYNCHRONIZED = false) → chặn', async () => {
    const v = verdict(await viaServer({ srcMin: 3, n: 90, sync: false }))
    expect(v).toMatchObject({ ok: false, reason: 'not_synced' })
  })

  it('symbol không có giá mới (sàn đóng / mất kết nối) → chặn', async () => {
    const v = verdict(await viaServer({ tick: AT - CHART_TICK_MAX_AGE - 60, histEnd: AT - CHART_TICK_MAX_AGE - 60 }))
    expect(v).toMatchObject({ ok: false, reason: 'no_ticks' })
  })

  it('đồng hồ VPS chậm 10 phút: EA mới (làm tròn 30 phút) vẫn đặt Entry đúng nến; EA cũ (làm tròn 15 phút) lệch 15 phút', async () => {
    // Giờ VPS lúc nhận tín hiệu = giờ thật − 600 giây.
    const sigVps = AT - 600
    const v = verdict(await viaServer({ vpsSkew: -600 }), sigVps)
    expect(v.ok).toBe(true)
    if (v.ok) {
      expect(v.clockErr).toBe(600)
      expect(v.at).toBe(AT)
      expect(hmVN(v.kept[v.kept.length - 1]?.t ?? 0)).toBe('13:00')
    }
    // EA cũ: off = 8100 thay vì 7200 → nến bị đặt sớm 15 phút: chốt chặn không cho qua (nến "dừng" trước Entry theo đồng hồ VPS).
    const old = await viaServer({ vpsSkew: -600, oldEa: true })
    expect(old.meta).toBeUndefined()
    expect(hmVN(old.bars[old.bars.length - 1]?.t ?? 0)).toBe('12:45')
    expect(verdict(old, sigVps)).toMatchObject({ ok: false, reason: 'old_ea' })
  })

  it('nến lấy TRƯỚC lúc tín hiệu (câu trả lời cũ) → chặn', async () => {
    const v = verdict(await viaServer({ now: AT - 120 }))
    expect(v).toMatchObject({ ok: false, reason: 'old_snapshot' })
  })

  it('0.2.1: EA cũ (không có @, không kiểm được đồng bộ) KHÔNG bao giờ được vẽ, kể cả nến trông mới', async () => {
    for (const o of [{}, { histEnd: AT - 18 * 60 }, { recvVps: AT - 3600 }]) expect(verdict(await viaServer({ oldEa: true, ...o }))).toMatchObject({ ok: false, reason: 'old_ea' })
  })

  it('giá nến không khớp Entry (sai symbol, VD tài khoản cent giá ×100 hoặc symbol khác) → chặn', async () => {
    expect(verdict(await viaServer({ base: ENTRY / 100 }))).toMatchObject({ ok: false, reason: 'price_far' })
    expect(verdict(await viaServer({ base: ENTRY + 60 }))).toMatchObject({ ok: false, reason: 'price_far' })
    // Lệch vài giá giữa sàn và OANDA (TradingView) là bình thường: vẫn qua.
    expect(verdict(await viaServer({ base: ENTRY + 1.2 })).ok).toBe(true)
  })

  it('quá ít nến trước Entry → chặn', async () => {
    expect(verdict(await viaServer({ n: 12 }))).toMatchObject({ ok: false, reason: 'too_few' })
  })

  it('không có nến', () => {
    expect(checkChartBars({ bars: [], tfMin: 3, srcMin: 1, srcLast: 0, recvAt: AT }, { at: AT, entry: ENTRY })).toMatchObject({ ok: false, reason: 'no_bars' })
  })
})

/** ChartService với ChartBars giả: mỗi lần xin trả các câu (mỗi Opt là một terminal) đi qua Gateway + ChartBars thật. */
function service(answers: (Opt | null | Opt[])[], src?: { main: string; check: string[]; off?: string[] }, terminals?: () => ChartTerminal[]) {
  const app = createApp(baseCfg(), { log: quiet })
  const svgs: string[] = []
  const calls: number[] = []
  const wants: { need: number; main?: string }[] = []
  const remembered: { last: number; sigAt?: number; login?: string; srcMin?: number }[] = []
  const fake = {
    stored: () => null,
    fetchMany: async (_s: string, _tf: string, _w: number, want: { need: number; main?: string }) => {
      calls.push(calls.length + 1)
      wants.push(want)
      const o = answers.shift()
      if (!o) return []
      return Promise.all((Array.isArray(o) ? o : [o]).map((x) => viaServer(x)))
    },
    remember: (_id: number, r: BarsResult, sigAt?: number) => void remembered.push({ last: r.bars[r.bars.length - 1]?.t ?? 0, sigAt, login: r.login, srcMin: r.srcMin }),
  } as unknown as ChartBars
  const svc = new ChartService({ db: app.store.db, log: quiet, bars: fake, routes: () => [], format: () => undefined, render: async (svg) => (svgs.push(svg), new Uint8Array([1])), clock: () => AT, retryGapMs: 1, ...(src ? { source: () => src } : {}), ...(terminals ? { terminals } : {}) })
  const raw = `OCEAN VIP | BUY ENTRY | OANDA:XAUUSD | M3 | Entry: ${ENTRY} | SL: 3643.025 | TP1 40%: 3653.951 | TP2 80%: 3658.807 | TP3 100%: 3661.235`
  app.store.db.prepare("INSERT INTO signals (raw, kind, received_at, dedupe, status) VALUES (?, 'entry', ?, 'd-' || abs(random()), 'new')").run(raw, AT)
  const sid = (app.store.db.prepare('SELECT MAX(id) AS id FROM signals').get() as { id: number }).id
  return { app, svc, svgs, calls, wants, remembered, sid }
}
describe('chart-candles: ChartService xin lại rồi BỎ ảnh nếu nến không đúng giờ', () => {


  it('MT4 lịch sử cũ 2 lần (đang tải) rồi mới: ảnh có nến tới 13:00, lưu kèm giờ tín hiệu', async () => {
    const x = service([{ histEnd: AT - 18 * 60, sync: false }, { histEnd: AT - 18 * 60 }, {}])
    try {
      const img = await x.svc.image(x.sid)
      expect(img?.png).not.toBeNull()
      expect(img?.candles).toBe(true)
      expect(x.calls).toEqual([1, 2, 3])
      expect(x.svgs).toHaveLength(1)
      expect(x.svgs[0]).toContain('Candles: MT4/MT5 broker feed · M3')
      expect(x.svgs[0]).not.toContain('EA data ends')
      expect(x.remembered).toEqual([expect.objectContaining({ last: Math.floor(AT / 180) * 180, sigAt: AT })])
    } finally {
      x.app.close()
    }
  })

  it(`vẫn cũ sau ${CHART_FRESH_TRIES} lần: không vẽ, không gửi`, async () => {
    const x = service(Array.from({ length: CHART_FRESH_TRIES }, () => ({ histEnd: AT - 18 * 60 })))
    try {
      const img = await x.svc.image(x.sid)
      expect(img?.png).toBeNull()
      expect(img?.skip).toBe('not_synced')
      expect(x.calls).toHaveLength(CHART_FRESH_TRIES)
      expect(x.svgs).toEqual([])
      expect(x.remembered).toEqual([])
    } finally {
      x.app.close()
    }
  })

  it('lỗi xin lại cũng không khác (giá không khớp): bỏ ngay, không xin lại', async () => {
    const x = service([{ base: ENTRY / 100 }, {}])
    try {
      const img = await x.svc.image(x.sid)
      expect(img?.skip).toBe('price_far')
      expect(x.calls).toEqual([1])
    } finally {
      x.app.close()
    }
  })
})

describe('chart-candles: bản cài thật (Gateway ping → Server → Telegram giả)', () => {
  let app: App | null = null
  afterEach(async () => {
    if (app) await new Promise<void>((r) => app?.server.close(() => r()))
    app?.close()
    app = null
  })

  function fakeTg() {
    const calls: { method: string; params: Record<string, unknown> }[] = []
    let mid = 700
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input))
      const m = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(u.pathname)
      if (u.origin !== 'https://api.telegram.org' || !m) throw new Error(`gọi lạ: ${u.href}`)
      const params: Record<string, unknown> = {}
      if (init?.body instanceof FormData) for (const [k, v] of init.body.entries()) params[k] = typeof v === 'string' ? v : '<file>'
      else Object.assign(params, JSON.parse(String(init?.body ?? '{}')))
      calls.push({ method: m[2] as string, params })
      return new Response(JSON.stringify({ ok: true, result: { message_id: ++mid, chat: { id: Number(params.chat_id) } } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    return { fetchFn, calls }
  }

  async function setup(over: Partial<Parameters<typeof baseCfg>[0]> = {}) {
    const tg = fakeTg()
    const svgs: string[] = []
    app = createApp(baseCfg({ syncKey: SYNC_KEY, ...over }), { log: { ...quiet, warn: (m: string) => process.env.DBG && console.log('WARN', m) }, chartWaitMs: 400, chartRetryGapMs: 30, telegramFetch: tg.fetchFn, renderPng: async (svg) => (svgs.push(svg), new Uint8Array([0x89, 0x50, 0x4e, 0x47])) })
    await new Promise<void>((r) => app?.server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const bot = app.telegram.createBot({ name: 'A', token: TOKEN })
    if (!bot.ok) throw new Error('bot')
    const chat = app.telegram.createChat({ name: 'VIP', chat_id: '-1001234567890', bot: bot.id, chart: true })
    if (!chat.ok) throw new Error('chat')
    const a = app
    const push = new TelegramPush({ db: a.store.db, log: quiet, resolver: localTgResolver(() => a.telegram), worker: () => null, fetchFn: tg.fetchFn, autoKick: false, onEntrySent: (x) => a.chart.entrySent(x) })
    // Gateway thật gửi `bars` đã đọc (parseBars) lên /api/gw/ping: giả lập đúng như vậy.
    const ping = async (bars?: string, login = '123', caps?: string[]) => {
      const body: Record<string, unknown> = { tid: `${login}@Broker`, login, server: 'Broker', acks: [], bars_cap: true, ...(caps ? { ea_caps: caps } : {}) }
      if (bars) body.bars = parseBars(bars)
      const res = await fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return (await res.json()) as { bars_req?: { id: number; tf: string }[] }
    }
    return { tg, svgs, push, ping, base }
  }
  const RAW = (e: number) => `OCEAN VIP | BUY ENTRY | OANDA:XAUUSD | M3 | Entry: ${e.toFixed(3)} | SL: ${(e - 6.07).toFixed(3)} | TP1 40%: ${(e + 4.856).toFixed(3)} | TP2 80%: ${(e + 9.712).toFixed(3)} | TP3 100%: ${(e + 12.14).toFixed(3)}`

  /** EA (của tài khoản `login`) trả lời mọi yêu cầu nến còn chờ bằng `o` (giờ thật = giờ máy test). */
  async function answerAll(ping: (b?: string, login?: string) => Promise<{ bars_req?: { id: number; tf: string }[] }>, o: (now: number) => Opt, login = '123') {
    const r = await ping(undefined, login)
    for (const q of r.bars_req ?? []) await ping(eaAnswer(q.id, o(Math.floor(Date.now() / 1000))), login)
    return (r.bars_req ?? []).length
  }

  it('kiểm chéo bật (tài khoản chính 900001 + MT5 demo 700777): cả hai trả nến đúng giờ → ảnh gửi; chỉ tài khoản chính → bỏ ảnh', async () => {
    const { tg, push, ping } = await setup({ chartMain: '900001', chartCheck: ['700777'] })
    const a = app as App
    a.ingestFromWorker({ wid: 21, age: 0, raw: RAW(ENTRY) })
    const sid = a.store.recentSignals(1)[0]?.id as number
    push.enqueue(sid)
    await push.tick()
    const t = a.chart.tick()
    for (let i = 0; i < 60 && a.chart.statusFor([sid])[0]?.state === 'pending'; i++) {
      await answerAll(ping, (now) => ({ now }), '900001')
      await answerAll(ping, (now) => ({ now, base: ENTRY + 0.4 }), '700777')
      await new Promise((r) => setTimeout(r, 20))
    }
    await t
    expect(a.chart.statusFor([sid])[0]).toMatchObject({ state: 'sent', candles: 1 })

    a.ingestFromWorker({ wid: 22, age: 0, raw: RAW(ENTRY + 0.5) })
    const sid2 = a.store.recentSignals(1)[0]?.id as number
    push.enqueue(sid2)
    await push.tick()
    const t2 = a.chart.tick()
    for (let i = 0; i < 200 && a.chart.statusFor([sid2])[0]?.state === 'pending'; i++) {
      await answerAll(ping, (now) => ({ now }), '900001')
      await new Promise((r) => setTimeout(r, 20))
    }
    await t2
    expect(a.chart.statusFor([sid2])[0]).toMatchObject({ state: 'skipped', error: 'no_fresh_bars:cross_missing' })
    expect(tg.calls.filter((c) => c.method === 'sendPhoto')).toHaveLength(1)
  })

  it('bản cài thật: GET /api/chart/terminals liệt kê MT4/MT5 + vai trò; POST /api/chart/check cần header và trả kết quả từng terminal', async () => {
    const { ping, base } = await setup({ chartMain: '900001', chartCheck: ['700777'] })
    await ping(undefined, '900001', ['bars', 'mt4'])
    await ping(undefined, '700777', ['bars', 'mt5'])
    const tv = (await (await fetch(`${base}/api/chart/terminals`)).json()) as { main: string; check: string[]; terminals: { login: string; role: string; platform: string; bars_cap: boolean; online: boolean }[] }
    expect(tv.main).toBe('900001')
    expect(tv.check).toEqual(['700777'])
    expect(tv.terminals.map((t) => [t.login, t.role, t.platform, t.bars_cap, t.online]).sort()).toEqual([['700777', 'check', 'MT5', true, true], ['900001', 'main', 'MT4', true, true]])
    expect((await fetch(`${base}/api/chart/check`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(400)
    const pr = fetch(`${base}/api/chart/check`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-setup': '1' }, body: JSON.stringify({ symbol: 'XAUUSD', tf: 'M3' }) })
    let done = false
    void pr.then(() => (done = true))
    for (let i = 0; i < 60 && !done; i++) {
      await answerAll(ping, (now) => ({ now }), '900001')
      await answerAll(ping, (now) => ({ now, base: ENTRY + 0.4 }), '700777')
      await new Promise((r) => setTimeout(r, 20))
    }
    const rep = (await (await pr).json()) as { ok: boolean; terminals: { login: string; ok: boolean }[]; cross: { ok: boolean }[] }
    expect(rep.terminals.map((t) => [t.login, t.ok]).sort()).toEqual([['700777', true], ['900001', true]])
    expect(rep.cross).toEqual([expect.objectContaining({ ok: true })])
    expect(rep.ok).toBe(true)
  })

  it('trang Cài đặt: Lưu vai trò (POST /api/setup chartMain/chartCheck) áp ngay, ghi settings.json; quá 2 kiểm chéo bị từ chối; bỏ chọn = null', async () => {
    const { mkdtempSync, rmSync, readFileSync } = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { SetupController } = await import('../src/server/setup')
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-ct-'))
    const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
    const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: quiet, apply: async () => ({ ok: true, error: '' }) })
    app = createApp(cfg, { setup: ctl, log: quiet })
    await new Promise<void>((r) => app?.server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    try {
      const post = (b: unknown) => fetch(`${base}/api/setup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-setup': '1' }, body: JSON.stringify(b) })
      const tv = async () => (await (await fetch(`${base}/api/chart/terminals`)).json()) as { main: string; check: string[] }
      const r1 = await post({ chartMain: '900001', chartCheck: ['700777'] })
      expect(r1.status, await r1.clone().text()).toBe(200)
      expect(await tv()).toMatchObject({ main: '900001', check: ['700777'] })
      expect(JSON.parse(readFileSync(path.join(dir, 'settings.json'), 'utf8'))).toMatchObject({ chartMain: '900001', chartCheck: ['700777'] })
      expect((await post({ chartCheck: ['1001', '1002', '1003'] })).status).toBe(400)
      expect((await post({ chartMain: null, chartCheck: null })).status).toBe(200)
      expect(await tv()).toMatchObject({ main: '', check: [] })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('giao diện bản cài (candles.js), máy như của bạn (2 MT4 + 1 MT5 + 1 terminal EA 0.6.0 bỏ dở): Lấy nến bật/tắt, vai trò, bản EA, ảnh gần nhất, Lưu, Kiểm tra nến', async () => {
    const { JSDOM } = await import('jsdom')
    const html = readSource('ui/index.html')
    const card = html.slice(html.indexOf('<section class="card" id="ctCard">'), html.indexOf('</section>', html.indexOf('id="ctCard"')) + 10)
    const dom = new JSDOM(`<!doctype html><body>${card}</body>`, { runScripts: 'outside-only', url: 'http://127.0.0.1:8090/' })
    const w = dom.window as unknown as { eval: (s: string) => void; fetch: typeof fetch; document: Document; Event: typeof Event; close: () => void }
    const posts: { url: string; body: unknown; hdr: Record<string, string> }[] = []
    const now = Math.floor(Date.now() / 1000)
    const view = { main: '', check: [], off: [], last: { signal: 1354, tfMin: 3, tid: '5001@MT5', login: '5001', srcMin: 3, at: now - 60 }, terminals: [
      { tid: '4001@A', login: '4001', server: 'BrokerA-Live', ea_ver: '0.11.0', platform: 'MT4', bars_cap: true, online: true, last_seen: now, role: 'auto', ea_current: true },
      { tid: '4002@B', login: '4002', server: 'BrokerB-Live', ea_ver: '0.11.0', platform: 'MT4', bars_cap: true, online: true, last_seen: now, role: 'auto', ea_current: true },
      { tid: '5001@MT5', login: '5001', server: 'BrokerC-Live', ea_ver: '0.12.0', platform: 'MT5', bars_cap: true, online: true, last_seen: now, role: 'auto', ea_current: true },
      { tid: '3001@Old', login: '3001', server: 'Locked', ea_ver: '0.6.0', platform: '', bars_cap: false, online: true, last_seen: now, role: '', ea_current: false },
    ] }
    w.fetch = (async (u: string, init?: RequestInit) => {
      if (init?.method === 'POST') posts.push({ url: u, body: JSON.parse(String(init.body)), hdr: init.headers as Record<string, string> })
      if (u === '/api/chart/terminals') return new Response(JSON.stringify(view))
      if (u === '/api/setup') return new Response(JSON.stringify({ ok: true }))
      return new Response(JSON.stringify({ symbol: 'XAUUSD', tf: 'M3', ok: true, missing: [], drawn_by: { login: '5001', tid: '5001@MT5', src_tf: 3, native: true }, terminals: [
        { tid: '5001@MT5', login: '5001', role: 'auto', ok: true, reason: null, reason_text: 'Nến đúng giờ, liền mạch', detail: '', bars: 160, src_tf: 3, native: true, last_time: '15:58', last_close: 3655.8, new_ea: true, ea_ver: '0.12.0', platform: 'MT5', ea_current: true },
        { tid: '4001@A', login: '4001', role: '', ok: false, reason: 'gap', reason_text: 'lịch sử nến có lỗ (thiếu nến giữa chừng)', detail: 'thiếu 33 nến từ 06:06 tới 07:45 UTC', bars: 160, src_tf: 1, native: false, last_time: '15:58', last_close: 3655.7, new_ea: true, ea_ver: '0.11.0', platform: 'MT4', ea_current: true },
        { tid: '3001@Old', login: '3001', role: '', ok: false, reason: null, reason_text: 'EA không gửi nến (EA cũ)', detail: '', bars: 0, src_tf: 0, native: false, last_time: '', last_close: null, new_ea: false, ea_ver: '0.6.0', platform: '', ea_current: false },
      ], cross: [] }))
    }) as unknown as typeof fetch
    try {
      w.eval(readSource('ui/candles.js'))
      await vi.waitFor(() => expect(w.document.querySelectorAll('#ctList tr[data-login]')).toHaveLength(4))
      expect(w.document.getElementById('ctLast')?.textContent).toContain('Ảnh gần nhất (tín hiệu #1354')
      expect(w.document.getElementById('ctLast')?.textContent).toContain('nến của tài khoản 5001 · nến M3 của chính terminal')
      const txt = w.document.getElementById('ctList')?.textContent ?? ''
      for (const s of ['MT4', 'MT5', 'OceanRelay 0.6.0 · EA không gửi nến, không dùng', 'Tự động: terminal có nến khung thật (MT5 có M3) được ưu tiên']) expect(txt, s).toContain(s)
      const uses = [...w.document.querySelectorAll('#ctList input.ct-use')] as HTMLInputElement[]
      const sels = [...w.document.querySelectorAll('#ctList select.ct-role')] as HTMLSelectElement[]
      expect(uses.map((x) => [x.checked, x.disabled])).toEqual([[true, false], [true, false], [true, false], [false, true]])
      expect(sels.map((x) => x.value)).toEqual(['auto', 'auto', 'auto', 'auto'])
      expect(sels[3]?.disabled).toBe(true)
      // Tắt Lấy nến MT4 thứ hai, MT5 vẽ ảnh, MT4 thứ nhất kiểm chéo.
      uses[1]!.checked = false
      uses[1]!.dispatchEvent(new w.Event('change'))
      expect(sels[1]?.disabled).toBe(true)
      sels[2]!.value = 'main'
      sels[2]!.dispatchEvent(new w.Event('change'))
      sels[0]!.value = 'check'
      sels[0]!.dispatchEvent(new w.Event('change'))
      ;(w.document.getElementById('ctSave') as HTMLButtonElement).click()
      await vi.waitFor(() => expect(posts).toHaveLength(1))
      expect(posts[0]).toMatchObject({ url: '/api/setup', body: { chartMain: '5001', chartCheck: ['4001'], chartOff: ['4002'] }, hdr: { 'x-ocean-setup': '1' } })
      ;(w.document.getElementById('ctCheck') as HTMLButtonElement).click()
      await vi.waitFor(() => expect(w.document.getElementById('ctResult')?.textContent).toContain('Đạt'))
      const res = w.document.getElementById('ctResult')?.textContent ?? ''
      for (const s of ['ảnh sẽ vẽ bằng nến tài khoản 5001 (nến M3 của chính terminal)', 'M3 của terminal · 160 nến', 'gộp từ M1 · 160 nến', 'lịch sử nến có lỗ', 'EA không gửi nến (EA cũ)', '0.6.0']) expect(res, s).toContain(s)
      expect(posts[1]).toMatchObject({ url: '/api/chart/check', body: { symbol: 'XAUUSD', tf: 'M3' } })
    } finally {
      w.close()
    }
  })

  it('MT4 trả lịch sử cũ lần đầu, mới ở lần xin lại: tin chữ đi trước, ảnh có nến đúng giờ trả lời tin Entry', async () => {
    const { tg, svgs, push, ping } = await setup()
    const a = app as App
    a.ingestFromWorker({ wid: 11, age: 0, raw: RAW(ENTRY) })
    const sid = a.store.recentSignals(1)[0]?.id as number
    expect(await answerAll(ping, (now) => ({ now, histEnd: now - 18 * 60 }))).toBe(1)
    push.enqueue(sid)
    await push.tick()
    expect(tg.calls.map((c) => c.method)).toEqual(['sendMessage'])
    // Server xin lại (id mới) sau lần đầu bị chặn; lần này EA (lịch sử đã tải xong) trả nến mới.
    const t = a.chart.tick()
    let answered = 0
    while (a.chart.statusFor([sid])[0]?.state === 'pending' && answered < 50) {
      answered++
      await answerAll(ping, (now) => ({ now }))
      await new Promise((r) => setTimeout(r, 20))
    }
    await t
    expect(a.chart.statusFor([sid])[0]).toMatchObject({ state: 'sent', candles: 1 })
    expect(tg.calls.map((c) => c.method)).toEqual(['sendMessage', 'sendPhoto'])
    expect(svgs).toHaveLength(1)
    expect(svgs[0]).not.toContain('EA data ends')
  })

  it('MT4 trả lịch sử cũ mọi lần: chỉ có tin chữ, ảnh bỏ (skipped, lý do lưu), chẩn đoán thấy', async () => {
    const { tg, svgs, push, ping } = await setup()
    const a = app as App
    a.ingestFromWorker({ wid: 12, age: 0, raw: RAW(ENTRY) })
    const sid = a.store.recentSignals(1)[0]?.id as number
    const stale = (now: number): Opt => ({ now, histEnd: now - 18 * 60 })
    await answerAll(ping, stale)
    push.enqueue(sid)
    await push.tick()
    const img = a.chart.image(sid)
    let done = false
    void img.then(() => (done = true))
    while (!done) {
      await answerAll(ping, stale)
      await new Promise((r) => setTimeout(r, 20))
    }
    expect((await img)?.png).toBeNull()
    await a.chart.tick()
    await vi.waitFor(() => expect(a.chart.statusFor([sid])[0]).toMatchObject({ state: 'skipped', error: 'no_fresh_bars:not_synced' }))
    expect(tg.calls.map((c) => c.method)).toEqual(['sendMessage'])
    expect(svgs).toEqual([])
  })

  it('xem trước: không có nến đúng giờ thì ảnh ghi rõ "Preview only, not sent" và lý do (info.reason)', async () => {
    const { ping } = await setup()
    const a = app as App
    a.ingestFromWorker({ wid: 13, age: 0, raw: RAW(ENTRY) })
    const p = a.chart.previewPng()
    await vi.waitFor(async () => expect(await answerAll(ping, (now) => ({ now, base: ENTRY / 100 }))).toBe(1))
    const r = await p
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.info).toMatchObject({ candles: false, reason: 'price_far' })
  })
})

describe('chart-candles: kiểm chéo hai terminal (MT5 demo sàn thứ hai)', () => {
  const MAIN = '900001'
  const DEMO = '700777'
  const m3 = (endT: number, n: number, shiftPrice = 0, shiftBars = 0): Bar[] =>
    Array.from({ length: n }, (_, i) => {
      const t = Math.floor(endT / 180) * 180 - (n - 1 - i) * 180
      const k = i - shiftBars
      const c = ENTRY - 3 + Math.sin(k / 2) * 3 + shiftPrice
      return { t, o: c - 0.4, h: c + 0.8, l: c - 0.9, c }
    })

  it('crossCheckBars: hai sàn lệch nhau ít giá thì khớp; lệch giờ một nến, nến cuối khác, giá khác hẳn thì không khớp', () => {
    expect(crossCheckBars(m3(AT, 60), m3(AT, 60, 0.4), ENTRY).ok).toBe(true)
    expect(crossCheckBars(m3(AT, 60), m3(AT, 60, 0, 1), ENTRY).ok).toBe(false)
    expect(crossCheckBars(m3(AT, 60), m3(AT - 180, 60), ENTRY).ok).toBe(false)
    expect(crossCheckBars(m3(AT, 60), m3(AT, 60, 15), ENTRY).ok).toBe(false)
    // Sàn kia luôn cao hơn 1,2 giá (chênh lệch cố định): vẫn khớp.
    expect(crossCheckBars(m3(AT, 60), m3(AT, 60, 1.2), ENTRY).ok).toBe(true)
    const holes = m3(AT, 60).filter((_, i) => i % 3 !== 0)
    expect(crossCheckBars(m3(AT, 60), holes, ENTRY).ok).toBe(false)
  })

  it('ChartBars.fetchMany chờ hai terminal khác nhau; tài khoản vẽ ảnh đứng đầu; hết giờ trả những câu đã có', async () => {
    const db = new DatabaseSync(':memory:')
    const hub = new ChartBars({ db, clock: () => AT + 4 })
    const p = hub.fetchMany('XAUUSD', 'M3', 2000, { need: 2, main: MAIN })
    const id = hub.forTerminal(`${DEMO}@Demo`)[0]?.id as number
    expect(hub.forTerminal(`${MAIN}@Real`)[0]?.id).toBe(id)
    expect(hub.accept(`${DEMO}@Demo`, parseBars(eaAnswer(id)), DEMO)).toBe(true)
    // Terminal đã trả thì không nhận lại dòng C| nữa; câu trùng bị bỏ.
    expect(hub.forTerminal(`${DEMO}@Demo`)).toHaveLength(0)
    expect(hub.accept(`${DEMO}@Demo`, parseBars(eaAnswer(id)), DEMO)).toBe(false)
    expect(hub.accept(`${MAIN}@Real`, parseBars(eaAnswer(id)), MAIN)).toBe(true)
    const r = await p
    expect(r.map((x) => x.login)).toEqual([MAIN, DEMO])
    const one = await hub.fetchMany('XAUUSD', 'M3', 30, { need: 2 })
    expect(one).toEqual([])
    db.close()
  })

  it('kiểm chéo bật: nến tài khoản chính + demo cùng đúng giờ và khớp → ảnh vẽ nến tài khoản chính', async () => {
    const x = service([[{ login: MAIN }, { login: DEMO, base: ENTRY + 0.3 }]], { main: MAIN, check: [DEMO] })
    try {
      const img = await x.svc.image(x.sid)
      expect(img?.png).not.toBeNull()
      expect(x.svgs).toHaveLength(1)
    } finally {
      x.app.close()
    }
  })

  it('kiểm chéo bật: chỉ có một terminal → xin lại, vẫn thiếu thì bỏ ảnh (cross_missing)', async () => {
    const x = service(Array.from({ length: CHART_FRESH_TRIES }, () => [{ login: MAIN }]), { main: MAIN, check: [DEMO] })
    try {
      const img = await x.svc.image(x.sid)
      expect(img?.png).toBeNull()
      expect(img?.skip).toBe('cross_missing')
      expect(x.calls).toHaveLength(CHART_FRESH_TRIES)
    } finally {
      x.app.close()
    }
  })

  it('kiểm chéo bật: demo trả lịch sử cũ → không tính là khớp (cross_missing); demo lệch giá xa → cross_mismatch', async () => {
    const a = service(Array.from({ length: CHART_FRESH_TRIES }, () => [{ login: MAIN }, { login: DEMO, histEnd: AT - 18 * 60 }]), { main: MAIN, check: [DEMO] })
    try {
      expect((await a.svc.image(a.sid))?.skip).toBe('cross_missing')
    } finally {
      a.app.close()
    }
    const b = service([[{ login: MAIN }, { login: DEMO, base: ENTRY + 4.5 }]], { main: MAIN, check: [DEMO] })
    try {
      const img = await b.svc.image(b.sid)
      expect(img?.skip).toBe('cross_mismatch')
      expect(b.calls).toEqual([1])
      expect(b.svgs).toEqual([])
    } finally {
      b.app.close()
    }
  })

  it('tài khoản vẽ ảnh đã đặt nhưng chỉ demo trả lời → không vẽ nến demo (main_missing); tài khoản chính nến cũ → bỏ dù demo đúng', async () => {
    const a = service(Array.from({ length: CHART_FRESH_TRIES }, () => [{ login: DEMO }]), { main: MAIN, check: [] })
    try {
      expect((await a.svc.image(a.sid))?.skip).toBe('main_missing')
    } finally {
      a.app.close()
    }
    const b = service(Array.from({ length: CHART_FRESH_TRIES }, () => [{ login: MAIN, histEnd: AT - 18 * 60 }, { login: DEMO }]), { main: MAIN, check: [DEMO] })
    try {
      expect((await b.svc.image(b.sid))?.skip).toBe('not_synced')
    } finally {
      b.app.close()
    }
  })

  it('cài đặt: chartMain / chartCheck (tối đa 2) kiểm, lưu settings.json, đồng bộ Worker (bản cũ không biết khóa thì bỏ qua)', () => {
    expect(normalizeVsEdit({ chartCheck: '700777, 700888', chartMain: ' 900001 ' })).toEqual({ ok: true, value: { chartCheck: ['700777', '700888'], chartMain: '900001' }, remove: [] })
    expect(normalizeVsEdit({ chartCheck: ['700777', '700777'] })).toMatchObject({ ok: true, value: { chartCheck: ['700777'] } })
    expect(normalizeVsEdit({ chartCheck: '1001,1002,1003' }).ok).toBe(false)
    expect(normalizeVsEdit({ chartCheck: 'abc' }).ok).toBe(false)
    expect(normalizeVsEdit({ chartCheck: null })).toMatchObject({ ok: true, remove: ['chartCheck'] })
    expect(normalizeVsEdit({ chartCheck: '' })).toMatchObject({ ok: true, remove: ['chartCheck'] })
    expect(normalizeVsEdit({ chartMain: '' })).toMatchObject({ ok: true, remove: ['chartMain'] })
    expect(normalizeVsEdit({ chartMain: 'abc' }).ok).toBe(false)
    expect(normalizeSettings({ chartCheck: ['700777'], chartMain: '900001' })).toMatchObject({ ok: true, value: { chartCheck: ['700777'], chartMain: '900001' } })
    const part = sanitizeVsPart({ v: { chartCheck: ['700777'], chartMain: '900001', chartMainX: 'x' }, at: { chartCheck: 5, chartMain: 5, chartMainX: 5 }, eff: { accounts: [], chartCheck: ['700777', 'x'], chartMain: '900001' } })
    expect(part?.v).toEqual({ chartCheck: ['700777'], chartMain: '900001' })
    expect(part?.eff).toMatchObject({ chartCheck: ['700777'], chartMain: '900001' })
  })

  it('giao diện: mục "Nến ảnh chart" có lối vào ở thanh bên, nằm ngay trước Telegram; Worker có bảng terminal (Lấy nến, vai trò) + ba ô + Kiểm tra nến', () => {
    const html = readSource('ui/index.html')
    for (const s of ['id="ctCard"', 'id="ctList"', 'id="ctLast"', 'id="ctCheck"', 'id="ctSave"', 'id="ctResult"', 'src="/candles.js"', 'data-goto="ctCard">Nến ảnh chart</a>']) expect(html, s).toContain(s)
    expect(html.indexOf('id="ctCard"')).toBeLessThan(html.indexOf('id="tgCard"'))
    expect(html.indexOf('data-goto="ctCard"')).toBeLessThan(html.indexOf('data-goto="tgCard"'))
    expect(html).not.toContain('id="fCross"')
    const cj = readSource('ui/candles.js')
    for (const s of ["'/api/chart/terminals'", "'/api/chart/check'", 'chartMain:main', 'chartCheck:check.length?check:null', 'chartOff:off.length?off:null', "'x-ocean-setup':'1'", 'Chọn tối đa 2 terminal Kiểm chéo.']) expect(cj, s).toContain(s)
    const w = readSource('worker/src/ui-parity.ts')
    for (const s of ["name: 'chartCheck'", "name: 'chartMain'", "name: 'chartOff'", 'forms.vsCt = function', 'input.ct-use', 'select.ct-role', "'/terminals'", "'/check'", "'data-act': 'vsCheck'", 'Ảnh gần nhất (tín hiệu #']) expect(w, s).toContain(s)
    expect(w).not.toContain("name: 'chartCross'")
    expect(readSource('ui/chart.js')).toContain('Chọn terminal lấy nến ↗')
  })
})

describe('chart-candles: EA MT4 0.10.0+ / MT5 0.11.0+', () => {
  const mq4 = readSource('ea/OceanRelay.mq4')
  const mq5 = readSource('ea/OceanRelay.mq5')
  it('MT4: bắt lỗi 4066, nến cuối phải chứa tick cuối của symbol, chờ đồng bộ tới 4 giây, giữ ấm lịch sử', () => {
    for (const s of ['ERR_HISTORY_WILL_UPDATED', 'MarketInfo(sym, MODE_TIME)', 'lastT <= tick && tick < lastT + useMin * 60', 'RefreshRates();', 'BarsTry((int)(GetTickCount() - g_barsReqAt) >= 4000)', 'BarsWarmTick();', 'BarsWarmSignal(symbol, tf);', 'BarsRetry();'])
      expect(mq4, s).toContain(s)
  })
  it('MT5: SERIES_SYNCHRONIZED + nến cuối chứa tick cuối, chờ đồng bộ tới 4 giây, giữ ấm lịch sử', () => {
    for (const s of ['SERIES_SYNCHRONIZED', 'SymbolInfoInteger(sym, SYMBOL_TIME)', 'lastT <= tick && tick < lastT + useMin * 60', 'BarsTry(GetTickCount64() - g_barsReqAt >= 4000)', 'BarsWarmTick();', 'BarsWarmSignal(symbol, tf);', 'BarsRetry();', 'TimeTradeServer()'])
      expect(mq5, s).toContain(s)
  })
  it('cả hai: gửi dòng @ 6 trường (off, giờ sàn, TimeGMT, tick, đồng bộ) sau nến; không xin trùng id đang chờ', () => {
    for (const src of [mq4, mq5]) {
      expect(src).toContain('StringAdd(txt, "@," + IntegerToString(off) + "," + IntegerToString((long)bnow) + "," + IntegerToString((long)gmt) + "," + IntegerToString((long)tick) + "," + (synced ? "1" : "0"));')
      expect(src).toContain('id == g_barsReqId')
    }
  })
})

const U = (y: number, m: number, d: number, h: number, mi = 0, se = 0) => Date.UTC(y, m - 1, d, h, mi, se) / 1000
/** Ảnh người dùng gửi lúc 14:48 (giờ VN) 24/12/2026: Entry 14:48, nến dừng ~13:05 rồi nhảy sang 14:45, trục giờ 13:00 → 15:00. */
const AT1448 = U(2026, 12, 24, 7, 48, 15)
const HOLE1448: [number, number] = [U(2026, 12, 24, 6, 6), U(2026, 12, 24, 7, 45)]

describe('chart-candles: lịch sử có LỖ (ảnh 14:48: nến 13:05 → 14:45)', () => {
  it('đúng ảnh lỗi: MT4 trả M1 tới 13:05 rồi từ 14:45 (nến cuối vẫn chứa tick, EA báo đồng bộ) → chặn "gap"; bản 0.1.9 (đã phát hành) cho qua', async () => {
    const r = await viaServer({ now: AT1448 + 3, holes: [HOLE1448] })
    const v = verdict(r, AT1448)
    expect(v).toMatchObject({ ok: false, reason: 'gap' })
    if (!v.ok) expect(v.detail).toMatch(/từ 06:0\d tới 07:45 UTC/)
    // Không có lỗ thì cùng câu trả lời đó qua chốt chặn.
    expect(verdict(await viaServer({ now: AT1448 + 3 }), AT1448).ok).toBe(true)
  })

  it('MT4 và MT5, sàn UTC+2 / UTC+3 / UTC+0: lỗ giữa phiên luôn bị chặn; thiếu lẻ 1 nến thì cho qua', async () => {
    for (const srcMin of [1, 3]) for (const brokerOff of [7200, 10800, 0]) {
      const o = { now: AT1448 + 3, brokerOff, srcMin, n: srcMin === 1 ? 600 : 200 }
      expect(verdict(await viaServer({ ...o, holes: [[U(2026, 12, 24, 7, 0), U(2026, 12, 24, 7, 12)]] }), AT1448), `${srcMin}/${brokerOff}`).toMatchObject({ ok: false, reason: 'gap' })
      expect(verdict(await viaServer({ ...o, holes: [[U(2026, 12, 24, 7, 3), U(2026, 12, 24, 7, 6)]] }), AT1448).ok, `1 nến ${srcMin}/${brokerOff}`).toBe(true)
    }
  })

  it('chỉ xét các nến sẽ vẽ: lỗ cũ hơn số nến của nhóm (60 nến M3 = 3 giờ) thì qua; nhóm chọn 150 nến thì chặn', async () => {
    const r = await viaServer({ now: AT1448 + 3, n: 900, holes: [[U(2026, 12, 24, 3, 0), U(2026, 12, 24, 3, 30)]] })
    expect(verdict(r, AT1448, ENTRY, 60).ok).toBe(true)
    expect(verdict(r, AT1448, ENTRY, 150)).toMatchObject({ ok: false, reason: 'gap' })
  })

  it('nghỉ cuối tuần, nghỉ hằng ngày, Giáng sinh rơi vào thứ Sáu, Năm mới, Thứ Sáu Tuần Thánh, lễ Mỹ đóng sớm: KHÔNG phải lỗ', async () => {
    // Thứ Hai 11/01/2027 01:00 UTC, nến M3 MT5 có cả phiên thứ Sáu trước cuối tuần.
    const mon = U(2027, 1, 11, 1, 0, 15)
    const wk = await viaServer({ now: mon + 3, srcMin: 3, n: 1100, holes: [[U(2027, 1, 8, 22, 0), U(2027, 1, 10, 23, 0)]] })
    expect(verdict(wk, mon, ENTRY, 150).ok).toBe(true)
    // Nghỉ hằng ngày 22:00–23:00 UTC (giờ đông).
    const night = U(2026, 12, 23, 23, 30, 15)
    expect(verdict(await viaServer({ now: night + 3, holes: [[U(2026, 12, 23, 22, 0), U(2026, 12, 23, 23, 0)]] }), night, ENTRY, 120).ok).toBe(true)
    // Cùng 1 giờ thiếu nhưng giữa phiên châu Âu: lỗ.
    const day = U(2026, 12, 23, 11, 30, 15)
    expect(verdict(await viaServer({ now: day + 3, holes: [[U(2026, 12, 23, 10, 0), U(2026, 12, 23, 11, 0)]] }), day, ENTRY, 120)).toMatchObject({ ok: false, reason: 'gap' })
    // 25/12/2026 là thứ Sáu: đóng sớm 24/12 18:45 UTC, mở lại Chủ nhật 27/12 23:00 UTC.
    expect(isMarketBreak(U(2026, 12, 24, 18, 45), U(2026, 12, 27, 23, 0))).toBe(true)
    // 1/1/2027 thứ Sáu: đóng sớm 31/12, mở lại Chủ nhật 3/1.
    expect(isMarketBreak(U(2026, 12, 31, 19, 0), U(2027, 1, 3, 23, 0))).toBe(true)
    // Thứ Sáu Tuần Thánh 2027 (26/3): nghỉ từ thứ Năm 21:00 tới Chủ nhật 22:00 UTC.
    expect(easterSunday(2027)).toBe(U(2027, 3, 28, 0))
    expect(isMarketBreak(U(2027, 3, 25, 21, 0), U(2027, 3, 28, 22, 0))).toBe(true)
    // Thanksgiving 26/11/2026: đóng 18:00, mở 23:00 UTC.
    expect(isMarketBreak(U(2026, 11, 26, 18, 0), U(2026, 11, 26, 23, 0))).toBe(true)
    // Thứ Năm thường cùng giờ: lỗ.
    expect(isMarketBreak(U(2026, 11, 19, 18, 0), U(2026, 11, 19, 23, 0))).toBe(false)
    // Lỗ dài giữa tuần (thứ Ba 02:00 → thứ Tư 02:00): lỗ.
    expect(isMarketBreak(U(2026, 12, 22, 2, 0), U(2026, 12, 23, 2, 0))).toBe(false)
    // Cuối tuần thường (thứ Sáu 21:00 → Chủ nhật 22:00 UTC).
    expect(isMarketBreak(U(2026, 12, 18, 21, 0), U(2026, 12, 20, 22, 0))).toBe(true)
  })

  it('barGaps/historyHole: khung H4 trở lên không kiểm; trục giờ không còn nhảy (lỗ → không vẽ)', () => {
    const m3 = (ts: number[]): Bar[] => ts.map((t) => ({ t, o: 1, h: 2, l: 0.5, c: 1.5 }))
    const base = U(2026, 12, 24, 5, 0)
    const ts = [...Array.from({ length: 20 }, (_, i) => base + i * 180), ...Array.from({ length: 5 }, (_, i) => base + 3600 * 2 + i * 180)]
    expect(barGaps(m3(ts), 3)).toEqual([{ from: base + 20 * 180, to: base + 7200, missing: 20 }])
    expect(historyHole(m3(ts), 3)).toMatchObject({ missing: 20 })
    expect(historyHole(m3(ts.map((t) => Math.floor(t / 14400) * 14400 + (t - base) * 80)), 240)).toBeNull()
  })

  it('ChartService: lỗ ở lần đầu → xin lại (EA đã mở chart, MT4 tải đoạn thiếu) → ảnh gửi; lỗ mọi lần → bỏ ảnh "gap"', async () => {
    const at = AT
    const hole: [number, number] = [at - 3600, at - 1800]
    const a = service([{ holes: [hole] }, { holes: [hole] }, {}])
    try {
      const img = await a.svc.image(a.sid)
      expect(img?.png).not.toBeNull()
      expect(a.calls).toHaveLength(3)
    } finally {
      a.app.close()
    }
    const b = service(Array.from({ length: CHART_FRESH_TRIES }, () => ({ holes: [hole] })))
    try {
      const img = await b.svc.image(b.sid)
      expect(img?.png).toBeNull()
      expect(img?.skip).toBe('gap')
      expect(b.svgs).toEqual([])
    } finally {
      b.app.close()
    }
  })
})

describe('chart-candles: chọn terminal theo nhóm + nút Kiểm tra nến', () => {
  const MAIN = '900001'
  const DEMO = '700777'
  const T3 = '600555'
  const term = (login: string, over: Partial<ChartTerminal> = {}): ChartTerminal => ({ tid: `${login}@Broker`, login, server: 'Broker-Live', ea_ver: '0.11.0', online: true, last_seen: AT, bars_cap: true, platform: 'MT5', ...over })

  it('kiểu ảnh của nhóm: src đổi terminal vẽ ảnh, check "off" tắt kiểm chéo cho riêng nhóm đó', async () => {
    // Chung: vẽ bằng MAIN, kiểm chéo DEMO. Nhóm đặt src = DEMO: vẽ nến DEMO, kiểm chéo không tính chính nó.
    const x = service([[{ login: MAIN, base: ENTRY + 4.5 }, { login: DEMO }]], { main: MAIN, check: [DEMO] })
    try {
      expect(x.svc.sourceFor({ ...(await import('../src/shared/chart-style')).CHART_STYLE_DEFAULT, src: DEMO })).toEqual({ main: DEMO, check: [], off: [] })
      expect(x.svc.sourceFor({ ...(await import('../src/shared/chart-style')).CHART_STYLE_DEFAULT, check: 'off' })).toEqual({ main: MAIN, check: [], off: [] })
      expect(x.svc.sourceFor(undefined)).toEqual({ main: MAIN, check: [DEMO], off: [] })
      const st = { ...(await import('../src/shared/chart-style')).CHART_STYLE_DEFAULT, src: DEMO }
      const img = await x.svc.image(x.sid, st)
      expect(img?.png).not.toBeNull()
    } finally {
      x.app.close()
    }
    // Cùng nến lệch giá như trên nhưng theo cài đặt chung (MAIN + kiểm chéo DEMO): không khớp → bỏ.
    const y = service([[{ login: MAIN, base: ENTRY + 4.5 }, { login: DEMO }]], { main: MAIN, check: [DEMO] })
    try {
      const img = await y.svc.image(y.sid)
      expect(img?.skip).toBe('cross_mismatch')
    } finally {
      y.app.close()
    }
    // Nhóm tắt kiểm chéo: chỉ cần nến MAIN đúng giờ.
    const z = service([[{ login: MAIN }]], { main: MAIN, check: [DEMO] })
    try {
      const st = { ...(await import('../src/shared/chart-style')).CHART_STYLE_DEFAULT, check: 'off' as const }
      expect((await z.svc.image(z.sid, st))?.png).not.toBeNull()
    } finally {
      z.app.close()
    }
  })

  it('kiểm chéo 2 terminal: cả hai phải khớp; một cái có lỗ thì không tính khớp, cái còn lại khớp vẫn gửi', async () => {
    const x = service([[{ login: MAIN }, { login: DEMO, base: ENTRY + 0.3 }, { login: T3, holes: [[AT - 3600, AT - 1800]] }]], { main: MAIN, check: [DEMO, T3] })
    try {
      expect((await x.svc.image(x.sid))?.png).not.toBeNull()
    } finally {
      x.app.close()
    }
    const y = service([[{ login: MAIN }, { login: DEMO, base: ENTRY + 0.3 }, { login: T3, base: ENTRY + 5 }]], { main: MAIN, check: [DEMO, T3] })
    try {
      expect((await y.svc.image(y.sid))?.skip).toBe('cross_mismatch')
    } finally {
      y.app.close()
    }
  })

  it('Kiểm tra nến: mọi terminal trả nến, từng dòng có kết quả + so khớp + tài khoản đã chọn mà không trả', async () => {
    const x = service([[{ login: MAIN, now: AT }, { login: DEMO, now: AT, base: ENTRY + 0.3 }, { login: T3, now: AT, holes: [[AT - 3600, AT - 1800]] }]], { main: MAIN, check: [DEMO, '500444'] }, () => [term(MAIN), term(DEMO, { platform: 'MT4' }), term(T3, { online: false, last_seen: AT - 600 })])
    try {
      const rep = await x.svc.checkNow({ symbol: 'OANDA:XAUUSD', tf: 'm3' })
      expect(rep).toMatchObject({ symbol: 'XAUUSD', tf: 'M3', bars: 60, main: MAIN, check: [DEMO, '500444'], missing: ['500444'] })
      expect(rep.terminals.map((t) => [t.login, t.role, t.ok, t.reason])).toEqual([[MAIN, 'main', true, null], [DEMO, 'check', true, null], [T3, '', false, 'gap']])
      expect(rep.terminals[0]?.last_time).toMatch(/^\d\d:\d\d$/)
      expect(rep.cross).toEqual([{ a: MAIN, b: DEMO, ok: true, detail: 'Khớp' }])
      expect(rep.ok).toBe(true)
      const tv = x.svc.terminalsView()
      expect(tv.main).toBe(MAIN)
      expect(tv.terminals.map((t) => [t.login, t.role, t.platform, t.online])).toEqual([[MAIN, 'main', 'MT5', true], [DEMO, 'check', 'MT4', true], [T3, '', 'MT5', false]])
    } finally {
      x.app.close()
    }
    // Chưa đặt gì: terminal đầu trả nến tốt là "Vẽ ảnh (tự chọn)".
    const y = service([[{ login: DEMO, now: AT }]], { main: '', check: [] }, () => [term(DEMO)])
    try {
      const rep = await y.svc.checkNow({})
      expect(rep.terminals[0]).toMatchObject({ role: 'auto', ok: true })
      expect(rep.ok).toBe(true)
      expect(y.svc.terminalsView().terminals[0]?.role).toBe('auto')
    } finally {
      y.app.close()
    }
  })

  it('API bản cài: GET /api/chart/terminals và POST /api/chart/check chỉ từ chính VPS, check cần header x-ocean-setup; Worker chuyển op terminals/check', async () => {
    const src = readSource('src/server/chart/chart-service.ts')
    for (const s of ["p === '/api/chart/terminals'", "p === '/api/chart/check'", "body.op === 'terminals'", "body.op === 'check'", 'local_only']) expect(src, s).toContain(s)
    const w = readSource('worker/src/chart.ts')
    for (const s of ["op !== 'terminals'", "op !== 'check'", "'/api/chart/remote'", 'cần bản cài 0.2.0']) expect(w, s).toContain(s)
  })

  it('kiểu ảnh: bars/src/check kiểm giá trị, giữ trong chart_style_json; chữ tóm tắt có số nến và nguồn nến', async () => {
    const cs = await import('../src/shared/chart-style')
    expect(cs.parseChartStyleInput({ bars: 90, src: ' 700777 ', check: 'off' })).toMatchObject({ ok: true, value: { bars: 90, src: '700777', check: 'off' } })
    expect(cs.parseChartStyleInput({ bars: 77 }).ok).toBe(false)
    expect(cs.parseChartStyleInput({ src: 'abc' }).ok).toBe(false)
    expect(cs.parseChartStyleInput({ check: 'x' }).ok).toBe(false)
    expect(cs.chartStyleOf({ bars: '120', src: '', check: '' })).toMatchObject({ bars: 120, src: '', check: '' })
    expect(cs.chartStyleOf(cs.chartStyleOfJson(cs.chartStyleJson({ ...cs.CHART_STYLE_DEFAULT, bars: 150, src: '700777', check: 'off' })))).toMatchObject({ bars: 150, src: '700777', check: 'off' })
    expect(cs.chartStyleText({ ...cs.CHART_STYLE_DEFAULT, bars: 90, src: '700777', check: 'off' })).toContain('90 nến')
  })
})

describe('chart-candles: EA mở chart khi lịch sử có lỗ (MT4 chỉ tải/giữ lịch sử của chart đang mở)', () => {
  const mq4 = readSource('ea/OceanRelay.mq4')
  const mq5 = readSource('ea/OceanRelay.mq5')
  it('cả hai: input InpBarsOpenChart (mặc định bật), BarsHasHole + BarsOpenChart (ChartFirst/ChartNext/ChartOpen, mỗi cặp một lần), báo cap mt4/mt5', () => {
    for (const [src, cap] of [[mq4, 'cap=bars,mt4'], [mq5, 'cap=bars,mt5']] as const) {
      expect(src).toMatch(/input bool\s+InpBarsOpenChart = true;/)
      for (const s of ['bool BarsHasHole(MqlRates &r[], int got, int useMin, long off)', 'ChartFirst()', 'ChartNext(id)', 'ChartOpen(sym, per)', 'g_openedCharts', cap]) expect(src, s).toContain(s)
      // EA không tự kết luận "chưa đồng bộ" vì lỗ (ngày lễ/đóng sớm EA không biết hết): Server quyết theo lịch nghỉ.
      expect(src).not.toMatch(/BarsHasHole\([^)]*\)\)\s*\{?\s*synced = false/)
    }
    expect(mq4).toContain('TimeDayOfWeek((datetime)fromUtc)')
  })
})

describe('chart-candles 0.2.1: ảnh xem trước #1354 (nến 0.1.8 lưu có lỗ), 2 MT4 + 1 MT5, tắt Lấy nến, EA cũ', () => {
  const MT4A = '4001'
  const MT4B = '4002'
  const MT5 = '5001'
  const term = (login: string, over: Partial<ChartTerminal> = {}): ChartTerminal => ({ tid: `${login}@Broker`, login, server: 'Broker', ea_ver: '0.11.0', online: true, last_seen: AT, bars_cap: true, platform: 'MT4', ...over })
  const three = () => [term(MT4A), term(MT4B), term(MT5, { ea_ver: '0.12.0', platform: 'MT5' })]

  it('ĐÚNG LỖI ẢNH: xem trước #1354 dùng nến bản 0.1.8 đã lưu (có lỗ 13:05 → 14:45) mà báo "đã kiểm"; nay nến bản cũ lưu bị bỏ, xin lại và kiểm', async () => {
    const app = createApp(baseCfg(), { log: quiet, chartWaitMs: 30, clock: () => AT1448 + 600 })
    try {
      const raw = 'OCEAN VIP | BUY ENTRY | OANDA:XAUUSD | M3 | Entry: 3655.755 | SL: 3651.095 | TP1 40%: 3659.483 | TP2 80%: 3663.211 | TP3 100%: 3665.075'
      app.store.db.prepare("INSERT INTO signals (raw, kind, received_at, dedupe, status) VALUES (?, 'entry', ?, 'd-1354', 'new')").run(raw, AT1448)
      const sid = (app.store.db.prepare('SELECT MAX(id) AS id FROM signals').get() as { id: number }).id
      // Đúng thứ 0.1.8 lưu khi gửi ảnh: nến M3 tới 13:05 rồi từ 14:45, không có cột kiểm (ok), không có sig_at.
      const holed = [...Array.from({ length: 50 }, (_, i) => U(2026, 12, 24, 6, 6) - (50 - i) * 180), ...Array.from({ length: 2 }, (_, i) => U(2026, 12, 24, 7, 45) + i * 180)]
      const json = JSON.stringify(holed.map((t) => [t, 3650, 3651, 3649, 3650.5]))
      app.store.db.prepare("INSERT INTO chart_bars_tf (signal_id, tf_min, bars_json, src, at) VALUES (?, 3, ?, '4001@Broker', ?)").run(sid, json, AT1448 + 5)
      expect(historyHole(JSON.parse(json).map((b: number[]) => ({ t: b[0], o: b[1], h: b[2], l: b[3], c: b[4] })), 3)).not.toBeNull()
      const r = await app.chart.previewPng(undefined)
      expect(r.ok).toBe(true)
      if (!r.ok) return
      // Không còn "có nến từ EA, đã kiểm…": không terminal nào trả lời → không có nến, lý do rõ ràng.
      expect(r.info).toMatchObject({ signal: sid, candles: false, reason: 'no_bars' })
      expect(r.info.from).toBeUndefined()
      expect(app.chart['o'].bars.stored(sid, 'M3')).toBeNull()
      // Nến bản 0.2.1 đã kiểm (ok = 1) thì dùng lại và ghi rõ của terminal nào.
      app.chart['o'].bars.remember(sid, { bars: holed.slice(0, 40).map((t) => ({ t, o: 3650, h: 3651, l: 3649, c: 3650.5 })), tfMin: 3, srcMin: 3, tid: '5001@Broker', login: MT5, at: AT1448 + 5 }, AT1448)
      const r2 = await app.chart.previewPng(undefined)
      expect(r2.ok && r2.info).toMatchObject({ candles: true, from: { login: MT5, src_tf: 3, native: true } })
      expect(app.chart.terminalsView().last).toMatchObject({ signal: sid, login: MT5, srcMin: 3, tfMin: 3 })
    } finally {
      app.close()
    }
  })

  it('Tự động (chưa chọn Vẽ ảnh) với 2 MT4 + 1 MT5: chờ cả 3 terminal, vẽ nến MT5 (M3 thật) dù MT4 trả trước', async () => {
    const x = service([[{ login: MT4A }, { login: MT4B }, { login: MT5, srcMin: 3, n: 90 }]], { main: '', check: [] }, three)
    try {
      const img = await x.svc.image(x.sid)
      expect(img?.png).not.toBeNull()
      expect(x.wants[0]).toMatchObject({ need: 3 })
      expect(x.remembered).toEqual([expect.objectContaining({ login: MT5, srcMin: 3 })])
    } finally {
      x.app.close()
    }
    // MT5 có lỗ (vừa mất kết nối) → tự dùng MT4 (gộp từ M1) đúng giờ, không bỏ ảnh.
    const y = service([[{ login: MT4A }, { login: MT5, srcMin: 3, n: 90, holes: [[AT - 3600, AT - 1800]] }]], { main: '', check: [] }, three)
    try {
      expect((await y.svc.image(y.sid))?.png).not.toBeNull()
      expect(y.remembered).toEqual([expect.objectContaining({ login: MT4A, srcMin: 1 })])
    } finally {
      y.app.close()
    }
  })

  it('tắt Lấy nến: câu trả lời của terminal đó bị bỏ (và chỉ còn nó thì không có ảnh); không tính vào số terminal phải chờ', async () => {
    const x = service(Array.from({ length: CHART_FRESH_TRIES }, () => [{ login: MT4A }]), { main: '', check: [], off: [MT4A] }, three)
    try {
      const img = await x.svc.image(x.sid)
      expect(img?.png).toBeNull()
      expect(img?.skip).toBe('no_bars')
      expect(x.wants[0]).toMatchObject({ need: 2 })
      expect(x.svc.terminalList().map((t) => [t.login, t.role])).toEqual([[MT4A, 'off'], [MT4B, 'auto'], [MT5, 'auto']])
    } finally {
      x.app.close()
    }
  })

  it('Kiểm tra nến: liệt kê cả terminal tắt Lấy nến và terminal EA cũ không gửi nến (0.6.0), báo terminal nào sẽ vẽ (MT5 nến M3 thật)', async () => {
    const terms = () => [...three(), term('3001', { ea_ver: '0.6.0', platform: '', bars_cap: false })]
    const x = service([[{ login: MT4A, now: AT }, { login: MT5, now: AT, srcMin: 3, n: 90 }]], { main: '', check: [], off: [MT4B] }, terms)
    try {
      const rep = await x.svc.checkNow({ symbol: 'XAUUSD', tf: 'M3' })
      expect(rep.drawn_by).toMatchObject({ login: MT5, src_tf: 3, native: true })
      expect(rep.off).toEqual([MT4B])
      const row = (l: string) => rep.terminals.find((t) => t.login === l)
      expect(row(MT5)).toMatchObject({ role: 'auto', ok: true, native: true, platform: 'MT5', ea_ver: '0.12.0', ea_current: true })
      expect(row(MT4A)).toMatchObject({ role: '', ok: true, native: false, src_tf: 1, platform: 'MT4' })
      expect(row(MT4B)).toMatchObject({ role: 'off', ok: false, reason_text: 'Đã tắt lấy nến' })
      expect(row('3001')).toMatchObject({ ok: false, reason_text: 'EA không gửi nến (EA cũ)', ea_ver: '0.6.0', ea_current: false })
      expect(rep.ok).toBe(true)
    } finally {
      x.app.close()
    }
  })

  it('bản cài thật: terminal tắt Lấy nến không nhận yêu cầu nến; cài đặt chartOff kiểm, lưu, đồng bộ Worker', async () => {
    expect(normalizeVsEdit({ chartOff: '4002, 4002, 3001' })).toEqual({ ok: true, value: { chartOff: ['4002', '3001'] }, remove: [] })
    expect(normalizeVsEdit({ chartOff: 'abc' }).ok).toBe(false)
    expect(normalizeVsEdit({ chartOff: null })).toMatchObject({ ok: true, remove: ['chartOff'] })
    expect(sanitizeVsPart({ v: { chartOff: ['4002'] }, at: { chartOff: 5 }, eff: { accounts: [], chartOff: ['4002', 'x'] } })?.eff).toMatchObject({ chartOff: ['4002'] })
    const app = createApp(baseCfg({ chartOff: ['4002'] }), { log: quiet, chartWaitMs: 200 })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    try {
      const ping = async (login: string) => (await (await fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ tid: `${login}@B`, login, server: 'B', acks: [], bars_cap: true }) })).json()) as { bars_req?: unknown[] }
      await ping('4001')
      await ping('4002')
      const p = app.chart.checkNow({})
      await new Promise((r) => setTimeout(r, 20))
      expect((await ping('4001')).bars_req?.length).toBe(1)
      expect((await ping('4002')).bars_req).toBeUndefined()
      const rep = await p
      expect(rep.terminals.find((t) => t.login === '4002')).toMatchObject({ role: 'off', reason_text: 'Đã tắt lấy nến' })
    } finally {
      app.close()
    }
  })
})

describe('chart-candles: chữ TP/SL không đè nhau (ảnh 14:48: TP2 và TP3 sát nhau)', () => {
  it('TP3 sát TP2: bỏ chữ TP3 trong hộp (giá vẫn ở trục phải); bình thường đủ 4 chữ', async () => {
    const { positionChartSvg } = await import('../src/server/chart/position-chart')
    const at = U(2026, 12, 24, 7, 48)
    const e = 4352.5
    const bars: Bar[] = Array.from({ length: 80 }, (_, i) => {
      const t = Math.floor(at / 180) * 180 - (79 - i) * 180
      const o = e - 4 + i * 0.05
      return { t, o, h: o + 0.6, l: o - 0.6, c: o + 0.1 }
    })
    const tags = (svg: string) => (svg.match(/font-size="11.5" font-weight="700"/g) ?? []).length
    const base = { side: 'buy' as const, symbol: 'XAUUSD', tf: 'M3', entry: e, sl: e - 6.07, tp1: e + 4.856, tp2: e + 9.712, tp3: e + 12.14, digits: 3, at }
    expect(tags(positionChartSvg(base, bars, { tz: 420 }))).toBe(4)
    const tight = positionChartSvg({ ...base, tp3: e + 10.1 }, bars, { tz: 420 })
    expect(tags(tight)).toBe(3)
    // Số nến trước Entry theo nhóm: 30 nến thì khung nhìn bắt đầu muộn hơn 60 nến (không lỗi khi ít hơn số nến có).
    expect(positionChartSvg(base, bars, { tz: 420, before: 30 })).not.toEqual(positionChartSvg(base, bars, { tz: 420, before: 60 }))
  })
})

/** Kiểu cho BarsMeta dùng trong test (giữ import). */
export type _M = BarsMeta
