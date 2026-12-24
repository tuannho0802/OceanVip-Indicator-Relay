import { type Bar, bareSymbol, tfMinutes } from '../../shared/chart'
import { type ChartStyle, chartStyleOf, sideText } from '../../shared/chart-style'
import { type LwcChart, type LwcSeries, lwcSession } from './lwc-env'
import { textWidth } from './svg-canvas'

/**
 * Ảnh chart vị thế cho tin Entry (bản 0.1.8, chart-style; bản đầu 0.1.7 chart-capture).
 *
 * Bố cục 1280×720:
 *  - Đầu ảnh: nhãn hướng lệnh (BUY/SELL hoặc LONG/SHORT theo nhóm), symbol, khung + giờ tín hiệu, tên thương hiệu.
 *  - Dải 6 ô giá: Entry, Stop Loss, TP1, TP2, TP3, R:R (đọc được ngay cả khi ảnh thu nhỏ trong Telegram/Zalo).
 *  - Chart nến: hộp vị thế kiểu công cụ "Long/Short Position" của TradingView (vùng lời tới TP3 có vạch TP1/TP2, vùng lỗ tới SL), bắt đầu
 *    từ nến vào lệnh, kéo tới mép phải; nhãn giá trên trục phải tự tách nhau khi các mức giá gần nhau (có vạch nối về đúng mức giá).
 *  - Chân ảnh: nguồn nến, ghi nguồn thư viện.
 * Mỗi nhóm chọn được: nền sáng/tối, chữ BUY/SELL hay LONG/SHORT, màu nến tăng/giảm/râu nến, khung nến (src/shared/chart-style.ts).
 *
 * Vẽ bằng TradingView Lightweight Charts™ (Apache-2.0, giấy phép: assets/LICENSE-lightweight-charts.txt): nến, trục, lưới là của thư viện;
 * vùng màu của hộp vị thế là một "series primitive" tự vẽ (bản mã nguồn mở không có sẵn công cụ Long/Short). Thư viện chạy trong môi trường
 * giả lập (lwc-env.ts) ghi nét vẽ thành SVG; chữ, nhãn và khung ảnh vẽ thêm bằng SVG; resvg (WebAssembly) đổi PNG. Không cần trình duyệt,
 * chạy được trên Windows Server 2012 R2.
 */

export type ChartSignal = {
  side: 'buy' | 'sell'
  symbol: string
  /** Khung của tín hiệu (alert). */
  tf: string
  entry: number
  sl: number
  tp1: number
  tp2: number
  tp3: number
  /** Số chữ số thập phân hiển thị (theo alert gốc, `4094.540` = 3). */
  digits: number
  /** Giờ nhận tín hiệu (giây, UTC). */
  at: number
}

export type ChartOptions = {
  /** Phút lệch so với UTC để hiện giờ (mặc định 420 = giờ Việt Nam), lấy từ cài đặt định dạng tin Telegram. */
  tz?: number
  /** Tên thương hiệu góc phải trên (mặc định OCEAN VIP). */
  brand?: string
  /** Dòng ghi chú góc trái dưới (vd. nguồn nến). */
  note?: string
  /** 0.2.0: số nến trước Entry hiện trên ảnh (mặc định 60). */
  before?: number
  /** Kiểu ảnh của nhóm (mặc định: nền tối, BUY/SELL, màu nến TradingView). */
  style?: ChartStyle
  /** Khung của nến đã vẽ (khi nhóm chọn khung khác khung tín hiệu). Mặc định = khung tín hiệu. */
  chartTf?: string
  width?: number
  height?: number
}

export const CHART_W = 1280
export const CHART_H = 720
const HEAD = 78
const STRIP = 74
const FOOT = 34
const PAD = 24

type Theme = {
  page: string
  plot: string
  card: string
  cardLine: string
  grid: string
  axis: string
  text: string
  strong: string
  muted: string
  entry: string
  pillBg: string
  pillText: string
  watermark: string
  zoneAlpha: number
  bandAlpha: number
}

