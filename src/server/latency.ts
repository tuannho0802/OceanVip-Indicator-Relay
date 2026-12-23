import type { DatabaseSync } from 'node:sqlite'
import { type LatItem, LAT_MAX_ITEMS, type Quant, SKEW_STALE_SEC, type SkewLevel, isFillResult, quantiles, skewLevel } from '../shared/latency'
import type { Logger } from './log'

/**
 * Sổ độ trễ từng chặng trên VPS (đồng hồ của VPS, đơn vị ms) + ước lượng lệch giờ với Worker.
 *
 *  - lat_sig: mỗi tín hiệu một dòng, ghi lúc VPS nhận (`vps_ms`), đến bằng đường nào (push / pull / hook) và chặng Worker → VPS (`wv_ms`,
 *    đã trừ lệch giờ ước lượng; chỉ có khi Worker gửi kèm `wt` = giờ Worker nhận webhook).
 *  - lat_term: mỗi (tín hiệu, terminal) một dòng: lúc Server giao tín hiệu cho EA trong phản hồi ping (`pick_ms`) và lúc EA báo đã vào lệnh
 *    (`fill_ms`, = lúc Server nhận ack `opened:*` / `partial:*`; ack đi kèm nhịp ping kế tiếp của EA nên số này gồm cả chu kỳ ping).
 *
 * Bảng riêng, tạo bằng CREATE TABLE IF NOT EXISTS (không tăng phiên bản schema của Store, tránh đụng các phần khác).
 * Báo cáo gửi ngược về Worker đi kèm phản hồi /api/ingest và thân /api/ack: không tốn request Worker nào.
 */

const SCHEMA = `
CREATE TABLE IF NOT EXISTS lat_sig (
  signal_id INTEGER PRIMARY KEY,         -- signals.id của Server
  wid INTEGER,                           -- signals.id của Worker (NULL = webhook gọi thẳng vào VPS)
  via TEXT NOT NULL,                     -- push | pull | hook
  vps_ms INTEGER NOT NULL,               -- ms Unix (giờ VPS) lúc Server nhận
  wv_ms INTEGER,                         -- chặng Worker nhận → VPS nhận (ms), đã trừ lệch giờ ước lượng
  reported INTEGER NOT NULL DEFAULT 0    -- 1 = đã báo số đo EA về Worker
);
CREATE INDEX IF NOT EXISTS lat_sig_time ON lat_sig (vps_ms);
CREATE INDEX IF NOT EXISTS lat_sig_report ON lat_sig (reported, signal_id);
CREATE TABLE IF NOT EXISTS lat_term (
  signal_id INTEGER NOT NULL,
  tid TEXT NOT NULL,
  pick_ms INTEGER,                       -- ms Unix lúc Server giao tín hiệu cho terminal (lần đầu)
  fill_ms INTEGER,                       -- ms Unix lúc EA báo đã vào lệnh (lần đầu)
  PRIMARY KEY (signal_id, tid)
);`

/** Báo về Worker khi đã có giờ khớp lệnh, hoặc khi tín hiệu đã cũ chừng này (EA không vào lệnh: lọc symbol, tắt, quá hạn...). */
export const LAT_REPORT_AFTER_MS = 120_000
/** Giữ số đo chừng này rồi xóa. */
export const LAT_KEEP_MS = 7 * 86_400_000
/** Thống kê trên giao diện: cửa sổ 24 giờ, tính lại tối đa mỗi chừng này ms. */
const SUMMARY_WINDOW_MS = 86_400_000
const SUMMARY_CACHE_MS = 10_000

export type ClockState = { skew_ms: number; level: SkewLevel; source: string; ago_sec: number }
export type HopView = { via: string; wv_ms: number | null; ea_ms: number | null; fill_ms: number | null; terms: number }
export type LatSummary = { since_ms: number; n: number; wv: Quant; ea: Quant; fill: Quant; terms: { tid: string; n: number; ea: Quant; fill: Quant }[] }

export class LatencyBook {
  private skew: { ms: number; at: number; source: string } | null = null
  private lastLevel: SkewLevel = 'ok'
  private cache: { at: number; v: LatSummary } | null = null
  private lastCleanup = 0

  constructor(
    private readonly db: DatabaseSync,
    private readonly ms: () => number = () => Date.now(),
    private readonly log?: Logger,
  ) {
    db.exec(SCHEMA)
  }

