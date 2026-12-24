import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseBars } from '../src/gateway/gateway'
import { type App, createApp } from '../src/server/app'
import { type BarsResult, ChartBars } from '../src/server/chart/bars'
import { CHART_FRESH_TRIES, ChartService } from '../src/server/chart/chart-service'
import { TelegramPush } from '../src/server/telegram-push'
import { localTgResolver } from '../src/server/telegram-routes'
import { type BarsMeta, CHART_TICK_MAX_AGE, barsMetaOf, checkChartBars } from '../src/shared/chart'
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
  const histEnd = o.histEnd ?? now
  const bnow = now + brokerOff
  const off = o.oldEa ? Math.round((bnow - vps) / 900) * 900 : Math.round((bnow - vps) / 1800) * 1800
  const rows: string[] = []
  const lastB = Math.floor((histEnd + brokerOff) / span) * span
  let p = (o.base ?? ENTRY) - 3
  for (let i = n - 1; i >= 0; i--) {
    const tb = lastB - i * span
    const op = p
    const c = op + Math.sin(i / 7) * 0.35 + 0.012
    rows.push(`${tb - off},${op.toFixed(3)},${(Math.max(op, c) + 0.3).toFixed(3)},${(Math.min(op, c) - 0.3).toFixed(3)},${c.toFixed(3)}`)
    p = c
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
  const id = hub.forTerminal('t1')[0]?.id as number
  const gw = parseBars(eaAnswer(id, o))
  expect(gw && 'items' in gw).toBe(true)
  expect(hub.accept('t1', gw)).toBe(true)
  const r = await p
  db.close()
  return r as BarsResult
}
const verdict = (r: BarsResult, sigAt = AT, entry = ENTRY) =>
  checkChartBars({ bars: r.bars, tfMin: r.tfMin, srcMin: r.srcMin ?? r.tfMin, srcLast: r.srcLast ?? 0, meta: r.meta, recvAt: r.at }, { at: sigAt, entry })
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
    expect(verdict(old, sigVps)).toMatchObject({ ok: false, reason: 'stale' })
  })

  it('nến lấy TRƯỚC lúc tín hiệu (câu trả lời cũ) → chặn', async () => {
    const v = verdict(await viaServer({ now: AT - 120 }))
    expect(v).toMatchObject({ ok: false, reason: 'old_snapshot' })
  })

  it('EA cũ (không có @): nến mới → qua; lịch sử cũ → chặn; nến ở tương lai (giờ sàn sai) → chặn', async () => {
    expect(verdict(await viaServer({ oldEa: true })).ok).toBe(true)
    expect(verdict(await viaServer({ oldEa: true, histEnd: AT - 18 * 60 }))).toMatchObject({ ok: false, reason: 'stale' })
    // EA cũ trừ sai 1 giờ (VPS đặt sai múi giờ nửa giờ...): nến nằm 1 giờ sau giờ VPS.
    expect(verdict(await viaServer({ oldEa: true, recvVps: AT - 3600 }), AT - 3600)).toMatchObject({ ok: false, reason: 'future' })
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

describe('chart-candles: ChartService xin lại rồi BỎ ảnh nếu nến không đúng giờ', () => {
  function service(answers: (Opt | null)[]) {
    const app = createApp(baseCfg(), { log: quiet })
    const svgs: string[] = []
    const calls: number[] = []
    const remembered: { last: number; sigAt?: number }[] = []
    const fake = {
      stored: () => null,
      fetch: async () => {
        calls.push(calls.length + 1)
        const o = answers.shift()
        return o ? viaServer(o) : null
      },
      remember: (_id: number, r: BarsResult, sigAt?: number) => void remembered.push({ last: r.bars[r.bars.length - 1]?.t ?? 0, sigAt }),
    } as unknown as ChartBars
    const svc = new ChartService({ db: app.store.db, log: quiet, bars: fake, routes: () => [], format: () => undefined, render: async (svg) => (svgs.push(svg), new Uint8Array([1])), clock: () => AT, retryGapMs: 1 })
    const raw = `OCEAN VIP | BUY ENTRY | OANDA:XAUUSD | M3 | Entry: ${ENTRY} | SL: 3643.025 | TP1 40%: 3653.951 | TP2 80%: 3658.807 | TP3 100%: 3661.235`
    app.store.db.prepare("INSERT INTO signals (raw, kind, received_at, dedupe, status) VALUES (?, 'entry', ?, 'd-' || abs(random()), 'new')").run(raw, AT)
    const sid = (app.store.db.prepare('SELECT MAX(id) AS id FROM signals').get() as { id: number }).id
    return { app, svc, svgs, calls, remembered, sid }
  }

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
      expect(x.remembered).toEqual([{ last: Math.floor(AT / 180) * 180, sigAt: AT }])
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

  async function setup() {
    const tg = fakeTg()
    const svgs: string[] = []
    app = createApp(baseCfg({ syncKey: SYNC_KEY }), { log: { ...quiet, warn: (m: string) => process.env.DBG && console.log('WARN', m) }, chartWaitMs: 400, chartRetryGapMs: 30, telegramFetch: tg.fetchFn, renderPng: async (svg) => (svgs.push(svg), new Uint8Array([0x89, 0x50, 0x4e, 0x47])) })
    await new Promise<void>((r) => app?.server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const bot = app.telegram.createBot({ name: 'A', token: TOKEN })
    if (!bot.ok) throw new Error('bot')
    const chat = app.telegram.createChat({ name: 'VIP', chat_id: '-1001234567890', bot: bot.id, chart: true })
    if (!chat.ok) throw new Error('chat')
    const a = app
    const push = new TelegramPush({ db: a.store.db, log: quiet, resolver: localTgResolver(() => a.telegram), worker: () => null, fetchFn: tg.fetchFn, autoKick: false, onEntrySent: (x) => a.chart.entrySent(x) })
    // Gateway thật gửi `bars` đã đọc (parseBars) lên /api/gw/ping: giả lập đúng như vậy.
    const ping = async (bars?: string) => {
      const body: Record<string, unknown> = { tid: '123@Broker', login: '123', server: 'Broker', acks: [], bars_cap: true }
      if (bars) body.bars = parseBars(bars)
      const res = await fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return (await res.json()) as { bars_req?: { id: number; tf: string }[] }
    }
    return { tg, svgs, push, ping }
  }
  const RAW = (e: number) => `OCEAN VIP | BUY ENTRY | OANDA:XAUUSD | M3 | Entry: ${e.toFixed(3)} | SL: ${(e - 6.07).toFixed(3)} | TP1 40%: ${(e + 4.856).toFixed(3)} | TP2 80%: ${(e + 9.712).toFixed(3)} | TP3 100%: ${(e + 12.14).toFixed(3)}`

  /** EA trả lời mọi yêu cầu nến còn chờ bằng `o` (giờ thật = giờ máy test). */
  async function answerAll(ping: (b?: string) => Promise<{ bars_req?: { id: number; tf: string }[] }>, o: (now: number) => Opt) {
    const r = await ping()
    for (const q of r.bars_req ?? []) await ping(eaAnswer(q.id, o(Math.floor(Date.now() / 1000))))
    return (r.bars_req ?? []).length
  }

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

describe('chart-candles: EA MT4 0.10.0 / MT5 0.11.0', () => {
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

/** Kiểu cho BarsMeta dùng trong test (giữ import). */
export type _M = BarsMeta
