/**
 * Ảnh chart vị thế cho tin Entry (bản 0.1.7): phần dùng chung, không phụ thuộc Node (Worker cũng import được).
 * Nến lấy từ EA MT4/MT5 qua Gateway (dòng `C|` / khóa `bars=`, docs/PROTOCOL.md); Server dựng ảnh bằng TradingView Lightweight Charts™.
 */

/** Một cây nến: giờ mở cửa UTC (giây), mở, cao, thấp, đóng. */
export type Bar = { t: number; o: number; h: number; l: number; c: number }

/** Số cây nến xin EA cho mỗi ảnh (EA giới hạn 300, khung thiếu thì EA tự lấy khung nhỏ hơn và gửi nhiều hơn). */
export const CHART_BARS = 90
/** Chờ nến của EA tối đa chừng này (ms) rồi vẽ ảnh không có nến (tin Entry không bao giờ chờ ảnh: tin chữ đã gửi trước). */
export const CHART_BARS_WAIT_MS = 6000
/** Ảnh gửi trễ hơn chừng này (giây) sau khi nhận tín hiệu thì bỏ (ảnh cũ vô ích, có khi gây hiểu nhầm). */
export const CHART_MAX_AGE_SEC = 600

/**
 * Khung thời gian của tín hiệu (TradingView/indicator) → phút. `M3`, `M15`, `H1`, `H4`, `D1`, `1D`, `W1`, số trơn (`15` = 15 phút).
 * null = không đọc được (ảnh vẫn vẽ được, chỉ không xin được nến).
 */
export function tfMinutes(tf: string | null | undefined): number | null {
  const s = String(tf ?? '').trim().toUpperCase()
  let m = /^(?:M)?(\d{1,4})$/.exec(s)
  if (m) return Number(m[1]) > 0 ? Number(m[1]) : null
  m = /^M(\d{1,3})$/.exec(s)
  if (m) return Number(m[1])
  m = /^H(\d{1,2})$/.exec(s) ?? /^(\d{1,2})H$/.exec(s)
  if (m) return Number(m[1]) * 60
  m = /^D(\d?)$/.exec(s) ?? /^(\d?)D$/.exec(s)
  if (m) return (Number(m[1] || 1) || 1) * 1440
  m = /^W(\d?)$/.exec(s) ?? /^(\d?)W$/.exec(s)
  if (m) return (Number(m[1] || 1) || 1) * 10080
  return null
}

/** Kiểm + chuẩn hóa nến (bỏ dòng hỏng, sắp theo giờ, bỏ trùng giờ). */
export function cleanBars(items: unknown, max = 1000): Bar[] {
  if (!Array.isArray(items)) return []
  const out: Bar[] = []
  for (const x of items.slice(-max)) {
    const a = Array.isArray(x) ? x : x && typeof x === 'object' ? [(x as Bar).t, (x as Bar).o, (x as Bar).h, (x as Bar).l, (x as Bar).c] : []
    const [t, o, h, l, c] = a.map(Number) as number[]
    if (![t, o, h, l, c].every((v) => Number.isFinite(v))) continue
    if (!Number.isInteger(t) || (t as number) <= 0 || (o as number) <= 0) continue
    if ((h as number) < Math.max(o as number, c as number) || (l as number) > Math.min(o as number, c as number)) continue
    out.push({ t: t as number, o: o as number, h: h as number, l: l as number, c: c as number })
  }
  out.sort((a, b) => a.t - b.t)
  return out.filter((b, i) => i === 0 || b.t !== (out[i - 1] as Bar).t)
}

/** Gộp nến khung nhỏ (`srcMin` phút) thành khung `dstMin` phút (MT4 không có M3: EA gửi M1, Server gộp). Mốc chia theo giờ UTC. */
export function aggregateBars(bars: readonly Bar[], srcMin: number, dstMin: number): Bar[] {
  if (!(srcMin > 0) || !(dstMin > 0) || dstMin <= srcMin || dstMin % srcMin !== 0) return [...bars]
  const span = dstMin * 60
  const out: Bar[] = []
  for (const b of bars) {
    const t = Math.floor(b.t / span) * span
    const last = out[out.length - 1]
    if (last && last.t === t) {
      last.h = Math.max(last.h, b.h)
      last.l = Math.min(last.l, b.l)
      last.c = b.c
    } else out.push({ t, o: b.o, h: b.h, l: b.l, c: b.c })
  }
  return out
}

/** Bỏ tiền tố sàn TradingView trên ảnh: `OANDA:XAUUSD` → `XAUUSD`. */
export const bareSymbol = (s: string): string => String(s ?? '').replace(/^[^:]*:/, '').trim().toUpperCase().slice(0, 24)