  /** Server vừa lưu một tín hiệu mới. `wtMs` = giờ Worker nhận webhook (Worker gửi kèm khi đẩy), null nếu không có. */
  received(signalId: number, via: 'push' | 'pull' | 'hook', wid: number | null, wtMs: number | null): void {
    const now = this.ms()
    const skew = this.skewMs()
    const wv = typeof wtMs === 'number' && Number.isFinite(wtMs) && wtMs > 0 ? Math.round(now - wtMs - (skew ?? 0)) : null
    this.db.prepare('INSERT OR IGNORE INTO lat_sig (signal_id, wid, via, vps_ms, wv_ms) VALUES (?,?,?,?,?)').run(signalId, wid, via, now, wv)
  }

  /** Server vừa giao các tín hiệu này cho terminal `tid` (phản hồi ping). Chỉ giữ lần đầu (giao lại để bù lệnh không tính). */
  picked(tid: string, signalIds: number[]): void {
    if (signalIds.length === 0) return
    const now = this.ms()
    const st = this.db.prepare('INSERT OR IGNORE INTO lat_term (signal_id, tid, pick_ms) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM lat_sig WHERE signal_id = ?)')
    for (const id of signalIds) st.run(id, tid, now, id)
  }

  /** EA báo kết quả. Lần đầu báo đã vào lệnh thì ghi giờ khớp. */
  acked(tid: string, signalId: number, result: string): void {
    if (!isFillResult(result)) return
    const now = this.ms()
    const r = this.db.prepare('UPDATE lat_term SET fill_ms = ? WHERE signal_id = ? AND tid = ? AND fill_ms IS NULL').run(now, signalId, tid)
    if (Number(r.changes) === 0) {
      this.db.prepare('INSERT OR IGNORE INTO lat_term (signal_id, tid, fill_ms) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM lat_sig WHERE signal_id = ?)').run(signalId, tid, now, signalId)
    }
  }

  /**
   * Lấy các số đo sẵn sàng báo về Worker (tín hiệu đến từ Worker, đã có giờ khớp hoặc đã cũ) và đánh dấu đã báo.
   * Mất phản hồi thì số đo đó không lên Worker (chỉ là thống kê, trên VPS vẫn còn đủ).
   */
  takeReport(limit = LAT_MAX_ITEMS): LatItem[] {
    const now = this.ms()
    this.cleanup(now)
    const rows = this.db
      .prepare(
        `SELECT s.signal_id, s.wid, s.vps_ms, MIN(t.pick_ms) AS pick, MIN(t.fill_ms) AS fill FROM lat_sig s LEFT JOIN lat_term t ON t.signal_id = s.signal_id
         WHERE s.reported = 0 AND s.wid IS NOT NULL GROUP BY s.signal_id
         HAVING MIN(t.fill_ms) IS NOT NULL OR s.vps_ms <= ? ORDER BY s.signal_id ASC LIMIT ?`,
      )
      .all(now - LAT_REPORT_AFTER_MS, limit * 2) as { signal_id: number; wid: number; vps_ms: number; pick: number | null; fill: number | null }[]
    const out: LatItem[] = []
    const done = this.db.prepare('UPDATE lat_sig SET reported = 1 WHERE signal_id = ?')
    for (const r of rows) {
      done.run(r.signal_id)
      const ea = r.pick === null ? null : Math.max(0, r.pick - r.vps_ms)
      const fill = r.fill === null ? null : Math.max(0, r.fill - r.vps_ms)
      if (ea === null && fill === null) continue
      out.push({ wid: r.wid, ea, fill })
      if (out.length >= limit) break
    }
    return out
  }

  /** Ước lượng lệch giờ mới (giờ VPS − giờ Worker, ms). Ghi log khi mức cảnh báo đổi. */
  noteSkew(vpsMinusWorkerMs: number, source: string): void {
    if (!Number.isFinite(vpsMinusWorkerMs)) return
    this.skew = { ms: Math.round(vpsMinusWorkerMs), at: this.ms(), source }
    const lv = skewLevel(this.skew.ms)
    if (lv !== this.lastLevel) {
      const sec = Math.round(this.skew.ms / 1000)
      const msg = `đồng hồ VPS ${sec >= 0 ? 'nhanh' : 'chậm'} hơn Worker ${Math.abs(sec)} giây`
      if (lv === 'ok') this.log?.info(`giờ: ${msg}, đã trở lại bình thường`)
      else this.log?.warn(`giờ: ${msg}. Tín hiệu bị từ chối khi lệch quá 300 giây: hãy đồng bộ giờ Windows (Settings → Time → Sync now)`)
      this.lastLevel = lv
    }
  }

