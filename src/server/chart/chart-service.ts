import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { type Bar, CHART_BARS_WAIT_MS, CHART_MAX_AGE_SEC, bareSymbol, barsReachSignal, tfMinutes } from '../../shared/chart'
import { type ChartStyle, chartStyleKey, chartStyleOf, chartTfFor, parseChartStyleInput, sideText } from '../../shared/chart-style'
import { SKEW_SEC, safeEqual, signBody } from '../../shared/hmac'
import { type EntrySignal, parseAlert } from '../../shared/parse'
import { type TgOutcome, type TgRoute, backoffSec, escapeHtml, tgSendPhoto } from '../../shared/telegram-push'
import type { TgFormat } from '../../shared/tg-format'
import { isZlKey, zlChatOfKey, zlSendPhoto } from '../../shared/zalo'
import type { Logger } from '../log'
import { svgToPng } from '../png'
import type { BarsResult, ChartBars } from './bars'
import { type ChartSignal, decimalsOf, positionChartSvg } from './position-chart'

/** Giờ:phút theo múi giờ (phút lệch UTC). */
const fmtClock = (t: number, tz: number): string => new Date((t + tz * 60) * 1000).toISOString().slice(11, 16)

/**
 * Ảnh chart vị thế gửi kèm tin Entry (bản 0.1.7, chart-capture). Chỉ chạy trên VPS (đường chính); Worker dự phòng chỉ gửi chữ.
 *
 * Thứ tự để tin Entry KHÔNG BAO GIỜ chậm vì ảnh:
 *  1. Tín hiệu Entry về: bắt đầu xin nến của EA ngay (prefetch), song song với việc giao cho EA và gửi tin chữ.
 *  2. Tin chữ Entry gửi như cũ (đường đẩy Telegram/Zalo không chờ gì của ảnh). Gửi xong (hoặc Worker đã gửi thay) mà nhóm bật "Ảnh chart"
 *     thì lập một lượt gửi ảnh (bảng chart_outbox).
 *  3. Ảnh dựng một lần cho mỗi tín hiệu (chờ nến tối đa CHART_BARS_WAIT_MS, không có thì vẽ không nến), gửi vào từng nhóm:
 *     Telegram trả lời (reply) đúng tin Entry vừa gửi, Zalo gửi ngay sau tin Entry. Quá CHART_MAX_AGE_SEC thì bỏ.
 *  4. Không biết Telegram/Zalo đã nhận ảnh chưa (hết giờ giữa chừng) thì KHÔNG gửi lại (ảnh trùng phiền hơn thiếu ảnh). Lỗi tạm thời (429, 5xx) thì thử lại.
 */

type HttpHelpers = { json: (res: ServerResponse, code: number, body: unknown) => void; readBody: (req: IncomingMessage, max?: number) => Promise<string>; local: boolean }

export type ChartServiceOptions = {
  db: DatabaseSync
  log: Logger
  bars: ChartBars
  /** Các nhóm đang nhận tín hiệu (cùng nguồn với đường đẩy Telegram/Zalo). */
  routes: () => TgRoute[]
  /** Định dạng chung (múi giờ, tên thương hiệu). */
  format: () => TgFormat | undefined
  fetchFn?: () => typeof fetch
  clock?: () => number
  /** SVG → PNG (mặc định resvg đóng kèm). */
  render?: (svg: string) => Promise<Uint8Array>
  /** Khóa riêng của VPS để kiểm chữ ký trang Worker (/api/chart/remote). */
  syncKey?: () => string
  intervalMs?: number
  /** Chờ nến của EA tối đa (ms), mặc định CHART_BARS_WAIT_MS (test rút ngắn). */
  waitMs?: number
  /** Kiểu ảnh đã lưu của một nhóm (kể cả nhóm đang tắt / chưa gán bot), cho nút xem trước. */
  styleOf?: (group: string) => ChartStyle | undefined
}

