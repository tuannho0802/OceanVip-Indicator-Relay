/**
 * Cảnh báo sức khỏe hệ thống qua Telegram (dùng chung cho Server trên VPS và Worker; chỉ dùng fetch, không phụ thuộc Node hay Workers).
 *
 *  - Cấu hình (HealthCfg): nhóm nào nhận cảnh báo, loại cảnh báo nào bật, ngưỡng phút. Nằm trong bản đồng bộ Telegram (TgDoc.health) nên
 *    sửa ở bản cài hay ở Worker đều được, hai bên tự cập nhật cho nhau. Mặc định chưa có nhóm nào = không gửi gì.
 *  - Máy trạng thái chống spam (stepAlert): chỉ báo khi sự cố kéo dài đủ ngưỡng, báo "đã hồi phục" khi hết, và một khóa sự cố không báo
 *    "mất" lần nữa trong ALERT_COOLDOWN_SEC (tunnel chập chờn không thành một tràng tin).
 *  - Hàng đợi gửi (AlertMsg): mỗi tin cảnh báo đi tới từng nhóm; lỗi tạm (429, 5xx, mất mạng) thì thử lại lùi dần, tối đa ALERT_TTL_SEC.
 *
 * Ai phát hiện gì (không trùng nhau nên không cần giữ chỗ như tin tín hiệu):
 *  - Worker: VPS mất liên lạc (VPS sập thì không tự báo được), gửi tín hiệu sang Telegram bị lỗi/ứ (D1 tg_deliveries là nguồn sự thật).
 *  - VPS: terminal mất liên lạc / mất kết nối sàn, Algo Trading bị tắt (EA báo trong mỗi ping),
 *         và gửi Telegram bị lỗi/ứ khi VPS chạy một mình (không kết nối Worker).
 */
import type { TgDoc } from './telegram'
import { CHAT_RE, TOKEN_RE, backoffSec, escapeHtml, tgSend } from './telegram-push'

const CHAT_REC_RE = /^c_[a-z0-9]{12}$/

export type HealthCfg = {
  /** Mốc sửa (giây Unix): khi gộp hai bản, bản mới hơn thắng. 0 = chưa ai đặt (mặc định). */
  updated: number
  /** Mã bản ghi nhóm (`c_…`, tg_chats.id) nhận cảnh báo. Rỗng = không gửi cảnh báo nào. */
  chats: string[]
  /** VPS mất liên lạc với Worker (Worker phát hiện). */
  vps: boolean
  vps_min: number
  /** Terminal ngừng ping / mất kết nối tới sàn (VPS phát hiện). */
  term: boolean
  term_min: number
  /** Algo Trading bị tắt trên terminal (EA báo). */
  algo: boolean
  /** Gửi tín hiệu sang Telegram bị lỗi hoặc ứ quá `tg_min` phút. */
  tg: boolean
  tg_min: number
}

export const HEALTH_LIMITS = { vps_min: [3, 120], term_min: [1, 120], tg_min: [2, 120] } as const
export const MAX_ALERT_CHATS = 10
/** Một khóa sự cố đã báo "mất" thì trong chừng này giây không báo "mất" lần nữa (chống tunnel chập chờn). */
export const ALERT_COOLDOWN_SEC = 15 * 60
/** Tin cảnh báo không gửi được sau chừng này giây thì bỏ (tin quá cũ không còn giúp gì). */
export const ALERT_TTL_SEC = 3600
/** Tối đa số tin trong hàng đợi (mỗi tin gộp mọi sự cố của một lượt kiểm). */
export const ALERT_OUTBOX_MAX = 20

export const defaultHealthCfg = (): HealthCfg => ({ updated: 0, chats: [], vps: true, vps_min: 5, term: true, term_min: 3, algo: true, tg: true, tg_min: 5 })

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const intIn = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null)

/** Đọc cấu hình từ dữ liệu lạ (mạng, DB). null = không có / hỏng. Trường hỏng lấy giá trị mặc định. */
export function sanitizeHealthCfg(v: unknown): HealthCfg | null {
  if (!isObj(v)) return null
  const updated = intIn(v.updated, 0, 4_102_444_800)
  if (updated === null) return null
  const d = defaultHealthCfg()
  const chats = Array.isArray(v.chats) ? [...new Set(v.chats.filter((x): x is string => typeof x === 'string' && CHAT_REC_RE.test(x)))].slice(0, MAX_ALERT_CHATS) : []
  const b = (x: unknown, def: boolean) => (typeof x === 'boolean' ? x : def)
  return {
    updated,
    chats,
    vps: b(v.vps, d.vps),
    vps_min: intIn(v.vps_min, ...HEALTH_LIMITS.vps_min) ?? d.vps_min,
    term: b(v.term, d.term),
    term_min: intIn(v.term_min, ...HEALTH_LIMITS.term_min) ?? d.term_min,
    algo: b(v.algo, d.algo),
    tg: b(v.tg, d.tg),
    tg_min: intIn(v.tg_min, ...HEALTH_LIMITS.tg_min) ?? d.tg_min,
  }
}

