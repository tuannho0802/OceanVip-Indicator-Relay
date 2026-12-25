/**
 * Zalo: mã dùng chung cho Server (VPS, Node 22) và Worker (Cloudflare). Chỉ dùng fetch + WebCrypto, không import node:*.
 *
 * Dùng Zalo Bot Platform (bot tạo bằng OA "Zalo Bot Manager" → "Tạo bot"; tài liệu: https://docs.zaloplatforms.com/docs/BOT).
 * API giống Telegram: POST https://bot-api.zaloplatforms.com/bot<TOKEN>/<hàm>. Ocean Relay chỉ dùng:
 *   getMe (Kiểm tra token, không gửi), getUpdates (Lấy ID nhóm, không gửi), sendMessage + sendPhoto (gửi tín hiệu / ảnh tổng kết / Gửi thử).
 *
 * Khác Telegram (xem docs/ZALO.md):
 *  - Không có reply theo message_id: tin cập nhật mở đầu bằng một dòng trích tin Entry (công tắc `quote_prev`).
 *  - Không có getChat/getChatMember: không kiểm tra được bot còn trong nhóm mà không gửi tin (nút "Gửi thử" mới chắc chắn).
 *  - Trong nhóm bot chỉ NHẬN tin có @nhắc tên bot: muốn lấy ID nhóm thì gõ "@Tên bot id" trong nhóm rồi bấm "Lấy ID nhóm".
 *  - Tin tối đa 2000 ký tự; mỗi lần gửi trừ vào hạn mức tin hàng tháng của bot.
 *
 * Cấu hình Zalo đi cùng bản đồng bộ Telegram (`TgDoc.zl`) nên VPS và Worker luôn có cùng một bộ, cùng rev.
 * Quy tắc như Telegram: 1 bot gán cho nhiều nhóm, 1 nhóm đúng 1 bot (`chat_id` duy nhất trong một VPS).
 */

import { type ChartStyle, parseChartStyleInput, sameChartStyle, sanitizeChartStyle } from './chart-style'
import { parseSkipInput, sameSkip, sanitizeSkip } from './msg-skip'
import { type SendOpts, mergeSendOpts, parseSendOptsInput, sameSendOpts, sanitizeSendOpts, sendOptsFields } from './send-options'
import { type TgTemplates, applyTemplateEdit, nfcText, sameTemplates, sanitizeTemplates } from './tg-format'
import { DEFAULT_FOLLOW_URL, DEFAULT_TG_SYMS, cleanTgName, parseFollowInput, parseTgSymsInput, sameTgSyms, sanitizeFollow, sanitizeTgSyms } from './telegram'

export const ZL_API = 'https://bot-api.zaloplatforms.com'
/** Token Zalo Bot: `<số>:<chuỗi>` (vd `12345689:abc-xyz`). Để rộng vì tài liệu không nói độ dài. */
export const ZL_TOKEN_RE = /^(\d{3,20}):[A-Za-z0-9_-]{8,200}$/
/** ID người dùng / nhóm của Zalo Bot API (chuỗi, vd `6ede9afa66b88fe6d6a9`). */
export const ZL_CHAT_RE = /^[A-Za-z0-9_-]{6,64}$/
export const ZL_ID_RE = /^z[bg]_[a-z0-9]{12}$/
export const MAX_ZL_BOTS = 20
export const MAX_ZL_GROUPS = 100
export const ZL_TOMBSTONE_SEC = 30 * 86400
export const ZL_TIMEOUT_MS = 10_000
/** Giới hạn của Zalo cho text và caption ảnh. */
export const ZL_TEXT_MAX = 2000
/** Tiền tố khóa lượt giao của Zalo trong đường đẩy chung (tg_outbox / tg_deliveries / tg_messages). */
export const ZL_KEY_PREFIX = 'zl:'
export const ZL_KEY_RE = /^zl:[A-Za-z0-9_-]{6,64}$/

export type ZlBotDoc = { id: string; name: string; token: string; updated: number; deleted?: true }
/**
 * `quote_prev`: tin cập nhật (TP/SL/30%) mở đầu bằng dòng trích tin Entry (Zalo không có reply).
 * `card`: nhóm nhận ảnh tổng kết lợi nhuận. `need_entry`/`tpl`/`syms`: như nhóm Telegram (vắng `syms` = mặc định chỉ XAUUSD).
 * `follow`: link theo dõi ở dải cuối ảnh tổng kết của nhóm, như nhóm Telegram ('' = không vẽ dải; vắng = DEFAULT_FOLLOW_URL).
 */
export type ZlGroupDoc = {
  id: string
  name: string
  chat_id: string
  bot: string | null
  enabled: boolean
  quote_prev: boolean
  card: boolean
  updated: number
  deleted?: true
  need_entry?: false
  tpl?: TgTemplates
  syms?: string[]
  follow?: string
  /** Các loại tin KHÔNG gửi vào nhóm (src/shared/msg-skip.ts). Vắng = không bỏ gì. */
  skip?: string[]
  /** Ảnh chart vị thế kèm tin Entry (bản 0.1.7, mặc định tắt). Vắng = bên gửi là bản cũ chưa biết (gộp giữ giá trị bên kia). */
  chart?: boolean
  /** Kiểu ảnh chart của nhóm (src/shared/chart-style.ts, bản 0.1.8). Vắng = mặc định / bên gửi là bản cũ (gộp giữ giá trị bên kia). */
  chart_style?: ChartStyle
  /** Tùy chọn gửi (bản 0.2.2, src/shared/send-options.ts): đi cùng nhau; vắng cả ba = bản cũ. Zalo không có reaction nên auto_react luôn tắt. */
  chart_send_mode?: SendOpts['chart_send_mode']
  auto_react_enabled?: boolean
  auto_react_emojis?: string[]
}
export type ZlPart = { bots: ZlBotDoc[]; groups: ZlGroupDoc[] }

export type ZlCheckItem = { key: string; ok: boolean | null; text: string }
export type ZlCheck = {
  at: number
  ok: boolean
  level: 'ok' | 'warn' | 'bad'
  summary: string
  items: ZlCheckItem[]
  bot?: { id: string; name: string | null; can_join_groups: boolean | null }
}

/** Một nhóm Zalo sẽ nhận tín hiệu (đang bật, có bot còn sống). */
export type ZlRoute = {
  group: { id: string; name: string; chat_id: string; quote_prev: boolean; card: boolean; need_entry: boolean; tpl?: TgTemplates; syms: string[]; follow: string; skip?: string[]; chart?: boolean; chart_style?: ChartStyle; send_opts?: SendOpts }
  bot: { id: string; name: string; token: string }
}

