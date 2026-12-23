/**
 * Lọc symbol nhận tín hiệu theo từng tài khoản MT (login). Dùng chung cho Worker, Server (VPS) và test.
 *
 * Quy ước một danh sách lọc (SymbolList):
 *  - `[]`  = ALL: nhận mọi symbol (mặc định).
 *  - `['XAUUSD','USDJPY']` = chỉ nhận đúng các symbol này; symbol khác bị bỏ, ghi kết quả `skipped_symbol`.
 *  - `null` (ở nơi lưu) = "chưa đặt ở đây": dùng tầng kế tiếp (xem `effectiveSymbols`).
 *
 * So khớp: không phân biệt hoa/thường, bỏ khoảng trắng, bỏ tiền tố sàn TradingView kiểu `OANDA:` khi người dùng gõ.
 * Một tín hiệu được nhận nếu symbol GỐC (TradingView, ví dụ XAUUSD) HOẶC tên sau khi ánh xạ (TRADINGVIEW=SÀN, ví dụ GOLD)
 * nằm trong danh sách. Nhờ vậy người dùng gõ tên nào quen cũng được.
 *
 * Thứ tự ưu tiên (`effectiveSymbols`): Worker (nếu Worker đã đặt cho tài khoản này) > bản cài trên VPS cho đúng tài khoản
 * > dòng mặc định `*` của bản cài > ALL.
 */

export type SymbolList = string[]

/** Cùng tập ký tự với parser alert (`src/shared/parse.ts`). */
const SYMBOL_RE = /^[A-Z0-9._#@+-]{1,32}$/
export const MAX_FILTER_SYMBOLS = 50
/** Khóa dòng mặc định trong bộ lọc của bản cài: áp cho mọi tài khoản chưa có dòng riêng. */
export const DEFAULT_KEY = '*'
const LOGIN_RE = /^\d{1,20}$/

const ALL_WORDS = new Set(['ALL', '*', 'TẤT CẢ', 'TAT CA'])

/** Chuẩn hóa một symbol người dùng gõ: bỏ khoảng trắng, viết hoa, bỏ tiền tố sàn `OANDA:`. '' nếu rỗng. */
export function normSymbol(s: string): string {
  const t = s.trim().toUpperCase()
  const i = t.lastIndexOf(':')
  return (i >= 0 ? t.slice(i + 1) : t).trim()
}

export type ListResult = { ok: true; value: SymbolList } | { ok: false; error: string }

/**
 * Đọc danh sách người dùng nhập ("XAUUSD, USDJPY", "ALL", hoặc mảng). Chuỗi rỗng / ALL / * = `[]` (nhận tất cả).
 * Lỗi trả tiếng Việt để hiện thẳng cho người dùng.
 */
export function parseSymbolList(v: unknown): ListResult {
  let raw: string[]
  if (Array.isArray(v)) raw = v.map((x) => String(x))
  else if (typeof v === 'string') {
    if (ALL_WORDS.has(v.trim().toUpperCase())) return { ok: true, value: [] }
    raw = v.split(/[,;\s]+/)
  } else return { ok: false, error: 'Danh sách symbol không hợp lệ.' }
  const toks = raw.map((x) => x.trim()).filter(Boolean)
  if (toks.length === 0) return { ok: true, value: [] }
  if (toks.some((x) => ALL_WORDS.has(x.toUpperCase()))) {
    if (toks.length === 1) return { ok: true, value: [] }
    return { ok: false, error: 'ALL nghĩa là nhận mọi symbol, không ghi chung với symbol khác.' }
  }
  const out: string[] = []
  for (const t of toks) {
    const s = normSymbol(t)
    if (!SYMBOL_RE.test(s)) return { ok: false, error: `Symbol "${t.slice(0, 32)}" không hợp lệ (chỉ chữ, số và . _ # @ + -, tối đa 32 ký tự).` }
    if (!out.includes(s)) out.push(s)
  }
  if (out.length > MAX_FILTER_SYMBOLS) return { ok: false, error: `Tối đa ${MAX_FILTER_SYMBOLS} symbol cho một tài khoản.` }
  return { ok: true, value: out }
}

/** Danh sách đã lưu / nhận qua mạng -> bản sạch; sai dạng thì null (coi như chưa đặt). */
export function sanitizeSymbols(v: unknown): SymbolList | null {
  if (!Array.isArray(v) || v.length > MAX_FILTER_SYMBOLS) return null
  const out: string[] = []
  for (const x of v) {
    if (typeof x !== 'string') return null
    const s = normSymbol(x)
    if (!SYMBOL_RE.test(s)) return null
    if (!out.includes(s)) out.push(s)
  }
  return out
}

export function parseSymbolsJson(j: string | null | undefined): SymbolList | null {
  if (j === null || j === undefined || j === '') return null
  try {
    return sanitizeSymbols(JSON.parse(j))
  } catch {
    return null
  }
}

/** Hiển thị: `[]` -> "ALL", còn lại "A,B". */
export const formatSymbolList = (l: SymbolList): string => (l.length === 0 ? 'ALL' : l.join(','))

/**
 * Tín hiệu có được giao cho tài khoản có bộ lọc `filter` không.
 * `filter` null/[] = nhận tất cả. Tín hiệu không có symbol thì chỉ nhận khi không lọc.
 */
export function symbolAllowed(filter: SymbolList | null | undefined, symbol: string | null | undefined, symbolMap?: Record<string, string> | null): boolean {
  if (!filter || filter.length === 0) return true
  const orig = normSymbol(symbol ?? '')
  if (orig === '') return false
  if (filter.includes(orig)) return true
  const mapped = symbolMap?.[orig] ?? symbolMap?.[symbol ?? '']
  return mapped !== undefined && filter.includes(normSymbol(mapped))
}

/** Bộ lọc của bản cài: { login | '*': danh sách }. */
export type SymbolFilterMap = Record<string, SymbolList>
export type MapResult = { ok: true; value: SymbolFilterMap } | { ok: false; error: string }

/**
 * Đọc bộ lọc bản cài nhập trên trang Cài đặt. Mỗi dòng (hoặc cách nhau bằng `|`) một tài khoản:
 *   `900001: XAUUSD, USDJPY`   `900002 = ALL`   `*: XAUUSD` (mặc định cho tài khoản không có dòng riêng)
 * Nhận cả object { "900001": ["XAUUSD"] | "XAUUSD,USDJPY" }.
 */
export function parseSymbolFilterMap(v: unknown): MapResult {
  const pairs: [string, unknown][] = []
  if (typeof v === 'string') {
    for (const line of v.split(/[\n\r|]+/)) {
      const t = line.trim()
      if (t === '') continue
      const m = /^([^:=]+)[:=](.*)$/.exec(t)
      if (!m) return { ok: false, error: `Dòng "${t.slice(0, 40)}" phải có dạng SỐ_TÀI_KHOẢN: XAUUSD,USDJPY (hoặc *: ... cho mọi tài khoản).` }
      pairs.push([m[1]!.trim(), m[2]!])
    }
  } else if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) pairs.push([k.trim(), x])
  } else return { ok: false, error: 'Bộ lọc symbol không hợp lệ.' }
  const out: SymbolFilterMap = {}
  for (const [k, raw] of pairs) {
    if (k !== DEFAULT_KEY && !/^\d{3,12}$/.test(k)) return { ok: false, error: `"${k.slice(0, 20)}" không phải số tài khoản MT (3-12 chữ số) hoặc dấu * (mọi tài khoản).` }
    if (k in out) return { ok: false, error: `Tài khoản ${k} bị ghi hai lần trong bộ lọc symbol.` }
    const l = parseSymbolList(raw)
    if (!l.ok) return { ok: false, error: `Tài khoản ${k}: ${l.error}` }
    out[k] = l.value
  }
  if (Object.keys(out).length > 51) return { ok: false, error: 'Tối đa 50 tài khoản (và một dòng *) trong bộ lọc symbol.' }
  return { ok: true, value: out }
}

