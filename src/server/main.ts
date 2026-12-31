import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnvIfPresent } from '../shared/env'
import { DEFAULT_TG_BRAND } from '../shared/tg-format'
loadEnvIfPresent('server.env')
import { createApp } from './app'
import { APP_VERSION, ConfigError, defaultDataDir, ensureDataDir, loadConfig, type ServerConfig } from './config'
import { HealthMonitor } from './health'
import { LogControl, LogRing, createLogger } from './log'
import { runOfflineDiag } from './diag-cli'
import { RetentionJob } from './retention'
import { Runtime } from './runtime'
import { SetupController } from './setup'
import { readSettings, settingsPath } from './settings'
import { TelegramPush } from './telegram-push'
import { localTgResolver } from './telegram-routes'
import { DEFAULT_UPDATE_REPO, Updater } from './updater'

const fatal = (msg: string): never => {
  // Chạy nền không có cửa sổ: ghi cả vào tệp log để check-server.ps1 và người vận hành thấy lý do.
  try {
    const dir = process.env.OCEAN_LOG_DIR ?? path.join(process.env.OCEAN_DATA ?? (process.platform === 'win32' ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'OceanRelay') : path.resolve('data')), 'logs')
    createLogger('error', dir).error(msg)
  } catch {
    console.error(msg)
  }
  return process.exit(2)
}

let cfg: ServerConfig
try {
  // Cài đặt do người dùng đặt trên trang Cài đặt (settings.json) thắng server.env.
  const settings = readSettings(settingsPath(defaultDataDir(process.env)))
  try {
    cfg = loadConfig(process.env, settings)
  } catch (e) {
    // Cài đặt từ giao diện không làm Server hỏng hẳn: bỏ qua chúng, chạy theo server.env để người dùng còn mở được trang Cài đặt sửa lại.
    if (Object.keys(settings).length === 0) throw e
    console.error(`Bỏ qua settings.json vì không áp dụng được: ${String((e as Error).message ?? e)}`)
    cfg = loadConfig(process.env)
  }
} catch (e) {
  fatal(e instanceof ConfigError ? `Cấu hình không hợp lệ: ${e.message}` : `Không đọc được cấu hình: ${String(e)}`)
  throw e
}

const mask = (s: string) => (s ? `${s.slice(0, 4)}…(${s.length} ký tự)` : '(trống)')

// `node server.mjs info`: in địa chỉ và cấu hình để dán vào TradingView / cài Gateway ở máy khác.
if (process.argv[2] === 'info') {
  const show = process.argv.includes('--show-keys')
  const k = (s: string) => (show ? s || '(trống)' : mask(s))
  console.log(`OCEAN Relay Server ${APP_VERSION}`)
  console.log(`  Giao diện         : http://127.0.0.1:${cfg.port}/${cfg.publicUrl ? `   |   ${cfg.publicUrl}/` : ''}`)
  console.log(`  EA key            : ${k(cfg.eaKey)}   (dán vào Gateway ở máy khác)`)
  console.log(`  Webhook trực tiếp : ${cfg.webhookKey ? `${cfg.publicUrl || '<địa chỉ công khai>'}/webhook?key=${show ? cfg.webhookKey : mask(cfg.webhookKey)}` : 'tắt (không có OCEAN_WEBHOOK_KEY)'}`)
  console.log(`  Worker            : ${cfg.workerUrl || '(không dùng)'}   Server ID ${cfg.serverId || '-'}   khóa ${k(cfg.syncKey)}   kéo bù mỗi ${cfg.pollSec}s`)
  console.log(`  Tài khoản MT5     : ${cfg.accounts.length ? cfg.accounts.join(', ') : '(mọi tài khoản dùng đúng EA key)'}`)
  console.log(`  Dọn tín hiệu cũ   : ${cfg.retentionDays > 0 ? `mỗi ngày lúc ${String(cfg.retentionHour).padStart(2, '0')}:00, xóa tín hiệu cũ hơn ${cfg.retentionDays} ngày` : 'tắt (không tự xóa)'}`)
  console.log(`  Quick Tunnel      : ${cfg.quickTunnel ? 'bật' : 'tắt'}   Dữ liệu: ${cfg.dataDir}`)
  console.log(`  Cài đặt giao diện : ${cfg.settingsFile}   (đổi trên trang Cài đặt: http://127.0.0.1:${cfg.port}/#setup)`)
  if (!show) console.log('  (thêm --show-keys để hiện đủ khóa)')
  process.exit(0)
}

