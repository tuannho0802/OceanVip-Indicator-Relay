import { type Stamped, mergeStamped, restamp, sanitizeStamped } from './stamped'

/**
 * Cài đặt chung của bản cài trên VPS mà trang Worker sửa được (bản 0.1.7, worker-parity): tài khoản MT5 được nhận tín hiệu, ánh xạ symbol,
 * khung giờ, số ngày tự xóa tín hiệu. Phần kiểm tra dùng chung cho trang Cài đặt trên VPS (src/server/settings.ts) và Worker, nên lỗi hai bên
 * báo giống hệt nhau. Mã kết nối và cổng Gateway cố ý KHÔNG có ở đây: chỉ có nghĩa trên chính VPS (đổi sai từ xa là VPS mất liên lạc).
 *
 * Đồng bộ: TgDoc.vs (Stamped, mỗi khóa một mốc sửa). Giá trị null = bỏ cài đặt đó (về mặc định của bộ cài / server.env).
 */
export const DEFAULT_RETENTION_DAYS = 7
export const MAX_RETENTION_DAYS = 3650
export const VPS_SETTING_KEYS = ['accounts', 'symbolMap', 'tfs', 'retentionDays'] as const
export type VpsSettingKey = (typeof VPS_SETTING_KEYS)[number]
export type VpsSettings = { accounts?: string[]; symbolMap?: Record<string, string>; tfs?: string[]; retentionDays?: number }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const SYMBOL_RE = /^[A-Za-z0-9._#@-]{1,32}$/
const TF_RE = /^(M(1|2|3|4|5|6|10|12|15|20|30)|H(1|2|3|4|6|8|12)|D1|W1|MN1)$/
const list = (v: unknown): string[] | null => {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean)
  if (typeof v === 'string') return v.split(/[,\s;]+/).filter(Boolean)
  return null
}

/**
 * Kiểm tra các trường chung. Trường vắng = giữ nguyên; `null` (hoặc chuỗi rỗng ở ô số ngày) = bỏ cài đặt đó. Lỗi trả tiếng Việt.
 */
export function normalizeVpsSettings(input: Record<string, unknown>): { ok: true; value: VpsSettings; remove: VpsSettingKey[] } | { ok: false; error: string } {
  const value: VpsSettings = {}
  const remove: VpsSettingKey[] = []
  if ('accounts' in input) {
    if (input.accounts === null) remove.push('accounts')
    else {
      const a = list(input.accounts)
      if (a === null) return { ok: false, error: 'Số tài khoản MT5 không hợp lệ.' }
      const bad = a.find((x) => !/^\d{3,12}$/.test(x))
      if (bad !== undefined) return { ok: false, error: `Số tài khoản MT5 chỉ gồm chữ số (3-12 số), cách nhau bằng dấu phẩy. "${bad.slice(0, 20)}" không hợp lệ.` }
      if (a.length > 50) return { ok: false, error: 'Tối đa 50 tài khoản MT5.' }
      value.accounts = [...new Set(a)]
    }
  }

  if ('symbolMap' in input) {
    if (input.symbolMap === null) remove.push('symbolMap')
    else {
      const map: Record<string, string> = {}
      const pairs: [string, string][] = []
      if (isObj(input.symbolMap)) for (const [k, v] of Object.entries(input.symbolMap)) pairs.push([k, String(v)])
      else if (typeof input.symbolMap === 'string') {
        for (const part of input.symbolMap.split(/[,;\n]+/)) {
          if (part.trim() === '') continue
          const i = part.indexOf('=')
          if (i < 0) return { ok: false, error: `Ánh xạ symbol phải có dạng TRADINGVIEW=SÀN (ví dụ XAUUSD=GOLD), "${part.trim().slice(0, 30)}" thiếu dấu =.` }
          pairs.push([part.slice(0, i), part.slice(i + 1)])
        }
      } else return { ok: false, error: 'Ánh xạ symbol không hợp lệ.' }
      for (const [a0, b0] of pairs) {
        const a = a0.trim()
        const b = b0.trim()
        if (!SYMBOL_RE.test(a) || !SYMBOL_RE.test(b)) return { ok: false, error: `Ánh xạ symbol "${a.slice(0, 20)}=${b.slice(0, 20)}" không hợp lệ (chỉ chữ, số, . _ # @ -).` }
        map[a.toUpperCase()] = b
      }
      if (Object.keys(map).length > 100) return { ok: false, error: 'Tối đa 100 ánh xạ symbol.' }
      value.symbolMap = map
    }
  }

  if ('tfs' in input) {
    if (input.tfs === null) remove.push('tfs')
    else {
      const raw = list(input.tfs)
      if (raw === null) return { ok: false, error: 'Khung giờ không hợp lệ.' }
      const t = raw.map((x) => x.toUpperCase())
      if (t.length === 1 && (t[0] === 'ALL' || t[0] === '*')) value.tfs = []
      else {
        const bad = t.find((x) => !TF_RE.test(x))
        if (bad !== undefined) return { ok: false, error: `Khung giờ "${bad.slice(0, 10)}" không hợp lệ (ví dụ M3, M5, M15, H1, H4, D1).` }
        value.tfs = [...new Set(t)]
      }
    }
  }
  if ('retentionDays' in input) {
    const v = input.retentionDays
    if (v === null || (typeof v === 'string' && v.trim() === '')) remove.push('retentionDays')
    else {
      const n = typeof v === 'string' ? (/^\d{1,4}$/.test(v.trim()) ? Number(v.trim()) : NaN) : v
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_RETENTION_DAYS) {
        return { ok: false, error: `Số ngày giữ tín hiệu phải là số nguyên từ 0 đến ${MAX_RETENTION_DAYS} (0 = không tự xóa, mặc định ${DEFAULT_RETENTION_DAYS}).` }
      }
      value.retentionDays = n
    }
  }
  return { ok: true, value, remove }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Đồng bộ VPS ⇄ Worker (TgDoc.vs)

