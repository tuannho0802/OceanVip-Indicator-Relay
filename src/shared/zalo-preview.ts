/**
 * Xem trước mẫu tin dạng Zalo (zalo-manage): dựng từ đúng kết quả xem trước Telegram (`previewTemplate`, cùng mẫu riêng nhóm, từ khóa,
 * "Tên cuối tin"), rồi bỏ các kiểu chữ Zalo không có và đếm theo giới hạn 2000 ký tự của Zalo. Dùng chung cho bản cài và Worker.
 */

/** Giới hạn chữ một tin Zalo (sendMessage.text, sendPhoto.caption). */
export const ZL_TEXT_MAX = 2000

type R = { ok: true; [k: string]: unknown } | { ok: false; [k: string]: unknown }
type Run = { text: string; st?: string[] }
/** Zalo chỉ có đậm/nghiêng/gạch chân/gạch ngang (text_styles); mã, spoiler, trích dẫn của Telegram hiện như chữ thường. */
const ZL_STYLES = new Set(['b', 'i', 'u', 's'])

/** Bản xem trước tin Zalo dựng từ đúng bộ dựng mẫu tin Telegram (cùng mẫu riêng nhóm, từ khóa, "Tên cuối tin"). */
export function zaloPreviewFromTg<T extends R>(r: T): T {
  if (!r.ok) return r
  const runs = (Array.isArray(r.runs) ? (r.runs as Run[]) : []).map((x) => {
    const st = (x.st ?? []).filter((s) => ZL_STYLES.has(s))
    return st.length ? { text: x.text, st } : { text: x.text }
  })
  const length = runs.reduce((n, x) => n + x.text.length, 0)
  const warn = (Array.isArray(r.warn) ? (r.warn as string[]) : []).map((w) => w.replace('giới hạn của Telegram', 'giới hạn'))
  if (length > ZL_TEXT_MAX) warn.push(`Tin dài ${length} ký tự, quá ${ZL_TEXT_MAX} ký tự của Zalo: phần cuối sẽ bị cắt.`)
  return { ...r, ok: true, runs, length, max: ZL_TEXT_MAX, warn } as T
}

