import type { IncomingMessage, ServerResponse } from 'node:http'
import { type AlertTarget, defaultHealthCfg } from '../shared/health'
import { CARD_MAX_ROWS, CARD_THEMES, type CardData, type CardKind, type CardLang, type CardTheme, type Challenge, DEFAULT_CAPTION, type Deal, LEGACY_CAPTION_VI, baseSymbol, buildCaption, buildCardSvg, challengeText, demoDeals, fmtTime, money, summarize } from '../shared/profit-card'
import { normSymbol } from '../shared/symbols'
import { DEFAULT_FOLLOW_URL } from '../shared/telegram'
import { type TgOutcome, backoffSec, tgSendPhoto } from '../shared/telegram-push'
import type { DealIn, Store, TerminalRow } from './db'
import type { Logger } from './log'
import { svgToPng } from './png'
import type { TgService } from './telegram'

/**
 * Ảnh tổng kết lợi nhuận gửi Telegram (bản 0.1.5).
 *
 *  - Người dùng chọn MỘT tài khoản MT trên VPS làm mốc thống kê và các nhóm Telegram nhận ảnh (trang Cài đặt → "Ảnh tổng kết lợi nhuận").
 *  - Định kỳ (mặc định mỗi 6 giờ, theo mốc giờ tròn: 00:00, 06:00, 12:00, 18:00 giờ VN): gom các lệnh đã đóng trong kỳ vừa qua thành ảnh.
 *  - Chạm mốc: khi lãi đã đóng trong khoảng X giờ gần nhất (mặc định 12) đạt ngưỡng (mặc định 1% số dư, hoặc N USD/USC) thì gửi ảnh ngay;
 *    lần sau tính lại từ lúc gửi (không gửi lặp cho cùng các lệnh).
 *  - Cài riêng từng nhóm nhận ảnh: thống kê mọi symbol, hoặc chỉ các symbol nhóm đó nhận tín hiệu (ô "Symbol gửi Telegram" của nhóm,
 *    mặc định XAUUSD; khớp cả tên của sàn như XAUUSD.s, XAUUSDm, GOLD nếu có ánh xạ); và chỉ tính lệnh của Indicator (EA đặt, đúng magic)
 *    hoặc tính cả lệnh tay. Mỗi nhóm nhận ảnh của riêng mình, chạm mốc cũng tính riêng từng nhóm.
 *  - Ảnh vẽ bằng SVG (src/shared/profit-card.ts), đổi thành PNG bằng resvg (src/server/png.ts), gửi bằng sendPhoto kèm chữ.
 * Lệnh đã đóng do EA (MT5 0.9.0 / MT4 0.8.0) báo trong ping (`dl=`), lưu ở bảng `deals`.
 * Mốc thời gian của lịch định kỳ / chạm mốc lưu trong `meta` nên Server khởi động lại không gửi trùng.
 */

export type ProfitCfg = {
  enabled: boolean
  /** Tài khoản MT làm mốc thống kê (null = chưa chọn: không gửi gì). */
  login: string | null
  /** Mã bản ghi nhóm Telegram (`c_…`) nhận ảnh. */
  chats: string[]
  /** Gửi tổng kết mỗi N giờ (0 = tắt). */
  every_h: number
  /** Bỏ qua kỳ tổng kết có tổng lỗ. */
  skip_loss: boolean
  /** Gửi ngay khi lãi trong `window_h` giờ đạt ngưỡng. */
  goal_on: boolean
  window_h: number
  goal_mode: 'pct' | 'amount'
  /** % số dư (mặc định 1). */
  goal_pct: number
  /** Số tiền theo tiền tệ tài khoản (USD, hoặc USC với tài khoản cent). */
  goal_amount: number
  /** Cài riêng từng nhóm (khóa = mã nhóm `c_…`). Nhóm chưa có dòng = mặc định (theo symbol của nhóm, chỉ lệnh Indicator). */
  groups: Record<string, GroupOpt>
  title: string
  badge: string
  logo: string | null
  footer_lead: string
  /** Không còn dùng để vẽ: link theo dõi nằm ở từng nhóm (ô "Link theo dõi" của nhóm Telegram). Giữ để đọc cấu hình cũ. */
  footer_site: string
  footer_btn: string
  disclaimer: string
  caption: string
  challenge: { on: boolean; name: string; start: string; days: number; base: number | null }
  /** Kích thước pip riêng theo symbol (ví dụ { XAUUSD: 0.1 }). */
  pips: Record<string, number>
  /** Ngôn ngữ chữ trên ảnh + chữ kèm ảnh (bản 0.1.6, mặc định tiếng Anh). */
  lang: CardLang
  /** Bảng màu: ocean (xanh biển) hoặc gold (vàng kim). */
  theme: CardTheme
  show_pips: boolean
  show_pct: boolean
  /** Số dòng lệnh vẽ tối đa trên ảnh (1–8). */
  max_rows: number
}

/**
 * `mode`: 'group' = chỉ các symbol nhóm nhận tín hiệu (ô "Symbol gửi Telegram" của nhóm), 'all' = mọi symbol của tài khoản.
 * `ea_only`: true = chỉ lệnh của Indicator (EA đặt theo tín hiệu, đúng magic), false = tính cả lệnh tay / EA khác.
 */
export type GroupOpt = { mode: 'group' | 'all'; ea_only: boolean }
export const defaultGroupOpt = (): GroupOpt => ({ mode: 'group', ea_only: true })
export const groupOpt = (c: Pick<ProfitCfg, 'groups'>, id: string): GroupOpt => c.groups[id] ?? defaultGroupOpt()

