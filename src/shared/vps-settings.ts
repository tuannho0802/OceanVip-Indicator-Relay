import { type DedupCfg, type DedupSettings, normalizeDedup } from './sig-dedup'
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
export const VPS_SETTING_KEYS = ['accounts', 'symbolMap', 'tfs', 'retentionDays', 'chartMain', 'chartCheck', 'chartOff', 'dedupOn', 'dedupTol', 'dedupMin'] as const
export type VpsSettingKey = (typeof VPS_SETTING_KEYS)[number]
export type VpsSettings = DedupSettings & {
  accounts?: string[]
  symbolMap?: Record<string, string>
  tfs?: string[]
  retentionDays?: number
  updHours?: number
  updAuto?: boolean
  /** 0.2.0: số tài khoản có nến được vẽ lên ảnh chart (vắng = terminal nào trả nến đúng giờ trước). */
  chartMain?: string
  /**
   * 0.2.0: 1–2 tài khoản dùng để KIỂM CHÉO nến (VD MT5 demo của sàn khác). Có thì ảnh chỉ gửi khi nến của tài khoản vẽ ảnh và của ít nhất
   * một tài khoản kiểm chéo cùng qua chốt chặn và khớp nhau. Vắng / [] = không kiểm chéo.
   */
  chartCheck?: string[]
  /** 0.2.1: tài khoản KHÔNG được lấy nến cho ảnh chart (công tắc "Lấy nến" tắt trong bảng Terminal lấy nến); tối đa 50. */
  chartOff?: string[]
}

/**
 * Bản 0.1.8 (ui-parity): chu kỳ tự kiểm bản mới (giờ, 0 = tắt) và "Tự cài khi có bản mới" của mục Cập nhật phần mềm cũng sửa được
 * ở trang Worker. Hai khóa này không nằm trong settings.json (Updater giữ tệp riêng) nên tách khỏi VPS_SETTING_KEYS; bản đồng bộ
 * (TgDoc.vs) và route /api/vset của Worker dùng VS_KEYS (đủ cả hai nhóm). Nút "Cập nhật ngay" vẫn chỉ ở trên VPS.
 * VPS cũ (0.1.7) không biết hai khóa này: sanitizeVsPart của nó bỏ qua, các khóa khác vẫn đồng bộ như cũ.
 */
export const VPS_UPDATE_KEYS = ['updHours', 'updAuto'] as const
export const VS_KEYS = [...VPS_SETTING_KEYS, ...VPS_UPDATE_KEYS] as const
export const UPD_HOURS_DEFAULT = 6
export const UPD_HOURS_MAX = 168
/** Các lựa chọn chu kỳ trên trang (giống ô chọn ở bản cài). */
export const UPD_HOURS_CHOICES = [0, 1, 3, 6, 12, 24, 168] as const

/** Kiểm hai khóa cập nhật (cùng luật với normalizeUpdateSettings của Updater). null / '' = về mặc định. */
export function normalizeVpsUpdate(input: Record<string, unknown>): { ok: true; value: Pick<VpsSettings, 'updHours' | 'updAuto'>; remove: ('updHours' | 'updAuto')[] } | { ok: false; error: string } {
  const value: Pick<VpsSettings, 'updHours' | 'updAuto'> = {}
  const remove: ('updHours' | 'updAuto')[] = []
  if ('updHours' in input) {
    const v = input.updHours
    if (v === null || (typeof v === 'string' && v.trim() === '')) remove.push('updHours')
    else {
      const n = typeof v === 'string' ? (/^\d{1,3}$/.test(v.trim()) ? Number(v.trim()) : NaN) : v
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > UPD_HOURS_MAX) {
        return { ok: false, error: `Chu kỳ kiểm tra phải là số giờ nguyên từ 1 đến ${UPD_HOURS_MAX}, hoặc 0 để tắt (mặc định ${UPD_HOURS_DEFAULT}).` }
      }
      value.updHours = n
    }
  }
  if ('updAuto' in input) {
    const v = input.updAuto
    if (v === null) remove.push('updAuto')
    else if (typeof v !== 'boolean') return { ok: false, error: 'Tùy chọn tự cài phải là bật hoặc tắt.' }
    else value.updAuto = v
  }
  return { ok: true, value, remove }
}