/**
 * Nến có "tới" lúc vào lệnh không (bản 0.1.8): nến cuối phải là nến chứa lúc tín hiệu hoặc ngay trước đó.
 * Nến cũ hơn = dữ liệu cũ (bản nhớ đệm từ lần xin trước, hoặc lịch sử của terminal chưa đồng bộ) → ảnh sẽ thiếu các nến gần nhất
 * và hộp vị thế lệch giờ (lỗi ảnh 13:00 nến dừng ở 12:40).
 */
export function barsReachSignal(bars: readonly Bar[], at: number, tfMin: number): boolean {
  if (bars.length === 0 || !(tfMin > 0)) return false
  const span = tfMin * 60
  const sigBar = Math.floor(at / span) * span
  return (bars[bars.length - 1] as Bar).t >= sigBar - span
}

/**
 * Thông tin EA gửi kèm nến (EA MT5 0.11.0 / MT4 0.10.0, dòng `@` cuối `bars=`), đo CÙNG một lúc khi EA dựng câu trả lời:
 *  - `off`: độ lệch giờ sàn − UTC (giây) EA đã trừ khỏi giờ nến (làm tròn 30 phút);
 *  - `bnow`: giờ sàn lúc đó (MT5 TimeTradeServer; MT4 TimeCurrent + thời gian từ tick cuối của terminal);
 *  - `gmt`: TimeGMT() của máy VPS lúc đó;
 *  - `tick`: giờ sàn của tick cuối của CHÍNH symbol đó;
 *  - `sync`: terminal báo lịch sử symbol/khung đã đồng bộ (MT5 SERIES_SYNCHRONIZED; MT4 không có lỗi 4066 và nến cuối chứa tick cuối).
 */
export type BarsMeta = { off: number; bnow: number; gmt: number; tick: number; sync: boolean }

/** Đọc thông tin `@` (Gateway đã kiểm); sai dạng = undefined (coi như EA đời cũ). */
export function barsMetaOf(v: unknown): BarsMeta | undefined {
  if (!v || typeof v !== 'object') return undefined
  const m = v as Record<string, unknown>
  const n = ['off', 'bnow', 'gmt', 'tick'].map((k) => m[k])
  if (!n.every((x) => typeof x === 'number' && Number.isSafeInteger(x))) return undefined
  const [off, bnow, gmt, tick] = n as number[]
  if (Math.abs(off as number) > 14 * 3600 + 1800 || (bnow as number) <= 0 || (gmt as number) <= 0 || (tick as number) < 0) return undefined
  return { off: off as number, bnow: bnow as number, gmt: gmt as number, tick: tick as number, sync: m.sync === true }
}

/** Nến cho kiểm "đúng giờ": nến đã gộp theo khung vẽ + nến cuối của khung EA thật sự gửi (trước khi gộp). */
export type FreshInput = {
  bars: readonly Bar[]
  tfMin: number
  /** Khung (phút) EA gửi (M1 khi MT4 gộp ra M3). */
  srcMin: number
  /** Giờ mở (UTC theo `off` của EA) của nến cuối EA gửi, trước khi gộp. */
  srcLast: number
  meta?: BarsMeta
  /** Giờ VPS lúc Server nhận câu trả lời (giây). */
  recvAt: number
}

/** Lý do ảnh KHÔNG được vẽ nến (log + trạng thái ảnh). */
export type FreshReason = 'no_bars' | 'not_synced' | 'no_ticks' | 'stale' | 'future' | 'old_snapshot' | 'too_few' | 'price_far'

export type FreshVerdict =
  | { ok: true; /** Giờ tín hiệu theo đồng hồ của nến (đã bù lệch đồng hồ VPS − sàn). */ at: number; /** Lệch đồng hồ VPS so với giờ sàn (giây, + = VPS chậm). */ clockErr: number; kept: Bar[] }
  | { ok: false; reason: FreshReason; detail: string }

/** Tối thiểu số nến trước Entry để vẽ (ít hơn thì ảnh vô nghĩa). */
export const CHART_MIN_BARS = 10
/** Tick cuối của symbol cũ hơn chừng này (giây, theo giờ sàn) = sàn đóng/không có giá/terminal mất kết nối. */
export const CHART_TICK_MAX_AGE = 180
/** EA đời cũ (không có `@`): nến cuối phải kết thúc không quá chừng này (giây) trước lúc Server nhận. */
export const CHART_OLD_EA_SLACK = 120

const hm = (t: number): string => new Date(t * 1000).toISOString().slice(11, 16)

