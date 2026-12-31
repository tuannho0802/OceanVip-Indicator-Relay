/**
 * Lọc khung thời gian (timeframe, TF) nhận tín hiệu theo từng tài khoản MT (login). Dùng chung cho Worker, Server (VPS), Gateway và test.
 * Cùng quy ước với lọc symbol (src/shared/symbols.ts) để người dùng chỉ phải học một kiểu:
 *
 *  - `[]`  = ALL: nhận mọi khung có trong tín hiệu (mặc định).
 *  - `['M3']` = chỉ nhận tín hiệu khung M3; khung khác bị bỏ, ghi kết quả `skipped_tf` (cùng mã Gateway vẫn dùng cho bộ lọc chung).
 *  - `null` (ở nơi lưu) = "chưa đặt ở đây": dùng tầng kế tiếp (xem `effectiveTfs`).
 *
 * So khớp theo dạng chuẩn hóa (`normTf`): không phân biệt hoa/thường; nhận cả kiểu MT (M3, H1, D1, MN1) lẫn kiểu TradingView
 * ({{interval}}: 3, 60, 240, D, 1D, W, 1M). Nhờ vậy indicator gửi "3" hay "M3" thì bộ lọc "M3" đều khớp.
 *
 * Thứ tự ưu tiên (`effectiveTfs`): Worker (nếu Worker đã đặt cho tài khoản này) > bản cài trên VPS cho đúng tài khoản
 * > dòng mặc định `*` của bản cài > ALL.
 *
 * Quan hệ với ô "Khung giờ" chung của VPS (cài đặt `tfs`, Gateway lọc): ô chung là cổng ngoài cùng cho cả VPS, bộ lọc theo tài khoản
 * lọc tiếp bên trong. Từ 0.2.3 ô chung để trống = mọi khung (không còn rơi về OCEAN_TFS trong gateway.env).
 */

export type TfList = string[]