/** Kiểm một lần sửa cài đặt chung từ trang Worker: các khóa của settings.json và hai khóa cập nhật. */
export function normalizeVsEdit(input: Record<string, unknown>): { ok: true; value: VpsSettings; remove: string[] } | { ok: false; error: string } {
  const a = normalizeVpsSettings(input)
  if (!a.ok) return a
  const b = normalizeVpsUpdate(input)
  if (!b.ok) return b
  return { ok: true, value: { ...a.value, ...b.value }, remove: [...a.remove, ...b.remove] }
}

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
  if ('chartMain' in input) {
    const v = input.chartMain
    if (v === null || (typeof v === 'string' && v.trim() === '')) remove.push('chartMain')
    else if ((typeof v !== 'string' && typeof v !== 'number') || !/^\d{3,12}$/.test(String(v).trim()))
      return { ok: false, error: 'Tài khoản vẽ ảnh chart là số tài khoản MT4/MT5 (3-12 chữ số), hoặc để trống (terminal nào trả trước).' }
    else value.chartMain = String(v).trim()
  }
  if ('chartCheck' in input) {
    if (input.chartCheck === null) remove.push('chartCheck')
    else {
      const a = list(input.chartCheck)
      if (a === null) return { ok: false, error: 'Tài khoản kiểm chéo nến không hợp lệ.' }
      const bad = a.find((x) => !/^\d{3,12}$/.test(x))
      if (bad !== undefined) return { ok: false, error: `Tài khoản kiểm chéo nến chỉ gồm chữ số (3-12 số), cách nhau bằng dấu phẩy. "${bad.slice(0, 20)}" không hợp lệ.` }
      const u = [...new Set(a)]
      if (u.length > 2) return { ok: false, error: 'Chọn tối đa 2 tài khoản kiểm chéo nến.' }
      if (u.length === 0) remove.push('chartCheck')
      else value.chartCheck = u
    }
  }
  if ('chartOff' in input) {
    if (input.chartOff === null) remove.push('chartOff')
    else {
      const a = list(input.chartOff)
      if (a === null) return { ok: false, error: 'Danh sách tài khoản tắt lấy nến không hợp lệ.' }
      const bad = a.find((x) => !/^\d{3,12}$/.test(x))
      if (bad !== undefined) return { ok: false, error: `Tài khoản tắt lấy nến chỉ gồm chữ số (3-12 số), cách nhau bằng dấu phẩy. "${bad.slice(0, 20)}" không hợp lệ.` }
      const u = [...new Set(a)]
      if (u.length > 50) return { ok: false, error: 'Tối đa 50 tài khoản tắt lấy nến.' }
      if (u.length === 0) remove.push('chartOff')
      else value.chartOff = u
    }
  }
  // 0.2.3: lọc tín hiệu trùng giá giữa các indicator (src/shared/sig-dedup.ts).
  const dd = normalizeDedup(input)
  if (!dd.ok) return dd
  Object.assign(value, dd.value)
  remove.push(...dd.remove)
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
  eff?: { accounts: string[]; symbolMap: Record<string, string> | null; tfs: string[] | null; retentionDays: number; defaultRetentionDays: number; chartMain?: string; chartCheck?: string[]; chartOff?: string[]; upd?: VsUpdEff; dedup?: DedupCfg }
}
/** Trạng thái cập nhật của VPS (chỉ để Worker hiển thị, bản 0.1.8). */
export type VsUpdEff = { current: string; latest: string | null; newer: boolean; lastCheckAt: number | null; nextCheckAt: number | null; canInstall: boolean; reason: string; phase: string }
const VS_KEY_RE = /^(accounts|symbolMap|tfs|retentionDays|chartMain|chartCheck|chartOff|updHours|updAuto|dedupOn|dedupTol|dedupMin)$/

