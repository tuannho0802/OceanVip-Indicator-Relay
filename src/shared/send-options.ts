import type { Parsed } from './parse'
import { type TgFormat, defaultTgFormat, detectKind, visibleLength } from './tg-format'

/**
 * Tùy chọn gửi theo từng nhóm (bản 0.2.2, round 9 "send-options", Beta). Dùng chung cho Server (VPS, Node 22) và Worker (Cloudflare):
 * chỉ dùng fetch + Intl, không import node:*.
 *
 *  1. `chart_send_mode`: cách gửi ảnh chart vị thế của nhóm (khi nhóm bật "Ảnh chart").
 *     - `separate` (mặc định, như bản 0.2.1): tin chữ Entry đi ngay, ảnh đi sau vài giây, trả lời (Telegram) / ngay sau (Zalo) tin Entry.
 *     - `with_entry`: MỘT tin ảnh, chữ Entry làm chú thích (caption). VPS chờ ảnh tối đa CHART_WITH_ENTRY_WAIT_SEC giây; ảnh bị bỏ (nến
 *       không đúng giờ) thì gửi chữ ngay; quá giờ chờ thì gửi chữ rồi ảnh đi riêng khi xong (không mất tin, không mất ảnh). Chú thích quá dài
 *       (Telegram 1024 ký tự, Zalo 2000) cũng gửi riêng. Worker dự phòng không dựng ảnh nên luôn gửi chữ (VPS gửi ảnh riêng nếu còn sống).
 *  2. `auto_react_enabled` + `auto_react_emojis`: bot tự thả MỘT emoji ngẫu nhiên (trong danh sách nhóm chọn) vào tin tín hiệu nó vừa gửi
 *     (Telegram setMessageReaction). Bot thường chỉ thả được 1 reaction mỗi tin và chỉ dùng được các emoji Telegram cho phép
 *     (TG_REACTION_EMOJIS). Không thả vào tin chạm SL. Zalo Bot API không có hàm reaction nên nhóm Zalo không bật được (giao diện ghi rõ).
 *
 * Ba trường nằm thẳng trong bản ghi nhóm của bản đồng bộ (TgChatDoc / ZlGroupDoc) và đi cùng nhau: bản ghi không có trường nào = bên gửi là
 * bản cũ chưa biết (gộp giữ phần của bên kia). Lưu ở SQLite/D1 trong một cột JSON `send_opts_json` (D1 0026_send_options.sql).
 */

export type ChartSendMode = 'with_entry' | 'separate'
export const CHART_SEND_MODES: readonly ChartSendMode[] = ['separate', 'with_entry']
export type SendOpts = { chart_send_mode: ChartSendMode; auto_react_enabled: boolean; auto_react_emojis: string[] }

/** Chờ ảnh chart tối đa chừng này (giây, tính từ lúc nhận tín hiệu) trước khi gửi tin Entry không kèm ảnh (chế độ `with_entry`). */
export const CHART_WITH_ENTRY_WAIT_SEC = 15
/** Giới hạn chú thích ảnh của Telegram (ký tự sau khi đọc HTML). */
export const TG_CAPTION_MAX = 1024
/** Số emoji tối đa trong danh sách một nhóm. */
export const MAX_REACT_EMOJIS = 12
/** VPS thả emoji sau khi gửi xong chừng này (ms, ngẫu nhiên trong khoảng) cho tự nhiên. */
export const REACT_DELAY_MS: readonly [number, number] = [1500, 5000]

/**
 * Emoji bot được dùng trong setMessageReaction (ReactionTypeEmoji của Bot API). Bot thường không dùng được emoji khác (Telegram báo
 * REACTION_INVALID). Nhóm có thể còn giới hạn hơn (Cài đặt nhóm → Reactions); nút Kiểm tra cho biết.
 */