const THEMES: Record<'dark' | 'light', Theme> = {
  dark: {
    page: '#0b0e14',
    plot: '#131722',
    card: '#171b26',
    cardLine: '#262b38',
    grid: '#1b1f2b',
    axis: '#2a2e39',
    text: '#b2b5be',
    strong: '#f0f3fa',
    muted: '#7c8190',
    entry: '#d1d4dc',
    pillBg: '#2a2e39',
    pillText: '#f0f3fa',
    watermark: 'rgba(255,255,255,0.035)',
    zoneAlpha: 0.17,
    bandAlpha: 0.1,
  },
  light: {
    page: '#eef1f6',
    plot: '#ffffff',
    card: '#ffffff',
    cardLine: '#dde1e8',
    grid: '#f0f2f5',
    axis: '#d6dae1',
    text: '#4c525e',
    strong: '#131722',
    muted: '#80869a',
    entry: '#3d424d',
    pillBg: '#131722',
    pillText: '#ffffff',
    watermark: 'rgba(19,23,34,0.045)',
    zoneAlpha: 0.14,
    bandAlpha: 0.08,
  },
}

/** Màu ngữ nghĩa của hộp vị thế (lời/lỗ), không đổi theo màu nến của nhóm. */
const PROFIT = '#089981'
const LOSS = '#f23645'

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const n1 = (v: number): string => (Math.round(v * 10) / 10).toString()

/** `#rrggbb` + độ trong → rgba(). */
export function rgba(hex: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return hex
  const v = parseInt(m[1] as string, 16)
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${a})`
}

/** Số chữ số thập phân của một chuỗi số (`4088.700` = 3). */
export const decimalsOf = (raw: string | undefined | null): number => {
  const m = /\.(\d+)$/.exec(String(raw ?? '').trim())
  return m ? Math.min(8, (m[1] as string).length) : 0
}

export function fmtTime(at: number, tz: number): string {
  const d = new Date((at + tz * 60) * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  const off = `UTC${tz >= 0 ? '+' : '−'}${Math.floor(Math.abs(tz) / 60)}${Math.abs(tz) % 60 ? `:${p(Math.abs(tz) % 60)}` : ''}`
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} · ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} ${off}`
}

/** Tỉ lệ lời/lỗ tới TP3, dạng "1:2" / "1:1.5". */
export function rrText(sig: Pick<ChartSignal, 'entry' | 'sl' | 'tp3'>): string {
  const risk = Math.abs(sig.entry - sig.sl)
  if (!(risk > 0)) return '—'
  return `1:${(Math.abs(sig.tp3 - sig.entry) / risk).toFixed(2).replace(/\.?0+$/, '')}`
}

type Zone = { from: number; to: number }

/** Vùng màu của hộp vị thế (zOrder 'bottom': nến vẽ đè lên vùng màu như công cụ của TradingView). Đường và chữ vẽ ở lớp SVG phía trên. */
function zonePrimitive(sig: ChartSignal, zone: Zone, th: Theme) {
  let chart: LwcChart | null = null
  let series: LwcSeries | null = null
  type Scope = { context: CanvasRenderingContext2D; horizontalPixelRatio: number; verticalPixelRatio: number }
  type Target = { useBitmapCoordinateSpace(f: (s: Scope) => void): void }
  const y = (p: number): number | null => series?.priceToCoordinate(p) ?? null
  const fill = (ctx: CanvasRenderingContext2D, x0: number, x1: number, p0: number, p1: number, color: string, hr: number, vr: number) => {
    const a = y(p0)
    const b = y(p1)
    if (a === null || b === null) return
    ctx.fillStyle = color
    ctx.fillRect(Math.round(x0 * hr), Math.round(Math.min(a, b) * vr), Math.round((x1 - x0) * hr), Math.max(1, Math.round(Math.abs(b - a) * vr)))
  }
  const back = {
    zOrder: () => 'bottom',
    renderer: () => ({
      draw: (t: Target) =>
        t.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
          if (!chart) return
          const x0 = chart.timeScale().logicalToCoordinate(zone.from)
          const x1 = chart.timeScale().logicalToCoordinate(zone.to)
          if (x0 === null || x1 === null) return
          fill(ctx, x0, x1, sig.entry, sig.sl, rgba(LOSS, th.zoneAlpha), hr, vr)
          fill(ctx, x0, x1, sig.entry, sig.tp3, rgba(PROFIT, th.zoneAlpha), hr, vr)
          // Dải TP1 đậm hơn một chút (mốc chốt lời đầu tiên).
          fill(ctx, x0, x1, sig.entry, sig.tp1, rgba(PROFIT, th.bandAlpha), hr, vr)
        }),
    }),
  }
  return {
    attached(p: { chart: LwcChart; series: LwcSeries }) {
      chart = p.chart
      series = p.series
    },
    detached() {
      chart = null
      series = null
    },
    updateAllViews() {},
    paneViews: () => [back],
  }
}