/** Kiểm lại giá trị của từng khóa (dữ liệu từ bên kia): khóa hỏng bị bỏ. */
export function sanitizeVsPart(input: unknown): VsPart | undefined {
  const s = sanitizeStamped(input, VS_KEY_RE, 20, 64 * 1024)
  if (!s) return undefined
  const out: VsPart = { v: {}, at: {} }
  for (const k of Object.keys(s.v)) {
    const val = s.v[k]
    if (val === null) {
      out.v[k] = null
      out.at[k] = s.at[k] as number
      continue
    }
    const r = normalizeVsEdit({ [k]: val })
    if (!r.ok || !(k in r.value)) continue
    out.v[k] = (r.value as Record<string, unknown>)[k]
    out.at[k] = s.at[k] as number
  }
  const e = isObj(input) ? input.eff : undefined
  if (isObj(e)) {
    const n = (x: unknown, d: number) => (typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= MAX_RETENTION_DAYS ? x : d)
    const acc = Array.isArray(e.accounts) ? e.accounts.filter((x): x is string => typeof x === 'string' && /^\d{3,12}$/.test(x)).slice(0, 50) : []
    const map = isObj(e.symbolMap) ? Object.fromEntries(Object.entries(e.symbolMap).filter(([a, b]) => SYMBOL_RE.test(a) && typeof b === 'string' && SYMBOL_RE.test(b)).slice(0, 100)) as Record<string, string> : null
    const tfs = Array.isArray(e.tfs) ? e.tfs.filter((x): x is string => typeof x === 'string' && TF_RE.test(x)).slice(0, 30) : null
    out.eff = { accounts: acc, symbolMap: map, tfs, retentionDays: n(e.retentionDays, DEFAULT_RETENTION_DAYS), defaultRetentionDays: n(e.defaultRetentionDays, DEFAULT_RETENTION_DAYS) }
    if (Array.isArray(e.chartOff)) out.eff.chartOff = e.chartOff.filter((x): x is string => typeof x === 'string' && /^\d{3,12}$/.test(x)).slice(0, 50)
    if (Array.isArray(e.chartCheck)) out.eff.chartCheck = e.chartCheck.filter((x): x is string => typeof x === 'string' && /^\d{3,12}$/.test(x)).slice(0, 2)
    if (typeof e.chartMain === 'string' && /^(\d{3,12})?$/.test(e.chartMain)) out.eff.chartMain = e.chartMain
    const dd = e.dedup
    if (isObj(dd)) {
      const r = normalizeDedup({ dedupOn: dd.on, dedupTol: dd.tol, dedupMin: dd.min })
      if (r.ok && r.value.dedupOn !== undefined && r.value.dedupTol !== undefined && r.value.dedupMin !== undefined) out.eff.dedup = { on: r.value.dedupOn, tol: r.value.dedupTol, min: r.value.dedupMin }
    }
    const u = e.upd
    if (isObj(u)) {
      const str = (x: unknown, max: number) => (typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : '')
      const ts = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : null)
      const ver = (x: unknown) => (typeof x === 'string' && /^[0-9A-Za-z.+-]{1,32}$/.test(x) ? x : null)
      out.eff.upd = { current: ver(u.current) ?? '', latest: ver(u.latest), newer: u.newer === true, lastCheckAt: ts(u.lastCheckAt), nextCheckAt: ts(u.nextCheckAt), canInstall: u.canInstall === true, reason: str(u.reason, 300), phase: str(u.phase, 40) }
    }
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
export const vsFlat = (s: VpsSettings): Record<string, unknown> => Object.fromEntries(VS_KEYS.map((k) => [k, s[k] ?? null]))
export const restampVs = (prev: VsPart | undefined, s: VpsSettings, now: number): VsPart => restamp(prev, vsFlat(s), now)
