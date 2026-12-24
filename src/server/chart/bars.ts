import type { DatabaseSync } from 'node:sqlite'
import { type Bar, type BarsMeta, CHART_BARS, aggregateBars, bareSymbol, barsMetaOf, cleanBars, tfMinutes } from '../../shared/chart'

/**
 * Xin nến của EA để vẽ ảnh chart (bản 0.1.7, chart-capture). Đường đi (docs/PROTOCOL.md, "Nến cho ảnh chart"):
 *  Server tạo yêu cầu → trả `bars_req` trong câu trả lời /api/gw/ping của các terminal → Gateway chuyển thành dòng `C|id|SYM|TF|N`
 *  (chỉ cho EA đã báo `cap=bars`: MT5 0.10.0 / MT4 0.9.0) → EA gửi `bars=` ở lần hỏi kế tiếp → Gateway chuyển thành `bars` trong /api/gw/ping.
 * Terminal nào trả trước thì dùng; các câu trả lời sau cùng id bị bỏ. Không có EA nào trả trong thời gian chờ thì vẽ ảnh không có nến.
 * Nến cuối cùng nhận được mỗi symbol/khung được giữ trong bộ nhớ (dùng lại cho tín hiệu kế tiếp khi EA chậm) và lưu theo tín hiệu
 * (bảng chart_bars) để nút "Xem trước ảnh chart" vẽ lại đúng ảnh đã gửi.
 */

/** Một yêu cầu còn chờ hỏi EA tối đa chừng này (giây). */
const REQ_TTL_SEC = 20
/** Gửi lại dòng `C|` cho cùng terminal sau chừng này (giây) nếu chưa ai trả (câu trả lời có thể đã lạc). */
const RESEND_SEC = 3
/** Giữ nến theo tín hiệu chừng này (giây) cho nút xem trước. */
const KEEP_SEC = 3 * 86400

export type BarsReq = { id: number; symbol: string; tf: string; n: number }
export type BarsResult = {
  bars: Bar[]
  tfMin: number
  tid: string
  /** Số tài khoản của terminal đã trả (0.2.0, kiểm chéo / chọn tài khoản vẽ ảnh). */
  login?: string
  /** Giờ VPS lúc Server nhận (giây). */
  at: number
  /** 0.1.9: khung EA thật sự gửi (phút) và giờ mở nến cuối EA gửi (trước khi gộp), để kiểm nến đúng giờ. Vắng = nến đã lưu (đã kiểm). */
  srcMin?: number
  srcLast?: number
  /** Nến đã lưu: giờ tín hiệu theo đồng hồ của nến (đã bù lệch đồng hồ VPS − sàn). */
  sigAt?: number
  /** Thông tin `@` của EA mới (vắng = EA đời cũ). */
  meta?: BarsMeta
}

/**
 * Điều kiện đủ của một người chờ (0.2.0): `need` câu trả lời từ các terminal KHÁC nhau; `main` = phải có câu của tài khoản này;
 * `among` = phải có câu của ít nhất một tài khoản trong danh sách (kiểm chéo); `all` = chờ mọi terminal đang hỏi (nút Kiểm tra nến).
 */
export type BarsWant = { need: number; main?: string; among?: string[]; all?: boolean }
type Waiter = BarsWant & { resolve: (r: BarsResult[]) => void }

