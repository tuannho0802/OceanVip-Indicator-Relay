/**
 * Kiểu ảnh chart vị thế theo từng nhóm (bản 0.1.8, round 7 "chart-style"). Dùng chung cho Server (VPS), Worker và giao diện.
 *
 * Mỗi nhóm Telegram / Zalo có một `chart_style`: chữ trên ảnh BUY/SELL hay LONG/SHORT, nền sáng/tối, màu nến tăng/giảm/râu nến và khung
 * thời gian của nến (mặc định theo khung của tín hiệu Entry). Vắng / NULL = mặc định. Ảnh dựng theo kiểu của từng nhóm (cùng kiểu thì
 * dùng chung một ảnh).
 */

export type ChartLabels = 'buy_sell' | 'long_short'
export type ChartTheme = 'dark' | 'light'
export type ChartStyle = {
  /** Chữ trên ảnh: BUY/SELL (mặc định) hoặc LONG/SHORT. */
  labels: ChartLabels
  /** Nền tối (mặc định) hoặc sáng. */
  theme: ChartTheme
  /** Màu thân nến tăng, `#rrggbb`. */
  up: string
  /** Màu thân nến giảm, `#rrggbb`. */
  down: string
  /** Màu râu nến: '' = theo màu thân (mặc định), hoặc `#rrggbb` cho mọi râu. */
  wick: string
  /** Khung nến: 'entry' = theo khung của tín hiệu (mặc định), hoặc M1 M3 M5 M15 M30 H1 H4 D1. */
  tf: string
  /** 0.2.0: số nến trước Entry vẽ lên ảnh (CHART_BAR_COUNTS, mặc định 60). Chốt chặn kiểm lỗ lịch sử trên đúng chừng này nến. */
  bars: number
  /** 0.2.0: tài khoản MT4/MT5 có nến được vẽ cho nhóm này ('' = theo cài đặt chung "Terminal lấy nến"). */
  src: string
  /** 0.2.0: kiểm chéo nến cho nhóm này: '' = theo cài đặt chung, 'off' = không kiểm chéo. */
  check: '' | 'off'
}

export const CHART_TFS = ['entry', 'M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'] as const
/** Số nến trước Entry chọn được (0.2.0). */
export const CHART_BAR_COUNTS = [30, 45, 60, 90, 120, 150] as const
export const CHART_STYLE_DEFAULT: Readonly<ChartStyle> = Object.freeze({ labels: 'buy_sell', theme: 'dark', up: '#089981', down: '#f23645', wick: '', tf: 'entry', bars: 60, src: '', check: '' })

const TFS = new Set<string>(CHART_TFS)
const KEYS = ['labels', 'theme', 'up', 'down', 'wick', 'tf', 'bars', 'src', 'check'] as const
const LOGIN_RE = /^\d{3,12}$/
const barsOf = (v: unknown): number | null => {
  const n = typeof v === 'string' && /^\d{1,3}$/.test(v.trim()) ? Number(v.trim()) : v
  return typeof n === 'number' && (CHART_BAR_COUNTS as readonly number[]).includes(n) ? n : null
}

/** `#abc` / `#AABBCC` → `#aabbcc`. null = không phải màu hex. */
export function hexColor(v: unknown): string | null {
  const s = String(v ?? '').trim().toLowerCase()
  const m3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s)
  if (m3) return `#${m3[1]}${m3[1]}${m3[2]}${m3[2]}${m3[3]}${m3[3]}`
  return /^#[0-9a-f]{6}$/.test(s) ? s : null
}

/** Đọc kiểu đã lưu (mạng, DB): giá trị hỏng thay bằng mặc định, không bao giờ ném lỗi. */
export function chartStyleOf(v: unknown): ChartStyle {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const d = CHART_STYLE_DEFAULT
  const tf = String(o.tf ?? '').trim().toUpperCase()
  return {
    labels: o.labels === 'long_short' ? 'long_short' : 'buy_sell',
    theme: o.theme === 'light' ? 'light' : 'dark',
    up: hexColor(o.up) ?? d.up,
    down: hexColor(o.down) ?? d.down,
    wick: o.wick === '' || o.wick === null || o.wick === undefined ? '' : (hexColor(o.wick) ?? ''),
    tf: tf === 'ENTRY' || tf === '' ? 'entry' : TFS.has(tf) ? tf : 'entry',
    bars: barsOf(o.bars) ?? d.bars,
    src: LOGIN_RE.test(String(o.src ?? '').trim()) ? String(o.src).trim() : '',
    check: o.check === 'off' ? 'off' : '',
  }
}

/** Đọc ở bản đồng bộ: vắng = undefined (bên gửi là bản cũ, gộp giữ giá trị bên kia). */
export const sanitizeChartStyle = (v: unknown): ChartStyle | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? chartStyleOf(v) : undefined)

/**
 * Ô người dùng gửi lên (PATCH nhóm `{chart_style}`): object (một phần, gộp vào `base`) hoặc `null` (về mặc định).
 * Giá trị sai = lỗi tiếng Việt (không lặng lẽ lưu khác ý người dùng). Khóa lạ bị bỏ qua.
 */
