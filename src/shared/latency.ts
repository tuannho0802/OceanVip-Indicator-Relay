/**
 * Đo độ trễ từng chặng + cảnh báo lệch giờ sớm: phần dùng chung cho Worker và bản cài trên VPS.
 *
 * Các chặng của một tín hiệu:
 *   Worker nhận (signals.recv_ms, giờ Worker) → VPS nhận → EA nhận (Server giao tín hiệu trong phản hồi ping của EA) → EA báo khớp lệnh.
 * - "Worker → VPS" Worker tự đo trên đồng hồ của nó (từ lúc nhận webhook tới lúc VPS trả 200), nên không bị lệch giờ làm sai.
 * - "VPS → EA" và "VPS → khớp" VPS đo trên đồng hồ của VPS rồi báo ngược về Worker (kèm phản hồi của lần đẩy sau, hoặc kèm /api/ack),
 *   nên không tốn thêm request Worker nào.
 * - Lệch giờ giữa VPS và Worker: chữ ký HMAC bị từ chối khi lệch quá SKEW_SEC (300 giây, src/shared/hmac.ts). Hai bên ước lượng lệch giờ
 *   ở mỗi lần nói chuyện sẵn có (đẩy, kéo bù) và cảnh báo từ SKEW_WARN_SEC, trước khi tín hiệu bị từ chối.
 */

/** Lệch giờ từ mức này (giây) thì cảnh báo vàng: nên đồng bộ giờ Windows. */
export const SKEW_WARN_SEC = 30
/** Lệch giờ từ mức này (giây) thì cảnh báo đỏ: sắp chạm ngưỡng 300 giây, tín hiệu sẽ bị từ chối. */
export const SKEW_ALERT_SEC = 120
/** Ước lượng lệch giờ cũ hơn chừng này (giây) thì không còn đáng tin để cảnh báo. */
export const SKEW_STALE_SEC = 3 * 3600

export type SkewLevel = 'ok' | 'warn' | 'alert'

/** Mức cảnh báo theo độ lệch (ms, có dấu: dương = VPS chạy nhanh hơn Worker). */
export function skewLevel(ms: number | null | undefined): SkewLevel {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'ok'
  const s = Math.abs(ms) / 1000
  return s >= SKEW_ALERT_SEC ? 'alert' : s >= SKEW_WARN_SEC ? 'warn' : 'ok'
}

/**
 * Ước lượng lệch giờ kiểu Cristian: gửi lúc `sentMs`, nhận phản hồi lúc `gotMs` (đồng hồ của mình), phía bên kia báo giờ `remoteMs`.
 * Kết quả = giờ bên kia − giờ mình (ms), sai số tối đa ± nửa thời gian khứ hồi. null nếu dữ liệu vô lý.
 */
export function estimateSkew(sentMs: number, gotMs: number, remoteMs: unknown): number | null {
  if (typeof remoteMs !== 'number' || !Number.isFinite(remoteMs) || remoteMs <= 0) return null
  if (!Number.isFinite(sentMs) || !Number.isFinite(gotMs) || gotMs < sentMs) return null
  return Math.round(remoteMs - (sentMs + gotMs) / 2)
}

export type Quant = { n: number; p50: number | null; p95: number | null; max: number | null }

/** Trung vị, p95 và lớn nhất của một dãy số (ms). Bỏ giá trị âm/không hợp lệ (đồng hồ chỉnh ngược). */
export function quantiles(values: readonly (number | null | undefined)[]): Quant {
  const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0).sort((a, b) => a - b)
  if (v.length === 0) return { n: 0, p50: null, p95: null, max: null }
  const at = (q: number) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(q * v.length) - 1))] as number
  return { n: v.length, p50: at(0.5), p95: at(0.95), max: v[v.length - 1] as number }
}

/**
 * Báo cáo độ trễ phía VPS cho một tín hiệu đến từ Worker: `wid` = signals.id của Worker, `ea` = ms từ lúc VPS nhận tới lúc terminal đầu tiên
 * nhận tín hiệu, `fill` = ms từ lúc VPS nhận tới lúc EA đầu tiên báo đã vào lệnh. null = chưa có (EA tắt, lọc symbol, chưa khớp...).
 */
export type LatItem = { wid: number; ea: number | null; fill: number | null }

/** Tối đa bao nhiêu mục một lần báo (giữ thân phản hồi nhỏ). */
export const LAT_MAX_ITEMS = 50
/** Chặn số liệu vô lý (đồng hồ nhảy): quá 1 giờ thì coi như không có. */
const LAT_MAX_MS = 3_600_000

const msOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= LAT_MAX_MS ? Math.round(v) : null)

/** Lọc danh sách báo cáo nhận từ phía bên kia (Worker đọc từ VPS). */
export function sanitizeLatItems(v: unknown): LatItem[] {
  if (!Array.isArray(v)) return []
  const out: LatItem[] = []
  for (const x of v.slice(0, LAT_MAX_ITEMS) as Record<string, unknown>[]) {
    if (!x || typeof x !== 'object' || !Number.isInteger(x.wid) || (x.wid as number) <= 0) continue
    const ea = msOrNull(x.ea)
    const fill = msOrNull(x.fill)
    if (ea === null && fill === null) continue
    out.push({ wid: x.wid as number, ea, fill })
  }
  return out
}

/** Kết quả ack của EA có nghĩa là đã vào lệnh thị trường (ít nhất một chân) không: `opened:3`, `opened:2+pending:1`, `partial:2/3_...`. */
export const isFillResult = (r: string): boolean => /(^|\+)opened:\d/.test(r) || /^partial:\d+\/\d+/.test(r)

/** Hiển thị ms gọn: 850ms, 1.2s, 75s. */
export function fmtMs(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '–'
  if (Math.abs(ms) < 1000) return `${Math.round(ms)}ms`
  if (Math.abs(ms) < 10_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.round(ms / 1000)}s`
}
