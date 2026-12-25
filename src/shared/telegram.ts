/**
 * Telegram: mã dùng chung cho Server (VPS, Node 22) và Worker (Cloudflare). Không phụ thuộc Node hay Workers: chỉ dùng fetch + WebCrypto.
 *
 *  - Kiểu dữ liệu bot / chat và bản đồng bộ (TgDoc) giữa bản cài trên VPS và Worker (xem docs/TELEGRAM.md).
 *  - Kiểm tra token, chat ID, tên hiển thị.
 *  - Gộp hai bản cấu hình (mergeTgDocs) theo từng bản ghi, có tombstone để việc xóa cũng được đồng bộ.
 *  - Gọi Bot API (tgCall) và nút "Kiểm tra" (checkTgBot, checkTgChat): chỉ dùng getMe, getChat, getChatMember nên KHÔNG BAO GIỜ gửi tin nhắn.
 *
 * Quy tắc: 1 bot gán cho nhiều chat, 1 chat chỉ có đúng 1 bot. Mỗi chat chỉ có một trường `bot`, và `chat_id` là duy nhất trong một phạm vi
 * (một VPS), nên không thể có hai bản ghi cùng một nhóm với hai bot khác nhau.
 */

import { type HealthCfg, pickHealth, sanitizeHealthCfg } from './health'
import { type TgFormat, type TgTemplates, mergeTgFormat, sameTemplates, sanitizeTemplates, sanitizeTgFormat } from './tg-format'
import { normSymbol, parseSymbolList } from './symbols'
import { type ZlPart, mergeZlParts, normalizeZlPart, sanitizeZlPart } from './zalo'
import { type PfPart, mergePfParts, sanitizePfPart } from './profit-cfg'
import { type VsPart, mergeVsParts, sanitizeVsPart } from './vps-settings'
import { type ChartStyle, sanitizeChartStyle } from './chart-style'
import { sanitizeSkip } from './msg-skip'
import { type SendOpts, mergeSendOpts, reactCheckItem, sanitizeSendOpts, sendOptsFields } from './send-options'

export const TG_API = 'https://api.telegram.org'
/** Token BotFather: `<id bot>:<chuỗi bí mật>` (phần bí mật hiện là 35 ký tự; để rộng cho thay đổi sau này). */
export const TOKEN_RE = /^(\d{5,16}):[A-Za-z0-9_-]{30,64}$/
export const TG_ID_RE = /^[bc]_[a-z0-9]{12}$/
export const MAX_TG_BOTS = 50
export const MAX_TG_CHATS = 200
export const TG_NAME_MAX = 60
/** Bản ghi đã xóa (tombstone) giữ chừng này giây để bên kia kịp biết mà xóa theo. */
export const TG_TOMBSTONE_SEC = 30 * 86400
export const TG_TIMEOUT_MS = 10_000

export type TgBotDoc = { id: string; name: string; token: string; updated: number; deleted?: true }
/**
 * `tpl`: mẫu tin riêng của nhóm theo loại thông báo (src/shared/tg-format.ts). Vắng = bên gửi là bản cũ chưa biết mẫu (giữ mẫu bên kia khi gộp);
 * `{}` = nhóm dùng định dạng mặc định cho mọi loại.
 */
/** `need_entry: false` = nhóm nhận cả tin cập nhật không có tin Entry làm mốc (vắng = bật kiểm tra mốc, mặc định). */
/**
 * `syms`: các symbol nhóm nhận (`[]` = mọi symbol). Vắng = chưa từng đặt (hoặc bên gửi là bản cũ): dùng mặc định DEFAULT_TG_SYMS (chỉ XAUUSD).
 */
/** `follow`: link theo dõi ở dải cuối ảnh tổng kết lợi nhuận của nhóm ('' = không vẽ dải). Vắng = mặc định DEFAULT_FOLLOW_URL. */
/** `skip`: các loại tin KHÔNG gửi vào nhóm (src/shared/msg-skip.ts, bản 0.1.7 round 6). Vắng = không bỏ gì / bên gửi là bản cũ. Không bao giờ có `entry`. */
/** `chart`: nhóm nhận ảnh chart vị thế kèm tin Entry (bản 0.1.7, mặc định tắt). Vắng = bên gửi là bản cũ chưa biết (gộp giữ giá trị bên kia). */
/** `chart_style`: kiểu ảnh chart của nhóm (src/shared/chart-style.ts, bản 0.1.8). Vắng = mặc định / bên gửi là bản cũ (gộp giữ giá trị bên kia). */
/** `chart_send_mode` / `auto_react_enabled` / `auto_react_emojis` (bản 0.2.2, src/shared/send-options.ts): đi cùng nhau; vắng cả ba = bản cũ. */
export type TgChatDoc = { id: string; name: string; chat_id: string; bot: string | null; reply_prev: boolean; enabled: boolean; updated: number; deleted?: true; tpl?: TgTemplates; need_entry?: false; syms?: string[]; follow?: string; skip?: string[]; chart?: boolean; chart_style?: ChartStyle } & Partial<SendOpts>
/** `fmt`: từ khóa nhận diện loại thông báo + múi giờ của cả phạm vi (VPS). Vắng = mặc định / bên gửi là bản cũ. */
/** `health`: cấu hình cảnh báo sức khỏe hệ thống (src/shared/health.ts), đi cùng bản đồng bộ để sửa ở VPS hay Worker đều được. Bản cũ không có. */
/** `zl`: bot + nhóm Zalo (src/shared/zalo.ts) của cùng VPS, đồng bộ cùng bản này. Vắng = bên gửi là bản cũ chưa biết Zalo (giữ phần của bên kia). */
/**
 * `pf`: cấu hình ảnh tổng kết lợi nhuận, `vs`: cài đặt chung của VPS (tài khoản, ánh xạ symbol, khung giờ, số ngày tự xóa) — bản 0.1.7
 * (worker-parity), mỗi trường một mốc sửa (src/shared/stamped.ts). Bản cũ không gửi hai phần này thì gộp giữ phần của bên kia.
 */