export const emptyZlPart = (): ZlPart => ({ bots: [], groups: [] })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const intSec = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 4_102_444_800 ? v : null)

/** Token hợp lệ (bỏ khoảng trắng, bỏ chữ "bot" dán kèm ở đầu từ URL) hoặc null. */
export function cleanZlToken(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.replace(/\s+/g, '').replace(/^bot(?=\d)/i, '')
  return ZL_TOKEN_RE.test(t) ? t : null
}
export const zlTokenHint = (token: string): string => {
  const i = token.indexOf(':')
  return i > 0 ? `${token.slice(0, i)}:…${token.slice(-4)}` : '…'
}
/** ID nhóm Zalo: chuỗi chữ-số (giữ nguyên hoa/thường như Zalo trả). Nhận cả dạng "zl:<id>". */
export function normalizeZlChatId(v: unknown): string | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null
  const t = String(v).trim().replace(/^zl:/i, '')
  return ZL_CHAT_RE.test(t) ? t : null
}
export const zlKey = (chatId: string): string => `${ZL_KEY_PREFIX}${chatId}`
export const isZlKey = (chat: string): boolean => chat.startsWith(ZL_KEY_PREFIX)
export const zlChatOfKey = (chat: string): string => (isZlKey(chat) ? chat.slice(ZL_KEY_PREFIX.length) : chat)

export function newZlId(kind: 'zb' | 'zg'): string {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let s = ''
  while (s.length < 12) {
    for (const b of crypto.getRandomValues(new Uint8Array(24))) if (b < 252 && s.length < 12) s += abc[b % 36]
  }
  return `${kind}_${s}`
}

export const zlSymsOf = (g: { syms?: string[] }): string[] => g.syms ?? [...DEFAULT_TG_SYMS]
/** Link theo dõi trên ảnh tổng kết của nhóm Zalo ('' = không vẽ dải cuối). */
export const zlFollowOf = (g: { follow?: string }): string => g.follow ?? DEFAULT_FOLLOW_URL

const tombBot = (id: string, updated: number): ZlBotDoc => ({ id, name: '', token: '', updated, deleted: true })
const tombGroup = (id: string, updated: number): ZlGroupDoc => ({ id, name: '', chat_id: '', bot: null, enabled: true, quote_prev: true, card: true, updated, deleted: true })

/** Đọc phần Zalo từ dữ liệu lạ (mạng, DB). undefined = vắng (bên gửi là bản cũ chưa biết Zalo). Bản ghi hỏng bị bỏ. */
export function sanitizeZlPart(input: unknown): ZlPart | undefined {
  if (!isObj(input)) return undefined
  const out = emptyZlPart()
  const seen = new Set<string>()
  for (const b of (Array.isArray(input.bots) ? input.bots : []).slice(0, MAX_ZL_BOTS * 4)) {
    if (!isObj(b) || typeof b.id !== 'string' || !ZL_ID_RE.test(b.id) || !b.id.startsWith('zb_') || seen.has(b.id)) continue
    const updated = intSec(b.updated)
    if (updated === null) continue
    seen.add(b.id)
    if (b.deleted === true) {
      out.bots.push(tombBot(b.id, updated))
      continue
    }
    const name = cleanTgName(b.name)
    const token = cleanZlToken(b.token)
    if (!name || !token) {
      seen.delete(b.id)
      continue
    }
    out.bots.push({ id: b.id, name, token, updated })
  }
  for (const g of (Array.isArray(input.groups) ? input.groups : []).slice(0, MAX_ZL_GROUPS * 4)) {
    if (!isObj(g) || typeof g.id !== 'string' || !ZL_ID_RE.test(g.id) || !g.id.startsWith('zg_') || seen.has(g.id)) continue
    const updated = intSec(g.updated)
    if (updated === null) continue
    if (g.deleted === true) {
      out.groups.push(tombGroup(g.id, updated))
      seen.add(g.id)
      continue
    }
    const name = cleanTgName(g.name)
    const chatId = normalizeZlChatId(g.chat_id)
    if (!name || !chatId) continue
    const bot = typeof g.bot === 'string' && ZL_ID_RE.test(g.bot) && g.bot.startsWith('zb_') ? g.bot : null
    const tpl = sanitizeTemplates(g.tpl)
    const syms = sanitizeTgSyms(g.syms)
    const follow = sanitizeFollow(g.follow)
    const skip = sanitizeSkip(g.skip)
    const chartStyle = sanitizeChartStyle(g.chart_style)
    const sendOpts = sanitizeSendOpts(g)
    out.groups.push({
      id: g.id,
      name,
      chat_id: chatId,
      bot,
      enabled: g.enabled !== false,
      quote_prev: g.quote_prev !== false,
      card: g.card !== false,
      updated,
      ...(g.need_entry === false ? { need_entry: false as const } : {}),
      ...(tpl !== undefined ? { tpl } : {}),
      ...(syms !== undefined ? { syms } : {}),
      ...(follow !== undefined ? { follow } : {}),
      ...(skip !== undefined ? { skip } : {}),
      ...(typeof g.chart === 'boolean' ? { chart: g.chart } : {}),
      ...(chartStyle !== undefined ? { chart_style: chartStyle } : {}),
      ...sendOptsFields(sendOpts),
    })
    seen.add(g.id)
  }
  return out
}

