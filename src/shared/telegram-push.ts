import type { ChartStyle } from './chart-style'
import { type Parsed, cleanBody, dedupeKey, fmtRR, parseAlert, riskReward } from './parse'
import type { TgFormat, TgTemplates } from './tg-format'
import { normSymbol } from './symbols'
import { routeSendOpts } from './send-options'
import { ZL_CHAT_RE, ZL_KEY_RE, ZL_TOKEN_RE, type ZlRoute, isZlKey, zlKey, tgHtmlToZalo, withQuote, zlChatOfKey, zlQuoteLine, zlSendText } from './zalo'

/**
 * Đẩy tín hiệu sang Telegram: phần dùng chung cho Server (VPS, đường chính) và Worker (đường dự phòng).
 * Chỉ dùng API có sẵn ở cả Node 22 lẫn Cloudflare Worker (fetch, AbortSignal.timeout), không import node:*.
 *
 * Hai đường cùng một luật để KHÔNG trùng, KHÔNG sót:
 *  - Mỗi cặp (tín hiệu Worker `wid`/`sid`, chat) là một "lượt giao" có trạng thái ở D1 của Worker (nguồn sự thật duy nhất).
 *  - Bên nào muốn gửi phải "giữ chỗ" (claim) trước: Worker cấp hợp đồng thuê (lease) cho đúng một bên tại một thời điểm.
 *  - VPS là đường chính: Worker chỉ tự gửi khi đã quá thời gian ân hạn mà VPS chưa giữ chỗ, hoặc hợp đồng của VPS đã hết hạn.
 *  - Gửi xong bên gửi ghi message_id; tin cập nhật (SL/TP HIT) sau đó trả lời (reply) đúng tin vào lệnh đã gửi, bên nào gửi cũng vậy.
 * Chi tiết và các tình huống lỗi: docs/TELEGRAM-PUSH.md.
 */

/** Một nhóm/kênh Telegram cần nhận tín hiệu (do phần quản lý bot/nhóm cung cấp qua adapter). */
export type TgRoute = {
  /** Mã nhóm ổn định của phần quản lý (dạng chuỗi). */
  group: string
  /** chat_id của Telegram, giữ dạng chuỗi (Telegram nói tối đa 52 bit, không cắt số). */
  chat: string
  /** message_thread_id của chủ đề (forum topic); null = không dùng chủ đề. */
  thread: number | null
  /** Token của bot được gán cho nhóm này (một nhóm chỉ một bot). */
  token: string
  /** Bật trả lời tin tín hiệu cũ khi tín hiệu đó chạm SL/TP. */
  reply: boolean
  /** Chỉ nhận các symbol này ([] = mọi symbol). */
  symbols: string[]
  /** Tin cập nhật (30%, TP, SL) chỉ gửi khi nhóm đã có tin Entry của cùng lệnh làm mốc. Vắng = bật (mặc định). */
  needEntry?: boolean
  /** Mẫu tin riêng của nhóm + từ khóa nhận diện (src/shared/tg-format.ts). Vắng = định dạng mặc định. */
  tpl?: TgTemplates
  fmt?: TgFormat
  /** Các loại tin nhóm không nhận (src/shared/msg-skip.ts: protect, tp1, tp2, tp3, sl, other). Vắng/[] = gửi mọi loại. Entry luôn gửi. */
  skip?: string[]
  /**
   * 'zl' = nhóm Zalo (src/shared/zalo.ts): `chat` = 'zl:<chat_id>', `token` = token bot Zalo, `reply` = công tắc trích tin Entry (Zalo không có reply).
   * Vắng = Telegram. Hai loại đi chung một đường giao (giữ chỗ, dự phòng, chống trùng, mốc Entry), chỉ khác bước gửi (routeSend).
   */
  channel?: 'zl'
  /** Nhóm nhận ảnh chart vị thế kèm tin Entry (bản 0.1.7, chart-capture). Vắng = tắt. Chỉ VPS gửi ảnh (Worker dự phòng chỉ gửi chữ). */
  chart?: boolean
  /** Kiểu ảnh chart của nhóm (src/shared/chart-style.ts, bản 0.1.8). Vắng = mặc định. */
  chartStyle?: ChartStyle
  /**
   * 'with_entry' = ảnh chart gửi CHUNG tin Entry (một tin ảnh, chữ Entry làm chú thích; src/shared/send-options.ts, bản 0.2.2 Beta).
   * Vắng = gửi riêng như cũ. Chỉ có tác dụng khi `chart` bật và chỉ VPS dựng ảnh (Worker dự phòng luôn gửi chữ).
   */
  chartSendMode?: 'with_entry'
  /** Tự thả một emoji ngẫu nhiên trong danh sách này vào tin vừa gửi (Telegram, bản 0.2.2 Beta). Vắng = tắt. Zalo không có. */
  react?: string[]
}

