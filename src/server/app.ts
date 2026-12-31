import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import path from 'node:path'
import { SKEW_SEC, type WireSignal, safeEqual, sameSecret, signBody, signSignal } from '../shared/hmac'
import { MAKEUP_RESEND_SEC, isIncompleteResult, makeupWindow, sanitizeOrders, sanitizeSetup } from '../shared/makeup'
import { dedupeKey, parseAlert, riskReward } from '../shared/parse'
import { type ParamsItem, paramsLine, sanitizeParamsItem } from '../shared/params'
import { LOGIN_RE, type AccountReport, type SwitchItem, sanitizeSwitchItem } from '../shared/switch'
import { type EffectiveSymbols, effectiveSymbols, formatSymbolList, localSymbolsFor, symbolAllowed } from '../shared/symbols'
import { type EffectiveTfs, effectiveTfs, formatTfList, localTfsFor, tfAllowed } from '../shared/tfs'
import { APP_VERSION, type ServerConfig } from './config'
import type { Updater } from './updater'
import { UPD_HOURS_DEFAULT, type VpsSettings, type VsUpdEff } from '../shared/vps-settings'
import { type PurgeSpec, type SignalRow, Store } from './db'
import { type LogControl, type LogRing, type Logger, nullLogger } from './log'
import { buildDiag, diagFileName } from './diag'
import { Mt4Port, type Probe as Mt4Probe, type Runner as Mt4Runner } from './mt4-port'
import { GwWatchdog } from './gw-watchdog'
import { LatencyBook } from './latency'
import { FailLimiter } from './ratelimit'
import { DEFAULT_RETENTION_DAYS, MAX_RETENTION_DAYS, lastRetention, purgeNow } from './retention'
import { GW_WAIT_MAX_MS, GwVersion } from './gw-wait'
import type { SetupController } from './setup'
import type { EaFlags } from './health'
import { TgService } from './telegram'
import { zaloHttp } from './zalo-routes'
import { ProfitReport, sanitizeDeals } from './profit-report'
import type { TunnelStatus } from './tunnel'
import type { IngestResult, WorkerItem } from './worker-sync'
import { ChartBars } from './chart/bars'
import { ChartService } from './chart/chart-service'
import { localTgResolver } from './telegram-routes'
import { TermHealth } from './term-health'

const MAX_BODY = 16 * 1024
const ONLINE_SEC = 20

const readBody = (req: IncomingMessage, max = MAX_BODY): Promise<string> =>
  new Promise((resolve, reject) => {
    let size = 0
    let tooBig = false
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      // Quá lớn: không giữ nữa nhưng vẫn đọc hết để trả được 413 (đóng socket giữa chừng làm client thấy lỗi mạng).
      if (size > max) tooBig = true
      else chunks.push(c)
    })
    req.on('end', () => (tooBig ? reject(new Error('body quá lớn')) : resolve(Buffer.concat(chunks).toString('utf8'))))
    req.on('error', reject)
  })

const SECURITY = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
}

const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY })
  res.end(JSON.stringify(body))
}

const bearer = (req: IncomingMessage): string => {
  const h = req.headers.authorization ?? ''
  return h.startsWith('Bearer ') ? h.slice(7) : ''
}

const isLoopback = (a: string | undefined): boolean => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'

/**
 * Yêu cầu có đến từ chính người đang ngồi trên VPS không (điều kiện để được dùng trang Cài đặt)?
 * Giao diện còn được lộ ra Internet qua Cloudflare Tunnel (chỉ xem), nên phải loại các yêu cầu đi qua tunnel:
 * tunnel nối vào từ loopback nhưng luôn gắn cf-connecting-ip / x-forwarded-for. Host phải là 127.0.0.1/localhost
 * (chống DNS rebinding) và Origin (nếu có) phải là chính trang này (chống trang web lạ trong trình duyệt gọi lén).
 */
export function isLocalAdmin(req: IncomingMessage): boolean {
  if (!isLoopback(req.socket.remoteAddress)) return false
  if (req.headers['cf-connecting-ip'] !== undefined || req.headers['x-forwarded-for'] !== undefined || req.headers['cf-ray'] !== undefined) return false
  const host = String(req.headers.host ?? '')
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)) return false
  const origin = req.headers.origin
  return origin === undefined || origin === `http://${host}`
}

/**
 * IP thật của bên gọi. Cloudflare Tunnel nối vào từ loopback và gắn cf-connecting-ip; chỉ tin header đó khi kết nối
 * đến từ loopback (kẻ ngoài không tự đặt được vì Cloudflare ghi đè, còn máy khác không vào được cổng loopback).
 */
export function clientIp(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress
  const cf = req.headers['cf-connecting-ip']
  if (isLoopback(peer) && typeof cf === 'string' && cf.length <= 64) return cf
  return peer ?? 'unknown'
}

/** Giao diện công khai: chỉ lộ 3 số cuối của số tài khoản MT5. */
const maskLogin = (l: string | null): string | null => (l && l.length > 3 ? `${'•'.repeat(l.length - 3)}${l.slice(-3)}` : l)
/** `tid` mặc định là `login@server`, nên che phần login. */
const maskTid = (t: string): string => t.replace(/^(\d+)@/, (_m, d: string) => `${maskLogin(d)}@`)

const MIMES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
}

export type AppDeps = {
  clock?: () => number
  /** Đồng hồ ms cho số đo độ trễ (mặc định Date.now; test thay được). */
  msClock?: () => number
  log?: Logger
  /** Địa chỉ Quick Tunnel hiện tại (hoặc null). */
  tunnelUrl?: () => string | null
  /** Tình trạng Quick Tunnel (trạng thái, địa chỉ, lần kiểm gần nhất) để giao diện luôn hiện đúng tunnel đang chạy. */
  tunnelStatus?: () => TunnelStatus | null
  /** Tình trạng đồng bộ với Worker, để hiện trên giao diện. */
  workerStatus?: () => { lastPollOk: number; lastError: string; pulled: number }
  /** Trang Cài đặt (đổi mã kết nối, tài khoản... ngay trên giao diện). Không có thì các đường /api/setup trả 404. */
  setup?: SetupController
  /** Lần đầu thấy một tài khoản MT: để báo ngay cho Worker (không đợi nhịp kéo kế tiếp). */
  onNewAccount?: (login: string) => void
  /** Worker vừa đẩy một lệnh bật/tắt đã được áp: xác nhận lại cho Worker ngay. */
  onSwitched?: () => void
  /** Worker vừa đẩy bộ input mới (đã áp), hoặc EA vừa báo đã áp rev mới: báo lại Worker ngay (trạng thái "đã áp"). */
  onParamsChanged?: () => void
  /** Chỉ để test: thay bộ gọi Telegram/Worker của phần Telegram. */
  telegramFetch?: typeof fetch
  /** Chỉ để test: thay bộ đổi SVG → PNG của ảnh tổng kết lợi nhuận. */
  renderPng?: (svg: string) => Promise<Uint8Array>
  /** Chỉ để test: thời gian chờ nến của EA cho ảnh chart (ms). */
  chartWaitMs?: number
  /** Nghỉ giữa các lần xin lại nến cho ảnh chart (ms), mặc định 3000 (test rút ngắn). */
  chartRetryGapMs?: number
  /** Vừa lưu một tín hiệu mới đọc được (vào lệnh/cập nhật, không trùng): đẩy sang Telegram song song với việc giao cho EA. */
  onSignal?: (id: number) => void
  /** 0.2.3: tín hiệu vừa lưu bị hủy vì trùng giá (kind = 'dup'): phần Telegram báo Worker bỏ các lượt giao của nó. */
  onDup?: (id: number) => void
  /** Tự cập nhật bộ cài (/api/update, chỉ từ chính VPS). Không có thì /api/update trả 404. */
  update?: Pick<Updater, 'http'> & Partial<Pick<Updater, 'settings' | 'saveSettings' | 'view'>>
  /**
   * Gói chẩn đoán (/api/diag, chỉ từ chính VPS): bộ nhớ log gần đây, công tắc log chi tiết và các phần "đang chạy" do main.ts nối
   * (đẩy Telegram, cập nhật, sức khỏe...). Không có thì /api/diag vẫn chạy với phần DB + cấu hình.
   */
  diag?: { ring?: LogRing; control?: LogControl; live?: Record<string, () => unknown> }
  /** Chỉ để test: chẩn đoán/tự sửa chuyển cổng 80 cho MT4 (mt4-port.ts) với lệnh Windows, lượt gọi thử và hệ điều hành giả. */
  mt4Port?: { runner?: Mt4Runner; probe?: Mt4Probe; platform?: string; sleep?: (ms: number) => Promise<void>; intervalMs?: number }
  /** Chỉ để test: Server canh Gateway (gw-watchdog.ts) với lệnh Windows, lượt gọi thử và hệ điều hành giả. */
  gwWatch?: { runner?: Mt4Runner; probe?: Mt4Probe; platform?: string; intervalMs?: number }
}

