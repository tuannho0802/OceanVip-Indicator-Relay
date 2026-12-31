import type { IncomingMessage, ServerResponse } from 'node:http'
import { SKEW_SEC, verifyBody } from '../shared/hmac'
import {
  AUTO_FORGET_DEFAULT_DAYS,
  AUTO_FORGET_MAX_DAYS,
  type Board,
  type GwFacts,
  type Mt4Facts,
  TERM_DELETE_MIN_SEC,
  TERM_ONLINE_SEC,
  type TermFacts,
  fmtAgo,
  isProblemResult,
  termBoard,
} from '../shared/term-health'
import type { Store } from './db'
import type { EaFlags } from './health'
import type { Logger } from './log'

/**
 * Bảng tình trạng terminal + xóa terminal đã mất kết nối + tự xử lý việc hay gặp (bản 0.2.4, terminal-health).
 *
 *  - GET  /api/terms              (chỉ từ chính VPS) bảng đầy đủ: từng terminal đang nối/mất, lỗi đang gặp, cách sửa, bản cài tự làm gì.
 *  - POST /api/terms/delete       (chỉ từ chính VPS) {tid}: xóa terminal ĐÃ MẤT KẾT NỐI ít nhất TERM_DELETE_MIN_SEC giây; đang nối thì từ chối.
 *  - PATCH /api/terms             (chỉ từ chính VPS) {forgetDays}: tự gỡ terminal im lặng quá N ngày (0 = tắt).
 *  - POST /api/terms/remote       (trang Worker, ký HMAC bằng khóa riêng của VPS như /api/chart/remote) {op: 'board'|'delete'|'set'}.
 *
 * Xóa xong, tài khoản không còn terminal nào được báo lên Worker (`removed` trong /api/accounts) để Worker gỡ khỏi tab Bật/tắt EA.
 * EA nối lại thì terminal tự hiện lại (như terminal mới, không phát lại tín hiệu cũ), cài đặt riêng của tài khoản vẫn còn.
 *
 * Tự xử lý (mỗi 15 giây): đếm số lần rớt từng terminal (hay rớt thì bảng báo), terminal MT4 vừa rớt thì gọi ngay lượt tự kiểm cổng 80
 * (không đợi nhịp 2 phút), và tự gỡ terminal im lặng quá N ngày (mặc định 7). Bật lại Gateway khi nó tắt là việc của bộ canh Gateway
 * (gw-watchdog, 0.2.4): bảng chỉ hiện trạng thái của nó.
 */

export const META_KEY = 'term_health'
export const TICK_MS = 15_000
/** Hai lần gọi sớm lượt tự kiểm cổng 80 cách nhau ít nhất chừng này giây. */
export const MT4_NUDGE_GAP_SEC = 60
/** Tài khoản đã gỡ chờ báo Worker tối đa chừng này giây (Worker đời cũ không xác nhận thì thôi). */
export const REMOVED_KEEP_SEC = 7 * 86400

type Saved = {
  forgetDays: number
  /** tid → các mốc rớt (giây) trong 24 giờ qua. */
  drops: Record<string, number[]>
  /** tid → lượt trước đang nối không (để biết lúc rớt). */
  was: Record<string, boolean>
  /** Tài khoản đã gỡ hết terminal, chờ Worker xác nhận đã gỡ. */
  removed: { login: string; at: number }[]
  /** Các lần xóa gần đây (hiện ở cuối bảng). */
  log: { tid: string; login: string | null; at: number; by: 'local' | 'worker' | 'auto'; silentSec: number }[]
  lastNudge: number
}

type HttpHelpers = { json: (res: ServerResponse, code: number, body: unknown) => void; readBody: (req: IncomingMessage, max?: number) => Promise<string>; local: boolean }

