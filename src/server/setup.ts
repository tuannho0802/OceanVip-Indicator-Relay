import { decodeConnectCode } from '../shared/connect'
import { DEFAULT_GW_PORT } from '../shared/defaults'
import { type SymbolList, formatSymbolFilterMap, formatSymbolList } from '../shared/symbols'
import { type TfList, formatTfFilterMap, formatTfList } from '../shared/tfs'
import { ConfigError, type ServerConfig, loadConfig } from './config'
import type { Logger } from './log'
import { DEFAULT_RETENTION_DAYS } from './retention'
import type { WorkerCheck } from './runtime'
import { DEDUP_DEFAULT, type DedupCfg } from '../shared/sig-dedup'
import { VPS_SETTING_KEYS, type VpsSettings } from '../shared/vps-settings'
import { type Settings, mergeSettings, normalizeSettings, readSettings, writeSettings } from './settings'

/** Trạng thái cài đặt hiện hành để trang Cài đặt hiển thị (chỉ trả cho máy chủ cục bộ, xem app.ts). */
export type SetupView = {
  /** Đã có Worker (mã kết nối hoặc cấu hình tay). */
  connected: boolean
  workerUrl: string
  serverId: string
  /** Dạng rút gọn của mã (không bao giờ trả cả mã/khóa ra ngoài). */
  codeHint: string
  accounts: string[]
  symbolMap: Record<string, string> | null
  tfs: string[] | null
  /** Lọc symbol theo tài khoản của bản cài, dạng chữ để điền lại ô nhập ("900001: XAUUSD,USDJPY" mỗi dòng); '' = nhận mọi symbol. */
  symbolFilter: string
  /** Tài khoản mà Worker đang đặt bộ lọc symbol (Worker thắng bản cài): { login: "XAUUSD,USDJPY" | "ALL" }. */
  remoteSymbols: Record<string, string>
  /** 0.2.3: lọc khung theo tài khoản của bản cài, dạng chữ ("900001: M3" mỗi dòng); '' = nhận mọi khung. */
  tfFilter: string
  /** Tài khoản mà Worker đang đặt bộ lọc khung (Worker thắng bản cài): { login: "M3,M15" | "ALL" }. */
  remoteTfs: Record<string, string>
  /** Cổng Gateway hiện hành (EA nối tới) và cổng mặc định, để trang Cài đặt ghi đúng địa chỉ cho Allow WebRequest. */
  gatewayPort: number
  defaultGatewayPort: number
  /** Tự xóa tín hiệu đã xong sau số ngày này (0 = không tự xóa) và mức mặc định. */
  retentionDays: number
  defaultRetentionDays: number
  /** 0.2.0: tài khoản vẽ ảnh chart ('' = terminal nào trả trước) và 0-2 tài khoản kiểm chéo nến. */
  chartMain: string
  chartCheck: string[]
  chartOff: string[]
  /** 0.2.3: lọc tín hiệu trùng giá đang có hiệu lực, và mặc định. */
  dedup: DedupCfg
  defaultDedup: DedupCfg
  /** 'ui' = đặt trên giao diện; 'env' = từ server.env; 'none' = chưa cài đặt. */
  source: 'ui' | 'env' | 'none'
  mode: 'quick' | 'public' | 'none'
}

export type SaveResult = { ok: true; view: SetupView; worker: WorkerCheck | null } | { ok: false; error: string }

export type SetupDeps = {
  cfg: ServerConfig
  env: NodeJS.ProcessEnv
  log: Logger
  /** Dựng lại các phần sống (Worker, tunnel) theo cfg mới; trả kết quả liên lạc thử với Worker. */
  apply: () => Promise<WorkerCheck | null>
  /** Bộ lọc symbol Worker đang đặt theo tài khoản (để trang Cài đặt cho biết tài khoản nào đang do Worker quyết định). */
  remoteSymbols?: () => Record<string, SymbolList>
  /** Bộ lọc khung Worker đang đặt theo tài khoản (0.2.3). */
  remoteTfs?: () => Record<string, TfList>
}

/**
 * Lưu cài đặt từ giao diện và áp dụng ngay. Trình tự an toàn: kiểm tra → thử dựng cấu hình (lỗi thì chưa ghi gì)
 * → ghi tệp → áp vào cfg đang chạy → dựng lại Worker/tunnel. Cấu hình hỏng không bao giờ được ghi xuống đĩa,
 * nên lần khởi động sau không thể hỏng vì cài đặt.
 */