export type VsPart = Stamped & {
  /** Giá trị VPS đang chạy thật (kể cả lấy từ server.env / mặc định), chỉ để Worker hiển thị. Luôn lấy theo VPS. */
  eff?: { accounts: string[]; symbolMap: Record<string, string> | null; tfs: string[] | null; retentionDays: number; defaultRetentionDays: number }
}
const VS_KEY_RE = /^(accounts|symbolMap|tfs|retentionDays)$/

/** Kiểm lại giá trị của từng khóa (dữ liệu từ bên kia): khóa hỏng bị bỏ. */
export function sanitizeVsPart(input: unknown): VsPart | undefined {
  const s = sanitizeStamped(input, VS_KEY_RE, 8, 64 * 1024)
  if (!s) return undefined
  const out: VsPart = { v: {}, at: {} }
  for (const k of Object.keys(s.v)) {
    const val = s.v[k]
    if (val === null) {
      out.v[k] = null
      out.at[k] = s.at[k] as number
      continue
    }
    const r = normalizeVpsSettings({ [k]: val })
    if (!r.ok || !(k in r.value)) continue
    out.v[k] = r.value[k as VpsSettingKey]
    out.at[k] = s.at[k] as number
  }
  const e = isObj(input) ? input.eff : undefined
  if (isObj(e)) {
    const n = (x: unknown, d: number) => (typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= MAX_RETENTION_DAYS ? x : d)
    const acc = Array.isArray(e.accounts) ? e.accounts.filter((x): x is string => typeof x === 'string' && /^\d{3,12}$/.test(x)).slice(0, 50) : []
    const map = isObj(e.symbolMap) ? Object.fromEntries(Object.entries(e.symbolMap).filter(([a, b]) => SYMBOL_RE.test(a) && typeof b === 'string' && SYMBOL_RE.test(b)).slice(0, 100)) as Record<string, string> : null
    const tfs = Array.isArray(e.tfs) ? e.tfs.filter((x): x is string => typeof x === 'string' && TF_RE.test(x)).slice(0, 30) : null
    out.eff = { accounts: acc, symbolMap: map, tfs, retentionDays: n(e.retentionDays, DEFAULT_RETENTION_DAYS), defaultRetentionDays: n(e.defaultRetentionDays, DEFAULT_RETENTION_DAYS) }
  }
  return out
}

/** Gộp theo từng khóa; phần `eff` luôn theo bên `other` khi có (cả hai chiều gộp, `other` là bản của VPS), không thì `primary`. */
export function mergeVsParts(primary: VsPart | undefined, other: VsPart | undefined): VsPart | undefined {
  const m = mergeStamped(primary, other)
  if (!m) return undefined
  const eff = other?.eff ?? primary?.eff
  return eff ? { ...m, eff } : m
}

/** Giá trị của các khóa từ cài đặt hiện có (vắng = null). */
export const vsFlat = (s: VpsSettings): Record<string, unknown> => Object.fromEntries(VPS_SETTING_KEYS.map((k) => [k, s[k] ?? null]))
export const restampVs = (prev: VsPart | undefined, s: VpsSettings, now: number): VsPart => restamp(prev, vsFlat(s), now)