export const TG_REACTION_EMOJIS: readonly string[] = [
  '❤', '👍', '👎', '🔥', '🥰', '👏', '😁', '🤔', '🤯', '😱', '🤬', '😢', '🎉', '🤩', '🤮', '💩', '🙏', '👌', '🕊', '🤡', '🥱', '🥴', '😍', '🐳',
  '❤‍🔥', '🌚', '🌭', '💯', '🤣', '⚡', '🍌', '🏆', '💔', '🤨', '😐', '🍓', '🍾', '💋', '🖕', '😈', '😴', '😭', '🤓', '👻', '👨‍💻', '👀', '🎃',
  '🙈', '😇', '😨', '🤝', '✍', '🤗', '🫡', '🎅', '🎄', '☃', '💅', '🤪', '🗿', '🆒', '💘', '🙉', '🦄', '😘', '💊', '🙊', '😎', '👾', '🤷‍♂', '🤷',
  '🤷‍♀', '😡',
]
/** Gợi ý sẵn trên giao diện (hợp nhóm tín hiệu). */
export const DEFAULT_REACT_EMOJIS: readonly string[] = ['🔥', '👍', '💯', '🏆', '⚡', '👏']
export const SEND_OPTS_DEFAULT: Readonly<SendOpts> = Object.freeze({ chart_send_mode: 'separate', auto_react_enabled: false, auto_react_emojis: [...DEFAULT_REACT_EMOJIS] })

/** Bỏ ký tự chọn kiểu (U+FE0F/U+FE0E) để "❤️" người dùng gõ khớp "❤" của Telegram. */
const bare = (s: string): string => s.replace(/[\uFE0E\uFE0F]/g, '')
const BY_BARE = new Map(TG_REACTION_EMOJIS.map((e) => [bare(e), e]))
/** Emoji Telegram cho phép (dạng chuẩn của danh sách) hoặc null. */
export const tgReactionEmoji = (s: string): string | null => BY_BARE.get(bare(s.trim())) ?? null

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Tách chuỗi người dùng gõ thành từng emoji ("🔥👍 💯,⚡"). */
function splitEmojis(s: string): string[] {
  const out: string[] = []
  for (const part of s.split(/[\s,;]+/)) {
    if (!part) continue
    if (tgReactionEmoji(part)) {
      out.push(part)
      continue
    }
    const seg = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null
    if (seg) for (const g of seg.segment(part)) out.push(g.segment)
    else out.push(...Array.from(part))
  }
  return out
}

/** Danh sách đã lưu (mạng, DB): chỉ giữ emoji Telegram cho phép, không trùng, tối đa MAX_REACT_EMOJIS. */
export function sanitizeEmojis(v: unknown): string[] {
  if (!Array.isArray(v)) return [...DEFAULT_REACT_EMOJIS]
  const out: string[] = []
  for (const x of v.slice(0, 64)) {
    const e = typeof x === 'string' ? tgReactionEmoji(x) : null
    if (e && !out.includes(e)) out.push(e)
  }
  return out.slice(0, MAX_REACT_EMOJIS)
}

/**
 * Đọc ba trường từ một bản ghi nhóm (bản đồng bộ / DB). undefined = bản ghi không có trường nào (bên gửi là bản cũ chưa biết).
 * Có ít nhất một trường thì trả đủ ba (trường thiếu/hỏng lấy mặc định).
 */
export function sanitizeSendOpts(rec: unknown): SendOpts | undefined {
  if (!isObj(rec)) return undefined
  if (!('chart_send_mode' in rec) && !('auto_react_enabled' in rec) && !('auto_react_emojis' in rec)) return undefined
  return {
    chart_send_mode: rec.chart_send_mode === 'with_entry' ? 'with_entry' : 'separate',
    auto_react_enabled: rec.auto_react_enabled === true,
    auto_react_emojis: 'auto_react_emojis' in rec ? sanitizeEmojis(rec.auto_react_emojis) : [...DEFAULT_REACT_EMOJIS],
  }
}

/** Giá trị đang áp (vắng = mặc định). */
export const sendOptsOf = (o: SendOpts | undefined): SendOpts => o ?? { ...SEND_OPTS_DEFAULT, auto_react_emojis: [...DEFAULT_REACT_EMOJIS] }

