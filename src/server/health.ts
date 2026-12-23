import type { DatabaseSync } from 'node:sqlite'
import {
  type AlertErr,
  type AlertEvent,
  type AlertMsg,
  type AlertSt,
  type AlertTiming,
  type HealthCfg,
  buildAlertText,
  enqueueAlert,
  flushAlerts,
  fmtDur,
  maskLogin,
  pruneAlerts,
  stepAlert,
} from '../shared/health'
import { escapeHtml } from '../shared/telegram-push'
import type { TerminalRow } from './db'
import type { Logger } from './log'

/** EA báo trong mỗi ping (EA đời mới): Algo Trading có bật không, terminal còn kết nối tới máy chủ sàn không. */
export type EaFlag = { algo?: boolean; conn?: boolean; at: number }
export type EaFlags = Map<string, EaFlag>

/** Phần quản lý Telegram mà bộ theo dõi cần (TgService). */
export type HealthTg = {
  healthCfg(): HealthCfg
  alertTargets(cfg: HealthCfg): Map<string, import('../shared/health').AlertTarget>
  migrateChat(id: string, newChatId: string): unknown
}

export type HealthMonitorOptions = {
  db: DatabaseSync
  terminals: () => TerminalRow[]
  flags: EaFlags
  tg: HealthTg
  log: Logger
  /** Tên hiện ở đầu tin cảnh báo (Server ID). */
  title: () => string
  /** true = VPS chạy một mình (không kết nối Worker): VPS tự kiểm việc gửi Telegram. Có Worker thì Worker kiểm (D1 là nguồn sự thật). */
  standalone: () => boolean
  clock?: () => number
  fetchFn?: typeof fetch
  intervalMs?: number
}

/** Tối đa số lần gọi Telegram mỗi lượt kiểm (khoảng 15 giây một lượt). */
const MAX_CALLS = 10
/** Ping của EA phải mới hơn chừng này giây thì cờ Algo/kết nối sàn mới được tính. */
const FLAG_FRESH_SEC = 30
/** Terminal im lặng quá 1 ngày thì thôi theo dõi (đã gỡ / không dùng nữa). */
const FORGET_SEC = 86400

type Saved = { st: Record<string, AlertSt>; out: AlertMsg[]; errors: Record<string, AlertErr> }

/**
 * Bộ theo dõi sức khỏe trên VPS: terminal mất liên lạc / mất kết nối sàn, Algo Trading tắt, và (khi VPS chạy một mình) gửi Telegram lỗi.
 * Kiểm mỗi 15 giây, gộp mọi sự cố của một lượt thành một tin, gửi tới các nhóm đã chọn trong cấu hình cảnh báo (đồng bộ với Worker).
 * Trạng thái lưu ở `meta.health_state` để chạy lại Server không báo lặp.
 */
export class HealthMonitor {
  private timer: NodeJS.Timeout | null = null
  private running = false
  private readonly startedAt: number
  private s: Saved

