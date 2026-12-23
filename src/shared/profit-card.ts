/**
 * Ảnh tổng kết lợi nhuận gửi Telegram (bản 0.1.5): phần thuần (không I/O) dùng cho Server trên VPS và test.
 *
 *  - Lệnh đã đóng (`Deal`) do EA báo trong ping (`dl=`), Server lưu bảng `deals` theo tài khoản.
 *  - `summarize`: gom các lệnh của một khoảng thời gian thành số liệu của thẻ (tổng lãi, pip, số lệnh thắng, % tài khoản).
 *  - `buildCardSvg`: vẽ thẻ bằng SVG (bố cục giống ảnh mẫu "KẾT QUẢ LỆNH", tông màu Ocean). Server đổi SVG thành PNG bằng resvg (WASM),
 *    phông Be Vietnam Pro đóng kèm, nên chữ Việt hiện đúng và không cần trình duyệt trên VPS.
 *  - `buildCaption`: chữ đi kèm ảnh (HTML của Telegram, tối đa 1024 ký tự).
 */

export type Deal = {
  ticket: number
  symbol: string
  side: 'buy' | 'sell'
  volume: number
  open: number | null
  close: number | null
  /** Giờ mở / đóng lệnh (giây Unix, UTC). */
  open_time: number | null
  close_time: number
  /** Lãi/lỗ ròng của lệnh (đã gồm swap + phí), theo tiền tệ tài khoản. */
  profit: number
}

export type CardKind = 'period' | 'goal' | 'test'
/** Ngôn ngữ chữ trên ảnh / chữ kèm ảnh (bản 0.1.6: mặc định tiếng Anh). */
export type CardLang = 'en' | 'vi'
/** Bảng màu của ảnh. */
export type CardTheme = 'ocean' | 'gold'
export const CARD_LANGS: readonly CardLang[] = ['en', 'vi']
export const CARD_THEMES: readonly CardTheme[] = ['ocean', 'gold']

export type CardBrand = {
  /** Dòng trên cùng của thẻ, ví dụ "OCEAN VIP · XAUUSD Signals". */
  title: string
  /** Chữ trên huy hiệu khi không có logo (tối đa 2 dòng, cách bằng khoảng trắng đầu tiên). */
  badge: string
  /** Logo riêng: data:image/png|jpeg;base64,… (null = huy hiệu chữ). */
  logo: string | null
  footer_lead: string
  /** Địa chỉ web ở dải cuối thẻ. Rỗng = không vẽ dải quảng bá. */
  footer_site: string
  footer_btn: string
  disclaimer: string
}

export type Challenge = { name: string; day: number; days: number; pct: number }

export type CardData = {
  kind: CardKind
  /** Nhãn nhỏ phía trên tên symbol, ví dụ "TỔNG KẾT 6 GIỜ". */
  label: string
  /** Thời điểm hiện trên thẻ (giây Unix) và múi giờ (phút, +420 = giờ VN). */
  at: number
  tz: number
  currency: string
  deals: Deal[]
  /** Số dư tài khoản lúc đầu kỳ (để tính %); null = không hiện %. */
  base_balance: number | null
  challenge: Challenge | null
  brand: CardBrand
  pips?: Record<string, number>
  /** Vắng = 'en'. */
  lang?: CardLang
  /** Vắng = 'ocean'. */
  theme?: CardTheme
  /** Hiện số pip (vắng = có). */
  show_pips?: boolean
  /** Hiện % tài khoản (vắng = có, khi biết số dư). */
  show_pct?: boolean
  /** Số dòng lệnh vẽ tối đa (1–8, vắng = 8). */
  max_rows?: number
}

