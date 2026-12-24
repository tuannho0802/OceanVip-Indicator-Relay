import { statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { type LogControl, type LogLevel, type LogRing, redactSecrets } from './log'

/**
 * Gói chẩn đoán của bản cài (trang Cài đặt → Chẩn đoán, `GET /api/diag`, hoặc `node dist\server.mjs diag` khi Server không lên).
 *
 * Mục đích: khi có sự cố trên VPS (tín hiệu không tới EA, Telegram/Zalo không gửi, ảnh chart lỗi, cập nhật hỏng...), người dùng bấm
 * một nút là có MỘT tệp JSON chứa đủ thứ cần để tìm lỗi: phiên bản, cấu hình (đã che khóa), số liệu từng hàng đợi theo trạng thái,
 * các lượt gửi lỗi gần nhất kèm lý do, tín hiệu khuôn lạ, terminal, tình trạng Worker/tunnel/cập nhật và các dòng log cảnh báo/lỗi gần đây.
 *
 * Nguyên tắc:
 *  - KHÔNG chứa khóa (EA key, webhook key, sync key, token bot, mã kết nối): chỉ ghi "có/không" và độ dài; mọi chuỗi tự do đi qua redactSecrets.
 *  - Mỗi phần chạy riêng: bảng nào chưa có (bản cài cũ, DB hỏng một phần) thì phần đó ghi lỗi, các phần khác vẫn có.
 *  - Chỉ đọc, không ghi DB.
 */

export const DIAG_VERSION = 1

export type DiagCfg = {
  port: number
  host: string
  name: string
  dataDir: string
  dbFile: string
  logDir: string | null
  logLevel: LogLevel
  eaKey: string
  webhookKey: string
  syncKey: string
  serverId: string
  workerUrl: string
  publicUrl: string
  quickTunnel: boolean
  accounts: string[]
  maxAgeSec: number
  dedupeSec: number
  gatewayPort: number
  retentionDays: number
  retentionHour: number
  symbolMap: Record<string, string> | null
  tfs: string[] | null
  pollSec: number
}

export type DiagInput = {
  db: DatabaseSync
  cfg: DiagCfg
  version: string
  now: number
  startedAt?: number
  ring?: LogRing
  control?: LogControl
  /** Phần "đang chạy" (Worker, tunnel, Telegram, cập nhật...): mỗi hàm lỗi thì ghi lỗi của riêng phần đó. */
  live?: Record<string, () => unknown>
}

const keyInfo = (k: string) => ({ set: k.length > 0, length: k.length })
/** Số tài khoản / chat: giữ 3 số cuối để người hỗ trợ phân biệt mà không lộ đủ số. */
export const maskId = (s: string | null | undefined): string | null => {
  if (s === null || s === undefined) return null
  const t = String(s)
  return t.length > 4 ? `${t.startsWith('-') ? '-' : ''}…${t.slice(-3)}` : t
}
const maskTid = (t: string): string => t.replace(/^(\d+)@/, (_m, d: string) => `${maskId(d)}@`)
const hostOf = (u: string): string | null => {
  if (!u) return null
  try {
    return new URL(u).host
  } catch {
    return '(địa chỉ không hợp lệ)'
  }
}
const clip = (s: unknown, n = 200): string | null => (s === null || s === undefined ? null : redactSecrets(String(s)).slice(0, n))

function section<T>(fn: () => T): T | { error: string } {
  try {
    return fn()
  } catch (e) {
    return { error: clip((e as Error)?.message ?? e, 300) ?? 'lỗi' }
  }
}

const hasTable = (db: DatabaseSync, name: string): boolean =>
  db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined

const countBy = (db: DatabaseSync, sql: string, ...params: (string | number)[]): Record<string, number> => {
  const out: Record<string, number> = {}
  for (const r of db.prepare(sql).all(...params) as { k: string | null; n: number }[]) out[r.k ?? '(trống)'] = r.n
  return out
}

/** Hàng đợi gửi (tg_outbox, chart_outbox): đếm theo trạng thái 24 giờ qua, tách Telegram / Zalo, và 10 lượt lỗi gần nhất. */
function outbox(db: DatabaseSync, table: string, now: number) {
  if (!hasTable(db, table)) return { missing: true }
  const since = now - 86400
  const channel = "CASE WHEN chat LIKE 'zl:%' THEN 'zalo' ELSE 'telegram' END"
  const byState: Record<string, Record<string, number>> = {}
  for (const r of db.prepare(`SELECT ${channel} AS ch, state AS k, COUNT(*) AS n FROM ${table} WHERE created >= ? GROUP BY ch, state`).all(since) as { ch: string; k: string; n: number }[]) {
    byState[r.ch] = { ...(byState[r.ch] ?? {}), [r.k]: r.n }
  }
  const pending = db.prepare(`SELECT COUNT(*) AS n, MIN(created) AS oldest FROM ${table} WHERE state = 'pending'`).get() as { n: number; oldest: number | null }
  const problems = (
    db
      .prepare(`SELECT signal_id, chat, state, tries, error, updated FROM ${table} WHERE state IN ('failed','expired') OR (state = 'skipped' AND error LIKE 'no_fresh_bars:%') OR (state = 'pending' AND tries > 0) ORDER BY updated DESC LIMIT 10`)
      .all() as { signal_id: number; chat: string; state: string; tries: number; error: string | null; updated: number }[]
  ).map((r) => ({ signal: r.signal_id, chat: maskId(r.chat), state: r.state, tries: r.tries, error: clip(r.error, 160), ago_sec: Math.max(0, now - r.updated) }))
  return { last24h: byState, pending: pending.n, oldest_pending_age_sec: pending.oldest === null ? null : Math.max(0, now - pending.oldest), problems }
}

export function buildDiag(i: DiagInput): Record<string, unknown> {
  // Lưới an toàn cuối: che khóa trên TOÀN BỘ gói (phần "đang chạy" trả lỗi tự do như lastError của đẩy Telegram có thể chứa URL kèm token).
  return JSON.parse(redactSecrets(JSON.stringify(rawDiag(i)))) as Record<string, unknown>
}

function rawDiag(i: DiagInput): Record<string, unknown> {
  const { db, cfg, now } = i
  const live: Record<string, unknown> = {}
  for (const [k, fn] of Object.entries(i.live ?? {})) live[k] = section(fn)
  return {
    diag: DIAG_VERSION,
    generated_at: new Date(now * 1000).toISOString(),
    app: {
      version: i.version,
      node: process.version,
      platform: `${process.platform} ${os.release()} ${process.arch}`,
      os_name: section(() => (typeof os.version === 'function' ? os.version() : null)),
      tz_offset_min: -new Date(now * 1000).getTimezoneOffset(),
      uptime_sec: i.startedAt ? Math.max(0, now - i.startedAt) : null,
      process_uptime_sec: Math.round(process.uptime()),
      memory_mb: Math.round(process.memoryUsage().rss / 1048576),
      host_free_mem_mb: Math.round(os.freemem() / 1048576),
    },
    config: section(() => ({
      name: cfg.name,
      port: cfg.port,
      host: cfg.host,
      data_dir: cfg.dataDir,
      db_file: cfg.dbFile === ':memory:' ? ':memory:' : path.basename(cfg.dbFile),
      log_dir: cfg.logDir,
      log_level: i.control?.level() ?? cfg.logLevel,
      debug_until: i.control && i.control.debugUntil > Date.now() ? new Date(i.control.debugUntil).toISOString() : null,
      ea_key: keyInfo(cfg.eaKey),
      webhook_key: keyInfo(cfg.webhookKey),
      sync_key: keyInfo(cfg.syncKey),
      worker_host: hostOf(cfg.workerUrl),
      server_id: cfg.serverId || null,
      public_host: hostOf(cfg.publicUrl),
      quick_tunnel: cfg.quickTunnel,
      accounts: cfg.accounts.map(maskId),
      max_age_sec: cfg.maxAgeSec,
      dedupe_sec: cfg.dedupeSec,
      gateway_port: cfg.gatewayPort,
      retention_days: cfg.retentionDays,
      retention_hour: cfg.retentionHour,
      symbol_map: cfg.symbolMap ? Object.keys(cfg.symbolMap).length : null,
      tfs: cfg.tfs,
      poll_sec: cfg.pollSec,
    })),
    db: section(() => {
      let size: number | null = null
      if (cfg.dbFile !== ':memory:') {
        try {
          size = statSync(cfg.dbFile).size
        } catch {
          size = null
        }
      }
      const uv = db.prepare('PRAGMA user_version').get() as { user_version: number }
      const qc = section(() => (db.prepare('PRAGMA quick_check(1)').get() as { quick_check: string }).quick_check)
      return { size_bytes: size, schema: uv.user_version, quick_check: qc }
    }),
    signals: section(() => {
      const since = now - 86400
      const last = db.prepare('SELECT id, received_at, kind, symbol, tf, src FROM signals ORDER BY id DESC LIMIT 1').get() as
        | { id: number; received_at: number; kind: string; symbol: string | null; tf: string | null; src: string }
        | undefined
      const unknown = (
        db.prepare("SELECT id, received_at, note, raw FROM signals WHERE kind = 'unknown' ORDER BY id DESC LIMIT 10").all() as { id: number; received_at: number; note: string | null; raw: string }[]
      ).map((r) => ({ id: r.id, ago_sec: Math.max(0, now - r.received_at), reason: clip(r.note, 120), raw: clip(r.raw, 300) }))
      return {
        total: (db.prepare('SELECT COUNT(*) AS n FROM signals').get() as { n: number }).n,
        last24h: countBy(db, 'SELECT kind AS k, COUNT(*) AS n FROM signals WHERE received_at >= ? GROUP BY kind', since),
        by_source_24h: countBy(db, 'SELECT src AS k, COUNT(*) AS n FROM signals WHERE received_at >= ? GROUP BY src', since),
        last: last ? { id: last.id, ago_sec: Math.max(0, now - last.received_at), kind: last.kind, symbol: last.symbol, tf: last.tf, src: last.src } : null,
        unknown_recent: unknown,
      }
    }),
    ea: section(() => ({
      terminals: (
        db.prepare('SELECT tid, login, ea_ver, last_seen, first_seen FROM terminals ORDER BY last_seen DESC LIMIT 30').all() as {
          tid: string
          login: string | null
          ea_ver: string | null
          last_seen: number
          first_seen: number
        }[]
      ).map((t) => ({ tid: maskTid(t.tid), login: maskId(t.login), ea_ver: t.ea_ver, last_seen_ago_sec: Math.max(0, now - t.last_seen) })),
      deliveries_24h: countBy(db, 'SELECT result AS k, COUNT(*) AS n FROM deliveries WHERE at >= ? GROUP BY result', now - 86400),
      switches_off: hasTable(db, 'switches') ? (db.prepare('SELECT login FROM switches WHERE enabled = 0').all() as { login: string }[]).map((r) => maskId(r.login)) : [],
    })),
    telegram_zalo: section(() => outbox(db, 'tg_outbox', now)),
    chart: section(() => outbox(db, 'chart_outbox', now)),
    live,
    logs: i.ring
      ? {
          counts: i.ring.counts(),
          recent_problems: i.ring.list('warn', 80).map((l) => ({ at: new Date(l.at).toISOString(), level: l.level, msg: l.msg })),
          recent_all: i.ring.list('debug', 120).map((l) => `${new Date(l.at).toISOString()} ${l.level.toUpperCase()} ${l.msg}`),
        }
      : null,
  }
}

/** Tên tệp tải về: ocean-diag-<máy>-<YYYYMMDD-HHMMSS>.json (giờ UTC). */
export function diagFileName(now: number, name: string): string {
  const d = new Date(now * 1000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  const n = name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'vps'
  return `ocean-diag-${n}-${d}.json`
}
