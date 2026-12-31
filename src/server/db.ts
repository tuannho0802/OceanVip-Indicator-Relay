import { createRequire } from 'node:module'
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite'
import { type ParamValues, type ParamsItem, parseValuesJson, pickSetup } from '../shared/params'
import { LOGIN_RE, MAX_ACCOUNTS, type AccountReport, type SwitchItem } from '../shared/switch'
import { type SymbolList, parseSymbolsJson } from '../shared/symbols'
import { type TfList, parseTfsJson } from '../shared/tfs'
import type { Parsed } from '../shared/parse'
import { type DedupCfg, dupNote, dupOfNote, findDup } from '../shared/sig-dedup'

// Vite (Vitest) bỏ tiền tố `node:` của sqlite nên nạp qua require.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

export type SignalRow = {
  id: number
  received_at: number
  dedupe: string
  kind: string
  side: string | null
  symbol: string | null
  tf: string | null
  entry: number | null
  sl: number | null
  tp1: number | null
  tp2: number | null
  tp3: number | null
  tp: number | null
  status: string | null
  raw: string
  note: string | null
  wid: number | null
  src: string
}

export type TerminalRow = {
  tid: string
  first_seen: number
  last_seen: number
  cursor: number
  login: string | null
  server: string | null
  balance: number | null
  equity: number | null
  margin: number | null
  free_margin: number | null
  ea_ver: string | null
  positions: string
  /** JSON object: các input EA báo lên (khóa = tên input). null = EA chưa báo (EA đời cũ). */
  setup: string | null
  /** JSON array: lệnh chờ (Limit/Stop) của EA, gồm cả lệnh bù. */
  orders: string
  /** Tiền tệ tài khoản (USD, USC...) do EA mới báo (`cur=`); null = EA đời cũ. */
  currency?: string | null
}

/** Một lệnh đã đóng (vị thế) do EA báo, dùng cho ảnh tổng kết lợi nhuận. */
export type DealRow = {
  login: string
  ticket: number
  symbol: string
  side: 'buy' | 'sell'
  volume: number
  open_price: number | null
  close_price: number | null
  open_time: number | null
  close_time: number
  profit: number
  /** 1 = lệnh của EA (đúng magic của EA, tức lệnh theo tín hiệu Indicator), 0 = lệnh tay / EA khác, null = không rõ. */
  ea: number | null
  updated: number
}
export type DealIn = Omit<DealRow, 'login' | 'updated'>
/** Giữ lịch sử lệnh đã đóng chừng này giây (đủ cho thống kê / challenge vài tháng). */
export const DEALS_KEEP_SEC = 180 * 86400

export type DeliveryRow = { signal_id: number; tid: string; result: string; at: number }

/** Công tắc bật/tắt từ xa của một tài khoản MT (không có dòng = BẬT như trước đây). */
export type SwitchRow = {
  login: string
  enabled: number
  /** Số phiên bản do Worker cấp; chỉ nhận lệnh có rev mới hơn. */
  rev: number
  /** Giờ (theo Worker) trạng thái hiện tại bắt đầu: tín hiệu đến trước mốc này không giao cho tài khoản đang BẬT. */
  since: number
  updated: number
}

/** Bộ input EA ghi đè từ xa của một tài khoản MT (không có dòng = EA dùng input của chính nó). */
export type ParamsRow = {
  login: string
  /** Số phiên bản do Worker cấp; chỉ nhận bộ ghi đè có rev mới hơn. */
  rev: number
  /** JSON { khóa: giá trị } đã kiểm theo REMOTE_PARAMS. */
  vals: string
  /** rev mà EA báo đã áp (EA gửi `prev=` mỗi nhịp ping). */
  ea_rev: number
  updated: number
  /** JSON bộ lọc symbol Worker đặt (`[]` = ALL); NULL = Worker chưa đặt (dùng bộ lọc của bản cài). */
  symbols: string | null
  /** 0.2.3: JSON bộ lọc khung thời gian Worker đặt (`[]` = ALL); NULL = Worker chưa đặt (dùng bộ lọc của bản cài). */
  tfs: string | null
}

/** Yêu cầu xóa tín hiệu: cũ hơn N ngày, hoặc tất cả tín hiệu đã xong. */
export type PurgeSpec = { kind: 'older'; days: number } | { kind: 'all' }
export type PurgeResult = { deleted: number; kept_fresh: number }