export type App = {
  server: Server
  store: Store
  /** Đưa một tín hiệu do Worker chuyển (đường push hoặc kéo bù) vào Server. */
  ingestFromWorker: (item: WorkerItem, via?: 'push' | 'pull') => IngestResult
  /** Áp các lệnh bật/tắt tài khoản MT do Worker gửi (kéo bù). Trả true nếu có thay đổi. */
  applySwitches: (items: SwitchItem[]) => boolean
  /** Danh sách tài khoản MT + công tắc đang áp dụng, để báo lên Worker. */
  accountReports: () => AccountReport[]
  /** Áp các bộ input EA do Worker gửi (kéo bù). Trả true nếu có thay đổi. */
  applyParams: (items: ParamsItem[]) => boolean
  /** Bot + nhóm Telegram (lưu, gán, kiểm tra, đồng bộ với Worker). */
  telegram: TgService
  /** Ảnh tổng kết lợi nhuận gửi Telegram. */
  profit: ProfitReport
  /** Phiên bản "có gì mới cho EA" mà Gateway chờ qua /api/gw/wait (EA hỏi nhanh). */
  gwVersion: GwVersion
  /** EA báo trong mỗi ping: Algo Trading bật/tắt, terminal còn kết nối sàn không (bộ theo dõi sức khỏe đọc, xem health.ts). */
  eaFlags: EaFlags
  /** Đo độ trễ từng chặng + lệch giờ với Worker (latency.ts). */
  latency: LatencyBook
  /** Ảnh chart vị thế kèm tin Entry (chart-capture): main.ts nối với đường đẩy Telegram và gọi chart.start(). */
  chart: ChartService
  /** Xin nến của EA qua Gateway cho ảnh chart. */
  chartBars: ChartBars
  /** Chẩn đoán + tự sửa chuyển cổng 80 cho MT4 (bản 0.2.3): main.ts gọi mt4Port.start() để bật nhịp tự kiểm. */
  mt4Port: Mt4Port
  /** 0.2.4: Server canh Gateway, tự bật lại tác vụ "Ocean Relay Gateway" khi nó dừng hẳn. main.ts gọi gwWatch.start(). */
  gwWatch: GwWatchdog
  /** 0.2.4: bảng tình trạng terminal, xóa terminal đã mất kết nối, tự gỡ terminal im lặng lâu (term-health.ts). main.ts gọi terms.start(). */
  terms: TermHealth
  close: () => void
}

type PingPosition = { ticket: number; symbol: string; side: string; volume: number | null; open: number | null; sl: number | null; tp: number | null; profit: number | null }

const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** JSON trong DB đọc hỏng (tệp DB hỏng một phần, ghi dở khi mất điện) thì trả giá trị mặc định thay vì làm hỏng cả /api/state. */
const parseJsonOr = <T>(j: string | null | undefined, fallback: T): T | unknown => {
  if (!j) return fallback
  try {
    return JSON.parse(j) as unknown
  } catch {
    return fallback
  }
}

/** Setup EA gửi lên -> JSON để lưu (undefined = ping này không gửi, giữ bản cũ). */
const sanitizeSetupJson = (v: unknown): string | undefined => {
  const s = sanitizeSetup(v)
  return s ? JSON.stringify(s) : undefined
}
const parseSetup = (j: string | null): Record<string, string> | null => {
  if (!j) return null
  try {
    return sanitizeSetup(JSON.parse(j))
  } catch {
    return null
  }
}

