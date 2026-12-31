import { readFileSync } from 'node:fs'
import path from 'node:path'
import { decodeConnectCode } from '../shared/connect'
import { DEFAULT_GW_PORT, MAX_PORT, MIN_GW_PORT, isGwPort } from '../shared/defaults'
import { type SymbolFilterMap, parseSymbolFilterMap } from '../shared/symbols'
import { type TfFilterMap, parseTfFilterMap } from '../shared/tfs'
import { normalizeVpsSettings } from '../shared/vps-settings'
import { writeFileAtomic } from './fsx'

/**
 * Cài đặt do người dùng chỉnh trên giao diện web (trang Cài đặt), lưu ở <thư mục dữ liệu>/settings.json.
 * Trường nào có trong tệp này thì thắng server.env; không có thì dùng server.env như trước. Nhờ vậy:
 *  - cài xong chưa cần nhập gì, mở trang Cài đặt dán mã là chạy, không phải sửa tệp hay cài lại;
 *  - nâng cấp bộ cài không đụng tới cài đặt của người dùng (settings.json nằm ngoài thư mục chương trình).
 */
export type Settings = {
  /** Mã kết nối ocean1.… ('' = chủ động ngắt Worker, bỏ qua cả OCEAN_CONNECT_CODE trong server.env). */
  connectCode?: string
  accounts?: string[]
  /** Ánh xạ symbol TradingView → symbol sàn (Gateway áp dụng ngay, không cần chạy lại). */
  symbolMap?: Record<string, string>
  /** Khung giờ được phép cho CẢ VPS (Gateway lọc); [] hoặc vắng = mọi khung giờ (từ 0.2.3). */
  tfs?: string[]
  /**
   * Lọc symbol theo tài khoản MT: { login | '*': danh sách } ([] = ALL). Vắng = nhận mọi symbol.
   * Worker đặt cho tài khoản nào thì Worker thắng (xem src/shared/symbols.ts).
   */
  symbolFilter?: SymbolFilterMap
  /**
   * 0.2.3: lọc khung thời gian theo tài khoản MT: { login | '*': danh sách } ([] = ALL). Vắng = nhận mọi khung.
   * Worker đặt cho tài khoản nào thì Worker thắng (xem src/shared/tfs.ts).
   */
  tfFilter?: TfFilterMap
  /** Cổng cục bộ của Gateway (EA nối tới). Gateway tự đổi theo trong vài giây; EA/MT5 thì người dùng sửa theo (trang Cài đặt hướng dẫn). */
  gatewayPort?: number
  /** Tự xóa tín hiệu đã xong cũ hơn số ngày này; 0 = không tự xóa. */
  retentionDays?: number
  /** 0.2.0: số tài khoản có nến được vẽ lên ảnh chart (vắng = terminal nào trả trước). */
  chartMain?: string
  /** 0.2.0: 1-2 tài khoản kiểm chéo nến ảnh chart (src/shared/vps-settings.ts). */
  chartCheck?: string[]
  /** 0.2.1: tài khoản không lấy nến cho ảnh chart. */
  chartOff?: string[]
  /** 0.2.3: lọc tín hiệu trùng giá giữa các indicator (src/shared/sig-dedup.ts). Vắng = mặc định (bật, lệch 0, 15 phút). */
  dedupOn?: boolean
  dedupTol?: number
  dedupMin?: number
}

export const SETTING_KEYS = ['connectCode', 'accounts', 'symbolMap', 'tfs', 'symbolFilter', 'tfFilter', 'gatewayPort', 'retentionDays', 'chartMain', 'chartCheck', 'chartOff', 'dedupOn', 'dedupTol', 'dedupMin'] as const

export const settingsPath = (dataDir: string): string => path.join(dataDir, 'settings.json')

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)


/** Đọc tệp cài đặt. Không có hoặc hỏng thì coi như chưa cài đặt gì (không làm Server không lên được). */
export function readSettings(file: string): Settings {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    return {}
  }
  if (!isObj(raw)) return {}
  const r = normalizeSettings(raw)
  return r.ok ? r.value : {}
}

/** Ghi nguyên tử (ghi tệp tạm rồi đổi tên) để mất điện giữa chừng không để lại tệp dở dang. */
export function writeSettings(file: string, s: Settings): void {
  // Thử lại khi Windows/diệt virus khóa tệp trong chốc lát (fsx.ts).
  writeFileAtomic(file, `${JSON.stringify(s, null, 2)}\n`)
}