export class SetupController {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private readonly d: SetupDeps) {}

  view(): SetupView {
    const { cfg } = this.d
    const s = readSettings(cfg.settingsFile)
    const code = decodeConnectCode(s.connectCode ?? this.d.env.OCEAN_CONNECT_CODE ?? '')
    return {
      connected: cfg.workerUrl !== '',
      workerUrl: cfg.workerUrl,
      serverId: cfg.serverId,
      codeHint: code ? `${code.serverId} @ ${code.workerUrl.replace(/^https:\/\//, '')}` : '',
      accounts: [...cfg.accounts],
      symbolMap: cfg.symbolMap,
      tfs: cfg.tfs,
      symbolFilter: formatSymbolFilterMap(cfg.symbolFilter),
      remoteSymbols: Object.fromEntries(Object.entries(this.d.remoteSymbols?.() ?? {}).map(([k, v]) => [k, formatSymbolList(v)])),
      tfFilter: formatTfFilterMap(cfg.tfFilter),
      remoteTfs: Object.fromEntries(Object.entries(this.d.remoteTfs?.() ?? {}).map(([k, v]) => [k, formatTfList(v)])),
      gatewayPort: cfg.gatewayPort,
      defaultGatewayPort: DEFAULT_GW_PORT,
      retentionDays: cfg.retentionDays,
      defaultRetentionDays: DEFAULT_RETENTION_DAYS,
      chartMain: cfg.chartMain,
      chartCheck: [...cfg.chartCheck],
      chartOff: [...cfg.chartOff],
      dedup: { ...cfg.dedup },
      defaultDedup: { ...DEDUP_DEFAULT },
      source: Object.keys(s).length > 0 ? 'ui' : cfg.workerUrl ? 'env' : 'none',
      mode: cfg.publicUrl ? 'public' : cfg.quickTunnel ? 'quick' : 'none',
    }
  }

  /** Lưu lần lượt từng yêu cầu (hai người bấm Lưu cùng lúc không đè nhau). */
  save(input: unknown): Promise<SaveResult> {
    const run = this.chain.then(() => this.doSave(input))
    this.chain = run.catch(() => undefined)
    return run
  }

  /** Cài đặt chung hiện có trong settings.json (tài khoản, ánh xạ symbol, khung giờ, số ngày tự xóa) — cho phần đồng bộ với Worker. */
  sharedSettings(): VpsSettings {
    const s = readSettings(this.d.cfg.settingsFile)
    const out: VpsSettings = {}
    for (const k of VPS_SETTING_KEYS) if (s[k] !== undefined) (out as Record<string, unknown>)[k] = s[k]
    return out
  }

  /**
   * Worker gửi về cài đặt chung đã sửa trên trang Worker (bản 0.1.7). Chỉ nhận các khóa chung (không bao giờ mã kết nối hay cổng Gateway),
   * kiểm như khi lưu trên VPS, ghi settings.json và áp vào cấu hình đang chạy. Không dựng lại kết nối Worker/tunnel (các khóa này không cần,
   * và lệnh đến từ chính lượt đồng bộ với Worker). Trả false nếu dữ liệu sai (giữ nguyên cài đặt).
   */
  applyRemote(input: Record<string, unknown>): boolean {
    const { cfg, env, log } = this.d
    const only: Record<string, unknown> = {}
    for (const k of VPS_SETTING_KEYS) if (k in input) only[k] = input[k]
    const n = normalizeSettings(only)
    if (!n.ok) {
      log.warn(`cài đặt chung từ Worker không hợp lệ: ${n.error}`)
      return false
    }
    const merged: Settings = mergeSettings(readSettings(cfg.settingsFile), n.value, n.remove)
    let next: ServerConfig
    try {
      next = loadConfig(env, merged)
    } catch (e) {
      log.warn(`không áp được cài đặt chung từ Worker: ${String((e as Error)?.message ?? e).slice(0, 160)}`)
      return false
    }
    try {
      writeSettings(cfg.settingsFile, merged)
    } catch (e) {
      log.error(`không ghi được ${cfg.settingsFile}: ${String(e).slice(0, 200)}`)
      return false
    }
    cfg.accounts = next.accounts
    cfg.symbolMap = next.symbolMap
    cfg.tfs = next.tfs
    cfg.retentionDays = next.retentionDays
    cfg.chartMain = next.chartMain
    cfg.chartCheck = next.chartCheck
    cfg.chartOff = next.chartOff
    cfg.dedup = next.dedup
    log.info(`đã nhận cài đặt chung từ Worker: tàiKhoản=${cfg.accounts.length} symbolMap=${cfg.symbolMap ? Object.keys(cfg.symbolMap).length : 'mặc định'} tfs=${cfg.tfs && cfg.tfs.length > 0 ? cfg.tfs.join(',') : 'tất cả'} giữTínHiệu=${cfg.retentionDays}ngày lọcTrùng=${cfg.dedup.on ? `bật (lệch ${cfg.dedup.tol}, ${cfg.dedup.min} phút)` : 'tắt'}`)
    return true
  }

  private async doSave(input: unknown): Promise<SaveResult> {
    const { cfg, env, log } = this.d
    const n = normalizeSettings(input)
    if (!n.ok) return n
    const merged: Settings = mergeSettings(readSettings(cfg.settingsFile), n.value, n.remove)
    let next: ServerConfig
    try {
      next = loadConfig(env, merged)
    } catch (e) {
      return { ok: false, error: e instanceof ConfigError ? e.message : `Không áp dụng được cài đặt: ${String(e).slice(0, 200)}` }
    }
    try {
      writeSettings(cfg.settingsFile, merged)
    } catch (e) {
      log.error(`không ghi được ${cfg.settingsFile}: ${String(e).slice(0, 200)}`)
      return { ok: false, error: 'Không ghi được tệp cài đặt (kiểm tra quyền ghi thư mục dữ liệu).' }
    }
    // Những thứ không đổi lúc đang chạy (cổng, đường dẫn dữ liệu, khóa EA) giữ nguyên.
    const { port, host, dataDir, dbFile, logDir, logLevel, eaKey, uiDir, ...live } = next
    Object.assign(cfg, live)
    log.info(`đã lưu cài đặt từ giao diện: worker=${cfg.workerUrl ? 'có' : 'không'} id=${cfg.serverId || '-'} tàiKhoản=${cfg.accounts.length} symbolMap=${cfg.symbolMap ? Object.keys(cfg.symbolMap).length : 'mặc định'} tfs=${cfg.tfs && cfg.tfs.length > 0 ? cfg.tfs.join(',') : 'tất cả'} cổngGateway=${cfg.gatewayPort} giữTínHiệu=${cfg.retentionDays}ngày`)
    const worker = await this.d.apply()
    return { ok: true, view: this.view(), worker }
  }
}