// `node server.mjs diag`: xuất gói chẩn đoán ngay cả khi Server không lên được (đọc thẳng DB + tệp log), in đường dẫn tệp.
if (process.argv[2] === 'diag') {
  ensureDataDir(cfg)
  process.exit(runOfflineDiag(cfg, APP_VERSION))
}

ensureDataDir(cfg)
// Bộ nhớ log gần đây (trang Chẩn đoán) + công tắc "log chi tiết N phút" (không cần sửa server.env, không cần chạy lại).
const logRing = new LogRing(400)
const logControl = new LogControl(cfg.logLevel)
const log = createLogger(cfg.logLevel, cfg.logDir, 'server', { ring: logRing, control: logControl })
process.on('uncaughtException', (e) => {
  log.error(`uncaughtException: ${String(e.stack ?? e).slice(0, 500)}`)
  process.exit(1)
})
process.on('unhandledRejection', (e) => log.error(`unhandledRejection: ${String(e).slice(0, 300)}`))

let runtime: Runtime | null = null
let tgPush: TelegramPush | null = null
let health: HealthMonitor | null = null
// Lúc (giây) tín hiệu mới nhất về TỚI Server (tín hiệu kéo bù mang giờ nhận cũ nên tính cả lúc lưu): trình cập nhật chờ rảnh theo mốc này.
let lastIngestSec = 0
let lastSignalAt: () => number | null = () => null

// Tự cập nhật bộ cài: thư mục cài = thư mục chứa dist\server.mjs (bộ cài đặt run-server.cmd ở đó).
const updater = new Updater({
  dataDir: cfg.dataDir,
  currentVersion: APP_VERSION,
  log,
  port: cfg.port,
  repo: (process.env.OCEAN_UPDATE_REPO ?? '').trim() || DEFAULT_UPDATE_REPO,
  installDir: path.dirname(path.dirname(fileURLToPath(import.meta.url))),
  disabled: process.env.OCEAN_UPDATE === '0',
  lastSignalAt: () => lastSignalAt(),
})

const app = createApp(cfg, {
  log,
  // Tín hiệu mới: đẩy sang Telegram (đường chính) song song với việc giao cho EA.
  onSignal: (id) => {
    lastIngestSec = Math.floor(Date.now() / 1000)
    tgPush?.enqueue(id)
  },
  // Tín hiệu bị hủy vì trùng giá (0.2.3): báo Worker để đường dự phòng không gửi Telegram/Zalo.
  onDup: (id) => {
    lastIngestSec = Math.floor(Date.now() / 1000)
    tgPush?.markDup(id)
  },
  tunnelUrl: () => runtime?.tunnel?.url() ?? null,
  tunnelStatus: () => runtime?.tunnel?.status() ?? null,
  workerStatus: () => ({ lastPollOk: runtime?.sync?.lastPollOk ?? 0, lastError: runtime?.sync?.lastError ?? '', pulled: runtime?.sync?.pulled ?? 0 }),
  // Tài khoản MT mới / công tắc vừa đổi: báo Worker sớm để tab "Bật/tắt EA" thấy ngay.
  onNewAccount: () => runtime?.sync?.notifyAccounts(),
  onSwitched: () => runtime?.sync?.notifyAccounts(),
  onParamsChanged: () => runtime?.sync?.notifyAccounts(),
  update: updater,
  diag: {
    ring: logRing,
    control: logControl,
    live: {
      telegram_push: () => (tgPush ? { sent: tgPush.sent, reacted: tgPush.reacted, last_error: tgPush.lastError || null } : null),
      update: () => updater.view(),
      health: () => health?.status() ?? null,
    },
  },
  setup: new SetupController({ cfg, env: process.env, log, apply: () => (runtime ? runtime.apply() : Promise.resolve(null)), remoteSymbols: () => app.store.allRemoteSymbols(), remoteTfs: () => app.store.allRemoteTfs() }),
})
runtime = new Runtime(cfg, { log, ingest: app.ingestFromWorker, applySwitches: app.applySwitches, applyParams: app.applyParams, accounts: app.accountReports, removed: () => app.terms.removedLogins(), onRemovedAck: (l) => app.terms.removedAck(l), onPull: (d) => app.telegram.onPull(d),
  // Lệch giờ đo ở mỗi lần kéo bù + số đo EA gửi kèm /api/ack (không tốn request Worker riêng).
  onSkew: (ms) => app.latency.noteSkew(ms, 'pull'), latReport: () => app.latency.takeReport() })