export type TermHealthOptions = {
  store: Store
  log: Logger
  /** Giây. */
  clock: () => number
  /** EA nào trả nến / MT4 hay MT5 (app.ts termCaps). */
  caps: () => Map<string, { bars: boolean; platform: 'MT4' | 'MT5' | '' }>
  flags: EaFlags
  /** Gateway báo Server lần cuối (app.ts gwLink). */
  gwLink: () => { at: number; port: number; error: string }
  /** Tình trạng đường cổng 80 cho MT4 (mt4Port.view()). */
  mt4: () => Mt4Facts | null
  /** Gọi ngay một lượt tự kiểm/sửa cổng 80 (mt4Port.tick). */
  mt4Nudge?: () => Promise<unknown>
  /** Bộ canh Gateway (gateway-crash 0.2.4): có thì bảng hiện số lần tự bật lại. */
  gwWatch?: () => GwFacts['watch']
  /** Khóa riêng của VPS để kiểm chữ ký trang Worker. */
  syncKey: () => string
  /** Vừa gỡ một tài khoản (không còn terminal nào): báo Worker sớm. */
  onRemoved?: () => void
  /** Vừa xóa một terminal: dọn bộ nhớ tạm theo tid (termCaps, eaFlags). */
  onDeleted?: (tid: string) => void
  intervalMs?: number
}

const clampDays = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v.trim()) : v
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > AUTO_FORGET_MAX_DAYS) return null
  return n
}

export class TermHealth {
  private timer: NodeJS.Timeout | null = null
  private readonly startedAt: number
  private s: Saved

  constructor(private readonly o: TermHealthOptions) {
    this.startedAt = o.clock()
    this.s = this.load()
  }

  private get now(): number {
    return this.o.clock()
  }

  private load(): Saved {
    const d: Saved = { forgetDays: AUTO_FORGET_DEFAULT_DAYS, drops: {}, was: {}, removed: [], log: [], lastNudge: 0 }
    try {
      const j = JSON.parse(this.o.store.getMeta(META_KEY) ?? '{}') as Partial<Saved>
      return {
        forgetDays: clampDays(j.forgetDays) ?? d.forgetDays,
        drops: j.drops && typeof j.drops === 'object' ? j.drops : {},
        was: j.was && typeof j.was === 'object' ? j.was : {},
        removed: Array.isArray(j.removed) ? j.removed.filter((x) => x && typeof x.login === 'string' && typeof x.at === 'number') : [],
        log: Array.isArray(j.log) ? j.log.slice(-20) : [],
        lastNudge: Number(j.lastNudge) || 0,
      }
    } catch {
      return d
    }
  }

  private save(): void {
    this.o.store.setMeta(META_KEY, JSON.stringify(this.s))
  }