/** Như normalizeTgDoc: bỏ tombstone quá hạn, nhóm trỏ bot đã xóa → chưa gán, trùng chat_id → giữ bản mới hơn, quá số lượng → bỏ bản cũ nhất. */
export function normalizeZlPart(part: ZlPart, now: number): ZlPart {
  const keep = (x: { deleted?: true; updated: number }) => !x.deleted || now - x.updated <= ZL_TOMBSTONE_SEC
  let bots = part.bots.filter(keep)
  const liveBots = bots.filter((b) => !b.deleted).sort((a, b) => b.updated - a.updated)
  if (liveBots.length > MAX_ZL_BOTS) {
    const drop = new Set(liveBots.slice(MAX_ZL_BOTS).map((b) => b.id))
    bots = bots.map((b) => (drop.has(b.id) ? tombBot(b.id, Math.max(now, b.updated)) : b))
  }
  const alive = new Set(bots.filter((b) => !b.deleted).map((b) => b.id))
  let groups = part.groups.filter(keep).map((g) => (!g.deleted && g.bot !== null && !alive.has(g.bot) ? { ...g, bot: null } : g))
  const byChat = new Map<string, ZlGroupDoc>()
  const tomb = new Map<string, number>()
  for (const g of groups) {
    if (g.deleted) continue
    const ex = byChat.get(g.chat_id)
    if (!ex) byChat.set(g.chat_id, g)
    else if (g.updated > ex.updated) {
      tomb.set(ex.id, g.updated + 1)
      byChat.set(g.chat_id, g)
    } else tomb.set(g.id, ex.updated + 1)
  }
  groups = groups.map((g) => (tomb.has(g.id) ? tombGroup(g.id, tomb.get(g.id) as number) : g))
  const liveGroups = groups.filter((g) => !g.deleted).sort((a, b) => b.updated - a.updated)
  if (liveGroups.length > MAX_ZL_GROUPS) {
    const drop = new Set(liveGroups.slice(MAX_ZL_GROUPS).map((g) => g.id))
    groups = groups.map((g) => (drop.has(g.id) ? tombGroup(g.id, Math.max(now, g.updated)) : g))
  }
  const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  return { bots: [...bots].sort(byId), groups: [...groups].sort(byId) }
}

/**
 * Gộp hai phần Zalo theo từng bản ghi (bản `updated` lớn hơn thắng; hòa thì `primary` = Worker thắng).
 * Một bên vắng (bản cài/Worker cũ chưa biết Zalo) → giữ nguyên phần của bên kia, để cập nhật lệch phiên bản không xóa cấu hình Zalo.
 */
export function mergeZlParts(primary: ZlPart | undefined, other: ZlPart | undefined, now: number): ZlPart | undefined {
  if (!primary && !other) return undefined
  if (!primary) return normalizeZlPart(other as ZlPart, now)
  if (!other) return normalizeZlPart(primary, now)
  const pick = <T extends { id: string; updated: number }>(a: T[], b: T[]): T[] => {
    const m = new Map<string, T>()
    for (const x of a) m.set(x.id, x)
    for (const y of b) {
      const x = m.get(y.id)
      if (!x || y.updated > x.updated) m.set(y.id, y)
    }
    return [...m.values()]
  }
  // Bỏ qua loại tin: bản thắng chưa biết `skip` (bản cũ) thì giữ danh sách của bên kia.
  const pg = new Map(primary.groups.map((g) => [g.id, g]))
  const og = new Map(other.groups.map((g) => [g.id, g]))
  const groups0 = pick(primary.groups, other.groups).map((g) => {
    if (g.deleted || g.skip !== undefined) return g
    const alt = pg.get(g.id) === g ? og.get(g.id) : pg.get(g.id)
    return alt && !alt.deleted && alt.skip !== undefined ? { ...g, skip: alt.skip } : g
  })
  // Ảnh chart (0.1.7): nhóm thắng đến từ bản cũ chưa biết `chart` thì giữ công tắc của bên kia.
  const alt = new Map([...primary.groups, ...other.groups].filter((g) => !g.deleted && g.chart !== undefined).map((g) => [g.id, g.chart as boolean]))
  const groups1 = groups0.map((g) => (g.deleted || g.chart !== undefined || !alt.has(g.id) ? g : { ...g, chart: alt.get(g.id) as boolean }))
  // Kiểu ảnh chart (0.1.8): nhóm thắng đến từ bản cũ chưa biết `chart_style` thì giữ kiểu của bên kia.
  const altStyle = new Map([...primary.groups, ...other.groups].filter((g) => !g.deleted && g.chart_style !== undefined).map((g) => [g.id, g.chart_style as ChartStyle]))
  const groups2 = groups1.map((g) => (g.deleted || g.chart_style !== undefined || !altStyle.has(g.id) ? g : { ...g, chart_style: altStyle.get(g.id) as ChartStyle }))
  // Tùy chọn gửi (0.2.2): nhóm thắng đến từ bản cũ chưa biết thì giữ phần của bên kia.
  const altSend = new Map([...primary.groups, ...other.groups].filter((g) => !g.deleted && sanitizeSendOpts(g) !== undefined).map((g) => [g.id, sanitizeSendOpts(g) as SendOpts]))
  const groups = groups2.map((g) => (g.deleted || sanitizeSendOpts(g) !== undefined || !altSend.has(g.id) ? g : { ...g, ...sendOptsFields(mergeSendOpts(undefined, altSend.get(g.id))) }))
  return normalizeZlPart({ bots: pick(primary.bots, other.bots), groups }, now)
}

export const zlPartSize = (p: ZlPart | undefined): number => (p ? p.bots.length + p.groups.length : 0)

