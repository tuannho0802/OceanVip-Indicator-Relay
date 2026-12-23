import {
  TG_CRON_GRACE_SEC,
  TG_DEDUPE_SEC,
  TG_DELIVERIES_KEEP_SEC,
  TG_FAST_GRACE_SEC,
  TG_LEASE_SEC,
  TG_MAX_AGE_SEC,
  TG_MESSAGES_KEEP_SEC,
  TG_ORDER_WAIT_SEC,
  type TgOutcome,
  type TgRoute,
  backoffSec,
  buildMessage,
  prepareSignal,
  sanitizeTgItems,
  sendPayload,
  symbolAllowed,
  tgEligible,
  tgSend,
} from '../../src/shared/telegram-push'
import type { Env } from './handler'
import { json } from './http'

/**
 * Đường DỰ PHÒNG đẩy tín hiệu sang Telegram + nơi giữ trạng thái giao chung cho cả hai đường (D1, nhất quán mạnh vì D1 chỉ có một bản chính
 * khi không bật đọc bản sao; KV thì nhất quán dần nên KHÔNG dùng cho việc giữ chỗ).
 *
 *  - Lúc nhận alert (storeAndDeliver): tạo một dòng `tg_deliveries` cho mỗi (tín hiệu, chat) cần nhận, trạng thái `pending`.
 *  - VPS (đường chính) gọi `POST /api/tg/claim` để giữ chỗ rồi gửi, xong gọi `POST /api/tg/done` báo message_id.
 *  - Worker chỉ tự gửi khi đã quá thời gian ân hạn mà chưa bên nào giữ chỗ (hoặc hợp đồng giữ chỗ đã hết hạn):
 *      + ngay trong waitUntil của webhook sau TG_FAST_GRACE_SEC giây (VPS sập thì nhóm vẫn nhận tin sau ~12 giây);
 *      + Cron mỗi phút quét lại các lượt còn treo (TG_CRON_GRACE_SEC).
 *  - `tg_messages` giữ message_id của tin VÀO LỆNH đã gửi ở mỗi chat (bên nào gửi cũng ghi về đây), để tin cập nhật trả lời đúng tin đó.
 */

/** Phần quản lý bot/nhóm (thread khác) cung cấp: danh sách nhóm của một VPS và cách cập nhật chat_id khi nhóm lên siêu nhóm. */
export type TgResolver = {
  routes(env: Env, server: string): Promise<TgRoute[]>
  migrate(env: Env, server: string, group: string, newChat: string): Promise<void>
}

/** Số lần gửi Telegram tối đa mỗi lượt cron (giữ dưới hạn mức 50 subrequest ra ngoài của gói Free, cùng với flushPending). */
export const TG_CRON_MAX = 15
/** Webhook: số chat tối đa Worker tự gửi trong waitUntil của một alert. */
export const TG_FAST_MAX = 10

type DRow = {
  sid: number
  chat: string
  grp: string
  kind: string
  pkey: string | null
  pbase: string | null
  state: string
  holder: string | null
  lease_until: number
  tries: number
  next_at: number
  message_id: number | null
  created: number
}

/** `grp` của Worker = `<servers.id>:<mã chat của phần quản lý>` để tra lại đúng nhóm (token, công tắc trả lời) lúc gửi. */
const grpOf = (server: string, chatDocId: string): string => `${server}:${chatDocId}`
const splitGrp = (grp: string): { server: string; id: string } => {
  const i = grp.lastIndexOf(':')
  return i < 0 ? { server: '', id: grp } : { server: grp.slice(0, i), id: grp.slice(i + 1) }
}

const randomHolder = (): string => {
  const b = new Uint8Array(6)
  crypto.getRandomValues(b)
  return `worker:${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`
}

/**
 * Lúc nhận alert: tạo lượt giao Telegram cho mọi chat của các VPS đích. Một chat (chat_id) chỉ một lượt cho mỗi tín hiệu, kể cả khi hai VPS
 * cùng cấu hình chat đó. Alert gửi lại (cùng khóa chống trùng trong TG_DEDUPE_SEC) không tạo lượt mới. Trả về số lượt đã tạo.
 */