export function createApp(cfg: ServerConfig, deps: AppDeps = {}): App {
  const clock = deps.clock ?? (() => Math.floor(Date.now() / 1000))
  const log = deps.log ?? nullLogger
  const startedAt = clock()
  const store = new Store(cfg.dbFile)
  const fails = new FailLimiter(20, 300)
  /** Gateway báo về qua /api/gw/config: lúc báo, cổng đang nghe thật (0 = chưa nghe được) và lỗi nếu có. Chỉ để trang Cài đặt hiển thị. */
  const gwLink = { at: 0, port: 0, error: '' }
  const telegram = new TgService(store.db, { cfg, clock, log, fetchFn: deps.telegramFetch })
  // Ảnh tổng kết lợi nhuận gửi Telegram (tài khoản mốc, định kỳ / chạm mốc). main.ts gọi profit.start().
  const profit = new ProfitReport(store, telegram, { clock, log, fetchFn: deps.telegramFetch, render: deps.renderPng, symbolMap: () => cfg.symbolMap, syncKey: () => cfg.syncKey })
  // Cài đặt chung (tài khoản, ánh xạ symbol, khung giờ, số ngày tự xóa) đi cùng bản đồng bộ Telegram để trang Worker sửa được (bản 0.1.7).
  // Bản 0.1.8 (ui-parity): chu kỳ kiểm + tự cài của Updater và trạng thái cập nhật đi cùng phần cài đặt chung để Worker xem/sửa.
  const updShared = (): VpsSettings => {
    const st = deps.update?.settings?.()
    return st ? { updHours: st.checkHours, updAuto: st.autoInstall } : {}
  }
  const updEff = (): { upd?: VsUpdEff } => {
    if (!deps.update?.view) return {}
    try {
      const v = deps.update.view()
      return { upd: { current: v.current, latest: v.latest?.version ?? null, newer: v.newer, lastCheckAt: v.lastCheckAt, nextCheckAt: v.nextCheckAt, canInstall: v.canInstall, reason: v.cannotInstallReason, phase: String(v.phase) } }
    } catch {
      return {}
    }
  }
  if (deps.setup) {
    const setup = deps.setup
    telegram.vsHook = {
      read: () => ({ settings: { ...setup.sharedSettings(), ...updShared() }, eff: { accounts: [...cfg.accounts], symbolMap: cfg.symbolMap, tfs: gwTfs(), retentionDays: cfg.retentionDays, defaultRetentionDays: DEFAULT_RETENTION_DAYS, chartMain: cfg.chartMain, chartCheck: [...cfg.chartCheck], chartOff: [...cfg.chartOff], dedup: { ...cfg.dedup }, ...updEff() } }),
      // Hai khóa cập nhật (updHours, updAuto) đi về Updater; các khóa còn lại về settings.json như trước.
      write: (s) => {
        const rest: Record<string, unknown> = {}
        const upd: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(s)) {
          if (k === 'updHours') upd.checkHours = v === null ? UPD_HOURS_DEFAULT : v
          else if (k === 'updAuto') upd.autoInstall = v === null ? true : v
          else rest[k] = v
        }
        let ok = true
        if (Object.keys(rest).length > 0) ok = setup.applyRemote(rest) && ok
        if (Object.keys(upd).length > 0 && deps.update?.saveSettings) {
          const r = deps.update.saveSettings(upd)
          if (!r.ok) {
            log.warn(`cài đặt cập nhật từ Worker không hợp lệ: ${r.error}`)
            ok = false
          } else log.info(`đã nhận cài đặt cập nhật từ Worker: kiểm mỗi ${String(upd.checkHours ?? '-')} giờ, tự cài ${String(upd.autoInstall ?? '-')}`)
        }
        return ok
      },
    }
  }
  /** Báo Gateway (đang chờ /api/gw/wait) rằng câu trả lời /api/gw/ping có thể đã đổi: EA hỏi nhanh sẽ lấy ngay. */
  const gwVersion = new GwVersion()
  // Ảnh chart vị thế kèm tin Entry (chart-capture): xin nến của EA qua Gateway, dựng ảnh bằng Lightweight Charts, gửi sau tin chữ.
  const chartBars = new ChartBars({ db: store.db, clock, bump: () => gwVersion.bump() })
  const chart = new ChartService({
    db: store.db,
    log,
    bars: chartBars,
    routes: () => localTgResolver(() => telegram).routes(),
    format: () => telegram.format(),
    fetchFn: () => deps.telegramFetch ?? fetch,
    clock,
    render: deps.renderPng,
    syncKey: () => cfg.syncKey,
    waitMs: deps.chartWaitMs,
    retryGapMs: deps.chartRetryGapMs,
    source: () => ({ main: cfg.chartMain ?? '', check: [...(cfg.chartCheck ?? [])], off: [...(cfg.chartOff ?? [])] }),
    terminals: () => {
      const t = Math.floor(clock())
      return store.terminals().map((x) => {
        const c = termCaps.get(x.tid)
        return { tid: x.tid, login: x.login ?? '', server: x.server ?? '', ea_ver: x.ea_ver ?? '', platform: c?.platform ?? '', bars_cap: c?.bars ?? false, last_seen: x.last_seen, online: t - x.last_seen <= ONLINE_SEC }
      })
    },
    styleOf: (g) => telegram.chartStyleOf(g),
  })
  const eaFlags: EaFlags = new Map()
  /** 0.2.0: terminal nào trả được nến (Gateway `bars_cap`) và là MT4 hay MT5 (EA mới báo `cap=...,mt4|mt5`). */
  const termCaps = new Map<string, { bars: boolean; platform: 'MT4' | 'MT5' | '' }>()
  const msNow = deps.msClock ?? (() => Date.now())
  const latency = new LatencyBook(store.db, msNow, log)
  // 0.2.4: Server canh Gateway (gọi thử /v1/status mỗi 30 giây, tác vụ dừng hẳn thì tự Start-ScheduledTask). Cổng gọi thử: cổng Gateway
  // đang nghe thật (Gateway báo trong 30 giây gần đây), không thì cổng cấu hình.
  const gwWatch = new GwWatchdog({
    log,
    clock: () => Math.floor(clock()),
    startedAt,
    gwPort: () => (gwLink.at > 0 && Math.floor(clock()) - gwLink.at <= 30 && gwLink.port > 0 ? gwLink.port : cfg.gatewayPort),
    gwLink: () => gwLink,
    ...(deps.gwWatch ?? {}),
  })
  // Chuyển cổng 80 cho MT4 (mt4-port.ts): kiểm/sửa rule netsh + IP Helper bằng bộ lệnh cố định, nút trên trang Cài đặt và nhịp tự sửa.
  const mt4Port = new Mt4Port({
    gwWatch: () => gwWatch.view(),
    meta: store,
    log,
    clock: () => Math.floor(clock()),
    gwPort: () => cfg.gatewayPort,
    gwLink: () => gwLink,
    mt4Terminals: () => {
      const t = Math.floor(clock())
      return store
        .terminals()
        .filter((x) => termCaps.get(x.tid)?.platform === 'MT4')
        .map((x) => ({ tid: maskTid(x.tid), online: t - x.last_seen <= ONLINE_SEC, lastSeenAgoSec: Math.max(0, t - x.last_seen) }))
    },
    ...(deps.mt4Port ?? {}),
  })
  // 0.2.4 (terminal-health): bảng tình trạng từng terminal + nút Xóa terminal đã mất kết nối (bản cài và trang Worker) + tự xử lý việc hay gặp.
  const terms = new TermHealth({
    store,
    log,
    clock: () => Math.floor(clock()),
    caps: () => termCaps,
    flags: eaFlags,
    gwLink: () => gwLink,
    mt4: () => {
      const v = mt4Port.view()
      if (!v.windows) return null
      return {
        inUse: v.mt4InUse, autoFix: v.autoFix, autoPaused: v.autoPaused,
        quick: v.lastQuick ? { ok: v.lastQuick.ok, agoSec: v.lastQuick.agoSec, error: v.lastQuick.error } : null,
        lastFix: v.lastFix ? { agoSec: v.lastFix.agoSec, fixed: v.lastFix.fixed, source: v.lastFix.source } : null,
        verdict: v.last ? { ok: v.last.verdict.ok, code: v.last.verdict.code, title: v.last.verdict.title, agoSec: v.last.agoSec } : null,
      }
    },
    mt4Nudge: () => mt4Port.tick(),
    // Bộ canh Gateway (gateway-crash): bảng hiện số lần đã tự bật lại Gateway.
    gwWatch: () => {
      const w = gwWatch.view()
      return w.active ? { starts: w.starts, lastStartAgoSec: w.lastStart?.agoSec ?? null, lastStartOk: w.lastStart?.ok ?? null, downSec: w.downSec, run: w.gateway?.run ?? null, lastExit: w.gateway?.lastExit ?? null } : null
    },
    syncKey: () => cfg.syncKey,
    onRemoved: () => deps.onParamsChanged?.(),
    onDeleted: (tid) => {
      termCaps.delete(tid)
      eaFlags.delete(tid)
    },
  })

  /** Một đường duy nhất để một body alert thành một dòng tín hiệu, dù đến từ webhook trực tiếp hay từ Worker. */
  const ingest = (raw: string, now: number, ext?: { wid: number; receivedAt: number; via?: 'push' | 'pull'; wt?: number | null }) => {
    const parsed = parseAlert(raw)
    const key = parsed.kind === 'unknown' ? null : dedupeKey(parsed)
    const r = store.insertSignal(parsed, raw, key, now, cfg.dedupeSec, ext ? { wid: ext.wid, receivedAt: ext.receivedAt } : undefined, cfg.dedup)
    if (!('duplicateOf' in r)) {
      try {
        latency.received(r.id, ext ? (ext.via ?? 'pull') : 'hook', ext?.wid ?? null, ext?.wt ?? null)
      } catch (e) {
        log.warn(`độ trễ: ${String(e).slice(0, 120)}`)
      }
    }
    const via = ext ? `worker wid=${ext.wid}` : 'webhook'
    if ('duplicateOf' in r) log.info(`${via}: trùng tín hiệu #${r.duplicateOf}`)
    else if (r.dupOf !== undefined && parsed.kind !== 'unknown') {
      // Lọc trùng giá (0.2.3): đã lưu để xem lại nhưng hủy (không EA, không Telegram/Zalo, không ảnh chart). Báo phần Telegram để Worker
      // (đường dự phòng) cũng không gửi tin này.
      log.info(`${via}: hủy ${parsed.kind} #${r.id} ${parsed.symbol} ${parsed.tf}: trùng giá với tín hiệu #${r.dupOf}`)
      try {
        deps.onDup?.(r.id)
      } catch (e) {
        log.error(`telegram: ${String(e).slice(0, 160)}`)
      }
    } else if (parsed.kind === 'unknown') log.warn(`${via}: không đọc được body (${parsed.reason}) -> lưu #${r.id}`)
    else log.info(`${via}: nhận ${parsed.kind} #${r.id} ${parsed.symbol} ${parsed.tf}`)
    if (!('duplicateOf' in r) && r.dupOf === undefined && parsed.kind !== 'unknown') {
      gwVersion.bump()
      try {
        deps.onSignal?.(r.id)
      } catch (e) {
        log.error(`telegram: ${String(e).slice(0, 160)}`)
      }
      // Ảnh chart: bắt đầu xin nến ngay khi Entry về (không chờ gì, không chặn EA/Telegram).
      if (parsed.kind === 'entry') {
        try {
          chart.prefetch(r.id)
        } catch (e) {
          log.warn(`ảnh chart: ${String(e).slice(0, 160)}`)
        }
      }
    }
    return { r, parsed }
  }

  const ingestFromWorker = (item: WorkerItem, via: 'push' | 'pull' = 'pull'): IngestResult => {
    const now = clock()
    // Tuổi do Worker tính (giờ của Worker) nên không phụ thuộc đồng hồ VPS lệch hay không.
    const { r } = ingest(item.raw, now, { wid: item.wid, receivedAt: Math.max(0, now - Math.floor(item.age)), via, wt: item.wt ?? null })
    return 'duplicateOf' in r ? 'dup' : 'new'
  }

  const applySwitches = (items: SwitchItem[]): boolean => {
    const now = clock()
    let changed = false
    for (const it of items) {
      if (cfg.accounts.length > 0 && !cfg.accounts.includes(it.login)) continue
      if (store.applySwitch(it, now)) {
        changed = true
        gwVersion.bump()
        log.info(`công tắc từ xa: tài khoản ${it.login} -> ${it.enabled ? 'BẬT' : 'TẮT'} (rev ${it.rev})`)
      }
    }
    return changed
  }
  const accountReports = (): AccountReport[] => store.accountReports(cfg.accounts, (l) => localSymbolsFor(cfg.symbolFilter, l), (l) => localTfsFor(cfg.tfFilter, l))
  /** Bộ lọc symbol đang có hiệu lực cho một tài khoản: Worker đặt thì Worker thắng, không thì bản cài (dòng riêng, rồi dòng *), không thì ALL. */
  const symbolsFor = (login: string | null | undefined): EffectiveSymbols => effectiveSymbols(store.remoteSymbols(login), localSymbolsFor(cfg.symbolFilter, login))
  /** 0.2.3: bộ lọc khung thời gian đang có hiệu lực cho một tài khoản, cùng thứ tự ưu tiên với lọc symbol (Worker > bản cài > ALL). */
  const tfsFor = (login: string | null | undefined): EffectiveTfs => effectiveTfs(store.remoteTfs(login), localTfsFor(cfg.tfFilter, login))
  /**
   * Khung giờ chung gửi xuống Gateway. Chưa đặt (null) = [] = mọi khung (0.2.3): trước đây null làm Gateway rơi về OCEAN_TFS trong
   * gateway.env (bộ cài ghi sẵn M3,M5,M15,H1), nên tín hiệu M1/M30/H4... bị bỏ dù người dùng không chọn lọc gì.
   */
  const gwTfs = (): string[] => cfg.tfs ?? []

  const applyParams = (items: ParamsItem[]): boolean => {
    const now = clock()
    let changed = false
    for (const it of items) {
      if (cfg.accounts.length > 0 && !cfg.accounts.includes(it.login)) continue
      if (store.applyParams(it, now)) {
        changed = true
        gwVersion.bump()
        log.info(`input EA từ xa: tài khoản ${it.login} nhận ${Object.keys(it.values).length} giá trị ghi đè (rev ${it.rev})`)
      }
    }
    return changed
  }

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const p = url.pathname
    const now = clock()
    const ip = clientIp(req)

    /** Sai khóa: ghi nhận để chặn dò khóa. */
    const reject = (code: number, error: string, what: string) => {
      fails.fail(ip, now)
      log.warn(`${what}: ${error} từ ${ip}`)
      return json(res, code, { error })
    }
    const throttled = (): boolean => fails.blocked(ip, now)

    // 1) Webhook gọi thẳng vào Server (khi không dùng Worker). Lưu body gốc, trả lời nhanh: TradingView chỉ chờ ~3 giây, không gửi lại.
    if (p === '/webhook' && req.method === 'POST') {
      if (!cfg.webhookKey) return json(res, 503, { error: 'webhook_disabled' })
      if (throttled()) return json(res, 429, { error: 'too_many_attempts' })
      if (!(await sameSecret(url.searchParams.get('key') ?? '', cfg.webhookKey))) return reject(401, 'bad_key', 'webhook')
      let raw: string
      try {
        raw = await readBody(req)
      } catch {
        return json(res, 413, { error: 'too_large' })
      }
      const { r, parsed } = ingest(raw, now)
      if ('duplicateOf' in r) return json(res, 200, { ok: true, duplicate: true, id: r.duplicateOf })
      if (r.dupOf !== undefined) return json(res, 200, { ok: true, id: r.id, kind: 'dup', dup_of: r.dupOf })
      return json(res, 200, { ok: true, id: r.id, kind: parsed.kind })
    }

    // 2) Worker đẩy tín hiệu về: thân JSON {wid, age, raw}, ký HMAC(SYNC_KEY, "ts.body").
    if (p === '/api/ingest' && req.method === 'POST') {
      if (!cfg.syncKey) return json(res, 503, { error: 'worker_disabled' })
      if (throttled()) return json(res, 429, { error: 'too_many_attempts' })
      let body: string
      try {
        body = await readBody(req, MAX_BODY + 1024)
      } catch {
        return json(res, 413, { error: 'too_large' })
      }
      const ts = Number(req.headers['x-ocean-ts'])
      const sig = String(req.headers['x-ocean-sig'] ?? '')
      if (!Number.isInteger(ts) || Math.abs(now - ts) > SKEW_SEC) return reject(401, 'bad_time', 'ingest')
      if (!safeEqual(sig, await signBody(cfg.syncKey, ts, body))) return reject(401, 'bad_sig', 'ingest')
      let b: Partial<WorkerItem>
      try {
        b = JSON.parse(body) as Partial<WorkerItem>
      } catch {
        return json(res, 400, { error: 'bad_json' })
      }
      if (!Number.isInteger(b.wid) || (b.wid as number) <= 0 || typeof b.raw !== 'string' || b.raw.length > MAX_BODY) return json(res, 400, { error: 'bad_item' })
      const age = typeof b.age === 'number' && Number.isFinite(b.age) ? Math.max(0, b.age) : 0
      const wt = typeof b.wt === 'number' && Number.isFinite(b.wt) && b.wt > 0 ? b.wt : null
      const r = ingestFromWorker({ wid: b.wid as number, age, raw: b.raw, wt }, 'push')
      // now_ms: Worker ước lượng lệch giờ (không tốn request nào thêm). lat: số đo EA của các tín hiệu trước, Worker lưu để hiện trên trang quản lý.
      let lat: unknown[] = []
      try {
        lat = latency.takeReport()
      } catch (e) {
        log.warn(`độ trễ: ${String(e).slice(0, 120)}`)
      }
      return json(res, 200, { ok: true, duplicate: r === 'dup', now_ms: msNow(), ...(lat.length > 0 ? { lat } : {}) })
    }

    // 2b) Worker đo độ trễ: cùng chữ ký như /api/ingest nhưng KHÔNG tạo tín hiệu. Trả giờ Server để Worker biết VPS có lệch giờ (bad_time) không.
    if (p === '/api/ping' && req.method === 'POST') {
      if (!cfg.syncKey) return json(res, 503, { error: 'worker_disabled' })
      if (throttled()) return json(res, 429, { error: 'too_many_attempts' })
      let body: string
      try {
        body = await readBody(req, 1024)
      } catch {
        return json(res, 413, { error: 'too_large' })
      }
      const ts = Number(req.headers['x-ocean-ts'])
      const sig = String(req.headers['x-ocean-sig'] ?? '')
      if (!Number.isInteger(ts) || Math.abs(now - ts) > SKEW_SEC) return reject(401, 'bad_time', 'ping')
      if (!safeEqual(sig, await signBody(cfg.syncKey, ts, body))) return reject(401, 'bad_sig', 'ping')
      return json(res, 200, { ok: true, now, now_ms: msNow(), skew: now - ts })
    }

    // 2c) Worker bật/tắt một tài khoản MT: cùng chữ ký như /api/ingest, thân JSON {login, enabled, rev, at}.
    // Tắt = ngừng giao tín hiệu cho tài khoản đó; lệnh đang mở vẫn do EA tự quản lý.
    if (p === '/api/switch' && req.method === 'POST') {
      if (!cfg.syncKey) return json(res, 503, { error: 'worker_disabled' })
      if (throttled()) return json(res, 429, { error: 'too_many_attempts' })
      let body: string
      try {
        body = await readBody(req, 2048)
      } catch {
        return json(res, 413, { error: 'too_large' })
      }
      const ts = Number(req.headers['x-ocean-ts'])
      const sig = String(req.headers['x-ocean-sig'] ?? '')
      if (!Number.isInteger(ts) || Math.abs(now - ts) > SKEW_SEC) return reject(401, 'bad_time', 'switch')
      if (!safeEqual(sig, await signBody(cfg.syncKey, ts, body))) return reject(401, 'bad_sig', 'switch')
      let item: SwitchItem | null
      try {
        item = sanitizeSwitchItem(JSON.parse(body))
      } catch {
        return json(res, 400, { error: 'bad_json' })
      }
      if (!item) return json(res, 400, { error: 'bad_item' })
      if (cfg.accounts.length > 0 && !cfg.accounts.includes(item.login)) return json(res, 403, { error: 'account_not_allowed' })
      const changed = applySwitches([item])
      if (changed) deps.onSwitched?.()
      return json(res, 200, { ok: true, changed, rev: store.getSwitch(item.login)?.rev ?? 0 })
    }

    // 2d) Worker đẩy bộ input EA của một tài khoản MT: cùng chữ ký như /api/switch, thân JSON {login, rev, at, values}.
    // Server chỉ lưu; EA nhận ở nhịp ping kế tiếp (qua Gateway) và báo lại rev đã áp.
    if (p === '/api/params' && req.method === 'POST') {
      if (!cfg.syncKey) return json(res, 503, { error: 'worker_disabled' })
      if (throttled()) return json(res, 429, { error: 'too_many_attempts' })
      let body: string
      try {
        body = await readBody(req, 8192)
      } catch {
        return json(res, 413, { error: 'too_large' })
      }
      const ts = Number(req.headers['x-ocean-ts'])
      const sig = String(req.headers['x-ocean-sig'] ?? '')
      if (!Number.isInteger(ts) || Math.abs(now - ts) > SKEW_SEC) return reject(401, 'bad_time', 'params')
      if (!safeEqual(sig, await signBody(cfg.syncKey, ts, body))) return reject(401, 'bad_sig', 'params')
      let item: ParamsItem | null
      try {
        item = sanitizeParamsItem(JSON.parse(body))
      } catch {
        return json(res, 400, { error: 'bad_json' })
      }
      if (!item) return json(res, 400, { error: 'bad_item' })
      if (cfg.accounts.length > 0 && !cfg.accounts.includes(item.login)) return json(res, 403, { error: 'account_not_allowed' })
      const changed = applyParams([item])
      if (changed) deps.onParamsChanged?.()
      return json(res, 200, { ok: true, changed, rev: store.getParams(item.login)?.rev ?? 0 })
    }

    // 3) Gateway (EA): ping + nhận tín hiệu. Khóa EA để biết đúng là EA của mình; tín hiệu giao xuống có chữ ký.
    if (p === '/api/gw/ping' && req.method === 'POST') {
      if (throttled()) return json(res, 429, { error: 'too_many_attempts' })
      if (!(await sameSecret(bearer(req), cfg.eaKey))) return reject(401, 'bad_key', 'gateway')
      let b: Record<string, unknown>
      try {
        // 512 KB: ping đầy đủ có thể kèm tới 1000 nến (`bars`, ảnh chart) cùng vị thế và lệnh đã đóng.
        b = JSON.parse(await readBody(req, 512 * 1024)) as Record<string, unknown>
      } catch {
        return json(res, 400, { error: 'bad_json' })
      }
      const tid = String(b.tid ?? '')
      if (!/^[A-Za-z0-9._:@-]{1,64}$/.test(tid)) return json(res, 400, { error: 'bad_tid' })
      // Mỗi Server chỉ phục vụ các tài khoản MT5 đã khai (OCEAN_ACCOUNTS): tài khoản lạ không nhận tín hiệu dù trùng khóa EA.
      if (cfg.accounts.length > 0 && !cfg.accounts.includes(String(b.login ?? '').trim())) {
        log.warn(`gateway: tài khoản ${String(b.login ?? '?').slice(0, 12)} không nằm trong danh sách tài khoản của Server (thêm ở trang Cài đặt)`)
        return json(res, 403, { error: 'account_not_allowed' })
      }
      const num = (v: unknown) => numOrNull(v) ?? undefined
      const str = (v: unknown, n: number) => (v === undefined ? undefined : String(v).slice(0, n))
      const positions: PingPosition[] = Array.isArray(b.positions)
        ? (b.positions.slice(0, 200) as Record<string, unknown>[])
            .filter((x) => x && typeof x === 'object')
            .map((x) => ({
              ticket: Number.isInteger(x.ticket) ? (x.ticket as number) : 0,
              symbol: String(x.symbol ?? '').slice(0, 32),
              side: x.side === 'sell' ? 'sell' : 'buy',
              volume: numOrNull(x.volume),
              open: numOrNull(x.open),
              sl: numOrNull(x.sl),
              tp: numOrNull(x.tp),
              profit: numOrNull(x.profit),
            }))
        : []
      const loginStr = str(b.login, 32)
      const newAccount = loginStr !== undefined && LOGIN_RE.test(loginStr) && !store.hasLogin(loginStr)
      // Input EA người dùng đổi trực tiếp trên EA: so sánh phần Worker nhìn thấy (setupOf đã lọc theo REMOTE_PARAMS) trước và sau khi lưu.
      const setupJson = sanitizeSetupJson(b.setup)
      const setupBefore = setupJson !== undefined && loginStr !== undefined && LOGIN_RE.test(loginStr) && !newAccount ? JSON.stringify(store.setupOf(loginStr)) : null
      const t = store.upsertTerminal({
        tid,
        now,
        login: loginStr,
        server: str(b.server, 64),
        balance: num(b.balance),
        equity: num(b.equity),
        margin: num(b.margin),
        free_margin: num(b.free_margin),
        ea_ver: str(b.ea_ver, 16),
        positions: Array.isArray(b.positions) ? JSON.stringify(positions) : undefined,
        // Cấu hình (input) và lệnh chờ của EA: EA đời cũ không gửi thì giữ nguyên giá trị đã lưu (COALESCE).
        setup: setupJson,
        orders: Array.isArray(b.orders) ? JSON.stringify(sanitizeOrders(b.orders)) : undefined,
        currency: typeof b.currency === 'string' && /^[A-Za-z]{2,8}$/.test(b.currency) ? b.currency : undefined,
      })
      // Lệnh đã đóng (EA MT5 0.9.0 / MT4 0.8.0): lưu cho ảnh tổng kết lợi nhuận. Lỗi ở đây không được làm hỏng nhịp ping.
      if (Array.isArray(b.deals) && t.login && LOGIN_RE.test(t.login)) {
        try {
          store.upsertDeals(t.login, sanitizeDeals(b.deals), now)
        } catch (e) {
          log.warn(`deals: lưu lệnh đã đóng lỗi: ${String((e as Error)?.message ?? e).slice(0, 120)}`)
        }
      }
      if (typeof b.bars_cap === 'boolean') {
        const caps = Array.isArray(b.ea_caps) ? (b.ea_caps as unknown[]).map(String) : []
        termCaps.set(tid, { bars: b.bars_cap, platform: caps.includes('mt4') ? 'MT4' : caps.includes('mt5') ? 'MT5' : (termCaps.get(tid)?.platform ?? '') })
        if (termCaps.size > 500) termCaps.delete(termCaps.keys().next().value as string)
      }
      // Cảnh báo sức khỏe: EA đời mới báo Algo Trading và kết nối sàn (Gateway chuyển `algo`/`conn`); EA cũ không báo thì không có cờ.
      if (typeof b.algo === 'boolean' || typeof b.conn === 'boolean') {
        eaFlags.set(tid, { algo: typeof b.algo === 'boolean' ? b.algo : undefined, conn: typeof b.conn === 'boolean' ? b.conn : undefined, at: now })
        if (eaFlags.size > 500) eaFlags.delete(eaFlags.keys().next().value as string)
      }
      if (Array.isArray(b.acks)) {
        for (const a of b.acks.slice(0, 50) as { id?: unknown; result?: unknown }[]) {
          if (typeof a.id === 'number' && Number.isInteger(a.id)) {
            const result = String(a.result ?? 'ok')
            store.ack(tid, a.id, result, now)
            try {
              latency.acked(tid, a.id, result)
            } catch {
              /* số đo không được làm hỏng nhịp ping */
            }
          }
        }
      }
      // Nến EA gửi cho ảnh chart (EA MT5 0.10.0 / MT4 0.9.0). Lỗi ở đây không được làm hỏng nhịp ping.
      if (b.bars !== undefined) {
        try {
          chartBars.accept(tid, b.bars, loginStr)
        } catch (e) {
          log.warn(`ảnh chart: nến lỗi: ${String((e as Error)?.message ?? e).slice(0, 120)}`)
        }
      }
      if (newAccount && loginStr) deps.onNewAccount?.(loginStr)
      // EA đổi input tại chỗ: báo Worker ngay (notifyAccounts gộp 1 giây, reportAccounts bỏ qua nếu nội dung không đổi) thay vì đợi nhịp kéo bù tới 300 giây.
      else if (setupBefore !== null && loginStr !== undefined && JSON.stringify(store.setupOf(loginStr)) !== setupBefore) deps.onParamsChanged?.()
      // Input EA từ xa: EA báo `prev` = rev bộ ghi đè nó đang áp (0 = chưa áp gì / vừa khởi động lại). Server giao bộ ghi đè khi rev của Server
      // MỚI hơn `prev`, nên EA khởi động lại tự nhận lại, và EA đã áp rồi thì không nhận lặp.
      const prev = Number.isInteger(b.prev) && (b.prev as number) >= 0 && (b.prev as number) <= 2_000_000_000 ? (b.prev as number) : 0
      if (b.prev !== undefined && store.setEaRev(t.login, prev, now)) deps.onParamsChanged?.()
      // Công tắc từ xa (Worker): tài khoản TẮT thì không nhận tín hiệu nào; BẬT lại thì chỉ nhận tín hiệu đến từ lúc bật (không bắn bù
      // các tín hiệu đến trong lúc tắt). Tín hiệu bị chặn được ghi kết quả `remote_off` để không bao giờ giao lại (kể cả bù lệnh).
      const sw = store.getSwitch(t.login)
      const off = sw !== undefined && sw.enabled === 0
      const since = sw !== undefined && sw.enabled === 1 ? sw.since : 0
      let rows = store.pending(tid, t.cursor, now - cfg.maxAgeSec, 10)
      if (off || since > 0) {
        const keep: SignalRow[] = []
        for (const r of rows) {
          if (off || r.received_at < since) store.ack(tid, r.id, 'remote_off', now)
          else keep.push(r)
        }
        rows = keep
      }
      // Lọc symbol theo tài khoản (Worker hoặc bản cài): symbol không nằm trong danh sách thì ghi `skipped_symbol` (hiện trên giao diện,
      // không bao giờ giao lại, kể cả bù lệnh) thay vì lặng lẽ biến mất. Khớp symbol gốc TradingView hoặc tên sau ánh xạ symbol.
      const symf = symbolsFor(t.login)
      const symOk = (r: SignalRow): boolean => {
        if (symbolAllowed(symf.list, r.symbol, cfg.symbolMap)) return true
        store.ack(tid, r.id, 'skipped_symbol', now)
        log.info(`lọc symbol: bỏ #${r.id} ${r.symbol ?? '?'} cho ${tid} (chỉ nhận ${formatSymbolList(symf.list)}, theo ${symf.source === 'worker' ? 'Worker' : 'bản cài'})`)
        return false
      }
      if (symf.list.length > 0) rows = rows.filter(symOk)
      // 0.2.3: lọc khung thời gian theo tài khoản (Worker hoặc bản cài): tài khoản chỉ nhận M3 thì tín hiệu M15/H1... ghi `skipped_tf`
      // (cùng mã Gateway dùng cho ô khung chung), không bao giờ giao lại kể cả bù lệnh. Áp cho cả tín hiệu vào lệnh lẫn cập nhật.
      const tff = tfsFor(t.login)
      const tfOk = (r: SignalRow): boolean => {
        if (tfAllowed(tff.list, r.tf)) return true
        store.ack(tid, r.id, 'skipped_tf', now)
        log.info(`lọc khung: bỏ #${r.id} ${r.symbol ?? '?'} ${r.tf ?? '?'} cho ${tid} (chỉ nhận ${formatTfList(tff.list)}, theo ${tff.source === 'worker' ? 'Worker' : 'bản cài'})`)
        return false
      }
      if (tff.list.length > 0) rows = rows.filter(tfOk)
      // Bù lệnh: EA bật bù (khai trong setup) thì giao lại tín hiệu còn dở, kể cả đã quá hạn bình thường, trong cửa sổ N giây của EA.
      const mk = off ? 0 : makeupWindow(parseSetup(t.setup))
      if (mk > 0 && rows.length < 10) {
        const extra = store.makeupCandidates(tid, t.cursor, now, {
          makeupSec: mk, maxAgeSec: cfg.maxAgeSec, resendSec: MAKEUP_RESEND_SEC, isIncomplete: isIncompleteResult, limit: 10 - rows.length,
        }).filter((x) => x.received_at >= since && (symf.list.length === 0 || symOk(x)) && (tff.list.length === 0 || tfOk(x)))
        if (extra.length > 0) log.info(`bù lệnh: giao lại ${extra.length} tín hiệu còn dở cho ${tid} (#${extra.map((x) => x.id).join(', #')})`)
        rows.push(...extra)
      }
      try {
        latency.picked(tid, rows.map((r) => r.id))
      } catch {
        /* số đo không được làm hỏng nhịp ping */
      }
      const signals = await Promise.all(
        rows.map(async (s) => {
          const wire: WireSignal = {
            id: s.id, kind: s.kind, side: s.side, symbol: s.symbol, tf: s.tf,
            entry: s.entry, sl: s.sl, tp1: s.tp1, tp2: s.tp2, tp3: s.tp3, tp: s.tp, status: s.status,
          }
          return { ...wire, received_at: s.received_at, sig: await signSignal(cfg.eaKey, tid, wire) }
        }),
      )
      // Kèm cấu hình người dùng đặt trên trang Cài đặt: Gateway áp dụng ngay, không phải sửa gateway.env hay chạy lại.
      // `remote: false` = tài khoản đang bị TẮT từ xa: Gateway báo cho EA (EA mới hiện lên biểu đồ; EA cũ bỏ qua).
      const pr = store.getParams(t.login)
      // `params` chỉ có khi EA mới báo `prev` (EA đời cũ không báo thì không gửi) và Server có bộ ghi đè mới hơn.
      const params = pr !== undefined && b.prev !== undefined && pr.rev > prev ? paramsLine(pr.rev, store.paramValues(t.login)) : undefined
      // Xin nến cho ảnh chart: Gateway chỉ chuyển dòng `C|` cho EA đã báo hỗ trợ (cap=bars).
      // 0.2.1: terminal bị tắt "Lấy nến" (cfg.chartOff) không nhận yêu cầu nến.
      const barsReq = off || (!!t.login && cfg.chartOff.includes(t.login)) ? [] : chartBars.forTerminal(tid)
      return json(res, 200, { now, signals, remote: !off, ...(params ? { params } : {}), ...(barsReq.length > 0 ? { bars_req: barsReq } : {}), config: { tfs: gwTfs(), symbolMap: cfg.symbolMap } })
    }

    // 3a) Gateway chờ "có gì mới cho EA không" (long-poll): trả ngay nếu phiên bản khác `v` Gateway đang biết, không thì giữ
    // tối đa `ms` (<= 25 giây) và trả khi có tín hiệu mới / công tắc / input từ xa. Không đụng SQLite. Gateway đời cũ không gọi.
    if (p === '/api/gw/wait' && req.method === 'POST') {
      if (throttled()) return json(res, 429, { error: 'too_many_attempts' })
      if (!(await sameSecret(bearer(req), cfg.eaKey))) return reject(401, 'bad_key', 'gateway')
      let b: Record<string, unknown>
      try {
        b = JSON.parse(await readBody(req, 1024)) as Record<string, unknown>
      } catch {
        return json(res, 400, { error: 'bad_json' })
      }
      const seen = typeof b.v === 'string' ? b.v.slice(0, 40) : ''
      const ms = typeof b.ms === 'number' && Number.isFinite(b.ms) ? Math.max(0, Math.min(GW_WAIT_MAX_MS, Math.floor(b.ms))) : 0
      const w = gwVersion.wait(seen, ms)
      // Gateway bỏ chờ (timeout phía nó, tắt, đổi cổng): thả waiter ngay để không giữ mồ côi.
      res.on('close', w.cancel)
      const v = await w.promise
      if (res.destroyed || res.writableEnded) return
      return json(res, 200, { v })
    }

    // 3b) Gateway hỏi cấu hình (cổng Gateway, khung giờ, ánh xạ symbol) và báo cổng đang nghe thật + lỗi. Nhờ vậy đổi cổng trên
    // trang Cài đặt có hiệu lực trong vài giây và trang Cài đặt hiện được "Gateway chưa mở được cổng X" thay vì im lặng.
    if (p === '/api/gw/config' && req.method === 'POST') {
      if (throttled()) return json(res, 429, { error: 'too_many_attempts' })
      if (!(await sameSecret(bearer(req), cfg.eaKey))) return reject(401, 'bad_key', 'gateway')
      let b: Record<string, unknown>
      try {
        b = JSON.parse(await readBody(req, 4 * 1024)) as Record<string, unknown>
      } catch {
        return json(res, 400, { error: 'bad_json' })
      }
      gwLink.at = now
      gwLink.port = typeof b.port === 'number' && Number.isInteger(b.port) && b.port >= 0 && b.port <= 65535 ? b.port : 0
      gwLink.error = typeof b.error === 'string' ? b.error.slice(0, 200) : ''
      // gatewayPort null = chưa đặt rõ: Gateway dùng cổng trong gateway.env của nó.
      return json(res, 200, { now, config: { tfs: gwTfs(), symbolMap: cfg.symbolMap, gatewayPort: cfg.gatewayPortSet ? cfg.gatewayPort : null } })
    }

    // 4) Công khai, chỉ đọc: giao diện xem tín hiệu và terminal (không đăng nhập).
    if (p === '/api/state' && req.method === 'GET') {
      const signals = store.recentSignals(50)
      const del = store.deliveriesFor(signals.map((s) => s.id))
      const hops = latency.view(signals.map((s) => s.id))
      const latSum = latency.summary()
      const termLat = new Map(latSum.terms.map((x) => [x.tid, x]))
      // Thứ tự cố định (xem store.terminals); key = khóa ổn định để giao diện giữ thẻ, trạng thái mở/gọn và vị trí cuộn.
      // 0.2.4: trạng thái ngắn của từng terminal (Đang chạy tốt / Cần xem / Có lỗi / Mất kết nối) cho thẻ ở trang chính. Chỉ chữ chung, không
      // có số tài khoản; chi tiết + nút Xóa ở trang Cài đặt (chỉ từ chính VPS) và trang Worker.
      const health = new Map(
        (() => {
          try {
            return terms.board().rows.map((r) => [r.key, { state: r.state, text: r.title, drops: r.drops24h }] as const)
          } catch {
            return []
          }
        })(),
      )
      const terminals = store.terminals().map((t) => ({
        health: health.get(`t${t.rid}`) ?? null,
        // Độ trễ 24 giờ của riêng terminal này (trung vị/p95, ms): Server giao → EA nhận, và → EA báo vào lệnh.
        lat: (() => {
          const x = termLat.get(t.tid)
          return x ? { n: x.n, ea: x.ea, fill: x.fill } : null
        })(),
        key: `t${t.rid}`,
        tid: maskTid(t.tid),
        login: maskLogin(t.login), server: t.server, balance: t.balance, equity: t.equity,
        margin: t.margin, free_margin: t.free_margin, ea_ver: t.ea_ver, last_seen: t.last_seen,
        positions: parseJsonOr(t.positions, []),
        // Setup của EA (input) và lệnh chờ; setup null = EA đời cũ chưa báo.
        setup: parseSetup(t.setup),
        orders: parseJsonOr(t.orders, []),
        online: now - t.last_seen <= ONLINE_SEC,
        // false = tài khoản đang bị TẮT từ xa (Worker): không nhận tín hiệu mới.
        remote: store.getSwitch(t.login)?.enabled !== 0,
        // Input ghi đè từ xa: rev Server giữ, EA đã áp chưa, và các khóa đang bị ghi đè (UI hiện "input này đang do Worker đặt").
        remote_params: (() => {
          const pr = store.getParams(t.login)
          if (!pr || pr.rev === 0) return null
          return { rev: pr.rev, applied: pr.ea_rev >= pr.rev, keys: Object.keys(store.paramValues(t.login)) }
        })(),
        // Lọc symbol đang có hiệu lực cho tài khoản này: list [] = ALL; source 'worker' | 'vps' | 'all'.
        symbols: symbolsFor(t.login),
        // 0.2.3: lọc khung đang có hiệu lực cho tài khoản này: list [] = ALL; source 'worker' | 'vps' | 'all'.
        tfs: tfsFor(t.login),
      }))
      const view = (s: SignalRow) => ({
        id: s.id, received_at: s.received_at, kind: s.kind, side: s.side, symbol: s.symbol, tf: s.tf,
        entry: s.entry, sl: s.sl, tp1: s.tp1, tp2: s.tp2, tp3: s.tp3, tp: s.tp, status: s.status,
        src: s.src,
        raw: s.kind === 'unknown' ? s.raw : undefined,
        note: s.note,
        expired: now - s.received_at > cfg.maxAgeSec,
        rr:
          s.kind === 'entry' && s.entry !== null && s.sl !== null && s.tp3 !== null
            ? riskReward({ kind: 'entry', indicator: '', side: 'buy', symbol: '', tf: '', entry: s.entry, sl: s.sl, tp1: 0, tp2: 0, tp3: s.tp3 })
            : null,
        deliveries: del
          .filter((d) => d.signal_id === s.id)
          .map((d) => ({ tid: maskTid(d.tid), result: d.result, at: d.at })),
        // Độ trễ từng chặng (ms): Worker → VPS (≈, đã trừ lệch giờ), VPS → EA nhận, VPS → EA báo vào lệnh.
        lat: hops.get(s.id) ?? null,
      })
      return json(res, 200, {
        now, maxAgeSec: cfg.maxAgeSec, signals: signals.map(view), terminals,
        latency: { ...latSum, terms: latSum.terms.map((t) => ({ ...t, tid: maskTid(t.tid) })) },
        clock: latency.clock(),
      })
    }

    // Trang Cài đặt: chỉ từ chính VPS (xem isLocalAdmin). POST còn phải kèm header x-ocean-setup (trình duyệt buộc preflight
    // với header lạ nên trang web khác không gọi lén được) và là JSON.
    if (p === '/api/setup' && deps.setup) {
      if (!isLocalAdmin(req)) return json(res, 403, { error: 'local_only' })
      // 0.2.4 (filter-ui): kèm danh sách tài khoản MT đã thấy trên máy (đầy đủ số, chỉ người ngồi trên VPS thấy) để bộ chọn
      // ở mục Nâng cao gợi ý bấm chọn tài khoản thay vì gõ tay.
      if (req.method === 'GET') {
        const knownAccounts = store.terminals().filter((t) => !!t.login).map((t) => ({ login: t.login as string, server: t.server, online: now - t.last_seen <= ONLINE_SEC }))
        return json(res, 200, { ...deps.setup.view(), knownAccounts })
      }
      if (req.method === 'POST') {
        if (req.headers['x-ocean-setup'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 400, { error: 'bad_request' })
        let body: unknown
        try {
          body = JSON.parse(await readBody(req, 8 * 1024))
        } catch {
          return json(res, 400, { ok: false, error: 'Dữ liệu gửi lên không đọc được.' })
        }
        const r = await deps.setup.save(body)
        // Cài đặt chung đổi thì gửi lên Worker (trang Worker hiện và sửa được cùng các ô này).
        if (r.ok) telegram.localChanged()
        return json(res, r.ok ? 200 : 400, r)
      }
      return json(res, 405, { error: 'method_not_allowed' })
    }

    // Tự cập nhật: trạng thái, Kiểm tra ngay, Cập nhật ngay, chu kỳ kiểm (chỉ từ chính VPS). Xem updater.ts.
    if (deps.update && (await deps.update.http(req, res, p, { json, readBody, local: isLocalAdmin(req) }))) {
      // Đổi chu kỳ kiểm / tự cài trên trang này: báo đồng bộ để trang Worker thấy ngay (bản 0.1.8).
      if (req.method === 'PATCH' || req.method === 'POST') telegram.localChanged()
      return
    }

    // Telegram: trang Cài đặt (chỉ từ chính VPS) và Worker báo đổi cấu hình (/api/tg/notify, ký HMAC). Xem telegram.ts.
    if (await telegram.http(req, res, p, { json, readBody, local: isLocalAdmin(req) })) return
    // Zalo: bot và nhóm (trang Cài đặt, chỉ từ chính VPS). Lưu trữ/kiểm tra/gửi thử ở ZaloStore (telegram.zalo, zalo.ts); route ở zalo-routes.ts.
    if (await zaloHttp(req, res, p, { json, readBody, local: isLocalAdmin(req) }, () => ({ zalo: telegram.zalo, tg: telegram }))) return
    // Ảnh tổng kết lợi nhuận: cấu hình, xem trước, gửi ngay (chỉ từ chính VPS). Xem profit-report.ts.
    if (await profit.http(req, res, p, { json, readBody, local: isLocalAdmin(req) })) return
    // Ảnh chart vị thế: xem trước từ tín hiệu Entry gần nhất (bản cài) và qua Worker (ký HMAC).
    if (await chart.http(req, res, p, { json, readBody, local: isLocalAdmin(req) })) return
    // Chuyển cổng 80 cho MT4: kiểm tra, Debug, sửa, bật/tắt tự sửa (chỉ từ chính VPS). Xem mt4-port.ts.
    if (await mt4Port.http(req, res, p, { json, readBody, local: isLocalAdmin(req) })) return
    // 0.2.4: bảng tình trạng terminal + xóa terminal đã mất kết nối (bản cài: chỉ từ chính VPS; trang Worker: ký HMAC). Xem term-health.ts.
    if (await terms.http(req, res, p, { json, readBody, local: isLocalAdmin(req) })) return

    // Xóa bớt log tín hiệu đã xong: chỉ từ chính VPS (cùng điều kiện trang Cài đặt), POST + x-ocean-setup + JSON.
    // Body: {mode:'older', days:1..3650} (xóa cũ hơn N ngày) hoặc {mode:'all'} (xóa mọi tín hiệu đã xong). Tín hiệu còn hạn giao cho EA luôn được giữ.
    if (p === '/api/signals/purge') {
      if (!isLocalAdmin(req)) return json(res, 403, { error: 'local_only' })
      if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' })
      if (req.headers['x-ocean-setup'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 400, { error: 'bad_request' })
      let b: { mode?: unknown; days?: unknown }
      try {
        b = JSON.parse(await readBody(req, 1024)) as typeof b
      } catch {
        return json(res, 400, { ok: false, error: 'Dữ liệu gửi lên không đọc được.' })
      }
      let spec: PurgeSpec
      if (b.mode === 'all') spec = { kind: 'all' }
      else if (b.mode === 'older' && typeof b.days === 'number' && Number.isInteger(b.days) && b.days >= 1 && b.days <= MAX_RETENTION_DAYS) spec = { kind: 'older', days: b.days }
      else return json(res, 400, { ok: false, error: 'Yêu cầu xóa không hợp lệ.' })
      const r = purgeNow(store, cfg, spec, now, false)
      log.info(`xóa tín hiệu từ giao diện (${spec.kind === 'all' ? 'tất cả đã xong' : `cũ hơn ${spec.days} ngày`}): xóa ${r.deleted}, giữ lại ${r.kept_fresh} tín hiệu còn hạn`)
      return json(res, 200, { ok: true, ...r, count: store.signalStats().count })
    }

    // Gói chẩn đoán (diag.ts): chỉ từ chính VPS. GET = xem (?download=1 = tải tệp JSON); POST /api/diag/debug {minutes} = bật log chi tiết N phút.
    if (p === '/api/diag' || p === '/api/diag/debug') {
      if (!isLocalAdmin(req)) return json(res, 403, { error: 'local_only' })
      if (p === '/api/diag/debug') {
        if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' })
        if (!deps.diag?.control) return json(res, 404, { error: 'not_found' })
        if (req.headers['x-ocean-setup'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 400, { error: 'bad_request' })
        let b: { minutes?: unknown }
        try {
          b = JSON.parse(await readBody(req, 256)) as typeof b
        } catch {
          return json(res, 400, { ok: false, error: 'Dữ liệu gửi lên không đọc được.' })
        }
        const m = b.minutes
        if (typeof m !== 'number' || !Number.isInteger(m) || m < 0 || m > 240) return json(res, 400, { ok: false, error: 'Số phút phải từ 0 đến 240.' })
        const until = deps.diag.control.setDebug(m)
        log.warn(m > 0 ? `chẩn đoán: bật log chi tiết ${m} phút (tới ${new Date(until).toISOString()})` : 'chẩn đoán: tắt log chi tiết')
        return json(res, 200, { ok: true, level: deps.diag.control.level(), debugUntil: until > 0 ? new Date(until).toISOString() : null })
      }
      if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed' })
      const report = buildDiag({
        db: store.db,
        cfg,
        version: APP_VERSION,
        now,
        startedAt,
        ring: deps.diag?.ring,
        control: deps.diag?.control,
        live: {
          worker: () => {
            const w = deps.workerStatus?.()
            return cfg.workerUrl ? { last_poll_ago_sec: w && w.lastPollOk > 0 ? now - w.lastPollOk : null, error: w?.lastError || null, pulled: w?.pulled ?? 0 } : null
          },
          tunnel: () => {
            const t = deps.tunnelStatus?.()
            return t ? { state: t.state, url: t.url, restarts: t.restarts, error: t.error || null, rtt_ms: t.rttMs, connections: t.connections } : null
          },
          gateway: () => ({ port: cfg.gatewayPort, listening: gwLink.at > 0 ? gwLink.port : null, error: gwLink.error || null, last_report_ago_sec: gwLink.at > 0 ? now - gwLink.at : null }),
          ea_flags: () => Object.fromEntries([...eaFlags].map(([k, v]) => [maskTid(k), v])),
          clock: () => latency.clock(),
          mt4_port: () => mt4Port.diag(),
          gateway_watchdog: () => gwWatch.view(),
          latency: () => {
            const l = latency.summary()
            return { ...l, terms: l.terms.map((t) => ({ ...t, tid: maskTid(t.tid) })) }
          },
          ...(deps.diag?.live ?? {}),
        },
      })
      const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY }
      if (url.searchParams.get('download') === '1') headers['content-disposition'] = `attachment; filename="${diagFileName(now, cfg.serverId || cfg.name)}"`
      res.writeHead(200, headers)
      return void res.end(JSON.stringify(report, null, 2))
    }

    if (p === '/api/info' && req.method === 'GET') {
      const w = deps.workerStatus?.()
      const local = deps.setup !== undefined && isLocalAdmin(req)
      return json(res, 200, {
        name: cfg.name, version: APP_VERSION, now, uptimeSec: now - startedAt,
        // Tên thương hiệu cho tiêu đề giao diện (dòng cuối tin Telegram, mục Nhận diện loại thông báo). Rỗng/chưa có = giao diện ghi "OCEAN VIP".
        brand: (() => {
          const b = (telegram.format() as { brand?: unknown }).brand
          return typeof b === 'string' && b.trim() ? b.trim().slice(0, 40) : null
        })(),
        // local = người xem đang ngồi trên VPS (được mở trang Cài đặt); needsSetup = chưa có đường nhận tín hiệu nào.
        local,
        // Tình trạng cổng Gateway: chỉ cho người ngồi trên VPS (người xem từ xa không cần biết cổng cục bộ).
        gateway: local
          ? (() => {
              // 0.2.4: Server tự bật lại Gateway bao nhiêu lần, Gateway tự chạy lại (vòng giám sát) lần thứ mấy, EA bỏ dở bao nhiêu kết nối.
              const w = gwWatch.view()
              return {
                port: cfg.gatewayPortSet || gwLink.at === 0 || gwLink.port === 0 ? cfg.gatewayPort : gwLink.port, listening: gwLink.at > 0 ? gwLink.port : null, error: gwLink.error, lastSeenAgoSec: gwLink.at > 0 ? now - gwLink.at : null,
                watch: w.active ? { starts: w.starts, lastStartAgoSec: w.lastStart?.agoSec ?? null, lastStartOk: w.lastStart?.ok ?? null, downSec: w.downSec, run: w.gateway?.run ?? null, lastExit: w.gateway?.lastExit ?? null, aborted: w.gateway?.aborted ?? null } : null,
              }
            })()
          : null,
        // Dọn log: chỉ người ngồi trên VPS mới thấy số liệu và nút xóa.
        retention: isLocalAdmin(req)
          ? (() => {
              const st = store.signalStats()
              const last = lastRetention(store)
              return { days: cfg.retentionDays, hour: cfg.retentionHour, count: st.count, oldestAgeSec: st.oldest === null ? null : Math.max(0, now - st.oldest), lastAt: last?.at ?? null, lastDeleted: last?.deleted ?? null, lastAuto: last?.auto ?? null }
            })()
          : null,
        needsSetup: cfg.workerUrl === '' && cfg.webhookKey === '',
        // Chỉ là địa chỉ ĐÃ thông (đã báo Worker). Tunnel đang tạo/đã rớt thì null, trạng thái chi tiết nằm ở `tunnel`.
        baseUrl: cfg.publicUrl || deps.tunnelUrl?.() || null,
        tunnel: (() => {
          const t = cfg.publicUrl ? null : deps.tunnelStatus?.()
          if (!t) return null
          const wall = Date.now()
          return { state: t.state, url: t.url, lastUrl: t.lastUrl, sinceSec: Math.max(0, Math.round((wall - t.since) / 1000)), restarts: t.restarts, error: t.error, checkedAgoSec: t.checkedAt > 0 ? Math.max(0, Math.round((wall - t.checkedAt) / 1000)) : null, rttMs: t.rttMs, connections: t.connections }
        })(),
        serverId: cfg.serverId || null,
        accounts: cfg.accounts.map(maskLogin),
        worker: cfg.workerUrl
          ? { url: cfg.workerUrl, lastPollAgoSec: w && w.lastPollOk > 0 ? now - w.lastPollOk : null, error: w?.lastError ?? '', pulled: w?.pulled ?? 0 }
          : null,
      })
    }

    // /api/health: bộ cài và script kiểm tra dùng `status === 'ok'`.
    if (p === '/api/health') return json(res, 200, { status: 'ok', version: APP_VERSION, now })

    if (req.method === 'GET') {
      const name = p === '/' ? 'index.html' : p.slice(1)
      if (/^[A-Za-z0-9._-]+$/.test(name) && MIMES[path.extname(name)]) {
        try {
          const data = readFileSync(path.join(cfg.uiDir, name))
          res.writeHead(200, { 'content-type': MIMES[path.extname(name)] as string, 'cache-control': 'no-cache', ...SECURITY })
          return void res.end(data)
        } catch {
          /* rơi xuống 404 */
        }
      }
    }
    json(res, 404, { error: 'not_found' })
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      // Mã tham chiếu: người dùng thấy trong trả lời lỗi, tìm đúng dòng log (kèm stack) trong tệp log / trang Chẩn đoán.
      const ref = Math.random().toString(36).slice(2, 8)
      log.error(`lỗi xử lý ${req.method} ${req.url?.split('?')[0]} [ref ${ref}]: ${String((e as Error)?.stack ?? e).slice(0, 600)}`)
      if (!res.headersSent) json(res, 500, { error: 'internal', ref })
      else res.end()
    })
  })
  return {
    server, store, ingestFromWorker, applySwitches, accountReports, applyParams, telegram, profit, gwVersion, eaFlags, latency, chart, chartBars, mt4Port, gwWatch, terms,
    close: () => { telegram.stop(); profit.stop(); chart.stop(); mt4Port.stop(); gwWatch.stop(); terms.stop(); gwVersion.close(); server.close(); store.db.close() },
  }
}
