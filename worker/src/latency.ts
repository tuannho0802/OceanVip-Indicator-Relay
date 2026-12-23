import { type Quant, quantiles } from '../../src/shared/latency'
import { notMigrated } from './deliver'
import type { Env } from './handler'

/**
 * Số đo độ trễ từng chặng phía Worker (cột của migrations/0009_fast_path_latency.sql). Chỉ đọc cho trang quản lý.
 * D1 chưa áp 0009 thì trả rỗng, không làm hỏng trang.
 */

/** Một VPS nhận một tín hiệu: ms từ lúc Worker nhận webhook tới lúc VPS xác nhận (giờ Worker), và số đo phía VPS (giờ VPS). */
export type Hop = { server: string; via: string | null; vps_ms: number | null; ea_ms: number | null; fill_ms: number | null }
export type ServerLatency = { n: number; vps: Quant; ea: Quant; fill: Quant; pulled: number }

const WINDOW_SEC = 86_400

type Row = { sid: number; server: string; recv_ms: number | null; at_ms: number | null; via: string | null; ea_ms: number | null; fill_ms: number | null }

const vpsHop = (r: Row): number | null => (r.recv_ms !== null && r.at_ms !== null ? Math.max(0, r.at_ms - r.recv_ms) : null)

/** Độ trễ từng tín hiệu (theo từng VPS) cho tab Tín hiệu. */
export async function signalHops(env: Env, sids: number[]): Promise<Map<number, Hop[]>> {
  const out = new Map<number, Hop[]>()
  if (sids.length === 0) return out
  let rows: Row[]
  try {
    rows = (
      await env.DB.prepare(
        'SELECT d.sid, d.server, s.recv_ms, d.at_ms, d.via, d.ea_ms, d.fill_ms FROM deliveries d JOIN signals s ON s.id = d.sid WHERE d.sid IN (SELECT value FROM json_each(?))',
      )
        .bind(JSON.stringify(sids))
        .all<Row>()
    ).results
  } catch (e) {
    if (notMigrated(e)) return out
    throw e
  }
  for (const r of rows) {
    const list = out.get(r.sid) ?? []
    list.push({ server: r.server, via: r.via, vps_ms: vpsHop(r), ea_ms: r.ea_ms, fill_ms: r.fill_ms })
    out.set(r.sid, list)
  }
  return out
}

/**
 * Thống kê 24 giờ theo VPS: chặng Worker → VPS chỉ tính tín hiệu tới bằng đường đẩy (kéo bù chậm theo chu kỳ kéo, tính riêng ở `pulled`).
 * Tối đa 5.000 dòng mới nhất (đủ cho vài trăm tín hiệu mỗi ngày x vài VPS).
 */
export async function latencyByServer(env: Env, servers: string[], now: number): Promise<Map<string, ServerLatency>> {
  const out = new Map<string, ServerLatency>()
  if (servers.length === 0) return out
  let rows: Row[]
  try {
    rows = (
      await env.DB.prepare(
        'SELECT d.sid, d.server, s.recv_ms, d.at_ms, d.via, d.ea_ms, d.fill_ms FROM deliveries d JOIN signals s ON s.id = d.sid ' +
          'WHERE s.created >= ? AND d.at_ms IS NOT NULL AND d.server IN (SELECT value FROM json_each(?)) ORDER BY d.sid DESC LIMIT 5000',
      )
        .bind(now - WINDOW_SEC, JSON.stringify(servers))
        .all<Row>()
    ).results
  } catch (e) {
    if (notMigrated(e)) return out
    throw e
  }
  const acc = new Map<string, { vps: number[]; ea: (number | null)[]; fill: (number | null)[]; n: number; pulled: number }>()
  for (const r of rows) {
    const a = acc.get(r.server) ?? { vps: [], ea: [], fill: [], n: 0, pulled: 0 }
    a.n++
    if (r.via === 'pull') a.pulled++
    else {
      const v = vpsHop(r)
      if (v !== null) a.vps.push(v)
    }
    a.ea.push(r.ea_ms)
    a.fill.push(r.fill_ms)
    acc.set(r.server, a)
  }
  for (const [k, a] of acc) out.set(k, { n: a.n, pulled: a.pulled, vps: quantiles(a.vps), ea: quantiles(a.ea), fill: quantiles(a.fill) })
  return out
}