type Row = { signal_id: number; chat: string; grp: string; reply_to: number | null; state: string; tries: number; next_at: number; created: number }
type Img = { png: Uint8Array; candles: boolean; at: number; tf: string }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chart_outbox (
  signal_id INTEGER NOT NULL,            -- signals.id (tin Entry)
  chat TEXT NOT NULL,                    -- chat_id Telegram / 'zl:<id>' Zalo thật đã nhận tin Entry
  grp TEXT NOT NULL,                     -- mã nhóm của phần quản lý
  reply_to INTEGER,                      -- message_id tin Entry (Telegram trả lời vào đó)
  state TEXT NOT NULL DEFAULT 'pending', -- pending | sent | failed | expired | unknown
  tries INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,
  message_id INTEGER,
  candles INTEGER,                       -- 1 = ảnh có nến, 0 = chưa có nến (EA chưa gửi)
  error TEXT,
  created INTEGER NOT NULL,              -- giờ nhận tín hiệu
  updated INTEGER NOT NULL,
  PRIMARY KEY (signal_id, chat)
);
CREATE INDEX IF NOT EXISTS chart_outbox_due ON chart_outbox (state, next_at);`

/** Giữ lượt gửi ảnh chừng này (giây). */
const KEEP_SEC = 7 * 86400

export class ChartService {
  private timer: NodeJS.Timeout | null = null
  private running = false
  private again = false
  /** Ảnh đã dựng theo (tín hiệu, kiểu ảnh): các nhóm cùng kiểu dùng chung một ảnh. */
  private imgs = new Map<string, Promise<Img | null>>()
  private lastCleanup = 0
  sent = 0
  lastError = ''

  constructor(private readonly o: ChartServiceOptions) {
    o.db.exec(SCHEMA)
  }

  private get now(): number {
    return (this.o.clock ?? (() => Math.floor(Date.now() / 1000)))()
  }
  private get f(): typeof fetch {
    return this.o.fetchFn?.() ?? fetch
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), this.o.intervalMs ?? 1500)
    this.timer.unref()
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Có nhóm nào bật ảnh chart nhận symbol này không. */
  private wanted(symbol: string | null): boolean {
    try {
      return this.o.routes().some((r) => r.chart === true && (r.symbols.length === 0 || (symbol !== null && r.symbols.some((x) => bareSymbol(x) === bareSymbol(symbol)))))
    } catch {
      return false
    }
  }

  /** Tín hiệu vừa lưu (Server.onSignal): Entry + có nhóm bật ảnh chart → bắt đầu xin nến và dựng ảnh ngay, không chờ ai. */
  prefetch(signalId: number): void {
    const s = this.signal(signalId)
    if (!s || !this.wanted(s.sig.symbol)) return
    // Mỗi kiểu ảnh của các nhóm bật ảnh chart (khung nến khác nhau thì xin nến khác nhau).
    const styles = new Map<string, ChartStyle>()
    try {
      for (const r of this.o.routes()) if (r.chart === true) styles.set(chartStyleKey(chartStyleOf(r.chartStyle)), chartStyleOf(r.chartStyle))
    } catch {
      /* đọc nhóm lỗi: dựng kiểu mặc định */
    }
    if (styles.size === 0) styles.set('', chartStyleOf(undefined))
    for (const st of styles.values()) void this.image(signalId, st)
  }

  /** Đường đẩy vừa gửi xong tin Entry (hoặc Worker đã gửi thay): nhóm bật ảnh chart thì lập lượt gửi ảnh. */
  entrySent(x: { signalId: number; chat: string; grp: string; messageId: number | null; route: TgRoute | undefined; created: number }): void {
    if (!x.route || x.route.chart !== true) return
    const now = this.now
    if (now - x.created > CHART_MAX_AGE_SEC) return
    this.o.db
      .prepare("INSERT OR IGNORE INTO chart_outbox (signal_id, chat, grp, reply_to, state, tries, next_at, created, updated) VALUES (?,?,?,?,'pending',0,0,?,?)")
      .run(x.signalId, x.chat, x.grp, x.messageId, x.created, now)
    void this.image(x.signalId, x.route.chartStyle)
    this.kick()
  }

  kick(): void {
    if (this.running) {
      this.again = true
      return
    }
    setImmediate(() => void this.tick())
  }

  /** Tín hiệu Entry đã lưu → dữ liệu vẽ. */
  private signal(id: number): { sig: ChartSignal; at: number; raw: string } | null {
    const r = this.o.db.prepare("SELECT id, raw, received_at FROM signals WHERE id = ? AND kind = 'entry'").get(id) as { id: number; raw: string; received_at: number } | undefined
    if (!r) return null
    const p = parseAlert(r.raw)
    if (p.kind !== 'entry') return null
    return { sig: toChartSignal(p, r.raw, r.received_at), at: r.received_at, raw: r.raw }
  }

  /**
   * Ảnh của một tín hiệu theo kiểu ảnh của nhóm (dựng một lần cho mỗi kiểu, các nhóm cùng kiểu dùng chung).
   * null = không dựng được (đã ghi log).
   */
  image(signalId: number, style?: ChartStyle, waitMs = this.o.waitMs ?? CHART_BARS_WAIT_MS): Promise<Img | null> {
    const st = chartStyleOf(style)
    const key = `${signalId}|${chartStyleKey(st)}`
    let p = this.imgs.get(key)
    if (!p) {
      p = this.build(signalId, st, key, waitMs)
      this.imgs.set(key, p)
      if (this.imgs.size > 60) this.imgs.delete(this.imgs.keys().next().value as string)
    }
    return p
  }

  private async build(signalId: number, style: ChartStyle, key: string, waitMs: number): Promise<Img | null> {
    try {
      const s = this.signal(signalId)
      if (!s) return null
      const tf = chartTfFor(style, s.sig.tf)
      const bars = await this.barsFor(signalId, s.sig, tf, waitMs)
      const png = await this.draw(s.sig, bars, style, tf)
      return { png, candles: bars !== null, at: this.now, tf }
    } catch (e) {
      this.lastError = `ảnh chart #${signalId}: ${String((e as Error)?.message ?? e).slice(0, 160)}`
      this.o.log.warn(this.lastError)
      // Lần sau (nhóm khác / xem trước) thử dựng lại.
      this.imgs.delete(key)
      return null
    }
  }

  /**
   * Nến cho ảnh: khung `tf` (khung của tín hiệu, hoặc khung nhóm chọn), chỉ phần tới lúc vào lệnh.
   * Nến phải "tới" lúc tín hiệu (barsReachSignal): bản nhớ đệm cũ không dùng; EA trả lịch sử cũ (terminal chưa đồng bộ) thì xin lại một lần.
   * Vẫn cũ sau lần xin lại thì vẽ nến đó nhưng hộp vị thế đặt đúng giờ tín hiệu và ghi chú giờ nến cuối (không giả là nến mới).
   */
  private async barsFor(signalId: number, sig: ChartSignal, tf: string, waitMs: number): Promise<Bar[] | null> {
    const stored = this.o.bars.stored(signalId, tf)
    if (stored) return stored.bars
    const tfMin = tfMinutes(tf) ?? 1
    const upto = (r: BarsResult | null) => (r ? r.bars.filter((b) => b.t <= sig.at) : [])
    let r = await this.o.bars.fetch(sig.symbol, tf, waitMs)
    if (!r) {
      // EA chậm: bản nhớ đệm chỉ dùng nếu nến của nó tới được lúc tín hiệu.
      const c = this.o.bars.cached(sig.symbol, tf, 900)
      if (c && barsReachSignal(upto(c), sig.at, tfMin)) r = c
    }
    if (r && !barsReachSignal(upto(r), sig.at, tfMin)) {
      const last = r.bars[r.bars.length - 1]?.t ?? 0
      this.o.log.warn(`ảnh chart #${signalId}: nến ${bareSymbol(sig.symbol)} ${tf} của EA dừng ở ${new Date(last * 1000).toISOString().slice(11, 16)} UTC, tín hiệu lúc ${new Date(sig.at * 1000).toISOString().slice(11, 16)} UTC (lịch sử terminal chưa đồng bộ?): xin lại`)
      const again = await this.o.bars.fetch(sig.symbol, tf, waitMs)
      if (again && (barsReachSignal(upto(again), sig.at, tfMin) || (again.bars[again.bars.length - 1]?.t ?? 0) > last)) r = again
    }
    if (!r) {
      this.o.log.info(`ảnh chart #${signalId}: EA chưa gửi nến ${bareSymbol(sig.symbol)} ${tf} (vẽ ảnh không có nến)`)
      return null
    }
    // Chỉ giữ nến tới lúc vào lệnh (nến sau đó có khi đến từ lần xin muộn hơn).
    const kept = upto(r)
    if (kept.length === 0) return null
    if (!barsReachSignal(kept, sig.at, tfMin)) this.o.log.warn(`ảnh chart #${signalId}: vẫn chỉ có nến cũ, ảnh ghi rõ giờ nến cuối`)
    else
      try {
        // Chỉ lưu nến tới đúng lúc tín hiệu (xem trước vẽ lại đúng ảnh); nến cũ thì lần sau xin lại.
        this.o.bars.remember(signalId, { ...r, bars: kept })
      } catch {
        /* lưu cho xem trước lỗi không làm hỏng ảnh */
      }
    return kept
  }

  private async draw(sig: ChartSignal, bars: Bar[] | null, style?: ChartStyle, tf?: string): Promise<Uint8Array> {
    const fmt = this.o.format()
    const chartTf = String(tf || sig.tf).toUpperCase()
    const svg = positionChartSvg(sig, bars, {
      tz: fmt?.tz ?? 420,
      brand: fmt?.brand || 'OCEAN VIP',
      style: chartStyleOf(style),
      chartTf,
      note: !bars
        ? 'No candle data from the EA yet · levels at the signal prices'
        : barsReachSignal(bars, sig.at, tfMinutes(chartTf) ?? 1)
          ? `Candles: MT4/MT5 broker feed · ${chartTf}`
          : `Candles: MT4/MT5 broker feed · ${chartTf} · EA data ends ${fmtClock((bars[bars.length - 1] as Bar).t, fmt?.tz ?? 420)}`,
    })
    return (this.o.render ?? svgToPng)(svg)
  }

  async tick(): Promise<void> {
    if (this.running) {
      this.again = true
      return
    }
    this.running = true
    try {
      do {
        this.again = false
        await this.round()
      } while (this.again)
    } catch (e) {
      this.o.log.error(`ảnh chart: ${String(e).slice(0, 200)}`)
    } finally {
      this.running = false
    }
  }

  private set(r: Row, f: Record<string, unknown>, now: number): void {
    const cols = Object.keys(f)
    this.o.db.prepare(`UPDATE chart_outbox SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated = ? WHERE signal_id = ? AND chat = ?`).run(...(cols.map((c) => f[c]) as never[]), now, r.signal_id, r.chat)
  }

  private async round(): Promise<void> {
    const now = this.now
    this.cleanup(now)
    const due = this.o.db.prepare("SELECT * FROM chart_outbox WHERE state = 'pending' AND next_at <= ? ORDER BY signal_id ASC LIMIT 20").all(now) as Row[]
    for (const r of due) {
      if (this.now - r.created > CHART_MAX_AGE_SEC) {
        this.set(r, { state: 'expired', error: 'expired' }, this.now)
        continue
      }
      let route: TgRoute | undefined
      try {
        route = this.o.routes().find((x) => x.group === r.grp)
      } catch {
        route = undefined
      }
      if (!route || route.chart !== true) {
        this.set(r, { state: 'failed', error: 'chart_off' }, this.now)
        continue
      }
      const img = await this.image(r.signal_id, route.chartStyle)
      if (!img) {
        this.set(r, { state: 'failed', error: 'render' }, this.now)
        continue
      }
      const s = this.signal(r.signal_id)
      if (!s) {
        this.set(r, { state: 'failed', error: 'signal_deleted' }, this.now)
        continue
      }
      const out = await this.sendOne(route, r, img, s.sig)
      const t = this.now
      if (out.kind === 'ok') {
        this.sent++
        this.set(r, { state: 'sent', message_id: out.messageId, candles: img.candles ? 1 : 0, error: null, tries: r.tries + 1 }, t)
        this.o.log.info(`ảnh chart: đã gửi #${r.signal_id} vào ${r.chat}${img.candles ? '' : ' (chưa có nến)'}`)
      } else if (out.kind === 'retry') {
        this.set(r, { tries: r.tries + 1, next_at: t + Math.max(out.after, backoffSec(r.tries + 1)), error: out.error }, t)
      } else if (out.kind === 'unknown') {
        // Có thể đã tới nhóm: không gửi lại để khỏi trùng ảnh.
        this.set(r, { state: 'unknown', error: out.error, tries: r.tries + 1 }, t)
        this.lastError = `ảnh chart ${r.chat}: ${out.error}`
      } else {
        const error = out.kind === 'fatal' ? out.error : 'migrate'
        this.set(r, { state: 'failed', error, tries: r.tries + 1 }, t)
        this.lastError = `ảnh chart ${r.chat}: ${error}`
        this.o.log.warn(`ảnh chart: không gửi được #${r.signal_id} vào ${r.chat}: ${error}`)
      }
    }
  }

  private async sendOne(route: TgRoute, r: Row, img: Img, sig: ChartSignal): Promise<TgOutcome> {
    const head = chartCaption(sig, chartStyleOf(route.chartStyle), img.tf)
    const sym = bareSymbol(sig.symbol)
    const file = `chart-${sym.toLowerCase()}-${r.signal_id}.png`
    if (route.channel === 'zl' || isZlKey(r.chat)) {
      const out = await zlSendPhoto(this.f, route.token, zlChatOfKey(r.chat), img.png, `📊 ${head}`, { filename: file })
      return out.kind === 'ok' ? { kind: 'ok', messageId: out.messageId, chat: r.chat } : out
    }
    return tgSendPhoto(this.f, route.token, r.chat, img.png, `📊 <b>${escapeHtml(head)}</b>`, { thread: route.thread, filename: file, replyTo: r.reply_to })
  }

  private cleanup(now: number): void {
    if (now - this.lastCleanup < 3600) return
    this.lastCleanup = now
    this.o.db.prepare("DELETE FROM chart_outbox WHERE created < ? AND state <> 'pending'").run(now - KEEP_SEC)
  }

  /** Trạng thái ảnh chart các tín hiệu (giao diện). */
  statusFor(ids: number[]): { signal_id: number; chat: string; state: string; candles: number | null; error: string | null }[] {
    if (ids.length === 0) return []
    return this.o.db.prepare(`SELECT signal_id, chat, state, candles, error FROM chart_outbox WHERE signal_id IN (${ids.map(() => '?').join(',')})`).all(...ids) as never
  }

  /** Tín hiệu Entry gần nhất (cho nút xem trước). */
  latestEntry(): number | null {
    const r = this.o.db.prepare("SELECT id FROM signals WHERE kind = 'entry' ORDER BY id DESC LIMIT 1").get() as { id: number } | undefined
    return r?.id ?? null
  }

  /** Kiểu ảnh để xem trước: kiểu đã lưu của nhóm (nếu biết) + phần giao diện gửi lên (chưa lưu cũng được). Sai = lỗi tiếng Việt. */
  previewStyle(q: { group?: unknown; style?: unknown }): { ok: true; style: ChartStyle } | { ok: false; error: string } {
    let base: ChartStyle | undefined
    if (typeof q.group === 'string' && q.group) {
      try {
        base = this.o.routes().find((r) => r.group === q.group)?.chartStyle
      } catch {
        base = undefined
      }
      if (!base) base = this.o.styleOf?.(q.group)
    }
    if (q.style === undefined || q.style === null || q.style === '') return { ok: true, style: chartStyleOf(base) }
    const r = parseChartStyleInput(q.style, chartStyleOf(base))
    return r.ok ? { ok: true, style: r.value } : { ok: false, error: r.error }
  }

  /**
   * Ảnh xem trước từ tín hiệu Entry gần nhất theo kiểu ảnh `style` của nhóm (không gửi gì). Dùng nến đã lưu của tín hiệu đó (đúng khung);
   * chưa có thì xin EA (chờ tối đa 6 giây). Chưa có tín hiệu nào thì vẽ bằng tín hiệu mẫu.
   */
  async previewPng(style?: ChartStyle): Promise<{ ok: true; png: Uint8Array; info: { signal: number | null; sample: boolean; candles: boolean; symbol: string; tf: string; chart_tf: string; side: string; at: number; style: ChartStyle } } | { ok: false; error: string }> {
    const st = chartStyleOf(style)
    try {
      const id = this.latestEntry()
      if (id === null) {
        const sig = sampleSignal(this.now)
        const tf = chartTfFor(st, sig.tf)
        const png = await this.draw(sig, null, st, tf)
        return { ok: true, png, info: { signal: null, sample: true, candles: false, symbol: sig.symbol, tf: sig.tf, chart_tf: tf, side: sig.side, at: sig.at, style: st } }
      }
      const s = this.signal(id)
      if (!s) return { ok: false, error: 'Không đọc được tín hiệu Entry gần nhất.' }
      const tf = chartTfFor(st, s.sig.tf)
      const stored = this.o.bars.stored(id, tf)
      let bars: Bar[] | null = stored?.bars ?? null
      if (!bars) {
        // Tín hiệu cũ chưa có nến lưu ở khung này: xin nến hiện tại của EA; chỉ dùng phần tới lúc vào lệnh (tín hiệu quá cũ thì nến không còn khớp → vẽ không nến).
        const r = (await this.o.bars.fetch(s.sig.symbol, tf, this.o.waitMs ?? CHART_BARS_WAIT_MS)) ?? this.o.bars.cached(s.sig.symbol, tf, 900)
        const upto = r?.bars.filter((b) => b.t <= s.at) ?? []
        bars = upto.length >= 10 ? upto : null
      }
      const png = await this.draw(s.sig, bars, st, tf)
      return { ok: true, png, info: { signal: id, sample: false, candles: bars !== null, symbol: bareSymbol(s.sig.symbol), tf: s.sig.tf, chart_tf: tf, side: s.sig.side, at: s.at, style: st } }
    } catch (e) {
      return { ok: false, error: `Không dựng được ảnh chart: ${String((e as Error)?.message ?? e).slice(0, 160)}` }
    }
  }

  /**
   * /api/chart/preview (trang bản cài, chỉ từ chính VPS; `?group=<id>&style=<JSON>`) và /api/chart/remote (trang Worker, ký HMAC;
   * thân `{op:'preview', group?, style?}`). Trả true nếu đã xử lý.
   */
  async http(req: IncomingMessage, res: ServerResponse, p: string, h: HttpHelpers): Promise<boolean> {
    if (p !== '/api/chart/preview' && p !== '/api/chart/remote') return false
    const send = async (r: Awaited<ReturnType<ChartService['previewPng']>>) => {
      if (!r.ok) return h.json(res, 500, { ok: false, error: r.error })
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-ocean-chart': JSON.stringify(r.info) })
      res.end(r.png)
    }
    if (p === '/api/chart/preview') {
      if (!h.local) return h.json(res, 403, { error: 'local_only' }), true
      if ((req.method ?? 'GET') !== 'GET') return h.json(res, 405, { error: 'method_not_allowed' }), true
      const url = new URL(req.url ?? '/', 'http://local')
      let style: unknown
      const raw = url.searchParams.get('style')
      if (raw) {
        try {
          style = JSON.parse(raw.slice(0, 2000))
        } catch {
          return h.json(res, 400, { ok: false, error: 'bad_chart_style', message: 'Kiểu ảnh chart không hợp lệ.' }), true
        }
      }
      const ps = this.previewStyle({ group: url.searchParams.get('group') ?? undefined, style })
      if (!ps.ok) return h.json(res, 400, { ok: false, error: 'bad_chart_style', message: ps.error }), true
      await send(await this.previewPng(ps.style))
      return true
    }
    const key = this.o.syncKey?.() ?? ''
    if ((req.method ?? 'GET') !== 'POST') return h.json(res, 405, { error: 'method_not_allowed' }), true
    if (!key) return h.json(res, 503, { error: 'worker_disabled' }), true
    let raw: string
    try {
      raw = await h.readBody(req, 4096)
    } catch {
      return h.json(res, 413, { error: 'too_large' }), true
    }
    const ts = Number(req.headers['x-ocean-ts'])
    const sig = String(req.headers['x-ocean-sig'] ?? '')
    if (!Number.isInteger(ts) || Math.abs(this.now - ts) > SKEW_SEC) return h.json(res, 401, { error: 'bad_time' }), true
    if (!safeEqual(sig, await signBody(key, ts, raw))) return h.json(res, 401, { error: 'bad_sig' }), true
    let body: { op?: unknown; group?: unknown; style?: unknown }
    try {
      body = JSON.parse(raw) as typeof body
    } catch {
      return h.json(res, 400, { error: 'bad_json' }), true
    }
    if (!body || body.op !== 'preview') return h.json(res, 400, { error: 'bad_op' }), true
    const ps = this.previewStyle(body)
    if (!ps.ok) return h.json(res, 400, { ok: false, error: ps.error }), true
    await send(await this.previewPng(ps.style))
    return true
  }
}

