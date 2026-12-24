import { type TgFormat, detectKind } from './tg-format'
import type { Parsed } from './parse'

/**
 * Bỏ qua từng loại tin theo nhóm (bản 0.1.7, round 6 "msg-skip"). Dùng chung cho Server (VPS) và Worker.
 *
 * Mỗi nhóm Telegram / nhóm Zalo có một danh sách `skip`: các loại tin KHÔNG gửi vào nhóm đó. Tin Entry (vào lệnh) không bao giờ bỏ được:
 * nó là mốc của cả lệnh (tin cập nhật trả lời / trích đúng tin Entry), nên bỏ tin 30%/TP/SL không làm đứt chuỗi trả lời của các tin sau.
 *
 * Loại tin tín hiệu được nhận ra bằng từ khóa như mẫu tin (src/shared/tg-format.ts, `detectKind` với từ khóa của VPS). Tin cập nhật không
 * khớp từ khóa nào là loại `other`. Ảnh tổng kết lợi nhuận có hai loại: định kỳ (`card_period`) và chạm mốc lợi nhuận (`card_goal`).
 * Vắng `skip` = không bỏ gì (mặc định). Ảnh chart vị thế kèm tin Entry có công tắc riêng (chart-capture), không nằm ở đây.
 */

export const SKIP_KINDS = ['protect', 'tp1', 'tp2', 'tp3', 'sl', 'other', 'card_period', 'card_goal'] as const
export type SkipKind = (typeof SKIP_KINDS)[number]
/** Loại tin của một tin sẽ gửi: các loại bỏ được + `entry` (không bao giờ bỏ). */
export type MsgKind = SkipKind | 'entry'

export const SKIP_LABEL: Record<MsgKind, string> = {
  entry: 'Vào lệnh (Entry)',
  protect: 'Bảo vệ 30%',
  tp1: 'Chạm TP1',
  tp2: 'Chạm TP2',
  tp3: 'Chạm TP3',
  sl: 'Chạm Stop Loss',
  other: 'Tin cập nhật khác',
  card_period: 'Ảnh tổng kết định kỳ',
  card_goal: 'Ảnh chạm mốc lợi nhuận',
}

/** Giải thích ngắn hiện khi rê chuột / dưới công tắc. */
export const SKIP_HINT: Record<MsgKind, string> = {
  entry: 'Tin vào lệnh luôn được gửi: các tin sau của lệnh trả lời (Telegram) hoặc trích (Zalo) đúng tin này.',
  protect: 'Tin "TP 30% PROTECTED" (dời SL về hòa vốn).',
  tp1: 'Tin chạm TP1.',
  tp2: 'Tin chạm TP2.',
  tp3: 'Tin chạm TP3.',
  sl: 'Tin chạm Stop Loss.',
  other: 'Tin cập nhật của lệnh không khớp từ khóa loại nào ở trên.',
  card_period: 'Ảnh tổng kết lợi nhuận gửi theo chu kỳ (mỗi vài giờ).',
  card_goal: 'Ảnh gửi khi lợi nhuận chạm mốc trong khung giờ đã đặt.',
}

/** Lý do ghi vào cột error của lượt giao bị bỏ vì nhóm tắt loại tin này (hiện trên giao diện/log). */
export const TG_SKIP_KIND = 'skip_kind'

const KNOWN = new Set<string>(SKIP_KINDS)

/** Đọc danh sách đã lưu (mạng, DB). Loại lạ / `entry` bị bỏ, không trùng, theo thứ tự SKIP_KINDS. undefined = vắng / hỏng. */
export function sanitizeSkip(v: unknown): SkipKind[] | undefined {
  if (!Array.isArray(v) || v.length > 64) return undefined
  const s = new Set(v.filter((x): x is string => typeof x === 'string' && KNOWN.has(x)))
  return SKIP_KINDS.filter((k) => s.has(k))
}

/**
 * Ô người dùng gửi lên (PATCH nhóm `{skip}`): mảng tên loại, hoặc object `{tp1: true, sl: false}`. `null` = về mặc định (không bỏ gì, lưu `[]`).
 * Có `entry` (đòi tắt tin vào lệnh) hoặc loại lạ = lỗi, để giao diện cũ/sai không lặng lẽ lưu khác ý người dùng.
 */
