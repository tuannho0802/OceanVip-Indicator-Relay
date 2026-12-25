import { type Parsed, cleanBody, fmtRR, parseAlert, riskReward } from './parse'
import { TG_LATE_NOTE_SEC, buildMessage, escapeHtml } from './telegram-push'
import { MSG_PRESETS } from './msg-presets'

/**
 * Mẫu tin Telegram riêng cho từng nhóm, theo loại thông báo của indicator (docs/TELEGRAM-TEMPLATES.md).
 * Dùng chung cho Server (VPS) và Worker: chỉ dùng API có ở cả hai (String.normalize, Intl, không import node:*).
 *
 *  - Loại thông báo nhận ra bằng TỪ KHÓA (tùy chỉnh được, một bộ cho mỗi VPS): Entry, Bảo vệ 30%, TP1, TP2, TP3, Stop Loss.
 *  - Mỗi nhóm có tối đa 6 mẫu (một mẫu mỗi loại). Loại chưa có mẫu, hoặc tin không khớp từ khóa nào → định dạng mặc định như trước (buildMessage).
 *  - Mẫu viết bằng HTML của Telegram (chỉ các thẻ định dạng đơn giản; giao diện soạn bằng khối, docs/MSG-EDITOR.md), chỗ trống {symbol}, {entry}... được thay bằng giá trị đã thoát &, <, >.
 *  - Mọi chữ (mẫu, từ khóa, giá trị) được chuẩn hóa về Unicode NFC: chữ Việt gõ trên Windows (dấu tách rời, NFD) vẫn hiện đúng trên Telegram.
 */

export const TG_KINDS = ['entry', 'protect', 'tp1', 'tp2', 'tp3', 'sl'] as const
export type TgKind = (typeof TG_KINDS)[number]

/** Thứ tự ưu tiên khi một tin khớp từ khóa của nhiều loại: tin đóng/giai đoạn sau thắng (chúng hay nhắc lại nhãn của giai đoạn trước). */
export const TG_KIND_PRIORITY: readonly TgKind[] = ['sl', 'tp3', 'tp2', 'tp1', 'protect', 'entry']

export const TG_KIND_LABEL: Record<TgKind, string> = {
  entry: 'Vào lệnh (Entry)',
  protect: 'Bảo vệ 30% (gần TP1)',
  tp1: 'Chạm TP1',
  tp2: 'Chạm TP2',
  tp3: 'Chạm TP3',
  sl: 'Chạm Stop Loss',
}

/** Từ khóa mặc định (so khớp không phân biệt hoa thường, có dấu hay không dấu, bỏ qua các trường giá `Entry: …`, `SL: …`, `TP1 40%: …`). */
export const DEFAULT_TG_KEYWORDS: Record<TgKind, string[]> = {
  entry: ['BUY ENTRY', 'SELL ENTRY', 'Vào lệnh'],
  // Mẫu thật (ảnh nhóm 23/12/2026): "SELL | TP 30% PROTECTED | XAUUSD | M3 | Entry: … | SL: …".
  protect: ['TP 30% PROTECTED', '30% PROTECTED', 'PROTECTED', 'Bảo vệ 30'],
  // Mẫu thật: "SELL | TP1 40% | XAUUSD | M3 | Entry: …". TP2/TP3 suy theo nhãn của tin vào lệnh (TP2 80%, TP3 100%).
  tp1: ['TP1 40%', 'TP1 HIT', 'HIT TP1', 'Chạm TP1'],
  tp2: ['TP2 80%', 'TP2 HIT', 'HIT TP2', 'Chạm TP2'],
  tp3: ['TP3 100%', 'TP3 HIT', 'HIT TP3', 'Chạm TP3'],
  sl: ['SL HIT', 'HIT SL', 'STOP LOSS', 'STOPLOSS', 'Chạm SL', 'Cắt lỗ'],
}

/** Giờ mặc định của {time}/{date}: UTC+7 (Việt Nam). Tính bằng phút. */
export const DEFAULT_TG_TZ_MIN = 420
export const TG_TEMPLATE_MAX = 1500
export const TG_KEYWORD_MAX = 60
export const TG_KEYWORDS_PER_KIND = 12
/** Giới hạn của Telegram cho một tin: 4096 ký tự sau khi bỏ thẻ định dạng. Giữ dư một chút cho dòng "gửi trễ". */
export const TG_TEXT_MAX = 4096
const RENDER_MAX = 4000