/** Ba trường để trải vào bản ghi nhóm (`...sendOptsFields(o)`); vắng thì không có trường nào. */
export const sendOptsFields = (o: SendOpts | undefined): Partial<SendOpts> =>
  o === undefined ? {} : { chart_send_mode: o.chart_send_mode, auto_react_enabled: o.auto_react_enabled, auto_react_emojis: [...o.auto_react_emojis] }

export function sendOptsJson(o: SendOpts | undefined | null): string | null {
  return o ? JSON.stringify({ chart_send_mode: o.chart_send_mode, auto_react_enabled: o.auto_react_enabled, auto_react_emojis: o.auto_react_emojis }) : null
}
export function sendOptsOfJson(j: string | null | undefined): SendOpts | undefined {
  if (j === null || j === undefined || j === '') return undefined
  try {
    return sanitizeSendOpts(JSON.parse(j))
  } catch {
    return undefined
  }
}

export const sameSendOpts = (a: SendOpts | undefined, b: SendOpts | undefined): boolean => sendOptsJson(sendOptsOf(a)) === sendOptsJson(sendOptsOf(b))

/** Gộp: bản ghi thắng đến từ bản cũ chưa biết (vắng) thì giữ phần của bên kia. */
export const mergeSendOpts = (winner: SendOpts | undefined, alt: SendOpts | undefined): SendOpts | undefined => winner ?? alt

/**
 * Phần người dùng gửi lên (tạo/sửa nhóm): `chart_send_mode`, `auto_react_enabled`, `auto_react_emojis` (mảng hoặc chuỗi "🔥 👍 💯"),
 * hoặc `send_opts: {…}` / `send_opts: null` (về mặc định). Không có trường nào = không đổi (`value` = `old`).
 * Nhóm Zalo (`channel: 'zl'`) không bật được tự thả emoji (Zalo Bot API không có reaction).
 */
export function parseSendOptsInput(
  b: Record<string, unknown>,
  old: SendOpts | undefined,
  channel: 'tg' | 'zl' = 'tg',
): { ok: true; value: SendOpts | undefined; touched: boolean } | { ok: false; error: string } {
  let src: Record<string, unknown> = b
  if ('send_opts' in b) {
    if (b.send_opts === null) return { ok: true, value: { ...SEND_OPTS_DEFAULT, auto_react_emojis: [...DEFAULT_REACT_EMOJIS] }, touched: true }
    if (!isObj(b.send_opts)) return { ok: false, error: 'Tùy chọn gửi không hợp lệ.' }
    src = b.send_opts
  }
  const has = (k: string) => k in src
  if (!has('chart_send_mode') && !has('auto_react_enabled') && !has('auto_react_emojis')) return { ok: true, value: old, touched: false }
  const cur = sendOptsOf(old)
  let mode = cur.chart_send_mode
  if (has('chart_send_mode')) {
    const m = src.chart_send_mode
    if (m === null) mode = 'separate'
    else if (m === 'with_entry' || m === 'separate') mode = m
    else return { ok: false, error: 'Kiểu gửi ảnh chart phải là "with_entry" (gửi chung với tin Entry) hoặc "separate" (gửi riêng).' }
  }
  let en = cur.auto_react_enabled
  if (has('auto_react_enabled')) {
    const v = src.auto_react_enabled
    if (v === true || v === 1) en = true
    else if (v === false || v === 0 || v === null) en = false
    else return { ok: false, error: 'Công tắc tự thả emoji phải là bật/tắt.' }
  }
  let emojis = cur.auto_react_emojis
  if (has('auto_react_emojis')) {
    const v = src.auto_react_emojis
    if (v === null) emojis = [...DEFAULT_REACT_EMOJIS]
    else {
      const list = typeof v === 'string' ? splitEmojis(v.normalize('NFC')) : Array.isArray(v) ? v : null
      if (!list) return { ok: false, error: 'Danh sách emoji không hợp lệ.' }
      const bad: string[] = []
      const out: string[] = []
      for (const x of list) {
        if (typeof x !== 'string' || x.trim() === '') continue
        const e = tgReactionEmoji(x)
        if (!e) bad.push(x.trim())
        else if (!out.includes(e)) out.push(e)
      }
      if (bad.length > 0) return { ok: false, error: `Telegram không cho bot thả emoji này: ${bad.slice(0, 5).join(' ')}. Chọn trong bảng emoji Telegram cho phép.` }
      if (out.length > MAX_REACT_EMOJIS) return { ok: false, error: `Tối đa ${MAX_REACT_EMOJIS} emoji cho một nhóm.` }
      emojis = out
    }
  }
  if (en && emojis.length === 0) return { ok: false, error: 'Chọn ít nhất 1 emoji để tự thả (hoặc tắt tự thả emoji).' }
  if (en && channel === 'zl') return { ok: false, error: 'Zalo Bot API chưa có chức năng thả emoji (reaction), nên nhóm Zalo chưa bật được tự thả emoji.' }
  return { ok: true, value: { chart_send_mode: mode, auto_react_enabled: en, auto_react_emojis: emojis }, touched: true }
}