export function parseSkipInput(v: unknown): { ok: true; value: SkipKind[] } | { ok: false; error: string } {
  if (v === null) return { ok: true, value: [] }
  let list: unknown[]
  if (Array.isArray(v)) list = v
  else if (typeof v === 'object' && v !== null) list = Object.entries(v as Record<string, unknown>).filter(([, on]) => on === true).map(([k]) => k)
  else return { ok: false, error: 'Danh sách loại tin bỏ qua không hợp lệ.' }
  if (list.length > 64) return { ok: false, error: 'Danh sách loại tin bỏ qua quá dài.' }
  for (const x of list) {
    if (x === 'entry') return { ok: false, error: 'Không tắt được tin Entry: đó là tin mốc của lệnh, các tin sau trả lời/trích đúng tin này.' }
    if (typeof x !== 'string' || !KNOWN.has(x)) return { ok: false, error: `Loại tin không có: ${String(x).slice(0, 30)}` }
  }
  const s = new Set(list as string[])
  return { ok: true, value: SKIP_KINDS.filter((k) => s.has(k)) }
}

/** Hai danh sách có giống nhau không (vắng = không bỏ gì = `[]`). */
export const sameSkip = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => (a ?? []).join(',') === (b ?? []).join(',')

/**
 * Danh sách lưu xuống DB. NULL = chưa từng đặt (bản cũ / nhóm mới: không bỏ gì); '[]' = người dùng đã bật lại hết. Phải giữ khác nhau:
 * khi gộp hai bản, `skip` vắng nghĩa là "bên gửi là bản cũ" (giữ danh sách bên kia), còn `[]` là lần sửa mới thắng.
 */
export const skipJson = (v: readonly string[] | undefined | null): string | null => (v === undefined || v === null ? null : JSON.stringify(v))
/** Đọc cột `skip_json`. NULL/hỏng = undefined (chưa đặt, không bỏ gì). */
export function skipOfJson(j: string | null | undefined): SkipKind[] | undefined {
  if (!j) return undefined
  try {
    return sanitizeSkip(JSON.parse(j))
  } catch {
    return undefined
  }
}

/**
 * Loại tin của một tín hiệu đối với việc bỏ qua: `entry` (tin vào lệnh, kể cả alert vào lệnh khớp nhầm từ khóa khác), `protect|tp1|tp2|tp3|sl`
 * theo từ khóa của VPS, `other` cho tin cập nhật không khớp từ khóa nào. null = alert không đọc được (không gửi đâu cả).
 */
export function signalSkipKind(raw: string, p: Parsed, fmt?: TgFormat): MsgKind | null {
  if (p.kind === 'unknown') return null
  if (p.kind === 'entry') return 'entry'
  const k = fmt ? detectKind(raw, fmt.keywords) : detectKind(raw)
  if (k === null) return 'other'
  // Tin cập nhật mà khớp từ khóa Entry (cấu hình từ khóa lạ): không coi là Entry nhưng cũng không đoán loại TP/SL; xếp vào "khác".
  return k === 'entry' ? 'other' : k
}

/** Nhóm có bỏ loại tin này không. Entry / loại không rõ: không bao giờ bỏ. */
export function isSkipped(skip: readonly string[] | undefined, kind: MsgKind | null): boolean {
  if (!skip || skip.length === 0 || kind === null || kind === 'entry') return false
  return skip.includes(kind)
}

/** Tiện cho đường giao tín hiệu: nhóm (route có `skip`, `fmt`) có bỏ tín hiệu `raw` không. */
export function signalSkipped(route: { skip?: readonly string[]; fmt?: TgFormat }, raw: string, p: Parsed): boolean {
  if (!route.skip || route.skip.length === 0) return false
  return isSkipped(route.skip, signalSkipKind(raw, p, route.fmt))
}

/** Ảnh tổng kết: kind của thẻ ('period' | 'goal' | 'test') → loại bỏ qua. Ảnh thử ('test') không bao giờ bỏ. */
export const cardSkipKind = (kind: string): MsgKind | null => (kind === 'period' ? 'card_period' : kind === 'goal' ? 'card_goal' : null)

/** Mô tả để hiện: "Không bỏ tin nào" / "Bỏ: Chạm TP1, Chạm TP2". */
export function skipText(skip: readonly string[] | undefined): string {
  const list = (skip ?? []).filter((k): k is SkipKind => KNOWN.has(k))
  return list.length === 0 ? 'Gửi mọi loại tin' : `Bỏ: ${list.map((k) => SKIP_LABEL[k]).join(', ')}`
}

/** Dữ liệu cho giao diện (bản cài + Worker dùng chung chữ). */
export const skipMeta = () => ({ kinds: ['entry', ...SKIP_KINDS] as MsgKind[], label: SKIP_LABEL, hint: SKIP_HINT })
