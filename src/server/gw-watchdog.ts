import { type Logger, nullLogger } from './log'
import { GATEWAY_TASK, type GwStatusBody, type Probe, PS, type Runner, execRunner, fmtAgo, httpProbe, parseGwStatus, psArgs, stepCmd } from './mt4-port'

export { type GwStatusBody, parseGwStatus } from './mt4-port'

/**
 * Server canh Gateway (0.2.4): lớp thứ ba sau (1) Gateway không còn tắt vì EA đóng kết nối giữa chừng và (2) vòng giám sát
 * run-gateway.cmd bật lại node.exe sau 5 giây. Lớp này lo trường hợp cả tác vụ "Ocean Relay Gateway" dừng hẳn (State = Ready:
 * ai đó bấm End, bản cài cũ chạy thẳng node.exe, vòng giám sát bị tắt...). Trước đây chỉ phần kiểm cổng 80 của MT4 (0.2.3) mới
 * bật lại Gateway, và chỉ khi máy có MT4 + mỗi 15 phút một lần; máy chỉ có MT5 thì không ai bật lại.
 *
 * Mỗi 30 giây gọi thử http://127.0.0.1:<cổng Gateway>/v1/status (rất nhẹ). Hỏng 2 lần liền mới đọc trạng thái tác vụ (PowerShell),
 * tác vụ không chạy thì Start-ScheduledTask (cách nhau ít nhất 60 giây). Không làm gì trong 3 phút đầu sau khi Server khởi động
 * (bộ cài/cập nhật đang dừng và cài lại Gateway), không đụng tác vụ bị Disabled, không đụng khi Gateway báo lỗi mở cổng.
 */

export const WATCH_MS = 30_000
/** Số lần gọi thử hỏng liền trước khi làm gì (vòng giám sát cần ~5 giây để bật lại node.exe, nên 2 x 30 giây là hỏng thật). */
export const WATCH_FAILS = 2
/** Giây đầu sau khi Server khởi động: chỉ quan sát (bộ cài chạy Server trước rồi mới cài lại Gateway). */
export const WATCH_GRACE_SEC = 180
/** Giữa hai lần tự bật tác vụ. */
export const WATCH_START_GAP_SEC = 60
/** Không có tác vụ Gateway (máy cài -NoGateway): hỏi lại sau chừng này giây. */
const NO_TASK_RECHECK_SEC = 600

export type WatchTick = 'not_windows' | 'busy' | 'ok' | 'down' | 'grace' | 'port_error' | 'no_task' | 'disabled' | 'running' | 'cooldown' | 'started' | 'start_failed'

export type GwWatchdogOptions = {
  log?: Logger
  /** Giây. */
  clock: () => number
  gwPort: () => number
  /** Gateway tự báo về Server (mỗi 5 giây): lúc báo (giây, 0 = chưa), lỗi mở cổng. */
  gwLink: () => { at: number; port: number; error: string }
  runner?: Runner
  probe?: Probe
  platform?: string
  intervalMs?: number
  /** Lúc Server khởi động (giây). */
  startedAt?: number
}

export type WatchView = ReturnType<GwWatchdog['view']>

export class GwWatchdog {
  private timer: NodeJS.Timeout | null = null
  private busy = false
  private readonly startedAt: number
  fails = 0
  /** Lúc bắt đầu không gọi được Gateway (giây, 0 = đang thông). */
  downSince = 0
  lastOkAt = 0
  lastError = ''
  /** Trạng thái tác vụ đọc lần gần nhất (Ready/Running/Disabled...), '' = chưa đọc. */
  taskState = ''
  private noTaskUntil = 0
  /** Số lần Server tự bật lại tác vụ Gateway từ lúc Server chạy. */
  starts = 0
  lastStart: { at: number; ok: boolean; out: string } | null = null
  /** Thông tin Gateway tự báo ở lần gọi thông gần nhất (lần chạy thứ mấy, chạy được bao lâu, kết nối EA bỏ dở). */
  lastBody: GwStatusBody | null = null
  /** Lần cuối ghi cảnh báo "tác vụ đang chạy mà Gateway không trả lời" (ghi thưa, 10 phút/lần). */
  private runningWarnAt = 0
  lastTick: WatchTick | null = null

  constructor(private o: GwWatchdogOptions) {
    this.startedAt = o.startedAt ?? o.clock()
  }

  private get log(): Logger {
    return this.o.log ?? nullLogger
  }
  private get windows() {
    return (this.o.platform ?? process.platform) === 'win32'
  }

  async tick(): Promise<WatchTick> {
    if (!this.windows) return (this.lastTick = 'not_windows')
    if (this.busy) return 'busy'
    this.busy = true
    try {
      return (this.lastTick = await this.step())
    } finally {
      this.busy = false
    }
  }

