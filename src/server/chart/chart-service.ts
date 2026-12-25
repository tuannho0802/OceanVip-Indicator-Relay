import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { type Bar, CHART_BARS, CHART_BARS_WAIT_MS, CHART_MAX_AGE_SEC, FRESH_REASON_TEXT, type FreshReason, type FreshVerdict, bareSymbol, checkChartBars, crossCheckBars, tfMinutes } from '../../shared/chart'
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

/** Số lần xin nến tối đa cho một ảnh (lần đầu + xin lại) trước khi bỏ ảnh. */
export const CHART_FRESH_TRIES = 4
/** Nghỉ giữa hai lần xin lại (ms): MT4 cần vài giây tải lịch sử symbol/khung chưa mở chart. */
export const CHART_RETRY_GAP_MS = 3000
/** Tổng thời gian tối đa (ms) để có nến đúng giờ; quá thì bỏ ảnh (tin chữ Entry đã gửi từ trước, không bị ảnh hưởng). */
export const CHART_FRESH_BUDGET_MS = 30_000

/** Kết quả nút "Kiểm tra nến" (bản cài + Worker). */
export type ChartCheckReport = {
  symbol: string
  tf: string
  bars: number
  at: number
  main: string
  check: string[]
  /** 0.2.1: tài khoản tắt lấy nến. */
  off: string[]
  /** 0.2.1: terminal sẽ vẽ ảnh với cài đặt hiện tại (null = không terminal nào dùng được). */
  drawn_by: { login: string; tid: string; src_tf: number; native: boolean } | null
  /** Tài khoản đã chọn (vẽ ảnh / kiểm chéo) mà không trả nến lần này. */
  missing: string[]
  terminals: {
    tid: string
    login: string
    role: 'main' | 'check' | 'auto' | 'off' | ''
    ok: boolean
    reason: FreshReason | null
    reason_text: string
    detail: string
    bars: number
    /** Khung EA thật sự gửi (phút): bằng khung xin = nến khung thật (MT5 có M3), nhỏ hơn = Server gộp (MT4 gộp M3 từ M1). */
    src_tf: number
    native: boolean
    last_time: string
    last_close: number | null
    new_ea: boolean
    ea_ver: string
    platform: 'MT4' | 'MT5' | ''
    ea_current: boolean
  }[]
  cross: { a: string; b: string; ok: boolean; detail: string }[]
  ok: boolean
}

/** Chữ đi trong header HTTP (x-ocean-chart) phải là ASCII: bỏ dấu tiếng Việt. */
const ascii = (t: string): string => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\x20-\x7e]/g, '')
const fresh = (r: BarsResult) => ({ bars: r.bars, tfMin: r.tfMin, srcMin: r.srcMin ?? r.tfMin, srcLast: r.srcLast ?? (r.bars[r.bars.length - 1]?.t ?? 0), meta: r.meta, recvAt: r.at })
const checkOne = (r: BarsResult, sig: { at: number; entry: number }, window: number): FreshVerdict => checkChartBars(fresh(r), sig, { window })
/** Điều kiện chờ câu trả lời theo nguồn nến. */
const wantOf = (src: ChartSource, eligible = 1) => ({
  // Chưa chọn terminal vẽ ảnh: chờ câu của mọi terminal lấy nến được (tối đa 3) để chọn terminal có nến khung thật (VD MT5 có M3) thay vì
  // terminal trả nhanh nhất; hết giờ thì dùng câu đã có.
  need: Math.max(src.check.length > 0 ? 2 : 1, src.main ? 1 : Math.min(3, eligible)),
  ...(src.main ? { main: src.main } : {}),
  ...(src.check.length > 0 ? { among: src.check } : {}),
})
/** Lý do đáng xin lại (lịch sử đang tải); các lý do khác xin lại cũng không khác. */
const RETRY_REASONS = new Set<FreshReason>(['no_bars', 'not_synced', 'stale', 'old_snapshot', 'gap', 'cross_missing', 'main_missing'])
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)).unref?.())
/** Chú thích tiếng Anh trên ảnh xem trước khi không có nến đúng giờ. */
const REASON_EN: Record<FreshReason, string> = {
  no_bars: 'no candles from the EA',
  not_synced: 'terminal history not updated',
  no_ticks: 'no recent prices for the symbol',
  stale: 'EA candles stop before the Entry time',
  future: 'candle times do not match the clock',
  old_snapshot: 'candles taken before the Entry',
  too_few: 'too few candles before the Entry',
  price_far: 'candle prices do not match the Entry',
  gap: 'terminal history has a hole',
  cross_missing: 'no matching candles from a second terminal',
  cross_mismatch: 'candles of the two terminals do not match',
  main_missing: 'no fresh candles from the chart account',
  old_ea: 'old EA version (recompile the new EA)',
}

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
  /** Nghỉ giữa các lần xin lại nến (ms) và tổng thời gian tối đa (ms); test rút ngắn. */
  retryGapMs?: number
  freshBudgetMs?: number
  /**
   * 0.2.0: nguồn nến chung (trang Cài đặt mục "Terminal lấy nến cho ảnh chart" / Worker): tài khoản vẽ ảnh (`main`, '' = terminal nào
   * qua chốt chặn trước) và 0-2 tài khoản kiểm chéo (`check`). Mỗi nhóm có thể đổi qua kiểu ảnh (`src`, `check: 'off'`).
   */
  source?: () => { main: string; check: string[]; off?: string[] }
  /** 0.2.0: các terminal đang kết nối (cho bảng "Terminal lấy nến" và nút Kiểm tra nến). */
  terminals?: () => ChartTerminal[]
}