export async function planTelegram(env: Env, r: TgResolver, sid: number, raw: string, targets: string[], now: number): Promise<number> {
  const prep = prepareSignal(raw)
  if (!tgEligible(prep.parsed)) return 0
  const symbol = prep.parsed.symbol
  const seen = new Set<string>()
  let n = 0
  for (const server of targets) {
    let routes: TgRoute[] = []
    try {
      routes = await r.routes(env, server)
    } catch {
      continue
    }
    for (const rt of routes) {
      if (seen.has(rt.chat) || !symbolAllowed(rt, symbol)) continue
      seen.add(rt.chat)
      if (prep.dedupe) {
        const dup = await env.DB.prepare('SELECT 1 AS x FROM tg_deliveries WHERE chat = ? AND dkey = ? AND created >= ? AND sid <> ? LIMIT 1').bind(rt.chat, prep.dedupe, now - TG_DEDUPE_SEC, sid).first()
        if (dup) continue
      }
      await env.DB.prepare(
        "INSERT OR IGNORE INTO tg_deliveries (sid, chat, grp, dkey, kind, pkey, pbase, state, holder, lease_until, tries, next_at, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, 0, 0, 0, ?, ?)",
      )
        .bind(sid, rt.chat, grpOf(server, rt.group), prep.dedupe, prep.parsed.kind, prep.keys?.pkey ?? null, prep.keys?.pbase ?? null, now, now)
        .run()
      n++
    }
  }
  return n
}

/** message_id của tin vào lệnh cùng vị thế đã gửi trước đó ở chat này (để trả lời), hoặc null. */
export async function replyTarget(env: Env, chat: string, sid: number, pkey: string | null, pbase: string | null): Promise<number | null> {
  if (pkey) {
    const a = await env.DB.prepare('SELECT message_id FROM tg_messages WHERE chat = ? AND pkey = ? AND sid < ? ORDER BY sid DESC LIMIT 1').bind(chat, pkey, sid).first<{ message_id: number }>()
    if (a) return a.message_id
  }
  if (pbase) {
    const b = await env.DB.prepare('SELECT message_id FROM tg_messages WHERE chat = ? AND pbase = ? AND sid < ? ORDER BY sid DESC LIMIT 1').bind(chat, pbase, sid).first<{ message_id: number }>()
    if (b) return b.message_id
  }
  return null
}

/** Có tin cũ hơn ở cùng chat còn đang chờ gửi (chưa quá TG_ORDER_WAIT_SEC) không: có thì tin này đợi để nhóm nhận đúng thứ tự (và tin cập nhật có tin gốc để trả lời). */
async function olderPending(env: Env, chat: string, sid: number, now: number): Promise<boolean> {
  return (await env.DB.prepare("SELECT 1 AS x FROM tg_deliveries WHERE chat = ? AND sid < ? AND state = 'pending' AND created >= ? LIMIT 1").bind(chat, sid, now - TG_ORDER_WAIT_SEC).first()) !== null
}

async function recordSent(env: Env, sid: number, chat: string, by: string, messageId: number, kind: string, pkey: string | null, pbase: string | null, now: number): Promise<void> {
  await env.DB.prepare("UPDATE tg_deliveries SET state = 'sent', message_id = ?, sent_by = ?, holder = NULL, lease_until = 0, error = NULL, updated = ? WHERE sid = ? AND chat = ? AND state <> 'sent'")
    .bind(messageId, by, now, sid, chat)
    .run()
  if (kind === 'entry' && pbase) {
    await env.DB.prepare('INSERT OR IGNORE INTO tg_messages (chat, sid, pkey, pbase, message_id, at) VALUES (?, ?, ?, ?, ?, ?)').bind(chat, sid, pkey, pbase, messageId, now).run()
  }
}

/** Nhóm đã lên siêu nhóm: đổi chat_id trong các bảng của đường đẩy (lượt giao + bản đồ trả lời) để tin sau vẫn trả lời được tin cũ. */
async function moveChat(env: Env, oldChat: string, newChat: string): Promise<void> {
  await env.DB.prepare('UPDATE OR IGNORE tg_deliveries SET chat = ? WHERE chat = ?').bind(newChat, oldChat).run()
  await env.DB.prepare('UPDATE OR IGNORE tg_messages SET chat = ? WHERE chat = ?').bind(newChat, oldChat).run()
}

/** Kiểm VPS này có phải là VPS đích của tín hiệu không (chỉ VPS đích mới được giữ chỗ/báo kết quả cho tín hiệu đó). */
const isTarget = async (env: Env, sid: number, server: string): Promise<boolean> =>
  (await env.DB.prepare('SELECT 1 AS x FROM deliveries WHERE sid = ? AND server = ?').bind(sid, server).first()) !== null