/**
 * Tên thương hiệu ở dòng cuối tin (chữ nghiêng) và giá trị của chỗ trống {indicator} (bản 0.1.6).
 * Trước đây dòng này là nguyên tên indicator gửi trong alert ("OCEAN VIP by Duong"): tên đó do indicator trên TradingView đặt,
 * hệ thống chỉ chép lại. Nay thay bằng tên tùy chỉnh (mặc định "OCEAN VIP"); để trống = không ghi dòng này.
 */
export const DEFAULT_TG_BRAND = 'OCEAN VIP'
export const TG_BRAND_MAX = 40

/** Cấu hình nhận diện của một phạm vi (VPS): từ khóa từng loại + múi giờ cho {time} + tên cuối tin. `updated` để gộp hai bản (bản mới hơn thắng). */
export type TgFormat = { updated: number; keywords: Record<TgKind, string[]>; tz: number; brand: string }

/** Tên indicator bỏ phần " by <tác giả>" ("OCEAN VIP by Duong" → "OCEAN VIP"). */
export function stripAuthor(indicator: string): string {
  return nfcText(indicator).replace(/\s+by\s+.*$/i, '').trim()
}

/** Dòng ký tên cuối tin: tên thương hiệu đã cài (rỗng = không ghi); chưa có cấu hình = tên indicator bỏ " by …". */
export function tgSignature(brand: string | undefined, indicator: string): string {
  return [...(brand === undefined ? stripAuthor(indicator) : nfcText(brand).replace(/\s+/g, ' ').trim())].slice(0, 80).join('')
}

/** Làm sạch tên thương hiệu người dùng gõ: NFC, một dòng, tối đa 40 ký tự. */
export function cleanBrand(v: unknown): string | null {
  if (typeof v !== 'string') return null
  return [...nfcText(v).replace(/\s+/g, ' ').trim()].slice(0, TG_BRAND_MAX).join('')
}
/** Mẫu riêng của một nhóm: chỉ các loại đã sửa (loại vắng = định dạng mặc định). */
export type TgTemplates = Partial<Record<TgKind, string>>

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// ---------------------------------------------------------------------------------------------------------------------------------
// Chữ Việt: NFC, gập dấu

/** Chuẩn NFC + bỏ ký tự điều khiển (giữ xuống dòng), đổi \r\n thành \n. Chữ Việt dạng dấu tách rời (NFD) thành dạng dựng sẵn. */
export function nfcText(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .normalize('NFC')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b\ufeff]/g, '')
}

/** Dạng dùng để so khớp: bỏ dấu (cả đ/Đ), viết hoa, gộp khoảng trắng. "Chạm  tp1" → "CHAM TP1". */
export function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[đĐ]/g, 'D')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Phần chữ của alert dùng để dò từ khóa: bỏ tên indicator (trường đầu) và các trường giá `Nhãn: số`
 * (để "Entry: 4118" của tin cập nhật không khớp từ khóa Entry, "TP1 40%: 4099" của tin vào lệnh không khớp TP1).
 */
export function matchText(raw: string): string {
  const fields = nfcText(cleanBody(raw))
    .split('|')
    .map((x) => x.trim())
    .filter((x) => x !== '')
  const body = fields.length >= 2 ? fields.slice(1) : fields
  return foldText(body.filter((f) => !/^[\p{L}\p{N} %._-]{1,24}:\s*-?\d+(?:[.,]\d+)?$/u.test(f)).join(' | '))
}

const WORD = /[A-Z0-9]/
/** `kw` (đã gập) có nằm trong `text` (đã gập) không, không dính chữ/số hai bên ("TP1" không khớp "TP10"). */
function hasKeyword(text: string, kw: string): boolean {
  if (kw === '') return false
  let i = text.indexOf(kw)
  while (i >= 0) {
    const before = i > 0 ? (text[i - 1] as string) : ''
    const after = text[i + kw.length] ?? ''
    const okL = !WORD.test(kw[0] as string) || !WORD.test(before)
    const okR = !WORD.test(kw[kw.length - 1] as string) || !WORD.test(after)
    if (okL && okR) return true
    i = text.indexOf(kw, i + 1)
  }
  return false
}

/** Các loại mà alert khớp từ khóa (theo thứ tự ưu tiên). */
export function matchKinds(raw: string, keywords: Record<TgKind, string[]>): TgKind[] {
  const text = matchText(raw)
  return TG_KIND_PRIORITY.filter((k) => (keywords[k] ?? []).some((w) => hasKeyword(text, foldText(w))))
}