/** Tin cập nhật đang chờ tin Entry còn đang gửi dở (hẹn thử lại / chờ Telegram) của cùng lệnh: xem lại sau chừng này (giây). */
export const TG_ENTRY_RECHECK_SEC = 5
/** Lý do bỏ tin cập nhật vì nhóm chưa có tin Entry làm mốc (ghi vào cột error, hiện trên giao diện/log). */
export const TG_NO_ENTRY = 'no_entry'

/** Hợp đồng giữ chỗ của một bên gửi (giây). Bên giữ chỗ gia hạn mỗi lần thử gửi; chết giữa chừng thì bên kia nhận lại sau chừng này. */
export const TG_LEASE_SEC = 60
/** Worker chờ chừng này (giây) sau khi nhận alert rồi mới tự gửi nếu VPS chưa giữ chỗ (đường dự phòng nhanh, trong waitUntil). */
export const TG_FAST_GRACE_SEC = 12
/** Cron mỗi phút của Worker chỉ nhận các lượt giao đã chờ ít nhất chừng này mà chưa ai giữ chỗ / hợp đồng đã hết. */
export const TG_CRON_GRACE_SEC = 30
/** Quá chừng này (giây) mà vẫn chưa gửi được thì bỏ (ghi `expired`), để nhóm không nhận một tín hiệu đã cũ vài giờ. */
export const TG_MAX_AGE_SEC = 6 * 3600
/** Gửi trễ hơn chừng này (giây) thì tin kèm dòng "gửi trễ" để người xem biết. */
export const TG_LATE_NOTE_SEC = 120
/** Giữ thứ tự trong một nhóm: tin mới chờ tin cũ hơn cùng nhóm (đang chờ gửi) tối đa chừng này (giây) rồi mới gửi. */
export const TG_ORDER_WAIT_SEC = 90
/** Mỗi lần gọi Telegram chờ tối đa (ms). */
export const TG_TIMEOUT_MS = 10_000
/** Bản đồ message_id giữ chừng này (giây) để còn trả lời được lệnh mở nhiều ngày. */
export const TG_MESSAGES_KEEP_SEC = 30 * 86400
/** Dòng trạng thái giao giữ chừng này (giây). */
export const TG_DELIVERIES_KEEP_SEC = 7 * 86400
/** Chống trùng phía Worker (TradingView gửi lại cùng alert): cùng khóa trong cửa sổ này thì không tạo lượt giao mới. Khớp OCEAN_DEDUPE_SEC mặc định. */
export const TG_DEDUPE_SEC = 300
export const TG_API = 'https://api.telegram.org'

export const TOKEN_RE = /^\d{5,16}:[A-Za-z0-9_-]{30,80}$/
/** chat_id: số (nhóm/siêu nhóm/kênh âm) hoặc @username của kênh/siêu nhóm công khai. */
export const CHAT_RE = /^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{3,31})$/

/** Chờ trước lần thử thứ n (n tính từ 1): 2, 5, 10, 20, 40, 60, 120, 300 giây rồi giữ 300. */
export function backoffSec(tries: number): number {
  const steps = [2, 5, 10, 20, 40, 60, 120, 300]
  return steps[Math.min(Math.max(tries, 1), steps.length) - 1] as number
}