/** Một nhãn trên trục giá phải. */
type AxisTag = { key: string; title: string; price: string; color: string; text: string; y: number; at: number }

/**
 * Tách các nhãn trục giá chồng nhau: giữ thứ tự theo giá, mỗi nhãn cách nhau ít nhất `h + gap`, nằm trong [top, bottom].
 * Nhãn lệch khỏi mức giá thật thì có vạch nối (vẽ ở frame).
 */
export function spreadLabels(ys: readonly number[], h: number, gap: number, top: number, bottom: number): number[] {
  const idx = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y)
  const min = h + gap
  const pos = idx.map((x) => Math.max(top + h / 2, Math.min(bottom - h / 2, x.y)))
  for (let k = 1; k < pos.length; k++) pos[k] = Math.max(pos[k] as number, (pos[k - 1] as number) + min)
  const last = pos.length - 1
  if (last >= 0 && (pos[last] as number) > bottom - h / 2) {
    pos[last] = bottom - h / 2
    for (let k = last - 1; k >= 0; k--) pos[k] = Math.min(pos[k] as number, (pos[k + 1] as number) - min)
  }
  const out = new Array<number>(ys.length)
  idx.forEach((x, k) => {
    out[x.i] = pos[k] as number
  })
  return out
}

/** Bước giá "tròn" (1, 2, 2.5, 5 × 10ⁿ) cho khoảng `range` chia khoảng `n` vạch. */
export function niceStep(range: number, n: number): number {
  if (!(range > 0) || !(n > 0)) return 1
  const raw = range / n
  const p = 10 ** Math.floor(Math.log10(raw))
  const m = raw / p
  let best = 1
  for (const c of [1, 2, 2.5, 5, 10]) if (Math.abs(Math.log(c / m)) < Math.abs(Math.log(best / m))) best = c
  return best * p
}

/** Vạch giá của trục phải: giá tròn trong vùng nhìn thấy, chữ ít số lẻ nhất đủ phân biệt. */
function priceTicks(geo: { paneH: number; priceAt: (y: number) => number | null; y: (p: number) => number | null }): { y: number; label: string }[] {
  const a = geo.priceAt(0)
  const b = geo.priceAt(geo.paneH)
  if (a === null || b === null) return []
  const lo = Math.min(a, b)
  const hi = Math.max(a, b)
  const step = niceStep(hi - lo, Math.max(3, Math.round(geo.paneH / 50)))
  const dec = decimalsOf(step.toFixed(8).replace(/0+$/, '').replace(/\.$/, ''))
  const out: { y: number; label: string }[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9 && out.length < 40; v += step) {
    const y = geo.y(v)
    if (y !== null) out.push({ y, label: v.toFixed(dec) })
  }
  return out
}

/**
 * Chỗ (logical index) của nến vào lệnh trên trục thời gian: nến chứa lúc tín hiệu. Nến cuối cũ hơn nến tín hiệu (EA trả dữ liệu cũ) thì
 * `gap` = số ô trống chừa tới đúng giờ tín hiệu: hộp vị thế đặt đúng giờ, không dính vào nến cũ (lỗi ảnh 13:00 nến dừng ở 12:40).
 */
export function entrySlot(bars: readonly Bar[], at: number, tfSec: number): { index: number; gap: number } {
  if (bars.length === 0) return { index: 0, gap: 0 }
  const sigBar = Math.floor(at / tfSec) * tfSec
  const lastT = (bars[bars.length - 1] as Bar).t
  if (sigBar > lastT) {
    const gap = Math.min(240, Math.round((sigBar - lastT) / tfSec))
    return { index: bars.length - 1 + gap, gap }
  }
  const i = bars.findIndex((b) => b.t >= sigBar)
  return { index: i >= 0 ? i : bars.length - 1, gap: 0 }
}

/**
 * Dựng SVG của ảnh chart. `bars` (đã đúng khung `o.chartTf` hoặc khung tín hiệu, giờ UTC) rỗng/null = vẽ hộp vị thế và đường giá trên nền trống,
 * kèm ghi chú. Ném lỗi nếu thiếu thư viện (bộ cài hỏng).
 */