export const MIGRATIONS: string[] = [
  `CREATE TABLE signals (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     received_at INTEGER NOT NULL,
     dedupe TEXT NOT NULL,
     kind TEXT NOT NULL,
     side TEXT, symbol TEXT, tf TEXT,
     entry REAL, sl REAL, tp1 REAL, tp2 REAL, tp3 REAL, tp REAL,
     status TEXT,
     raw TEXT NOT NULL,
     note TEXT
   );
   CREATE INDEX signals_dedupe ON signals (dedupe, received_at);
   CREATE TABLE terminals (
     tid TEXT PRIMARY KEY,
     first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
     cursor INTEGER NOT NULL DEFAULT 0,
     login TEXT, server TEXT, balance REAL, equity REAL, margin REAL, free_margin REAL,
     ea_ver TEXT, positions TEXT NOT NULL DEFAULT '[]'
   );
   CREATE TABLE deliveries (
     signal_id INTEGER NOT NULL, tid TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL,
     PRIMARY KEY (signal_id, tid)
   );`,
  // 2: tín hiệu từ Worker mang mã wid (chống nhận hai lần khi push và kéo bù cùng chuyển) + bảng meta
  `ALTER TABLE signals ADD COLUMN wid INTEGER;
   ALTER TABLE signals ADD COLUMN src TEXT NOT NULL DEFAULT 'hook';
   CREATE UNIQUE INDEX signals_wid ON signals (wid) WHERE wid IS NOT NULL;
   CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);`,
  // 3: EA báo cấu hình (input) và lệnh chờ để giao diện hiện Setup của terminal; Server dùng cấu hình để quyết định bù lệnh
  `ALTER TABLE terminals ADD COLUMN setup TEXT;
   ALTER TABLE terminals ADD COLUMN orders TEXT NOT NULL DEFAULT '[]';`,
  // 4: công tắc bật/tắt từ xa theo tài khoản MT (Worker điều khiển; không có dòng = BẬT)
  `CREATE TABLE switches (
     login TEXT PRIMARY KEY,
     enabled INTEGER NOT NULL DEFAULT 1,
     rev INTEGER NOT NULL DEFAULT 0,
     since INTEGER NOT NULL DEFAULT 0,
     updated INTEGER NOT NULL DEFAULT 0
   );`,
  // 5: input EA tuỳ chỉnh từ xa theo tài khoản MT (Worker điều khiển; EA báo lại rev đã áp)
  `CREATE TABLE params (
     login TEXT PRIMARY KEY,
     rev INTEGER NOT NULL DEFAULT 0,
     vals TEXT NOT NULL DEFAULT '{}',
     ea_rev INTEGER NOT NULL DEFAULT 0,
     updated INTEGER NOT NULL DEFAULT 0
   );`,
  // 6: bộ lọc symbol theo tài khoản MT do Worker đặt (đi cùng bộ input từ xa, cùng rev); NULL = Worker chưa đặt
  `ALTER TABLE params ADD COLUMN symbols TEXT;`,
  // 7: lệnh đã đóng do EA báo (`dl=`, EA MT5 0.9.0 / MT4 0.8.0) cho ảnh tổng kết lợi nhuận + tiền tệ tài khoản (`cur=`).
  //    Khóa theo (tài khoản, ticket vị thế): EA gửi lại cùng lệnh nhiều lần (đóng từng phần thì số liệu được cập nhật).
  `ALTER TABLE terminals ADD COLUMN currency TEXT;
   CREATE TABLE deals (
     login TEXT NOT NULL,
     ticket INTEGER NOT NULL,
     symbol TEXT NOT NULL,
     side TEXT NOT NULL,
     volume REAL NOT NULL DEFAULT 0,
     open_price REAL, close_price REAL,
     open_time INTEGER, close_time INTEGER NOT NULL,
     profit REAL NOT NULL,
     ea INTEGER,
     updated INTEGER NOT NULL,
     PRIMARY KEY (login, ticket)
   );
   CREATE INDEX deals_close ON deals (login, close_time);`,
  // 8 (0.2.3): bộ lọc khung thời gian theo tài khoản MT do Worker đặt (đi cùng bộ input từ xa, cùng rev); NULL = Worker chưa đặt
  `ALTER TABLE params ADD COLUMN tfs TEXT;`,
]

/** Phiên bản schema hiện tại = số migration. Test dùng hằng này để khỏi phải sửa tay mỗi lần thêm migration. */
export const SCHEMA_VERSION = MIGRATIONS.length