export const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Lấy nguyên văn chuỗi số sau nhãn (giữ đúng số chữ số thập phân của indicator, `4088.700` không thành `4088.7`). */
function rawNumbers(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of cleanBody(raw).split('|').map((x) => x.trim())) {
    const m = /^(Entry|SL|TP\d?)\b[^:]*:\s*(-?\d+(?:\.\d+)?)$/i.exec(f)
    if (m) out[(m[1] as string).toLowerCase()] = m[2] as string
  }
  return out
}

/** Khóa vị thế để nối tin cập nhật với tin vào lệnh: đầy đủ (có Entry) và rút gọn (không Entry, khi tin cập nhật thiếu Entry). */
export type PositionKeys = { pkey: string | null; pbase: string }

export function positionKeys(p: Parsed): PositionKeys | null {
  if (p.kind === 'unknown') return null
  if (p.kind === 'update' && p.side === null) return null
  const side = p.kind === 'entry' ? p.side : (p.side as string)
  const pbase = `${p.symbol}|${p.tf}|${side}`
  const entry = p.entry
  return { pkey: entry === null ? null : `${pbase}|${entry}`, pbase }
}

/** Tín hiệu này có đi Telegram không (chỉ vào lệnh và cập nhật đã đọc được). */
export const tgEligible = (p: Parsed): p is Exclude<Parsed, { kind: 'unknown' }> => p.kind !== 'unknown'

/** Nhóm này có nhận symbol này không (bộ lọc theo nhóm của phần quản lý; rỗng = mọi symbol). */
export function symbolAllowed(route: Pick<TgRoute, 'symbols'>, symbol: string | null): boolean {
  if (route.symbols.length === 0) return true
  if (!symbol) return false
  // Bỏ tiền tố sàn TradingView (`OANDA:XAUUSD` = `XAUUSD`), không phân biệt hoa/thường.
  const s = normSymbol(symbol)
  return route.symbols.some((x) => normSymbol(x) === s)
}

/** Khóa chống trùng giống Server (parse.ts), để Worker không tạo hai lượt giao cho cùng một alert bị TradingView gửi lại. */
export const tgDedupeKey = (p: Parsed): string | null => (p.kind === 'unknown' ? null : dedupeKey(p))

/** Trạng thái cập nhật có phải chạm SL không (để chọn biểu tượng). */
const isSl = (status: string): boolean => /\bSL\b|STOP/i.test(status)
const isTp = (status: string): boolean => /\bTP\d?\b|TAKE/i.test(status)

/**
 * Nội dung tin (HTML của Telegram, mọi chữ lấy từ alert đều được thoát &, <, >). null = không gửi (alert không đọc được).
 * `delaySec` > TG_LATE_NOTE_SEC thì thêm dòng báo gửi trễ.
 */
/**
 * Tin mặc định (khi nhóm không có mẫu riêng). `signature` = dòng nghiêng cuối tin (tên thương hiệu, bản 0.1.6);
 * vắng = tên indicator bỏ phần " by …"; rỗng = không ghi dòng này.
 */