/** Một terminal MT4/MT5 đang (hoặc vừa) kết nối qua Gateway. */
export type ChartTerminal = { tid: string; login: string; server: string; ea_ver: string; platform: 'MT4' | 'MT5' | ''; bars_cap: boolean; last_seen: number; online: boolean }
/** Nguồn nến dùng cho một ảnh: tài khoản vẽ ('' = tự chọn), các tài khoản kiểm chéo, các tài khoản tắt lấy nến (0.2.1). */
export type ChartSource = { main: string; check: string[]; off: string[] }
/** EA báo đủ khả năng của bản mới nhất (MT4 0.11.0 / MT5 0.12.0: `cap=bars,mt4|mt5`). Bản cũ hơn vẫn chạy nhưng nên biên dịch lại. */
export const eaIsCurrent = (t: Pick<ChartTerminal, 'platform' | 'bars_cap'>): boolean => t.bars_cap && t.platform !== ''

/** Nến đã kiểm đúng giờ (ok) hoặc lý do không vẽ nến. */
type BarsPick = { ok: true; bars: Bar[]; at: number } | { ok: false; reason: FreshReason; detail: string }

type Row = { signal_id: number; chat: string; grp: string; reply_to: number | null; state: string; tries: number; next_at: number; created: number }
/** png null = KHÔNG gửi ảnh (không có nến đúng giờ Entry): `skip` là lý do. Ảnh có png luôn có nến đã kiểm. */
type Img = { png: Uint8Array | null; candles: boolean; at: number; tf: string; skip?: FreshReason; detail?: string }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chart_outbox (
  signal_id INTEGER NOT NULL,            -- signals.id (tin Entry)
  chat TEXT NOT NULL,                    -- chat_id Telegram / 'zl:<id>' Zalo thật đã nhận tin Entry
  grp TEXT NOT NULL,                     -- mã nhóm của phần quản lý
  reply_to INTEGER,                      -- message_id tin Entry (Telegram trả lời vào đó)
  state TEXT NOT NULL DEFAULT 'pending', -- pending | sent | failed | expired | unknown | skipped (0.1.9: không có nến đúng giờ)
  tries INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,
  message_id INTEGER,
  candles INTEGER,                       -- 1 = ảnh có nến (0.1.9: ảnh gửi đi luôn có nến đã kiểm đúng giờ)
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
  /** Ảnh đã dựng xong (cùng khóa với `imgs`), để đường đẩy hỏi KHÔNG CHỜ ảnh đã sẵn chưa (gửi ảnh chung tin Entry, 0.2.2). */
  private ready = new Map<string, Img | null>()
  private lastCleanup = 0
  sent = 0
  lastError = ''
  /** Một ảnh vừa dựng xong (send-options 0.2.2): đường đẩy chạy vòng gửi ngay để tin Entry kèm ảnh khỏi chờ nhịp 2 giây. */
  onImageReady: (() => void) | null = null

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

  /**
   * Gửi ảnh chung tin Entry (send-options, 0.2.2 Beta): đường đẩy hỏi ảnh của tín hiệu theo kiểu ảnh của nhóm, KHÔNG chờ.
   * `wait` = đang dựng (chưa có thì bắt đầu dựng), `ready` = có ảnh (nến đã kiểm đúng giờ), `none` = không có ảnh để gửi (bỏ ảnh / lỗi dựng).
   */
  photoFor(signalId: number, style?: ChartStyle): { state: 'wait' } | { state: 'ready'; png: Uint8Array; tf: string } | { state: 'none'; reason: string } {
    const key = `${signalId}|${chartStyleKey(chartStyleOf(style))}`
    if (this.ready.has(key)) {
      const img = this.ready.get(key)
      if (img?.png) return { state: 'ready', png: img.png, tf: img.tf }
      return { state: 'none', reason: img ? `no_fresh_bars:${img.skip ?? 'no_bars'}` : 'render' }
    }
    if (!this.imgs.has(key)) void this.image(signalId, style)
    return { state: 'wait' }
  }

  /** Đường đẩy vừa gửi xong tin Entry (hoặc Worker đã gửi thay): nhóm bật ảnh chart thì lập lượt gửi ảnh. */
  entrySent(x: { signalId: number; chat: string; grp: string; messageId: number | null; route: TgRoute | undefined; created: number; photo?: boolean }): void {
    if (!x.route || x.route.chart !== true) return
    const now = this.now
    if (x.photo) {
      // Ảnh đã đi CHUNG tin Entry (một tin ảnh): chỉ ghi trạng thái để giao diện hiện "đã gửi ảnh", không gửi ảnh riêng nữa.
      this.o.db
        .prepare("INSERT OR IGNORE INTO chart_outbox (signal_id, chat, grp, reply_to, state, tries, next_at, message_id, candles, error, created, updated) VALUES (?,?,?,?,'sent',1,0,?,1,'with_entry',?,?)")
        .run(x.signalId, x.chat, x.grp, x.messageId, x.messageId, x.created, now)
      this.sent++
      return
    }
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
      const mine = p
      void mine.then((img) => {
        // Lỗi dựng (null) đã bỏ khóa khỏi `imgs` để lần sau dựng lại; vẫn ghi để người đang chờ biết là không có ảnh.
        if (this.imgs.get(key) === mine || img === null) this.ready.set(key, img)
        if (this.ready.size > 60) this.ready.delete(this.ready.keys().next().value as string)
        try {
          this.onImageReady?.()
        } catch {
          /* chỉ là nhắc chạy sớm */
        }
      })
    }
    return p
  }

  private async build(signalId: number, style: ChartStyle, key: string, waitMs: number): Promise<Img | null> {
    try {
      const s = this.signal(signalId)
      if (!s) return null
      const tf = chartTfFor(style, s.sig.tf)
      const pick = await this.barsFor(signalId, s.sig, tf, waitMs, style)
      if (!pick.ok) {
        // Không chắc nến đúng giờ → KHÔNG gửi ảnh (ảnh sai còn tệ hơn thiếu ảnh). Tin chữ Entry đã đi từ trước.
        this.lastError = `ảnh chart #${signalId}: bỏ ảnh, ${FRESH_REASON_TEXT[pick.reason]} (${pick.detail})`
        this.o.log.warn(this.lastError)
        return { png: null, candles: false, at: this.now, tf, skip: pick.reason, detail: pick.detail }
      }
      const png = await this.draw({ ...s.sig, at: pick.at }, pick.bars, style, tf)
      return { png, candles: true, at: this.now, tf }
    } catch (e) {
      this.lastError = `ảnh chart #${signalId}: ${String((e as Error)?.message ?? e).slice(0, 160)}`
      this.o.log.warn(this.lastError)
      // Lần sau (nhóm khác / xem trước) thử dựng lại.
      this.imgs.delete(key)
      return null
    }
  }

  /**
   * Nến cho ảnh (bản 0.1.9): khung `tf` (khung của tín hiệu, hoặc khung nhóm chọn), chỉ phần tới lúc vào lệnh, và CHỈ khi qua chốt chặn
   * checkChartBars (nến tới đúng giờ Entry, lịch sử terminal đã cập nhật, giá khớp). Không qua thì xin lại (EA mới id mới, cách nhau
   * CHART_RETRY_GAP_MS, tối đa CHART_FRESH_TRIES lần trong CHART_FRESH_BUDGET_MS); vẫn không qua thì trả lý do, ảnh bị bỏ.
   * Không dùng nến nhớ đệm của lần xin trước. Nến đã qua chốt chặn được lưu theo tín hiệu (xem trước vẽ lại đúng ảnh đã gửi).
   */
  private async barsFor(signalId: number, sig: ChartSignal, tf: string, waitMs: number, style: ChartStyle): Promise<BarsPick> {
    const src = this.sourceFor(style)
    const stored = this.o.bars.stored(signalId, tf)
    // Nến đã kiểm cho tín hiệu này (nhóm khác đã dựng ảnh): chỉ dùng khi cùng terminal vẽ ảnh (nhóm chọn terminal riêng thì xin lại).
    if (stored && stored.sigAt !== undefined && (!src.main || stored.login === src.main)) return { ok: true, bars: stored.bars, at: stored.sigAt }
    const sym = bareSymbol(sig.symbol)
    const deadline = Date.now() + (this.o.freshBudgetMs ?? CHART_FRESH_BUDGET_MS)
    const gap = this.o.retryGapMs ?? CHART_RETRY_GAP_MS
    let v: FreshVerdict = { ok: false, reason: 'no_bars', detail: 'chưa xin nến' }
    for (let i = 1; i <= CHART_FRESH_TRIES; i++) {
      const rs = await this.o.bars.fetchMany(sig.symbol, tf, waitMs, wantOf(src, this.eligible(src)), Math.max(CHART_BARS, style.bars + 30))
      const pick = this.pick(rs, sig, src, sym, tf, waitMs, style.bars)
      v = pick.v
      const r = pick.r
      if (v.ok && r) {
        if (Math.abs(v.clockErr) >= 60) this.o.log.warn(`ảnh chart #${signalId}: đồng hồ VPS lệch ${Math.round(v.clockErr / 60)} phút so với giờ sàn (đã bù khi đặt Entry lên nến; nên chỉnh giờ VPS)`)
        try {
          this.o.bars.remember(signalId, { ...r, bars: v.kept }, v.at)
        } catch {
          /* lưu cho xem trước lỗi không làm hỏng ảnh */
        }
        if (i > 1) this.o.log.info(`ảnh chart #${signalId}: lần xin thứ ${i} có nến ${sym} ${tf} đúng giờ`)
        this.o.log.info(`ảnh chart #${signalId}: vẽ nến ${sym} ${tf} của ${r.login ?? r.tid}${(r.srcMin ?? r.tfMin) === r.tfMin ? ' (nến khung thật)' : ` (gộp từ M${r.srcMin})`}`)
        if (pick.cross) this.o.log.info(`ảnh chart #${signalId}: kiểm chéo nến ${sym} ${tf} khớp (${pick.cross})`)
        return { ok: true, bars: v.kept, at: v.at }
      }
      if (!v.ok) this.o.log.warn(`ảnh chart #${signalId}: lần ${i}/${CHART_FRESH_TRIES}: nến ${sym} ${tf} chưa dùng được, ${FRESH_REASON_TEXT[v.reason]} (${v.detail})${r ? ` [terminal ${r.tid}]` : ''}`)
      if (!v.ok && (!RETRY_REASONS.has(v.reason) || i === CHART_FRESH_TRIES || Date.now() + gap >= deadline)) break
      await sleep(gap)
    }
    const bad = v as Extract<FreshVerdict, { ok: false }>
    return { ok: false, reason: bad.reason, detail: bad.detail }
  }

  /** Nguồn nến chung + phần nhóm đổi (kiểu ảnh: `src`, `check: 'off'`). */
  sourceFor(style?: ChartStyle): ChartSource {
    let g: { main: string; check: string[]; off?: string[] } = { main: '', check: [] }
    try {
      g = this.o.source?.() ?? g
    } catch {
      /* đọc cài đặt lỗi: như chưa đặt */
    }
    const st = chartStyleOf(style)
    const off = [...(g.off ?? [])]
    const main = st.src || g.main || ''
    const check = st.check === 'off' ? [] : g.check.filter((x) => x !== main && !off.includes(x)).slice(0, 2)
    return { main, check, off }
  }

  /** Số terminal đang kết nối có thể lấy nến (EA gửi nến, không bị tắt), để biết chờ bao nhiêu câu khi tự chọn terminal vẽ ảnh. */
  private eligible(src: ChartSource): number {
    try {
      return (this.o.terminals?.() ?? []).filter((t) => t.online && t.bars_cap && !src.off.includes(t.login)).length || 1
    } catch {
      return 1
    }
  }

  /**
   * Chọn nến để vẽ từ các câu trả lời (mỗi terminal một câu): câu của tài khoản vẽ ảnh (`main`) nếu có đặt, không thì câu đầu tiên qua chốt
   * chặn (ưu tiên terminal không phải tài khoản kiểm chéo). Có tài khoản kiểm chéo: ít nhất một tài khoản kiểm chéo phải qua chốt chặn,
   * và MỌI tài khoản kiểm chéo đã qua chốt chặn phải khớp nến (crossCheckBars).
   */
  private pick(rs0: BarsResult[], sig: ChartSignal, src: ChartSource, sym: string, tf: string, waitMs: number, window: number): { v: FreshVerdict; r?: BarsResult; cross?: string } {
    const rs = rs0.filter((r) => !r.login || !src.off.includes(r.login))
    if (rs.length === 0) return { v: { ok: false, reason: 'no_bars', detail: `không EA nào trả nến ${sym} ${tf} trong ${Math.round(waitMs / 1000)} giây (cần EA MT5 0.12.0 / MT4 0.11.0)` } }
    const checked = rs.map((r) => ({ r, v: checkOne(r, sig, window) }))
    const name = (r: BarsResult) => r.login ?? r.tid
    // Tự chọn (chưa đặt terminal vẽ ảnh): terminal qua chốt chặn, không phải terminal kiểm chéo, ưu tiên nến khung thật (MT5 có M3) hơn nến gộp (MT4 gộp từ M1).
    const native = (r: BarsResult) => (r.srcMin ?? r.tfMin) === r.tfMin
    const okRows = checked.filter((x) => x.v.ok)
    const free = (x: { r: BarsResult }) => !src.check.includes(x.r.login ?? '')
    const auto = [...okRows].sort((a, b) => Number(free(b)) - Number(free(a)) || Number(native(b.r)) - Number(native(a.r)))[0]
    const main = src.main ? checked.find((x) => x.r.login === src.main) : auto
    if (src.main && !main) return { v: { ok: false, reason: 'main_missing', detail: `tài khoản ${src.main} chưa trả nến (đã có: ${rs.map(name).join(', ')})` } }
    if (!main) return { v: (checked[0] as { v: FreshVerdict }).v, r: checked[0]?.r }
    if (!main.v.ok || src.check.length === 0) return { v: main.v, r: main.r }
    const mv = main.v
    const mainRow = main
    const checkers = checked.filter((x) => x !== mainRow && x.r.login !== undefined && src.check.includes(x.r.login))
    const ok = checkers.filter((x) => x.v.ok)
    if (ok.length === 0) {
      const why = checkers.map((x) => `${name(x.r)}: ${x.v.ok ? 'ok' : FRESH_REASON_TEXT[x.v.reason]}`).join('; ')
      return { v: { ok: false, reason: 'cross_missing', detail: checkers.length === 0 ? `tài khoản kiểm chéo ${src.check.join(', ')} chưa trả nến` : why }, r: main.r }
    }
    for (const o of ok) {
      const c = crossCheckBars(mv.kept.slice(-window), (o.v as Extract<FreshVerdict, { ok: true }>).kept, sig.entry)
      if (!c.ok) return { v: { ok: false, reason: 'cross_mismatch', detail: `${name(main.r)} và ${name(o.r)}: ${c.detail}` }, r: main.r }
    }
    return { v: mv, r: main.r, cross: `${name(main.r)} khớp ${ok.map((o) => name(o.r)).join(', ')}` }
  }

  /** Dữ liệu bảng "Terminal lấy nến": terminal + vai trò + nguồn nến chung đang đặt + nến của ảnh gần nhất lấy từ đâu. */
  terminalsView(): { terminals: ReturnType<ChartService['terminalList']>; main: string; check: string[]; off: string[]; last: ReturnType<ChartBars['lastUsed']> } {
    const src = this.sourceFor(undefined)
    let last: ReturnType<ChartBars['lastUsed']> = null
    try {
      last = this.o.bars.lastUsed?.() ?? null
    } catch {
      last = null
    }
    return { terminals: this.terminalList(), main: src.main, check: src.check, off: src.off, last }
  }

  /**
   * Các terminal đang (hoặc vừa) kết nối kèm vai trò hiện tại (bảng "Terminal lấy nến"): `off` = tắt lấy nến, `main` = vẽ ảnh,
   * `check` = kiểm chéo, `auto` = được tự chọn khi chưa đặt terminal vẽ ảnh, `''` = không dùng được (EA không gửi nến hoặc mất kết nối).
   * `ea_current` = EA bản mới nhất (MT4 0.11.0 / MT5 0.12.0); EA không gửi nến (bản dưới MT4 0.9.0 / MT5 0.10.0) không bao giờ được hỏi nến.
   */
  terminalList(): (ChartTerminal & { role: 'main' | 'check' | 'auto' | 'off' | ''; ea_current: boolean })[] {
    let list: ChartTerminal[] = []
    try {
      list = this.o.terminals?.() ?? []
    } catch {
      list = []
    }
    const src = this.sourceFor(undefined)
    const roleOf = (t: ChartTerminal): 'main' | 'check' | 'auto' | 'off' | '' =>
      src.off.includes(t.login) ? 'off' : t.login === src.main ? 'main' : src.check.includes(t.login) ? 'check' : !src.main && t.bars_cap && t.online ? 'auto' : ''
    return list.map((t) => ({ ...t, role: roleOf(t), ea_current: eaIsCurrent(t) }))
  }

  /**
   * Nút "Kiểm tra nến" (0.2.0): xin nến `symbol`/`tf` NGAY của mọi terminal đang kết nối (chờ hết `waitMs` để terminal chậm cũng kịp), kiểm
   * từng bộ như ảnh thật (giờ hiện tại thay cho giờ Entry, giá đóng nến cuối của tài khoản vẽ ảnh thay cho giá Entry) và so khớp giữa các
   * terminal. Không gửi gì.
   */
  async checkNow(q: { symbol?: unknown; tf?: unknown; bars?: unknown }): Promise<ChartCheckReport> {
    const sym = bareSymbol(typeof q.symbol === 'string' && q.symbol.trim() ? q.symbol : 'XAUUSD')
    const tf = typeof q.tf === 'string' && tfMinutes(q.tf) !== null ? q.tf.trim().toUpperCase() : 'M3'
    const window = chartStyleOf({ bars: q.bars }).bars
    const src = this.sourceFor(undefined)
    const at = this.now
    const w = Math.max(this.o.waitMs ?? CHART_BARS_WAIT_MS, 1)
    const terms = this.terminalList()
    const termOf = (tid: string) => terms.find((t) => t.tid === tid)
    // Terminal tắt lấy nến không nhận yêu cầu (Server không hỏi), câu cũ của nó (nếu có) cũng bỏ.
    const rs = (await this.o.bars.fetchMany(sym, tf, w, { need: 1, all: true }, Math.max(CHART_BARS, window + 30))).filter((r) => !r.login || !src.off.includes(r.login))
    const native = (r: BarsResult) => (r.srcMin ?? r.tfMin) === r.tfMin
    // Giá so khớp = giá đóng nến cuối của terminal sẽ vẽ (đặt sẵn, hoặc terminal tự chọn: không kiểm chéo, nến khung thật trước).
    const guess = (src.main ? rs.find((r) => r.login === src.main) : undefined) ?? [...rs].sort((x, y) => Number(!src.check.includes(y.login ?? '')) - Number(!src.check.includes(x.login ?? '')) || Number(native(y)) - Number(native(x)))[0]
    const entry = guess?.bars[guess.bars.length - 1]?.c ?? 0
    const tz = this.o.format()?.tz ?? 420
    const checked = rs.map((r) => ({ r, v: checkChartBars(fresh(r), { at: Math.max(at, r.at - 1), entry }, { window }) }))
    const free = (x: { r: BarsResult }) => !src.check.includes(x.r.login ?? '')
    const mainRow = src.main
      ? checked.find((x) => x.r.login === src.main)
      : [...checked.filter((x) => x.v.ok)].sort((x, y) => Number(free(y)) - Number(free(x)) || Number(native(y.r)) - Number(native(x.r)))[0]
    const rows: (ChartCheckReport['terminals'][number] & { kept: Bar[] | null })[] = checked.map(({ r, v }) => {
      const last = r.bars[r.bars.length - 1]
      const t = termOf(r.tid)
      return {
        tid: r.tid,
        login: r.login ?? '',
        role: (r.login && r.login === src.main ? 'main' : src.check.includes(r.login ?? '') ? 'check' : mainRow?.r === r ? 'auto' : '') as ChartCheckReport['terminals'][number]['role'],
        ok: v.ok,
        reason: v.ok ? null : v.reason,
        reason_text: v.ok ? 'Nến đúng giờ, liền mạch' : FRESH_REASON_TEXT[v.reason],
        detail: v.ok ? '' : v.detail,
        bars: r.bars.length,
        src_tf: r.srcMin ?? r.tfMin,
        native: native(r),
        last_time: last ? fmtClock(last.t, tz) : '',
        last_close: last?.c ?? null,
        new_ea: r.meta !== undefined,
        ea_ver: t?.ea_ver ?? '',
        platform: t?.platform ?? '',
        ea_current: t?.ea_current ?? false,
        kept: v.ok ? v.kept : null,
      }
    })
    // Terminal tắt lấy nến / EA không gửi nến / mất kết nối: vẫn liệt kê để biết vì sao không dùng.
    for (const t of terms) {
      if (rows.some((x) => x.tid === t.tid)) continue
      const why = t.role === 'off' ? 'Đã tắt lấy nến' : !t.bars_cap ? 'EA không gửi nến (EA cũ)' : !t.online ? 'Mất kết nối' : 'Không trả nến kịp'
      rows.push({ tid: t.tid, login: t.login, role: t.role === 'off' ? 'off' : '', ok: false, reason: null, reason_text: why, detail: '', bars: 0, src_tf: 0, native: false, last_time: '', last_close: null, new_ea: false, ea_ver: t.ea_ver, platform: t.platform, ea_current: t.ea_current, kept: null })
    }
    const base = mainRow ? rows.find((x) => x.tid === mainRow.r.tid) : undefined
    const cross = rows
      .filter((x) => x !== base && base?.kept && x.kept)
      .map((x) => {
        const c = crossCheckBars((base?.kept as Bar[]).slice(-window), x.kept as Bar[], entry)
        return { a: base?.login || base?.tid || '', b: x.login || x.tid, ok: c.ok, detail: c.ok ? 'Khớp' : c.detail }
      })
    const missing = [src.main, ...src.check].filter((l) => l && !rs.some((r) => r.login === l))
    return {
      symbol: sym,
      tf,
      bars: window,
      at,
      main: src.main,
      check: src.check,
      off: src.off,
      drawn_by: base ? { login: base.login, tid: base.tid, src_tf: base.src_tf, native: base.native } : null,
      missing,
      terminals: rows.map(({ kept: _k, ...x }) => x),
      cross,
      ok: base?.ok === true && (src.check.length === 0 || cross.some((c) => c.ok && src.check.includes(c.b))) && cross.every((c) => c.ok || !src.check.includes(c.b)),
    }
  }

  /** `bars` null chỉ dùng cho ảnh XEM TRƯỚC (không bao giờ gửi đi): `why` ghi lý do không có nến. */
  private async draw(sig: ChartSignal, bars: Bar[] | null, style?: ChartStyle, tf?: string, why?: FreshReason): Promise<Uint8Array> {
    const fmt = this.o.format()
    const chartTf = String(tf || sig.tf).toUpperCase()
    const svg = positionChartSvg(sig, bars, {
      tz: fmt?.tz ?? 420,
      brand: fmt?.brand || 'OCEAN VIP',
      style: chartStyleOf(style),
      chartTf,
      before: chartStyleOf(style).bars,
      note: bars ? `Candles: MT4/MT5 broker feed · ${chartTf}` : `Preview only, not sent: ${why ? REASON_EN[why] : 'no candle data from the EA yet'}`,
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
      if (!img.png) {
        // Không có nến đúng giờ Entry: không gửi ảnh nào (đã ghi log lý do).
        this.set(r, { state: 'skipped', candles: 0, error: `no_fresh_bars:${img.skip ?? 'no_bars'}` }, this.now)
        this.o.log.info(`ảnh chart: không gửi ảnh #${r.signal_id} vào ${r.chat}: ${FRESH_REASON_TEXT[img.skip ?? 'no_bars']}`)
        continue
      }
      const s = this.signal(r.signal_id)
      if (!s) {
        this.set(r, { state: 'failed', error: 'signal_deleted' }, this.now)
        continue
      }
      const out = await this.sendOne(route, r, img as Img & { png: Uint8Array }, s.sig)
      const t = this.now
      if (out.kind === 'ok') {
        this.sent++
        this.set(r, { state: 'sent', message_id: out.messageId, candles: 1, error: null, tries: r.tries + 1 }, t)
        this.o.log.info(`ảnh chart: đã gửi #${r.signal_id} vào ${r.chat}`)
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

  private async sendOne(route: TgRoute, r: Row, img: Img & { png: Uint8Array }, sig: ChartSignal): Promise<TgOutcome> {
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
  async previewPng(style?: ChartStyle): Promise<{ ok: true; png: Uint8Array; info: { signal: number | null; sample: boolean; candles: boolean; reason?: FreshReason; detail?: string; source?: ChartSource; from?: { tid: string; login: string; src_tf: number; native: boolean }; symbol: string; tf: string; chart_tf: string; side: string; at: number; style: ChartStyle } } | { ok: false; error: string }> {
    const st = chartStyleOf(style)
    try {
      const id = this.latestEntry()
      if (id === null) {
        const sig = sampleSignal(this.now)
        const tf = chartTfFor(st, sig.tf)
        const png = await this.draw(sig, null, st, tf)
        return { ok: true, png, info: { signal: null, sample: true, candles: false, symbol: sig.symbol, tf: sig.tf, chart_tf: tf, side: sig.side, at: sig.at, source: this.sourceFor(st), style: st } }
      }
      const s = this.signal(id)
      if (!s) return { ok: false, error: 'Không đọc được tín hiệu Entry gần nhất.' }
      const tf = chartTfFor(st, s.sig.tf)
      const src = this.sourceFor(st)
      const stored0 = this.o.bars.stored(id, tf)
      const stored = stored0 && stored0.sigAt !== undefined && (!src.main || stored0.login === src.main) ? stored0 : null
      let bars: Bar[] | null = stored?.bars ?? null
      let at = stored?.sigAt ?? s.at
      let reason: FreshReason | undefined
      let detail: string | undefined
      let from: { tid: string; login: string; src_tf: number; native: boolean } | undefined = stored
        ? { tid: stored.tid, login: stored.login ?? '', src_tf: stored.srcMin ?? stored.tfMin, native: (stored.srcMin ?? stored.tfMin) === stored.tfMin }
        : undefined
      if (!bars) {
        // Tín hiệu chưa có nến đã kiểm ở khung này: xin nến hiện tại của EA, qua cùng chốt chặn như ảnh thật (tín hiệu quá cũ thì
        // nến hiện tại không còn tới được giờ Entry → ảnh xem trước không nến, ghi lý do).
        const w = this.o.waitMs ?? CHART_BARS_WAIT_MS
        const rs = await this.o.bars.fetchMany(s.sig.symbol, tf, w, wantOf(src, this.eligible(src)), Math.max(CHART_BARS, st.bars + 30))
        const pk = this.pick(rs, s.sig, src, bareSymbol(s.sig.symbol), tf, w, st.bars)
        const v = pk.v
        if (v.ok) {
          bars = v.kept
          at = v.at
          if (pk.r) from = { tid: pk.r.tid, login: pk.r.login ?? '', src_tf: pk.r.srcMin ?? pk.r.tfMin, native: (pk.r.srcMin ?? pk.r.tfMin) === pk.r.tfMin }
        } else {
          reason = v.reason
          detail = v.detail.slice(0, 200)
        }
      }
      const png = await this.draw({ ...s.sig, at }, bars, st, tf, reason)
      return { ok: true, png, info: { signal: id, sample: false, candles: bars !== null, ...(reason ? { reason } : {}), ...(detail ? { detail: ascii(detail) } : {}), ...(from && bars ? { from } : {}), source: src, symbol: bareSymbol(s.sig.symbol), tf: s.sig.tf, chart_tf: tf, side: s.sig.side, at: s.at, style: st } }
    } catch (e) {
      return { ok: false, error: `Không dựng được ảnh chart: ${String((e as Error)?.message ?? e).slice(0, 160)}` }
    }
  }

  /**
   * /api/chart/preview (trang bản cài, chỉ từ chính VPS; `?group=<id>&style=<JSON>`) và /api/chart/remote (trang Worker, ký HMAC;
   * thân `{op:'preview', group?, style?}`). Trả true nếu đã xử lý.
   */
  async http(req: IncomingMessage, res: ServerResponse, p: string, h: HttpHelpers): Promise<boolean> {
    if (p !== '/api/chart/preview' && p !== '/api/chart/remote' && p !== '/api/chart/terminals' && p !== '/api/chart/check') return false
    // 0.2.0: bảng "Terminal lấy nến cho ảnh chart" và nút "Kiểm tra nến" (chỉ từ chính VPS; trang Worker đi qua /api/chart/remote).
    if (p === '/api/chart/terminals') {
      if (!h.local) return h.json(res, 403, { error: 'local_only' }), true
      if ((req.method ?? 'GET') !== 'GET') return h.json(res, 405, { error: 'method_not_allowed' }), true
      return h.json(res, 200, this.terminalsView()), true
    }
    if (p === '/api/chart/check') {
      if (!h.local) return h.json(res, 403, { error: 'local_only' }), true
      if ((req.method ?? 'GET') !== 'POST') return h.json(res, 405, { error: 'method_not_allowed' }), true
      // Như trang Cài đặt: POST phải kèm header riêng + JSON (trình duyệt buộc preflight, trang lạ không gọi được).
      if (req.headers['x-ocean-setup'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json')) return h.json(res, 400, { error: 'bad_request' }), true
      let q: Record<string, unknown> = {}
      try {
        q = JSON.parse((await h.readBody(req, 2048)) || '{}') as Record<string, unknown>
      } catch {
        return h.json(res, 400, { error: 'bad_json' }), true
      }
      return h.json(res, 200, await this.checkNow(q ?? {})), true
    }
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
    let body: { op?: unknown; group?: unknown; style?: unknown; symbol?: unknown; tf?: unknown; bars?: unknown }
    try {
      body = JSON.parse(raw) as typeof body
    } catch {
      return h.json(res, 400, { error: 'bad_json' }), true
    }
    if (body && body.op === 'terminals') return h.json(res, 200, this.terminalsView()), true
    if (body && body.op === 'check') return h.json(res, 200, await this.checkNow(body as Record<string, unknown>)), true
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