export function positionChartSvg(sig: ChartSignal, bars: readonly Bar[] | null, o: ChartOptions = {}): string {
  const W = o.width ?? CHART_W
  const H = o.height ?? CHART_H
  const style = chartStyleOf(o.style)
  const th = THEMES[style.theme]
  const tz = Number.isFinite(o.tz) ? (o.tz as number) : 420
  const plotTop = HEAD + STRIP
  const plotH = H - plotTop - FOOT
  const chartTf = String(o.chartTf || sig.tf).toUpperCase()
  const tfSec = (tfMinutes(chartTf) ?? tfMinutes(sig.tf) ?? 1) * 60
  const digits = Math.max(0, Math.min(8, Math.floor(sig.digits)))
  const fmt = (p: number) => p.toFixed(digits)
  const shift = tz * 60
  const lo = Math.min(sig.sl, sig.tp3, sig.entry)
  const hi = Math.max(sig.sl, sig.tp3, sig.entry)
  // Trục giá đủ rộng cho nhãn "TP3  4106.220".
  const longest = Math.max(...[sig.entry, sig.sl, sig.tp1, sig.tp2, sig.tp3].map((p) => textWidth(fmt(p), 13, true)))
  const scaleMin = Math.ceil(longest + textWidth('ENTRY', 10, true) + 30)

  const { L, container, flush } = lwcSession(1)
  const chart = L.createChart(container, {
    width: W,
    height: plotH,
    autoSize: false,
    layout: { background: { type: 'solid', color: 'rgba(0, 0, 0, 0)' }, textColor: th.text, fontFamily: "'Be Vietnam Pro'", fontSize: 13, attributionLogo: false },
    // Vạch ngang và số trên trục giá do frame vẽ (bước giá tròn, không chồng lên nhãn Entry/SL/TP).
    grid: { vertLines: { color: th.grid }, horzLines: { visible: false } },
    rightPriceScale: { borderColor: th.axis, textColor: 'rgba(0, 0, 0, 0)', scaleMargins: { top: 0.07, bottom: 0.07 }, minimumWidth: scaleMin, entireTextOnly: true },
    timeScale: { borderColor: th.axis, timeVisible: true, secondsVisible: false, rightOffset: 0, fixLeftEdge: false },
    crosshair: { mode: 2, vertLine: { visible: false, labelVisible: false }, horzLine: { visible: false, labelVisible: false } },
    handleScroll: false,
    handleScale: false,
  })
  try {
    const priceFormat = { type: 'price', precision: digits, minMove: 1 / 10 ** digits }
    const autoscale = (orig: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
      const r = orig()
      const min = Math.min(r?.priceRange.minValue ?? lo, lo)
      const max = Math.max(r?.priceRange.maxValue ?? hi, hi)
      const pad = (max - min) * 0.05
      return { priceRange: { minValue: min - pad, maxValue: max + pad } }
    }
    const series = chart.addSeries(L.CandlestickSeries, {
      upColor: style.up,
      downColor: style.down,
      borderVisible: true,
      borderUpColor: style.up,
      borderDownColor: style.down,
      wickUpColor: style.wick || style.up,
      wickDownColor: style.wick || style.down,
      priceFormat,
      priceLineVisible: false,
      lastValueVisible: false,
      autoscaleInfoProvider: autoscale,
    })
    const real = (bars ?? []).filter((b) => b.t > 0)
    // Thời gian trục: dời theo múi giờ để trục hiện giờ địa phương (Lightweight Charts hiện giờ UTC).
    const data: Record<string, number>[] = real.map((b) => ({ time: b.t + shift, open: b.o, high: b.h, low: b.l, close: b.c }))
    const lastT = real.length > 0 ? (real[real.length - 1] as Bar).t : Math.floor(sig.at / tfSec) * tfSec
    const slot = entrySlot(real, sig.at, tfSec)
    const gap = slot.gap
    /** Số nến hộp vị thế kéo dài về bên phải (đủ đọc chữ, không bỏ phí 1/3 ảnh cho khoảng trống). */
    const AHEAD = 16
    const FUTURE = gap + AHEAD + 6
    const pad = real.length === 0 ? 48 : 0
    const whites: Record<string, number>[] = []
    for (let k = real.length === 0 ? -pad : 1; k <= FUTURE; k++) whites.push({ time: lastT + k * tfSec + shift })
    let host = series
    if (real.length === 0) {
      // Không có nến: một series đường trong suốt giữ thang giá quanh SL…TP3 để vẫn vẽ được hộp vị thế và đường giá.
      const ghost = chart.addSeries(L.LineSeries, { color: 'rgba(0, 0, 0, 0)', lineVisible: false, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat, autoscaleInfoProvider: autoscale })
      ghost.setData([...whites.slice(0, pad).map((w, i) => ({ ...w, value: i % 2 ? hi : lo })), ...whites.slice(pad).map((w) => ({ time: w.time }))])
      series.setData([])
      host = ghost
    } else series.setData([...data, ...whites])
    // Vị trí (logical) của nến chứa lúc vào lệnh: hộp bắt đầu từ đó tới mép phải.
    const startIdx = real.length > 0 ? slot.index : pad
    const right = startIdx + AHEAD
    const zone = { from: startIdx, to: right + 1 }
    host.attachPrimitive(zonePrimitive(sig, zone, th))
    // Khoảng 60 nến trước Entry: nến đủ to để đọc cả khi Telegram thu nhỏ ảnh, vẫn thấy xu hướng.
    const before = Math.min(real.length > 0 ? startIdx + 1 : pad, Math.max(20, Math.min(200, Math.floor(o.before ?? 60))))
    chart.timeScale().setVisibleLogicalRange({ from: startIdx - before + 0.5, to: right + 0.5 })
    flush()
    const shot = chart.takeScreenshot()
    flush()
    const body = shot.__svg?.body() ?? { defs: '', content: '' }
    const k = W / (shot.width || W)
    const paneW = chart.timeScale().width()
    const ts = chart.timeScale()
    const geo = {
      paneW,
      x0: ts.logicalToCoordinate(zone.from),
      x1: ts.logicalToCoordinate(zone.to),
      xLeft: ts.logicalToCoordinate(startIdx - before + 0.5) ?? 0,
      y: (p: number): number | null => host.priceToCoordinate(p),
      paneH: Math.max(1, plotH - ts.height()),
      priceAt: (y: number): number | null => host.coordinateToPrice(y),
    }
    return frame({ W, H, plotTop, plotH, k, sig, style, th, body, tz, o, empty: real.length === 0, fmt, geo, chartTf })
  } finally {
    chart.remove()
  }
}

