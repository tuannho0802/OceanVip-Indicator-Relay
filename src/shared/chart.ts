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