/** Các nhóm Zalo sẽ nhận tín hiệu: đang bật, chưa xóa, đã gán một bot còn sống. */
export function zlRoutesOf(part: ZlPart | undefined): ZlRoute[] {
  if (!part) return []
  const bots = new Map(part.bots.filter((b) => !b.deleted).map((b) => [b.id, b]))
  const out: ZlRoute[] = []
  for (const g of part.groups) {
    if (g.deleted || !g.enabled || g.bot === null) continue
    const b = bots.get(g.bot)
    if (!b) continue
    out.push({
      group: { id: g.id, name: g.name, chat_id: g.chat_id, quote_prev: g.quote_prev, card: g.card, need_entry: g.need_entry !== false, ...(g.tpl ? { tpl: g.tpl } : {}), syms: zlSymsOf(g), follow: zlFollowOf(g), ...(g.skip && g.skip.length > 0 ? { skip: g.skip } : {}), ...(g.chart === true ? { chart: true } : {}), ...(g.chart_style ? { chart_style: g.chart_style } : {}), ...(sanitizeSendOpts(g) ? { send_opts: sanitizeSendOpts(g) as SendOpts } : {}) },
      bot: { id: b.id, name: b.name, token: b.token },
    })
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Định dạng tin: HTML của bộ dựng tin Telegram → chữ thường + text_styles của Zalo

export type ZlStyle = { start: number; len: number; st: string[] }
export type ZlText = { text: string; styles: ZlStyle[] }

const ZL_STYLE: Record<string, string> = { b: 'b', strong: 'b', i: 'i', em: 'i', u: 'u', ins: 'u', s: 's', strike: 's', del: 's' }

const decodeEntities = (s: string): string =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, h: string) => String.fromCodePoint(Math.min(Number.parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d{1,7});/g, (_, d: string) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
    .replace(/&amp;/g, '&')

/**
 * Đổi HTML kiểu Telegram (đã làm sạch: b/i/u/s/code/pre/tg-spoiler/blockquote/a) thành chữ thường + text_styles của Zalo.
 * Đậm/nghiêng/gạch chân/gạch ngang giữ nguyên; code/pre/spoiler thành chữ thường; blockquote thành dòng mở đầu "│ "; <a href> → "chữ (link)".
 * Offset tính theo UTF-16 (đúng như Zalo yêu cầu). Cắt ≤ `max` ký tự (không cắt đôi cặp surrogate), style bị cắt theo.
 */
export function tgHtmlToZalo(htmlIn: string, max = ZL_TEXT_MAX): ZlText {
  const html = nfcText(htmlIn)
  let text = ''
  const open: { tag: string; start: number; href?: string }[] = []
  const styles: ZlStyle[] = []
  const re = /<(\/?)([a-z-]+)((?:\s+[a-z-]+="[^"]*")*)\s*>/gi
  let last = 0
  const inQuote = () => open.some((x) => x.tag === 'blockquote')
  const push = (s: string) => {
    if (s === '') return
    const t = decodeEntities(s)
    text += inQuote() ? t.replace(/\n/g, '\n│ ') : t
  }
  for (let m = re.exec(html); m; m = re.exec(html)) {
    push(html.slice(last, m.index))
    last = m.index + m[0].length
    const tag = (m[2] as string).toLowerCase()
    if (m[1] === '/') {
      for (let i = open.length - 1; i >= 0; i--) {
        if (open[i]?.tag !== tag) continue
        const o = open.splice(i, 1)[0] as { tag: string; start: number; href?: string }
        const st = ZL_STYLE[tag]
        if (st && text.length > o.start) styles.push({ start: o.start, len: text.length - o.start, st: [st] })
        if (tag === 'a' && o.href && !text.slice(o.start).includes(o.href)) text += ` (${o.href})`
        break
      }
    } else {
      const href = /\shref="([^"]*)"/i.exec(m[3] ?? '')?.[1]
      if (tag === 'blockquote' && (text === '' || text.endsWith('\n'))) text += '│ '
      open.push({ tag, start: text.length, ...(href ? { href: decodeEntities(href) } : {}) })
    }
  }
  push(html.slice(last))
  // Bỏ khoảng trắng đầu/cuối, dời offset style theo.
  const lead = text.length - text.trimStart().length
  text = text.trim()
  if (text.length > max) {
    let cut = max - 1
    const c = text.charCodeAt(cut - 1)
    if (c >= 0xd800 && c <= 0xdbff) cut--
    text = `${text.slice(0, cut)}…`
  }
  const lim = text.length
  const out = styles
    .map((s) => {
      const start = Math.max(0, s.start - lead)
      const end = Math.min(lim, s.start - lead + s.len)
      return { start, len: end - start, st: s.st }
    })
    .filter((s) => s.len > 0)
    .sort((a, b) => a.start - b.start)
  return { text, styles: out }
}

/** Dòng trích tin Entry đặt đầu tin cập nhật (thay cho reply). vd "↪ BUY XAUUSD · M15 · Entry 4088.700". */
export function zlQuoteLine(p: { side: string | null; symbol: string; tf: string; entry: number | null }, rawEntry?: string): string {
  const side = p.side ? `${p.side.toUpperCase()} ` : ''
  const entry = rawEntry ?? (p.entry === null ? null : String(p.entry))
  return `↪ ${side}${p.symbol} · ${p.tf}${entry ? ` · Entry ${entry}` : ''}`
}

/** Ghép dòng trích vào đầu tin (in nghiêng), dời offset style. */
export function withQuote(t: ZlText, quote: string, max = ZL_TEXT_MAX): ZlText {
  const head = `${quote}\n`
  if (head.length + t.text.length > max) return t
  return { text: head + t.text, styles: [{ start: 0, len: quote.length, st: ['i'] }, ...t.styles.map((s) => ({ ...s, start: s.start + head.length }))] }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Gọi Zalo Bot API

export type ZlOk<T> = { ok: true; result: T }
export type ZlErr = { ok: false; code: number; description: string }

const scrubber = (token: string) => (s: string) => s.split(token).join('<token>').replace(/[\u0000-\u001f]/g, ' ').slice(0, 200)

async function readZl<T>(res: Response, scrub: (s: string) => string): Promise<ZlOk<T> | ZlErr> {
  let body: Record<string, unknown> | null = null
  try {
    const t = await res.text()
    const v: unknown = JSON.parse(t.slice(0, 256 * 1024))
    body = isObj(v) ? v : null
  } catch {
    body = null
  }
  if (res.ok && body && body.ok === true) return { ok: true, result: body.result as T }
  const code = typeof body?.error_code === 'number' ? body.error_code : res.status
  return { ok: false, code, description: scrub(typeof body?.description === 'string' ? body.description : typeof body?.message === 'string' ? body.message : `HTTP ${res.status}`) }
}

/** Gọi một hàm của Zalo Bot API (POST JSON). Lỗi mạng/timeout → code 0. Không ném lỗi, không để lộ token. */
export async function zlCall<T = unknown>(fetchFn: typeof fetch, token: string, method: string, params: Record<string, unknown> = {}, timeoutMs = ZL_TIMEOUT_MS): Promise<ZlOk<T> | ZlErr> {
  const scrub = scrubber(token)
  if (!ZL_TOKEN_RE.test(token)) return { ok: false, code: 401, description: 'bad_token_format' }
  let res: Response
  try {
    res = await fetchFn(`${ZL_API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (e) {
    const timeout = (e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError'
    return { ok: false, code: 0, description: timeout ? 'timeout' : scrub(String((e as Error)?.message ?? e)) }
  }
  return readZl<T>(res, scrub)
}

/** Kết quả một lần gửi (cùng kiểu với TgOutcome để đường đẩy chung xử lý). Zalo không có "migrate". */
export type ZlOutcome =
  | { kind: 'ok'; messageId: number; zaloId: string | null }
  | { kind: 'retry'; after: number; error: string }
  | { kind: 'fatal'; error: string }
  | { kind: 'unknown'; error: string }

/**
 * Lỗi gửi → cách xử lý. Zalo không công bố bảng mã lỗi; theo mô tả HTTP chung:
 * 429 (quá nhanh hoặc hết hạn mức tháng) và 5xx → thử lại sau; 401/403/404/422 (token sai, bot không còn trong nhóm, ID sai) → bỏ.
 */
function outcomeOf(r: ZlOk<{ message_id?: unknown; date?: unknown }> | ZlErr, nowMs: number): ZlOutcome {
  if (r.ok) {
    const d = Number(r.result?.date)
    const mid = typeof r.result?.message_id === 'string' || typeof r.result?.message_id === 'number' ? String(r.result.message_id).slice(0, 64) : null
    // Bảng giao chung lưu message_id dạng số: dùng `date` (ms) Zalo trả về làm mốc (Zalo không trả lời theo id nên chỉ cần khác 0).
    return { kind: 'ok', messageId: Number.isSafeInteger(d) && d > 0 ? d : nowMs, zaloId: mid }
  }
  if (r.code === 0) return { kind: 'unknown', error: `zl_${r.description === 'timeout' ? 'timeout' : 'network'}` }
  if (r.code === 429) return { kind: 'retry', after: 60, error: 'zl_429' }
  if (r.code >= 500) return { kind: 'retry', after: 10, error: `zl_${r.code}` }
  const desc = r.description.replace(/[^\p{L}\p{N} .,:_()'"-]/gu, '').slice(0, 100)
  return { kind: 'fatal', error: `zl_${r.code}${desc ? `: ${desc}` : ''}` }
}

/** Gửi một tin chữ (text_styles). */
export async function zlSendText(fetchFn: typeof fetch, token: string, chatId: string, t: ZlText, timeoutMs = ZL_TIMEOUT_MS): Promise<ZlOutcome> {
  if (!ZL_TOKEN_RE.test(token)) return { kind: 'fatal', error: 'bad_token_format' }
  if (!ZL_CHAT_RE.test(chatId)) return { kind: 'fatal', error: 'bad_chat_id' }
  if (t.text.trim() === '') return { kind: 'fatal', error: 'empty_text' }
  const r = await zlCall<{ message_id?: unknown; date?: unknown }>(fetchFn, token, 'sendMessage', { chat_id: chatId, text: t.text, ...(t.styles.length > 0 ? { text_styles: t.styles } : {}) }, timeoutMs)
  return outcomeOf(r, Date.now())
}

/** Gửi một ảnh PNG kèm chữ (sendPhoto multipart, trường `photo`). Tối đa 10MB; caption ≤ 2000 ký tự. */
export async function zlSendPhoto(fetchFn: typeof fetch, token: string, chatId: string, png: Uint8Array, caption: string, opts: { timeoutMs?: number; filename?: string } = {}): Promise<ZlOutcome> {
  if (!ZL_TOKEN_RE.test(token)) return { kind: 'fatal', error: 'bad_token_format' }
  if (!ZL_CHAT_RE.test(chatId)) return { kind: 'fatal', error: 'bad_chat_id' }
  if (png.byteLength > 10 * 1024 * 1024) return { kind: 'fatal', error: 'photo_too_large' }
  const scrub = scrubber(token)
  const form = new FormData()
  form.set('chat_id', chatId)
  const cap = caption.trim().slice(0, ZL_TEXT_MAX)
  if (cap) form.set('caption', cap)
  form.set('photo', new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }), opts.filename ?? 'ket-qua.png')
  let res: Response
  try {
    res = await fetchFn(`${ZL_API}/bot${token}/sendPhoto`, { method: 'POST', body: form, signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000) })
  } catch (e) {
    return { kind: 'unknown', error: (e as Error)?.name === 'TimeoutError' ? 'zl_timeout' : 'zl_network' }
  }
  return outcomeOf(await readZl<{ message_id?: unknown; date?: unknown }>(res, scrub), Date.now())
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Kiểm tra (không gửi tin) và Lấy ID nhóm

type ZlMe = { id?: unknown; account_name?: unknown; account_type?: unknown; can_join_groups?: unknown }

export function zlErrorText(e: ZlErr): { ok: boolean | null; text: string } {
  if (e.code === 0) return { ok: null, text: e.description === 'timeout' ? 'Zalo không trả lời trong 10 giây (mạng chậm hoặc bot-api.zaloplatforms.com bị chặn). Thử lại sau.' : `Không gọi được bot-api.zaloplatforms.com: ${e.description}` }
  if (e.code === 401 || e.code === 403 || e.description === 'bad_token_format') return { ok: false, text: 'Token sai hoặc đã bị đặt lại. Lấy token mới trong Zalo Bot Creator rồi nhập lại.' }
  if (e.code === 404) return { ok: false, text: 'Zalo không nhận token này (bot không tồn tại hoặc token sai).' }
  if (e.code === 429) return { ok: null, text: 'Zalo đang giới hạn (gửi quá nhanh hoặc bot đã hết hạn mức tin của tháng). Thử lại sau.' }
  if (e.code >= 500) return { ok: null, text: `Zalo đang lỗi (${e.code}). Thử lại sau.` }
  return { ok: false, text: `Zalo báo lỗi ${e.code}: ${e.description}` }
}

const finish = (now: number, items: ZlCheckItem[], extra: Partial<ZlCheck>, okSummary: string, need: string): ZlCheck => {
  const bad = items.find((i) => i.ok === false)
  const unknown = items.find((i) => i.ok === null)
  const ok = !bad && items.some((i) => i.key === need && i.ok === true)
  const level: ZlCheck['level'] = bad ? 'bad' : !ok || unknown ? 'warn' : 'ok'
  const summary = bad ? bad.text : !ok ? (unknown?.text ?? 'Chưa kiểm tra được, thử lại sau.') : unknown ? `${okSummary} Lưu ý: ${unknown.text}` : okSummary
  return { at: now, ok, level, summary, items, ...extra }
}

/** Nút "Kiểm tra" của bot: getMe. Không gửi tin. */
export async function checkZlBot(fetchFn: typeof fetch, token: string, now: number): Promise<ZlCheck> {
  const items: ZlCheckItem[] = []
  const me = await zlCall<ZlMe>(fetchFn, token, 'getMe')
  if (!me.ok) {
    items.push({ key: 'token', ...zlErrorText(me) })
    return finish(now, items, {}, '', 'token')
  }
  const u = me.result ?? {}
  const name = typeof u.account_name === 'string' ? u.account_name.slice(0, 80) : null
  const id = typeof u.id === 'string' || typeof u.id === 'number' ? String(u.id).slice(0, 64) : ''
  const join = u.can_join_groups === true ? true : u.can_join_groups === false ? false : null
  items.push({ key: 'token', ok: true, text: `Token đúng: ${name ?? `bot ${id}`}` })
  if (join === false) items.push({ key: 'join', ok: false, text: 'Bot chưa được phép vào nhóm (can_join_groups = false). Mở Zalo Bot Creator → bot → bật cho phép thêm vào nhóm.' })
  else if (join === null) items.push({ key: 'join', ok: null, text: 'Zalo không cho biết bot có được vào nhóm không.' })
  else items.push({ key: 'join', ok: true, text: 'Bot được phép thêm vào nhóm.' })
  return finish(now, items, { bot: { id, name, can_join_groups: join } }, `Bot ${name ?? id} hoạt động, gửi được vào nhóm.`, 'token')
}

/**
 * Nút "Kiểm tra" của nhóm: KHÔNG gửi tin. Zalo không có getChat/getChatMember nên chỉ kiểm được: bot gán + token đúng (getMe),
 * bot được vào nhóm, ID đúng dạng, và ID này đã từng thấy qua "Lấy ID nhóm" chưa (`seenAt`). Muốn chắc chắn bot còn trong nhóm: bấm "Gửi thử".
 */
export async function checkZlGroup(fetchFn: typeof fetch, token: string | null, chatId: string, seenAt: number | null, now: number): Promise<ZlCheck> {
  const items: ZlCheckItem[] = []
  if (!ZL_CHAT_RE.test(chatId)) items.push({ key: 'chat', ok: false, text: 'ID nhóm không đúng dạng (chữ và số, 6–64 ký tự). Dùng nút "Lấy ID nhóm".' })
  else items.push({ key: 'chat', ok: true, text: `ID nhóm đúng dạng: ${chatId}` })
  if (!token) {
    items.push({ key: 'token', ok: false, text: 'Nhóm chưa gán bot Zalo.' })
    return finish(now, items, {}, '', 'token')
  }
  const b = await checkZlBot(fetchFn, token, now)
  items.push(...b.items)
  if (seenAt) items.push({ key: 'seen', ok: true, text: 'Bot đã thấy nhóm này qua "Lấy ID nhóm".' })
  else items.push({ key: 'seen', ok: null, text: 'Chưa thấy nhóm này qua "Lấy ID nhóm": nếu ID gõ tay, kiểm lại bằng "Gửi thử".' })
  items.push({ key: 'member', ok: null, text: 'Zalo không cho kiểm tra bot còn trong nhóm khi không gửi tin. Bấm "Gửi thử" để chắc chắn (tính vào hạn mức tin của bot).' })
  return finish(now, items, b.bot ? { bot: b.bot } : {}, 'Bot và ID nhóm hợp lệ.', 'token')
}

export type ZlSeenChat = { chat_id: string; chat_type: string; from_name: string | null; text: string | null; at: number }

/**
 * Nút "Lấy ID nhóm": getUpdates ngắn (long polling `timeout` giây), lấy các chat bot vừa nhận tin. Không gửi tin.
 * Lưu ý của Zalo: getUpdates không chạy khi bot đang đặt webhook; trong nhóm bot chỉ nhận tin có @nhắc tên bot.
 * Kết quả có thể là một update hoặc một mảng (tài liệu chỉ ví dụ một update): đọc được cả hai.
 */
export async function discoverZlChats(fetchFn: typeof fetch, token: string, opts: { timeoutSec?: number; rounds?: number } = {}): Promise<{ ok: true; chats: ZlSeenChat[] } | { ok: false; error: string; webhook?: boolean }> {
  const seen = new Map<string, ZlSeenChat>()
  const rounds = Math.min(Math.max(opts.rounds ?? 3, 1), 10)
  const t = Math.min(Math.max(opts.timeoutSec ?? 2, 1), 10)
  for (let i = 0; i < rounds; i++) {
    const r = await zlCall<unknown>(fetchFn, token, 'getUpdates', { timeout: t }, (t + 8) * 1000)
    if (!r.ok) {
      if (seen.size > 0) break
      const d = r.description.toLowerCase()
      if (d.includes('webhook') || r.code === 409) return { ok: false, webhook: true, error: 'Bot đang đặt webhook nên Zalo không cho lấy tin bằng getUpdates. Xóa webhook của bot (deleteWebhook) hoặc nhập ID nhóm tay.' }
      // Hết thời gian chờ mà không có tin: Zalo có thể trả lỗi thay vì kết quả rỗng.
      if (r.code === 408 || d.includes('timeout') || d.includes('no update')) break
      return { ok: false, error: zlErrorText(r).text }
    }
    const list = Array.isArray(r.result) ? r.result : r.result ? [r.result] : []
    if (list.length === 0) break
    for (const u of list.slice(0, 100)) {
      const m = isObj(u) && isObj(u.message) ? u.message : null
      const chat = m && isObj(m.chat) ? m.chat : null
      const id = chat ? normalizeZlChatId(chat.id) : null
      if (!m || !chat || !id) continue
      const from = isObj(m.from) ? m.from : {}
      const at = Number(m.date)
      seen.set(id, {
        chat_id: id,
        chat_type: typeof chat.chat_type === 'string' ? chat.chat_type.slice(0, 20).toUpperCase() : 'UNKNOWN',
        from_name: typeof from.display_name === 'string' ? from.display_name.slice(0, 60) : null,
        text: typeof m.text === 'string' ? m.text.slice(0, 80) : null,
        at: Number.isFinite(at) && at > 0 ? Math.floor(at > 1e12 ? at / 1000 : at) : 0,
      })
    }
  }
  // Nhóm lên trước, rồi theo thời gian mới nhất.
  const chats = [...seen.values()].sort((a, b) => Number(b.chat_type === 'GROUP') - Number(a.chat_type === 'GROUP') || b.at - a.at)
  return { ok: true, chats }
}

/** Lỗi gửi (ZlOutcome.error) → câu cho người dùng (nút Gửi thử, nhật ký). */
export function zlSendErrorText(e: string): string {
  if (/zl_(401|403)/.test(e) || e === 'bad_token_format') return 'Token sai hoặc đã bị đặt lại.'
  if (/zl_(404|422)/.test(e) || e === 'bad_chat_id') return 'Zalo không cho gửi vào ID này: bot chưa ở trong nhóm, đã bị xóa khỏi nhóm, hoặc ID sai.'
  if (/zl_429/.test(e)) return 'Zalo đang giới hạn: gửi quá nhanh hoặc bot đã hết hạn mức tin của tháng.'
  if (/timeout|network/.test(e)) return 'Không biết Zalo đã nhận tin chưa (mạng chậm/rớt). Xem trong nhóm rồi thử lại nếu cần.'
  return `Không gửi được (${e}). Thử lại sau.`
}

/** Tin của nút "Gửi thử". */
export function zlTestMessage(groupName: string, brand: string, now: number, tzMin = 420): ZlText {
  const d = new Date((now + tzMin * 60) * 1000)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  const head = `✅ ${brand || 'OCEAN VIP'}: tin thử`
  const text = `${head}\nBot đã gửi được vào nhóm "${groupName}" lúc ${hh}:${mm}. Tín hiệu sẽ vào nhóm này.`
  return { text, styles: [{ start: 0, len: head.length, st: ['b'] }] }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Sửa cấu hình (hàm thuần, dùng chung cho bản cài và Worker): đọc phần Zalo → sửa → ghi lại.

export type ZlEdit = { ok: true; part: ZlPart; id: string; changed: boolean; unassigned?: number } | { ok: false; status: number; error: string }

const stampOf = (now: number, prev: number | undefined): number => Math.max(now, (prev ?? 0) + 1)
const flagOf = (v: unknown): boolean | null => (v === true || v === 1 ? true : v === false || v === 0 ? false : null)
const liveBot = (p: ZlPart, id: unknown): ZlBotDoc | undefined => (typeof id === 'string' ? p.bots.find((b) => b.id === id && !b.deleted) : undefined)
const liveGroup = (p: ZlPart, id: string): ZlGroupDoc | undefined => p.groups.find((g) => g.id === id && !g.deleted)

const TOKEN_HELP = 'Token Zalo không đúng dạng. Token nằm trong tin nhắn Zalo Bot Manager gửi sau khi tạo bot, dạng 1234567890:abcXYZ… (số, dấu hai chấm, chuỗi ký tự).'
const CHAT_HELP = 'ID nhóm Zalo không đúng (chữ và số, 6–64 ký tự). Bấm "Lấy ID nhóm" để lấy đúng ID.'

function tokenTaken(p: ZlPart, token: string, except: string | null): string | null {
  const ex = p.bots.find((b) => !b.deleted && b.token === token && b.id !== except)
  return ex ? `Token này đã được lưu với tên "${ex.name}".` : null
}
function chatTaken(p: ZlPart, chatId: string, except: string | null): string | null {
  const ex = p.groups.find((g) => !g.deleted && g.chat_id === chatId && g.id !== except)
  if (!ex) return null
  const b = ex.bot ? liveBot(p, ex.bot) : undefined
  return `ID nhóm ${chatId} đã có trong danh sách ("${ex.name}"${b ? `, bot "${b.name}"` : ''}). Mỗi nhóm chỉ gắn một bot: sửa dòng đó thay vì thêm mới.`
}

export function zlCreateBot(p: ZlPart, b: Record<string, unknown>, now: number, id = newZlId('zb')): ZlEdit {
  const name = cleanTgName(b.name)
  const token = cleanZlToken(b.token)
  if (!name) return { ok: false, status: 400, error: 'Nhập tên để nhận ra bot (ví dụ: Bot tín hiệu VIP).' }
  if (!token) return { ok: false, status: 400, error: TOKEN_HELP }
  if (p.bots.filter((x) => !x.deleted).length >= MAX_ZL_BOTS) return { ok: false, status: 400, error: `Tối đa ${MAX_ZL_BOTS} bot Zalo.` }
  const taken = tokenTaken(p, token, null)
  if (taken) return { ok: false, status: 409, error: taken }
  return { ok: true, id, changed: true, part: { ...p, bots: [...p.bots, { id, name, token, updated: stampOf(now, undefined) }] } }
}

export function zlUpdateBot(p: ZlPart, id: string, b: Record<string, unknown>, now: number): ZlEdit {
  const ex = liveBot(p, id)
  if (!ex) return { ok: false, status: 404, error: 'Không có bot Zalo này (có thể vừa bị xóa ở nơi khác).' }
  const name = 'name' in b ? cleanTgName(b.name) : ex.name
  if (!name) return { ok: false, status: 400, error: 'Tên bot không được để trống.' }
  let token = ex.token
  if (typeof b.token === 'string' && b.token.trim() !== '') {
    const t = cleanZlToken(b.token)
    if (!t) return { ok: false, status: 400, error: `${TOKEN_HELP} Để trống nếu không đổi token.` }
    const taken = tokenTaken(p, t, id)
    if (taken) return { ok: false, status: 409, error: taken }
    token = t
  }
  if (name === ex.name && token === ex.token) return { ok: true, id, changed: false, part: p }
  return { ok: true, id, changed: true, part: { ...p, bots: p.bots.map((x) => (x.id === id ? { id, name, token, updated: stampOf(now, ex.updated) } : x)) } }
}

export function zlDeleteBot(p: ZlPart, id: string, now: number): ZlEdit {
  const ex = liveBot(p, id)
  if (!ex) return { ok: false, status: 404, error: 'Không có bot Zalo này.' }
  let n = 0
  const groups = p.groups.map((g) => {
    if (g.deleted || g.bot !== id) return g
    n++
    return { ...g, bot: null, updated: stampOf(now, g.updated) }
  })
  return { ok: true, id, changed: true, unassigned: n, part: { bots: p.bots.map((x) => (x.id === id ? tombBot(id, stampOf(now, ex.updated)) : x)), groups } }
}

/** Đọc các trường của nhóm từ body (tạo mới: `ex` vắng). */
function groupFields(p: ZlPart, b: Record<string, unknown>, ex: ZlGroupDoc | undefined): { ok: true; g: Omit<ZlGroupDoc, 'id' | 'updated'> } | { ok: false; status: number; error: string } {
  const name = 'name' in b || !ex ? cleanTgName(b.name) : ex.name
  if (!name) return { ok: false, status: 400, error: ex ? 'Tên nhóm không được để trống.' : 'Nhập tên để nhận ra nhóm (ví dụ: Nhóm VIP XAUUSD).' }
  const chatId = 'chat_id' in b || !ex ? normalizeZlChatId(b.chat_id) : ex.chat_id
  if (!chatId) return { ok: false, status: 400, error: CHAT_HELP }
  let bot = ex?.bot ?? null
  if ('bot' in b) {
    if (b.bot === null || b.bot === '' || b.bot === undefined) bot = null
    else if (!liveBot(p, b.bot)) return { ok: false, status: 400, error: 'Bot Zalo được chọn không còn tồn tại. Tải lại trang.' }
    else bot = b.bot as string
  }
  const en = 'enabled' in b ? flagOf(b.enabled) : (ex?.enabled ?? true)
  const qp = 'quote_prev' in b ? flagOf(b.quote_prev) : (ex?.quote_prev ?? true)
  const cd = 'card' in b ? flagOf(b.card) : (ex?.card ?? true)
  const ne = 'need_entry' in b ? flagOf(b.need_entry) : ex ? ex.need_entry !== false : true
  if (en === null || qp === null || cd === null || ne === null) return { ok: false, status: 400, error: 'Công tắc phải là bật/tắt.' }
  // Ảnh chart vị thế kèm tin Entry (chart-capture), mặc định tắt.
  const chv = 'chart' in b ? flagOf(b.chart) : (ex?.chart ?? false)
  if (chv === null) return { ok: false, status: 400, error: 'Công tắc phải là bật/tắt.' }
  const tp = 'tpl' in b ? applyTemplateEdit(ex?.tpl ?? {}, b.tpl) : { ok: true as const, value: ex ? ex.tpl : ({} as TgTemplates) }
  if (!tp.ok) return { ok: false, status: 400, error: tp.error }
  let syms = ex?.syms
  if ('syms' in b) {
    const sr = parseTgSymsInput(b.syms)
    if (!sr.ok) return { ok: false, status: 400, error: sr.error }
    syms = sr.value ?? undefined
  }
  let follow = ex?.follow
  if ('follow' in b) {
    const fr = parseFollowInput(b.follow)
    if (!fr.ok) return { ok: false, status: 400, error: fr.error }
    follow = fr.value ?? undefined
  }
  let skip = ex?.skip
  if ('skip' in b) {
    const kr = parseSkipInput(b.skip)
    if (!kr.ok) return { ok: false, status: 400, error: kr.error }
    skip = kr.value
  }
  // Kiểu ảnh chart (chart-style, 0.1.8): gộp phần gửi lên vào kiểu đang có; null = về mặc định.
  let chartStyle = ex?.chart_style
  if ('chart_style' in b) {
    const cr = parseChartStyleInput(b.chart_style, ex?.chart_style)
    if (!cr.ok) return { ok: false, status: 400, error: cr.error }
    chartStyle = cr.value
  }
  // Tùy chọn gửi (0.2.2): kiểu gửi ảnh chart; Zalo không bật được tự thả emoji.
  const so = parseSendOptsInput(b, ex ? sanitizeSendOpts(ex) : undefined, 'zl')
  if (!so.ok) return { ok: false, status: 400, error: so.error }
  return {
    ok: true,
    g: { name, chat_id: chatId, bot, enabled: en, quote_prev: qp, card: cd, ...(ne ? {} : { need_entry: false as const }), ...(tp.value !== undefined ? { tpl: tp.value } : {}), ...(syms !== undefined ? { syms } : {}), ...(follow !== undefined ? { follow } : {}), ...(skip !== undefined ? { skip } : {}), chart: chv, ...(chartStyle !== undefined ? { chart_style: chartStyle } : {}), ...sendOptsFields(so.value) },
  }
}

export function zlCreateGroup(p: ZlPart, b: Record<string, unknown>, now: number, id = newZlId('zg')): ZlEdit {
  if (p.groups.filter((x) => !x.deleted).length >= MAX_ZL_GROUPS) return { ok: false, status: 400, error: `Tối đa ${MAX_ZL_GROUPS} nhóm Zalo.` }
  const f = groupFields(p, b, undefined)
  if (!f.ok) return f
  const taken = chatTaken(p, f.g.chat_id, null)
  if (taken) return { ok: false, status: 409, error: taken }
  return { ok: true, id, changed: true, part: { ...p, groups: [...p.groups, { id, ...f.g, updated: stampOf(now, undefined) }] } }
}

const sameGroup = (a: Omit<ZlGroupDoc, 'id' | 'updated'>, b: ZlGroupDoc): boolean =>
  a.name === b.name &&
  a.chat_id === b.chat_id &&
  a.bot === b.bot &&
  a.enabled === b.enabled &&
  a.quote_prev === b.quote_prev &&
  a.card === b.card &&
  (a.need_entry === false) === (b.need_entry === false) &&
  (a.tpl === undefined ? b.tpl === undefined : b.tpl !== undefined && sameTemplates(a.tpl, b.tpl)) &&
  sameTgSyms(a.syms, b.syms) &&
  a.follow === b.follow &&
  (a.skip === undefined) === (b.skip === undefined) &&
  sameSkip(a.skip, b.skip) &&
  (a.chart === true) === (b.chart === true) &&
  (a.chart_style === undefined) === (b.chart_style === undefined) &&
  sameChartStyle(a.chart_style, b.chart_style) &&
  (sanitizeSendOpts(a) === undefined) === (sanitizeSendOpts(b) === undefined) &&
  sameSendOpts(sanitizeSendOpts(a), sanitizeSendOpts(b))

export function zlUpdateGroup(p: ZlPart, id: string, b: Record<string, unknown>, now: number): ZlEdit {
  const ex = liveGroup(p, id)
  if (!ex) return { ok: false, status: 404, error: 'Không có nhóm Zalo này (có thể vừa bị xóa ở nơi khác).' }
  const f = groupFields(p, b, ex)
  if (!f.ok) return f
  if (f.g.chat_id !== ex.chat_id) {
    const taken = chatTaken(p, f.g.chat_id, id)
    if (taken) return { ok: false, status: 409, error: taken }
  }
  if (sameGroup(f.g, ex)) return { ok: true, id, changed: false, part: p }
  return { ok: true, id, changed: true, part: { ...p, groups: p.groups.map((x) => (x.id === id ? { id, ...f.g, updated: stampOf(now, ex.updated) } : x)) } }
}

export function zlDeleteGroup(p: ZlPart, id: string, now: number): ZlEdit {
  const ex = liveGroup(p, id)
  if (!ex) return { ok: false, status: 404, error: 'Không có nhóm Zalo này.' }
  return { ok: true, id, changed: true, part: { ...p, groups: p.groups.map((x) => (x.id === id ? tombGroup(id, stampOf(now, ex.updated)) : x)) } }
}