  get forgetDays(): number {
    return this.s.forgetDays
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick().catch((e) => this.o.log.warn(`terminal: tự kiểm lỗi ${String((e as Error)?.message ?? e).slice(0, 160)}`)), this.o.intervalMs ?? TICK_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Một lượt: đếm rớt, gọi sớm tự kiểm cổng 80 khi MT4 vừa rớt, tự gỡ terminal im lặng quá lâu. Trả việc đã làm (cho test). */
  async tick(): Promise<{ drops: string[]; nudged: boolean; forgot: string[] }> {
    const now = this.now
    const before = JSON.stringify(this.s)
    const caps = this.o.caps()
    const dropped: string[] = []
    const live = new Set<string>()
    for (const t of this.o.store.terminals()) {
      live.add(t.tid)
      const on = now - t.last_seen <= TERM_ONLINE_SEC
      const was = this.s.was[t.tid]
      if (was === true && !on) {
        const list = (this.s.drops[t.tid] ?? []).filter((x) => now - x <= 86400)
        list.push(now)
        this.s.drops[t.tid] = list.slice(-50)
        dropped.push(t.tid)
        this.o.log.info(`terminal: ${t.tid} mất kết nối (ping cuối ${fmtAgo(now - t.last_seen)} trước)`)
      } else if (was === false && on) this.o.log.info(`terminal: ${t.tid} đã kết nối lại`)
      this.s.was[t.tid] = on
    }
    for (const k of Object.keys(this.s.was)) if (!live.has(k)) delete this.s.was[k]
    for (const [k, v] of Object.entries(this.s.drops)) {
      const keep = v.filter((x) => now - x <= 86400)
      if (!live.has(k) || keep.length === 0) delete this.s.drops[k]
      else this.s.drops[k] = keep
    }
    // MT4 vừa rớt: hay do đường cổng 80 chết. Kiểm ngay (lượt tự kiểm tự quyết có sửa không, giữ giãn cách 15 phút giữa hai lần sửa).
    let nudged = false
    if (this.o.mt4Nudge && dropped.some((tid) => caps.get(tid)?.platform === 'MT4') && now - this.s.lastNudge >= MT4_NUDGE_GAP_SEC) {
      this.s.lastNudge = now
      nudged = true
      try {
        const r = await this.o.mt4Nudge()
        this.o.log.info(`terminal: MT4 vừa rớt, đã kiểm ngay đường cổng 80 (${String(r)})`)
      } catch (e) {
        this.o.log.warn(`terminal: kiểm cổng 80 lỗi ${String((e as Error)?.message ?? e).slice(0, 120)}`)
      }
    }
    // Tự gỡ terminal im lặng quá N ngày.
    const forgot: string[] = []
    if (this.s.forgetDays > 0) {
      const cut = this.s.forgetDays * 86400
      for (const t of this.o.store.terminals()) if (now - t.last_seen >= cut) {
        const r = this.remove(t.tid, 'auto')
        if (r.ok) forgot.push(t.tid)
      }
    }
    // Tài khoản đã gỡ mà EA nối lại (có terminal mới cùng tài khoản) thì thôi báo gỡ; quá hạn thì bỏ.
    this.s.removed = this.s.removed.filter((x) => now - x.at <= REMOVED_KEEP_SEC && !this.o.store.loginInUse(x.login))
    if (JSON.stringify(this.s) !== before) this.save()
    return { drops: dropped, nudged, forgot }
  }

  /** Dữ liệu từng terminal cho bảng. */
  facts(): TermFacts[] {
    const now = this.now
    const caps = this.o.caps()
    const db = this.o.store.db
    const q = db.prepare('SELECT signal_id, result, at FROM deliveries WHERE tid = ? AND at > ? ORDER BY at DESC LIMIT 80')
    return this.o.store.terminals().map((t) => {
      const c = caps.get(t.tid)
      const f = this.o.flags.get(t.tid)
      const sw = this.o.store.getSwitch(t.login)
      const pr = this.o.store.getParams(t.login)
      let lastProblem: TermFacts['last_problem'] = null
      let lastGood: number | null = null
      for (const d of q.all(t.tid, now - 86400) as { signal_id: number; result: string; at: number }[]) {
        if (lastProblem === null && isProblemResult(d.result)) lastProblem = { result: d.result, at: d.at, signal: d.signal_id }
        if (lastGood === null && /^(opened|pending)/.test(d.result)) lastGood = d.at
        if (lastProblem && lastGood !== null) break
      }
      let dailyStop = false
      try {
        dailyStop = !!t.setup && (JSON.parse(t.setup) as Record<string, string>).DailyStop === '1'
      } catch {
        dailyStop = false
      }
      return {
        rid: (t as { rid?: number }).rid ?? 0,
        tid: t.tid,
        login: t.login,
        server: t.server,
        ea_ver: t.ea_ver,
        first_seen: t.first_seen,
        last_seen: t.last_seen,
        platform: c?.platform ?? '',
        bars_cap: c ? c.bars : null,
        flags: f ? { algo: f.algo, conn: f.conn, at: f.at } : null,
        remote_off: sw !== undefined && sw.enabled === 0,
        daily_stop: dailyStop,
        params: pr && pr.rev > 0 ? { rev: pr.rev, applied: pr.ea_rev >= pr.rev, since: pr.updated } : null,
        last_problem: lastProblem,
        last_good_at: lastGood,
        drops24h: (this.s.drops[t.tid] ?? []).filter((x) => now - x <= 86400).length,
      }
    })
  }

  board(): Board & { forgetDays: number; recent: Saved['log']; deleteMinSec: number } {
    const now = this.now
    const gl = this.o.gwLink()
    let watch: GwFacts['watch'] = null
    try {
      watch = this.o.gwWatch?.() ?? null
    } catch {
      watch = null
    }
    let mt4: Mt4Facts | null = null
    try {
      mt4 = this.o.mt4()
    } catch {
      mt4 = null
    }
    const gw: GwFacts = { reportAgoSec: gl.at > 0 ? Math.max(0, now - gl.at) : null, port: gl.port || null, error: gl.error, serverUpSec: now - this.startedAt, watch }
    return { ...termBoard(now, this.facts(), gw, mt4), forgetDays: this.s.forgetDays, recent: this.s.log.slice(-10).reverse(), deleteMinSec: TERM_DELETE_MIN_SEC }
  }

  /** Xóa một terminal (chỉ khi đã mất kết nối đủ lâu). */
  remove(tid: string, by: 'local' | 'worker' | 'auto'): { ok: true; login: string | null; login_gone: boolean } | { ok: false; error: string; message: string } {
    const now = this.now
    const t = this.o.store.terminals().find((x) => x.tid === tid)
    if (!t) return { ok: false, error: 'not_found', message: 'Không có terminal này (có thể đã xóa rồi).' }
    const silent = now - t.last_seen
    if (silent <= TERM_ONLINE_SEC) return { ok: false, error: 'online', message: 'Terminal đang kết nối: chỉ xóa được terminal đã mất kết nối.' }
    if (silent < TERM_DELETE_MIN_SEC) return { ok: false, error: 'too_soon', message: `Terminal vừa mất kết nối ${fmtAgo(silent)}: chờ đủ ${TERM_DELETE_MIN_SEC} giây rồi xóa.` }
    this.o.store.deleteTerminal(tid)
    try {
      this.o.store.db.prepare('DELETE FROM lat_term WHERE tid = ?').run(tid)
    } catch {
      /* chưa có bảng số đo */
    }
    delete this.s.was[tid]
    delete this.s.drops[tid]
    try {
      this.o.onDeleted?.(tid)
    } catch {
      /* dọn bộ nhớ tạm không được làm hỏng việc xóa */
    }
    const gone = !!t.login && !this.o.store.loginInUse(t.login)
    if (gone && t.login) {
      this.s.removed = [...this.s.removed.filter((x) => x.login !== t.login), { login: t.login, at: now }]
    }
    this.s.log = [...this.s.log, { tid, login: t.login, at: now, by, silentSec: silent }].slice(-20)
    this.save()
    this.o.log.info(`terminal: đã xóa ${tid} (${by === 'auto' ? `tự gỡ, im lặng ${fmtAgo(silent)}` : by === 'worker' ? 'bấm ở trang Worker' : 'bấm ở trang Cài đặt'})${gone ? `; tài khoản ${t.login} không còn terminal nào, báo Worker gỡ` : ''}`)
    if (gone) {
      try {
        this.o.onRemoved?.()
      } catch {
        /* lần báo sau gửi */
      }
    }
    return { ok: true, login: t.login, login_gone: gone }
  }

  setForgetDays(v: unknown): { ok: true; forgetDays: number } | { ok: false; message: string } {
    const n = clampDays(v)
    if (n === null) return { ok: false, message: `Số ngày tự gỡ phải là số nguyên từ 0 đến ${AUTO_FORGET_MAX_DAYS} (0 = không tự gỡ).` }
    if (n !== this.s.forgetDays) {
      this.s.forgetDays = n
      this.save()
      this.o.log.info(`terminal: tự gỡ terminal im lặng ${n > 0 ? `quá ${n} ngày` : 'đã TẮT'}`)
    }
    return { ok: true, forgetDays: n }
  }

  /** Tài khoản đã gỡ chờ báo Worker (đi kèm /api/accounts). */
  removedLogins(): string[] {
    return this.s.removed.filter((x) => !this.o.store.loginInUse(x.login)).map((x) => x.login)
  }

  /** Worker xác nhận đã gỡ các tài khoản này. */
  removedAck(logins: readonly string[]): void {
    if (logins.length === 0) return
    const n = this.s.removed.length
    this.s.removed = this.s.removed.filter((x) => !logins.includes(x.login))
    if (this.s.removed.length !== n) this.save()
  }

  async http(req: IncomingMessage, res: ServerResponse, p: string, h: HttpHelpers): Promise<boolean> {
    if (p !== '/api/terms' && !p.startsWith('/api/terms/')) return false
    const m = req.method ?? 'GET'
    if (p === '/api/terms/remote') {
      if (m !== 'POST') return h.json(res, 405, { error: 'method_not_allowed' }), true
      const key = this.o.syncKey()
      if (!key) return h.json(res, 503, { error: 'worker_disabled' }), true
      let raw: string
      try {
        raw = await h.readBody(req, 2048)
      } catch {
        return h.json(res, 413, { error: 'too_large' }), true
      }
      const ts = Number(req.headers['x-ocean-ts'])
      if (!Number.isInteger(ts) || Math.abs(this.now - ts) > SKEW_SEC) return h.json(res, 401, { error: 'bad_time' }), true
      if (!(await verifyBody(key, ts, raw, String(req.headers['x-ocean-sig'] ?? '')))) return h.json(res, 401, { error: 'bad_sig' }), true
      let b: { op?: unknown; tid?: unknown; forgetDays?: unknown }
      try {
        b = JSON.parse(raw) as typeof b
      } catch {
        return h.json(res, 400, { error: 'bad_json' }), true
      }
      if (b?.op === 'board') return h.json(res, 200, this.board()), true
      if (b?.op === 'delete') {
        const r = this.remove(String(b.tid ?? '').slice(0, 64), 'worker')
        return h.json(res, r.ok ? 200 : 409, { ...r, board: this.board() }), true
      }
      if (b?.op === 'set') {
        const r = this.setForgetDays(b.forgetDays)
        return h.json(res, r.ok ? 200 : 400, { ...r, board: this.board() }), true
      }
      return h.json(res, 400, { error: 'bad_op' }), true
    }
    if (!h.local) return h.json(res, 403, { error: 'local_only' }), true
    if (m === 'GET' && p === '/api/terms') return h.json(res, 200, this.board()), true
    // Như trang Cài đặt: thay đổi phải kèm header riêng + JSON (trình duyệt buộc preflight, trang lạ không gọi lén được).
    if (req.headers['x-ocean-setup'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json')) return h.json(res, 400, { error: 'bad_request' }), true
    let b: Record<string, unknown> = {}
    try {
      b = JSON.parse((await h.readBody(req, 2048)) || '{}') as Record<string, unknown>
    } catch {
      return h.json(res, 400, { error: 'bad_json' }), true
    }
    if (m === 'POST' && p === '/api/terms/delete') {
      const r = this.remove(String(b.tid ?? '').slice(0, 64), 'local')
      return h.json(res, r.ok ? 200 : 409, { ...r, board: this.board() }), true
    }
    if (m === 'PATCH' && p === '/api/terms') {
      const r = this.setForgetDays(b.forgetDays)
      return h.json(res, r.ok ? 200 : 400, { ...r, board: this.board() }), true
    }
    return h.json(res, 404, { error: 'not_found' }), true
  }
}