/** Loại thông báo của alert (null = không khớp từ khóa nào → định dạng mặc định). */
export function detectKind(raw: string, keywords: Record<TgKind, string[]> = DEFAULT_TG_KEYWORDS): TgKind | null {
  return matchKinds(raw, keywords)[0] ?? null
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Đọc / kiểm tra cấu hình

/** Danh sách từ khóa của một loại: NFC, bỏ trùng (theo dạng gập), bỏ rỗng, tối đa 12 từ × 60 ký tự. Nhận mảng hoặc chuỗi ngăn bằng dấu phẩy/xuống dòng. */
export function cleanKeywordList(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\n;]/) : []
  const out: string[] = []
  const seen = new Set<string>()
  for (const x of arr) {
    if (typeof x !== 'string') continue
    const t = nfcText(x).replace(/\s+/g, ' ').trim().slice(0, TG_KEYWORD_MAX)
    const f = foldText(t)
    if (f === '' || seen.has(f)) continue
    seen.add(f)
    out.push(t)
    if (out.length >= TG_KEYWORDS_PER_KIND) break
  }
  return out
}

export const defaultTgFormat = (updated = 0): TgFormat => ({
  updated,
  keywords: Object.fromEntries(TG_KINDS.map((k) => [k, [...DEFAULT_TG_KEYWORDS[k]]])) as Record<TgKind, string[]>,
  tz: DEFAULT_TG_TZ_MIN,
  brand: DEFAULT_TG_BRAND,
})

const tzOk = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= -720 && v <= 840

/** Đọc TgFormat từ dữ liệu lạ (mạng/DB). Hỏng/vắng → undefined (bên dùng hiểu là "mặc định"). Loại thiếu → từ khóa mặc định. */
export function sanitizeTgFormat(v: unknown): TgFormat | undefined {
  if (!isObj(v)) return undefined
  const updated = typeof v.updated === 'number' && Number.isInteger(v.updated) && v.updated >= 0 && v.updated <= 4_102_444_800 ? v.updated : null
  if (updated === null) return undefined
  const kw = isObj(v.keywords) ? v.keywords : {}
  const keywords = Object.fromEntries(TG_KINDS.map((k) => [k, k in kw ? cleanKeywordList(kw[k]) : [...DEFAULT_TG_KEYWORDS[k]]])) as Record<TgKind, string[]>
  // Bản cũ (≤ 0.1.5) không có brand: dùng mặc định "OCEAN VIP".
  const brand = cleanBrand(v.brand) ?? DEFAULT_TG_BRAND
  return { updated, keywords, tz: tzOk(v.tz) ? v.tz : DEFAULT_TG_TZ_MIN, brand }
}

/** Gộp hai TgFormat: `updated` lớn hơn thắng, hòa thì `primary`. Thiếu một bên thì lấy bên còn lại. */
export function mergeTgFormat(primary: TgFormat | undefined, other: TgFormat | undefined): TgFormat | undefined {
  if (!primary) return other
  if (!other) return primary
  return other.updated > primary.updated ? other : primary
}

const ALLOWED_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'code', 'pre', 'tg-spoiler', 'blockquote'])
const NO_NEST = new Set(['code', 'pre'])

/**
 * Kiểm tra + làm sạch một mẫu: NFC, tối đa 1500 ký tự, chỉ các thẻ định dạng đơn giản của Telegram (không thuộc tính, đóng mở đủ cặp,
 * không lồng thẻ trong <code>/<pre>). `<` hay `&` lẻ (không phải thẻ/thực thể hợp lệ) được thoát thành chữ thường.
 * Mẫu đúng → {ok, value}; sai → {ok:false, error} bằng tiếng Việt (để giao diện báo, không lưu).
 */
export function cleanTemplate(v: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof v !== 'string') return { ok: false, error: 'Mẫu phải là chữ.' }
  const t = nfcText(v)
  if (t.trim() === '') return { ok: false, error: 'Mẫu đang trống. Bấm "Về mặc định" nếu muốn dùng định dạng mặc định.' }
  if ([...t].length > TG_TEMPLATE_MAX) return { ok: false, error: `Mẫu dài quá ${TG_TEMPLATE_MAX} ký tự.` }
  let out = ''
  const stack: string[] = []
  const re = /<(\/?)([a-zA-Z][a-zA-Z-]*)\s*>|&(?:amp|lt|gt|quot|#\d{1,7}|#x[0-9a-fA-F]{1,6});|[<>&]/g
  let last = 0
  for (let m = re.exec(t); m; m = re.exec(t)) {
    out += t.slice(last, m.index)
    last = m.index + m[0].length
    const tok = m[0]
    if (tok === '<') out += '&lt;'
    else if (tok === '>') out += '&gt;'
    else if (tok === '&') out += '&amp;'
    else if (tok.startsWith('&')) out += tok
    else {
      const close = m[1] === '/'
      const name = (m[2] as string).toLowerCase()
      if (!ALLOWED_TAGS.has(name)) return { ok: false, error: `Thẻ <${name}> không dùng được. Chỉ dùng: <b>, <i>, <u>, <s>, <code>, <pre>, <tg-spoiler>, <blockquote>.` }
      if (close) {
        const top = stack.pop()
        if (top !== name) return { ok: false, error: top ? `Thẻ <${top}> chưa đóng trước </${name}>.` : `Thừa thẻ đóng </${name}>.` }
      } else {
        if (stack.some((x) => NO_NEST.has(x))) return { ok: false, error: `Không đặt thẻ <${name}> bên trong <code>/<pre>.` }
        stack.push(name)
      }
      out += `<${close ? '/' : ''}${name}>`
    }
  }
  out += t.slice(last)
  if (stack.length > 0) return { ok: false, error: `Thẻ <${stack[stack.length - 1]}> chưa đóng.` }
  return { ok: true, value: out }
}

