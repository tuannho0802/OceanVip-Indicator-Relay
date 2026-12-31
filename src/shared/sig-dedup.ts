import type { Side } from './parse'

/**
 * Lọc tín hiệu trùng giá giữa nhiều indicator (bản 0.2.3, round 10 "dedup").
 *
 * Hai indicator (hoặc cùng indicator chạy ở hai khung/hai chart) có thể bắn tín hiệu vào lệnh trùng nhau: cùng symbol, cùng hướng,
 * cùng giá Entry. Nếu giao cả hai, EA mở hai bộ lệnh cho một cơ hội và nhóm Telegram/Zalo nhận hai tin giống nhau.
 * Luật: tín hiệu vào lệnh ĐẾN SAU bị hủy khi trong `min` phút quanh nó đã có một tín hiệu vào lệnh được giữ lại cùng symbol, cùng hướng
 * và Entry lệch không quá `tol` (giá, cùng đơn vị với Entry; 0 = phải đúng bằng nhau). Không xét tên indicator hay khung giờ.
 *
 * Tín hiệu bị hủy: không giao cho EA, không gửi Telegram/Zalo, không có ảnh chart. Tin cập nhật (TP/SL/30%) của lệnh bị hủy cũng bị hủy
 * theo (cùng symbol, khung, hướng và Entry với tín hiệu đã hủy), để nhóm không nhận tin TP của một lệnh không có.
 *
 * Chống trùng cũ (TradingView gửi lại CÙNG alert, khóa `entry|symbol|tf|side|entry` trong OCEAN_DEDUPE_SEC) vẫn chạy trước và không đổi.
 *
 * Nơi quyết định (xem docs/SIGNAL-DEDUP.md):
 *  - Bản cài trên VPS quyết cho EA (và cho các tin VPS tự gửi): xét trên các tín hiệu nó đã lưu, theo giờ nhận của Worker.
 *  - Worker quyết cho lượt giao Telegram/Zalo của nó (đường dự phòng): xét trên các tín hiệu đã giao cho cùng VPS.
 *  - Bên nào thấy trùng thì đánh dấu lượt giao `skipped` với lý do `dup_signal` (VPS báo Worker qua /api/tgpush/done, Worker trả VPS qua
 *    claim), nên không bên nào gửi tin đã bị bên kia hủy.
 */

export type DedupCfg = {
  /** Bật lọc trùng. Mặc định bật. */
  on: boolean
  /** Độ lệch Entry tối đa (giá). 0 = Entry phải bằng nhau. */
  tol: number
  /** Cửa sổ thời gian (phút) quanh tín hiệu đến sau. */
  min: number
}

export const DEDUP_DEFAULT: Readonly<DedupCfg> = Object.freeze({ on: true, tol: 0, min: 15 })
export const DEDUP_MAX_MIN = 1440
export const DEDUP_MAX_TOL = 100_000
/** Lý do bỏ lượt giao Telegram/Zalo (tg_deliveries.error ở Worker, tg_outbox.error ở VPS, `error` trong /api/tgpush/done). */
export const TG_DUP = 'dup_signal'
/** Tiền tố ghi chú của dòng tín hiệu bị hủy ở VPS (signals.note), sau đó là số tín hiệu được giữ. */
export const DUP_NOTE_PREFIX = 'trùng #'

/** Ba khóa cài đặt chung (settings.json của VPS, đồng bộ Worker qua TgDoc.vs). */
export type DedupSettings = { dedupOn?: boolean; dedupTol?: number; dedupMin?: number }

/** Cài đặt có hiệu lực: khóa vắng = mặc định. */
export function dedupOf(s: DedupSettings | null | undefined): DedupCfg {
  const tol = typeof s?.dedupTol === 'number' && Number.isFinite(s.dedupTol) && s.dedupTol >= 0 && s.dedupTol <= DEDUP_MAX_TOL ? s.dedupTol : DEDUP_DEFAULT.tol
  const min = typeof s?.dedupMin === 'number' && Number.isInteger(s.dedupMin) && s.dedupMin >= 1 && s.dedupMin <= DEDUP_MAX_MIN ? s.dedupMin : DEDUP_DEFAULT.min
  return { on: typeof s?.dedupOn === 'boolean' ? s.dedupOn : DEDUP_DEFAULT.on, tol, min }
}