  private async step(): Promise<WatchTick> {
    const now = this.o.clock()
    const port = this.o.gwPort()
    const p = await (this.o.probe ?? httpProbe)(port, 3000)
    if (p.gateway) {
      if (this.downSince) this.log.info(`Gateway trả lời lại sau ${fmtAgo(Math.max(0, now - this.downSince))} không gọi được`)
      this.fails = 0
      this.downSince = 0
      this.lastOkAt = now
      this.lastError = ''
      this.lastBody = parseGwStatus(p.body)
      return 'ok'
    }
    this.fails++
    if (!this.downSince) this.downSince = now
    this.lastError = p.error || (p.status !== null ? `HTTP ${p.status}` : 'không trả lời')
    if (this.fails < WATCH_FAILS) return 'down'
    if (now - this.startedAt < WATCH_GRACE_SEC) return 'grace'
    // Gateway vẫn sống (báo về Server) nhưng không mở được cổng: việc của người dùng (đổi cổng ở Nâng cao), bật lại không giúp gì.
    const link = this.o.gwLink()
    if (link.error && link.at > 0 && now - link.at <= 30) return 'port_error'
    if (now < this.noTaskUntil) return 'no_task'
    const run = this.o.runner ?? execRunner
    const q = await run('gw_task_state', PS(), psArgs(`$ErrorActionPreference='Stop';(Get-ScheduledTask -TaskName '${GATEWAY_TASK}').State`), 30_000)
    const state = q.code === 0 ? q.stdout.trim().split(/\r?\n/).pop()?.trim() ?? '' : ''
    if (!state) {
      // Máy cài -NoGateway (Gateway ở máy khác) hoặc không đọc được: không làm gì, hỏi lại sau 10 phút.
      this.taskState = ''
      this.noTaskUntil = now + NO_TASK_RECHECK_SEC
      return 'no_task'
    }
    this.taskState = state
    if (/^disabled$/i.test(state)) return 'disabled'
    if (/^running$/i.test(state)) {
      // Vòng giám sát đang chạy (đang bật lại node.exe, hoặc Gateway treo): không tắt ngang, chỉ báo.
      if (now - this.downSince >= 180 && now - this.runningWarnAt >= 600) {
        this.runningWarnAt = now
        this.log.warn(`Tác vụ "${GATEWAY_TASK}" đang chạy nhưng gọi http://127.0.0.1:${port}/v1/status không được ${fmtAgo(now - this.downSince)} (${this.lastError}). Xem gateway.log; cần thì chạy lại tác vụ bằng tay.`)
      }
      return 'running'
    }
    if (this.lastStart && now - this.lastStart.at < WATCH_START_GAP_SEC) return 'cooldown'
    const spec = stepCmd('start_gateway', port)
    if (!spec) return 'start_failed'
    this.log.warn(`Gateway không chạy (tác vụ "${GATEWAY_TASK}" ở trạng thái ${state}, gọi cổng ${port} không được ${fmtAgo(Math.max(0, now - this.downSince))}: ${this.lastError}). Server tự bật lại tác vụ.`)
    const r = await run(spec.id, spec.file, spec.args, spec.timeoutMs)
    const ok = r.code === 0
    const out = [r.stdout.trim(), r.stderr.trim(), r.error ?? ''].filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 300)
    this.starts++
    this.lastStart = { at: now, ok, out }
    this.log[ok ? 'info' : 'error'](`Tự bật lại Gateway lần ${this.starts}: ${ok ? 'đã chạy lệnh Start-ScheduledTask' : `lỗi mã ${r.code ?? '?'} ${out}`}`)
    return ok ? 'started' : 'start_failed'
  }

  start() {
    if (this.timer || !this.windows) return
    this.timer = setInterval(() => {
      void this.tick().catch((e) => this.log.warn(`canh Gateway lỗi: ${String((e as Error)?.message ?? e).slice(0, 200)}`))
    }, this.o.intervalMs ?? WATCH_MS)
    this.timer.unref?.()
  }
  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Cho trang Cài đặt, mục Kiểm tra kết nối MT4 và gói chẩn đoán. */
  view() {
    const now = this.o.clock()
    return {
      active: this.windows,
      ok: this.downSince === 0 && this.lastOkAt > 0,
      downSec: this.downSince ? Math.max(0, now - this.downSince) : 0,
      lastOkAgoSec: this.lastOkAt ? Math.max(0, now - this.lastOkAt) : null,
      error: this.lastError || null,
      taskState: this.taskState || null,
      starts: this.starts,
      lastStart: this.lastStart ? { agoSec: Math.max(0, now - this.lastStart.at), ok: this.lastStart.ok, out: this.lastStart.out } : null,
      gateway: this.lastBody,
      lastTick: this.lastTick,
    }
  }
}