/** `POST /api/tg/claim` (VPS giữ chỗ trước khi gửi). */
export async function claimForVps(env: Env, server: string, body: unknown, now: number): Promise<Response> {
  const items = sanitizeTgItems((body as { items?: unknown } | null)?.items)
  const holder = `vps:${server}`
  const results: Record<string, unknown>[] = []
  for (const it of items) {
    const base = { wid: it.wid, chat: it.chat }
    if (!(await isTarget(env, it.wid, server))) {
      results.push({ ...base, grant: false, state: 'unknown' })
      continue
    }
    const row = await env.DB.prepare('SELECT * FROM tg_deliveries WHERE sid = ? AND chat = ?').bind(it.wid, it.chat).first<DRow>()
    if (!row) {
      // Worker không biết chat này cho tín hiệu này (nhóm chỉ có ở VPS / chưa đồng bộ): VPS tự gửi một mình, không có dự phòng.
      results.push({ ...base, grant: false, state: 'unknown' })
      continue
    }
    if (row.state !== 'pending') {
      results.push({ ...base, grant: false, state: row.state, ...(row.message_id ? { message_id: row.message_id } : {}) })
      continue
    }
    if (row.next_at > now || (await olderPending(env, row.chat, row.sid, now))) {
      results.push({ ...base, grant: false, state: 'wait', retry_at: Math.max(row.next_at, now + 2) })
      continue
    }
    const got = await env.DB.prepare(
      "UPDATE tg_deliveries SET holder = ?, lease_until = ?, updated = ? WHERE sid = ? AND chat = ? AND state = 'pending' AND (holder IS NULL OR holder = ? OR lease_until < ?) RETURNING sid",
    )
      .bind(holder, now + TG_LEASE_SEC, now, it.wid, it.chat, holder, now)
      .first<{ sid: number }>()
    if (!got) {
      results.push({ ...base, grant: false, state: 'held' })
      continue
    }
    const reply = row.kind === 'update' ? await replyTarget(env, row.chat, row.sid, row.pkey, row.pbase) : null
    results.push({ ...base, grant: true, lease_until: now + TG_LEASE_SEC, reply_to: reply })
  }
  return json(200, { now, results })
}

/** `POST /api/tg/done` (VPS báo đã gửi xong / lỗi vĩnh viễn). */
export async function doneFromVps(env: Env, server: string, body: unknown, now: number): Promise<Response> {
  const items = sanitizeTgItems((body as { items?: unknown } | null)?.items)
  let saved = 0
  const dup: number[] = []
  for (const it of items) {
    if (!(await isTarget(env, it.wid, server))) continue
    let row = await env.DB.prepare('SELECT * FROM tg_deliveries WHERE sid = ? AND chat = ?').bind(it.wid, it.chat).first<DRow>()
    if (!row && it.ok && it.message_id) {
      // Chat Worker chưa biết (VPS gửi một mình): vẫn ghi lại để tin cập nhật sau này (kể cả do Worker gửi) trả lời được.
      const sig = await env.DB.prepare('SELECT raw FROM signals WHERE id = ?').bind(it.wid).first<{ raw: string }>()
      const prep = sig ? prepareSignal(sig.raw) : null
      await env.DB.prepare(
        "INSERT OR IGNORE INTO tg_deliveries (sid, chat, grp, dkey, kind, pkey, pbase, state, holder, lease_until, tries, next_at, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, 0, 0, 0, ?, ?)",
      )
        .bind(it.wid, it.chat, `${server}:?`, prep?.dedupe ?? null, prep?.parsed.kind ?? 'unknown', prep?.keys?.pkey ?? null, prep?.keys?.pbase ?? null, now, now)
        .run()
      row = await env.DB.prepare('SELECT * FROM tg_deliveries WHERE sid = ? AND chat = ?').bind(it.wid, it.chat).first<DRow>()
    }
    if (!row) continue
    const mine = row.holder === `vps:${server}` || row.holder === null || row.lease_until < now
    if (it.ok && it.message_id) {
      if (row.state === 'sent' && row.message_id !== it.message_id) dup.push(it.wid)
      // Nhóm đã lên siêu nhóm khi VPS gửi: chuyển khóa sang chat mới trước để bản đồ trả lời đi theo nhóm.
      let chat = row.chat
      if (it.moved_to && it.moved_to !== row.chat) {
        await moveChat(env, row.chat, it.moved_to)
        chat = it.moved_to
      }
      await recordSent(env, row.sid, chat, `vps:${server}`, it.message_id, row.kind, row.pkey, row.pbase, now)
      saved++
    } else if (it.ok === false && it.error === 'release' && row.state === 'pending' && row.holder === `vps:${server}`) {
      // VPS không còn nhóm này (vừa tắt/xóa ở VPS, chưa đồng bộ): nhả chỗ, Worker tự quyết theo cấu hình của nó sau thời gian ân hạn.
      await env.DB.prepare('UPDATE tg_deliveries SET holder = NULL, lease_until = 0, updated = ? WHERE sid = ? AND chat = ?').bind(now, row.sid, row.chat).run()
      saved++
    } else if (it.ok === false && row.state === 'pending' && mine) {
      await env.DB.prepare("UPDATE tg_deliveries SET state = 'failed', error = ?, holder = NULL, updated = ? WHERE sid = ? AND chat = ?").bind(`vps: ${it.error ?? 'failed'}`, now, row.sid, row.chat).run()
      saved++
    }
  }
  return json(200, { ok: true, saved, ...(dup.length > 0 ? { duplicate: dup } : {}) })
}