  /** Lệch giờ ước lượng còn mới (ms), hoặc null. */
  skewMs(): number | null {
    if (!this.skew || this.ms() - this.skew.at > SKEW_STALE_SEC * 1000) return null
    return this.skew.ms
  }

  clock(): ClockState | null {
    const s = this.skewMs()
    if (s === null || !this.skew) return null
    return { skew_ms: s, level: skewLevel(s), source: this.skew.source, ago_sec: Math.max(0, Math.round((this.ms() - this.skew.at) / 1000)) }
  }

  /** Số đo từng tín hiệu để giao diện hiện trên thẻ tín hiệu. */
  view(signalIds: number[]): Map<number, HopView> {
    const out = new Map<number, HopView>()
    if (signalIds.length === 0) return out
    const q = signalIds.map(() => '?').join(',')
    const rows = this.db
      .prepare(
        `SELECT s.signal_id, s.via, s.wv_ms, s.vps_ms, MIN(t.pick_ms) AS pick, MIN(t.fill_ms) AS fill, COUNT(t.tid) AS n FROM lat_sig s
         LEFT JOIN lat_term t ON t.signal_id = s.signal_id WHERE s.signal_id IN (${q}) GROUP BY s.signal_id`,
      )
      .all(...signalIds) as { signal_id: number; via: string; wv_ms: number | null; vps_ms: number; pick: number | null; fill: number | null; n: number }[]
    for (const r of rows) {
      out.set(r.signal_id, { via: r.via, wv_ms: r.wv_ms, ea_ms: r.pick === null ? null : Math.max(0, r.pick - r.vps_ms), fill_ms: r.fill === null ? null : Math.max(0, r.fill - r.vps_ms), terms: r.n })
    }
    return out
  }

  /** Trung vị / p95 của từng chặng trong 24 giờ (cả theo từng terminal). Tính lại tối đa mỗi 10 giây. */
  summary(): LatSummary {
    const now = this.ms()
    if (this.cache && now - this.cache.at < SUMMARY_CACHE_MS) return this.cache.v
    const since = now - SUMMARY_WINDOW_MS
    const sigs = this.db.prepare('SELECT signal_id, wv_ms FROM lat_sig WHERE vps_ms >= ? ORDER BY signal_id DESC LIMIT 5000').all(since) as { signal_id: number; wv_ms: number | null }[]
    const terms = this.db
      .prepare('SELECT t.tid, t.pick_ms - s.vps_ms AS ea, t.fill_ms - s.vps_ms AS fill, t.signal_id FROM lat_term t JOIN lat_sig s ON s.signal_id = t.signal_id WHERE s.vps_ms >= ? ORDER BY t.signal_id DESC LIMIT 20000')
      .all(since) as { tid: string; ea: number | null; fill: number | null; signal_id: number }[]
    const firstEa = new Map<number, number>()
    const firstFill = new Map<number, number>()
    const byTid = new Map<string, { ea: number[]; fill: number[]; n: number }>()
    for (const t of terms) {
      if (t.ea !== null) firstEa.set(t.signal_id, Math.min(firstEa.get(t.signal_id) ?? Infinity, t.ea))
      if (t.fill !== null) firstFill.set(t.signal_id, Math.min(firstFill.get(t.signal_id) ?? Infinity, t.fill))
      const b = byTid.get(t.tid) ?? { ea: [], fill: [], n: 0 }
      b.n++
      if (t.ea !== null) b.ea.push(t.ea)
      if (t.fill !== null) b.fill.push(t.fill)
      byTid.set(t.tid, b)
    }
    const v: LatSummary = {
      since_ms: since,
      n: sigs.length,
      wv: quantiles(sigs.map((x) => x.wv_ms)),
      ea: quantiles([...firstEa.values()]),
      fill: quantiles([...firstFill.values()]),
      terms: [...byTid.entries()].slice(0, 20).map(([tid, b]) => ({ tid, n: b.n, ea: quantiles(b.ea), fill: quantiles(b.fill) })),
    }
    this.cache = { at: now, v }
    return v
  }

  private cleanup(now: number): void {
    if (now - this.lastCleanup < 3_600_000) return
    this.lastCleanup = now
    const cut = now - LAT_KEEP_MS
    this.db.prepare('DELETE FROM lat_term WHERE signal_id IN (SELECT signal_id FROM lat_sig WHERE vps_ms < ?)').run(cut)
    this.db.prepare('DELETE FROM lat_sig WHERE vps_ms < ?').run(cut)
  }
}