export function buildMessage(raw: string, p: Parsed, delaySec = 0, signature?: string): string | null {
  if (p.kind === 'unknown') return null
  const n = rawNumbers(raw)
  const num = (k: string, v: number | null): string => escapeHtml(n[k] ?? (v === null ? '-' : String(v)))
  const lines: string[] = []
  if (p.kind === 'entry') {
    lines.push(`${p.side === 'buy' ? '🟢' : '🔴'} <b>${p.side.toUpperCase()} ${escapeHtml(p.symbol)}</b> · ${escapeHtml(p.tf)}`)
    lines.push(`Entry: <code>${num('entry', p.entry)}</code>`)
    lines.push(`SL: <code>${num('sl', p.sl)}</code>`)
    lines.push(`TP1: <code>${num('tp1', p.tp1)}</code>`)
    lines.push(`TP2: <code>${num('tp2', p.tp2)}</code>`)
    lines.push(`TP3: <code>${num('tp3', p.tp3)}</code>`)
    lines.push(`R:R 1:${fmtRR(riskReward(p))}`)
  } else {
    const icon = isSl(p.status) ? '🛑' : isTp(p.status) ? '🎯' : 'ℹ️'
    lines.push(`${icon} <b>${escapeHtml(p.status.slice(0, 60))}</b> · ${p.side ? `${p.side.toUpperCase()} ` : ''}${escapeHtml(p.symbol)} · ${escapeHtml(p.tf)}`)
    if (p.entry !== null) lines.push(`Entry: <code>${num('entry', p.entry)}</code>`)
    if (p.sl !== null) lines.push(`SL: <code>${num('sl', p.sl)}</code>`)
    if (p.tp !== null) lines.push(`TP: <code>${num('tp', p.tp)}</code>`)
  }
  const sig = signature ?? p.indicator.replace(/\s+by\s+.*$/i, '').trim()
  if (sig) lines.push(`<i>${escapeHtml(sig.slice(0, 80))}</i>`)
  if (delaySec > TG_LATE_NOTE_SEC) lines.push(`⏱ Gửi trễ ${Math.round(delaySec / 60)} phút so với lúc nhận tín hiệu`)
  return lines.join('\n')
}