export type Normalized = { ok: true; value: Settings; remove: (typeof SETTING_KEYS)[number][] } | { ok: false; error: string }

/**
 * Kiểm tra dữ liệu người dùng gửi lên. Trường vắng mặt = giữ nguyên; `null` = xóa cài đặt đó (quay về server.env / mặc định).
 * Trả về lỗi bằng tiếng Việt, đủ rõ để hiện thẳng cho người dùng.
 */
export function normalizeSettings(input: unknown): Normalized {
  if (!isObj(input)) return { ok: false, error: 'Dữ liệu cài đặt không hợp lệ.' }
  const value: Settings = {}
  const remove: (typeof SETTING_KEYS)[number][] = []

  if ('connectCode' in input) {
    const v = input.connectCode
    if (v === null) remove.push('connectCode')
    else if (typeof v !== 'string') return { ok: false, error: 'Mã kết nối phải là chuỗi ký tự.' }
    else if (v.trim() === '') value.connectCode = ''
    else {
      const c = v.replace(/[\s"'`]/g, '')
      if (!decodeConnectCode(c)) return { ok: false, error: 'Mã kết nối không đúng. Mã phải bắt đầu bằng ocean1. và dán đủ, không thiếu ký tự. Nếu vẫn lỗi, xin người quản trị cấp lại mã.' }
      value.connectCode = c
    }
  }

  // Tài khoản, ánh xạ symbol, khung giờ: kiểm chung với Worker (src/shared/vps-settings.ts), Worker sửa được và đồng bộ về VPS.
  const sh = normalizeVpsSettings(input)
  if (!sh.ok) return sh
  Object.assign(value, sh.value)
  remove.push(...sh.remove)
  if ('symbolFilter' in input) {
    const v = input.symbolFilter
    if (v === null || (typeof v === 'string' && v.trim() === '')) remove.push('symbolFilter')
    else {
      const r = parseSymbolFilterMap(v)
      if (!r.ok) return { ok: false, error: r.error }
      if (Object.keys(r.value).length === 0) remove.push('symbolFilter')
      else value.symbolFilter = r.value
    }
  }
  if ('tfFilter' in input) {
    const v = input.tfFilter
    if (v === null || (typeof v === 'string' && v.trim() === '')) remove.push('tfFilter')
    else {
      const r = parseTfFilterMap(v)
      if (!r.ok) return { ok: false, error: r.error }
      if (Object.keys(r.value).length === 0) remove.push('tfFilter')
      else value.tfFilter = r.value
    }
  }
  if ('gatewayPort' in input) {
    const v = input.gatewayPort
    if (v === null || (typeof v === 'string' && v.trim() === '')) remove.push('gatewayPort')
    else {
      const n = typeof v === 'string' ? (/^\d{1,5}$/.test(v.trim()) ? Number(v.trim()) : NaN) : v
      if (!isGwPort(n)) return { ok: false, error: `Cổng Gateway phải là số nguyên từ ${MIN_GW_PORT} đến ${MAX_PORT} (mặc định ${DEFAULT_GW_PORT}).` }
      value.gatewayPort = n
    }
  }
  return { ok: true, value, remove }
}

/** Gộp cài đặt mới vào cài đặt hiện có: giá trị mới ghi đè, `remove` xóa. */
export function mergeSettings(cur: Settings, add: Settings, remove: readonly (keyof Settings)[]): Settings {
  const out: Settings = { ...cur, ...add }
  for (const k of remove) delete out[k]
  return out
}

/** Biến môi trường sau khi áp cài đặt: mã kết nối từ giao diện thắng cả OCEAN_WORKER_URL/SYNC_KEY/SERVER_ID đặt tay. */
export function overlayEnv(env: NodeJS.ProcessEnv, s: Settings): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env }
  if (s.connectCode !== undefined) {
    delete out.OCEAN_WORKER_URL
    delete out.OCEAN_SYNC_KEY
    delete out.OCEAN_SERVER_ID
    out.OCEAN_CONNECT_CODE = s.connectCode
  }
  if (s.accounts !== undefined) out.OCEAN_ACCOUNTS = s.accounts.join(',')
  if (s.gatewayPort !== undefined) out.OCEAN_GW_PORT = String(s.gatewayPort)
  if (s.retentionDays !== undefined) out.OCEAN_RETENTION_DAYS = String(s.retentionDays)
  return out
}