export class Store {
  readonly db: DatabaseSyncType
  constructor(file: string) {
    this.db = new DatabaseSync(file)
    try {
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
      const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
      for (let v = row.user_version; v < MIGRATIONS.length; v++) {
        this.db.exec('BEGIN')
        try {
          this.db.exec(MIGRATIONS[v] as string)
          this.db.exec(`PRAGMA user_version = ${v + 1}`)
          this.db.exec('COMMIT')
        } catch (e) {
          this.db.exec('ROLLBACK')
          throw e
        }
      }
    } catch (e) {
      // Mở hỏng (migration lỗi, tệp hỏng): đóng kết nối trước khi ném lỗi. Trên Windows, kết nối còn mở giữ khóa tệp
      // .db/-wal/-shm, khiến không xóa hay đổi tên được tệp (EBUSY) cho tới khi tiến trình thoát.
      try { this.db.close() } catch { /* đã đóng */ }
      throw e
    }
  }

  getMeta(k: string): string | null {
    const r = this.db.prepare('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined
    return r?.v ?? null
  }

  setMeta(k: string, v: string): void {
    this.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v)
  }

  maxSignalId(): number {
    const r = this.db.prepare('SELECT COALESCE(MAX(id),0) AS m FROM signals').get() as { m: number }
    return r.m
  }