/** Thân `sendMessage`. Trả lời qua `reply_parameters` (Bot API 7.0+; `reply_to_message_id` cũ đã bỏ khỏi tài liệu). */
export function sendPayload(route: Pick<TgRoute, 'chat' | 'thread'>, text: string, replyTo: number | null): Record<string, unknown> {
  return {
    chat_id: route.chat,
    ...(route.thread !== null ? { message_thread_id: route.thread } : {}),
    text,
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    // allow_sending_without_reply: tin gốc bị xóa thì vẫn gửi (không mất tin cập nhật).
    ...(replyTo !== null ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
  }
}

/** Kết quả một lần gọi sendMessage. */
export type TgOutcome =
  | { kind: 'ok'; messageId: number; chat: string }
  /** Flood control (429, có retry_after) hoặc lỗi tạm thời (5xx): chắc chắn CHƯA gửi, thử lại sau `after` giây. */
  | { kind: 'retry'; after: number; error: string }
  /** Nhóm đã lên siêu nhóm: chắc chắn CHƯA gửi, gửi lại ngay vào chat mới. */
  | { kind: 'migrate'; chat: string }
  /** Lỗi vĩnh viễn (bot bị đuổi, chat không tồn tại, token sai, thiếu quyền...): không thử lại. */
  | { kind: 'fatal'; error: string }
  /** Không biết Telegram đã nhận hay chưa (hết giờ, rớt mạng giữa chừng): thử lại (chấp nhận rủi ro trùng thay vì mất). */
  | { kind: 'unknown'; error: string }

const cleanDesc = (s: unknown): string => (typeof s === 'string' ? s.replace(/[^\p{L}\p{N} .,:_()'"-]/gu, '').slice(0, 120) : '')

/** Gọi sendMessage. Token chỉ nằm trong URL, không bao giờ vào thông báo lỗi. */
export async function tgSend(fetchFn: typeof fetch, token: string, body: Record<string, unknown>, timeoutMs = TG_TIMEOUT_MS): Promise<TgOutcome> {
  if (!TOKEN_RE.test(token)) return { kind: 'fatal', error: 'bad_token_format' }
  if (typeof body.chat_id !== 'string' || !CHAT_RE.test(body.chat_id)) return { kind: 'fatal', error: 'bad_chat_id' }
  let res: Response
  try {
    res = await fetchFn(`${TG_API}/bot${token}/sendMessage`, {
      method: 'POST',
      // charset nói rõ để chữ Việt (UTF-8) không bị hiểu sai ở proxy giữa đường.
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    // Lỗi trước khi có phản hồi: có thể Telegram đã nhận rồi mới rớt mạng.
    return { kind: 'unknown', error: (e as Error)?.name === 'TimeoutError' ? 'timeout' : 'network' }
  }
  return readOutcome(res, String(body.chat_id))
}

/**
 * Gửi một ảnh PNG kèm chữ (sendPhoto, multipart). Dùng cho ảnh tổng kết lợi nhuận. `caption` là HTML của Telegram (tối đa 1024 ký tự).
 * Kết quả cùng kiểu với tgSend.
 */
export async function tgSendPhoto(
  fetchFn: typeof fetch,
  token: string,
  chatId: string,
  png: Uint8Array,
  caption: string,
  opts: { thread?: number | null; timeoutMs?: number; filename?: string; replyTo?: number | null } = {},
): Promise<TgOutcome> {
  if (!TOKEN_RE.test(token)) return { kind: 'fatal', error: 'bad_token_format' }
  if (!CHAT_RE.test(chatId)) return { kind: 'fatal', error: 'bad_chat_id' }
  const form = new FormData()
  form.set('chat_id', chatId)
  if (opts.thread !== undefined && opts.thread !== null) form.set('message_thread_id', String(opts.thread))
  if (caption) {
    form.set('caption', caption)
    form.set('parse_mode', 'HTML')
  }
  // Ảnh chart (0.1.7) trả lời đúng tin Entry; tin gốc bị xóa thì vẫn gửi.
  if (opts.replyTo !== undefined && opts.replyTo !== null) form.set('reply_parameters', JSON.stringify({ message_id: opts.replyTo, allow_sending_without_reply: true }))
  form.set('photo', new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }), opts.filename ?? 'ket-qua.png')
  let res: Response
  try {
    res = await fetchFn(`${TG_API}/bot${token}/sendPhoto`, { method: 'POST', body: form, signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000) })
  } catch (e) {
    return { kind: 'unknown', error: (e as Error)?.name === 'TimeoutError' ? 'timeout' : 'network' }
  }
  return readOutcome(res, chatId)
}

/** Đọc phản hồi của sendMessage/sendPhoto thành TgOutcome. */
async function readOutcome(res: Response, chatId: string): Promise<TgOutcome> {
  let j: { ok?: unknown; result?: { message_id?: unknown; chat?: { id?: unknown } }; error_code?: unknown; description?: unknown; parameters?: { retry_after?: unknown; migrate_to_chat_id?: unknown } } = {}
  try {
    j = (await res.json()) as typeof j
  } catch {
    // Không đọc được thân: 5xx/proxy lỗi thì coi là tạm thời, 2xx mà hỏng thân thì không biết đã gửi chưa.
    if (res.ok) return { kind: 'unknown', error: 'bad_response' }
    return res.status >= 500 ? { kind: 'retry', after: 5, error: `tg_${res.status}` } : { kind: 'fatal', error: `tg_${res.status}` }
  }
  if (res.ok && j.ok === true && typeof j.result?.message_id === 'number') {
    const cid = j.result.chat?.id
    return { kind: 'ok', messageId: j.result.message_id, chat: typeof cid === 'number' || typeof cid === 'string' ? String(cid) : chatId }
  }
  const code = typeof j.error_code === 'number' ? j.error_code : res.status
  const mig = j.parameters?.migrate_to_chat_id
  if (typeof mig === 'number' || (typeof mig === 'string' && /^-?\d{1,20}$/.test(mig))) return { kind: 'migrate', chat: String(mig) }
  const ra = Number(j.parameters?.retry_after)
  if (code === 429) return { kind: 'retry', after: Number.isFinite(ra) && ra > 0 ? Math.min(Math.ceil(ra), 3600) : 30, error: 'tg_429' }
  if (code >= 500) return { kind: 'retry', after: 5, error: `tg_${code}` }
  const desc = cleanDesc(j.description)
  return { kind: 'fatal', error: `tg_${code}${desc ? `: ${desc}` : ''}` }
}

/** Đọc + chuẩn bị một alert cho Telegram (một lần, dùng chung). */
export function prepareSignal(raw: string): { parsed: Parsed; keys: PositionKeys | null; dedupe: string | null } {
  const parsed = parseAlert(raw)
  return { parsed, keys: positionKeys(parsed), dedupe: tgDedupeKey(parsed) }
}

/** Kiểm một mục claim/done từ VPS gửi lên. */
export type TgItem = { wid: number; chat: string; ok?: boolean; message_id?: number; error?: string; moved_to?: string }
export function sanitizeTgItems(v: unknown, max = 50): TgItem[] {
  if (!Array.isArray(v)) return []
  const out: TgItem[] = []
  for (const x of v.slice(0, max) as Record<string, unknown>[]) {
    if (!x || typeof x !== 'object') continue
    if (!Number.isInteger(x.wid) || (x.wid as number) <= 0) continue
    if (typeof x.chat !== 'string' || !(CHAT_RE.test(x.chat) || ZL_KEY_RE.test(x.chat))) continue
    const it: TgItem = { wid: x.wid as number, chat: x.chat }
    if (typeof x.moved_to === 'string' && CHAT_RE.test(x.moved_to)) it.moved_to = x.moved_to
    if (typeof x.ok === 'boolean') it.ok = x.ok
    if (Number.isInteger(x.message_id) && (x.message_id as number) > 0) it.message_id = x.message_id as number
    if (typeof x.error === 'string') it.error = x.error.slice(0, 160)
    out.push(it)
  }
  return out
}

/**
 * Gửi một tin tín hiệu theo loại nhóm. Telegram: sendMessage HTML, trả lời tin Entry (`replyTo`). Zalo: chữ thường + text_styles
 * (đổi từ đúng HTML của Telegram), tin cập nhật có `replyTo` (đã có mốc Entry) và nhóm bật trích thì thêm dòng "↪ BUY XAUUSD · M15 · Entry …".
 * Zalo không có migrate; message_id của Zalo là `date` (ms) để làm mốc Entry.
 */
export async function routeSend(fetchFn: typeof fetch, route: TgRoute, chat: string, html: string, raw: string, p: Parsed, replyTo: number | null): Promise<TgOutcome> {
  if (route.channel !== 'zl' && !isZlKey(chat)) return tgSend(fetchFn, route.token, sendPayload({ chat, thread: route.thread }, html, replyTo))
  let t = tgHtmlToZalo(html)
  if (replyTo !== null && p.kind === 'update') t = withQuote(t, zlQuoteLine(p, rawNumbers(raw).entry))
  const out = await zlSendText(fetchFn, route.token, zlChatOfKey(chat), t)
  return out.kind === 'ok' ? { kind: 'ok', messageId: out.messageId, chat } : out
}

/** Nhóm Zalo → lượt giao của đường đẩy chung (khóa chat 'zl:<chat_id>'). Dùng chung cho VPS và Worker. */
export function zaloTgRoutes(list: ZlRoute[], fmt: TgFormat | undefined): TgRoute[] {
  const out: TgRoute[] = []
  for (const r of list) {
    if (!r?.group || !r.bot || !ZL_TOKEN_RE.test(r.bot.token) || !ZL_CHAT_RE.test(r.group.chat_id)) continue
    out.push({
      group: r.group.id,
      chat: zlKey(r.group.chat_id),
      thread: null,
      token: r.bot.token,
      reply: r.group.quote_prev !== false,
      symbols: Array.isArray(r.group.syms) ? r.group.syms : ['XAUUSD'],
      needEntry: r.group.need_entry !== false,
      ...(r.group.chart === true ? { chart: true } : {}),
      ...(r.group.chart_style ? { chartStyle: r.group.chart_style } : {}),
      ...routeSendOpts(r.group.send_opts, 'zl'),
      ...(r.group.tpl ? { tpl: r.group.tpl } : {}),
      ...(fmt ? { fmt } : {}),
      ...(r.group.skip && r.group.skip.length > 0 ? { skip: r.group.skip } : {}),
      channel: 'zl',
    })
  }
  return out
}