type FrameIn = {
  W: number
  H: number
  plotTop: number
  plotH: number
  k: number
  sig: ChartSignal
  style: ChartStyle
  th: Theme
  body: { defs: string; content: string }
  tz: number
  o: ChartOptions
  empty: boolean
  fmt: (p: number) => string
  geo: { paneW: number; paneH: number; x0: number | null; x1: number | null; xLeft: number; y: (p: number) => number | null; priceAt: (y: number) => number | null }
  chartTf: string
}

function frame(f: FrameIn): string {
  const { W, H, plotTop, plotH, k, sig, style, th, fmt, geo } = f
  const long = sig.side === 'buy'
  const side = sideText(sig.side, style.labels)
  const sideColor = long ? PROFIT : LOSS
  const sym = bareSymbol(sig.symbol)
  const brand = (f.o.brand ?? 'OCEAN VIP').slice(0, 40)
  const sigTf = String(sig.tf).toUpperCase().slice(0, 8)
  const tfLine = f.chartTf && f.chartTf !== sigTf ? `${f.chartTf.slice(0, 8)} chart · signal ${sigTf}` : sigTf
  const out: string[] = []
  const push = (s: string) => out.push(s)

  push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Be Vietnam Pro">`)
  push(`<defs>${f.body.defs}<clipPath id="oc-plot"><rect x="0" y="0" width="${n1(geo.paneW)}" height="${plotH}"/></clipPath></defs>`)
  push(`<rect width="${W}" height="${H}" fill="${th.page}"/>`)

  // ── Đầu ảnh ───────────────────────────────────────────────
  const badgeW = Math.ceil(textWidth(side, 17, true) + 30)
  push(`<rect x="${PAD}" y="20" width="${badgeW}" height="38" rx="8" fill="${sideColor}"/>`)
  push(`<text x="${PAD + badgeW / 2}" y="45" font-size="17" font-weight="800" fill="#ffffff" text-anchor="middle" letter-spacing="0.6">${side}</text>`)
  const symX = PAD + badgeW + 16
  push(`<text x="${symX}" y="48" font-size="30" font-weight="800" fill="${th.strong}">${esc(sym)}</text>`)
  const metaX = symX + Math.ceil(textWidth(sym, 30, true)) + 18
  push(`<text x="${metaX}" y="36" font-size="14" font-weight="700" fill="${th.strong}">${esc(tfLine)}</text>`)
  push(`<text x="${metaX}" y="56" font-size="13" font-weight="500" fill="${th.muted}">${esc(fmtTime(sig.at, f.tz))}</text>`)
  push(`<text x="${W - PAD}" y="46" font-size="22" font-weight="800" fill="${th.strong}" text-anchor="end" letter-spacing="1">${esc(brand)}</text>`)

  // ── Dải 6 ô giá ───────────────────────────────────────────
  const risk = Math.abs(sig.entry - sig.sl)
  const pct = (p: number) => `${((Math.abs(p - sig.entry) / sig.entry) * 100).toFixed(2)}%`
  const diff = (p: number, sign: string) => `${sign}${fmt(Math.abs(p - sig.entry))}`
  const cells: { label: string; value: string; sub: string; color: string }[] = [
    { label: 'ENTRY', value: fmt(sig.entry), sub: side, color: th.strong },
    { label: 'STOP LOSS', value: fmt(sig.sl), sub: `${diff(sig.sl, '−')} · ${pct(sig.sl)}`, color: LOSS },
    { label: 'TP1', value: fmt(sig.tp1), sub: `${diff(sig.tp1, '+')} · ${pct(sig.tp1)}`, color: PROFIT },
    { label: 'TP2', value: fmt(sig.tp2), sub: `${diff(sig.tp2, '+')} · ${pct(sig.tp2)}`, color: PROFIT },
    { label: 'TP3', value: fmt(sig.tp3), sub: `${diff(sig.tp3, '+')} · ${pct(sig.tp3)}`, color: PROFIT },
    { label: 'RISK : REWARD', value: rrText(sig), sub: risk > 0 ? `to TP3` : '', color: th.strong },
  ]
  const gap = 10
  const cw = (W - PAD * 2 - gap * (cells.length - 1)) / cells.length
  const cy = HEAD
  const ch = STRIP - 14
  cells.forEach((c, i) => {
    const x = PAD + i * (cw + gap)
    push(`<rect x="${n1(x)}" y="${cy}" width="${n1(cw)}" height="${ch}" rx="8" fill="${th.card}" stroke="${th.cardLine}"/>`)
    push(`<rect x="${n1(x)}" y="${cy + 10}" width="3" height="${ch - 20}" rx="1.5" fill="${c.color === th.strong ? th.muted : c.color}"/>`)
    push(`<text x="${n1(x + 16)}" y="${cy + 21}" font-size="10.5" font-weight="700" fill="${th.muted}" letter-spacing="0.8">${esc(c.label)}</text>`)
    if (c.sub) push(`<text x="${n1(x + cw - 12)}" y="${cy + 21}" font-size="11" font-weight="600" fill="${th.muted}" text-anchor="end">${esc(c.sub)}</text>`)
    push(`<text x="${n1(x + 16)}" y="${cy + 46}" font-size="20" font-weight="800" fill="${c.color}">${esc(c.value)}</text>`)
  })

  // ── Chart ────────────────────────────────────────────────
  push(`<g transform="translate(0 ${plotTop})">`)
  push(`<rect width="${W}" height="${plotH}" fill="${th.plot}"/>`)
  // Chữ mờ giữa nền (symbol + khung), như chart TradingView.
  const wmX = geo.x0 !== null && geo.x0 > geo.paneW * 0.45 ? (Math.max(0, geo.xLeft) + geo.x0) / 2 : geo.paneW / 2
  push(`<text x="${n1(wmX)}" y="${n1(plotH / 2 + 22)}" font-size="72" font-weight="800" fill="${th.watermark}" text-anchor="middle" letter-spacing="2">${esc(`${sym} · ${f.chartTf || sigTf}`)}</text>`)
  const ticks = priceTicks(geo)
  for (const t of ticks) push(`<line x1="0" y1="${n1(t.y)}" x2="${n1(geo.paneW)}" y2="${n1(t.y)}" stroke="${th.grid}" stroke-width="1"/>`)
  push(`<g${k !== 1 ? ` transform="scale(${k})"` : ''}>${f.body.content}</g>`)
  push(overlay(f))
  push('</g>')

  // ── Chân ảnh ─────────────────────────────────────────────
  const note = f.o.note ?? (f.empty ? 'No candle data from the EA yet · levels at the signal prices' : '')
  const attr = 'Chart: TradingView Lightweight Charts™ · tradingview.com'
  push(`<text x="${PAD}" y="${H - 12}" font-size="12" font-weight="500" fill="${th.muted}">${esc(note.slice(0, 90))}</text>`)
  push(`<text x="${W - PAD}" y="${H - 12}" font-size="12" font-weight="500" fill="${th.muted}" text-anchor="end">${esc(attr)}</text>`)
  push('</svg>')
  return out.join('')
}