type Pending = BarsReq & {
  created: number
  sent: Map<string, number>
  done: boolean
  waiters: Waiter[]
  timers: NodeJS.Timeout[]
  errors: string[]
  /** Câu trả lời theo terminal (mỗi terminal một câu). */
  answers: Map<string, BarsResult>
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chart_bars (
  signal_id INTEGER PRIMARY KEY,   -- signals.id (tin Entry)
  tf_min INTEGER NOT NULL,         -- khung (phút) của nến đã gộp
  bars_json TEXT NOT NULL,         -- [[t,o,h,l,c],...] giờ UTC
  src TEXT,                        -- terminal đã trả
  at INTEGER NOT NULL
);
-- 0.1.8 (chart-style): mỗi nhóm chọn được khung nến riêng → lưu nến theo (tín hiệu, khung). Bảng cũ chỉ còn để đọc.
CREATE TABLE IF NOT EXISTS chart_bars_tf (
  signal_id INTEGER NOT NULL,
  tf_min INTEGER NOT NULL,
  bars_json TEXT NOT NULL,
  src TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (signal_id, tf_min)
);`
/** 0.1.9: giờ tín hiệu theo đồng hồ của nến (bảng có từ 0.1.8 nên thêm cột, có rồi thì bỏ qua). */
const ADD_SIG_AT = 'ALTER TABLE chart_bars_tf ADD COLUMN sig_at INTEGER'
/**
 * 0.2.1: `ok` = 1 khi nến đã qua chốt chặn của bản này (có kiểm lỗ lịch sử); `login`/`src_min` = terminal và khung EA thật sự gửi.
 * Nến lưu bởi bản cũ (0.1.8 lưu cả nến chưa kiểm, VD ảnh #1354 có lỗ 13:05 → 14:45) không bao giờ được dùng lại.
 */
const ADD_COLS = ['ALTER TABLE chart_bars_tf ADD COLUMN ok INTEGER', 'ALTER TABLE chart_bars_tf ADD COLUMN login TEXT', 'ALTER TABLE chart_bars_tf ADD COLUMN src_min INTEGER']

export class ChartBars {
  private seq: number
  private pending = new Map<number, Pending>()
  private cache = new Map<string, BarsResult>()
  /** Đếm để hiện/ghi log. */
  answered = 0
  lastError = ''

  constructor(
    private readonly o: {
      db: DatabaseSync
      clock?: () => number
      /** Báo Gateway có thứ mới cho EA (GwVersion.bump) để EA hỏi nhanh lấy dòng `C|` ngay. */
      bump?: () => void
    },
  ) {
    o.db.exec(SCHEMA)
    for (const q of [ADD_SIG_AT, ...ADD_COLS]) {
      try {
        o.db.exec(q)
      } catch {
        /* cột đã có */
      }
    }
    // id mới sau mỗi lần chạy lại (EA nhớ vài id đã trả và bỏ qua yêu cầu lặp id).
    this.seq = (Date.now() % 1_000_000_000) * 10
  }

  private get now(): number {
    return (this.o.clock ?? (() => Math.floor(Date.now() / 1000)))()
  }

  private key(symbol: string, tf: string): string {
    return `${bareSymbol(symbol)}|${tfMinutes(tf) ?? tf.toUpperCase()}`
  }

  /** Nến đã có trong bộ nhớ cho symbol/khung này, nếu còn mới (tuổi ≤ maxAgeSec). */
  cached(symbol: string, tf: string, maxAgeSec: number): BarsResult | null {
    const r = this.cache.get(this.key(symbol, tf))
    return r && this.now - r.at <= maxAgeSec ? r : null
  }

  /**
   * Xin `n` nến của symbol/khung, chờ tối đa `waitMs`. null = không EA nào trả kịp (hoặc EA báo lỗi). Gộp các yêu cầu trùng còn chờ.
   * Không bao giờ ném lỗi.
   */
  fetch(symbol: string, tf: string, waitMs: number, n = CHART_BARS): Promise<BarsResult | null> {
    return this.fetchMany(symbol, tf, waitMs, { need: 1 }, n).then((r) => r[0] ?? null)
  }

  /**
   * 0.2.0 (kiểm chéo): xin nến và chờ câu trả lời của `need` terminal KHÁC nhau (có `main` thì phải có tài khoản đó), tối đa `waitMs`.
   * Hết giờ thì trả những câu đã có (có thể ít hơn `need`, hoặc rỗng). Không bao giờ ném lỗi.
   */
  fetchMany(symbol: string, tf: string, waitMs: number, want: BarsWant, n = CHART_BARS): Promise<BarsResult[]> {
    const sym = bareSymbol(symbol)
    const t = String(tf ?? '').trim().toUpperCase()
    if (!sym || !/^[A-Z0-9]{1,8}$/.test(t)) return Promise.resolve([])
    const now = this.now
    let p = [...this.pending.values()].find((x) => !x.done && x.symbol === sym && x.tf === t && now - x.created < REQ_TTL_SEC)
    if (p && p.n < n) p = undefined // cần nhiều nến hơn yêu cầu đang chờ: xin riêng
    if (!p) {
      p = { id: ++this.seq, symbol: sym, tf: t, n: Math.max(1, Math.min(300, Math.floor(n))), created: now, sent: new Map(), done: false, waiters: [], timers: [], errors: [], answers: new Map() }
      this.pending.set(p.id, p)
      this.prune(now)
      try {
        this.o.bump?.()
      } catch {
        /* báo Gateway lỗi không làm hỏng việc xin nến */
      }
    }
    const req = p
    return new Promise((resolve) => {
      let settled = false
      const w: Waiter = {
        need: Math.max(1, Math.floor(want.need)),
        ...(want.main ? { main: want.main } : {}),
        ...(want.among && want.among.length > 0 ? { among: [...want.among] } : {}),
        ...(want.all ? { all: true } : {}),
        resolve: (r) => {
          if (settled) return
          settled = true
          resolve(r)
        },
      }
      req.waiters.push(w)
      // Đã đủ (yêu cầu dùng chung với người chờ trước) thì trả ngay.
      if (this.satisfied(req, w)) return this.settle(req, w)
      const tm = setTimeout(() => this.settle(req, w), Math.max(0, waitMs))
      tm.unref?.()
      req.timers.push(tm)
    })
  }

  private satisfied(p: Pending, w: Waiter): boolean {
    if (w.all) return false // chờ tới hết giờ: mọi terminal đang kết nối đều kịp trả
    if (p.answers.size < w.need) return false
    const got = [...p.answers.values()]
    if (w.main && !got.some((a) => a.login === w.main)) return false
    if (w.among && !got.some((a) => a.login !== undefined && w.among?.includes(a.login) && a.login !== w.main)) return false
    return true
  }

  /** Trả cho một người chờ (câu của `main` đứng đầu); hết người chờ thì đóng yêu cầu. */
  private settle(p: Pending, w: Waiter): void {
    const all = [...p.answers.values()]
    const out = w.main ? [...all.filter((a) => a.login === w.main), ...all.filter((a) => a.login !== w.main)] : all
    w.resolve(out)
    p.waiters = p.waiters.filter((x) => x !== w)
    if (p.waiters.length === 0 && p.answers.size > 0) this.close(p)
  }

  private close(p: Pending): void {
    p.done = true
    for (const t of p.timers) clearTimeout(t)
    this.pending.delete(p.id)
  }

  /** Các yêu cầu cần gửi cho terminal này trong câu trả lời /api/gw/ping (`bars_req`). Gateway tự lọc EA chưa hỗ trợ. */
  forTerminal(tid: string): BarsReq[] {
    const now = this.now
    const out: BarsReq[] = []
    for (const p of this.pending.values()) {
      if (p.done || now - p.created >= REQ_TTL_SEC || p.answers.has(tid)) continue
      const last = p.sent.get(tid)
      if (last !== undefined && now - last < RESEND_SEC) continue
      p.sent.set(tid, now)
      out.push({ id: p.id, symbol: p.symbol, tf: p.tf, n: p.n })
      if (out.length >= 4) break
    }
    return out
  }

  /** Có yêu cầu nào còn chờ không (để Gateway biết có gì mới). */
  hasPending(): boolean {
    const now = this.now
    return [...this.pending.values()].some((p) => !p.done && now - p.created < REQ_TTL_SEC)
  }

  /** Nhận `bars` Gateway chuyển lên (`login` = tài khoản của terminal). Trả true nếu câu trả lời được dùng. */
  accept(tid: string, raw: unknown, login?: string): boolean {
    if (!raw || typeof raw !== 'object') return false
    const b = raw as { id?: unknown; tf_min?: unknown; items?: unknown; error?: unknown; meta?: unknown }
    if (!Number.isSafeInteger(b.id)) return false
    const p = this.pending.get(b.id as number)
    if (!p || p.done || p.answers.has(tid)) return false
    if (typeof b.error === 'string') {
      p.errors.push(`${tid}: ${b.error.slice(0, 24)}`)
      this.lastError = `nến ${p.symbol} ${p.tf}: ${p.errors[p.errors.length - 1]}`
      return false
    }
    const srcMin = Number(b.tf_min)
    const want = tfMinutes(p.tf)
    const bars = cleanBars(b.items)
    if (!Number.isInteger(srcMin) || srcMin <= 0 || bars.length === 0) return false
    const agg = want !== null && want > srcMin && want % srcMin === 0 ? aggregateBars(bars, srcMin, want) : bars
    const meta = barsMetaOf(b.meta)
    const res: BarsResult = {
      bars: agg.slice(-Math.max(p.n, 1)),
      tfMin: want !== null && want % srcMin === 0 ? want : srcMin,
      tid,
      ...(login && /^\d{1,20}$/.test(login) ? { login } : {}),
      at: this.now,
      srcMin,
      srcLast: (bars[bars.length - 1] as Bar).t,
      ...(meta ? { meta } : {}),
    }
    this.answered++
    p.answers.set(tid, res)
    this.cache.set(this.key(p.symbol, p.tf), res)
    for (const w of [...p.waiters]) if (this.satisfied(p, w)) this.settle(p, w)
    // Không ai chờ nữa (đều đã nhận đủ): đóng yêu cầu.
    if (p.waiters.length === 0) this.close(p)
    return true
  }

  /** Lưu nến dùng cho ảnh của một tín hiệu theo khung (nút xem trước vẽ lại đúng ảnh). */
  remember(signalId: number, r: BarsResult, sigAt?: number): void {
    this.o.db
      .prepare('INSERT OR REPLACE INTO chart_bars_tf (signal_id, tf_min, bars_json, src, at, sig_at, ok, login, src_min) VALUES (?,?,?,?,?,?,1,?,?)')
      .run(signalId, r.tfMin, JSON.stringify(r.bars.map((x) => [x.t, x.o, x.h, x.l, x.c])), r.tid.slice(0, 64), this.now, sigAt ?? null, r.login ?? null, r.srcMin ?? r.tfMin)
    this.o.db.prepare('DELETE FROM chart_bars_tf WHERE at < ?').run(this.now - KEEP_SEC)
    this.o.db.prepare('DELETE FROM chart_bars WHERE at < ?').run(this.now - KEEP_SEC)
  }

  /**
   * Nến đã lưu cho tín hiệu (null = chưa có). `tf` = khung muốn (vắng = bất kỳ khung nào đã lưu, ưu tiên bản mới).
   * 0.2.1: chỉ nến đã qua chốt chặn của bản 0.2.1 trở lên (`ok = 1`); nến bản cũ lưu (kể cả bảng `chart_bars` của 0.1.7) bị bỏ qua.
   */
  stored(signalId: number, tf?: string): BarsResult | null {
    const want = tf === undefined ? null : tfMinutes(tf)
    if (tf !== undefined && want === null) return null
    type R = { tf_min: number; bars_json: string; src: string | null; at: number; sig_at: number | null; login: string | null; src_min: number | null }
    const cols = 'tf_min, bars_json, src, at, sig_at, login, src_min'
    const r = (want === null
      ? this.o.db.prepare(`SELECT ${cols} FROM chart_bars_tf WHERE signal_id = ? AND ok = 1 ORDER BY at DESC LIMIT 1`).get(signalId)
      : this.o.db.prepare(`SELECT ${cols} FROM chart_bars_tf WHERE signal_id = ? AND tf_min = ? AND ok = 1`).get(signalId, want)) as R | undefined
    if (!r) return null
    try {
      const bars = cleanBars(JSON.parse(r.bars_json))
      if (bars.length === 0) return null
      return {
        bars,
        tfMin: r.tf_min,
        tid: r.src ?? '',
        at: r.at,
        ...(typeof r.sig_at === 'number' ? { sigAt: r.sig_at } : {}),
        ...(r.login ? { login: r.login } : {}),
        ...(typeof r.src_min === 'number' ? { srcMin: r.src_min } : {}),
      }
    } catch {
      return null
    }
  }

  /** Nến của ảnh gần nhất đã vẽ (bảng "Terminal lấy nến": "Ảnh gần nhất lấy nến của …"). */
  lastUsed(): { signal: number; tfMin: number; tid: string; login: string; srcMin: number; at: number } | null {
    const r = this.o.db.prepare('SELECT signal_id, tf_min, src, login, src_min, at FROM chart_bars_tf WHERE ok = 1 ORDER BY at DESC LIMIT 1').get() as
      | { signal_id: number; tf_min: number; src: string | null; login: string | null; src_min: number | null; at: number }
      | undefined
    return r ? { signal: r.signal_id, tfMin: r.tf_min, tid: r.src ?? '', login: r.login ?? '', srcMin: r.src_min ?? r.tf_min, at: r.at } : null
  }

  private prune(now: number): void {
    for (const [id, p] of this.pending) {
      if (now - p.created < REQ_TTL_SEC * 3) continue
      for (const t of p.timers) clearTimeout(t)
      for (const w of p.waiters.splice(0)) w.resolve([...p.answers.values()])
      this.pending.delete(id)
    }
  }
}