export type TgDoc = { v: 1; bots: TgBotDoc[]; chats: TgChatDoc[]; health?: HealthCfg; fmt?: TgFormat; zl?: ZlPart; pf?: PfPart; vs?: VsPart }

export type TgCheckItem = { key: string; ok: boolean | null; text: string }
export type TgCheck = {
  at: number
  ok: boolean
  level: 'ok' | 'warn' | 'bad'
  summary: string
  items: TgCheckItem[]
  bot?: { id: number; username: string | null }
  chat?: { id: string; type: string; title: string | null }
  /** Trạng thái của bot trong chat (getChatMember): creator / administrator / member / restricted / left / kicked. */
  status?: string
  /** Nhóm thường đã lên supergroup: chat ID mới (người gọi cập nhật bản ghi). */
  migrated_to?: string
}

export type TgRoute = { chat: { id: string; name: string; chat_id: string; reply_prev: boolean; need_entry: boolean; tpl?: TgTemplates; syms: string[]; skip?: string[]; chart?: boolean; chart_style?: ChartStyle; send_opts?: SendOpts }; bot: { id: string; name: string; token: string }; fmt?: TgFormat }

export const emptyTgDoc = (): TgDoc => ({ v: 1, bots: [], chats: [] })

// ---------------------------------------------------------------------------------------------------------------------------------
// Symbol gửi sang Telegram theo nhóm (mặc định chỉ XAUUSD)

/** Nhóm chưa từng đặt symbol thì chỉ nhận các symbol này (yêu cầu 23/12/2026: mặc định chỉ gửi XAUUSD sang Telegram). */
export const DEFAULT_TG_SYMS: readonly string[] = ['XAUUSD']
export const MAX_TG_SYMS = 30

/** Đọc danh sách symbol từ dữ liệu lạ (mạng, DB). undefined = vắng/hỏng (dùng mặc định). `[]` = mọi symbol. */
export function sanitizeTgSyms(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.length > MAX_TG_SYMS * 2) return undefined
  const r = parseSymbolList(v.filter((x) => typeof x === 'string'))
  return r.ok ? r.value.slice(0, MAX_TG_SYMS) : undefined
}

/**
 * Ô "Symbol gửi Telegram" người dùng gõ: "XAUUSD,USDJPY,EURUSD", mảng. Để trống (hoặc ALL/*) = mọi symbol.
 * `null` hoặc chữ "mặc định" = về mặc định (chỉ XAUUSD).
 */
export function parseTgSymsInput(v: unknown): { ok: true; value: string[] | null } | { ok: false; error: string } {
  if (v === null) return { ok: true, value: null }
  if (typeof v === 'string' && /^\s*(m[aặ]c [dđ][iị]nh|default)\s*$/i.test(v)) return { ok: true, value: null }
  const r = parseSymbolList(v)
  if (!r.ok) return r
  if (r.value.length > MAX_TG_SYMS) return { ok: false, error: `Tối đa ${MAX_TG_SYMS} symbol cho một nhóm.` }
  return { ok: true, value: r.value }
}