/** Bộ lọc bản cài đã lưu -> bản sạch (bỏ dòng hỏng). */
export function sanitizeSymbolFilterMap(v: unknown): SymbolFilterMap {
  const out: SymbolFilterMap = {}
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return out
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k !== DEFAULT_KEY && !LOGIN_RE.test(k)) continue
    const l = sanitizeSymbols(x)
    if (l) out[k] = l
  }
  return out
}

/** Hiển thị bộ lọc bản cài lên ô nhập (mỗi tài khoản một dòng, dòng `*` sau cùng). */
export function formatSymbolFilterMap(m: SymbolFilterMap | null | undefined): string {
  if (!m) return ''
  const keys = Object.keys(m).filter((k) => k !== DEFAULT_KEY).sort()
  if (DEFAULT_KEY in m) keys.push(DEFAULT_KEY)
  return keys.map((k) => `${k}: ${formatSymbolList(m[k]!)}`).join('\n')
}

/** Bộ lọc riêng của bản cài cho một tài khoản (dòng riêng, không có thì dòng `*`); null = bản cài không đặt. */
export function localSymbolsFor(m: SymbolFilterMap | null | undefined, login: string | null | undefined): SymbolList | null {
  if (!m) return null
  if (login && login in m) return m[login]!
  return m[DEFAULT_KEY] ?? null
}

export type EffectiveSymbols = { list: SymbolList; source: 'worker' | 'vps' | 'all' }

/** Bộ lọc đang có hiệu lực: Worker (nếu đã đặt) thắng bản cài; không ai đặt = ALL. */
export function effectiveSymbols(remote: SymbolList | null | undefined, local: SymbolList | null | undefined): EffectiveSymbols {
  if (remote !== null && remote !== undefined) return { list: remote, source: 'worker' }
  if (local !== null && local !== undefined) return { list: local, source: 'vps' }
  return { list: [], source: 'all' }
}