/** Gửi một lượt giao (Worker đã giữ chỗ): `sent` = đã gửi, `done` = xong mà không gửi (lỗi vĩnh viễn/bỏ), `later` = hẹn thử lại. */
async function sendOne(env: Env, r: TgResolver, fetchFn: typeof fetch, row: DRow & { raw: string; s_created: number }, holder: string, now: number): Promise<'sent' | 'done' | 'later'> {
  const { server, id } = splitGrp(row.grp)
  let route: TgRoute | undefined
  try {
    route = (await r.routes(env, server)).find((x) => x.group === id)
  } catch {
    route = undefined
  }
  if (!route) {
    // Nhóm đã bị xóa/tắt hoặc mất bot sau khi alert tới: không gửi nữa.
    await env.DB.prepare("UPDATE tg_deliveries SET state = 'skipped', error = 'no_route', holder = NULL, updated = ? WHERE sid = ? AND chat = ? AND holder = ?").bind(now, row.sid, row.chat, holder).run()
    return 'done'
  }
  const prep = prepareSignal(row.raw)
  const text = buildMessage(row.raw, prep.parsed, Math.max(0, now - row.s_created))
  if (text === null) {
    await env.DB.prepare("UPDATE tg_deliveries SET state = 'skipped', error = 'unparsed', holder = NULL, updated = ? WHERE sid = ? AND chat = ? AND holder = ?").bind(now, row.sid, row.chat, holder).run()
    return 'done'
  }
  const replyTo = route.reply && row.kind === 'update' ? await replyTarget(env, row.chat, row.sid, row.pkey, row.pbase) : null
  let chat = row.chat
  let out: TgOutcome = await tgSend(fetchFn, route.token, sendPayload({ chat, thread: route.thread }, text, replyTo))
  if (out.kind === 'migrate') {
    const newChat = out.chat
    try {
      await r.migrate(env, server, id, newChat)
    } catch {
      /* phần quản lý tự sửa ở lần Kiểm tra sau; vẫn gửi vào chat mới */
    }
    await moveChat(env, chat, newChat)
    chat = newChat
    out = await tgSend(fetchFn, route.token, sendPayload({ chat, thread: route.thread }, text, replyTo))
  }
  if (out.kind === 'ok') {
    await recordSent(env, row.sid, chat, 'worker', out.messageId, row.kind, row.pkey, row.pbase, now)
    return 'sent'
  }
  if (out.kind === 'fatal' || out.kind === 'migrate') {
    await env.DB.prepare("UPDATE tg_deliveries SET state = 'failed', error = ?, holder = NULL, tries = tries + 1, updated = ? WHERE sid = ? AND chat = ?").bind(out.kind === 'fatal' ? out.error : 'migrate_loop', now, row.sid, chat).run()
    return 'done'
  }
  // retry (429/5xx) hoặc unknown (hết giờ): nhả chỗ, hẹn lần sau. Bên nào giữ chỗ được trước (VPS hay Worker) sẽ gửi lại.
  const after = out.kind === 'retry' ? out.after : backoffSec(row.tries + 1)
  await env.DB.prepare('UPDATE tg_deliveries SET holder = NULL, lease_until = 0, tries = tries + 1, next_at = ?, error = ?, updated = ? WHERE sid = ? AND chat = ? AND holder = ?')
    .bind(now + after, out.error, now, row.sid, chat, holder)
    .run()
  return 'later'
}