export const PROFIT_EVERY = [0, 1, 2, 3, 4, 5, 6, 8, 12, 24] as const
export const MAX_PROFIT_CHATS = 10
export const LOGO_MAX_BYTES = 300 * 1024
const CHAT_REC_RE = /^c_[a-z0-9]{12}$/

/** Chữ mặc định trên ảnh theo ngôn ngữ (bản 0.1.6: thương hiệu mặc định "OCEAN VIP", thay cho "Ocean Relay"). */
export type ProfitTexts = Pick<ProfitCfg, 'title' | 'badge' | 'footer_lead' | 'footer_btn' | 'disclaimer'>
export const PROFIT_TEXTS: Record<CardLang, ProfitTexts> = {
  en: { title: 'OCEAN VIP · XAUUSD Signals', badge: 'OCEAN VIP', footer_lead: 'Follow our signals every day at', footer_btn: 'Join now', disclaimer: 'For reference only. Not investment advice.' },
  vi: { title: 'OCEAN VIP · XAUUSD Signals', badge: 'OCEAN VIP', footer_lead: 'Theo dõi tín hiệu mỗi ngày tại', footer_btn: 'Tham gia ngay', disclaimer: 'Tham khảo, không phải lời khuyên đầu tư.' },
}
/**
 * Chữ mặc định của các bản cũ (0.1.5 trở về trước). Cấu hình đã lưu còn đúng các chữ này nghĩa là người dùng chưa tự sửa:
 * khi đọc được đổi sang mặc định mới (theo ngôn ngữ đang chọn), để "Ocean Relay" / chữ Việt không còn trên ảnh sau khi cập nhật.
 */
const LEGACY_TEXTS: Record<keyof ProfitTexts, string[]> = {
  title: ['Ocean Relay · XAUUSD Signals', 'OCEAN Relay · XAUUSD Signals', 'Ocean Relay'],
  badge: ['OCEAN RELAY', 'OCEAN'],
  footer_lead: ['Theo dõi tín hiệu mỗi ngày tại', 'Theo dõi tín hiệu hằng ngày tại'],
  footer_btn: ['Tham gia ngay', 'Vào web ngay', 'Vào web ngay →'],
  disclaimer: ['Tham khảo, không phải lời khuyên đầu tư.'],
}
const TEXT_KEYS = Object.keys(LEGACY_TEXTS) as (keyof ProfitTexts)[]
/** Chữ `v` của trường `k` có phải chữ mặc định (của bất kỳ ngôn ngữ nào, hoặc của bản cũ) không. */
const isDefaultText = (k: keyof ProfitTexts, v: string): boolean => v === PROFIT_TEXTS.en[k] || v === PROFIT_TEXTS.vi[k] || LEGACY_TEXTS[k].includes(v)