/**
 * Áp một lần sửa từ giao diện lên cấu hình hiện tại. `liveChats` = các nhóm đang có (chưa xóa) để báo lỗi rõ ràng khi chọn nhóm không còn.
 * Trường vắng = giữ nguyên.
 */
export function applyHealthEdit(cur: HealthCfg, body: Record<string, unknown>, liveChats: Set<string>, now: number): { ok: true; cfg: HealthCfg } | { ok: false; error: string } {
  const next: HealthCfg = { ...cur, chats: [...cur.chats] }
  if ('chats' in body) {
    if (!Array.isArray(body.chats) || body.chats.some((x) => typeof x !== 'string' || !CHAT_REC_RE.test(x))) return { ok: false, error: 'Danh sách nhóm nhận cảnh báo không hợp lệ.' }
    const ids = [...new Set(body.chats as string[])]
    if (ids.length > MAX_ALERT_CHATS) return { ok: false, error: `Tối đa ${MAX_ALERT_CHATS} nhóm nhận cảnh báo.` }
    if (ids.some((x) => !liveChats.has(x))) return { ok: false, error: 'Có nhóm được chọn không còn trong danh sách. Tải lại trang.' }
    next.chats = ids
  }
  for (const k of ['vps', 'term', 'algo', 'tg'] as const) {
    if (!(k in body)) continue
    if (typeof body[k] !== 'boolean') return { ok: false, error: 'Công tắc phải là bật/tắt.' }
    next[k] = body[k] as boolean
  }
  const names = { vps_min: 'VPS mất liên lạc', term_min: 'Terminal mất liên lạc', tg_min: 'Gửi Telegram lỗi/ứ' }
  for (const k of ['vps_min', 'term_min', 'tg_min'] as const) {
    if (!(k in body)) continue
    const [lo, hi] = HEALTH_LIMITS[k]
    const n = typeof body[k] === 'string' && /^\d{1,4}$/.test(body[k] as string) ? Number(body[k]) : body[k]
    if (intIn(n, lo, hi) === null) return { ok: false, error: `Ngưỡng "${names[k]}" phải là số phút từ ${lo} đến ${hi}.` }
    next[k] = n as number
  }
  next.updated = Math.max(now, cur.updated + 1)
  return { ok: true, cfg: next }
}