export const MAX_FILTER_TFS = 30
/** Khóa dòng mặc định trong bộ lọc của bản cài: áp cho mọi tài khoản chưa có dòng riêng. */
export const DEFAULT_KEY = '*'
const LOGIN_RE = /^\d{1,20}$/
/** Dạng chuẩn được nhận trong bộ lọc: M1..M999, H1..H99, D1..D9, W1..W9, MN1. */
const TF_RE = /^(M[1-9]\d{0,2}|H[1-9]\d?|D[1-9]|W[1-9]|MN1)$/
/** Khung hay dùng, để giao diện gợi ý bấm chọn nhanh. */
export const COMMON_TFS = ['M1', 'M3', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1'] as const

const ALL_WORDS = new Set(['ALL', '*', 'TẤT CẢ', 'TAT CA', 'FULL'])

/**
 * Chuẩn hóa tên khung: "m3" -> M3, "3" -> M3, "60" -> H1, "240" -> H4, "1440"/"D"/"1D" -> D1, "W"/"1W" -> W1, "1M"/"MN" -> MN1,
 * "4H" -> H4, "15M" -> M15. Không nhận ra thì trả bản viết hoa đã bỏ khoảng trắng (vẫn so khớp đúng từng ký tự). '' nếu rỗng.
 */
export function normTf(s: string | null | undefined): string {
  const t = String(s ?? '').trim().toUpperCase().replace(/\s+/g, '')
  if (t === '') return ''
  if (/^\d{1,5}$/.test(t)) {
    const n = Number(t)
    if (n <= 0) return t
    if (n % 1440 === 0 && n / 1440 <= 9) return `D${n / 1440}`
    if (n % 60 === 0 && n / 60 < 100) return `H${n / 60}`
    return `M${n}`
  }
  if (t === 'D') return 'D1'
  if (t === 'W') return 'W1'
  if (t === 'M' || t === 'MN' || t === '1M' || t === 'MN1' || t === '1MN') return 'MN1'
  let m = /^(\d{1,3})([MHDW])$/.exec(t)
  if (m) return normTf(`${m[2]}${Number(m[1])}`)
  m = /^([MHDW])0*(\d{1,3})$/.exec(t)
  if (m) {
    const n = Number(m[2])
    // M60 = H1, H24 = D1: gộp về một tên để "M60" và "H1" khớp nhau.
    if (m[1] === 'M' && n > 0) return normTf(String(n))
    if (m[1] === 'H' && n > 0 && n % 24 === 0 && n / 24 <= 9) return `D${n / 24}`
    return `${m[1]}${n}`
  }
  return t
}

export type ListResult = { ok: true; value: TfList } | { ok: false; error: string }

/**
 * Đọc danh sách người dùng nhập ("M3, M15", "ALL", hoặc mảng). Chuỗi rỗng / ALL / * = `[]` (nhận mọi khung).
 * Lỗi trả tiếng Việt để hiện thẳng cho người dùng.
 */
export function parseTfList(v: unknown): ListResult {
  let raw: string[]
  if (Array.isArray(v)) raw = v.map((x) => String(x))
  else if (typeof v === 'string') {
    if (ALL_WORDS.has(v.trim().toUpperCase())) return { ok: true, value: [] }
    raw = v.split(/[,;\s]+/)
  } else return { ok: false, error: 'Danh sách khung thời gian không hợp lệ.' }
  const toks = raw.map((x) => x.trim()).filter(Boolean)
  if (toks.length === 0) return { ok: true, value: [] }
  if (toks.some((x) => ALL_WORDS.has(x.toUpperCase()))) {
    if (toks.length === 1) return { ok: true, value: [] }
    return { ok: false, error: 'ALL nghĩa là nhận mọi khung, không ghi chung với khung khác.' }
  }
  const out: string[] = []
  for (const t of toks) {
    const s = normTf(t)
    if (!TF_RE.test(s)) return { ok: false, error: `Khung "${t.slice(0, 12)}" không hợp lệ (ví dụ M1, M3, M5, M15, M30, H1, H4, D1).` }
    if (!out.includes(s)) out.push(s)
  }
  if (out.length > MAX_FILTER_TFS) return { ok: false, error: `Tối đa ${MAX_FILTER_TFS} khung cho một tài khoản.` }
  return { ok: true, value: out }
}

/** Danh sách đã lưu / nhận qua mạng -> bản sạch; sai dạng thì null (coi như chưa đặt). */
export function sanitizeTfs(v: unknown): TfList | null {
  if (!Array.isArray(v) || v.length > MAX_FILTER_TFS) return null
  const out: string[] = []
  for (const x of v) {
    if (typeof x !== 'string') return null
    const s = normTf(x)
    if (!TF_RE.test(s)) return null
    if (!out.includes(s)) out.push(s)
  }
  return out
}

export function parseTfsJson(j: string | null | undefined): TfList | null {
  if (j === null || j === undefined || j === '') return null
  try {
    return sanitizeTfs(JSON.parse(j))
  } catch {
    return null
  }
}

/** Hiển thị: `[]` -> "ALL", còn lại "M3,M15". */
export const formatTfList = (l: TfList): string => (l.length === 0 ? 'ALL' : l.join(','))

/**
 * Tín hiệu khung `tf` có được giao cho tài khoản có bộ lọc `filter` không.
 * `filter` null/[] = nhận tất cả. Tín hiệu không ghi khung thì chỉ nhận khi không lọc.
 */
export function tfAllowed(filter: TfList | null | undefined, tf: string | null | undefined): boolean {
  if (!filter || filter.length === 0) return true
  const t = normTf(tf)
  if (t === '') return false
  return filter.some((x) => normTf(x) === t)
}

/** Bộ lọc của bản cài: { login | '*': danh sách }. */
export type TfFilterMap = Record<string, TfList>
export type MapResult = { ok: true; value: TfFilterMap } | { ok: false; error: string }

/**
 * Đọc bộ lọc bản cài nhập trên trang Cài đặt. Mỗi dòng (hoặc cách nhau bằng `|`) một tài khoản:
 *   `900001: M3`   `900002 = ALL`   `*: M3, M5` (mặc định cho tài khoản không có dòng riêng)
 * Nhận cả object { "900001": ["M3"] | "M3,M5" }.
 */
export function parseTfFilterMap(v: unknown): MapResult {
  const pairs: [string, unknown][] = []
  if (typeof v === 'string') {
    for (const line of v.split(/[\n\r|]+/)) {
      const t = line.trim()
      if (t === '') continue
      const m = /^([^:=]+)[:=](.*)$/.exec(t)
      if (!m) return { ok: false, error: `Dòng "${t.slice(0, 40)}" phải có dạng SỐ_TÀI_KHOẢN: M3,M15 (hoặc *: ... cho mọi tài khoản).` }
      pairs.push([m[1]!.trim(), m[2]!])
    }
  } else if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) pairs.push([k.trim(), x])
  } else return { ok: false, error: 'Bộ lọc khung thời gian không hợp lệ.' }
  const out: TfFilterMap = {}
  for (const [k, raw] of pairs) {
    if (k !== DEFAULT_KEY && !/^\d{3,12}$/.test(k)) return { ok: false, error: `"${k.slice(0, 20)}" không phải số tài khoản MT (3-12 chữ số) hoặc dấu * (mọi tài khoản).` }
    if (k in out) return { ok: false, error: `Tài khoản ${k} bị ghi hai lần trong bộ lọc khung.` }
    const l = parseTfList(raw)
    if (!l.ok) return { ok: false, error: `Tài khoản ${k}: ${l.error}` }
    out[k] = l.value
  }
  if (Object.keys(out).length > 51) return { ok: false, error: 'Tối đa 50 tài khoản (và một dòng *) trong bộ lọc khung.' }
  return { ok: true, value: out }
}

/** Bộ lọc bản cài đã lưu -> bản sạch (bỏ dòng hỏng). */
export function sanitizeTfFilterMap(v: unknown): TfFilterMap {
  const out: TfFilterMap = {}
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return out
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k !== DEFAULT_KEY && !LOGIN_RE.test(k)) continue
    const l = sanitizeTfs(x)
    if (l) out[k] = l
  }
  return out
}

/** Hiển thị bộ lọc bản cài lên ô nhập (mỗi tài khoản một dòng, dòng `*` sau cùng). */
export function formatTfFilterMap(m: TfFilterMap | null | undefined): string {
  if (!m) return ''
  const keys = Object.keys(m).filter((k) => k !== DEFAULT_KEY).sort()
  if (DEFAULT_KEY in m) keys.push(DEFAULT_KEY)
  return keys.map((k) => `${k}: ${formatTfList(m[k]!)}`).join('\n')
}

/** Bộ lọc riêng của bản cài cho một tài khoản (dòng riêng, không có thì dòng `*`); null = bản cài không đặt. */
export function localTfsFor(m: TfFilterMap | null | undefined, login: string | null | undefined): TfList | null {
  if (!m) return null
  if (login && login in m) return m[login]!
  return m[DEFAULT_KEY] ?? null
}

export type EffectiveTfs = { list: TfList; source: 'worker' | 'vps' | 'all' }

/** Bộ lọc đang có hiệu lực: Worker (nếu đã đặt) thắng bản cài; không ai đặt = ALL. */
export function effectiveTfs(remote: TfList | null | undefined, local: TfList | null | undefined): EffectiveTfs {
  if (remote !== null && remote !== undefined) return { list: remote, source: 'worker' }
  if (local !== null && local !== undefined) return { list: local, source: 'vps' }
  return { list: [], source: 'all' }
}