export const defaultProfitCfg = (): ProfitCfg => ({
  enabled: true,
  login: null,
  chats: [],
  every_h: 6,
  skip_loss: false,
  goal_on: true,
  window_h: 12,
  goal_mode: 'pct',
  goal_pct: 1,
  goal_amount: 0,
  groups: {},
  ...PROFIT_TEXTS.en,
  logo: null,
  // Yêu cầu 23/12/2026: dải cuối ảnh mời vào kênh Telegram thay cho trang web.
  footer_site: 'https://t.me/oceansignalgood',
  caption: DEFAULT_CAPTION,
  challenge: { on: false, name: 'Challenge #01', start: '', days: 5, base: null },
  pips: {},
  lang: 'en',
  theme: 'ocean',
  show_pips: true,
  show_pct: true,
  max_rows: CARD_MAX_ROWS,
})

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, max: number): string | null => (typeof v === 'string' ? [...v.normalize('NFC').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')].slice(0, max).join('') : null)
const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v.replace(',', '.')) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** Đọc cấu hình đã lưu (meta). Trường hỏng lấy mặc định. */
export function sanitizeProfitCfg(v: unknown): ProfitCfg {
  const d = defaultProfitCfg()
  if (!isObj(v)) return d
  // Cấu hình của bản cũ không có `lang`: là tiếng Anh (mặc định mới). Chữ còn là mặc định cũ thì lấy mặc định mới.
  const lang: CardLang = v.lang === 'vi' ? 'vi' : 'en'
  const src: Record<string, unknown> = { ...v, lang }
  for (const k of TEXT_KEYS) if (typeof src[k] === 'string' && isDefaultText(k, (src[k] as string).normalize('NFC').trim())) src[k] = PROFIT_TEXTS[lang][k]
  if (typeof src.caption === 'string' && src.caption.normalize('NFC').trim() === LEGACY_CAPTION_VI) src.caption = DEFAULT_CAPTION
  const r = applyProfitEdit(d, src, { logins: null, liveChats: null, balanceOf: () => null })
  return r.ok ? r.cfg : d
}

export type EditCtx = { logins: Set<string> | null; liveChats: Set<string> | null; balanceOf: (login: string) => number | null }

/** Áp một lần sửa từ giao diện. Trường vắng = giữ nguyên. Lỗi trả tiếng Việt. `ctx.*: null` = không kiểm (đọc từ DB). */
export function applyProfitEdit(cur: ProfitCfg, b: Record<string, unknown>, ctx: EditCtx): { ok: true; cfg: ProfitCfg } | { ok: false; error: string } {
  const c: ProfitCfg = { ...cur, chats: [...cur.chats], groups: { ...cur.groups }, challenge: { ...cur.challenge }, pips: { ...cur.pips } }
  const bad = (error: string) => ({ ok: false as const, error })
  if ('enabled' in b) c.enabled = b.enabled !== false
  if ('login' in b) {
    if (b.login === null || b.login === '') c.login = null
    else if (typeof b.login === 'string' && /^\d{1,20}$/.test(b.login) && (ctx.logins === null || ctx.logins.has(b.login))) c.login = b.login
    else return bad('Tài khoản làm mốc không có trên VPS này (EA của tài khoản đó phải đang chạy).')
  }
  if ('chats' in b) {
    if (!Array.isArray(b.chats) || b.chats.some((x) => typeof x !== 'string' || !CHAT_REC_RE.test(x))) return bad('Danh sách nhóm nhận ảnh không hợp lệ.')
    const ids = [...new Set(b.chats as string[])]
    if (ids.length > MAX_PROFIT_CHATS) return bad(`Tối đa ${MAX_PROFIT_CHATS} nhóm nhận ảnh.`)
    if (ctx.liveChats && ids.some((x) => !ctx.liveChats?.has(x))) return bad('Có nhóm đã bị xóa. Tải lại trang rồi chọn lại.')
    c.chats = ids
  }
  if ('every_h' in b) {
    const n = num(b.every_h)
    if (n === null || !(PROFIT_EVERY as readonly number[]).includes(n)) return bad('Chu kỳ tổng kết phải là 1, 2, 3, 4, 5, 6, 8, 12 hoặc 24 giờ (0 = tắt).')
    c.every_h = n
  }
  if ('skip_loss' in b) c.skip_loss = b.skip_loss === true
  if ('goal_on' in b) c.goal_on = b.goal_on !== false
  if ('window_h' in b) {
    const n = num(b.window_h)
    if (n === null || !Number.isInteger(n) || n < 1 || n > 168) return bad('Khoảng thời gian X phải là số giờ nguyên từ 1 đến 168 (mặc định 12).')
    c.window_h = n
  }
  if ('goal_mode' in b) {
    if (b.goal_mode !== 'pct' && b.goal_mode !== 'amount') return bad('Ngưỡng phải là % tài khoản hoặc số tiền.')
    c.goal_mode = b.goal_mode
  }
  if ('goal_pct' in b) {
    const n = num(b.goal_pct)
    if (n === null || n < 0.01 || n > 1000) return bad('Ngưỡng % phải từ 0,01 đến 1000 (mặc định 1).')
    c.goal_pct = Math.round(n * 100) / 100
  }
  if ('goal_amount' in b) {
    const n = num(b.goal_amount)
    if (n === null || n < 0 || n > 1e9) return bad('Ngưỡng số tiền phải là số dương (theo tiền tệ tài khoản: USD, hoặc USC với tài khoản cent).')
    c.goal_amount = Math.round(n * 100) / 100
  }
  if (c.goal_mode === 'amount' && c.goal_on && c.goal_amount <= 0 && ('goal_mode' in b || 'goal_amount' in b)) return bad('Nhập số tiền làm ngưỡng (lớn hơn 0), hoặc chọn ngưỡng theo % tài khoản.')
  if ('groups' in b) {
    if (!isObj(b.groups)) return bad('Cài đặt theo nhóm không hợp lệ.')
    const entries = Object.entries(b.groups)
    if (entries.length > 200) return bad('Quá nhiều nhóm.')
    for (const [id, v] of entries) {
      if (!CHAT_REC_RE.test(id) || !isObj(v)) return bad('Cài đặt theo nhóm không hợp lệ.')
      const cur0 = c.groups[id] ?? defaultGroupOpt()
      const mode = 'mode' in v ? v.mode : cur0.mode
      if (mode !== 'group' && mode !== 'all') return bad('Cách thống kê của nhóm phải là "mọi symbol" hoặc "theo symbol của nhóm".')
      c.groups[id] = { mode, ea_only: 'ea_only' in v ? v.ea_only !== false : cur0.ea_only }
    }
  }
  for (const [k, max] of [['title', 48], ['badge', 24], ['footer_lead', 48], ['footer_site', 40], ['footer_btn', 20], ['disclaimer', 90]] as const) {
    if (k in b) {
      const v = str(b[k], max)
      if (v === null) return bad('Chữ trên ảnh không hợp lệ.')
      c[k] = v.trim()
    }
  }
  if ('lang' in b) {
    if (b.lang !== 'en' && b.lang !== 'vi') return bad('Ngôn ngữ của ảnh phải là English hoặc Tiếng Việt.')
    // Đổi ngôn ngữ: chữ nào còn là chữ mặc định (kể cả chữ mặc định giao diện vừa gửi lại) thì đổi theo ngôn ngữ mới.
    if (b.lang !== c.lang) for (const k of TEXT_KEYS) if (isDefaultText(k, c[k])) c[k] = PROFIT_TEXTS[b.lang][k]
    c.lang = b.lang
  }
  if ('theme' in b) {
    if (!(CARD_THEMES as readonly unknown[]).includes(b.theme)) return bad('Màu ảnh phải là Ocean hoặc Gold.')
    c.theme = b.theme as CardTheme
  }
  if ('show_pips' in b) c.show_pips = b.show_pips !== false
  if ('show_pct' in b) c.show_pct = b.show_pct !== false
  if ('max_rows' in b) {
    const n = num(b.max_rows)
    if (n === null || !Number.isInteger(n) || n < 1 || n > CARD_MAX_ROWS) return bad(`Số dòng lệnh trên ảnh phải từ 1 đến ${CARD_MAX_ROWS}.`)
    c.max_rows = n
  }
  if ('caption' in b) {
    const v = str(b.caption ?? '', 1024)
    if (v === null) return bad('Chữ kèm ảnh không hợp lệ.')
    c.caption = v.replace(/\r\n?/g, '\n').trim() || DEFAULT_CAPTION
  }
  if ('logo' in b) {
    if (b.logo === null || b.logo === '') c.logo = null
    else if (typeof b.logo === 'string' && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(b.logo)) {
      if (b.logo.length > (LOGO_MAX_BYTES * 4) / 3 + 64) return bad('Logo quá lớn (tối đa 300 KB). Dùng ảnh vuông khoảng 300×300.')
      c.logo = b.logo
    } else return bad('Logo phải là ảnh PNG hoặc JPEG.')
  }
  if ('challenge' in b) {
    const ch = b.challenge
    if (!isObj(ch)) return bad('Cài đặt challenge không hợp lệ.')
    if ('on' in ch) c.challenge.on = ch.on === true
    if ('name' in ch) c.challenge.name = (str(ch.name, 28) ?? '').trim() || 'Challenge'
    if ('start' in ch) {
      if (ch.start === '' || ch.start === null) c.challenge.start = ''
      else if (typeof ch.start === 'string' && DATE_RE.test(ch.start)) c.challenge.start = ch.start
      else return bad('Ngày bắt đầu challenge phải có dạng năm-tháng-ngày.')
    }
    if ('days' in ch) {
      const n = num(ch.days)
      if (n === null || !Number.isInteger(n) || n < 1 || n > 365) return bad('Số ngày challenge phải từ 1 đến 365.')
      c.challenge.days = n
    }
    if ('base' in ch) {
      if (ch.base === null || ch.base === '') c.challenge.base = null
      else {
        const n = num(ch.base)
        if (n === null || n <= 0) return bad('Số dư lúc bắt đầu challenge phải lớn hơn 0.')
        c.challenge.base = Math.round(n * 100) / 100
      }
    }
    // Bật challenge mà chưa có số dư gốc: lấy số dư hiện tại của tài khoản mốc.
    if (c.challenge.on && c.challenge.base === null && c.login) c.challenge.base = ctx.balanceOf(c.login)
    if (c.challenge.on && !c.challenge.start) return bad('Chọn ngày bắt đầu challenge.')
  }
  if ('pips' in b) {
    const m: Record<string, number> = {}
    const pairs: [string, unknown][] = isObj(b.pips) ? Object.entries(b.pips) : typeof b.pips === 'string' ? b.pips.split(/[,;\n]+/).filter((x) => x.trim()).map((x) => x.split('=') as [string, unknown]) : []
    if (!isObj(b.pips) && typeof b.pips !== 'string') return bad('Kích thước pip không hợp lệ.')
    for (const [k, v] of pairs) {
      const n = num(typeof v === 'string' ? v.trim() : v)
      const key = normSymbol(String(k))
      if (!/^[A-Z0-9._#@+-]{1,32}$/.test(key) || n === null || n <= 0 || n > 1000) return bad(`Kích thước pip "${String(k).slice(0, 20)}" không hợp lệ (dạng XAUUSD=0.1).`)
      m[key] = n
    }
    if (Object.keys(m).length > 30) return bad('Tối đa 30 dòng kích thước pip.')
    c.pips = m
  }
  return { ok: true, cfg: c }
}

/** Nhãn nhỏ trên ảnh (phía trên tên symbol), theo ngôn ngữ của ảnh. */
export function cardLabel(c: Pick<ProfitCfg, 'lang' | 'every_h' | 'goal_mode' | 'goal_pct' | 'goal_amount' | 'window_h'>, kind: CardKind, cur: string): string {
  const h = c.every_h || 24
  if (c.lang === 'vi') {
    if (kind === 'period') return `Tổng kết ${h} giờ`
    if (kind === 'goal') return c.goal_mode === 'pct' ? `Đạt mốc +${String(c.goal_pct).replace('.', ',')}% / ${c.window_h} giờ` : `Đạt mốc ${money(c.goal_amount, cur)} / ${c.window_h} giờ`
    return 'Kết quả lệnh'
  }
  if (kind === 'period') return `${h}-hour summary`
  if (kind === 'goal') return c.goal_mode === 'pct' ? `Target +${c.goal_pct}% in ${c.window_h}h` : `Target ${money(c.goal_amount, cur)} in ${c.window_h}h`
  return 'Trade results'
}

/** Lệnh đã đóng từ Gateway (dữ liệu lạ): dòng hỏng bị bỏ. `ea`: 1 lệnh của EA, 0 lệnh tay, null không rõ. */
export function sanitizeDeals(v: unknown[]): DealIn[] {
  const out: DealIn[] = []
  for (const x of v.slice(0, 200)) {
    if (!isObj(x)) continue
    const ticket = x.ticket
    const close = x.close_time
    if (!Number.isSafeInteger(ticket) || (ticket as number) <= 0 || !Number.isInteger(close) || (close as number) <= 0) continue
    if (x.side !== 'buy' && x.side !== 'sell') continue
    const symbol = typeof x.symbol === 'string' ? x.symbol.trim().slice(0, 32) : ''
    const profit = num(x.profit)
    if (!symbol || profit === null) continue
    const ot = x.open_time
    out.push({
      ticket: ticket as number,
      symbol,
      side: x.side,
      volume: num(x.volume) ?? 0,
      open_price: num(x.open),
      close_price: num(x.close),
      open_time: Number.isInteger(ot) && (ot as number) > 0 ? (ot as number) : null,
      close_time: close as number,
      profit,
      ea: x.ea === 1 || x.ea === 0 ? x.ea : null,
    })
  }
  return out
}

/** Lệnh của tài khoản có thuộc các symbol đem thống kê không (khớp tên sàn có hậu tố: XAUUSD.s, XAUUSDm; và ánh xạ TRADINGVIEW=SÀN). */
export function dealSymbolAllowed(list: readonly string[], symbol: string, symbolMap: Record<string, string> | null = null): boolean {
  if (list.length === 0) return true
  const s = normSymbol(symbol)
  const b = baseSymbol(symbol)
  for (const x0 of list) {
    const x = normSymbol(x0)
    if (x === s || baseSymbol(x) === b) return true
    const mapped = symbolMap?.[x]
    if (mapped && (normSymbol(mapped) === s || baseSymbol(mapped) === b)) return true
  }
  return false
}

const toDeal = (r: { ticket: number; symbol: string; side: 'buy' | 'sell'; volume: number; open_price: number | null; close_price: number | null; open_time: number | null; close_time: number; profit: number }): Deal => ({
  ticket: r.ticket,
  symbol: r.symbol,
  side: r.side,
  volume: r.volume,
  open: r.open_price,
  close: r.close_price,
  open_time: r.open_time,
  close_time: r.close_time,
  profit: r.profit,
})

export type ProfitDeps = {
  clock: () => number
  log: Logger
  fetchFn?: typeof fetch
  /** SVG → PNG (test thay bằng bản giả). */
  render?: (svg: string) => Promise<Uint8Array>
  symbolMap?: () => Record<string, string> | null
}

/** Một nhóm nhận ảnh: đích gửi + symbol nhóm nhận tín hiệu + cài riêng. */
export type Target = AlertTarget & { syms: string[]; follow: string; opt: GroupOpt }
type LogItem = { at: number; kind: CardKind; count: number; total: string; results: { chat: string; ok: boolean; error?: string }[] }
type HttpHelpers = { json: (res: ServerResponse, code: number, body: unknown) => void; readBody: (req: IncomingMessage, max?: number) => Promise<string>; local: boolean }

export class ProfitReport {
  private timer: NodeJS.Timeout | null = null
  private busy = false

  constructor(
    private readonly store: Store,
    private readonly tg: TgService,
    private readonly d: ProfitDeps,
  ) {}

  private get now(): number {
    return this.d.clock()
  }

  cfg(): ProfitCfg {
    const raw = this.store.getMeta('profit_cfg')
    if (!raw) return defaultProfitCfg()
    try {
      return sanitizeProfitCfg(JSON.parse(raw))
    } catch {
      return defaultProfitCfg()
    }
  }

  /** Terminal mới nhất của một tài khoản (số dư, tiền tệ). */
  terminalOf(login: string): TerminalRow | undefined {
    return this.store
      .terminals()
      .filter((t) => t.login === login)
      .sort((a, b) => b.last_seen - a.last_seen)[0]
  }

  /** Các nhóm nhận ảnh còn gửi được, kèm symbol nhóm nhận tín hiệu và cài riêng của nhóm. */
  targets(c: ProfitCfg): Target[] {
    const chats = new Map(this.tg.view().chats.map((ch) => [ch.id, ch]))
    return [...this.tg.alertTargets({ ...defaultHealthCfg(), chats: c.chats }).values()].map((t) => ({
      ...t,
      syms: chats.get(t.id)?.syms ?? ['XAUUSD'],
      follow: chats.get(t.id)?.follow ?? DEFAULT_FOLLOW_URL,
      opt: groupOpt(c, t.id),
    }))
  }

  /** Nhóm giả cho nút Xem trước khi chưa chọn nhóm nào: theo mặc định (XAUUSD, chỉ lệnh Indicator). */
  private pseudoTarget(): Target {
    return { id: '', name: '', chat_id: '', token: '', syms: ['XAUUSD'], follow: DEFAULT_FOLLOW_URL, opt: defaultGroupOpt() }
  }

  private tz(): number {
    try {
      return this.tg.format().tz
    } catch {
      return 420
    }
  }

  /** Lệnh đã đóng của tài khoản mốc trong (from, to], lọc theo cài riêng của nhóm (symbol của nhóm hoặc mọi symbol; chỉ lệnh Indicator hoặc cả lệnh tay). */
  deals(c: ProfitCfg, from: number, to: number, t: Pick<Target, 'syms' | 'opt'>): Deal[] {
    if (!c.login) return []
    const map = this.d.symbolMap?.() ?? null
    return this.store
      .dealsBetween(c.login, from, to)
      .filter((r) => (t.opt.mode === 'all' || dealSymbolAllowed(t.syms, r.symbol, map)) && (!t.opt.ea_only || r.ea === 1))
      .map(toDeal)
  }

  private challenge(c: ProfitCfg, balance: number | null, now: number, tz: number): Challenge | null {
    const ch = c.challenge
    if (!ch.on || !ch.start || !ch.base || balance === null) return null
    const [y, m, d] = ch.start.split('-').map(Number) as [number, number, number]
    const start = Date.UTC(y, m - 1, d) / 1000 - tz * 60
    const day = Math.min(ch.days, Math.max(1, Math.floor((now - start) / 86400) + 1))
    return { name: ch.name, day, days: ch.days, pct: ((balance - ch.base) / ch.base) * 100 }
  }

  private label(c: ProfitCfg, kind: CardKind, cur: string): string {
    return cardLabel(c, kind, cur)
  }

  /** Dựng số liệu của thẻ cho một khoảng thời gian. `base` = số dư đầu kỳ (null = tự tính: số dư hiện tại trừ lãi đã đóng trong kỳ). */
  card(c: ProfitCfg, kind: CardKind, deals: Deal[], now: number, demo = false, follow: string = DEFAULT_FOLLOW_URL): CardData {
    const t = c.login ? this.terminalOf(c.login) : undefined
    const balance = t?.balance ?? null
    const currency = t?.currency ?? 'USD'
    const tz = this.tz()
    const total = summarize(deals, null).total
    return {
      kind,
      label: this.label(c, kind, currency),
      at: now,
      tz,
      currency,
      deals,
      base_balance: demo ? 12000 : balance !== null && balance - total > 0 ? balance - total : null,
      challenge: demo && c.challenge.on ? { name: c.challenge.name, day: 1, days: c.challenge.days, pct: 3.5 } : this.challenge(c, balance, now, tz),
      brand: { title: c.title, badge: c.badge, logo: c.logo, footer_lead: c.footer_lead, footer_site: follow, footer_btn: c.footer_btn, disclaimer: c.disclaimer },
      pips: c.pips,
      lang: c.lang,
      theme: c.theme,
      show_pips: c.show_pips,
      show_pct: c.show_pct,
      max_rows: c.max_rows,
    }
  }

  async png(card: CardData): Promise<Uint8Array> {
    return (this.d.render ?? svgToPng)(buildCardSvg(card))
  }

  /** Lịch định kỳ: chỉ số kỳ hiện tại (mốc giờ tròn theo múi giờ hiển thị). */
  slotOf(c: ProfitCfg, now: number, tz = this.tz()): { key: string; from: number; to: number; next: number } | null {
    if (c.every_h <= 0) return null
    const P = c.every_h * 3600
    const local = now + tz * 60
    const idx = Math.floor(local / P)
    const to = idx * P - tz * 60
    return { key: `${c.every_h}:${tz}:${idx}`, from: to - P, to, next: to + P }
  }

  /** Mốc lần gửi "chạm mốc" gần nhất của từng nhóm (lần đầu = lúc bắt đầu đếm). */
  private goalMap(): Record<string, number> {
    try {
      const v = JSON.parse(this.store.getMeta('profit_goal_map') ?? '{}') as unknown
      return isObj(v) ? (Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'number')) as Record<string, number>) : {}
    } catch {
      return {}
    }
  }

  /** Lãi đã đóng trong cửa sổ chạm mốc của một nhóm và ngưỡng hiện tại. */
  goalState(c: ProfitCfg, now: number, t: Target): { since: number; total: number; threshold: number | null; count: number; currency: string } {
    const lastGoal = this.goalMap()[t.id] ?? now
    const since = Math.max(now - c.window_h * 3600, lastGoal)
    const deals = this.deals(c, since, now, t)
    const total = summarize(deals, null).total
    const term = c.login ? this.terminalOf(c.login) : undefined
    let threshold: number | null = null
    if (c.goal_mode === 'amount') threshold = c.goal_amount > 0 ? c.goal_amount : null
    else if (term?.balance) {
      // Số dư đầu cửa sổ ≈ số dư hiện tại trừ lãi đã đóng (mọi lệnh của tài khoản) trong cửa sổ.
      const all = c.login ? summarize(this.store.dealsBetween(c.login, since, now).map(toDeal), null).total : 0
      const base = term.balance - all
      threshold = base > 0 ? Math.round(base * c.goal_pct) / 100 : null
    }
    return { since, total, threshold, count: deals.length, currency: term?.currency ?? 'USD' }
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick().catch((e) => this.d.log.warn(`profit: ${String((e as Error)?.message ?? e).slice(0, 160)}`)), 30_000)
    this.timer.unref()
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Một lượt kiểm: tới kỳ tổng kết thì gửi; lãi trong cửa sổ đạt ngưỡng thì gửi (riêng từng nhóm). Trả các loại đã gửi (cho test). */
  async tick(): Promise<CardKind[]> {
    if (this.busy) return []
    this.busy = true
    try {
      const c = this.cfg()
      const now = this.now
      const sent: CardKind[] = []
      if (!c.enabled || !c.login) return sent
      const targets = this.targets(c)
      const slot = this.slotOf(c, now)
      if (slot) {
        const last = this.store.getMeta('profit_slot')
        if (last === null || last.split(':').slice(0, 2).join(':') !== slot.key.split(':').slice(0, 2).join(':')) this.store.setMeta('profit_slot', slot.key)
        else if (last !== slot.key) {
          // Ghi kỳ trước khi gửi: Server khởi động lại giữa chừng thì không gửi lại kỳ này.
          this.store.setMeta('profit_slot', slot.key)
          for (const t of targets) {
            const deals = this.deals(c, slot.from, slot.to, t)
            if (deals.length === 0 || (c.skip_loss && summarize(deals, null).total < 0)) continue
            await this.send(c, 'period', t, deals, now)
            sent.push('period')
          }
        }
      }
      if (c.goal_on) {
        const map = this.goalMap()
        let changed = false
        for (const t of targets) {
          // Nhóm mới được chọn: bắt đầu đếm từ bây giờ (không gửi dồn các lệnh cũ ngay khi vừa bật).
          if (map[t.id] === undefined) {
            map[t.id] = now
            changed = true
            continue
          }
          const g = this.goalState(c, now, t)
          if (g.count > 0 && g.threshold !== null && g.threshold > 0 && g.total >= g.threshold) {
            map[t.id] = now
            this.store.setMeta('profit_goal_map', JSON.stringify(map))
            await this.send(c, 'goal', t, this.deals(c, g.since, now, t), now)
            sent.push('goal')
          }
        }
        if (changed) this.store.setMeta('profit_goal_map', JSON.stringify({ ...this.goalMap(), ...map }))
      }
      return sent
    } finally {
      this.busy = false
    }
  }

  /** Vẽ + gửi cho một nhóm. Lỗi tạm (429, 5xx) thử lại tối đa 3 lần; không biết đã gửi chưa (mất mạng giữa chừng) thì KHÔNG gửi lại (tránh trùng ảnh). */
  async send(c: ProfitCfg, kind: CardKind, t: Target, deals: Deal[], now: number): Promise<LogItem> {
    const card = this.card(c, kind, deals, now, false, t.follow)
    const png = await this.png(card)
    const caption = buildCaption(c.caption, card)
    const results: LogItem['results'] = []
    {
      let chat = t.chat_id
      let out: TgOutcome = { kind: 'unknown', error: 'not_sent' }
      for (let i = 1; i <= 4; i++) {
        out = await tgSendPhoto(this.d.fetchFn ?? fetch, t.token, chat, png, caption)
        if (out.kind === 'migrate') {
          this.tg.migrateChat(t.id, out.chat)
          chat = out.chat
          continue
        }
        if (out.kind !== 'retry' || i === 4) break
        await new Promise((r) => setTimeout(r, Math.min(out.kind === 'retry' ? out.after : backoffSec(i), 30) * 1000))
      }
      results.push({ chat: t.name, ok: out.kind === 'ok', ...(out.kind === 'ok' ? {} : { error: 'error' in out ? out.error : out.kind }) })
    }
    const s = summarize(deals, null)
    const item: LogItem = { at: now, kind, count: s.count, total: money(s.total, card.currency), results }
    this.d.log.info(`profit: gửi ảnh ${kind} (${s.count} lệnh, ${item.total}) tới nhóm "${t.name}": ${results[0]?.ok ? 'ok' : (results[0]?.error ?? '?')}`)
    let log: LogItem[] = []
    try {
      log = JSON.parse(this.store.getMeta('profit_log') ?? '[]') as LogItem[]
    } catch {
      log = []
    }
    this.store.setMeta('profit_log', JSON.stringify([item, ...log].slice(0, 20)))
    return item
  }

  view(): Record<string, unknown> {
    const c = this.cfg()
    const now = this.now
    const tz = this.tz()
    const accounts = new Map<string, Record<string, unknown>>()
    for (const t of [...this.store.terminals()].sort((a, b) => b.last_seen - a.last_seen)) {
      if (!t.login || accounts.has(t.login)) continue
      const di = this.store.dealsInfo(t.login)
      accounts.set(t.login, { login: t.login, server: t.server, balance: t.balance, currency: t.currency ?? null, ea_ver: t.ea_ver, last_seen: t.last_seen, deals: di.count, last_deal: di.last })
    }
    const live = this.tg.view().chats.map((ch) => ({ id: ch.id, name: ch.name, bot: ch.bot !== null, enabled: ch.enabled, syms: ch.syms, follow: ch.follow, opt: groupOpt(c, ch.id) }))
    const slot = this.slotOf(c, now, tz)
    const goals = c.login
      ? this.targets(c).map((t) => {
          const g = this.goalState(c, now, t)
          return { id: t.id, name: t.name, count: g.count, total_text: money(g.total, g.currency), threshold_text: g.threshold === null ? null : money(g.threshold, g.currency), progress: g.threshold ? Math.max(0, Math.min(999, (g.total / g.threshold) * 100)) : null }
        })
      : []
    let log: unknown = []
    try {
      log = JSON.parse(this.store.getMeta('profit_log') ?? '[]')
    } catch {
      log = []
    }
    return {
      ok: true,
      cfg: c,
      // Chữ mặc định từng ngôn ngữ + các bảng màu (để giao diện hiện gợi ý / nút "Về mặc định").
      defaults: { en: { ...PROFIT_TEXTS.en, caption: DEFAULT_CAPTION }, vi: { ...PROFIT_TEXTS.vi, caption: DEFAULT_CAPTION } },
      themes: CARD_THEMES,
      accounts: [...accounts.values()],
      chats: live,
      missing: c.chats.filter((id) => !this.targets({ ...c, chats: [id] }).length),
      next_period: slot ? { at: slot.next, text: `${fmtTime(slot.next, tz).time} ${fmtTime(slot.next, tz).date}` } : null,
      goals,
      challenge_text: (() => {
        const t = c.login ? this.terminalOf(c.login) : undefined
        const ch = this.challenge(c, t?.balance ?? null, now, tz)
        return ch ? challengeText(ch, 'vi', false) : null
      })(),
      log,
    }
  }

  /** /api/profit… cho trang Cài đặt (chỉ từ chính VPS). Trả true nếu đã xử lý. */
  async http(req: IncomingMessage, res: ServerResponse, p: string, h: HttpHelpers): Promise<boolean> {
    if (p !== '/api/profit' && !p.startsWith('/api/profit/')) return false
    if (!h.local) return h.json(res, 403, { error: 'local_only' }), true
    const m = req.method ?? 'GET'
    if (m !== 'GET' && (req.headers['x-ocean-setup'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json'))) return h.json(res, 400, { error: 'bad_request' }), true
    let body: Record<string, unknown> = {}
    if (m === 'POST' || m === 'PATCH') {
      try {
        const t = await h.readBody(req, 512 * 1024)
        const v: unknown = t.trim() === '' ? {} : JSON.parse(t)
        if (!isObj(v)) throw new Error('x')
        body = v
      } catch {
        return h.json(res, 400, { ok: false, error: 'Dữ liệu gửi lên không đọc được (logo tối đa 300 KB).' }), true
      }
    }
    const now = this.now
    if (p === '/api/profit') {
      if (m === 'GET') return h.json(res, 200, this.view()), true
      if (m !== 'PATCH') return h.json(res, 405, { error: 'method_not_allowed' }), true
      const logins = new Set(this.store.terminals().map((t) => t.login).filter((x): x is string => !!x))
      const liveChats = new Set(this.tg.view().chats.map((ch) => ch.id))
      const r = applyProfitEdit(this.cfg(), body, { logins, liveChats, balanceOf: (l) => this.terminalOf(l)?.balance ?? null })
      if (!r.ok) return h.json(res, 400, { ok: false, error: r.error }), true
      const before = this.cfg()
      this.store.setMeta('profit_cfg', JSON.stringify(r.cfg))
      // Đổi tài khoản mốc: cửa sổ chạm mốc tính lại từ bây giờ (không gửi ngay vì lệnh cũ của tài khoản mới).
      if (before.login !== r.cfg.login) this.store.setMeta('profit_goal_map', '{}')
      return h.json(res, 200, { ...this.view(), saved: true }), true
    }
    // Xem trước (không gửi gì): kind=period|goal|test. Tài khoản mốc chưa có lệnh nào thì vẽ bằng số liệu mẫu.
    if (p === '/api/profit/preview') {
      if (m !== 'GET') return h.json(res, 405, { error: 'method_not_allowed' }), true
      const q = new URL(req.url ?? '/', 'http://x').searchParams
      const kind = this.kindOf(q.get('kind'))
      const c = this.cfg()
      // Nhóm xem trước: nhóm chỉ định (?chat=c_…), không thì nhóm đầu tiên đã chọn, không có nhóm nào thì theo mặc định.
      const ts = this.targets(c)
      const t = ts.find((x) => x.id === q.get('chat')) ?? ts[0] ?? this.pseudoTarget()
      const { deals } = this.dealsFor(c, kind, now, t)
      const demo = deals.length === 0
      try {
        const png = await this.png(this.card(c, kind, demo ? demoDeals(now) : deals, now, demo, t.follow))
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-ocean-demo': demo ? '1' : '0' })
        res.end(png)
      } catch (e) {
        h.json(res, 500, { ok: false, error: `Không vẽ được ảnh: ${String((e as Error)?.message ?? e).slice(0, 160)}` })
      }
      return true
    }
    // Gửi ngay (người dùng bấm): ảnh của kỳ đang chọn, chỉ khi có lệnh thật.
    if (p === '/api/profit/send') {
      if (m !== 'POST') return h.json(res, 405, { error: 'method_not_allowed' }), true
      const c = this.cfg()
      if (!c.login) return h.json(res, 400, { ok: false, error: 'Chưa chọn tài khoản làm mốc.' }), true
      if (this.targets(c).length === 0) return h.json(res, 400, { ok: false, error: 'Chưa chọn nhóm nhận ảnh (hoặc nhóm đã chọn chưa gán bot). Chọn nhóm rồi bấm Lưu trước.' }), true
      const kind = this.kindOf(typeof body.kind === 'string' ? body.kind : null)
      const sent: LogItem[] = []
      const skipped: string[] = []
      let hours = 0
      try {
        for (const t of this.targets(c)) {
          const r = this.dealsFor(c, kind, now, t)
          hours = r.hours
          if (r.deals.length === 0) skipped.push(t.name)
          else sent.push(await this.send(c, kind, t, r.deals, now))
        }
        if (sent.length === 0) return h.json(res, 400, { ok: false, error: `Tài khoản ${c.login} chưa có lệnh nào đóng trong ${hours} giờ qua khớp cài đặt của các nhóm đã chọn (symbol, chỉ lệnh Indicator), chưa có gì để gửi.` }), true
        return h.json(res, 200, { ok: true, sent, skipped }), true
      } catch (e) {
        return h.json(res, 500, { ok: false, error: `Không gửi được: ${String((e as Error)?.message ?? e).slice(0, 160)}` }), true
      }
    }
    return h.json(res, 404, { error: 'not_found' }), true
  }

  private kindOf(v: string | null): CardKind {
    return v === 'goal' ? 'goal' : v === 'test' ? 'test' : 'period'
  }

  /** Lệnh dùng cho nút Xem trước / Gửi ngay: kỳ = số giờ của chu kỳ (hoặc 24), chạm mốc = cửa sổ X giờ. */
  private dealsFor(c: ProfitCfg, kind: CardKind, now: number, t: Pick<Target, 'syms' | 'opt'>): { deals: Deal[]; hours: number } {
    const hours = kind === 'goal' ? c.window_h : c.every_h || 24
    return { deals: this.deals(c, now - hours * 3600, now, t), hours }
  }
}
