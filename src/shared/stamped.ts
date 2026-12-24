/**
 * Cấu hình "từng trường một mốc sửa" dùng cho phần đồng bộ VPS ⇄ Worker (bản 0.1.7, worker-parity).
 *
 * Cấu hình ảnh tổng kết (TgDoc.pf) và cài đặt chung của VPS (TgDoc.vs) không có bản ghi theo ID như bot/nhóm, nên không gộp được theo
 * `updated` của cả bản ghi mà không làm mất sửa đổi: VPS đổi ngưỡng đúng lúc Worker đổi màu ảnh thì gộp cả khối sẽ bỏ một trong hai.
 * Ở đây mỗi trường (khóa) có mốc sửa riêng (`at`, giây Unix): gộp hai bên thì khóa nào sửa sau thắng, hòa thì bên `primary` thắng.
 * Giá trị `null` = trường đã bị bỏ (về mặc định) và vẫn giữ mốc để lần gộp sau không hồi sinh giá trị cũ.
 */
export type Stamped = { v: Record<string, unknown>; at: Record<string, number> }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const okStamp = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 1e11

/** Đọc phần đồng bộ từ dữ liệu lạ. Khóa sai mẫu / thiếu mốc bị bỏ; quá `maxBytes` (JSON) thì bỏ cả phần (giữ bản đang có). */
export function sanitizeStamped(input: unknown, keyRe: RegExp, maxKeys: number, maxBytes: number): Stamped | undefined {
  if (!isObj(input) || !isObj(input.v) || !isObj(input.at)) return undefined
  const out: Stamped = { v: {}, at: {} }
  let n = 0
  for (const k of Object.keys(input.v).sort()) {
    if (!keyRe.test(k) || !okStamp(input.at[k])) continue
    if (++n > maxKeys) break
    const val = input.v[k]
    if (val === undefined || typeof val === 'function') continue
    out.v[k] = val
    out.at[k] = input.at[k] as number
  }
  if (JSON.stringify(out).length > maxBytes) return undefined
  return out
}

/** Gộp theo từng khóa: mốc lớn hơn thắng, hòa thì `primary`. Một bên vắng (bản cũ chưa biết phần này) thì giữ bên kia. */
export function mergeStamped(primary: Stamped | undefined, other: Stamped | undefined): Stamped | undefined {
  if (!primary) return other
  if (!other) return primary
  const out: Stamped = { v: { ...primary.v }, at: { ...primary.at } }
  for (const k of Object.keys(other.v)) {
    const a = primary.at[k]
    const b = other.at[k] as number
    if (a === undefined || b > a) {
      out.v[k] = other.v[k]
      out.at[k] = b
    }
  }
  return sortStamped(out)
}

/** Sắp khóa theo thứ tự chữ (để so hai bản bằng JSON không lệch vì thứ tự). */
export function sortStamped(s: Stamped): Stamped {
  const keys = Object.keys(s.v).sort()
  return { v: Object.fromEntries(keys.map((k) => [k, s.v[k]])), at: Object.fromEntries(keys.map((k) => [k, s.at[k] as number])) }
}

/**
 * Sau một lần sửa tại chỗ: khóa nào đổi giá trị (thêm mới, đổi, hoặc biến mất → null) thì đóng mốc mới, luôn lớn hơn mốc cũ của khóa đó
 * (sửa hai lần trong cùng một giây vẫn thắng khi gộp). Khóa không đổi giữ nguyên mốc.
 */
export function restamp(prev: Stamped | undefined, next: Record<string, unknown>, now: number): Stamped {
  const out: Stamped = { v: {}, at: {} }
  const keys = new Set([...Object.keys(prev?.v ?? {}), ...Object.keys(next)])
  for (const k of keys) {
    const nv = k in next && next[k] !== undefined ? next[k] : null
    const had = prev !== undefined && k in prev.v
    const same = had && JSON.stringify(prev.v[k]) === JSON.stringify(nv)
    out.v[k] = nv
    out.at[k] = same ? (prev.at[k] as number) : Math.max(now, (prev?.at[k] ?? 0) + 1)
  }
  return sortStamped(out)
}

/** Giá trị (bỏ mốc) có giống nhau không. */
export const sameValues = (a: Stamped | undefined, b: Stamped | undefined): boolean => JSON.stringify(a ? sortStamped(a).v : null) === JSON.stringify(b ? sortStamped(b).v : null)