/** Đọc bộ mẫu của một nhóm từ dữ liệu lạ: mẫu hỏng bị bỏ (về mặc định). undefined = không có trường (bên gửi là bản cũ). */
export function sanitizeTemplates(v: unknown): TgTemplates | undefined {
  if (v === undefined || v === null) return undefined
  if (!isObj(v)) return {}
  const out: TgTemplates = {}
  for (const k of TG_KINDS) {
    if (!(k in v)) continue
    const c = cleanTemplate(v[k])
    if (c.ok) out[k] = c.value
  }
  return out
}

/** Hai bộ mẫu giống nhau không (để biết có đổi gì). */
export const sameTemplates = (a: TgTemplates | undefined, b: TgTemplates | undefined): boolean =>
  JSON.stringify(TG_KINDS.map((k) => a?.[k] ?? null)) === JSON.stringify(TG_KINDS.map((k) => b?.[k] ?? null))

// ---------------------------------------------------------------------------------------------------------------------------------
// Mẫu mặc định và chỗ trống

/** Các chỗ trống dùng được trong mẫu (cho giao diện). */
export const TG_PLACEHOLDERS: { key: string; text: string }[] = [
  { key: 'icon', text: 'Biểu tượng: 🟢/🔴 (Entry), 🛡️ (30%), 🎯 (TP), 🛑 (SL)' },
  { key: 'side', text: 'BUY / SELL' },
  { key: 'side_vn', text: 'MUA / BÁN' },
  { key: 'symbol', text: 'Mã, ví dụ XAUUSD' },
  { key: 'tf', text: 'Khung thời gian, ví dụ M3 (cũng viết được {timeframe})' },
  { key: 'entry', text: 'Giá vào lệnh' },
  { key: 'sl', text: 'Stop Loss' },
  { key: 'tp1', text: 'TP1 (chỉ có trong tin vào lệnh)' },
  { key: 'tp2', text: 'TP2 (chỉ có trong tin vào lệnh)' },
  { key: 'tp3', text: 'TP3 (chỉ có trong tin vào lệnh)' },
  { key: 'tp', text: 'Giá TP trong tin cập nhật' },
  { key: 'rr', text: 'R:R theo TP3, ví dụ 2 hoặc 1.5 (tin vào lệnh; viết 1:{rr} thành 1:2)' },
  { key: 'status', text: 'Trạng thái indicator gửi, ví dụ TP1 HIT (tin cập nhật)' },
  { key: 'kind', text: 'Tên loại thông báo, ví dụ Chạm TP1' },
  { key: 'indicator', text: 'Tên thương hiệu cuối tin (cài ở mục từ khóa, mặc định OCEAN VIP)' },
  { key: 'indicator_raw', text: 'Tên gốc indicator gửi, ví dụ OCEAN VIP by Duong' },
  { key: 'time', text: 'Giờ nhận tín hiệu, ví dụ 14:05' },
  { key: 'date', text: 'Ngày nhận tín hiệu, ví dụ 23/12/2026' },
]
const PH_KEYS = new Set([...TG_PLACEHOLDERS.map((p) => p.key), 'timeframe'])

/** Mẫu mặc định: cho kết quả giống định dạng mặc định (buildMessage), để người dùng sửa tiếp từ đó. */
export function defaultTemplate(kind: TgKind): string {
  if (kind === 'entry') {
    return [
      '{icon} <b>{side} {symbol}</b> · {tf}',
      'Entry: <code>{entry}</code>',
      'SL: <code>{sl}</code>',
      'TP1: <code>{tp1}</code>',
      'TP2: <code>{tp2}</code>',
      'TP3: <code>{tp3}</code>',
      'R:R 1:{rr}',
      '<i>{indicator}</i>',
    ].join('\n')
  }
  return ['{icon} <b>{status}</b> · {side} {symbol} · {tf}', 'Entry: <code>{entry}</code>', 'SL: <code>{sl}</code>', 'TP: <code>{tp}</code>', '<i>{indicator}</i>'].join('\n')
}