/** Đường mức giá, chữ trong hộp vị thế, nhãn trục giá (tọa độ trong khung chart). */
function overlay(f: FrameIn): string {
  const { sig, th, fmt, geo, plotH, style } = f
  const long = sig.side === 'buy'
  const out: string[] = []
  const { x0, x1, paneW } = geo
  const pv = (p: number) => geo.y(p)
  if (x0 === null || x1 === null) return ''
  const bx0 = Math.max(0, x0)
  const bx1 = Math.min(paneW, x1)
  const levels = [
    { key: 'tp3', title: 'TP3', price: sig.tp3, color: PROFIT, w: 1.6, dash: '' },
    { key: 'tp2', title: 'TP2', price: sig.tp2, color: PROFIT, w: 1.2, dash: '5 4' },
    { key: 'tp1', title: 'TP1', price: sig.tp1, color: PROFIT, w: 1.2, dash: '5 4' },
    { key: 'entry', title: 'ENTRY', price: sig.entry, color: th.entry, w: 2, dash: '' },
    { key: 'sl', title: 'SL', price: sig.sl, color: LOSS, w: 1.6, dash: '' },
  ]
  out.push('<g clip-path="url(#oc-plot)">')
  // Đường Entry mờ kéo sang trái qua vùng nến (dễ so giá vào lệnh với nến).
  const ye = pv(sig.entry)
  if (ye !== null) out.push(`<line x1="${n1(geo.xLeft)}" y1="${n1(ye)}" x2="${n1(bx0)}" y2="${n1(ye)}" stroke="${th.entry}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="2 4"/>`)
  for (const l of levels) {
    const v = pv(l.price)
    if (v === null) continue
    out.push(`<line x1="${n1(bx0)}" y1="${n1(v)}" x2="${n1(bx1)}" y2="${n1(v)}" stroke="${l.color}" stroke-width="${l.w}"${l.dash ? ` stroke-dasharray="${l.dash}"` : ''}/>`)
  }
  // Viền trái của hộp (mốc nến vào lệnh).
  const yTop = pv(long ? sig.tp3 : sig.sl)
  const yBot = pv(long ? sig.sl : sig.tp3)
  if (yTop !== null && yBot !== null) out.push(`<line x1="${n1(bx0)}" y1="${n1(Math.min(yTop, yBot))}" x2="${n1(bx0)}" y2="${n1(Math.max(yTop, yBot))}" stroke="${th.entry}" stroke-opacity="0.35" stroke-width="1"/>`)

  // Chữ trong hộp: mức TP nhỏ sát trái, tổng lời/lỗ giữa vùng, nhãn hướng lệnh trên đường Entry.
  const boxW = bx1 - bx0
  const cx = bx0 + boxW / 2
  const tag = (x: number, y: number, text: string, color: string) =>
    `<text x="${n1(x)}" y="${n1(y)}" font-size="11.5" font-weight="700" fill="${color}">${esc(text)}</text>`
  const placed: number[] = []
  const free = (y: number, h: number) => placed.every((p) => Math.abs(p - y) >= h)
  if (ye !== null) placed.push(ye)
  for (const l of levels) {
    if (l.key === 'entry') continue
    const v = pv(l.price)
    if (v === null) continue
    // Chữ nằm phía trong hộp (vùng lời phía trên đường với lệnh mua, phía dưới với lệnh bán; SL ngược lại).
    const above = l.key === 'sl' ? !long : long
    const ty = above ? v + 15 : v - 6
    // 0.2.0: chữ chỉ đặt khi dải giữa vạch này và vạch kế bên đủ cao (ảnh 14:48: TP2 và TP3 sát nhau, chữ đè lên vạch TP2).
    const ys = levels.map((x) => pv(x.price)).filter((y): y is number => y !== null && Math.abs(y - v) > 0.5)
    const room = above ? Math.min(Infinity, ...ys.filter((y) => y > v).map((y) => y - v)) : Math.min(Infinity, ...ys.filter((y) => y < v).map((y) => v - y))
    if (room < 18) continue
    if (!free(ty - 4, 14) || ty < 12 || ty > plotH - 4) continue
    placed.push(ty - 4)
    out.push(tag(bx0 + 10, ty, l.title, l.color))
  }
  const zoneText = (pFrom: number, pTo: number, big: string, small: string, color: string) => {
    const a = pv(pFrom)
    const b = pv(pTo)
    if (a === null || b === null || boxW < 150) return
    const top = Math.min(a, b)
    const hgt = Math.abs(b - a)
    if (hgt < 44) return
    const my = top + hgt / 2
    out.push(`<text x="${n1(cx)}" y="${n1(my + 2)}" font-size="17" font-weight="800" fill="${color}" text-anchor="middle">${esc(big)}</text>`)
    out.push(`<text x="${n1(cx)}" y="${n1(my + 20)}" font-size="12" font-weight="600" fill="${color}" fill-opacity="0.85" text-anchor="middle">${esc(small)}</text>`)
  }
  const pctOf = (p: number) => `${((Math.abs(p - sig.entry) / sig.entry) * 100).toFixed(2)}%`
  // Tổng lời đặt vào dải TP rộng nhất (không đè lên vạch TP1/TP2).
  const bands: [number, number][] = [[sig.tp1, sig.tp2], [sig.tp2, sig.tp3]]
  const bandPx = (b: [number, number]) => Math.abs((pv(b[0]) ?? 0) - (pv(b[1]) ?? 0))
  const best = bandPx(bands[0] as [number, number]) >= bandPx(bands[1] as [number, number]) ? bands[0] : bands[1]
  zoneText((best as [number, number])[0], (best as [number, number])[1], `+${fmt(Math.abs(sig.tp3 - sig.entry))}`, `Target TP3 · ${pctOf(sig.tp3)}`, PROFIT)
  zoneText(sig.entry, sig.sl, `−${fmt(Math.abs(sig.sl - sig.entry))}`, `Risk · ${pctOf(sig.sl)}`, LOSS)
  if (ye !== null) {
    const side = sideText(sig.side, style.labels)
    const text = `${side} ${fmt(sig.entry)} · R:R ${rrText(sig)}`
    const w = Math.ceil(textWidth(text, 13, true) + 24)
    const px = Math.max(bx0 + 4, Math.min(bx1 - w - 4, cx - w / 2))
    out.push(`<rect x="${n1(px)}" y="${n1(ye - 12)}" width="${w}" height="24" rx="12" fill="${th.pillBg}" stroke="${long ? PROFIT : LOSS}" stroke-width="1.2"/>`)
    out.push(`<text x="${n1(px + w / 2)}" y="${n1(ye + 4.5)}" font-size="13" font-weight="800" fill="${th.pillText}" text-anchor="middle">${esc(text)}</text>`)
  }
  out.push('</g>')

  // Nhãn trục giá: tách nhau khi gần; vạch nối về đúng mức giá.
  const tagH = 22
  const tags: AxisTag[] = []
  for (const l of levels) {
    const v = pv(l.price)
    if (v === null) continue
    tags.push({ key: l.key, title: l.title, price: fmt(l.price), color: l.key === 'entry' ? th.entry : l.color, text: l.key === 'entry' ? th.plot : '#ffffff', y: v, at: v })
  }
  const ys = spreadLabels(
    tags.map((t) => t.at),
    tagH,
    2,
    2,
    plotH - 2,
  )
  const ax = paneW
  const aw = f.W - paneW
  // Số trên trục giá (bước tròn); bỏ số nằm sát nhãn mức giá để không chồng chữ.
  for (const t of priceTicks(geo)) {
    if (ys.some((y) => Math.abs(y - t.y) < tagH / 2 + 9) || t.y < 9 || t.y > geo.paneH - 6) continue
    out.push(`<text x="${n1(ax + 10)}" y="${n1(t.y + 4.5)}" font-size="13" font-weight="500" fill="${th.text}">${esc(t.label)}</text>`)
  }
  tags.forEach((t, i) => {
    const y = ys[i] as number
    if (Math.abs(y - t.at) > 1) {
      out.push(`<path d="M${n1(ax - 10)} ${n1(t.at)} L${n1(ax - 3)} ${n1(t.at)} L${n1(ax + 1)} ${n1(y)}" fill="none" stroke="${t.color}" stroke-width="1.2"/>`)
    }
    out.push(`<rect x="${n1(ax + 1)}" y="${n1(y - tagH / 2)}" width="${n1(aw - 4)}" height="${tagH}" rx="4" fill="${t.color}"/>`)
    out.push(`<text x="${n1(ax + 8)}" y="${n1(y + 4)}" font-size="10" font-weight="800" fill="${t.text}" fill-opacity="0.9">${t.title}</text>`)
    out.push(`<text x="${n1(ax + aw - 8)}" y="${n1(y + 4.5)}" font-size="13" font-weight="800" fill="${t.text}" text-anchor="end">${esc(t.price)}</text>`)
  })
  return out.join('')
}
