import path from 'node:path'
import { createLogger } from '../server/log'
import { loadEnvIfPresent } from '../shared/env'
import { Gateway, isBenignNetError, loadGatewayConfig } from './gateway'

loadEnvIfPresent('gateway.env')

const dir =
  process.env.OCEAN_LOG_DIR ??
  path.join(process.env.OCEAN_DATA ?? (process.platform === 'win32' ? path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'OceanRelayGateway') : path.resolve('data-gateway')), 'logs')
const log = createLogger('info', dir, 'gateway')

/** Nhịp hỏi Server cấu hình (đổi cổng ở trang Cài đặt có hiệu lực trong chừng này giây). */
const SYNC_MS = 5000

try {
  const cfg = loadGatewayConfig()
  const gw = new Gateway(cfg, fetch, () => Math.floor(Date.now() / 1000), log)
  log.info(`Gateway -> ${cfg.serverUrl} tfs=${cfg.tfs.join(',') || 'tất cả'} (cổng theo Server, mặc định ${cfg.port})`)
  // Chạy dưới vòng giám sát run-gateway.cmd (0.2.4): lần chạy thứ 2 trở đi nghĩa là tiến trình trước đã thoát và được bật lại.
  if (gw.run > 1) log.warn(`Gateway chạy lại lần ${gw.run} (lần trước thoát mã ${gw.lastExit ?? '?'}); xem các dòng ERROR ngay trên để biết lý do`)

  // Một vòng: hỏi Server cổng mong muốn (trang Cài đặt) rồi mở/đổi cổng cho khớp. Không mở được cổng (đang bị chương trình khác
  // chiếm) thì KHÔNG thoát: giữ tiến trình sống, báo lý do lên Server để trang Cài đặt hiện lỗi, và thử lại ở vòng sau
  // (người dùng đổi sang cổng khác trên trang Cài đặt là chạy ngay).
  let busy = false
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      await gw.syncConfig()
      const before = `${gw.listeningPort}|${gw.portError}`
      await gw.ensureListening()
      // Vừa mở/đổi cổng xong hoặc vừa lỗi: báo Server ngay để giao diện không phải chờ vòng sau.
      if (`${gw.listeningPort}|${gw.portError}` !== before) await gw.syncConfig()
    } catch (e) {
      log.error(`vòng đồng bộ lỗi: ${String((e as Error).message ?? e).slice(0, 200)}`)
    } finally {
      busy = false
    }
  }
  void tick()
  setInterval(() => void tick(), SYNC_MS)
  // EA hỏi nhanh (/v1/poll): giữ một yêu cầu chờ dài tới Server để biết ngay khi có tín hiệu mới.
  gw.startWatch()
} catch (e) {
  log.error(`Cấu hình không hợp lệ: ${String((e as Error).message ?? e)}`)
  process.exit(2)
}
// 0.2.4: lỗi mạng của một kết nối EA (EA đóng kết nối giữa chừng, IP Helper cắt cổng 80) không được làm tắt Gateway: ghi log và chạy
// tiếp. Lỗi lạ thật sự thì vẫn thoát mã 1 (trạng thái có thể đã hỏng) và vòng giám sát run-gateway.cmd bật lại sau 5 giây.
process.on('uncaughtException', (e) => {
  if (isBenignNetError(e)) {
    log.warn(`bỏ qua lỗi kết nối EA (Gateway chạy tiếp): ${String(e.stack ?? e).slice(0, 300)}`)
    return
  }
  log.error(`uncaughtException: ${String(e.stack ?? e).slice(0, 500)} (thoát; vòng giám sát sẽ chạy lại Gateway)`)
  process.exit(1)
})
// Lời hứa bị từ chối mà không ai bắt: chỉ ghi log, không để Node đổi thành uncaughtException rồi tắt tiến trình.
process.on('unhandledRejection', (e) => {
  log[isBenignNetError(e) ? 'warn' : 'error'](`unhandledRejection: ${String((e as Error)?.stack ?? e).slice(0, 300)}`)
})