/**
 * Worker tự gửi các lượt giao còn treo: chờ đủ `graceSec` kể từ lúc nhận mà chưa ai giữ chỗ (hoặc hợp đồng đã hết hạn).
 * `sid` = chỉ xét một tín hiệu (đường nhanh trong waitUntil). Trả về số tin đã gửi được.
 */
export async function workerSendDue(env: Env, r: TgResolver, fetchFn: typeof fetch, now: number, o: { graceSec: number; max: number; sid?: number }): Promise<number> {
  const rows = (
    await env.DB.prepare(
      `SELECT d.*, s.raw AS raw, s.created AS s_created FROM tg_deliveries d JOIN signals s ON s.id = d.sid
       WHERE d.state = 'pending' AND d.created <= ? AND d.next_at <= ? AND (d.holder IS NULL OR d.lease_until < ?)${o.sid !== undefined ? ' AND d.sid = ?' : ''}
       ORDER BY d.sid ASC LIMIT ?`,
    )
      .bind(...[now - o.graceSec, now, now, ...(o.sid !== undefined ? [o.sid] : []), o.max])
      .all<DRow & { raw: string; s_created: number }>()
  ).results
  let sent = 0
  const holder = randomHolder()
  for (const row of rows) {
    if (now - row.created > TG_MAX_AGE_SEC) {
      await env.DB.prepare("UPDATE tg_deliveries SET state = 'failed', error = 'expired', holder = NULL, updated = ? WHERE sid = ? AND chat = ? AND state = 'pending'").bind(now, row.sid, row.chat).run()
      continue
    }
    if (await olderPending(env, row.chat, row.sid, now)) continue
    const got = await env.DB.prepare(
      "UPDATE tg_deliveries SET holder = ?, lease_until = ?, updated = ? WHERE sid = ? AND chat = ? AND state = 'pending' AND (holder IS NULL OR lease_until < ?) AND next_at <= ? RETURNING sid",
    )
      .bind(holder, now + TG_LEASE_SEC, now, row.sid, row.chat, now, now)
      .first<{ sid: number }>()
    if (!got) continue
    if ((await sendOne(env, r, fetchFn, row, holder, now)) === 'sent') sent++
  }
  return sent
}

/**
 * Đường dự phòng nhanh trong waitUntil của webhook: đợi `waitMs` rồi gửi những chat của tín hiệu `sid` mà sau TG_FAST_GRACE_SEC giây
 * kể từ lúc nhận vẫn chưa ai giữ chỗ (VPS sập / tunnel chết). Hết ngân sách waitUntil thì Cron mỗi phút lo phần còn lại.
 */
export async function fastFailover(env: Env, r: TgResolver, fetchFn: typeof fetch, sid: number, now: number, waitMs = TG_FAST_GRACE_SEC * 1000): Promise<number> {
  try {
    if (waitMs > 0) await new Promise((res) => setTimeout(res, waitMs))
    return await workerSendDue(env, r, fetchFn, now + Math.round(waitMs / 1000), { graceSec: TG_FAST_GRACE_SEC, max: TG_FAST_MAX, sid })
  } catch {
    return 0
  }
}

/** Cron mỗi phút. */
export const cronTelegram = (env: Env, r: TgResolver, fetchFn: typeof fetch, now: number): Promise<number> =>
  workerSendDue(env, r, fetchFn, now, { graceSec: TG_CRON_GRACE_SEC, max: TG_CRON_MAX }).catch(() => 0)

/** Cron dọn hằng ngày. */
export async function cleanupTelegram(env: Env, now: number): Promise<void> {
  try {
    await env.DB.prepare("DELETE FROM tg_deliveries WHERE created < ? AND state <> 'pending'").bind(now - TG_DELIVERIES_KEEP_SEC).run()
    await env.DB.prepare('DELETE FROM tg_deliveries WHERE created < ?').bind(now - TG_DELIVERIES_KEEP_SEC * 2).run()
    await env.DB.prepare('DELETE FROM tg_messages WHERE at < ?').bind(now - TG_MESSAGES_KEEP_SEC).run()
  } catch {
    /* bảng chưa có (chưa chạy migration): bỏ qua */
  }
}