/** Dạng giao diện (bản cài + Worker). */
export function sendOptsView(o: SendOpts | undefined, channel: 'tg' | 'zl'): SendOpts & { send_opts_default: boolean; auto_react_supported: boolean } {
  const v = sendOptsOf(o)
  return { ...v, auto_react_enabled: channel === 'zl' ? false : v.auto_react_enabled, send_opts_default: o === undefined, auto_react_supported: channel === 'tg' }
}

/** Phần đi vào TgRoute của đường đẩy. */
export function routeSendOpts(o: SendOpts | undefined, channel: 'tg' | 'zl'): { chartSendMode?: 'with_entry'; react?: string[] } {
  if (!o) return {}
  return {
    ...(o.chart_send_mode === 'with_entry' ? { chartSendMode: 'with_entry' as const } : {}),
    ...(channel === 'tg' && o.auto_react_enabled && o.auto_react_emojis.length > 0 ? { react: [...o.auto_react_emojis] } : {}),
  }
}

/** Metadata cho giao diện. */
export const sendOptsMeta = () => ({
  emojis: [...TG_REACTION_EMOJIS],
  default_emojis: [...DEFAULT_REACT_EMOJIS],
  max_emojis: MAX_REACT_EMOJIS,
  wait_sec: CHART_WITH_ENTRY_WAIT_SEC,
  caption_max: TG_CAPTION_MAX,
})

// ---------------------------------------------------------------------------------------------------------------------------------
// Ảnh gửi chung với tin Entry

/** Chữ Entry (HTML Telegram) có vừa chú thích ảnh Telegram không. */
export const fitsTgCaption = (html: string): boolean => visibleLength(html) <= TG_CAPTION_MAX

// ---------------------------------------------------------------------------------------------------------------------------------
// Tự thả emoji

/** Chọn ngẫu nhiên một emoji trong danh sách (`rnd` cho test). */
export function pickReaction(list: readonly string[], rnd: () => number = Math.random): string | null {
  const ok = list.map((x) => tgReactionEmoji(x)).filter((x): x is string => x !== null)
  if (ok.length === 0) return null
  const i = Math.min(ok.length - 1, Math.max(0, Math.floor(rnd() * ok.length)))
  return ok[i] as string
}

/** Tin này có được thả emoji không: không thả vào tin chạm Stop Loss (emoji vui trên lệnh thua trông như ăn mừng). */
export function reactAllowed(raw: string, p: Parsed, fmt?: TgFormat): boolean {
  if (p.kind === 'unknown') return false
  if (p.kind === 'entry') return true
  if (detectKind(raw, (fmt ?? defaultTgFormat()).keywords) === 'sl') return false
  return !/\bSL\b|STOP\s*LOSS/i.test(p.status)
}

export type ReactOutcome = { ok: true } | { ok: false; error: string; fatal: boolean }