/** Gộp hai bản: bản `updated` lớn hơn thắng, hòa thì `primary` (Worker) thắng; bên nào không có thì lấy bên kia. */
export function pickHealth(primary: HealthCfg | undefined, other: HealthCfg | undefined): HealthCfg | undefined {
  if (!primary) return other
  if (!other) return primary
  return other.updated > primary.updated ? other : primary
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Máy trạng thái chống spam

export type AlertSt = {
  /** Đang có sự cố (theo lần kiểm gần nhất). */
  bad: boolean
  /** Từ lúc nào trạng thái hiện tại (bad hoặc tốt) bắt đầu. */
  since: number
  /** Đã báo "mất" và chưa báo "hồi phục". */
  sent: boolean
  /** Lần báo "mất" gần nhất. */
  down_at: number
  /** Các lần báo "mất" trong 1 giờ qua (để ghi "chập chờn N lần"). */
  downs: number[]
  /** Lần kiểm gần nhất thấy khóa này (dọn khóa lâu không thấy). */
  seen: number
  /** Mô tả ngắn cho giao diện (không chứa token). */
  text?: string
}
export type AlertTiming = { downAfter: number; upAfter: number; cooldown?: number }
export type AlertEvent = { key: string; kind: 'down' | 'up'; text: string; flaps: number }

/**
 * Một bước của máy trạng thái cho một khóa sự cố. `bad` = lần kiểm này có sự cố hay không (người gọi đã tính ngưỡng thời gian nếu cần).
 *  - Báo "mất" khi sự cố kéo dài ≥ downAfter giây và đã qua cooldown kể từ lần báo "mất" trước.
 *  - Báo "hồi phục" khi đã báo "mất" và tốt liên tục ≥ upAfter giây.
 */
export function stepAlert(prev: AlertSt | undefined, bad: boolean, now: number, t: AlertTiming): { st: AlertSt; event: 'down' | 'up' | null } {
  const st: AlertSt = prev ? { ...prev, downs: prev.downs.filter((x) => now - x < 3600) } : { bad, since: now, sent: false, down_at: 0, downs: [], seen: now }
  st.seen = now
  if (st.bad !== bad) {
    st.bad = bad
    st.since = now
  }
  const cooldown = t.cooldown ?? ALERT_COOLDOWN_SEC
  if (st.bad && !st.sent && now - st.since >= t.downAfter && (st.down_at === 0 || now - st.down_at >= cooldown)) {
    st.sent = true
    st.down_at = now
    st.downs.push(now)
    return { st, event: 'down' }
  }
  if (!st.bad && st.sent && now - st.since >= t.upAfter) {
    st.sent = false
    return { st, event: 'up' }
  }
  return { st, event: null }
}

/** Bỏ khóa không còn ai kiểm (terminal đã gỡ, loại cảnh báo đã tắt...) hoặc lâu không thấy (quá 1 ngày). Trả true nếu có bỏ. */
export function pruneAlerts(states: Record<string, AlertSt>, now: number, keep: (key: string) => boolean): boolean {
  let changed = false
  for (const [k, st] of Object.entries(states)) {
    if (keep(k) && now - st.seen < 86400) continue
    delete states[k]
    changed = true
  }
  return changed
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Nội dung tin

export const fmtDur = (sec: number): string => {
  const s = Math.max(0, Math.round(sec))
  if (s < 90) return `${s} giây`
  if (s < 5400) return `${Math.round(s / 60)} phút`
  if (s < 86400 * 2) return `${Math.round(s / 3600)} giờ`
  return `${Math.round(s / 86400)} ngày`
}

/** Số tài khoản MT che bớt (chỉ để 3 số cuối, giống giao diện công khai): nhóm cảnh báo có thể có người khác. */
export const maskLogin = (login: string | null | undefined): string => {
  const l = String(login ?? '').replace(/\D/g, '')
  return l.length === 0 ? '?' : l.length <= 3 ? l : `…${l.slice(-3)}`
}

/** Gộp các sự cố của một lượt kiểm thành một tin (HTML của Telegram; mọi chữ động đã được thoát bởi người gọi qua escapeHtml). */
export function buildAlertText(title: string, events: AlertEvent[], now: number): string | null {
  if (events.length === 0) return null
  const lines = [`<b>${escapeHtml(title)}</b>`]
  const downs = events.filter((e) => e.kind === 'down')
  const ups = events.filter((e) => e.kind === 'up')
  for (const e of downs) lines.push(`🔴 ${e.text}${e.flaps >= 2 ? ` <i>(chập chờn: ${e.flaps} lần trong 1 giờ)</i>` : ''}`)
  for (const e of ups) lines.push(`🟢 ${e.text}`)
  const d = new Date(now * 1000)
  const hh = (n: number) => String(n).padStart(2, '0')
  lines.push(`<i>${hh(d.getUTCHours())}:${hh(d.getUTCMinutes())} UTC · ${hh(d.getUTCDate())}/${hh(d.getUTCMonth() + 1)}</i>`)
  return lines.join('\n')
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Gửi

export type AlertTarget = { id: string; name: string; chat_id: string; token: string }
export type AlertMsg = {
  id: string
  text: string
  /** Toàn tin "hồi phục" thì gửi im lặng (không rung chuông). */
  quiet: boolean
  /** Các nhóm (mã bản ghi) còn chờ gửi. */
  chats: string[]
  tries: number
  next_at: number
  created: number
}
export type AlertErr = { at: number; error: string }

/** Các nhóm nhận cảnh báo còn gửi được (chưa xóa, đã gán bot còn sống) trong một bản đồng bộ. */
export function alertTargetsOf(doc: TgDoc, cfg: HealthCfg): Map<string, AlertTarget> {
  const bots = new Map(doc.bots.filter((b) => !b.deleted).map((b) => [b.id, b]))
  const out = new Map<string, AlertTarget>()
  for (const id of cfg.chats) {
    const c = doc.chats.find((x) => x.id === id && !x.deleted)
    const b = c?.bot ? bots.get(c.bot) : undefined
    if (c && b) out.set(id, { id, name: c.name, chat_id: c.chat_id, token: b.token })
  }
  return out
}

export function enqueueAlert(outbox: AlertMsg[], text: string, quiet: boolean, chats: string[], now: number): void {
  if (chats.length === 0) return
  outbox.push({ id: `${now}-${Math.random().toString(36).slice(2, 8)}`, text, quiet, chats: [...chats], tries: 0, next_at: now, created: now })
  while (outbox.length > ALERT_OUTBOX_MAX) outbox.shift()
}

export const alertPayload = (chatId: string, text: string, quiet: boolean): Record<string, unknown> => ({
  chat_id: chatId,
  text,
  parse_mode: 'HTML',
  link_preview_options: { is_disabled: true },
  ...(quiet ? { disable_notification: true } : {}),
})

export type FlushResult = { sent: number; calls: number; errors: Record<string, AlertErr> }

/**
 * Gửi các tin đến hạn trong hàng đợi (sửa `outbox` tại chỗ). `maxCalls` = trần số lần gọi Telegram (Worker Free: 50 subrequest/lần chạy).
 * Nhóm không còn (bị xóa, bỏ chọn, mất bot) thì bỏ qua. Nhóm lên supergroup thì gọi `migrate` và gửi lại vào chat mới.
 */
export async function flushAlerts(
  outbox: AlertMsg[],
  targets: Map<string, AlertTarget>,
  fetchFn: typeof fetch,
  now: number,
  maxCalls: number,
  migrate?: (id: string, newChat: string) => unknown,
): Promise<FlushResult> {
  const r: FlushResult = { sent: 0, calls: 0, errors: {} }
  for (let i = 0; i < outbox.length; i++) {
    const m = outbox[i] as AlertMsg
    if (now - m.created > ALERT_TTL_SEC) {
      outbox.splice(i--, 1)
      continue
    }
    if (m.next_at > now) continue
    let wait = 0
    const left: string[] = []
    for (const id of m.chats) {
      const t = targets.get(id)
      if (!t || !TOKEN_RE.test(t.token) || !CHAT_RE.test(t.chat_id)) continue
      if (r.calls >= maxCalls) {
        left.push(id)
        continue
      }
      r.calls++
      let out = await tgSend(fetchFn, t.token, alertPayload(t.chat_id, m.text, m.quiet))
      if (out.kind === 'migrate' && r.calls < maxCalls) {
        try {
          await migrate?.(id, out.chat)
        } catch {
          /* đổi chat ID lỗi thì vẫn gửi vào chat mới */
        }
        r.calls++
        out = await tgSend(fetchFn, t.token, alertPayload(out.chat, m.text, m.quiet))
      }
      if (out.kind === 'ok') r.sent++
      else if (out.kind === 'fatal') r.errors[id] = { at: now, error: out.error }
      else {
        left.push(id)
        r.errors[id] = { at: now, error: out.kind === 'migrate' ? 'migrate' : out.error }
        if (out.kind === 'retry') wait = Math.max(wait, out.after)
      }
    }
    if (left.length === 0) {
      outbox.splice(i--, 1)
      continue
    }
    m.chats = left
    m.tries++
    m.next_at = now + Math.max(wait, backoffSec(m.tries))
  }
  return r
}

/** Gửi thử một tin tới các nhóm đã chọn (nút "Gửi thử"): trả kết quả từng nhóm, không thử lại. */
export async function sendAlertTest(targets: AlertTarget[], title: string, fetchFn: typeof fetch, now: number): Promise<{ id: string; name: string; ok: boolean; error: string }[]> {
  const text = buildAlertText(title, [{ key: 'test', kind: 'up', text: 'Tin thử: nhóm này sẽ nhận cảnh báo khi VPS/terminal mất liên lạc, Algo Trading bị tắt hoặc gửi tín hiệu sang Telegram bị lỗi.', flaps: 0 }], now) as string
  const out = []
  for (const t of targets.slice(0, MAX_ALERT_CHATS)) {
    const r = await tgSend(fetchFn, t.token, alertPayload(t.chat_id, text, true))
    out.push({ id: t.id, name: t.name, ok: r.kind === 'ok', error: r.kind === 'ok' ? '' : r.kind === 'migrate' ? 'Nhóm đã lên supergroup: bấm Kiểm tra ở nhóm này để cập nhật chat ID rồi gửi thử lại.' : r.error })
  }
  return out
}