/** Kiểm ba khóa (cùng luật cho trang Cài đặt VPS và trang Worker). Vắng = giữ nguyên; null / '' = về mặc định. Lỗi tiếng Việt. */
export function normalizeDedup(input: Record<string, unknown>): { ok: true; value: DedupSettings; remove: ('dedupOn' | 'dedupTol' | 'dedupMin')[] } | { ok: false; error: string } {
  const value: DedupSettings = {}
  const remove: ('dedupOn' | 'dedupTol' | 'dedupMin')[] = []
  if ('dedupOn' in input) {
    const v = input.dedupOn
    if (v === null) remove.push('dedupOn')
    else if (typeof v !== 'boolean') return { ok: false, error: 'Lọc tín hiệu trùng phải là bật hoặc tắt.' }
    else value.dedupOn = v
  }
  if ('dedupTol' in input) {
    const v = input.dedupTol
    if (v === null || (typeof v === 'string' && v.trim() === '')) remove.push('dedupTol')
    else {
      const n = typeof v === 'string' ? (/^\d{1,6}(?:[.,]\d{1,8})?$/.test(v.trim()) ? Number(v.trim().replace(',', '.')) : NaN) : v
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > DEDUP_MAX_TOL) {
        return { ok: false, error: `Độ lệch giá Entry tối đa phải là số từ 0 đến ${DEDUP_MAX_TOL} (0 = phải trùng đúng giá, mặc định ${DEDUP_DEFAULT.tol}).` }
      }
      value.dedupTol = n
    }
  }
  if ('dedupMin' in input) {
    const v = input.dedupMin
    if (v === null || (typeof v === 'string' && v.trim() === '')) remove.push('dedupMin')
    else {
      const n = typeof v === 'string' ? (/^\d{1,4}$/.test(v.trim()) ? Number(v.trim()) : NaN) : v
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > DEDUP_MAX_MIN) {
        return { ok: false, error: `Thời gian xét trùng phải là số phút nguyên từ 1 đến ${DEDUP_MAX_MIN} (mặc định ${DEDUP_DEFAULT.min}).` }
      }
      value.dedupMin = n
    }
  }
  return { ok: true, value, remove }
}

/** Một tín hiệu vào lệnh đã được giữ lại, để so với tín hiệu mới. `at` = giây Unix lúc nhận (giờ Worker nếu đến từ Worker). */
export type DedupCand = { id: number; at: number; symbol: string; side: Side | string; entry: number; tf?: string | null }
export type DedupNew = { at: number; symbol: string; side: Side | string; entry: number }

/** Hai giá Entry có coi là trùng không (sai số làm tròn số thực được bỏ qua). */
export function sameEntry(a: number, b: number, tol: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  return Math.abs(a - b) <= Math.max(0, tol) + 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
}

/**
 * Tín hiệu `sig` có trùng một tín hiệu đã giữ trong `cands` không. Trả tín hiệu được giữ sớm nhất (giờ nhận, rồi số) mà nó trùng, hoặc null.
 * `cands` chỉ nên gồm tín hiệu đã được GIỮ (không gồm tín hiệu đã bị hủy), để một chuỗi tín hiệu cách nhau đều không bị hủy dây chuyền.
 */
export function findDup(sig: DedupNew, cands: readonly DedupCand[], cfg: DedupCfg): DedupCand | null {
  if (!cfg.on) return null
  const win = cfg.min * 60
  const sym = sig.symbol.toUpperCase()
  const side = String(sig.side).toLowerCase()
  let best: DedupCand | null = null
  for (const c of cands) {
    if (c.symbol.toUpperCase() !== sym || String(c.side).toLowerCase() !== side) continue
    if (Math.abs(sig.at - c.at) > win) continue
    if (!sameEntry(sig.entry, c.entry, cfg.tol)) continue
    if (!best || c.at < best.at || (c.at === best.at && c.id < best.id)) best = c
  }
  return best
}

/** Ghi chú của tín hiệu bị hủy (hiện trên giao diện VPS). Bắt đầu bằng DUP_NOTE_PREFIX + số tín hiệu được giữ. */
export function dupNote(keptId: number, kind: 'entry' | 'update', d?: { dEntry: number; dSec: number; tf?: string | null }): string {
  if (kind === 'update') return `${DUP_NOTE_PREFIX}${keptId}: tin cập nhật của tín hiệu trùng đã hủy`
  const parts = [`${DUP_NOTE_PREFIX}${keptId}: hủy vì trùng giá với tín hiệu đến trước`]
  if (d) {
    parts.push(`lệch ${fmtNum(d.dEntry)}`)
    parts.push(`${d.dSec >= 0 ? 'sau' : 'trước'} ${Math.abs(Math.round(d.dSec))} giây`)
    if (d.tf) parts.push(`khung ${d.tf}`)
  }
  return parts.join(', ')
}

/** Số tín hiệu được giữ ghi trong ghi chú của dòng bị hủy; null nếu không phải ghi chú trùng. */
export function dupOfNote(note: string | null | undefined): number | null {
  if (!note || !note.startsWith(DUP_NOTE_PREFIX)) return null
  const m = /^\d+/.exec(note.slice(DUP_NOTE_PREFIX.length))
  return m ? Number(m[0]) : null
}

const fmtNum = (n: number): string => String(Math.round(Math.abs(n) * 1e8) / 1e8)