/** Chú thích ảnh: "BUY XAUUSD · M3 · Entry 4094.540" (chữ hướng lệnh theo nhóm; khung nến khác khung tín hiệu thì ghi thêm). */
export function chartCaption(sig: ChartSignal, style: ChartStyle, chartTf?: string): string {
  const tf = String(sig.tf).toUpperCase()
  const ctf = String(chartTf || tf).toUpperCase()
  return `${sideText(sig.side, style.labels)} ${bareSymbol(sig.symbol)} · ${tf}${ctf !== tf ? ` (chart ${ctf})` : ''} · Entry ${sig.entry.toFixed(sig.digits)}`
}

/** Tín hiệu Entry đã đọc → dữ liệu vẽ (số chữ số thập phân theo alert gốc). */
export function toChartSignal(p: EntrySignal, raw: string, at: number): ChartSignal {
  let digits = 0
  for (const m of raw.matchAll(/\b(?:Entry|SL|TP\d?)\b[^:|]*:\s*(-?\d+(?:\.\d+)?)/gi)) digits = Math.max(digits, decimalsOf(m[1]))
  if (digits === 0) digits = Math.max(...[p.entry, p.sl, p.tp1, p.tp2, p.tp3].map((v) => decimalsOf(String(v))))
  return { side: p.side, symbol: p.symbol, tf: p.tf, entry: p.entry, sl: p.sl, tp1: p.tp1, tp2: p.tp2, tp3: p.tp3, digits, at }
}

/** Tín hiệu mẫu cho xem trước khi chưa có tín hiệu nào (giống alert mẫu trong docs/ALERT-FORMAT.md). */
export function sampleSignal(now: number): ChartSignal {
  return { side: 'buy', symbol: 'XAUUSD', tf: 'M3', entry: 4094.54, sl: 4088.7, tp1: 4099.212, tp2: 4103.884, tp3: 4106.22, digits: 3, at: now }
}