const ICON: Record<TgKind, string> = { entry: '', protect: '🛡️', tp1: '🎯', tp2: '🎯', tp3: '🎯', sl: '🛑' }

/** Lấy nguyên văn số sau nhãn (giữ số chữ số thập phân của indicator). */
function rawNumbers(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of nfcText(cleanBody(raw)).split('|').map((x) => x.trim())) {
    const m = /^(Entry|SL|TP\d?)\b[^:]*:\s*(-?\d+(?:\.\d+)?)$/i.exec(f)
    if (m) out[(m[1] as string).toLowerCase()] = m[2] as string
  }
  return out
}

const pad = (n: number) => String(n).padStart(2, '0')

/** Giá trị của các chỗ trống (CHƯA thoát HTML). Trường không có → '' (dòng chỉ gồm chỗ trống rỗng sẽ bị bỏ khi dựng tin). */
export function templateVars(raw: string, p: Exclude<Parsed, { kind: 'unknown' }>, kind: TgKind, at: number, tzMin: number = DEFAULT_TG_TZ_MIN, brand?: string): Record<string, string> {
  const n = rawNumbers(raw)
  const num = (k: string, v: number | null | undefined): string => n[k] ?? (v === null || v === undefined ? '' : String(v))
  const side = p.kind === 'entry' ? p.side : p.side
  const d = new Date((at + tzMin * 60) * 1000)
  const v: Record<string, string> = {
    icon: kind === 'entry' ? (side === 'sell' ? '🔴' : '🟢') : ICON[kind],
    side: side ? side.toUpperCase() : '',
    side_vn: side === 'buy' ? 'MUA' : side === 'sell' ? 'BÁN' : '',
    symbol: p.symbol,
    tf: p.tf,
    timeframe: p.tf,
    entry: num('entry', p.entry),
    sl: num('sl', p.sl),
    tp1: p.kind === 'entry' ? num('tp1', p.tp1) : '',
    tp2: p.kind === 'entry' ? num('tp2', p.tp2) : '',
    tp3: p.kind === 'entry' ? num('tp3', p.tp3) : '',
    tp: p.kind === 'update' ? num('tp', p.tp) : '',
    rr: p.kind === 'entry' ? fmtRR(riskReward(p)) : '',
    status: p.kind === 'update' ? [...nfcText(p.status)].slice(0, 60).join('') : '',
    kind: TG_KIND_LABEL[kind],
    indicator: tgSignature(brand, p.indicator),
    indicator_raw: [...nfcText(p.indicator)].slice(0, 80).join(''),
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`,
    date: `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`,
  }
  return v
}

/** Độ dài người đọc thấy (bỏ thẻ, giải thực thể), đếm như Telegram (đơn vị UTF-16). */
export function visibleLength(html: string): number {
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot|#\d+|#x[0-9a-fA-F]+);/g, '_').length
}

/**
 * Dựng tin từ một mẫu (đã làm sạch bằng cleanTemplate) và giá trị chỗ trống. Giá trị luôn được thoát &, <, >; chỗ trống lạ giữ nguyên chữ.
 * Dòng có chỗ trống mà mọi chỗ trống đều rỗng thì bỏ cả dòng (ví dụ dòng "TP1: {tp1}" trong tin cập nhật).
 */
export function renderTemplate(tplIn: string, vars: Record<string, string>): string {
  const tpl = tplIn.normalize('NFC')
  const lines: string[] = []
  for (const line of tpl.split('\n')) {
    let used = 0
    let filled = 0
    const outLine = line.replace(/\{([a-z_0-9]+)\}/g, (all, key: string) => {
      if (!PH_KEYS.has(key)) return all
      used++
      const val = vars[key] ?? ''
      if (val !== '') filled++
      return escapeHtml(nfcText(val))
    })
    if (used > 0 && filled === 0) continue
    lines.push(outLine)
  }
  // Thẻ mở ở dòng bị bỏ có thể làm lệch cặp: kiểm lại, lệch thì giữ mọi dòng (an toàn hơn để Telegram không từ chối).
  const html = lines.join('\n')
  if (tagsBalanced(html)) return html
  return tpl.replace(/\{([a-z_0-9]+)\}/g, (all, key: string) => (PH_KEYS.has(key) ? escapeHtml(nfcText(vars[key] ?? '')) : all))
}

/** Thẻ (đã làm sạch) có đóng mở đủ cặp không. */
function tagsBalanced(html: string): boolean {
  const stack: string[] = []
  for (const m of html.matchAll(/<(\/?)([a-z-]+)>/g)) {
    if (m[1] !== '/') stack.push(m[2] as string)
    else if (stack.pop() !== m[2]) return false
  }
  return stack.length === 0
}

/** Phần cấu hình định dạng mà một nhóm nhận được từ phần quản lý. */
export type TgRouteFormat = { tpl?: TgTemplates; fmt?: TgFormat }

/**
 * Nội dung tin cho một nhóm: khớp từ khóa → dùng mẫu của nhóm cho loại đó (nếu có); không thì định dạng mặc định (buildMessage).
 * Mẫu cho ra tin quá dài (> 4000 ký tự) → định dạng mặc định. null = không gửi (alert không đọc được), như buildMessage.
 */
export function formatSignal(raw: string, p: Parsed, delaySec: number, route: TgRouteFormat | undefined, at: number): string | null {
  return formatSignalInfo(raw, p, delaySec, route, at)?.text ?? null
}

/** Như formatSignal, kèm loại nhận ra được và tin dựng từ mẫu hay định dạng mặc định. */
export function formatSignalInfo(
  raw: string,
  p: Parsed,
  delaySec: number,
  route: TgRouteFormat | undefined,
  at: number,
): { text: string; kind: TgKind | null; used: 'template' | 'default'; tooLong: boolean } | null {
  if (p.kind === 'unknown') return null
  const tpl = route?.tpl
  let kind: TgKind | null = null
  let tooLong = false
  const fmt = route?.fmt ?? defaultTgFormat()
  if (tpl && Object.keys(tpl).length > 0) {
    kind = detectKind(raw, fmt.keywords)
    const t = kind ? tpl[kind] : undefined
    if (kind && t) {
      let html = renderTemplate(t, templateVars(raw, p, kind, at, fmt.tz, fmt.brand))
      if (delaySec > TG_LATE_NOTE_SEC) html += `\n⏱ Gửi trễ ${Math.round(delaySec / 60)} phút so với lúc nhận tín hiệu`
      if (html.trim() !== '' && visibleLength(html) <= RENDER_MAX) return { text: html, kind, used: 'template', tooLong }
      tooLong = true
    }
  }
  return { text: buildMessage(nfcText(raw), p, delaySec, tgSignature(fmt.brand, p.indicator)) as string, kind, used: 'default', tooLong }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Xem trước (giao diện)

/** Alert mẫu cho phần xem trước của từng loại (khuôn của docs/ALERT-FORMAT.md). */
export const SAMPLE_ALERTS: Record<TgKind, string> = {
  entry: 'OCEAN VIP by Duong | SELL ENTRY | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245 | TP1 40%: 3597.828 | TP2 80%: 3591.976 | TP3 100%: 3589.050',
  protect: 'OCEAN VIP by Duong | SELL | TP 30% PROTECTED | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245',
  tp1: 'OCEAN VIP by Duong | SELL | TP1 40% | XAUUSD | M3 | Entry: 3603.680 | SL: 3603.680 | TP: 3597.828',
  tp2: 'OCEAN VIP by Duong | SELL | TP2 80% | XAUUSD | M3 | Entry: 3603.680 | SL: 3597.828 | TP: 3591.976',
  tp3: 'OCEAN VIP by Duong | SELL | TP3 100% | XAUUSD | M3 | Entry: 3603.680 | SL: 3597.828 | TP: 3589.050',
  sl: 'OCEAN VIP by Duong | SELL | SL HIT | XAUUSD | M3 | Entry: 3603.680 | SL: 3612.245',
}

/** Một đoạn chữ của bản xem trước, kèm kiểu (b, i, u, s, code, pre, spoiler, quote). Giao diện dựng bằng textContent, không innerHTML. */
export type TgRun = { text: string; st: string[] }

const STYLE: Record<string, string> = { b: 'b', strong: 'b', i: 'i', em: 'i', u: 'u', ins: 'u', s: 's', strike: 's', del: 's', code: 'code', pre: 'pre', 'tg-spoiler': 'spoiler', blockquote: 'quote' }

/** Tách HTML (đã làm sạch) thành các đoạn chữ có kiểu, để giao diện hiện giống Telegram mà không cần innerHTML. */
export function htmlRuns(html: string): TgRun[] {
  const out: TgRun[] = []
  const stack: string[] = []
  const dec = (s: string) =>
    s
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(Math.min(Number.parseInt(h, 16), 0x10ffff)))
      .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
      .replace(/&amp;/g, '&')
  const re = /<(\/?)([a-z-]+)>/g
  let last = 0
  const push = (s: string) => {
    if (s !== '') out.push({ text: dec(s), st: stack.map((x) => STYLE[x] ?? x) })
  }
  for (let m = re.exec(html); m; m = re.exec(html)) {
    push(html.slice(last, m.index))
    last = m.index + m[0].length
    if (m[1] === '/') stack.pop()
    else stack.push(m[2] as string)
  }
  push(html.slice(last))
  return out
}

/**
 * Xem trước một mẫu với alert mẫu (hoặc alert người dùng dán vào): làm sạch mẫu, nhận diện loại, dựng tin.
 * Trả lỗi của mẫu (nếu có), loại nhận ra được, và các đoạn chữ để hiện.
 */
export function previewTemplate(
  input: { kind?: unknown; template?: unknown; sample?: unknown; keywords?: unknown; tz?: unknown; brand?: unknown },
  fmtIn: TgFormat | undefined,
  now: number,
): { ok: true; kind: TgKind | null; matched: TgKind[]; used: 'template' | 'default'; runs: TgRun[]; length: number; warn: string[] } | { ok: false; error: string } {
  const kind: TgKind = TG_KINDS.includes(input.kind as TgKind) ? (input.kind as TgKind) : 'entry'
  const fmt = fmtIn ?? defaultTgFormat()
  const keywords = isObj(input.keywords) ? (Object.fromEntries(TG_KINDS.map((k) => [k, k in (input.keywords as object) ? cleanKeywordList((input.keywords as Record<string, unknown>)[k]) : fmt.keywords[k]])) as Record<TgKind, string[]>) : fmt.keywords
  const tz = tzOk(input.tz) ? input.tz : fmt.tz
  const sample = typeof input.sample === 'string' && input.sample.trim() !== '' ? nfcText(input.sample).slice(0, 2000) : SAMPLE_ALERTS[kind]
  const warn: string[] = []
  let tplText: string | undefined
  if (input.template !== undefined && input.template !== null && input.template !== '') {
    const c = cleanTemplate(input.template)
    if (!c.ok) return { ok: false, error: c.error }
    tplText = c.value
    const unknown = [...new Set([...c.value.matchAll(/\{([a-z_0-9]+)\}/g)].map((m) => m[1] as string).filter((k) => !PH_KEYS.has(k)))]
    if (unknown.length > 0) warn.push(`Chỗ trống không có: ${unknown.map((k) => `{${k}}`).join(', ')} (sẽ hiện nguyên chữ).`)
  }
  const p = parseAlert(sample)
  if (p.kind === 'unknown') return { ok: false, error: `Alert mẫu không đọc được (${p.reason}). Dán đúng một dòng alert của indicator.` }
  const matched = matchKinds(sample, keywords)
  const detected = matched[0] ?? null
  if (detected === null) warn.push('Alert này không khớp từ khóa nào: tin sẽ đi theo định dạng mặc định.')
  else if (detected !== kind) warn.push(`Alert này được nhận là "${TG_KIND_LABEL[detected]}", không phải "${TG_KIND_LABEL[kind]}".`)
  const brand = cleanBrand(input.brand) ?? fmt.brand
  const route: TgRouteFormat = { fmt: { updated: 0, keywords, tz, brand }, tpl: tplText !== undefined && detected !== null ? { [detected]: tplText } : {} }
  const info = formatSignalInfo(sample, p, 0, route, now)
  const html = info?.text ?? ''
  if (info?.tooLong) warn.push('Tin dựng từ mẫu dài quá giới hạn của Telegram: sẽ dùng định dạng mặc định.')
  return { ok: true, kind: detected, matched, used: info?.used ?? 'default', runs: htmlRuns(html), length: visibleLength(html), warn }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Sửa cấu hình (dùng chung cho API của bản cài và Worker)

/**
 * Áp một lần sửa mẫu của nhóm: `edit` = `{entry: "…", sl: null, …}` (null hoặc "" = về mặc định cho loại đó), hoặc null = về mặc định hết.
 * Loại không nhắc tới giữ nguyên. Mẫu sai → lỗi tiếng Việt kèm tên loại, không lưu gì.
 */
export function applyTemplateEdit(cur: TgTemplates, edit: unknown): { ok: true; value: TgTemplates } | { ok: false; error: string } {
  if (edit === null) return { ok: true, value: {} }
  if (!isObj(edit)) return { ok: false, error: 'Dữ liệu mẫu không đúng dạng.' }
  const out: TgTemplates = { ...cur }
  for (const k of TG_KINDS) {
    if (!(k in edit)) continue
    const v = edit[k]
    if (v === null || v === '' || (typeof v === 'string' && v.trim() === '')) {
      delete out[k]
      continue
    }
    const c = cleanTemplate(v)
    if (!c.ok) return { ok: false, error: `Mẫu "${TG_KIND_LABEL[k]}": ${c.error}` }
    out[k] = c.value
  }
  return { ok: true, value: out }
}

/** Áp một lần sửa từ khóa / múi giờ: `{keywords: {tp1: ["TP1 HIT", …]}, tz: 420}` hoặc `{reset: true}`. `keywords.<loại> = null` = từ khóa mặc định của loại đó. */
export function applyFormatEdit(cur: TgFormat, b: Record<string, unknown>, updated: number): { ok: true; value: TgFormat } | { ok: false; error: string } {
  // "Về từ khóa mặc định" chỉ đặt lại từ khóa + múi giờ, giữ tên thương hiệu.
  if (b.reset === true) return { ok: true, value: { ...defaultTgFormat(updated), brand: cur.brand } }
  const keywords = { ...cur.keywords }
  if ('keywords' in b) {
    if (!isObj(b.keywords)) return { ok: false, error: 'Từ khóa không đúng dạng.' }
    for (const k of TG_KINDS) {
      if (!(k in b.keywords)) continue
      const v = b.keywords[k]
      keywords[k] = v === null ? [...DEFAULT_TG_KEYWORDS[k]] : cleanKeywordList(v)
    }
  }
  let tz = cur.tz
  if ('tz' in b) {
    if (!tzOk(b.tz)) return { ok: false, error: 'Múi giờ phải là số phút lệch so với UTC, từ -720 đến 840 (Việt Nam: 420).' }
    tz = b.tz
  }
  let brand = cur.brand
  if ('brand' in b) {
    const v = b.brand === null ? DEFAULT_TG_BRAND : cleanBrand(b.brand)
    if (v === null) return { ok: false, error: 'Tên thương hiệu phải là chữ (tối đa 40 ký tự).' }
    brand = v
  }
  return { ok: true, value: { updated, keywords, tz, brand } }
}

/** Từ khóa xuất hiện ở hơn một loại (để giao diện cảnh báo; loại đứng trước trong thứ tự ưu tiên sẽ thắng). */
export function keywordClashes(keywords: Record<TgKind, string[]>): { keyword: string; kinds: TgKind[] }[] {
  const by = new Map<string, { keyword: string; kinds: TgKind[] }>()
  for (const k of TG_KIND_PRIORITY) {
    for (const w of keywords[k] ?? []) {
      const f = foldText(w)
      const e = by.get(f) ?? { keyword: w, kinds: [] }
      if (!e.kinds.includes(k)) e.kinds.push(k)
      by.set(f, e)
    }
  }
  return [...by.values()].filter((e) => e.kinds.length > 1)
}

/**
 * Giá trị mẫu của các chỗ trống cho từng loại (từ SAMPLE_ALERTS), để trình soạn khối (ui/blocks.js) xem trước ngay trên trình duyệt
 * trong lúc chờ bản xem trước của máy chủ. {indicator} theo tên cuối tin mặc định; giao diện thay bằng tên đang cài.
 */
export function tgSampleVars(at: number = Math.floor(Date.now() / 1000)): Record<TgKind, Record<string, string>> {
  const out = {} as Record<TgKind, Record<string, string>>
  for (const k of TG_KINDS) {
    const p = parseAlert(SAMPLE_ALERTS[k])
    out[k] = p.kind === 'unknown' ? {} : templateVars(SAMPLE_ALERTS[k], p, k, at)
  }
  return out
}

/** Thông tin cố định cho giao diện (tên loại, mẫu/từ khóa mặc định, chỗ trống, mẫu có sẵn), để giao diện không phải chép lại. */
export function tgFormatMeta() {
  return {
    presets: MSG_PRESETS,
    sample_vars: tgSampleVars(),
    kinds: TG_KINDS.map((k) => ({ key: k, label: TG_KIND_LABEL[k], default_template: defaultTemplate(k), default_keywords: DEFAULT_TG_KEYWORDS[k], sample: SAMPLE_ALERTS[k] })),
    priority: [...TG_KIND_PRIORITY],
    placeholders: TG_PLACEHOLDERS,
    template_max: TG_TEMPLATE_MAX,
    keyword_max: TG_KEYWORD_MAX,
    keywords_per_kind: TG_KEYWORDS_PER_KIND,
    tz_default: DEFAULT_TG_TZ_MIN,
    brand_default: DEFAULT_TG_BRAND,
    brand_max: TG_BRAND_MAX,
  }
}