/**
 * CHỐT CHẶN ảnh chart (bản 0.1.9): chỉ cho vẽ nến khi chắc chắn nến đúng tới lúc Entry. Không đạt = KHÔNG vẽ nến (ảnh bị bỏ, tin chữ không đổi).
 *  1. Có `@` (EA mới): terminal báo đồng bộ; symbol có tick trong CHART_TICK_MAX_AGE giây; nến cuối EA gửi CHỨA tick cuối của symbol
 *     (lịch sử MT4 chưa cập nhật = nến cuối cũ hơn tick cuối → bắt được, không phụ thuộc đồng hồ); dữ liệu lấy SAU lúc tín hiệu.
 *     Giờ tín hiệu được đổi sang đồng hồ của nến bằng chính phép đo của EA (lệch đồng hồ VPS − sàn không làm lệch nến so với Entry).
 *  2. Không có `@` (EA cũ): nến cuối phải kết thúc trong CHART_OLD_EA_SLACK giây trước lúc Server nhận, và không nằm ở tương lai.
 *  3. Cả hai: nến tới đúng nến tín hiệu (hoặc nến ngay trước), ít nhất CHART_MIN_BARS nến, giá Entry nằm trong vùng giá của nến quanh lúc tín hiệu
 *     (lệch xa = sai symbol/sai giờ).
 */
export function checkChartBars(r: FreshInput, sig: { at: number; entry: number }): FreshVerdict {
  const no = (reason: FreshReason, detail: string): FreshVerdict => ({ ok: false, reason, detail })
  if (r.bars.length === 0 || !(r.tfMin > 0) || !(r.srcMin > 0)) return no('no_bars', 'EA không gửi nến')
  const srcSpan = r.srcMin * 60
  let at = sig.at
  let clockErr = 0
  const m = r.meta
  if (m) {
    if (!m.sync) return no('not_synced', 'terminal báo lịch sử chưa đồng bộ')
    const tickAge = m.bnow - m.tick
    if (m.tick <= 0 || tickAge > CHART_TICK_MAX_AGE) return no('no_ticks', `tick cuối của symbol đã ${Math.max(0, tickAge)} giây (sàn đóng / không có giá)`)
    const lastB = r.srcLast + m.off
    if (!(lastB <= m.tick + 1 && m.tick < lastB + srcSpan + 1))
      return no('not_synced', `nến cuối ${hm(lastB)} không chứa tick cuối ${hm(m.tick)} (giờ sàn): lịch sử terminal chưa cập nhật`)
    clockErr = m.bnow - m.gmt - m.off
    at = sig.at + clockErr
    const snap = m.bnow - m.off
    if (snap < at - 5) return no('old_snapshot', `nến lấy lúc ${hm(snap)} UTC, trước tín hiệu ${hm(at)} UTC`)
  } else {
    const end = r.srcLast + srcSpan
    if (r.srcLast > r.recvAt + CHART_OLD_EA_SLACK) return no('future', `nến cuối ${hm(r.srcLast)} UTC ở sau giờ VPS ${hm(r.recvAt)} UTC (lệch giờ sàn?)`)
    if (r.recvAt - end > CHART_OLD_EA_SLACK) return no('stale', `nến cuối ${hm(r.srcLast)} UTC, nhận lúc ${hm(r.recvAt)} UTC: lịch sử terminal cũ`)
    if (r.recvAt < at - 5) return no('old_snapshot', 'nến nhận trước lúc tín hiệu')
  }
  const kept = r.bars.filter((b) => b.t <= at)
  if (!barsReachSignal(kept, at, r.tfMin)) {
    const last = kept[kept.length - 1]?.t
    return no('stale', last === undefined ? `không có nến nào trước tín hiệu ${hm(at)} UTC` : `nến dừng ở ${hm(last)} UTC, tín hiệu lúc ${hm(at)} UTC`)
  }
  if (kept.length < CHART_MIN_BARS) return no('too_few', `chỉ có ${kept.length} nến trước tín hiệu`)
  // Giá: Entry phải nằm trong vùng giá của 2 nến cuối (± sai khác giữa các sàn). Lệch xa = sai symbol (VD tài khoản cent) hoặc sai giờ.
  const near = kept.slice(-2)
  const recent = kept.slice(-20)
  const avg = recent.reduce((s, b) => s + (b.h - b.l), 0) / recent.length
  const tol = Math.max(Math.abs(sig.entry) * 0.0015, avg * 2)
  const lo = Math.min(...near.map((b) => b.l)) - tol
  const hi = Math.max(...near.map((b) => b.h)) + tol
  if (Number.isFinite(sig.entry) && sig.entry > 0 && (sig.entry < lo || sig.entry > hi))
    return no('price_far', `Entry ${sig.entry} ngoài vùng giá nến ${(lo + tol).toFixed(3)}–${(hi - tol).toFixed(3)}`)
  return { ok: true, at, clockErr, kept }
}

/** Lời tiếng Việt ngắn cho từng lý do (giao diện, log). */
export const FRESH_REASON_TEXT: Record<FreshReason, string> = {
  no_bars: 'EA chưa gửi nến',
  not_synced: 'lịch sử nến trên terminal chưa cập nhật',
  no_ticks: 'symbol không có giá mới (sàn đóng?)',
  stale: 'nến của EA dừng trước giờ Entry',
  future: 'giờ nến lệch (giờ sàn/đồng hồ VPS)',
  old_snapshot: 'nến lấy trước giờ Entry',
  too_few: 'quá ít nến trước Entry',
  price_far: 'giá nến không khớp giá Entry',
}