/** Link theo dõi mặc định ở dải cuối ảnh tổng kết lợi nhuận (yêu cầu 23/12/2026). */
export const DEFAULT_FOLLOW_URL = 'https://t.me/oceansignalgood'
const FOLLOW_RE = /^https:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(\/[A-Za-z0-9._~\-/?=&%+#@:]*)?$/
/** Đọc link theo dõi đã lưu (mạng, DB): URL https hợp lệ hoặc '' (không vẽ dải). undefined = vắng/hỏng. */
export function sanitizeFollow(v: unknown): string | undefined {
  if (v === '') return ''
  return typeof v === 'string' && v.length <= 120 && FOLLOW_RE.test(v) ? v : undefined
}
/**
 * Ô "Link theo dõi" người dùng gõ: https://t.me/kenh, t.me/kenh, @kenh (thành https://t.me/kenh) hoặc trang web; để trống = không vẽ dải cuối ảnh.
 * `null` hoặc chữ "mặc định" = về mặc định.
 */
export function parseFollowInput(v: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (v === null) return { ok: true, value: null }
  if (typeof v !== 'string') return { ok: false, error: 'Link theo dõi không hợp lệ.' }
  let t = v.trim()
  if (/^(m[aặ]c [dđ][iị]nh|default)$/i.test(t)) return { ok: true, value: null }
  if (t === '') return { ok: true, value: '' }
  if (/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(t)) t = `https://t.me/${t.slice(1)}`
  if (/^http:\/\//i.test(t)) t = `https://${t.slice(7)}`
  if (!/^https:\/\//i.test(t)) t = `https://${t}`
  t = t.replace(/^https:\/\//i, 'https://')
  if (t.length > 120 || !FOLLOW_RE.test(t)) return { ok: false, error: 'Link theo dõi không đúng. Ví dụ https://t.me/oceansignalgood, @oceansignalgood hoặc https://tenmien.com (tối đa 120 ký tự).' }
  return { ok: true, value: t }
}
export const followOf = (c: { follow?: string }): string => (c.follow ?? DEFAULT_FOLLOW_URL)

/** Danh sách đang áp cho nhóm (vắng = mặc định). */
export const tgSymsOf = (c: { syms?: string[] }): string[] => (c.syms ?? [...DEFAULT_TG_SYMS])
/** Dạng chữ để hiện: "XAUUSD, BTCUSD" hoặc "ALL". */
export const tgSymsText = (list: readonly string[]): string => (list.length === 0 ? 'ALL' : list.join(', '))
/** Hai danh sách có giống nhau không (không phân biệt thứ tự). */
export const sameTgSyms = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean =>
  a === undefined || b === undefined ? a === b : a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',')

/** Symbol của tín hiệu có nằm trong danh sách của nhóm không. `[]` = mọi symbol. Bỏ tiền tố sàn (`OANDA:XAUUSD`), không phân biệt hoa/thường. */
export function tgSymbolAllowed(list: readonly string[], symbol: string | null | undefined): boolean {
  if (list.length === 0) return true
  if (!symbol) return false
  const s = normSymbol(symbol)
  return list.some((x) => normSymbol(x) === s)
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Tên hiển thị: chuẩn NFC, bỏ ký tự điều khiển, cắt 60 ký tự (theo ký tự, không cắt đôi biểu tượng). Rỗng = null. */
export function cleanTgName(v: unknown): string | null {
  if (typeof v !== 'string') return null
  // NFC: chữ Việt gõ dạng dấu tách rời (NFD, hay gặp khi dán từ macOS/một số bộ gõ) thành dạng dựng sẵn, hiện đúng trên mọi phông.
  const t = [...v.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, TG_NAME_MAX).join('')
  return t === '' ? null : t
}

/** Token hợp lệ (đã bỏ khoảng trắng) hoặc null. Người dùng hay dán kèm chữ "bot" ở đầu (từ URL api.telegram.org/bot<token>/...). */
export function cleanToken(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.replace(/\s+/g, '').replace(/^bot(?=\d)/i, '')
  return TOKEN_RE.test(t) ? t : null
}

/** ID bot (phần trước dấu hai chấm của token). */
export const botIdOfToken = (token: string): number | null => {
  const m = TOKEN_RE.exec(token)
  return m ? Number(m[1]) : null
}

/** Dạng rút gọn để hiện lên giao diện: không bao giờ đưa cả token ra trình duyệt. */
export const tokenHint = (token: string): string => {
  const i = token.indexOf(':')
  return i > 0 ? `${token.slice(0, i)}:…${token.slice(-4)}` : '…'
}

/**
 * Chat ID: số nguyên có dấu (nhóm `-…`, supergroup/kênh `-100…`, chat riêng là số dương) hoặc `@username` của kênh/supergroup công khai.
 * Nhận cả link `https://t.me/<tên>` và `t.me/<tên>`. Trả về dạng chuẩn (username chữ thường) hoặc null.
 */
export function normalizeChatId(v: unknown): string | null {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v !== 0) return String(v)
  if (typeof v !== 'string') return null
  let t = v.trim()
  const link = /^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/([A-Za-z][A-Za-z0-9_]{3,31})\/?$/i.exec(t)
  if (link) t = `@${link[1]}`
  if (/^-?\d{1,16}$/.test(t)) {
    const n = Number(t)
    return n === 0 ? null : String(n)
  }
  if (/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(t)) return t.toLowerCase()
  return null
}

/** Sinh ID bản ghi: `b_`/`c_` + 12 ký tự a-z0-9 (không đổi suốt đời bản ghi; ánh xạ tin nhắn nên khóa theo ID này). */
export function newTgId(kind: 'b' | 'c'): string {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let s = ''
  while (s.length < 12) {
    for (const b of crypto.getRandomValues(new Uint8Array(24))) {
      if (b < 252 && s.length < 12) s += abc[b % 36]
    }
  }
  return `${kind}_${s}`
}

const intSec = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 4_102_444_800 ? v : null)

/** Đọc một TgDoc từ dữ liệu lạ (mạng). Bản ghi hỏng bị bỏ; không bao giờ ném lỗi. */
export function sanitizeTgDoc(input: unknown): TgDoc {
  const out = emptyTgDoc()
  if (!isObj(input)) return out
  const seen = new Set<string>()
  for (const b of (Array.isArray(input.bots) ? input.bots : []).slice(0, MAX_TG_BOTS * 4)) {
    if (!isObj(b) || typeof b.id !== 'string' || !TG_ID_RE.test(b.id) || !b.id.startsWith('b_') || seen.has(b.id)) continue
    const updated = intSec(b.updated)
    if (updated === null) continue
    if (b.deleted === true) {
      out.bots.push({ id: b.id, name: '', token: '', updated, deleted: true })
      seen.add(b.id)
      continue
    }
    const name = cleanTgName(b.name)
    const token = cleanToken(b.token)
    if (!name || !token) continue
    out.bots.push({ id: b.id, name, token, updated })
    seen.add(b.id)
  }
  for (const c of (Array.isArray(input.chats) ? input.chats : []).slice(0, MAX_TG_CHATS * 4)) {
    if (!isObj(c) || typeof c.id !== 'string' || !TG_ID_RE.test(c.id) || !c.id.startsWith('c_') || seen.has(c.id)) continue
    const updated = intSec(c.updated)
    if (updated === null) continue
    if (c.deleted === true) {
      out.chats.push({ id: c.id, name: '', chat_id: '', bot: null, reply_prev: true, enabled: true, updated, deleted: true })
      seen.add(c.id)
      continue
    }
    const name = cleanTgName(c.name)
    const chatId = normalizeChatId(c.chat_id)
    if (!name || !chatId) continue
    const bot = typeof c.bot === 'string' && TG_ID_RE.test(c.bot) && c.bot.startsWith('b_') ? c.bot : null
    const tpl = sanitizeTemplates(c.tpl)
    const syms = sanitizeTgSyms(c.syms)
    const follow = sanitizeFollow(c.follow)
    const skip = sanitizeSkip(c.skip)
    const chartStyle = sanitizeChartStyle(c.chart_style)
    const sendOpts = sanitizeSendOpts(c)
    out.chats.push({ id: c.id, name, chat_id: chatId, bot, reply_prev: c.reply_prev !== false, enabled: c.enabled !== false, updated, ...(c.need_entry === false ? { need_entry: false as const } : {}), ...(tpl !== undefined ? { tpl } : {}), ...(syms !== undefined ? { syms } : {}), ...(follow !== undefined ? { follow } : {}), ...(skip !== undefined ? { skip } : {}), ...(typeof c.chart === 'boolean' ? { chart: c.chart } : {}), ...(chartStyle !== undefined ? { chart_style: chartStyle } : {}), ...sendOptsFields(sendOpts) })
    seen.add(c.id)
  }
  const health = sanitizeHealthCfg(input.health)
  if (health) out.health = health
  const fmt = sanitizeTgFormat(input.fmt)
  if (fmt) out.fmt = fmt
  const zl = sanitizeZlPart(input.zl)
  if (zl) out.zl = zl
  const pf = sanitizePfPart(input.pf)
  if (pf) out.pf = pf
  const vs = sanitizeVsPart(input.vs)
  if (vs) out.vs = vs
  return out
}

/**
 * Sửa một bản về đúng luật (dùng sau khi gộp):
 *  - bỏ tombstone quá TG_TOMBSTONE_SEC;
 *  - chat trỏ tới bot đã xóa/không có → chưa gán (bot = null);
 *  - hai chat sống cùng `chat_id` → giữ bản mới hơn (hòa: bản đứng trước), bản kia thành tombstone (mới hơn bản sống để lần gộp sau không hồi sinh);
 *  - quá số lượng tối đa → bỏ bớt bản cũ nhất.
 */
export function normalizeTgDoc(doc: TgDoc, now: number): TgDoc {
  const keep = (x: { deleted?: true; updated: number }) => !x.deleted || now - x.updated <= TG_TOMBSTONE_SEC
  let bots = doc.bots.filter(keep)
  const liveBots = bots.filter((b) => !b.deleted).sort((a, b) => b.updated - a.updated)
  if (liveBots.length > MAX_TG_BOTS) {
    const drop = new Set(liveBots.slice(MAX_TG_BOTS).map((b) => b.id))
    bots = bots.map((b) => (drop.has(b.id) ? { id: b.id, name: '', token: '', updated: Math.max(now, b.updated), deleted: true as const } : b))
  }
  const alive = new Set(bots.filter((b) => !b.deleted).map((b) => b.id))
  let chats = doc.chats.filter(keep).map((c) => (!c.deleted && c.bot !== null && !alive.has(c.bot) ? { ...c, bot: null } : c))
  const byChat = new Map<string, TgChatDoc>()
  const tomb = new Map<string, number>()
  for (const c of chats) {
    if (c.deleted) continue
    const ex = byChat.get(c.chat_id)
    if (!ex) byChat.set(c.chat_id, c)
    else if (c.updated > ex.updated) {
      tomb.set(ex.id, c.updated + 1)
      byChat.set(c.chat_id, c)
    } else tomb.set(c.id, ex.updated + 1)
  }
  chats = chats.map((c) => (tomb.has(c.id) ? { id: c.id, name: '', chat_id: '', bot: null, reply_prev: true, enabled: true, updated: tomb.get(c.id) as number, deleted: true as const } : c))
  const liveChats = chats.filter((c) => !c.deleted).sort((a, b) => b.updated - a.updated)
  if (liveChats.length > MAX_TG_CHATS) {
    const drop = new Set(liveChats.slice(MAX_TG_CHATS).map((c) => c.id))
    chats = chats.map((c) => (drop.has(c.id) ? { id: c.id, name: '', chat_id: '', bot: null, reply_prev: true, enabled: true, updated: Math.max(now, c.updated), deleted: true as const } : c))
  }
  const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return { v: 1, bots: [...bots].sort(byId), chats: [...chats].sort(byId), ...(doc.health ? { health: doc.health } : {}), ...(doc.fmt ? { fmt: doc.fmt } : {}), ...(doc.zl ? { zl: normalizeZlPart(doc.zl, now) } : {}), ...(doc.pf ? { pf: doc.pf } : {}), ...(doc.vs ? { vs: doc.vs } : {}) }
}

/** Gộp hai bản theo từng bản ghi (ID): bản `updated` lớn hơn thắng; hòa thì `primary` (Worker) thắng. */
export function mergeTgDocs(primary: TgDoc, other: TgDoc, now: number): TgDoc {
  const pick = <T extends { id: string; updated: number }>(a: T[], b: T[]): T[] => {
    const m = new Map<string, T>()
    for (const x of a) m.set(x.id, x)
    for (const y of b) {
      const x = m.get(y.id)
      if (!x || y.updated > x.updated) m.set(y.id, y)
    }
    return [...m.values()]
  }
  // Bản ghi thắng đến từ bản cũ chưa biết mẫu tin (không có `tpl`): giữ mẫu của bên kia, để cập nhật lệch phiên bản không xóa mẫu.
  const pc = new Map(primary.chats.map((c) => [c.id, c]))
  const oc = new Map(other.chats.map((c) => [c.id, c]))
  const chats = pick(primary.chats, other.chats).map((c) => {
    if (c.deleted) return c
    const alt = pc.get(c.id) === c ? oc.get(c.id) : pc.get(c.id)
    let out = c
    if (c.tpl === undefined && alt && !alt.deleted && alt.tpl !== undefined) out = { ...out, tpl: alt.tpl }
    // Symbol Telegram: bản thắng đến từ bản cũ chưa biết `syms` thì giữ danh sách của bên kia.
    if (c.syms === undefined && alt && !alt.deleted && alt.syms !== undefined) out = { ...out, syms: alt.syms }
    if (c.follow === undefined && alt && !alt.deleted && alt.follow !== undefined) out = { ...out, follow: alt.follow }
    // Bỏ qua loại tin: bản thắng đến từ bản cũ chưa biết `skip` thì giữ danh sách của bên kia (cập nhật lệch phiên bản không bật lại tin đã tắt).
    if (c.skip === undefined && alt && !alt.deleted && alt.skip !== undefined) out = { ...out, skip: alt.skip }
    // Ảnh chart (0.1.7): bản thắng đến từ bản cũ chưa biết `chart` thì giữ công tắc của bên kia.
    if (c.chart === undefined && alt && !alt.deleted && alt.chart !== undefined) out = { ...out, chart: alt.chart }
    // Kiểu ảnh chart (0.1.8): bản thắng đến từ bản cũ chưa biết `chart_style` thì giữ kiểu của bên kia.
    if (c.chart_style === undefined && alt && !alt.deleted && alt.chart_style !== undefined) out = { ...out, chart_style: alt.chart_style }
    // Tùy chọn gửi (0.2.2): bản thắng đến từ bản cũ chưa biết thì giữ của bên kia.
    const so = mergeSendOpts(sanitizeSendOpts(c), alt && !alt.deleted ? sanitizeSendOpts(alt) : undefined)
    if (so !== undefined && sanitizeSendOpts(c) === undefined) out = { ...out, ...sendOptsFields(so) }
    return out
  })
  // Cấu hình cảnh báo: bản mới hơn thắng; bản cài đời cũ không gửi `health` thì giữ bản đang có (không bị xóa mất).
  const health = pickHealth(primary.health, other.health)
  const fmt = mergeTgFormat(primary.fmt, other.fmt)
  // Zalo: một bên vắng (bản cũ) thì giữ phần của bên kia.
  const zl = mergeZlParts(primary.zl, other.zl, now)
  // Ảnh tổng kết + cài đặt chung của VPS: gộp theo từng trường (mốc sửa riêng), một bên vắng thì giữ bên kia.
  const pf = mergePfParts(primary.pf, other.pf)
  const vs = mergeVsParts(primary.vs, other.vs)
  return normalizeTgDoc({ v: 1, bots: pick(primary.bots, other.bots), chats, ...(health ? { health } : {}), ...(fmt ? { fmt } : {}), ...(zl ? { zl } : {}), ...(pf ? { pf } : {}), ...(vs ? { vs } : {}) }, now)
}

/** Mẫu tin của chat có khác nhau không (để biết lần sửa có làm đổi gì). */
export const sameChatTemplates = (a: TgChatDoc, b: TgChatDoc): boolean => sameTemplates(a.tpl, b.tpl)

/** Hai bản có giống hệt nhau không (để biết lần gộp có làm đổi gì không, khỏi tăng rev vô ích). */
export const sameTgDoc = (a: TgDoc, b: TgDoc, now: number): boolean => JSON.stringify(normalizeTgDoc(a, now)) === JSON.stringify(normalizeTgDoc(b, now))

/** Các chat sẽ nhận tín hiệu: đang bật, chưa xóa, đã gán một bot còn sống. */
export function tgRoutesOf(doc: TgDoc): TgRoute[] {
  const bots = new Map(doc.bots.filter((b) => !b.deleted).map((b) => [b.id, b]))
  const out: TgRoute[] = []
  for (const c of doc.chats) {
    if (c.deleted || !c.enabled || c.bot === null) continue
    const b = bots.get(c.bot)
    if (!b) continue
    out.push({
      chat: { id: c.id, name: c.name, chat_id: c.chat_id, reply_prev: c.reply_prev, need_entry: c.need_entry !== false, ...(c.tpl ? { tpl: c.tpl } : {}), syms: tgSymsOf(c), ...(c.skip && c.skip.length > 0 ? { skip: c.skip } : {}), ...(c.chart === true ? { chart: true } : {}), ...(c.chart_style ? { chart_style: c.chart_style } : {}), ...(sanitizeSendOpts(c) ? { send_opts: sanitizeSendOpts(c) as SendOpts } : {}) },
      bot: { id: b.id, name: b.name, token: b.token },
      ...(doc.fmt ? { fmt: doc.fmt } : {}),
    })
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Gọi Bot API

export type TgOk<T> = { ok: true; result: T }
export type TgErr = { ok: false; code: number; description: string; retry_after?: number; migrate_to_chat_id?: string }

/**
 * Gọi một method của Bot API (POST JSON). Lỗi mạng/timeout → code 0. Không bao giờ ném lỗi và không bao giờ để lộ token trong mô tả lỗi.
 * `code` là mã HTTP Telegram trả (401 token sai, 400 yêu cầu sai/không thấy chat, 403 bị chặn/bị kick, 429 quá nhanh).
 */
export async function tgCall<T = unknown>(fetchFn: typeof fetch, token: string, method: string, params: Record<string, unknown> = {}, timeoutMs = TG_TIMEOUT_MS): Promise<TgOk<T> | TgErr> {
  const scrub = (s: string) => s.split(token).join('<token>').slice(0, 300)
  let res: Response
  try {
    res = await fetchFn(`${TG_API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    const timeout = (e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError'
    return { ok: false, code: 0, description: timeout ? 'timeout' : scrub(String((e as Error)?.message ?? e)) }
  }
  let body: Record<string, unknown> | null = null
  try {
    const t = await res.text()
    const v: unknown = JSON.parse(t.slice(0, 256 * 1024))
    body = isObj(v) ? v : null
  } catch {
    body = null
  }
  if (body && body.ok === true) return { ok: true, result: body.result as T }
  const p = body && isObj(body.parameters) ? body.parameters : {}
  const err: TgErr = {
    ok: false,
    code: typeof body?.error_code === 'number' ? body.error_code : res.status,
    description: scrub(typeof body?.description === 'string' ? body.description : `HTTP ${res.status}`),
  }
  if (typeof p.retry_after === 'number') err.retry_after = p.retry_after
  if (typeof p.migrate_to_chat_id === 'number' || typeof p.migrate_to_chat_id === 'string') err.migrate_to_chat_id = String(p.migrate_to_chat_id)
  return err
}

type TgUser = { id: number; is_bot?: boolean; first_name?: string; username?: string; can_join_groups?: boolean }
type TgChatInfo = {
  id: number
  type: string
  title?: string
  username?: string
  first_name?: string
  last_name?: string
  is_forum?: boolean
  is_direct_messages?: boolean
  permissions?: { can_send_messages?: boolean }
  slow_mode_delay?: number
  /** Reaction nhóm cho dùng (vắng = mọi emoji). */
  available_reactions?: unknown
}
type TgMember = { status: string; is_member?: boolean; can_send_messages?: boolean; can_post_messages?: boolean; can_edit_messages?: boolean; until_date?: number }

/** Lỗi Telegram → câu tiếng Việt cho người dùng. */
export function tgErrorText(e: TgErr, where: 'bot' | 'chat' | 'member'): { ok: boolean | null; text: string } {
  const d = e.description.toLowerCase()
  if (e.code === 0) return { ok: null, text: e.description === 'timeout' ? 'Telegram không trả lời trong 10 giây (mạng chậm hoặc api.telegram.org bị chặn). Thử lại sau.' : `Không gọi được api.telegram.org: ${e.description}` }
  if (e.code === 401 || d.includes('unauthorized')) return { ok: false, text: 'Token sai hoặc đã bị thu hồi (BotFather → /revoke). Lấy token mới ở BotFather rồi nhập lại.' }
  if (e.code === 429) return { ok: null, text: `Telegram đang giới hạn tốc độ, thử lại sau ${e.retry_after ?? 'vài'} giây.` }
  if (e.code >= 500) return { ok: null, text: `Telegram đang lỗi (${e.code}). Thử lại sau.` }
  if (d.includes('kicked')) return { ok: false, text: 'Bot đã bị xóa (kick) khỏi nhóm/kênh này. Thêm bot vào lại.' }
  if (d.includes('not a member')) return { ok: false, text: 'Bot không phải thành viên của nhóm/kênh này. Thêm bot vào (kênh: thêm làm quản trị).' }
  if (d.includes('blocked by the user')) return { ok: false, text: 'Người dùng đã chặn bot. Họ phải bỏ chặn và bấm Start.' }
  if (d.includes('chat not found')) {
    return { ok: false, text: 'Không thấy chat này: chat ID sai, hoặc bot chưa được thêm vào nhóm/kênh (chat riêng: người đó chưa bấm Start với bot).' }
  }
  if (where === 'member' && (d.includes('user not found') || d.includes('member not found') || d.includes('participant_id_invalid'))) {
    return { ok: false, text: 'Bot không có trong nhóm/kênh này.' }
  }
  return { ok: false, text: `Telegram báo lỗi ${e.code}: ${e.description}` }
}

/**
 * Tổng hợp kết quả: đạt khi không có mục nào hỏng và mục then chốt (`need`: token đúng / gửi được) đã đạt.
 * Mục `ok: null` = chưa xác định được (mạng, giới hạn tốc độ) hoặc lưu ý: đạt mà có lưu ý thì mức 'warn'.
 */
const finish = (now: number, items: TgCheckItem[], extra: Partial<TgCheck>, okSummary: string, need: 'token' | 'send'): TgCheck => {
  const bad = items.find((i) => i.ok === false)
  const unknown = items.find((i) => i.ok === null)
  const ok = !bad && items.some((i) => i.key === need && i.ok === true)
  const level: TgCheck['level'] = bad ? 'bad' : !ok || unknown ? 'warn' : 'ok'
  const summary = bad ? bad.text : !ok ? (unknown?.text ?? 'Chưa kiểm tra được, thử lại sau.') : unknown ? `${okSummary} Lưu ý: ${unknown.text}` : okSummary
  return { at: now, ok, level, summary, items, ...extra }
}

/** Kiểm tra token (getMe). Không gửi tin nhắn. */
export async function checkTgBot(fetchFn: typeof fetch, token: string, now: number): Promise<TgCheck> {
  const items: TgCheckItem[] = []
  const me = await tgCall<TgUser>(fetchFn, token, 'getMe')
  if (!me.ok) {
    items.push({ key: 'token', ...tgErrorText(me, 'bot') })
    return finish(now, items, {}, '', 'token')
  }
  const u = me.result
  items.push({ key: 'token', ok: true, text: `Token đúng: bot ${u.username ? `@${u.username}` : (u.first_name ?? u.id)}` })
  if (u.can_join_groups === false) items.push({ key: 'join', ok: null, text: 'Bot đang tắt "Allow Groups" ở BotFather nên không thêm được vào nhóm MỚI (nhóm đã có bot vẫn chạy).' })
  return finish(now, items, { bot: { id: u.id, username: u.username ?? null } }, `Bot ${u.username ? `@${u.username}` : u.id} hoạt động bình thường.`, 'token')
}

/**
 * Nút "Kiểm tra" của một chat: bot có trong đúng chat chưa và có đủ quyền gửi tin chưa. Chỉ ĐỌC (getMe, getChat, getChatMember với ID của
 * chính bot), không gửi, không ghim, không sửa gì. Tối đa 5 lần gọi Telegram (getChat + getChatMember lặp lại một lần nếu nhóm đã lên supergroup).
 */
/** `opts.react`: emoji nhóm chọn để tự thả (0.2.2): báo khi nhóm tắt các emoji đó. */
export async function checkTgChat(fetchFn: typeof fetch, token: string, chatIdIn: string, now: number, opts: { react?: readonly string[] } = {}): Promise<TgCheck> {
  const items: TgCheckItem[] = []
  const me = await tgCall<TgUser>(fetchFn, token, 'getMe')
  if (!me.ok) {
    items.push({ key: 'token', ...tgErrorText(me, 'bot') })
    return finish(now, items, {}, '', 'send')
  }
  const bot = { id: me.result.id, username: me.result.username ?? null }
  const botName = bot.username ? `@${bot.username}` : `bot ${bot.id}`
  items.push({ key: 'token', ok: true, text: `Token đúng: ${botName}` })

  let chatId = chatIdIn
  let migrated: string | undefined
  let ch = await tgCall<TgChatInfo>(fetchFn, token, 'getChat', { chat_id: chatId })
  if (!ch.ok && ch.migrate_to_chat_id) {
    migrated = ch.migrate_to_chat_id
    chatId = migrated
    ch = await tgCall<TgChatInfo>(fetchFn, token, 'getChat', { chat_id: chatId })
  }
  if (!ch.ok) {
    items.push({ key: 'chat', ...tgErrorText(ch, 'chat') })
    return finish(now, items, { bot, ...(migrated ? { migrated_to: migrated } : {}) }, '', 'send')
  }
  const c = ch.result
  const title = c.title ?? ([c.first_name, c.last_name].filter(Boolean).join(' ') || (c.username ? `@${c.username}` : null))
  const chat = { id: String(c.id), type: c.type, title }
  const kind = c.type === 'channel' ? 'kênh' : c.type === 'private' ? 'chat riêng' : c.type === 'supergroup' ? 'supergroup' : 'nhóm'
  // Người dùng nhập @username: chat ID dạng số mới là định danh bền (username đổi được).
  if (!migrated && String(c.id) !== chatIdIn && chatIdIn.startsWith('@')) migrated = String(c.id)
  if (migrated && migrated !== chatIdIn) {
    items.push({ key: 'migrate', ok: true, text: chatIdIn.startsWith('@') ? `Đã đổi ${chatIdIn} sang chat ID số ${migrated} (username có thể đổi, ID số thì không).` : `Nhóm đã được nâng lên supergroup: chat ID mới là ${migrated} (đã tự cập nhật).` })
  }
  items.push({ key: 'chat', ok: true, text: `Bot thấy ${kind} "${title ?? chat.id}".` })
  const extra: Partial<TgCheck> = { bot, chat, ...(migrated && migrated !== chatIdIn ? { migrated_to: migrated } : {}) }

  if (c.type === 'private') {
    items.push({ key: 'send', ok: true, text: 'Chat riêng: bot gửi được vì người này đã từng bấm Start với bot. Nếu sau đó họ chặn bot thì Telegram không cho biết khi chưa gửi tin.' })
    return finish(now, items, extra, `Chat riêng với ${title ?? chat.id}: bot gửi được.`, 'send')
  }
  if (c.is_direct_messages) {
    items.push({ key: 'send', ok: false, text: 'Đây là mục Tin nhắn riêng (Direct Messages) của kênh, không phải kênh. Dùng chat ID của chính kênh.' })
    return finish(now, items, extra, '', 'send')
  }

  const mem = await tgCall<TgMember>(fetchFn, token, 'getChatMember', { chat_id: chatId, user_id: bot.id })
  if (!mem.ok) {
    items.push({ key: 'member', ...tgErrorText(mem, 'member') })
    return finish(now, items, extra, '', 'send')
  }
  const m = mem.result
  extra.status = m.status
  const canGroupSend = c.permissions?.can_send_messages !== false
  if (m.status === 'left') items.push({ key: 'member', ok: false, text: `Bot đã rời ${kind} này. Thêm bot vào lại.` })
  else if (m.status === 'kicked') items.push({ key: 'member', ok: false, text: `Bot đang bị cấm (ban) khỏi ${kind} này. Bỏ cấm rồi thêm lại.` })
  else if (m.status === 'restricted' && m.is_member === false) items.push({ key: 'member', ok: false, text: `Bot không còn là thành viên ${kind} này (đang bị hạn chế). Thêm bot vào lại.` })
  else {
    const role = m.status === 'creator' ? 'chủ' : m.status === 'administrator' ? 'quản trị' : m.status === 'restricted' ? 'thành viên bị hạn chế' : 'thành viên'
    items.push({ key: 'member', ok: true, text: `Bot đang trong ${kind}, vai trò: ${role}.` })
    if (c.type === 'channel') {
      if (m.status === 'creator' || (m.status === 'administrator' && m.can_post_messages === true)) items.push({ key: 'send', ok: true, text: 'Có quyền Đăng bài (Post messages) trong kênh.' })
      else if (m.status === 'administrator') items.push({ key: 'send', ok: false, text: 'Bot là quản trị kênh nhưng chưa bật quyền Đăng bài (Post messages). Vào kênh → Quản trị viên → bot → bật Đăng bài.' })
      else items.push({ key: 'send', ok: false, text: 'Trong kênh chỉ quản trị mới đăng được: nâng bot lên quản trị và bật quyền Đăng bài.' })
    } else if (m.status === 'creator' || m.status === 'administrator') {
      items.push({ key: 'send', ok: true, text: `Quản trị luôn gửi được tin trong ${kind}.` })
    } else if (m.status === 'restricted') {
      if (m.can_send_messages === false) items.push({ key: 'send', ok: false, text: 'Bot bị hạn chế không được gửi tin. Bỏ hạn chế hoặc cho bot làm quản trị.' })
      else if (!canGroupSend) items.push({ key: 'send', ok: false, text: `${kind[0]?.toUpperCase()}${kind.slice(1)} đang tắt quyền gửi tin của thành viên. Cho bot làm quản trị.` })
      else items.push({ key: 'send', ok: true, text: 'Bot được gửi tin.' })
    } else if (!canGroupSend) {
      items.push({ key: 'send', ok: false, text: `${kind[0]?.toUpperCase()}${kind.slice(1)} đang tắt quyền gửi tin của thành viên. Cho bot làm quản trị hoặc bật lại quyền gửi tin.` })
    } else {
      items.push({ key: 'send', ok: true, text: 'Thành viên được gửi tin, bot gửi được.' })
      if ((c.slow_mode_delay ?? 0) > 0) items.push({ key: 'slow', ok: null, text: `Nhóm bật chế độ chậm ${c.slow_mode_delay} giây: bot không phải quản trị chỉ gửi được 1 tin mỗi ${c.slow_mode_delay} giây. Nên cho bot làm quản trị.` })
    }
    if (c.is_forum) items.push({ key: 'forum', ok: null, text: 'Nhóm đang bật Chủ đề (Topics): tin sẽ vào chủ đề General. Nếu General bị đóng thì bot (không phải quản trị) không gửi được.' })
    // Tự thả emoji (0.2.2, Beta): emoji đã chọn có bị nhóm tắt không.
    const ri = opts.react && opts.react.length > 0 ? reactCheckItem(c.available_reactions, opts.react) : null
    if (ri && ri.ok !== true) items.push(ri)
  }
  return finish(now, items, extra, `Bot ${botName} đã ở trong ${kind} "${title ?? chat.id}" và đủ quyền gửi tin.`, 'send')
}