export function parseChartStyleInput(v: unknown, base?: ChartStyle): { ok: true; value: ChartStyle } | { ok: false; error: string } {
  if (v === null) return { ok: true, value: { ...CHART_STYLE_DEFAULT } }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: 'Kiểu ảnh chart không hợp lệ.' }
  const o = v as Record<string, unknown>
  const out: ChartStyle = { ...(base ?? CHART_STYLE_DEFAULT) }
  if ('labels' in o) {
    if (o.labels !== 'buy_sell' && o.labels !== 'long_short') return { ok: false, error: 'Chữ trên ảnh chỉ được BUY/SELL hoặc LONG/SHORT.' }
    out.labels = o.labels
  }
  if ('theme' in o) {
    if (o.theme !== 'dark' && o.theme !== 'light') return { ok: false, error: 'Nền ảnh chỉ được Tối hoặc Sáng.' }
    out.theme = o.theme
  }
  for (const k of ['up', 'down'] as const) {
    if (!(k in o)) continue
    const c = hexColor(o[k])
    if (!c) return { ok: false, error: `Màu nến ${k === 'up' ? 'tăng' : 'giảm'} phải dạng #rrggbb.` }
    out[k] = c
  }
  if ('wick' in o) {
    if (o.wick === '' || o.wick === null) out.wick = ''
    else {
      const c = hexColor(o.wick)
      if (!c) return { ok: false, error: 'Màu râu nến phải dạng #rrggbb (để trống = theo màu thân nến).' }
      out.wick = c
    }
  }
  if ('tf' in o) {
    const tf = String(o.tf ?? '').trim().toUpperCase()
    const v2 = tf === 'ENTRY' || tf === '' ? 'entry' : tf
    if (!TFS.has(v2)) return { ok: false, error: `Khung nến không có: ${String(o.tf).slice(0, 12)} (chọn Theo Entry, M1, M3, M5, M15, M30, H1, H4, D1).` }
    out.tf = v2
  }
  if ('bars' in o) {
    const n = barsOf(o.bars)
    if (n === null) return { ok: false, error: `Số nến trước Entry chỉ được ${CHART_BAR_COUNTS.join(', ')}.` }
    out.bars = n
  }
  if ('src' in o) {
    const v2 = String(o.src ?? '').trim()
    if (v2 !== '' && !LOGIN_RE.test(v2)) return { ok: false, error: 'Nến lấy từ: số tài khoản MT4/MT5 (3-12 chữ số), hoặc để trống (theo cài đặt chung).' }
    out.src = v2
  }
  if ('check' in o) {
    if (o.check !== '' && o.check !== 'off' && o.check !== null) return { ok: false, error: 'Kiểm chéo nến của nhóm chỉ được "Theo cài đặt chung" hoặc "Tắt".' }
    out.check = o.check === 'off' ? 'off' : ''
  }
  return { ok: true, value: out }
}

export const sameChartStyle = (a: ChartStyle | undefined, b: ChartStyle | undefined): boolean => chartStyleKey(chartStyleOf(a)) === chartStyleKey(chartStyleOf(b))
export const isDefaultChartStyle = (s: ChartStyle | undefined): boolean => sameChartStyle(s, CHART_STYLE_DEFAULT)

/** Khóa ngắn của một kiểu (bộ nhớ đệm ảnh: cùng kiểu dùng chung một ảnh). */
export const chartStyleKey = (s: ChartStyle): string => KEYS.map((k) => s[k]).join('|')

/** Ghi xuống DB: NULL = chưa từng đặt (mặc định). Chỉ ghi các khóa khác mặc định để JSON ngắn. */
export function chartStyleJson(v: ChartStyle | undefined | null): string | null {
  if (v === undefined || v === null) return null
  const s = chartStyleOf(v)
  const out: Partial<ChartStyle> = {}
  for (const k of KEYS) if (s[k] !== CHART_STYLE_DEFAULT[k]) (out as Record<string, unknown>)[k] = s[k]
  return JSON.stringify(out)
}
/** Đọc cột `chart_style_json`. NULL/hỏng = undefined (chưa đặt). */
export function chartStyleOfJson(j: string | null | undefined): ChartStyle | undefined {
  if (!j) return undefined
  try {
    return sanitizeChartStyle(JSON.parse(j))
  } catch {
    return undefined
  }
}

/** Khung nến dùng để vẽ: 'entry' → khung của tín hiệu. */
export const chartTfFor = (s: ChartStyle | undefined, signalTf: string): string => {
  const tf = chartStyleOf(s).tf
  return tf === 'entry' ? String(signalTf ?? '').trim().toUpperCase() : tf
}

/** Chữ hướng lệnh trên ảnh. */
export const sideText = (side: 'buy' | 'sell', labels: ChartLabels): string => (labels === 'long_short' ? (side === 'buy' ? 'LONG' : 'SHORT') : side === 'buy' ? 'BUY' : 'SELL')

/** Mô tả ngắn để hiện dưới công tắc: "Nền tối · BUY/SELL · nến theo Entry". */
export function chartStyleText(v: ChartStyle | undefined): string {
  const s = chartStyleOf(v)
  return [
    s.theme === 'light' ? 'Nền sáng' : 'Nền tối',
    s.labels === 'long_short' ? 'LONG/SHORT' : 'BUY/SELL',
    s.tf === 'entry' ? 'nến theo khung Entry' : `nến ${s.tf}`,
    `${s.bars} nến`,
    s.src ? `nến từ ${s.src}` : 'nến theo cài đặt chung',
    ...(s.check === 'off' ? ['không kiểm chéo'] : []),
  ].join(' · ')
}

/** Dữ liệu cho giao diện (bản cài + Worker dùng chung chữ). */
export const chartStyleMeta = () => ({
  tfs: [...CHART_TFS],
  barCounts: [...CHART_BAR_COUNTS],
  defaults: { ...CHART_STYLE_DEFAULT },
  text: {
    labels: { buy_sell: 'BUY / SELL', long_short: 'LONG / SHORT' },
    theme: { dark: 'Tối', light: 'Sáng' },
    tf: { entry: 'Theo Entry' } as Record<string, string>,
  },
})