// Đẩy Telegram: nhóm/bot lấy từ phần quản lý (`app.telegram`); Worker là nơi giữ chỗ để VPS và Worker không cùng gửi một tin.
tgPush = new TelegramPush({
  db: app.store.db,
  log,
  resolver: localTgResolver(() => app.telegram),
  worker: () => (cfg.workerUrl && cfg.syncKey ? { url: cfg.workerUrl, key: cfg.syncKey, serverId: cfg.serverId } : null),
  // Ảnh chart vị thế (chart-capture): tin Entry tới nhóm bật "Ảnh chart" thì gửi ảnh trả lời tin đó.
  onEntrySent: (x) => app.chart.entrySent(x),
  // Ảnh chart gửi CHUNG tin Entry (send-options 0.2.2 Beta, nhóm chọn "Gửi chung với tin Entry"): hỏi ảnh không chờ.
  entryPhoto: (id, route) => app.chart.photoFor(id, route.chartStyle),
})
app.chart.onImageReady = () => tgPush?.kick()
tgPush.start()
app.chart.start()
// Cảnh báo sức khỏe qua Telegram (terminal mất liên lạc, Algo Trading tắt, gửi Telegram lỗi khi VPS chạy một mình). Nhóm nhận do người dùng chọn.
health = new HealthMonitor({
  db: app.store.db,
  terminals: () => app.store.terminals(),
  flags: app.eaFlags,
  tg: app.telegram,
  log,
  // Tên thương hiệu (mục từ khóa Telegram, mặc định OCEAN VIP) thay cho chữ "Ocean Relay" trên tin cảnh báo.
  title: () => `${app.telegram.format().brand || DEFAULT_TG_BRAND} · ${cfg.serverId || 'VPS'}`,
  standalone: () => !cfg.workerUrl,
})
app.telegram.healthStatus = () => health?.status() ?? null
health.start()
// Ảnh tổng kết lợi nhuận (định kỳ + chạm mốc) gửi vào các nhóm người dùng chọn.
app.profit.start()
// Chuyển cổng 80 cho MT4: tự kiểm mỗi 2 phút (chỉ khi máy dùng MT4 và bật Tự sửa), tự sửa rule chết / IP Helper dừng.
app.mt4Port.start()
// 0.2.4: Server canh Gateway (mọi máy Windows có tác vụ Gateway, cả khi chỉ dùng MT5): Gateway dừng hẳn thì tự bật lại tác vụ.
app.gwWatch.start()
// 0.2.4: bảng tình trạng terminal: đếm số lần rớt, terminal MT4 vừa rớt thì kiểm ngay cổng 80, tự gỡ terminal im lặng quá N ngày.
app.terms.start()
lastSignalAt = () => {
  const r = app.store.recentSignals(1)[0]?.received_at ?? 0
  const t = Math.max(r, lastIngestSec)
  return t > 0 ? t : null
}
updater.start()

app.server.on('error', (e: NodeJS.ErrnoException) => {
  fatal(e.code === 'EADDRINUSE' ? `Cổng ${cfg.port} đang bị chương trình khác chiếm (đổi OCEAN_PORT hoặc tắt chương trình đó)` : `Server lỗi: ${e.message}`)
})

app.server.listen(cfg.port, cfg.host, () => {
  log.info(`OCEAN Relay Server ${APP_VERSION} http://${cfg.host}:${cfg.port} db=${cfg.dbFile} maxAge=${cfg.maxAgeSec}s worker=${cfg.workerUrl || 'chưa kết nối (mở trang Cài đặt)'} webhookTrựcTiếp=${cfg.webhookKey ? 'bật' : 'tắt'}`)
  // Dựng đồng bộ Worker + Quick Tunnel theo cấu hình hiện hành (đổi cài đặt trên giao diện sẽ gọi lại đúng hàm này).
  void runtime?.apply().catch((e) => log.error(`khởi động Worker/tunnel lỗi: ${String(e).slice(0, 200)}`))
})

// Cron dọn tín hiệu đã xong (mỗi ngày một lần, mặc định 03:00, giữ 7 ngày); cfg là đối tượng sống nên đổi ở trang Cài đặt có hiệu lực ngay.
const retention = new RetentionJob(app.store, cfg, undefined, log)
retention.start()

const shutdown = () => {
  retention.stop()
  updater.stop()
  tgPush?.stop()
  app.chart.stop()
  health?.stop()
  app.gwWatch.stop()
  runtime?.stop()
  app.close()
  process.exit(0)
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, shutdown)