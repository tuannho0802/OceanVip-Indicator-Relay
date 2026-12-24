import type { DatabaseSync } from 'node:sqlite'
import { TG_SKIP_KIND, signalSkipped } from '../shared/msg-skip'
import { parseAlert } from '../shared/parse'
import {
  TG_DELIVERIES_KEEP_SEC,
  TG_MAX_AGE_SEC,
  TG_MESSAGES_KEEP_SEC,
  TG_ENTRY_RECHECK_SEC,
  TG_NO_ENTRY,
  TG_ORDER_WAIT_SEC,
  type TgOutcome,
  type TgRoute,
  backoffSec,
  positionKeys,
  routeSend,
  symbolAllowed,
} from '../shared/telegram-push'
import { formatSignal } from '../shared/tg-format'
import type { Logger } from './log'

/**
 * Đường CHÍNH đẩy tín hiệu sang Telegram: chạy trong bản cài trên VPS, song song với việc giao cho EA (không chặn, không làm chậm EA).
 *
 * Mỗi tín hiệu mới (vào lệnh / cập nhật) x mỗi chat đang bật = một dòng `tg_outbox`. Vòng gửi (mỗi 2 giây, và ngay khi có tín hiệu mới):
 *  1. Tín hiệu đến từ Worker (có `wid`) và đang kết nối Worker: giữ chỗ ở Worker trước (`POST /api/tgpush/claim`). Worker là nơi quyết định
 *     DUY NHẤT ai gửi, nên VPS và Worker không bao giờ cùng gửi một tin. Worker đã gửi thay (VPS vừa sống lại) thì VPS chỉ ghi lại message_id.
 *  2. Tín hiệu từ webhook trực tiếp hoặc không dùng Worker: VPS tự gửi (không có đường dự phòng).
 *  3. Gửi xong ghi kết quả vào SQLite TRƯỚC, rồi mới báo Worker (`POST /api/tgpush/done`), báo lại tới khi Worker nhận: VPS sập ngay sau khi gửi
 *     thì lúc sống lại vẫn báo được (trừ khi sập quá TG_LEASE_SEC giây đúng vào khoảnh khắc đó, xem docs/TELEGRAM-PUSH.md).
 *  4. Tin cập nhật (SL/TP HIT) trả lời tin vào lệnh cùng vị thế nếu nhóm bật "trả lời tin trước" (Worker trả về message_id kể cả khi Worker gửi tin gốc).
 */

/** Cầu nối tới phần quản lý bot/nhóm (thread khác, contracts/telegram-model.md). */
export type LocalTgResolver = {
  routes(): TgRoute[]
  migrate(group: string, newChat: string): void
}

export type WorkerLink = { url: string; key: string; serverId: string }

export type TelegramPushOptions = {
  db: DatabaseSync
  log: Logger
  resolver: LocalTgResolver
  /** Kết nối Worker hiện hành (cấu hình đổi được lúc chạy). null = không dùng Worker. */
  worker: () => WorkerLink | null
  fetchFn?: typeof fetch
  clock?: () => number
  /** Chu kỳ vòng gửi (ms). */
  intervalMs?: number
  /** false = không tự chạy vòng khi có tín hiệu mới (chỉ test dùng, để tự gọi tick()). */
  autoKick?: boolean
  /**
   * Tin Entry vừa tới nhóm (VPS gửi, hoặc Worker đã gửi thay): ảnh chart vị thế (chart-capture, src/server/chart/chart-service.ts)
   * lập lượt gửi ảnh trả lời tin đó. Gọi sau khi đã ghi SQLite; lỗi trong hàm này không ảnh hưởng đường đẩy.
   */
  onEntrySent?: (x: { signalId: number; chat: string; grp: string; messageId: number | null; route: TgRoute | undefined; created: number }) => void
}

type OutRow = {
  signal_id: number
  chat: string
  grp: string
  wid: number | null
  kind: string
  pkey: string | null
  pbase: string | null
  state: string
  tries: number
  next_at: number
  created: number
  raw: string | null
}