export type Summary = {
  count: number
  wins: number
  losses: number
  total: number
  pips: number
  /** % so với số dư đầu kỳ (null = không biết số dư). */
  pct: number | null
  symbols: string[]
  sides: ('buy' | 'sell')[]
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Số liệu

/** Tên symbol để so khớp / đoán pip: viết hoa, bỏ tiền tố sàn (`OANDA:`), bỏ hậu tố của sàn (`.s`, `m`, `-ECN`, `_i`...). */
export function baseSymbol(s: string): string {
  let t = s.trim().toUpperCase()
  const c = t.lastIndexOf(':')
  if (c >= 0) t = t.slice(c + 1)
  t = t.replace(/[._#-].*$/, '')
  // Hậu tố một chữ thường gặp sau cặp 6 chữ (XAUUSDm, EURUSDc...).
  if (/^[A-Z]{6}[A-Z]$/.test(t)) t = t.slice(0, 6)
  return t
}

/** Kích thước 1 pip theo tên symbol (XAUUSD: 0.1 như ảnh mẫu: 3595.77 → 3590.70 = 50.7 pip). `over` = người dùng đặt riêng. */
export function pipSize(symbol: string, over: Record<string, number> = {}): number {
  const b = baseSymbol(symbol)
  for (const [k, v] of Object.entries(over)) if (v > 0 && (baseSymbol(k) === b || b.startsWith(baseSymbol(k)))) return v
  if (/XAU|GOLD/.test(b)) return 0.1
  if (/XAG|SILVER/.test(b)) return 0.01
  if (/BTC|ETH|SOL|XRP|LTC|BNB/.test(b)) return 1
  if (/JPY/.test(b)) return 0.01
  if (/^(US30|DJI|DJ30|NAS|NDX|US100|SPX|US500|GER|DE30|DE40|UK100|JP225|NI225|HK50|AUS200)/.test(b)) return 1
  if (/OIL|WTI|BRENT|XTI|XBR/.test(b)) return 0.01
  return 0.0001
}

/** Pip của một lệnh (dương = có lợi). null nếu thiếu giá mở/đóng. */
export function dealPips(d: Deal, over: Record<string, number> = {}): number | null {
  if (d.open === null || d.close === null) return null
  const diff = (d.close - d.open) * (d.side === 'buy' ? 1 : -1)
  return diff / pipSize(d.symbol, over)
}

export function summarize(deals: readonly Deal[], baseBalance: number | null, over: Record<string, number> = {}): Summary {
  let total = 0
  let pips = 0
  let wins = 0
  let losses = 0
  const symbols: string[] = []
  const sides: ('buy' | 'sell')[] = []
  for (const d of deals) {
    total += d.profit
    pips += dealPips(d, over) ?? 0
    if (d.profit > 0) wins++
    else if (d.profit < 0) losses++
    if (!symbols.includes(d.symbol)) symbols.push(d.symbol)
    if (!sides.includes(d.side)) sides.push(d.side)
  }
  total = Math.round(total * 100) / 100
  return { count: deals.length, wins, losses, total, pips: Math.round(pips * 10) / 10, pct: baseBalance && baseBalance > 0 ? (total / baseBalance) * 100 : null, symbols, sides }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Định dạng chữ số

/** 1555.28 → "1,555.28" (giống ảnh mẫu). */
export function fmtMoney(v: number): string {
  const a = Math.abs(v)
  const [i, f] = a.toFixed(2).split('.') as [string, string]
  return `${i.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${f}`
}
export const signed = (v: number, s: string): string => `${v > 0 ? '+' : v < 0 ? '−' : ''}${s}`

/** Đơn vị tiền hiện trên thẻ: USD → "$", tài khoản cent (USC/USc) → "USC", khác → mã tiền tệ. */
export function currencyMark(cur: string): string {
  const c = cur.trim()
  if (c === '' || c.toUpperCase() === 'USD') return '$'
  if (/^us[cç]$/i.test(c) || c.toUpperCase() === 'CENT') return 'USC'
  return c.toUpperCase().slice(0, 4)
}
export const money = (v: number, cur: string): string => `${signed(v, fmtMoney(v))} ${currencyMark(cur)}`
/** Pip: số nguyên khi ≥ 10, một chữ số thập phân khi nhỏ hơn. */
export function fmtPips(v: number): string {
  const a = Math.abs(v)
  return signed(v, a >= 10 ? String(Math.round(a)) : a.toFixed(1))
}
/** %: tiếng Việt dấu phẩy thập phân ("+35,8%"), tiếng Anh dấu chấm ("+35.8%"). */
export const fmtPct = (v: number, lang: CardLang = 'vi'): string => {
  const a = Math.abs(v).toFixed(Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2)
  return `${signed(v, lang === 'vi' ? a.replace('.', ',') : a)}%`
}

/** Giờ theo múi `tz` (phút). `dd/MM/yyyy HH:mm`. */
export function fmtTime(t: number, tz: number, withSec = false): { date: string; time: string; dot: string } {
  const d = new Date((t + tz * 60) * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  const y = d.getUTCFullYear()
  const mo = p(d.getUTCMonth() + 1)
  const da = p(d.getUTCDate())
  const time = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}${withSec ? `:${p(d.getUTCSeconds())}` : ''}`
  return { date: `${da}/${mo}/${y}`, time, dot: `${y}.${mo}.${da} ${time}` }
}
export const tzLabel = (tz: number, lang: CardLang = 'vi'): string => (tz === 420 && lang === 'vi' ? 'giờ VN' : `UTC${tz >= 0 ? '+' : '−'}${Math.floor(Math.abs(tz) / 60)}${Math.abs(tz) % 60 ? `:${String(Math.abs(tz) % 60).padStart(2, '0')}` : ''}`)

/** Số giá: giữ số chữ số thập phân hợp lý (vàng 2, forex 5, JPY 3). */
export function fmtPrice(v: number | null, symbol: string): string {
  if (v === null) return '—'
  const pip = pipSize(symbol)
  const dec = pip >= 1 ? 2 : pip >= 0.1 ? 2 : pip >= 0.01 ? 3 : 5
  return v.toFixed(dec)
}

// ---------------------------------------------------------------------------------------------------------------------------------
// SVG

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const clip = (s: string, n: number): string => {
  const a = [...s.normalize('NFC')]
  return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join('')
}

/** Bảng màu của ảnh. */
export type Palette = {
  deep: string
  navy: string
  blue: string
  teal: string
  aqua: string
  foam: string
  sand: string
  sky: string
  ink: string
  muted: string
  win: string
  winText: string
  loss: string
  buy: string
  sell: string
  rowAlt: string
  rule: string
  /** Hai đầu dải màu của số tổng lãi và của nút. */
  totalA: string
  totalB: string
  btnB: string
}

/** Màu Ocean: biển sâu → xanh ngọc. */
export const OCEAN: Palette = {
  deep: '#041b33',
  navy: '#06305a',
  blue: '#0b5d91',
  teal: '#0e8fa3',
  aqua: '#2ee6d6',
  foam: '#c9f7f2',
  sand: '#ffd27a',
  sky: '#eaf6ff',
  ink: '#0b2239',
  muted: '#5b7287',
  win: '#0aa37f',
  winText: '#0284c7',
  loss: '#e5484d',
  buy: '#10b981',
  sell: '#f0616d',
  rowAlt: '#f5fbff',
  rule: '#d6e9f5',
  totalA: '#0a8f8a',
  totalB: '#10b981',
  btnB: '#7cf5c8',
}

/** Màu Gold: nâu đêm → vàng kim (cho thương hiệu "Gold"). */
export const GOLD: Palette = {
  deep: '#17110a',
  navy: '#2e2210',
  blue: '#6b4e16',
  teal: '#a87b23',
  aqua: '#f4c25b',
  foam: '#fbefcf',
  sand: '#ffe39a',
  sky: '#fff8e8',
  ink: '#2a1f0e',
  muted: '#7a6a52',
  win: '#c9971f',
  winText: '#a4720c',
  loss: '#d9434a',
  buy: '#10b981',
  sell: '#f0616d',
  rowAlt: '#fffaf0',
  rule: '#efe2c4',
  totalA: '#a8740b',
  totalB: '#e0a82e',
  btnB: '#ffe08a',
}

export const paletteOf = (theme: CardTheme | undefined): Palette => (theme === 'gold' ? GOLD : OCEAN)

/** Chữ cố định trên ảnh theo ngôn ngữ. */
type Words = {
  wins: (w: number, n: number, pos: boolean) => string
  symbols: (n: number) => string
  pips: (s: string) => string
  challenge: (name: string, day: number, days: number, pct: string, short: string) => string
  empty: string
  more: (n: number, w: number, c: number) => string
  total: (pos: boolean) => string
  trades: (n: number) => string
  ofAccount: (pct: string) => string
  btn: string
}

const WORDS: Record<CardLang, Words> = {
  en: {
    wins: (w, n) => `${w}/${n} ${n === 1 ? 'win' : 'wins'}`,
    symbols: (n) => `${n} symbols`,
    pips: (s) => `${s} pips`,
    challenge: (name, day, days, pct, short) => `${name} · Day ${day}/${days} · ${short} to date ${pct}`,
    empty: 'No closed trades in this period',
    more: (n, w, c) => `… and ${n} more ${n === 1 ? 'trade' : 'trades'} (${w}/${c} in profit)`,
    total: (pos) => (pos ? 'TOTAL PROFIT' : 'TOTAL LOSS'),
    trades: (n) => `${n} ${n === 1 ? 'trade' : 'trades'}`,
    ofAccount: (pct) => `${pct} of account`,
    btn: 'Join now',
  },
  vi: {
    wins: (w, n, pos) => `${w}/${n} lệnh ${pos ? 'chốt lãi' : 'có lãi'}`,
    symbols: (n) => `${n} symbol`,
    pips: (s) => `${s} pip`,
    challenge: (name, day, days, pct, short) => `${name} · Ngày ${day}/${days} · ${short} tới giờ ${pct}`,
    empty: 'Chưa có lệnh nào đóng trong khoảng này',
    more: (n, w, c) => `… và ${n} lệnh khác (${w}/${c} lệnh lãi)`,
    total: (pos) => (pos ? 'TỔNG LÃI' : 'TỔNG LỖ'),
    trades: (n) => `${n} lệnh`,
    ofAccount: (pct) => `${pct} tài khoản`,
    btn: 'Tham gia ngay',
  },
}
export const cardLang = (v: unknown): CardLang => (v === 'vi' ? 'vi' : 'en')

/** Dòng challenge trên ảnh / trong chữ kèm ảnh. */
export function challengeText(ch: Challenge, lang: CardLang = 'en', withShort = true): string {
  const name = clip(ch.name, 28)
  const pct = fmtPct(ch.pct, lang)
  if (!withShort) return lang === 'vi' ? `${name} · Ngày ${ch.day}/${ch.days} · ${pct}` : `${name} · Day ${ch.day}/${ch.days} · ${pct}`
  return WORDS[lang].challenge(name, ch.day, ch.days, pct, name.split(/\s*#/)[0] || 'Challenge')
}

export const CARD_W = 1080
/** Độ rộng ký tự (đơn vị em) của Be Vietnam Pro Regular cho chữ số: để đặt mũi tên vẽ tay giữa giá mở và giá đóng (phông không có ký tự →). */
const ADV_REG: Record<string, number> = { '0': 0.676, '1': 0.385, '2': 0.651, '3': 0.66, '4': 0.71, '5': 0.66, '6': 0.68, '7': 0.594, '8': 0.634, '9': 0.68, '.': 0.286, ',': 0.303, '+': 0.608, '−': 0.636, ' ': 0.23, '—': 1 }
export const textWidth = (s: string, size: number): number => [...s].reduce((w, ch) => w + (ADV_REG[ch] ?? 0.62), 0) * size
/** Mũi tên → vẽ bằng đường (phông không có ký tự U+2192). */
const arrow = (x: number, y: number, len: number, color: string, w = 2.5): string =>
  `<path d="M${x} ${y} H${x + len} M${x + len - 8} ${y - 7} L${x + len} ${y} L${x + len - 8} ${y + 7}" stroke="${color}" stroke-width="${w}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
const FONT = 'Be Vietnam Pro'
/** Số dòng lệnh vẽ tối đa; còn lại gộp thành một dòng "và N lệnh khác". */
export const CARD_MAX_ROWS = 8

function t(x: number, y: number, size: number, weight: number, fill: string, text: string, extra = ''): string {
  return `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}"${extra}>${esc(text)}</text>`
}

function badgeSvg(x: number, y: number, s: number, brand: CardBrand, P: Palette): string {
  if (brand.logo && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(brand.logo)) {
    return `<clipPath id="lg"><rect x="${x}" y="${y}" width="${s}" height="${s}" rx="28"/></clipPath>
<image x="${x}" y="${y}" width="${s}" height="${s}" href="${brand.logo}" clip-path="url(#lg)" preserveAspectRatio="xMidYMid slice"/>
<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="28" fill="none" stroke="${P.aqua}" stroke-opacity="0.55" stroke-width="3"/>`
  }
  const words = clip(brand.badge || 'OCEAN VIP', 24).toUpperCase().split(/\s+/).filter(Boolean)
  const l1 = words[0] ?? 'OCEAN'
  const l2 = words.slice(1).join(' ')
  const fs1 = l1.length > 7 ? Math.max(20, Math.floor(190 / l1.length)) : 30
  return `<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="28" fill="url(#badge)"/>
<rect x="${x}" y="${y}" width="${s}" height="${s}" rx="28" fill="none" stroke="${P.aqua}" stroke-opacity="0.6" stroke-width="3"/>
<path d="M${x + 14} ${y + s - 52} q ${s / 8} -22 ${s / 4} 0 t ${s / 4} 0 t ${s / 4} 0 t ${s / 4 - 28} 0 v 38 h ${-(s - 28)} z" fill="${P.aqua}" fill-opacity="0.35"/>
<path d="M${x + 14} ${y + s - 36} q ${s / 8} -18 ${s / 4} 0 t ${s / 4} 0 t ${s / 4} 0 t ${s / 4 - 28} 0 v 22 h ${-(s - 28)} z" fill="${P.foam}" fill-opacity="0.45"/>
<circle cx="${x + s - 22}" cy="${y + 22}" r="8" fill="${P.sand}"/>
${t(x + s / 2, y + (l2 ? 70 : 84), fs1, 800, '#ffffff', l1, ' text-anchor="middle" letter-spacing="1"')}
${l2 ? t(x + s / 2, y + 98, 20, 700, P.foam, clip(l2, 12), ' text-anchor="middle" letter-spacing="3"') : ''}`
}

/** Dải sóng trang trí (nhiều lớp, mờ). */
function waves(y: number, w: number, color: string, op: number, amp: number, len: number, phase = 0): string {
  let d = `M0 ${y}`
  for (let x = -phase; x < w + len; x += len) d += ` Q ${x + len / 4} ${y - amp} ${x + len / 2} ${y} T ${x + len} ${y}`
  return `<path d="${d} V ${y + 400} H 0 Z" fill="${color}" fill-opacity="${op}"/>`
}

/**
 * Vẽ thẻ. Chiều cao tự tính theo số dòng lệnh. Trả SVG đầy đủ (chưa nhúng phông: Server nạp phông khi đổi sang PNG).
 */
export function buildCardSvg(c: CardData): string {
  const W = CARD_W
  const lang = cardLang(c.lang)
  const L = WORDS[lang]
  const P = paletteOf(c.theme)
  const showPips = c.show_pips !== false
  const showPct = c.show_pct !== false
  const maxRows = Number.isInteger(c.max_rows) && (c.max_rows as number) >= 1 ? Math.min(CARD_MAX_ROWS, c.max_rows as number) : CARD_MAX_ROWS
  const sum = summarize(c.deals, c.base_balance, c.pips)
  const cur = c.currency
  const rows = [...c.deals].sort((a, b) => b.close_time - a.close_time)
  // Còn lệnh không vẽ hết: chừa một dòng cho "… và N lệnh khác" (trừ khi chỉ cho 1 dòng).
  const shown = rows.slice(0, rows.length > maxRows ? Math.max(1, maxRows - 1) : maxRows)
  const rest = rows.slice(shown.length)
  const at = fmtTime(c.at, c.tz)
  const out: string[] = []

  // ----- Đầu thẻ
  const headH = c.challenge ? 360 : 318
  out.push(`<rect width="${W}" height="${headH}" fill="url(#sea)"/>`)
  out.push(`<g clip-path="url(#headClip)">${waves(headH - 70, W, P.teal, 0.28, 18, 260, 40)}${waves(headH - 40, W, P.aqua, 0.12, 14, 200, 0)}</g>`)
  out.push(`<circle cx="${W - 120}" cy="-40" r="220" fill="${P.aqua}" fill-opacity="0.07"/>`)
  out.push(t(48, 64, 28, 700, '#ffffff', clip(c.brand.title || 'OCEAN VIP', 44), ' fill-opacity="0.95"'))
  out.push(t(W - 48, 62, 22, 500, P.foam, `${at.date} ${at.time} (${tzLabel(c.tz, lang)})`, ' text-anchor="end" fill-opacity="0.8"'))
  out.push(badgeSvg(48, 96, 150, c.brand, P))

  const sym = sum.symbols.length === 1 ? (sum.symbols[0] as string) : sum.symbols.length === 0 ? '—' : L.symbols(sum.symbols.length)
  const side = sum.sides.length === 1 ? (sum.sides[0] as string).toUpperCase() : sum.sides.length === 2 ? 'BUY · SELL' : ''
  const sideColor = sum.sides.length === 1 ? (sum.sides[0] === 'buy' ? P.buy : P.sell) : P.foam
  const symText = clip(sym, 14)
  const symSize = symText.length > 10 ? 52 : 64
  out.push(t(232, 136, 24, 700, P.aqua, clip(c.label, 30).toUpperCase(), ' letter-spacing="3"'))
  out.push(
    `<text x="232" y="${136 + 18 + symSize}" font-family="${FONT}" font-weight="800"><tspan font-size="${symSize}" fill="#ffffff">${esc(symText)}</tspan><tspan font-size="30" fill="${sideColor}" dx="16">${esc(side)}</tspan></text>`,
  )
  const winsLine = showPips ? `${L.wins(sum.wins, sum.count, sum.total >= 0)} · ${money(sum.total, cur)}` : L.wins(sum.wins, sum.count, sum.total >= 0)
  // Dòng nhỏ bên phải không được đè lên chữ BUY/SELL bên trái (ước lượng độ rộng chữ đậm ~0.68 em, chữ thường ~0.56 em).
  const symEnd = 232 + [...symText].length * 0.68 * symSize + (side ? 16 + side.length * 0.68 * 30 : 0)
  const winsStart = W - 48 - [...winsLine].length * 0.56 * 24
  const winsY = winsStart < symEnd + 20 ? 264 : 238
  if (showPips) {
    const pipColor = sum.pips >= 0 ? P.aqua : '#ff9aa0'
    out.push(t(W - 48, 196, 60, 800, pipColor, L.pips(fmtPips(sum.pips)), ' text-anchor="end"'))
  } else {
    // Không hiện pip: số tiền lên chỗ của pip.
    out.push(t(W - 48, 196, 56, 800, sum.total >= 0 ? P.aqua : '#ff9aa0', money(sum.total, cur), ' text-anchor="end"'))
  }
  out.push(t(W - 48, winsY, 24, 500, P.foam, winsLine, ' text-anchor="end"'))
  if (c.challenge) {
    out.push(`<rect x="48" y="${headH - 76}" width="${W - 96}" height="50" rx="25" fill="${P.deep}" fill-opacity="0.45"/>`)
    out.push(`<rect x="66" y="${headH - 64}" width="6" height="26" rx="3" fill="${P.sand}"/>`)
    out.push(t(88, headH - 43, 24, 600, '#ffffff', challengeText(c.challenge, lang)))
  }

  // ----- Thân: từng lệnh
  let y = headH
  const rowH = 116
  const bodyTop = y
  const bodyRows = shown.length + (rest.length ? 1 : 0)
  const bodyH = 28 + Math.max(bodyRows, 1) * rowH + 8
  out.push(`<rect x="0" y="${bodyTop}" width="${W}" height="${bodyH + 330}" fill="#ffffff"/>`)
  y += 28
  if (shown.length === 0) {
    out.push(t(W / 2, y + 66, 30, 500, P.muted, L.empty, ' text-anchor="middle"'))
    y += rowH
  }
  for (const d of shown) {
    const win = d.profit >= 0
    out.push(`<rect x="0" y="${y}" width="${W}" height="${rowH}" fill="${shown.indexOf(d) % 2 ? P.rowAlt : '#ffffff'}"/>`)
    out.push(`<rect x="0" y="${y + 8}" width="8" height="${rowH - 16}" rx="4" fill="${win ? P.win : P.loss}"/>`)
    out.push(
      `<text x="56" y="${y + 50}" font-family="${FONT}" font-weight="700"><tspan font-size="34" fill="${P.ink}">${esc(clip(d.symbol, 16))}</tspan><tspan font-size="32" fill="${d.side === 'buy' ? P.buy : P.sell}" dx="12" font-weight="600">${d.side} ${esc(String(Math.round(d.volume * 100) / 100))}</tspan></text>`,
    )
    const po = fmtPrice(d.open, d.symbol)
    const pw = textWidth(po, 26)
    out.push(t(56, y + 92, 26, 400, P.muted, po))
    out.push(arrow(56 + pw + 12, y + 83, 26, P.muted, 2.4))
    out.push(t(56 + pw + 50, y + 92, 26, 400, P.muted, fmtPrice(d.close, d.symbol)))
    out.push(t(W - 48, y + 50, 36, 700, win ? P.winText : P.loss, `${d.profit < 0 ? '−' : ''}${fmtMoney(d.profit)}`, ' text-anchor="end"'))
    out.push(t(W - 48, y + 92, 24, 400, P.muted, fmtTime(d.close_time, c.tz, true).dot, ' text-anchor="end"'))
    y += rowH
  }
  if (rest.length) {
    const rs = summarize(rest, null, c.pips)
    out.push(`<rect x="0" y="${y + 8}" width="8" height="${rowH - 16}" rx="4" fill="${P.teal}"/>`)
    out.push(t(56, y + 66, 30, 600, P.ink, L.more(rest.length, rs.wins, rs.count)))
    out.push(t(W - 48, y + 66, 34, 700, rs.total >= 0 ? P.winText : P.loss, `${rs.total < 0 ? '−' : ''}${fmtMoney(rs.total)}`, ' text-anchor="end"'))
    y += rowH
  }
  y += 8

  // ----- Tổng
  out.push(`<line x1="160" y1="${y + 18}" x2="${W - 160}" y2="${y + 18}" stroke="${P.rule}" stroke-width="2"/>`)
  const pos = sum.total >= 0
  out.push(t(W / 2, y + 82, 30, 700, P.muted, L.total(pos), ' text-anchor="middle" letter-spacing="6"'))
  const big = money(sum.total, cur)
  const bigSize = big.length > 14 ? 112 : 132
  out.push(t(W / 2, y + 82 + 22 + bigSize, bigSize, 800, pos ? 'url(#win)' : 'url(#lose)', big, ' text-anchor="middle"'))
  const subParts = [L.trades(sum.count)]
  if (showPips) subParts.push(L.pips(fmtPips(sum.pips)))
  if (showPct && sum.pct !== null) subParts.push(L.ofAccount(fmtPct(sum.pct, lang)))
  out.push(t(W / 2, y + 82 + 22 + bigSize + 66, 28, 500, P.muted, subParts.join(' · '), ' text-anchor="middle"'))
  y += 82 + 22 + bigSize + 66 + 44

  // ----- Dải quảng bá
  if (c.brand.footer_site.trim()) {
    const fh = 190
    out.push(`<rect x="0" y="${y}" width="${W}" height="6" fill="url(#rim)"/>`)
    y += 6
    out.push(`<rect x="0" y="${y}" width="${W}" height="${fh}" fill="url(#deep)"/>`)
    out.push(`<g clip-path="url(#footClip)">${waves(y + fh - 30, W, P.teal, 0.25, 12, 220, 70)}</g>`)
    out.push(t(56, y + 60, 24, 600, P.foam, clip(c.brand.footer_lead, 46).toUpperCase(), ' letter-spacing="3" fill-opacity="0.9"'))
    // Bỏ https:// và www. cho gọn. Link có đường dẫn (t.me/oceansignalgood): phần máy chủ màu nhấn, tên kênh màu trắng.
    // Địa chỉ web thường (oceanrelay.com): tên trắng, đuôi .com màu nhấn.
    const site = clip(c.brand.footer_site.trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, ''), 30)
    const slash = site.indexOf('/')
    const dot = site.lastIndexOf('.')
    const [p1, p2, c1, c2] =
      slash > 0 ? [site.slice(0, slash + 1), site.slice(slash + 1), P.aqua, '#ffffff'] : dot > 0 ? [site.slice(0, dot), site.slice(dot), '#ffffff', P.aqua] : [site, '', '#ffffff', P.aqua]
    const siteSize = site.length > 22 ? 42 : site.length > 18 ? 50 : 64
    out.push(`<text x="56" y="${y + 60 + 20 + siteSize}" font-family="${FONT}" font-weight="800" font-size="${siteSize}"><tspan fill="${c1}">${esc(p1)}</tspan><tspan fill="${c2}">${esc(p2)}</tspan></text>`)
    // Phông không có ký tự →: bỏ khỏi chữ, mũi tên vẽ ở mép phải nút.
    const btn = clip((c.brand.footer_btn || L.btn).replace(/[→➜➝➔⟶]/g, '').trim() || L.btn, 18)
    const bw = Math.max(260, Math.min(400, 120 + [...btn].length * 17))
    const bx = W - 56 - bw
    out.push(`<rect x="${bx}" y="${y + 58}" width="${bw}" height="80" rx="40" fill="url(#btn)"/>`)
    out.push(t(bx + (bw - 60) / 2, y + 108, 28, 700, P.deep, btn, ' text-anchor="middle"'))
    out.push(arrow(bx + bw - 64, y + 98, 30, P.deep, 3.5))
    y += fh
  }
  const discl = c.brand.disclaimer.trim()
  const discH = discl ? 60 : 0
  if (discl) {
    out.push(`<rect x="0" y="${y}" width="${W}" height="${discH}" fill="${P.deep}"/>`)
    out.push(t(W / 2, y + 38, 20, 400, P.foam, clip(discl, 90), ' text-anchor="middle" fill-opacity="0.75"'))
    y += discH
  }
  const H = Math.ceil(y)

  const defs = `<defs>
<linearGradient id="sea" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${P.deep}"/><stop offset="0.55" stop-color="${P.navy}"/><stop offset="1" stop-color="${P.blue}"/></linearGradient>
<linearGradient id="deep" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.deep}"/><stop offset="1" stop-color="${P.navy}"/></linearGradient>
<linearGradient id="badge" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${P.blue}"/><stop offset="1" stop-color="${P.teal}"/></linearGradient>
<linearGradient id="win" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.totalA}"/><stop offset="1" stop-color="${P.totalB}"/></linearGradient>
<linearGradient id="lose" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#c2333b"/><stop offset="1" stop-color="#f0616d"/></linearGradient>
<linearGradient id="rim" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.aqua}"/><stop offset="1" stop-color="${P.blue}"/></linearGradient>
<linearGradient id="btn" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${P.aqua}"/><stop offset="1" stop-color="${P.btnB}"/></linearGradient>
<clipPath id="headClip"><rect width="${W}" height="${headH}"/></clipPath>
<clipPath id="footClip"><rect y="0" width="${W}" height="${H}"/></clipPath>
</defs>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${defs}<rect width="${W}" height="${H}" fill="#ffffff"/>${out.join('\n')}</svg>`
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Chữ kèm ảnh

export const CAPTION_MAX = 1024
/** Chữ kèm ảnh mặc định (giống nhau cho hai ngôn ngữ: phần chữ nằm trong các chỗ trống). */
export const DEFAULT_CAPTION = '<b>{title}</b>\n✅ {headline}\n{count} {trades_word} · {pips} {pips_word} · {total}{pct_line}'
/** Chữ kèm ảnh mặc định của bản 0.1.5 (tiếng Việt cứng). Cấu hình đang giữ đúng chữ này được đổi sang DEFAULT_CAPTION. */
export const LEGACY_CAPTION_VI = '<b>{title}</b>\n✅ {headline}\n{count} lệnh · {pips} pip · {total}{pct_line}'

const htmlEsc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Chữ kèm ảnh. Mẫu do người dùng viết (HTML của Telegram); giá trị điền vào đã được thoát &, <, >. */
export function buildCaption(tpl: string, c: CardData): string {
  const lang = cardLang(c.lang)
  const s = summarize(c.deals, c.base_balance, c.pips)
  const sym = s.symbols.length === 1 ? (s.symbols[0] as string) : s.symbols.join(', ')
  const side = s.sides.map((x) => x.toUpperCase()).join('/')
  const at = fmtTime(c.at, c.tz)
  const pct = s.pct === null || c.show_pct === false ? '' : fmtPct(s.pct, lang)
  const vals: Record<string, string> = {
    title: c.brand.title,
    label: c.label,
    headline: `${c.label} · ${side ? `${side} ` : ''}${sym}`.trim(),
    symbol: sym,
    side,
    count: String(s.count),
    wins: String(s.wins),
    pips: fmtPips(s.pips),
    total: money(s.total, c.currency),
    pct,
    pct_line: pct === '' ? '' : ` (${WORDS[lang].ofAccount(pct)})`,
    date: at.date,
    time: at.time,
    challenge: c.challenge ? challengeText(c.challenge, lang, false) : '',
    site: c.brand.footer_site,
    trades_word: lang === 'vi' ? 'lệnh' : s.count === 1 ? 'trade' : 'trades',
    pips_word: lang === 'vi' ? 'pip' : 'pips',
  }
  const out = (tpl || DEFAULT_CAPTION).normalize('NFC').replace(/\{([a-z_]+)\}/g, (m, k: string) => (k in vals ? htmlEsc(vals[k] as string) : m))
  return [...out].slice(0, CAPTION_MAX).join('')
}

/** Dữ liệu mẫu cho nút "Xem trước" khi tài khoản mốc chưa có lệnh nào (giống ảnh mẫu người dùng gửi). */
export function demoDeals(now: number): Deal[] {
  return [
    { ticket: 3, symbol: 'XAUUSD.s', side: 'sell', volume: 1.67, open: 3595.72, close: 3593.58, open_time: now - 700, close_time: now - 120, profit: 357.38 },
    { ticket: 2, symbol: 'XAUUSD.s', side: 'sell', volume: 1.65, open: 3595.77, close: 3593.58, open_time: now - 700, close_time: now - 121, profit: 361.35 },
    { ticket: 1, symbol: 'XAUUSD.s', side: 'sell', volume: 1.65, open: 3595.77, close: 3590.7, open_time: now - 700, close_time: now - 270, profit: 836.55 },
  ]
}