  constructor(private readonly o: HealthMonitorOptions) {
    this.startedAt = this.now
    this.o.db.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)')
    this.s = this.load()
  }

  private get now(): number {
    return (this.o.clock ?? (() => Math.floor(Date.now() / 1000)))()
  }

  private load(): Saved {
    try {
      const r = this.o.db.prepare("SELECT v FROM meta WHERE k = 'health_state'").get() as { v: string } | undefined
      const j = r ? (JSON.parse(r.v) as Partial<Saved>) : {}
      return { st: j.st && typeof j.st === 'object' ? j.st : {}, out: Array.isArray(j.out) ? j.out : [], errors: j.errors && typeof j.errors === 'object' ? j.errors : {} }
    } catch {
      return { st: {}, out: [], errors: {} }
    }
  }

  private save(): void {
    this.o.db.prepare("INSERT INTO meta (k, v) VALUES ('health_state', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(JSON.stringify(this.s))
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick().catch((e) => this.o.log.error(`cảnh báo: ${String(e).slice(0, 160)}`)), this.o.intervalMs ?? 15_000)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Các sự cố đang có (cho trang Cài đặt). */
  status(): { active: { key: string; text: string; since: number; sent: boolean }[]; queued: number; errors: Record<string, AlertErr> } {
    return {
      active: Object.entries(this.s.st)
        .filter(([, st]) => st.bad)
        .map(([key, st]) => ({ key, text: st.text ?? key, since: st.since, sent: st.sent })),
      queued: this.s.out.length,
      errors: this.s.errors,
    }
  }

  /** Một lượt kiểm + gửi. Trả số tin đã gửi được (mỗi nhóm tính một). */
  async tick(): Promise<number> {
    if (this.running) return 0
    this.running = true
    try {
      return await this.run()
    } finally {
      this.running = false
    }
  }

  private async run(): Promise<number> {
    const now = this.now
    const cfg = this.o.tg.healthCfg()
    const targets = this.o.tg.alertTargets(cfg)
    const before = JSON.stringify(this.s)
    if (cfg.chats.length === 0) {
      // Chưa chọn nhóm nào: không theo dõi, không giữ tin chờ (bật lại thì bắt đầu từ trạng thái hiện tại).
      this.s = { st: {}, out: [], errors: {} }
      if (before !== JSON.stringify(this.s)) this.save()
      return 0
    }

    const events: AlertEvent[] = []
    const live = new Set<string>()
    const step = (key: string, bad: boolean, t: AlertTiming, down: string, up: string) => {
      live.add(key)
      const r = stepAlert(this.s.st[key], bad, now, t)
      r.st.text = bad ? down : up
      this.s.st[key] = r.st
      if (r.event) events.push({ key, kind: r.event, text: r.event === 'down' ? down : up, flaps: r.st.downs.length })
    }
    const keep = (key: string) => {
      if (this.s.st[key]) live.add(key)
    }

    const termMin = cfg.term_min * 60
    for (const t of this.o.terminals()) {
      const label = termLabel(t)
      const silent = now - t.last_seen
      if (silent > FORGET_SEC) continue
      // Terminal không ping
      if (cfg.term) {
        // Vừa chạy lại Server: chờ đủ một ngưỡng để EA kịp nối lại, không báo nhầm cả loạt terminal "mất liên lạc".
        if (now - this.startedAt >= termMin)
          step(`off:${t.tid}`, silent >= termMin, { downAfter: 0, upAfter: 10 }, `Terminal ${label} mất liên lạc: không ping ${fmtDur(silent)} (EA bị gỡ, terminal treo/tắt, hoặc Gateway ngừng).`, `Terminal ${label} đã liên lạc lại.`)
        else keep(`off:${t.tid}`)
      }
      const f = this.o.flags.get(t.tid)
      const fresh = f !== undefined && now - f.at <= FLAG_FRESH_SEC && silent <= FLAG_FRESH_SEC
      if (!fresh) {
        // Không có ping mới (terminal đang im lặng, hoặc EA đời cũ không báo): giữ nguyên trạng thái, không đoán.
        keep(`conn:${t.tid}`)
        keep(`algo:${t.tid}`)
        continue
      }
      if (cfg.term && f.conn !== undefined)
        step(`conn:${t.tid}`, !f.conn, { downAfter: termMin, upAfter: 30 }, `Terminal ${label} mất kết nối tới máy chủ sàn (EA vẫn chạy nhưng không vào lệnh được).`, `Terminal ${label} đã kết nối lại máy chủ sàn.`)
      if (cfg.algo && f.algo !== undefined)
        step(`algo:${t.tid}`, !f.algo, { downAfter: 30, upAfter: 30 }, `Algo Trading đang TẮT ở terminal ${label}: EA sẽ không vào lệnh. Bật lại nút Algo Trading trên terminal.`, `Algo Trading đã bật lại ở terminal ${label}.`)
    }

    if (cfg.tg && this.o.standalone()) {
      const tg = this.localTelegram(now, cfg.tg_min * 60)
      if (tg) step('tg', tg.bad, { downAfter: 0, upAfter: 600 }, tg.text, 'Gửi tín hiệu sang Telegram đã bình thường lại.')
    } else keep('tg')

    let changed = pruneAlerts(this.s.st, now, (k) => live.has(k))
    if (events.length > 0) {
      const text = buildAlertText(this.o.title(), events, now)
      if (text) enqueueAlert(this.s.out, text, events.every((e) => e.kind === 'up'), [...targets.keys()], now)
      for (const e of events) this.o.log.info(`cảnh báo: ${e.kind === 'down' ? 'SỰ CỐ' : 'hồi phục'} ${e.key}`)
      changed = true
    }
    const r = await flushAlerts(this.s.out, targets, this.o.fetchFn ?? fetch, now, MAX_CALLS, (id, chat) => this.o.tg.migrateChat(id, chat))
    for (const [id, e] of Object.entries(r.errors)) {
      this.s.errors[id] = e
      this.o.log.warn(`cảnh báo: gửi tới nhóm ${id} lỗi: ${e.error}`)
    }
    for (const id of Object.keys(this.s.errors)) if (!cfg.chats.includes(id) || now - (this.s.errors[id] as AlertErr).at > 86400) delete this.s.errors[id]
    if (changed || r.calls > 0 || before !== JSON.stringify(this.s)) this.save()
    return r.sent
  }

  /** VPS chạy một mình: tin tín hiệu chờ gửi quá ngưỡng, hoặc gửi lỗi trong 30 phút qua (bảng tg_outbox của đường đẩy trên VPS). */
  private localTelegram(now: number, stuckSec: number): { bad: boolean; text: string } | null {
    try {
      const stuck = this.o.db.prepare("SELECT COUNT(*) AS n, MIN(created) AS c FROM tg_outbox WHERE state = 'pending' AND created < ? AND created > ?").get(now - stuckSec, now - 6 * 3600) as { n: number; c: number | null }
      const failed = this.o.db.prepare("SELECT COUNT(*) AS n, MAX(error) AS e FROM tg_outbox WHERE state = 'failed' AND updated > ?").get(now - 1800) as { n: number; e: string | null }
      const parts: string[] = []
      if (stuck.n > 0) parts.push(`${stuck.n} tin tín hiệu chờ gửi quá ${fmtDur(now - (stuck.c ?? now))}`)
      if (failed.n > 0) parts.push(`${failed.n} tin gửi lỗi trong 30 phút qua${failed.e ? ` (${escapeHtml(failed.e.slice(0, 120))})` : ''}`)
      return { bad: parts.length > 0, text: `Gửi tín hiệu sang Telegram đang có vấn đề: ${parts.join('; ')}. Bấm Kiểm tra ở từng nhóm trong mục Telegram.` }
    } catch {
      return null // chưa có bảng tg_outbox (đường đẩy Telegram chưa chạy lần nào)
    }
  }
}

/** Tên terminal trong tin: số tài khoản che bớt + máy chủ sàn (+ mã terminal nếu người dùng đặt riêng). Đã thoát HTML. */
export function termLabel(t: Pick<TerminalRow, 'tid' | 'login' | 'server'>): string {
  const base = `${t.login ?? ''}@${t.server ?? ''}`
  const custom = t.tid !== base ? ` [${t.tid.slice(0, 32).replace(/\d{4,}/g, (d) => maskLogin(d))}]` : ''
  return escapeHtml(`TK ${maskLogin(t.login)}${t.server ? ` (${t.server.slice(0, 40)})` : ''}${custom}`)
}