  /**
   * Trả về id mới, hoặc `duplicateOf` nếu trùng một tín hiệu cùng khóa trong cửa sổ `dedupeSec` (TradingView gửi lại, không lưu).
   * `dedup` (0.2.3): tín hiệu vào lệnh trùng giá với một tín hiệu đã giữ (indicator khác / khung khác) vẫn được LƯU để xem lại, nhưng với
   * kind = 'dup' (không giao EA, không Telegram/Zalo, không ảnh chart) và trả kèm `dupOf` = số tín hiệu được giữ. Tin cập nhật của tín hiệu
   * đã hủy cũng thành 'dup'.
   */
  insertSignal(
    p: Parsed,
    raw: string,
    dedupe: string | null,
    now: number,
    dedupeSec: number,
    ext?: { wid: number; receivedAt: number },
    dedup?: DedupCfg,
  ): { id: number; dupOf?: number } | { duplicateOf: number } {
    if (ext) {
      const same = this.db.prepare('SELECT id FROM signals WHERE wid = ?').get(ext.wid) as { id: number } | undefined
      if (same) return { duplicateOf: same.id }
    }
    if (dedupe) {
      // Cửa sổ chống trùng tính quanh GIỜ NHẬN của chính tín hiệu này (giờ Worker nhận, khi đến từ Worker), không phải giờ Server xử lý:
      // tín hiệu kéo bù muộn (VPS sập quá dedupeSec) mà TradingView bắn hai lần vẫn chỉ thành một dòng.
      const ref = ext ? ext.receivedAt : now
      const dup = this.db
        .prepare('SELECT id FROM signals WHERE dedupe = ? AND received_at >= ? AND received_at <= ? ORDER BY id DESC LIMIT 1')
        .get(dedupe, ref - dedupeSec, ref + dedupeSec) as { id: number } | undefined
      if (dup) return { duplicateOf: dup.id }
    }
    const cancel = dedup?.on ? this.dupVerdict(p, ext ? ext.receivedAt : now, dedup) : null
    const q = p.kind === 'entry' ? p : null
    const u = p.kind === 'update' ? p : null
    const r = this.db
      .prepare(
        `INSERT INTO signals (received_at, dedupe, kind, side, symbol, tf, entry, sl, tp1, tp2, tp3, tp, status, raw, note, wid, src)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        ext ? ext.receivedAt : now,
        dedupe ?? '',
        cancel ? 'dup' : p.kind,
        q?.side ?? u?.side ?? null,
        q?.symbol ?? u?.symbol ?? null,
        q?.tf ?? u?.tf ?? null,
        q?.entry ?? u?.entry ?? null,
        q?.sl ?? u?.sl ?? null,
        q?.tp1 ?? null,
        q?.tp2 ?? null,
        q?.tp3 ?? null,
        u?.tp ?? null,
        u?.status ?? null,
        raw.slice(0, 2000),
        cancel ? cancel.note : p.kind === 'unknown' ? p.reason : null,
        ext?.wid ?? null,
        ext ? 'worker' : 'hook',
      )
    return cancel ? { id: Number(r.lastInsertRowid), dupOf: cancel.of } : { id: Number(r.lastInsertRowid) }
  }

  /**
   * Lọc trùng giá (src/shared/sig-dedup.ts). Vào lệnh: so với các tín hiệu vào lệnh ĐÃ GIỮ (kind = 'entry') cùng symbol + hướng, nhận trong
   * ±`min` phút quanh giờ nhận của tín hiệu này (giờ Worker khi đến từ Worker; hai phía để tín hiệu kéo bù muộn mà đến trước theo giờ cũng
   * không thành lệnh thứ hai khi lệnh kia đã giao). Cập nhật: theo tín hiệu vào lệnh gần nhất cùng symbol/khung/hướng (và Entry nếu có);
   * tín hiệu đó đã bị hủy vì trùng thì tin cập nhật cũng hủy.
   */
  private dupVerdict(p: Parsed, at: number, cfg: DedupCfg): { of: number; note: string } | null {
    if (p.kind === 'entry') {
      const win = cfg.min * 60
      const slack = cfg.tol + 1e-9 * Math.max(1, Math.abs(p.entry))
      const rows = this.db
        .prepare(
          `SELECT id, received_at AS at, symbol, side, entry, tf FROM signals
           WHERE kind = 'entry' AND symbol = ? AND side = ? AND received_at >= ? AND received_at <= ? AND entry >= ? AND entry <= ?
           ORDER BY received_at ASC, id ASC LIMIT 50`,
        )
        .all(p.symbol, p.side, at - win, at + win, p.entry - slack, p.entry + slack) as { id: number; at: number; symbol: string; side: string; entry: number; tf: string | null }[]
      const hit = findDup({ at, symbol: p.symbol, side: p.side, entry: p.entry }, rows, cfg)
      return hit ? { of: hit.id, note: dupNote(hit.id, 'entry', { dEntry: p.entry - hit.entry, dSec: at - hit.at, tf: hit.tf }) } : null
    }
    if (p.kind !== 'update' || p.side === null) return null
    // Tin cập nhật đến muộn (TP3 có khi vài giờ sau): tìm vào lệnh của nó trong 7 ngày.
    const since = at - 7 * 86400
    if (p.entry !== null) {
      const slack = 1e-9 * Math.max(1, Math.abs(p.entry))
      const row = this.db
        .prepare(
          `SELECT id, kind, note FROM signals WHERE kind IN ('entry','dup') AND tp1 IS NOT NULL AND symbol = ? AND tf = ? AND side = ?
           AND entry >= ? AND entry <= ? AND received_at >= ? ORDER BY id DESC LIMIT 1`,
        )
        .get(p.symbol, p.tf, p.side, p.entry - slack, p.entry + slack, since) as { id: number; kind: string; note: string | null } | undefined
      if (!row || row.kind !== 'dup') return null
      const of = dupOfNote(row.note) ?? row.id
      return { of, note: dupNote(of, 'update') }
    }
    // Tin cập nhật không có Entry: chỉ hủy khi cùng symbol/khung/hướng KHÔNG có tín hiệu vào lệnh nào được giữ mà có tín hiệu đã hủy.
    const kept = this.db.prepare("SELECT 1 AS x FROM signals WHERE kind = 'entry' AND symbol = ? AND tf = ? AND side = ? AND received_at >= ? LIMIT 1").get(p.symbol, p.tf, p.side, since)
    if (kept) return null
    const dropped = this.db
      .prepare("SELECT id, note FROM signals WHERE kind = 'dup' AND tp1 IS NOT NULL AND symbol = ? AND tf = ? AND side = ? AND received_at >= ? ORDER BY id DESC LIMIT 1")
      .get(p.symbol, p.tf, p.side, since) as { id: number; note: string | null } | undefined
    if (!dropped) return null
    const of = dupOfNote(dropped.note) ?? dropped.id
    return { of, note: dupNote(of, 'update') }
  }

  recentSignals(limit: number): SignalRow[] {
    return this.db.prepare('SELECT * FROM signals ORDER BY id DESC LIMIT ?').all(limit) as SignalRow[]
  }

  upsertTerminal(t: {
    tid: string
    now: number
    login?: string
    server?: string
    balance?: number
    equity?: number
    margin?: number
    free_margin?: number
    ea_ver?: string
    positions?: string
    setup?: string
    orders?: string
    currency?: string
  }): TerminalRow {
    const ex = this.db.prepare('SELECT * FROM terminals WHERE tid = ?').get(t.tid) as TerminalRow | undefined
    if (!ex) {
      // Terminal mới: không phát lại tín hiệu cũ, chỉ nhận từ bây giờ.
      this.db
        .prepare('INSERT INTO terminals (tid, first_seen, last_seen, cursor) VALUES (?,?,?,?)')
        .run(t.tid, t.now, t.now, this.maxSignalId())
    }
    this.db
      .prepare(
        `UPDATE terminals SET last_seen=?, login=COALESCE(?,login), server=COALESCE(?,server),
         balance=COALESCE(?,balance), equity=COALESCE(?,equity), margin=COALESCE(?,margin),
         free_margin=COALESCE(?,free_margin), ea_ver=COALESCE(?,ea_ver), positions=COALESCE(?,positions),
         setup=COALESCE(?,setup), orders=COALESCE(?,orders), currency=COALESCE(?,currency) WHERE tid=?`,
      )
      .run(
        t.now,
        t.login ?? null,
        t.server ?? null,
        t.balance ?? null,
        t.equity ?? null,
        t.margin ?? null,
        t.free_margin ?? null,
        t.ea_ver ?? null,
        t.positions ?? null,
        t.setup ?? null,
        t.orders ?? null,
        t.currency ?? null,
        t.tid,
      )
    return this.db.prepare('SELECT * FROM terminals WHERE tid = ?').get(t.tid) as TerminalRow
  }

  /**
   * Lưu các lệnh đã đóng EA báo (ghi đè theo ticket: đóng từng phần thì số liệu mới thay số cũ). Trả số dòng mới/đổi.
   * Lệnh đóng quá DEALS_KEEP_SEC thì bỏ qua và dọn bớt dòng cũ.
   */
  upsertDeals(login: string, deals: readonly DealIn[], now: number): number {
    if (deals.length === 0) return 0
    let n = 0
    const get = this.db.prepare('SELECT symbol, side, volume, open_price, close_price, close_time, profit, ea FROM deals WHERE login = ? AND ticket = ?')
    const put = this.db.prepare(
      `INSERT INTO deals (login, ticket, symbol, side, volume, open_price, close_price, open_time, close_time, profit, ea, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(login, ticket) DO UPDATE SET symbol=excluded.symbol, side=excluded.side, volume=excluded.volume, open_price=excluded.open_price,
       close_price=excluded.close_price, open_time=excluded.open_time, close_time=excluded.close_time, profit=excluded.profit, ea=COALESCE(excluded.ea, deals.ea), updated=excluded.updated`,
    )
    this.db.exec('BEGIN')
    try {
      for (const d of deals) {
        if (d.close_time < now - DEALS_KEEP_SEC) continue
        const ex = get.get(login, d.ticket) as Pick<DealRow, 'symbol' | 'side' | 'volume' | 'open_price' | 'close_price' | 'close_time' | 'profit' | 'ea'> | undefined
        if (ex && ex.symbol === d.symbol && ex.side === d.side && ex.volume === d.volume && ex.open_price === d.open_price && ex.close_price === d.close_price && ex.close_time === d.close_time && ex.profit === d.profit && (d.ea === null || ex.ea === d.ea)) continue
        put.run(login, d.ticket, d.symbol, d.side, d.volume, d.open_price, d.close_price, d.open_time, d.close_time, d.profit, d.ea, now)
        n++
      }
      if (n > 0) this.db.prepare('DELETE FROM deals WHERE close_time < ?').run(now - DEALS_KEEP_SEC)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    return n
  }

  /** Lệnh đã đóng của tài khoản trong (from, to], mới nhất trước. */
  dealsBetween(login: string, from: number, to: number, limit = 500): DealRow[] {
    return this.db.prepare('SELECT * FROM deals WHERE login = ? AND close_time > ? AND close_time <= ? ORDER BY close_time DESC, ticket DESC LIMIT ?').all(login, from, to, limit) as DealRow[]
  }

  /** Tài khoản này đã từng báo lệnh đã đóng chưa (EA mới) và lần gần nhất. */
  dealsInfo(login: string): { count: number; last: number | null } {
    const r = this.db.prepare('SELECT COUNT(*) AS c, MAX(close_time) AS m FROM deals WHERE login = ?').get(login) as { c: number; m: number | null }
    return { count: r.c, last: r.m }
  }

  /**
   * Danh sách terminal theo thứ tự CỐ ĐỊNH: terminal kết nối lần đầu trước đứng trước (first_seen), hòa thì theo tid.
   * Trước đây xếp theo last_seen DESC: mỗi lần EA ping (khoảng mỗi giây) hoặc rớt rồi nối lại Gateway, terminal đó
   * nhảy lên đầu, làm các thẻ trên giao diện đổi chỗ liên tục. `rid` (rowid) là khóa ổn định cho giao diện.
   */
  terminals(): (TerminalRow & { rid: number })[] {
    return this.db
      .prepare('SELECT rowid AS rid, * FROM terminals ORDER BY first_seen ASC, tid ASC')
      .all() as (TerminalRow & { rid: number })[]
  }

  /** Tín hiệu chưa giao cho terminal, còn trong hạn, theo thứ tự cũ → mới. */
  pending(tid: string, cursor: number, minReceivedAt: number, limit: number): SignalRow[] {
    return this.db
      .prepare(
        `SELECT s.* FROM signals s
         WHERE s.id > ? AND s.received_at >= ? AND s.kind IN ('entry','update')
           AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.signal_id = s.id AND d.tid = ?)
         ORDER BY s.id ASC LIMIT ?`,
      )
      .all(cursor, minReceivedAt, tid, limit) as SignalRow[]
  }

  /**
   * Ghi kết quả EA báo. `received` (EA nhận lại tín hiệu đã xử lý) KHÔNG được ghi đè kết quả cụ thể đã có
   * (`opened:3`, `pending:2`...), chỉ làm mới giờ ack; nếu chưa có bản ghi thì ghi bình thường.
   */
  ack(tid: string, signalId: number, result: string, now: number): void {
    const res = result.slice(0, 40)
    if (res === 'received') {
      const r = this.db.prepare('UPDATE deliveries SET at = ? WHERE signal_id = ? AND tid = ?').run(now, signalId, tid)
      if (Number(r.changes) > 0) return
    }
    this.db.prepare('INSERT OR REPLACE INTO deliveries (signal_id, tid, result, at) VALUES (?,?,?,?)').run(signalId, tid, res, now)
  }

  /**
   * Tín hiệu vào lệnh cần giao LẠI cho terminal để EA bù lệnh (đặt Limit/Stop cho chân còn thiếu), gồm hai loại:
   *  1) chưa có bản ghi giao nhận nào và đã quá hạn bình thường (EA/terminal không phản hồi lúc tín hiệu đến): tuổi trong (maxAgeSec, makeupSec]
   *  2) đã có ack nhưng kết quả còn dở (`isIncomplete`) và ack cuối đã cách `resendSec` giây: tuổi <= makeupSec
   * Chỉ tín hiệu mới hơn con trỏ của terminal (terminal mới không nhận tín hiệu cũ).
   */
  makeupCandidates(
    tid: string,
    cursor: number,
    now: number,
    p: { makeupSec: number; maxAgeSec: number; resendSec: number; isIncomplete: (r: string) => boolean; limit: number },
  ): SignalRow[] {
    const rows = this.db
      .prepare(
        `SELECT s.*, d.result AS d_result, d.at AS d_at FROM signals s
         LEFT JOIN deliveries d ON d.signal_id = s.id AND d.tid = ?
         WHERE s.id > ? AND s.kind = 'entry' AND s.received_at >= ?
         ORDER BY s.id ASC LIMIT 200`,
      )
      .all(tid, cursor, now - p.makeupSec) as (SignalRow & { d_result: string | null; d_at: number | null })[]
    const out: SignalRow[] = []
    for (const r of rows) {
      const age = now - r.received_at
      const { d_result, d_at, ...sig } = r
      const due = d_result === null ? age > p.maxAgeSec : p.isIncomplete(d_result) && now - (d_at ?? 0) >= p.resendSec
      if (due) out.push(sig as SignalRow)
      if (out.length >= p.limit) break
    }
    return out
  }

  /** Công tắc của một tài khoản (undefined = chưa ai đặt = BẬT). */
  getSwitch(login: string | null | undefined): SwitchRow | undefined {
    if (!login || !LOGIN_RE.test(login)) return undefined
    return this.db.prepare('SELECT * FROM switches WHERE login = ?').get(login) as SwitchRow | undefined
  }

  /** Áp một lệnh công tắc từ Worker. Chỉ nhận khi `rev` mới hơn bản đang có. Trả true nếu có thay đổi. */
  applySwitch(it: SwitchItem, now: number): boolean {
    const ex = this.getSwitch(it.login)
    if (ex && it.rev <= ex.rev) return false
    this.db
      .prepare(
        `INSERT INTO switches (login, enabled, rev, since, updated) VALUES (?,?,?,?,?)
         ON CONFLICT(login) DO UPDATE SET enabled = excluded.enabled, rev = excluded.rev, since = excluded.since, updated = excluded.updated`,
      )
      .run(it.login, it.enabled ? 1 : 0, it.rev, it.at, now)
    return true
  }

  /** Bộ ghi đè input EA của một tài khoản (undefined = chưa ai đặt). */
  getParams(login: string | null | undefined): ParamsRow | undefined {
    if (!login || !LOGIN_RE.test(login)) return undefined
    return this.db.prepare('SELECT * FROM params WHERE login = ?').get(login) as ParamsRow | undefined
  }

  /** Áp bộ ghi đè từ Worker. Chỉ nhận khi `rev` mới hơn bản đang có. Trả true nếu có thay đổi. */
  applyParams(it: ParamsItem, now: number): boolean {
    const ex = this.getParams(it.login)
    if (ex && it.rev <= ex.rev) return false
    this.db
      .prepare(
        `INSERT INTO params (login, rev, vals, ea_rev, updated, symbols, tfs) VALUES (?,?,?,0,?,?,?)
         ON CONFLICT(login) DO UPDATE SET rev = excluded.rev, vals = excluded.vals, updated = excluded.updated, symbols = excluded.symbols, tfs = excluded.tfs`,
      )
      .run(
        it.login, it.rev, JSON.stringify(it.values), now,
        it.symbols === null || it.symbols === undefined ? null : JSON.stringify(it.symbols),
        // Worker đời cũ không gửi `tfs`: coi như Worker không đặt (VPS theo bộ lọc khung của bản cài).
        it.tfs === null || it.tfs === undefined ? null : JSON.stringify(it.tfs),
      )
    return true
  }

  /** Bộ lọc symbol Worker đặt cho tài khoản này (`[]` = ALL); null = Worker chưa đặt. */
  remoteSymbols(login: string | null | undefined): SymbolList | null {
    return parseSymbolsJson(this.getParams(login)?.symbols)
  }

  /** Mọi bộ lọc symbol Worker đang đặt (để trang Cài đặt trên VPS hiện "tài khoản này do Worker đặt"). */
  allRemoteSymbols(): Record<string, SymbolList> {
    const out: Record<string, SymbolList> = {}
    for (const r of this.db.prepare('SELECT login, symbols FROM params WHERE symbols IS NOT NULL ORDER BY login LIMIT 200').all() as { login: string; symbols: string }[]) {
      const l = parseSymbolsJson(r.symbols)
      if (l) out[r.login] = l
    }
    return out
  }

  /** Bộ lọc khung thời gian Worker đặt cho tài khoản này (`[]` = ALL); null = Worker chưa đặt. */
  remoteTfs(login: string | null | undefined): TfList | null {
    return parseTfsJson(this.getParams(login)?.tfs)
  }

  /** Mọi bộ lọc khung Worker đang đặt (để trang Cài đặt trên VPS hiện "tài khoản này do Worker đặt"). */
  allRemoteTfs(): Record<string, TfList> {
    const out: Record<string, TfList> = {}
    for (const r of this.db.prepare('SELECT login, tfs FROM params WHERE tfs IS NOT NULL ORDER BY login LIMIT 200').all() as { login: string; tfs: string }[]) {
      const l = parseTfsJson(r.tfs)
      if (l) out[r.login] = l
    }
    return out
  }

  /** EA báo đã áp bộ ghi đè rev N. Trả true nếu số này vừa đổi (để báo Worker ngay). Chưa có dòng và EA báo 0 thì không làm gì. */
  setEaRev(login: string | null | undefined, rev: number, now: number): boolean {
    if (!login || !LOGIN_RE.test(login) || !Number.isInteger(rev) || rev < 0) return false
    const ex = this.getParams(login)
    if (!ex && rev === 0) return false
    if (ex && ex.ea_rev === rev) return false
    this.db
      .prepare(
        `INSERT INTO params (login, rev, vals, ea_rev, updated) VALUES (?,0,'{}',?,?)
         ON CONFLICT(login) DO UPDATE SET ea_rev = excluded.ea_rev`,
      )
      .run(login, rev, now)
    return true
  }

  /** Bộ ghi đè đang giữ (đã kiểm) của một tài khoản. */
  paramValues(login: string | null | undefined): ParamValues {
    return parseValuesJson(this.getParams(login)?.vals)
  }

  /** Setup (chỉ khóa tuỳ chỉnh được) mà terminal của tài khoản này báo gần nhất; rỗng = EA đời cũ chưa báo. */
  setupOf(login: string): Record<string, string> {
    const r = this.db.prepare('SELECT setup FROM terminals WHERE login = ? AND setup IS NOT NULL ORDER BY last_seen DESC LIMIT 1').get(login) as { setup: string } | undefined
    if (!r) return {}
    try {
      return pickSetup(JSON.parse(r.setup) as Record<string, string>)
    } catch {
      return {}
    }
  }

  /** Đã từng thấy tài khoản này chưa (để biết lúc nào cần báo Worker có tài khoản mới). */
  hasLogin(login: string): boolean {
    return this.db.prepare('SELECT 1 AS x FROM terminals WHERE login = ? LIMIT 1').get(login) !== undefined
  }

  /**
   * 0.2.4 (terminal-health): xóa hẳn một terminal khỏi danh sách (người dùng bấm Xóa với terminal đã mất kết nối, hoặc tự gỡ terminal
   * im lặng quá lâu). Lịch sử giao nhận của các tín hiệu cũ được giữ (vẫn hiện "terminal → kết quả" ở danh sách Tín hiệu). Cài đặt riêng của
   * tài khoản (bật/tắt từ xa, input từ xa) cũng giữ, để EA nối lại thì chạy như cũ. EA nối lại thì terminal tự hiện lại như terminal mới
   * (không phát lại tín hiệu cũ). Trả dòng đã xóa, hoặc null nếu không có terminal này.
   */
  deleteTerminal(tid: string): TerminalRow | null {
    const ex = this.db.prepare('SELECT * FROM terminals WHERE tid = ?').get(tid) as TerminalRow | undefined
    if (!ex) return null
    this.db.prepare('DELETE FROM terminals WHERE tid = ?').run(tid)
    return ex
  }

  /** Còn terminal nào dùng tài khoản này không. */
  loginInUse(login: string): boolean {
    return this.hasLogin(login)
  }

  /** Danh sách tài khoản MT (mới thấy gần nhất trước) kèm công tắc hiện có, để báo lên Worker. `allowed` rỗng = không lọc. */
  accountReports(allowed: string[], localSymbols?: (login: string) => SymbolList | null, localTfs?: (login: string) => TfList | null): AccountReport[] {
    const rows = this.db
      .prepare('SELECT login, MAX(server) AS broker FROM terminals WHERE login IS NOT NULL GROUP BY login ORDER BY MAX(last_seen) DESC')
      .all() as { login: string; broker: string | null }[]
    const out: AccountReport[] = []
    for (const r of rows) {
      if (out.length >= MAX_ACCOUNTS) break
      if (!LOGIN_RE.test(r.login)) continue
      if (allowed.length > 0 && !allowed.includes(r.login)) continue
      const sw = this.getSwitch(r.login)
      const pr = this.getParams(r.login)
      const rep: AccountReport = { login: r.login, broker: r.broker, enabled: sw ? sw.enabled === 1 : true, rev: sw?.rev ?? 0, params_rev: pr?.rev ?? 0, ea_rev: pr?.ea_rev ?? 0 }
      const setup = this.setupOf(r.login)
      if (Object.keys(setup).length > 0) rep.setup = setup
      const ls = localSymbols?.(r.login)
      if (ls) rep.vps_symbols = ls
      const lt = localTfs?.(r.login)
      if (lt) rep.vps_tfs = lt
      out.push(rep)
    }
    return out
  }

  deliveriesFor(signalIds: number[]): DeliveryRow[] {
    if (signalIds.length === 0) return []
    const q = signalIds.map(() => '?').join(',')
    return this.db.prepare(`SELECT * FROM deliveries WHERE signal_id IN (${q})`).all(...signalIds) as DeliveryRow[]
  }

  /** Số tín hiệu đang lưu và thời điểm (giây) của tín hiệu cũ nhất (null nếu trống). */
  signalStats(): { count: number; oldest: number | null } {
    const r = this.db.prepare('SELECT COUNT(*) AS c, MIN(received_at) AS o FROM signals').get() as { c: number; o: number | null }
    return { count: r.c, oldest: r.o }
  }

  /**
   * Xóa tín hiệu ĐÃ XONG (kèm bản ghi giao nhận của chúng). Tín hiệu mới hơn `protectSec` giây được giữ lại vì EA còn có thể
   * đang nhận/xử lý chúng (xóa nhầm sẽ làm mất ack và lệnh đang mở dở).
   */
  purgeSignals(spec: PurgeSpec, now: number, protectSec: number): PurgeResult {
    const fresh = now - Math.max(0, protectSec)
    const cut = spec.kind === 'older' ? Math.min(fresh, now - spec.days * 86400) : fresh
    // Khoảng chọn: received_at < cut (tức đã xong và đủ cũ). Phần còn lại trong cửa sổ bảo vệ chỉ để báo số lượng giữ lại.
    const where = 'received_at < ?'
    this.db.exec('BEGIN')
    try {
      const del = (this.db.prepare(`SELECT COUNT(*) AS c FROM signals WHERE ${where}`).get(cut) as { c: number }).c
      this.db.prepare(`DELETE FROM deliveries WHERE signal_id IN (SELECT id FROM signals WHERE ${where})`).run(cut)
      this.db.prepare(`DELETE FROM signals WHERE ${where}`).run(cut)
      const kept = (this.db.prepare('SELECT COUNT(*) AS c FROM signals WHERE received_at >= ?').get(fresh) as { c: number }).c
      this.db.exec('COMMIT')
      return { deleted: del, kept_fresh: kept }
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  prune(olderThan: number): void {
    this.db.prepare('DELETE FROM signals WHERE received_at < ?').run(olderThan)
    this.db.prepare('DELETE FROM deliveries WHERE at < ?').run(olderThan)
  }
}