type ClaimResult = { wid: number; chat: string; grant: boolean; state?: string; reason?: string; message_id?: number; reply_to?: number | null; retry_at?: number }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tg_outbox (
  signal_id INTEGER NOT NULL,            -- signals.id của Server
  chat TEXT NOT NULL,                    -- chat_id Telegram (khóa với Worker, không đổi kể cả khi nhóm lên siêu nhóm)
  grp TEXT NOT NULL,                     -- mã chat của phần quản lý (tg_chats.id)
  wid INTEGER,                           -- signals.wid (tín hiệu từ Worker); NULL = webhook trực tiếp
  kind TEXT NOT NULL,                    -- entry | update
  pkey TEXT, pbase TEXT,                 -- khóa vị thế để trả lời tin cũ
  state TEXT NOT NULL DEFAULT 'pending', -- pending | sent | remote (bên kia đã gửi) | failed | skipped | expired
  tries INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,
  message_id INTEGER,
  sent_chat TEXT,                        -- chat thật đã nhận tin (khác chat khi nhóm vừa lên siêu nhóm)
  error TEXT,
  report TEXT,                           -- JSON kết quả còn chờ báo Worker; NULL = không còn gì để báo
  created INTEGER NOT NULL,              -- giờ nhận tín hiệu (giờ Worker nếu từ Worker)
  updated INTEGER NOT NULL,
  PRIMARY KEY (signal_id, chat)
);
CREATE INDEX IF NOT EXISTS tg_outbox_due ON tg_outbox (state, next_at);
CREATE INDEX IF NOT EXISTS tg_outbox_chat ON tg_outbox (chat, state, signal_id);
CREATE TABLE IF NOT EXISTS tg_messages (
  chat TEXT NOT NULL,
  signal_id INTEGER NOT NULL,
  pkey TEXT, pbase TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (chat, signal_id)
);
CREATE INDEX IF NOT EXISTS tg_messages_pkey ON tg_messages (chat, pkey, signal_id);
CREATE INDEX IF NOT EXISTS tg_messages_pbase ON tg_messages (chat, pbase, signal_id);`

const REQ_TIMEOUT_MS = 10_000
/** Không gọi được Worker để giữ chỗ: thử lại sau chừng này (giây). Trong lúc đó Worker tự gửi sau thời gian ân hạn nên không mất tin. */
const CLAIM_RETRY_SEC = 3

export class TelegramPush {
  private timer: NodeJS.Timeout | null = null
  private running = false
  private again = false
  private lastCleanup = 0
  /** Thống kê để hiển thị/ghi log. */
  sent = 0
  lastError = ''

  constructor(private readonly o: TelegramPushOptions) {
    o.db.exec(SCHEMA)
  }

  private get now(): number {
    return (this.o.clock ?? (() => Math.floor(Date.now() / 1000)))()
  }

  private get f(): typeof fetch {
    return this.o.fetchFn ?? fetch
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), this.o.intervalMs ?? 2000)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Server vừa lưu một tín hiệu mới: tạo lượt giao cho mọi chat đang bật rồi gửi ngay (không chờ nhịp). Trả về số chat. */
  enqueue(signalId: number): number {
    const s = this.o.db.prepare('SELECT id, kind, symbol, raw, wid, received_at FROM signals WHERE id = ?').get(signalId) as
      | { id: number; kind: string; symbol: string | null; raw: string; wid: number | null; received_at: number }
      | undefined
    if (!s || (s.kind !== 'entry' && s.kind !== 'update')) return 0
    let routes: TgRoute[] = []
    try {
      routes = this.o.resolver.routes()
    } catch (e) {
      this.o.log.warn(`telegram: không đọc được danh sách nhóm: ${String(e).slice(0, 120)}`)
      return 0
    }
    const keys = positionKeys(parseAlert(s.raw))
    const now = this.now
    const seen = new Set<string>()
    let n = 0
    for (const r of routes) {
      if (seen.has(r.chat) || !symbolAllowed(r, s.symbol)) continue
      seen.add(r.chat)
      this.o.db
        .prepare(
          `INSERT OR IGNORE INTO tg_outbox (signal_id, chat, grp, wid, kind, pkey, pbase, state, tries, next_at, created, updated)
           VALUES (?,?,?,?,?,?,?,'pending',0,0,?,?)`,
        )
        .run(s.id, r.chat, r.group, s.wid, s.kind, keys?.pkey ?? null, keys?.pbase ?? null, s.received_at, now)
      n++
    }
    if (n > 0 && this.o.autoKick !== false) this.kick()
    return n
  }

  /** Chạy một vòng ngay (gộp nếu đang chạy). */
  kick(): void {
    if (this.running) {
      this.again = true
      return
    }
    setImmediate(() => void this.tick())
  }

  /**
   * Mọi chat ID mà nhóm này từng dùng (nhóm lên siêu nhóm thì chat ID đổi, nhưng tin Entry cũ vẫn là mốc của lệnh đang chạy).
   * Lấy từ các lượt giao cũ cùng nhóm (`grp`) và chat thật đã nhận tin (`sent_chat`).
   */
  private groupChats(r: { chat: string; grp: string }): string[] {
    const rows = this.o.db.prepare('SELECT DISTINCT chat, sent_chat FROM tg_outbox WHERE grp = ? LIMIT 20').all(r.grp) as { chat: string; sent_chat: string | null }[]
    const out = new Set<string>([r.chat])
    for (const x of rows) {
      out.add(x.chat)
      if (x.sent_chat) out.add(x.sent_chat)
    }
    return [...out]
  }

  private replyLocal(r: { chat: string; grp: string }, signalId: number, pkey: string | null, pbase: string | null): number | null {
    const chats = this.groupChats(r)
    const q = chats.map(() => '?').join(',')
    if (pkey) {
      const a = this.o.db.prepare(`SELECT message_id FROM tg_messages WHERE chat IN (${q}) AND pkey = ? AND signal_id < ? ORDER BY signal_id DESC LIMIT 1`).get(...chats, pkey, signalId) as { message_id: number } | undefined
      if (a) return a.message_id
    }
    if (pbase) {
      const b = this.o.db.prepare(`SELECT message_id FROM tg_messages WHERE chat IN (${q}) AND pbase = ? AND signal_id < ? ORDER BY signal_id DESC LIMIT 1`).get(...chats, pbase, signalId) as { message_id: number } | undefined
      if (b) return b.message_id
    }
    return null
  }

  /** Tin Entry của cùng lệnh, cùng nhóm, còn đang chờ gửi (hẹn thử lại / chờ giữ chỗ): tin cập nhật đợi nó thay vì bị bỏ. */
  private entryPendingLocal(r: OutRow): boolean {
    if (!r.pkey && !r.pbase) return false
    const chats = this.groupChats(r)
    const q = chats.map(() => '?').join(',')
    const row = this.o.db
      .prepare(`SELECT 1 AS x FROM tg_outbox WHERE chat IN (${q}) AND kind = 'entry' AND state = 'pending' AND signal_id < ? AND ${r.pkey ? 'pkey = ?' : 'pbase = ?'} LIMIT 1`)
      .get(...chats, r.signal_id, (r.pkey ?? r.pbase) as string)
    return row !== undefined
  }

  private remember(r: OutRow, chat: string, messageId: number, now: number): void {
    if (r.kind === 'entry' && r.pbase) {
      this.o.db.prepare('INSERT OR IGNORE INTO tg_messages (chat, signal_id, pkey, pbase, message_id, at) VALUES (?,?,?,?,?,?)').run(chat, r.signal_id, r.pkey, r.pbase, messageId, now)
    }
  }

  /** Báo phần ảnh chart: tin Entry của lượt này đã tới nhóm. */
  private entryDone(r: OutRow, chat: string, messageId: number | null, route?: TgRoute): void {
    if (r.kind !== 'entry' || !this.o.onEntrySent) return
    try {
      const rt = route ?? this.o.resolver.routes().find((x) => x.group === r.grp)
      this.o.onEntrySent({ signalId: r.signal_id, chat, grp: r.grp, messageId, route: rt, created: r.created })
    } catch (e) {
      this.o.log.warn(`ảnh chart: ${String(e).slice(0, 120)}`)
    }
  }

  private set(r: OutRow, f: Record<string, unknown>, now: number): void {
    const cols = Object.keys(f)
    this.o.db.prepare(`UPDATE tg_outbox SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated = ? WHERE signal_id = ? AND chat = ?`).run(...(cols.map((c) => f[c]) as never[]), now, r.signal_id, r.chat)
  }

  private headers(w: WorkerLink): Record<string, string> {
    return { authorization: `Bearer ${w.key}`, 'content-type': 'application/json', ...(w.serverId ? { 'x-ocean-server': w.serverId } : {}) }
  }

  private async callWorker(w: WorkerLink, path: string, body: unknown): Promise<unknown> {
    const res = await this.f(`${w.url}${path}`, { method: 'POST', headers: this.headers(w), body: JSON.stringify(body), signal: AbortSignal.timeout(REQ_TIMEOUT_MS) })
    if (!res.ok) {
      await res.body?.cancel()
      throw new Error(`Worker HTTP ${res.status}`)
    }
    return res.json()
  }

  /** Báo Worker các kết quả còn treo (đã gửi / lỗi vĩnh viễn / nhả chỗ). Lỗi thì lần sau báo lại. */
  private async report(w: WorkerLink | null): Promise<void> {
    if (!w) return
    const rows = this.o.db.prepare('SELECT signal_id, chat, report FROM tg_outbox WHERE report IS NOT NULL ORDER BY signal_id ASC LIMIT 50').all() as { signal_id: number; chat: string; report: string }[]
    if (rows.length === 0) return
    const items = rows.map((r) => JSON.parse(r.report) as Record<string, unknown>)
    try {
      await this.callWorker(w, '/api/tgpush/done', { items })
      const st = this.o.db.prepare('UPDATE tg_outbox SET report = NULL WHERE signal_id = ? AND chat = ? AND report = ?')
      for (const r of rows) st.run(r.signal_id, r.chat, r.report)
    } catch (e) {
      this.lastError = `báo kết quả Telegram lên Worker: ${String((e as Error).message ?? e).slice(0, 120)}`
    }
  }

  private async claim(w: WorkerLink, rows: OutRow[]): Promise<Map<string, ClaimResult> | null> {
    try {
      const data = (await this.callWorker(w, '/api/tgpush/claim', { items: rows.map((r) => ({ wid: r.wid, chat: r.chat })) })) as { results?: unknown }
      const out = new Map<string, ClaimResult>()
      for (const x of Array.isArray(data.results) ? (data.results as ClaimResult[]) : []) {
        if (x && Number.isInteger(x.wid) && typeof x.chat === 'string') out.set(`${x.wid}|${x.chat}`, x)
      }
      return out
    } catch (e) {
      this.lastError = `giữ chỗ Telegram ở Worker: ${String((e as Error).message ?? e).slice(0, 120)}`
      return null
    }
  }

  /** Một vòng: báo kết quả cũ, chọn các lượt tới hạn (theo thứ tự tín hiệu), giữ chỗ ở Worker nếu cần, gửi. */
  async tick(): Promise<void> {
    if (this.running) {
      this.again = true
      return
    }
    this.running = true
    try {
      do {
        this.again = false
        await this.round()
      } while (this.again)
    } catch (e) {
      this.o.log.error(`telegram: ${String(e).slice(0, 200)}`)
    } finally {
      this.running = false
    }
  }

  private async round(): Promise<void> {
    const now = this.now
    const w = this.o.worker()
    await this.report(w)
    this.cleanup(now)
    const due = this.o.db
      .prepare(
        `SELECT o.*, s.raw AS raw FROM tg_outbox o LEFT JOIN signals s ON s.id = o.signal_id
         WHERE o.state = 'pending' AND o.next_at <= ? ORDER BY o.signal_id ASC LIMIT 20`,
      )
      .all(now) as OutRow[]
    if (due.length === 0) return
    // Giữ thứ tự trong một nhóm: còn tin cũ hơn (chưa tới hạn thử lại) thì tin mới chờ, tối đa TG_ORDER_WAIT_SEC.
    const older = this.o.db.prepare("SELECT 1 AS x FROM tg_outbox WHERE chat = ? AND signal_id < ? AND state = 'pending' AND created >= ? LIMIT 1")
    const ready: OutRow[] = []
    const blocked = new Set<string>()
    for (const r of due) {
      if (r.raw === null) {
        this.set(r, { state: 'skipped', error: 'signal_deleted' }, now)
        continue
      }
      if (now - r.created > TG_MAX_AGE_SEC) {
        this.set(r, { state: 'expired', error: 'expired' }, now)
        continue
      }
      if (blocked.has(r.chat)) continue
      if (ready.some((x) => x.chat === r.chat)) {
        // Một nhóm một tin mỗi vòng, theo thứ tự tín hiệu: tin này đi ở vòng chạy lại ngay sau (tin trước đã có message_id để trả lời).
        this.again = true
        continue
      }
      if (older.get(r.chat, r.signal_id, now - TG_ORDER_WAIT_SEC)) {
        // Tin cũ hơn cùng nhóm còn chờ (đang hẹn thử lại): giữ thứ tự, tối đa TG_ORDER_WAIT_SEC.
        blocked.add(r.chat)
        continue
      }
      ready.push(r)
    }
    const remote = w ? ready.filter((r) => r.wid !== null) : []
    const claims = remote.length > 0 && w ? await this.claim(w, remote) : new Map<string, ClaimResult>()
    for (const r of ready) {
      let replyTo: number | null = null
      if (w && r.wid !== null) {
        if (claims === null) {
          // Không gọi được Worker: KHÔNG tự gửi (Worker có thể đang gửi thay). Worker tự gửi sau thời gian ân hạn nên không mất tin.
          this.set(r, { next_at: now + CLAIM_RETRY_SEC }, now)
          continue
        }
        const c = claims.get(`${r.wid}|${r.chat}`)
        if (!c) {
          this.set(r, { next_at: now + CLAIM_RETRY_SEC }, now)
          continue
        }
        if (!c.grant) {
          if (c.state === 'sent') {
            this.set(r, { state: 'remote', message_id: c.message_id ?? null, error: null }, now)
            if (c.message_id) this.remember(r, r.chat, c.message_id, now)
            this.entryDone(r, r.chat, c.message_id ?? null)
            continue
          }
          if (c.state === 'failed' || c.state === 'skipped') {
            // Worker đã quyết: bỏ vì chưa có mốc Entry, hoặc vì nhóm tắt loại tin này (msg-skip, Worker xét lúc nhận alert).
            this.set(r, { state: c.state, error: c.reason === TG_NO_ENTRY || c.reason === TG_SKIP_KIND ? c.reason : 'worker' }, now)
            if (c.reason === TG_NO_ENTRY) this.o.log.info(`telegram: bỏ tin cập nhật #${r.signal_id} ở ${r.chat}: nhóm chưa có tin Entry của lệnh này làm mốc`)
            continue
          }
          if (c.state === 'held' || c.state === 'wait') {
            this.set(r, { next_at: Math.max(now + 2, Number(c.retry_at) || 0) }, now)
            continue
          }
          // 'unknown': Worker không giữ lượt giao cho chat này (nhóm chỉ có ở VPS): VPS tự gửi một mình rồi báo để Worker có bản đồ trả lời.
          replyTo = this.replyLocal(r, r.signal_id, r.pkey, r.pbase)
        } else {
          // Worker giữ chỗ cho mình: Worker đã xét mốc Entry (bảng giao chung) nên VPS không xét lại.
          replyTo = typeof c.reply_to === 'number' ? c.reply_to : this.replyLocal(r, r.signal_id, r.pkey, r.pbase)
          await this.sendRow(r, replyTo, now, w, true)
          continue
        }
      } else {
        replyTo = this.replyLocal(r, r.signal_id, r.pkey, r.pbase)
      }
      await this.sendRow(r, replyTo, now, w, false)
    }
  }

  private async sendRow(r: OutRow, replyTo: number | null, now: number, w: WorkerLink | null, anchorChecked: boolean): Promise<void> {
    const toWorker = w !== null && r.wid !== null
    let route: TgRoute | undefined
    try {
      route = this.o.resolver.routes().find((x) => x.group === r.grp)
    } catch {
      route = undefined
    }
    if (!route) {
      // Nhóm vừa bị tắt/xóa ở VPS: nhả chỗ cho Worker quyết định (Worker cũng không còn nhóm này thì Worker bỏ).
      this.set(r, { state: 'skipped', error: 'no_route', report: toWorker ? JSON.stringify({ wid: r.wid, chat: r.chat, ok: false, error: 'release' }) : null }, now)
      return
    }
    // Nhóm tắt loại tin này (msg-skip). Có Worker giữ lượt giao thì Worker đã xét lúc nhận alert (anchorChecked = được Worker cấp chỗ):
    // chỉ một bên quyết để hai bản cấu hình lệch nhau vài giây cũng không làm vừa bỏ vừa gửi. Tin Entry không bao giờ bị bỏ.
    if (!anchorChecked && r.raw !== null && signalSkipped(route, r.raw, parseAlert(r.raw))) {
      this.set(r, { state: 'skipped', error: TG_SKIP_KIND }, now)
      this.o.log.info(`telegram: bỏ tín hiệu #${r.signal_id} ở ${r.chat}: nhóm tắt loại tin này`)
      return
    }
    if (r.kind === 'update' && route.needEntry !== false && !anchorChecked && replyTo === null) {
      // Nhóm chưa có tin Entry của lệnh này làm mốc: Entry còn đang gửi dở thì chờ; không có thì bỏ (không gửi tin TP/SL/30% "mồ côi").
      if (this.entryPendingLocal(r)) {
        this.set(r, { next_at: now + TG_ENTRY_RECHECK_SEC, error: 'wait_entry' }, now)
        return
      }
      this.set(r, { state: 'skipped', error: TG_NO_ENTRY, report: toWorker ? JSON.stringify({ wid: r.wid, chat: r.chat, ok: false, error: TG_NO_ENTRY }) : null }, now)
      this.o.log.info(`telegram: bỏ tin cập nhật #${r.signal_id} ở ${r.chat}: nhóm chưa có tin Entry của lệnh này làm mốc`)
      if (toWorker) await this.report(w)
      return
    }
    const parsed = parseAlert(r.raw as string)
    const text = formatSignal(r.raw as string, parsed, Math.max(0, now - r.created), route, r.created)
    if (text === null) {
      this.set(r, { state: 'skipped', error: 'unparsed' }, now)
      return
    }
    const reply = route.reply && r.kind === 'update' ? replyTo : null
    // Phần quản lý có thể đã đổi chat_id (nút Kiểm tra thấy nhóm lên siêu nhóm): gửi vào chat hiện hành, báo Worker theo khóa cũ + moved_to.
    let chat = route.chat
    let out: TgOutcome = await routeSend(this.f, route, chat, text, r.raw as string, parsed, reply)
    if (out.kind === 'migrate') {
      const newChat = out.chat
      this.o.log.info(`telegram: nhóm ${r.chat} đã lên siêu nhóm ${newChat}, gửi lại vào chat mới`)
      try {
        this.o.resolver.migrate(r.grp, newChat)
      } catch {
        /* phần quản lý sửa ở lần Kiểm tra sau */
      }
      this.o.db.prepare('UPDATE OR IGNORE tg_messages SET chat = ? WHERE chat = ?').run(newChat, chat)
      chat = newChat
      out = await routeSend(this.f, route, chat, text, r.raw as string, parsed, reply)
    }
    const moved = chat !== r.chat ? { moved_to: chat } : {}
    if (out.kind === 'ok') {
      this.sent++
      this.set(r, { state: 'sent', message_id: out.messageId, sent_chat: chat, error: null, report: toWorker ? JSON.stringify({ wid: r.wid, chat: r.chat, ok: true, message_id: out.messageId, ...moved }) : null }, now)
      this.remember(r, chat, out.messageId, now)
      this.entryDone(r, chat, out.messageId, route)
      this.o.log.info(`telegram: đã gửi tín hiệu #${r.signal_id} vào ${chat}${reply ? ` (trả lời tin ${reply})` : ''}`)
      if (toWorker) await this.report(w)
      return
    }
    if (out.kind === 'fatal' || out.kind === 'migrate') {
      const error = out.kind === 'fatal' ? out.error : 'migrate_loop'
      this.lastError = `telegram ${chat}: ${error}`
      this.o.log.warn(`telegram: không gửi được tín hiệu #${r.signal_id} vào ${chat}: ${error}`)
      this.set(r, { state: 'failed', error, tries: r.tries + 1, report: toWorker ? JSON.stringify({ wid: r.wid, chat: r.chat, ok: false, error }) : null }, now)
      if (toWorker) await this.report(w)
      return
    }
    const after = out.kind === 'retry' ? out.after : backoffSec(r.tries + 1)
    this.lastError = `telegram ${chat}: ${out.error}`
    this.set(r, { tries: r.tries + 1, next_at: now + after, error: out.error }, now)
  }

  /** Dọn mỗi giờ: lượt giao cũ hơn 7 ngày, bản đồ trả lời cũ hơn 30 ngày. */
  private cleanup(now: number): void {
    if (now - this.lastCleanup < 3600) return
    this.lastCleanup = now
    this.o.db.prepare("DELETE FROM tg_outbox WHERE created < ? AND report IS NULL AND state <> 'pending'").run(now - TG_DELIVERIES_KEEP_SEC)
    this.o.db.prepare('DELETE FROM tg_messages WHERE at < ?').run(now - TG_MESSAGES_KEEP_SEC)
  }

  /** Trạng thái Telegram của các tín hiệu (để giao diện hiện "đã gửi nhóm X"). */
  statusFor(signalIds: number[]): { signal_id: number; chat: string; state: string; message_id: number | null; error: string | null }[] {
    if (signalIds.length === 0) return []
    const q = signalIds.map(() => '?').join(',')
    return this.o.db.prepare(`SELECT signal_id, chat, state, message_id, error FROM tg_outbox WHERE signal_id IN (${q})`).all(...signalIds) as {
      signal_id: number
      chat: string
      state: string
      message_id: number | null
      error: string | null
    }[]
  }
}
