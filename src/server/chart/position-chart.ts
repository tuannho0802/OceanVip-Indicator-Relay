import { type Bar, bareSymbol, tfMinutes } from '../../shared/chart'
import { type LwcChart, type LwcSeries, lwcSession } from './lwc-env'
import { textWidth } from './svg-canvas'

/**
 * Ảnh chart vị thế Long/Short cho tin Entry: nến của symbol + hộp vị thế kiểu công cụ "Long/Short Position" của TradingView
 * (vùng lời xanh từ Entry tới TP3 có vạch TP1/TP2, vùng lỗ đỏ từ Entry tới SL), đường Entry/SL/TP1/TP2/TP3 đúng giá tín hiệu, nhãn trên trục giá.
 *
 * Vẽ bằng TradingView Lightweight Charts™ (Apache-2.0, giấy phép: assets/LICENSE-lightweight-charts.txt): nến, trục, lưới, đường giá là của thư viện;
 * hộp vị thế là một "series primitive" tự vẽ (thư viện mã nguồn mở không có sẵn công cụ Long/Short; bản Advanced Charts có nhưng cần giấy phép).
 * Thư viện chạy trong môi trường giả lập (lwc-env.ts), ghi nét vẽ thành SVG; phần đầu/chân ảnh vẽ thêm bằng SVG; resvg đổi PNG.
 */

export type ChartSignal = {
  side: 'buy' | 'sell'
  symbol: string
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
  width?: number
  height?: number
}

export const CHART_W = 1280
export const CHART_H = 720
const HEAD = 64
const FOOT = 34