/** Gọi setMessageReaction (một emoji). Lỗi không bao giờ ném và không chứa token. */
export async function tgReact(fetchFn: typeof fetch, token: string, chatId: string, messageId: number, emoji: string, timeoutMs = 8000): Promise<ReactOutcome> {
  const e = tgReactionEmoji(emoji)
  if (!e) return { ok: false, error: 'bad_emoji', fatal: true }
  if (!Number.isSafeInteger(messageId) || messageId <= 0) return { ok: false, error: 'bad_message_id', fatal: true }
  let res: Response
  try {
    res = await fetchFn(`https://api.telegram.org/bot${token}/setMessageReaction`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId, reaction: [{ type: 'emoji', emoji: e }] }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (x) {
    return { ok: false, error: (x as Error)?.name === 'TimeoutError' ? 'timeout' : 'network', fatal: false }
  }
  let j: { ok?: unknown; error_code?: unknown; description?: unknown } = {}
  try {
    j = (await res.json()) as typeof j
  } catch {
    return { ok: false, error: `tg_${res.status}`, fatal: res.status < 500 && res.status !== 429 }
  }
  if (res.ok && j.ok === true) return { ok: true }
  const code = typeof j.error_code === 'number' ? j.error_code : res.status
  const desc = typeof j.description === 'string' ? j.description.split(token).join('<token>').replace(/[^\p{L}\p{N} .,:_()'"-]/gu, '').slice(0, 120) : ''
  return { ok: false, error: `tg_${code}${desc ? `: ${desc}` : ''}`, fatal: code !== 429 && code < 500 }
}

/** Lỗi thả emoji → câu tiếng Việt (log / giao diện). */
export function reactErrorText(error: string): string {
  const d = error.toLowerCase()
  if (d.includes('reaction_invalid') || d.includes('reaction_empty')) return 'Nhóm không cho dùng emoji này (Cài đặt nhóm → Reactions), hoặc emoji không nằm trong danh sách Telegram cho bot.'
  if (d.includes('not enough rights') || d.includes('chat_admin_required')) return 'Bot thiếu quyền thả reaction trong nhóm/kênh này (kênh: bot phải là quản trị).'
  if (d.includes('message to react not found') || d.includes('message_id_invalid')) return 'Không thấy tin để thả emoji (tin đã bị xóa).'
  if (d.startsWith('tg_429')) return 'Telegram đang giới hạn tốc độ, bỏ qua lần thả emoji này.'
  return `Không thả được emoji: ${error}`
}

/**
 * Nút Kiểm tra: emoji nhóm chọn có dùng được trong nhóm không (getChat.available_reactions; vắng = nhóm cho mọi emoji).
 * null = không có gì cần báo.
 */
export function reactCheckItem(available: unknown, chosen: readonly string[]): { key: string; ok: boolean | null; text: string } | null {
  if (chosen.length === 0 || !Array.isArray(available)) return null
  const allowed = new Set(available.filter((x): x is { type: string; emoji: string } => isObj(x) && x.type === 'emoji' && typeof x.emoji === 'string').map((x) => bare(x.emoji)))
  const off = chosen.filter((e) => !allowed.has(bare(e)))
  if (off.length === 0) return { key: 'react', ok: true, text: 'Nhóm cho dùng mọi emoji đã chọn để tự thả.' }
  if (off.length === chosen.length) return { key: 'react', ok: null, text: `Nhóm đang tắt các emoji đã chọn (${off.join(' ')}): tự thả emoji sẽ không chạy. Bật Reactions trong cài đặt nhóm hoặc chọn emoji khác.` }
  return { key: 'react', ok: null, text: `Nhóm không cho các emoji ${off.join(' ')}: bot chỉ thả các emoji còn lại.` }
}

/** Các emoji nhóm cho phép trong danh sách đã chọn (available_reactions vắng = mọi emoji). */
export function usableReactions(available: unknown, chosen: readonly string[]): string[] {
  if (!Array.isArray(available)) return [...chosen]
  const allowed = new Set(available.filter((x): x is { type: string; emoji: string } => isObj(x) && x.type === 'emoji' && typeof x.emoji === 'string').map((x) => bare(x.emoji)))
  return chosen.filter((e) => allowed.has(bare(e)))
}