const C = {
  bg: '#131722',
  panel: '#0f121a',
  grid: '#1e222d',
  text: '#b2b5be',
  strong: '#e8eaf0',
  muted: '#787b86',
  up: '#089981',
  down: '#f23645',
  entry: '#9598a1',
  profit: 'rgba(8, 153, 129, 0.2)',
  profitBand: 'rgba(8, 153, 129, 0.12)',
  loss: 'rgba(242, 54, 69, 0.2)',
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Số chữ số thập phân của một chuỗi số (`4088.700` = 3). */
export const decimalsOf = (raw: string | undefined | null): number => {
  const m = /\.(\d+)$/.exec(String(raw ?? '').trim())
  return m ? Math.min(8, (m[1] as string).length) : 0
}

function fmtTime(at: number, tz: number): string {
  const d = new Date((at + tz * 60) * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  const off = `UTC${tz >= 0 ? '+' : '−'}${Math.floor(Math.abs(tz) / 60)}${Math.abs(tz) % 60 ? `:${p(Math.abs(tz) % 60)}` : ''}`
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} (${off})`
}

type Zone = { from: number; to: number }

/** Hộp vị thế vẽ bằng series primitive (zOrder 'bottom': nến vẽ đè lên vùng màu như công cụ của TradingView). */
function positionPrimitive(sig: ChartSignal, zone: Zone, fmt: (p: number) => string) {
  let chart: LwcChart | null = null
  let series: LwcSeries | null = null
  const long = sig.side === 'buy'
  const xs = (): [number, number] | null => {
    if (!chart) return null
    const a = chart.timeScale().logicalToCoordinate(zone.from)
    const b = chart.timeScale().logicalToCoordinate(zone.to)
    return a === null || b === null ? null : [a, b]
  }
  const y = (p: number): number | null => series?.priceToCoordinate(p) ?? null
  type Scope = { context: CanvasRenderingContext2D; horizontalPixelRatio: number; verticalPixelRatio: number; mediaSize: { width: number; height: number } }
  type Target = { useBitmapCoordinateSpace(f: (s: Scope) => void): void; useMediaCoordinateSpace(f: (s: { context: CanvasRenderingContext2D; mediaSize: { width: number; height: number } }) => void): void }
  const fill = (ctx: CanvasRenderingContext2D, x0: number, x1: number, p0: number, p1: number, color: string, hr: number, vr: number) => {
    const a = y(p0)
    const b = y(p1)
    if (a === null || b === null) return
    ctx.fillStyle = color
    ctx.fillRect(Math.round(x0 * hr), Math.round(Math.min(a, b) * vr), Math.round((x1 - x0) * hr), Math.max(1, Math.round(Math.abs(b - a) * vr)))
  }
  const hline = (ctx: CanvasRenderingContext2D, x0: number, x1: number, p: number, color: string, w: number, dash: number[], hr: number, vr: number) => {
    const v = y(p)
    if (v === null) return
    ctx.strokeStyle = color
    ctx.lineWidth = w * hr
    ctx.setLineDash(dash.map((d) => d * hr))
    ctx.beginPath()
    ctx.moveTo(Math.round(x0 * hr), Math.round(v * vr) + 0.5)
    ctx.lineTo(Math.round(x1 * hr), Math.round(v * vr) + 0.5)
    ctx.stroke()
    ctx.setLineDash([])
  }
  const pill = (ctx: CanvasRenderingContext2D, cx: number, cy: number, text: string, bg: string, color: string, size: number) => {
    ctx.font = `bold ${size}px 'Be Vietnam Pro'`
    const w = textWidth(text, size, true) + 16
    const h = size + 10
    ctx.fillStyle = bg
    ctx.beginPath()
    ctx.roundRect(cx - w / 2, cy - h / 2, w, h, 4)
    ctx.fill()
    ctx.fillStyle = color
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, cx, cy)
  }
  const pct = (p: number) => `${((Math.abs(p - sig.entry) / sig.entry) * 100).toFixed(2)}%`
  const diff = (p: number) => fmt(Math.abs(p - sig.entry))
  const rr = Math.abs(sig.entry - sig.sl) > 0 ? Math.abs(sig.tp3 - sig.entry) / Math.abs(sig.entry - sig.sl) : 0
  const back = {
    zOrder: () => 'bottom',
    renderer: () => ({
      draw: (t: Target) =>
        t.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
          const x = xs()
          if (!x) return
          const [x0, x1] = x
          fill(ctx, x0, x1, sig.entry, sig.sl, C.loss, hr, vr)
          fill(ctx, x0, x1, sig.entry, sig.tp3, C.profit, hr, vr)
          fill(ctx, x0, x1, sig.entry, sig.tp1, C.profitBand, hr, vr)
          hline(ctx, x0, x1, sig.tp1, C.up, 1, [4, 3], hr, vr)
          hline(ctx, x0, x1, sig.tp2, C.up, 1, [4, 3], hr, vr)
          hline(ctx, x0, x1, sig.tp3, C.up, 1.5, [], hr, vr)
          hline(ctx, x0, x1, sig.sl, C.down, 1.5, [], hr, vr)
        }),
    }),
  }
  const front = {
    zOrder: () => 'normal',
    renderer: () => ({
      draw: (t: Target) =>
        t.useMediaCoordinateSpace(({ context: ctx }) => {
          const x = xs()
          if (!x) return
          const [x0, x1] = x
          const mid = (x0 + x1) / 2
          ctx.save()
          // Đường Entry đậm trong hộp + nhãn giữa hộp.
          const ye = y(sig.entry)
          if (ye !== null) {
            ctx.strokeStyle = C.strong
            ctx.lineWidth = 2
            ctx.beginPath()
            ctx.moveTo(x0, ye)
            ctx.lineTo(x1, ye)
            ctx.stroke()
            pill(ctx, mid, ye, `${long ? 'LONG' : 'SHORT'} ${fmt(sig.entry)} · R:R 1:${rr.toFixed(2).replace(/\.?0+$/, '')}`, '#2a2e39', C.strong, 13)
          }
          const yt = y(sig.tp3)
          if (yt !== null) pill(ctx, mid, yt + (long ? -15 : 15), `TP3 ${fmt(sig.tp3)} · +${diff(sig.tp3)} (${pct(sig.tp3)})`, C.up, '#ffffff', 12)
          const ys = y(sig.sl)
          if (ys !== null) pill(ctx, mid, ys + (long ? 15 : -15), `SL ${fmt(sig.sl)} · −${diff(sig.sl)} (${pct(sig.sl)})`, C.down, '#ffffff', 12)
          ctx.font = "bold 11px 'Be Vietnam Pro'"
          ctx.textAlign = 'right'
          ctx.textBaseline = 'bottom'
          for (const [label, p] of [['TP1', sig.tp1], ['TP2', sig.tp2]] as const) {
            const v = y(p)
            if (v === null) continue
            ctx.fillStyle = '#7ee0c7'
            ctx.fillText(`${label} ${fmt(p)} · +${diff(p)}`, x1 - 6, long ? v - 3 : v + 15)
          }
          ctx.restore()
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
    paneViews: () => [back, front],
  }
}

/**
 * Dựng SVG của ảnh chart. `bars` (đã đúng khung của tín hiệu, giờ UTC) rỗng/null = vẽ hộp vị thế và đường giá trên nền trống, kèm ghi chú.
 * Ném lỗi nếu thiếu thư viện (bộ cài hỏng).
 */
export function positionChartSvg(sig: ChartSignal, bars: readonly Bar[] | null, o: ChartOptions = {}): string {
  const W = o.width ?? CHART_W
  const H = o.height ?? CHART_H
  const tz = Number.isFinite(o.tz) ? (o.tz as number) : 420
  const plotH = H - HEAD - FOOT
  const tfSec = (tfMinutes(sig.tf) ?? 1) * 60
  const digits = Math.max(0, Math.min(8, Math.floor(sig.digits)))
  const fmt = (p: number) => p.toFixed(digits)
  const shift = tz * 60
  const lo = Math.min(sig.sl, sig.tp3, sig.entry)
  const hi = Math.max(sig.sl, sig.tp3, sig.entry)

  const { L, container, flush } = lwcSession(1)
  const chart = L.createChart(container, {
    width: W,
    height: plotH,
    autoSize: false,
    layout: { background: { type: 'solid', color: C.bg }, textColor: C.text, fontFamily: "'Be Vietnam Pro'", fontSize: 12, attributionLogo: false },
    grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
    rightPriceScale: { borderColor: '#2a2e39', scaleMargins: { top: 0.08, bottom: 0.08 } },
    timeScale: { borderColor: '#2a2e39', timeVisible: true, secondsVisible: false, rightOffset: 0, fixLeftEdge: false },
    crosshair: { mode: 2 },
    handleScroll: false,
    handleScale: false,
  })
  try {
    const priceFormat = { type: 'price', precision: digits, minMove: 1 / 10 ** digits }
    const autoscale = (orig: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
      const r = orig()
      const min = Math.min(r?.priceRange.minValue ?? lo, lo)
      const max = Math.max(r?.priceRange.maxValue ?? hi, hi)
      const pad = (max - min) * 0.04
      return { priceRange: { minValue: min - pad, maxValue: max + pad } }
    }
    const series = chart.addSeries(L.CandlestickSeries, {
      upColor: C.up,
      downColor: C.down,
      borderVisible: false,
      wickUpColor: C.up,
      wickDownColor: C.down,
      priceFormat,
      priceLineVisible: false,
      lastValueVisible: false,
      autoscaleInfoProvider: autoscale,
    })
    const real = (bars ?? []).filter((b) => b.t > 0)
    // Thời gian trục: dời theo múi giờ để trục hiện giờ địa phương (Lightweight Charts hiện giờ UTC).
    const data: Record<string, number>[] = real.map((b) => ({ time: b.t + shift, open: b.o, high: b.h, low: b.l, close: b.c }))
    const lastT = real.length > 0 ? (real[real.length - 1] as Bar).t : Math.floor(sig.at / tfSec) * tfSec
    const FUTURE = 36
    const AHEAD = 26
    const pad = real.length === 0 ? 40 : 0
    const whites: Record<string, number>[] = []
    for (let k = real.length === 0 ? -pad : 1; k <= FUTURE; k++) whites.push({ time: lastT + k * tfSec + shift })
    let host = series
    if (real.length === 0) {
      // Không có nến: một series đường trong suốt giữ thang giá quanh SL…TP3 để vẫn vẽ được hộp vị thế và đường giá.
      const ghost = chart.addSeries(L.LineSeries, { color: 'rgba(0, 0, 0, 0)', lineVisible: false, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat })
      ghost.setData([...whites.slice(0, pad).map((w, i) => ({ ...w, value: i % 2 ? hi : lo })), ...whites.slice(pad).map((w) => ({ time: w.time }))])
      series.setData([])
      host = ghost
    } else series.setData([...data, ...whites])
    // Vị trí (logical) của nến chứa lúc vào lệnh: hộp bắt đầu từ đó, dài AHEAD nến.
    let startIdx = real.length > 0 ? real.length - 1 : pad
    if (real.length > 0) {
      const at = Math.floor(sig.at / tfSec) * tfSec
      const i = real.findIndex((b) => b.t >= at)
      if (i >= 0) startIdx = i
    }
    const zone = { from: startIdx, to: startIdx + AHEAD }
    for (const [title, price, color, style, width] of [
      ['TP3', sig.tp3, C.up, 0, 1],
      ['TP2', sig.tp2, C.up, 2, 1],
      ['TP1', sig.tp1, C.up, 2, 1],
      ['Entry', sig.entry, C.entry, 0, 1],
      ['SL', sig.sl, C.down, 0, 1],
    ] as const) {
      host.createPriceLine({ price, color, lineWidth: width, lineStyle: style, axisLabelVisible: true, title, lineVisible: true })
    }
    host.attachPrimitive(positionPrimitive(sig, zone, fmt))
    const total = real.length > 0 ? real.length + FUTURE : pad + FUTURE + 1
    const right = startIdx + AHEAD + 4
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(-2, right - Math.min(total, 110)), to: right })
    flush()
    const shot = chart.takeScreenshot()
    flush()
    const body = shot.__svg?.body() ?? { defs: '', content: '' }
    return frame(W, H, plotH, shot.width, sig, body, tz, o, real.length === 0)
  } finally {
    chart.remove()
  }
}

function frame(W: number, H: number, plotH: number, shotW: number, sig: ChartSignal, body: { defs: string; content: string }, tz: number, o: ChartOptions, empty: boolean): string {
  const long = sig.side === 'buy'
  const side = long ? 'BUY' : 'SELL'
  const sideW = textWidth(side, 18, true) + 26
  const sym = bareSymbol(sig.symbol)
  const brand = (o.brand ?? 'OCEAN VIP').slice(0, 40)
  const k = W / (shotW || W)
  const note = empty ? 'Chưa có dữ liệu nến (EA chưa gửi) · hộp vị thế đúng giá tín hiệu' : (o.note ?? '')
  const attr = 'Chart: TradingView Lightweight Charts™ · tradingview.com'
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Be Vietnam Pro">`,
    `<defs>${body.defs}</defs>`,
    `<rect width="${W}" height="${H}" fill="${C.panel}"/>`,
    `<rect x="20" y="16" width="${sideW}" height="32" rx="6" fill="${long ? C.up : C.down}"/>`,
    `<text x="${20 + sideW / 2}" y="38.5" font-size="18" font-weight="700" fill="#ffffff" text-anchor="middle">${side}</text>`,
    `<text x="${36 + sideW}" y="39" font-size="24" font-weight="800" fill="${C.strong}">${esc(sym)}</text>`,
    `<text x="${36 + sideW + textWidth(sym, 24, true) + 14}" y="38" font-size="18" font-weight="600" fill="${C.muted}">· ${esc(String(sig.tf).toUpperCase().slice(0, 8))} · ${esc(fmtTime(sig.at, tz))}</text>`,
    `<text x="${W - 22}" y="39" font-size="20" font-weight="800" fill="${C.strong}" text-anchor="end">${esc(brand)}</text>`,
    `<g transform="translate(0 ${HEAD})${k !== 1 ? ` scale(${k})` : ''}"><rect width="${W}" height="${plotH}" fill="${C.bg}"/>${body.content}</g>`,
    `<text x="20" y="${H - 12}" font-size="12" fill="${C.muted}">${esc(note.slice(0, 90))}</text>`,
    `<text x="${W - 20}" y="${H - 12}" font-size="12" fill="${C.muted}" text-anchor="end">${esc(attr)}</text>`,
    '</svg>',
  ].join('')
}
