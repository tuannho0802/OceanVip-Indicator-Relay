import { pickReaction, reactAllowed, tgReact } from '../../src/shared/send-options'
import {
  TG_CRON_GRACE_SEC,
  TG_DEDUPE_SEC,
  TG_DELIVERIES_KEEP_SEC,
  TG_ENTRY_RECHECK_SEC,
  TG_NO_ENTRY,
  TG_FAST_GRACE_SEC,
  TG_LEASE_SEC,
  TG_MAX_AGE_SEC,
  TG_MESSAGES_KEEP_SEC,
  TG_ORDER_WAIT_SEC,
  type TgOutcome,
  type TgRoute,
  backoffSec,
  prepareSignal,
  routeSend,
  sanitizeTgItems,
  symbolAllowed,
  tgEligible,
} from '../../src/shared/telegram-push'
import { formatSignal } from '../../src/shared/tg-format'
import { TG_SKIP_KIND, signalSkipped } from '../../src/shared/msg-skip'
import { type DedupCand, type DedupCfg, TG_DUP, dedupOf, findDup, sameEntry } from '../../src/shared/sig-dedup'
import type { EntrySignal } from '../../src/shared/parse'
import type { Env } from './handler'
import { json } from './http'
import { readVsPart } from './telegram'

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
  /** 1 = tin cập nhật chỉ gửi khi nhóm đã có tin Entry của cùng lệnh (công tắc của nhóm lúc nhận alert). */
  anchor: number
  error?: string | null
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

/** Lọc trùng giá (0.2.3) của một VPS: cài đặt chung VPS ⇄ Worker (TgDoc.vs, khóa dedupOn/dedupTol/dedupMin). Lỗi đọc = mặc định. */
async function dedupCfgOf(env: Env, server: string): Promise<DedupCfg> {
  try {
    return dedupOf((await readVsPart(env, server))?.v as Record<string, unknown> | undefined)
  } catch {
    return dedupOf(undefined)
  }
}

/** Server của một `grp` (`<servers.id>:<mã chat>`). */
const serverOfGrp = (grp: string): string => splitGrp(grp).server

/**
 * Lọc trùng giá phía Worker (src/shared/sig-dedup.ts): tín hiệu vào lệnh `sid` có trùng một tín hiệu vào lệnh ĐÃ GIỮ, đến trước, đã giao
 * cho cùng VPS `server` không. "Đã giữ" = chưa có lượt giao nào của VPS đó bị bỏ vì trùng (tg_deliveries.error = dup_signal), nên không cần
 * bảng mới. VPS đã báo tín hiệu này là trùng (lượt giao dup_signal của VPS này) cũng tính là trùng. Trả số tín hiệu được giữ, hoặc null.
 */
export async function workerDupOf(env: Env, server: string, sid: number, p: EntrySignal, created: number, cfg: DedupCfg): Promise<number | null> {
  if (!cfg.on) return null
  const own = (await env.DB.prepare('SELECT grp FROM tg_deliveries WHERE sid = ? AND error = ? LIMIT 50').bind(sid, TG_DUP).all<{ grp: string }>()).results
  if (own.some((x) => serverOfGrp(x.grp) === server)) return sid
  const win = cfg.min * 60
  const rows = (
    await env.DB.prepare(
      'SELECT s.id AS id, s.created AS created, s.raw AS raw FROM signals s JOIN deliveries d ON d.sid = s.id AND d.server = ? ' +
        'WHERE s.id < ? AND s.id > ? AND s.created >= ? AND s.created <= ? ORDER BY s.id DESC LIMIT 100',
    )
      .bind(server, sid, sid - 1000, created - win, created + 1)
      .all<{ id: number; created: number; raw: string }>()
  ).results
  const cands: DedupCand[] = []
  for (const r of rows) {
    const q = prepareSignal(r.raw).parsed
    if (q.kind !== 'entry' || q.symbol !== p.symbol || q.side !== p.side || !sameEntry(q.entry, p.entry, cfg.tol)) continue
    cands.push({ id: r.id, at: r.created, symbol: q.symbol, side: q.side, entry: q.entry, tf: q.tf })
  }
  if (cands.length === 0) return null
  const ids = cands.map((c) => c.id)
  const dropped = new Set(
    (await env.DB.prepare(`SELECT sid, grp FROM tg_deliveries WHERE error = ? AND sid IN (${ids.map(() => '?').join(',')})`).bind(TG_DUP, ...ids).all<{ sid: number; grp: string }>()).results
      .filter((x) => serverOfGrp(x.grp) === server)
      .map((x) => x.sid),
  )
  return findDup({ at: created, symbol: p.symbol, side: p.side, entry: p.entry }, cands.filter((c) => !dropped.has(c.id)), cfg)?.id ?? null
}

/**
 * Tin cập nhật của một tín hiệu đã hủy vì trùng giá (ở chat này): tín hiệu vào lệnh gần nhất cùng vị thế (pkey; thiếu Entry thì pbase và chỉ
 * khi không có tín hiệu vào lệnh nào được giữ) có lượt giao bị bỏ vì dup_signal.
 */
async function updateOfDup(env: Env, chat: string, sid: number, keys: { pkey: string | null; pbase: string } | null, now: number): Promise<boolean> {
  if (!keys) return false
  if (keys.pkey) {
    const r = await env.DB.prepare("SELECT error FROM tg_deliveries WHERE chat = ? AND kind = 'entry' AND pkey = ? AND sid < ? ORDER BY sid DESC LIMIT 1").bind(chat, keys.pkey, sid).first<{ error: string | null }>()
    return r?.error === TG_DUP
  }
  const rows = (await env.DB.prepare("SELECT error FROM tg_deliveries WHERE chat = ? AND kind = 'entry' AND pbase = ? AND sid < ? AND created >= ? LIMIT 50").bind(chat, keys.pbase, sid, now - 7 * 86400).all<{ error: string | null }>()).results
  return rows.length > 0 && rows.every((x) => x.error === TG_DUP)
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
    if (routes.length === 0) continue
    // Lọc trùng giá (0.2.3): tín hiệu vào lệnh đến sau trùng giá một tín hiệu đã giữ của VPS này -> mọi lượt giao của VPS này thành `skipped`.
    const dcfg = await dedupCfgOf(env, server)
    let dupEntry = false
    if (dcfg.on && prep.parsed.kind === 'entry') {
      try {
        dupEntry = (await workerDupOf(env, server, sid, prep.parsed, now, dcfg)) !== null
      } catch {
        dupEntry = false
      }
    }
    for (const rt of routes) {
      if (seen.has(rt.chat) || !symbolAllowed(rt, symbol)) continue
      seen.add(rt.chat)
      if (prep.dedupe) {
        const dup = await env.DB.prepare('SELECT 1 AS x FROM tg_deliveries WHERE chat = ? AND dkey = ? AND created >= ? AND sid <> ? LIMIT 1').bind(rt.chat, prep.dedupe, now - TG_DEDUPE_SEC, sid).first()
        if (dup) continue
      }
      // Nhóm tắt loại tin này (msg-skip): vẫn tạo lượt giao nhưng ở trạng thái `skipped` ngay từ đầu. Worker là bên quyết duy nhất khi có
      // lượt giao: VPS xin giữ chỗ thì nhận `skipped` (không tự gửi một mình như khi Worker không biết nhóm), dự phòng cũng không gửi.
      const skip = signalSkipped(rt, raw, prep.parsed)
      let dup = dupEntry
      if (!dup && dcfg.on && prep.parsed.kind === 'update') {
        try {
          dup = await updateOfDup(env, rt.chat, sid, prep.keys, now)
        } catch {
          dup = false
        }
      }
      await env.DB.prepare(
        'INSERT OR IGNORE INTO tg_deliveries (sid, chat, grp, dkey, kind, pkey, pbase, state, error, holder, lease_until, tries, next_at, created, updated, anchor) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, 0, 0, ?, ?, ?)',
      )
        .bind(sid, rt.chat, grpOf(server, rt.group), prep.dedupe, prep.parsed.kind, prep.keys?.pkey ?? null, prep.keys?.pbase ?? null, dup || skip ? 'skipped' : 'pending', dup ? TG_DUP : skip ? TG_SKIP_KIND : null, now, now, prep.parsed.kind === 'update' && rt.needEntry !== false ? 1 : 0)
        .run()
      n++
    }
  }
  return n
}

/** Mọi chat ID nhóm này từng dùng (nhóm lên siêu nhóm thì đổi chat ID nhưng tin Entry cũ vẫn là mốc). */
async function groupChats(env: Env, chat: string, grp: string | null): Promise<string[]> {
  const out = new Set<string>([chat])
  if (grp) for (const r of (await env.DB.prepare('SELECT DISTINCT chat FROM tg_deliveries WHERE grp = ? LIMIT 20').bind(grp).all<{ chat: string }>()).results) out.add(r.chat)
  return [...out]
}

/** message_id của tin vào lệnh cùng vị thế đã gửi trước đó ở chat (nhóm) này (để trả lời), hoặc null. */
export async function replyTarget(env: Env, chat: string, sid: number, pkey: string | null, pbase: string | null, grp: string | null = null): Promise<number | null> {
  const chats = await groupChats(env, chat, grp)
  const q = chats.map(() => '?').join(',')
  if (pkey) {
    const a = await env.DB.prepare(`SELECT message_id FROM tg_messages WHERE chat IN (${q}) AND pkey = ? AND sid < ? ORDER BY sid DESC LIMIT 1`).bind(...chats, pkey, sid).first<{ message_id: number }>()
    if (a) return a.message_id
  }
  if (pbase) {
    const b = await env.DB.prepare(`SELECT message_id FROM tg_messages WHERE chat IN (${q}) AND pbase = ? AND sid < ? ORDER BY sid DESC LIMIT 1`).bind(...chats, pbase, sid).first<{ message_id: number }>()
    if (b) return b.message_id
  }
  return null
}

/**
 * Mốc Entry của một tin cập nhật: `ok` (có tin Entry đã gửi, kèm message_id; hoặc nhóm không yêu cầu mốc), `wait` (tin Entry của cùng lệnh
 * còn đang chờ gửi), `none` (không có / Entry đã hỏng hẳn: bỏ tin cập nhật).
 */
export async function entryAnchor(env: Env, row: Pick<DRow, 'sid' | 'chat' | 'grp' | 'kind' | 'pkey' | 'pbase' | 'anchor'>): Promise<{ state: 'ok'; reply: number | null } | { state: 'wait' } | { state: 'none' }> {
  if (row.kind !== 'update') return { state: 'ok', reply: null }
  const reply = await replyTarget(env, row.chat, row.sid, row.pkey, row.pbase, row.grp)
  if (reply !== null || !row.anchor) return { state: 'ok', reply }
  if (!row.pkey && !row.pbase) return { state: 'none' }
  const chats = await groupChats(env, row.chat, row.grp)
  const q = chats.map(() => '?').join(',')
  const pending = await env.DB.prepare(
    `SELECT 1 AS x FROM tg_deliveries WHERE chat IN (${q}) AND kind = 'entry' AND state = 'pending' AND sid < ? AND ${row.pkey ? 'pkey = ?' : 'pbase = ?'} LIMIT 1`,
  )
    .bind(...chats, row.sid, (row.pkey ?? row.pbase) as string)
    .first()
  return pending ? { state: 'wait' } : { state: 'none' }
}

const skipNoEntry = (env: Env, row: Pick<DRow, 'sid' | 'chat'>, now: number) =>
  env.DB.prepare("UPDATE tg_deliveries SET state = 'skipped', error = ?, holder = NULL, lease_until = 0, updated = ? WHERE sid = ? AND chat = ? AND state = 'pending'").bind(TG_NO_ENTRY, now, row.sid, row.chat).run()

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

/** Khóa bảng kv ghi "chat cũ đã lên siêu nhóm thành chat mới" (không cần migration). */
const moveKey = (chat: string): string => `tgmove:${chat}`

/**
 * Nhóm đã lên siêu nhóm: đổi chat_id trong các bảng của đường đẩy (lượt giao + bản đồ trả lời) để tin sau vẫn trả lời được tin cũ,
 * và ghi lại bí danh chat cũ → chat mới: VPS vẫn giữ chỗ/báo kết quả theo khóa CŨ cho các tín hiệu đang chờ (tg_outbox của VPS
 * không đổi khóa). Thiếu bí danh thì Worker trả `unknown`, VPS tự gửi một mình trong khi Worker cũng gửi lượt đã chuyển sang chat mới = TRÙNG.
 */
async function moveChat(env: Env, oldChat: string, newChat: string): Promise<void> {
  await env.DB.prepare('UPDATE OR IGNORE tg_deliveries SET chat = ? WHERE chat = ?').bind(newChat, oldChat).run()
  await env.DB.prepare('UPDATE OR IGNORE tg_messages SET chat = ? WHERE chat = ?').bind(newChat, oldChat).run()
  try {
    await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(moveKey(oldChat), newChat).run()
  } catch {
    /* thiếu bí danh chỉ làm VPS gửi một mình như trước, không được làm hỏng việc gửi */
  }
}

/** Lượt giao của (tín hiệu, chat); không có thì theo bí danh chat cũ → chat mới (nhóm đã lên siêu nhóm, tối đa 3 bước). */
async function findRow(env: Env, sid: number, chat: string): Promise<DRow | null> {
  let c = chat
  for (let hop = 0; hop < 4; hop++) {
    const row = await env.DB.prepare('SELECT * FROM tg_deliveries WHERE sid = ? AND chat = ?').bind(sid, c).first<DRow>()
    if (row) return row
    const next = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(moveKey(c)).first<{ v: string }>()
    if (!next || next.v === c || next.v === chat) return null
    c = next.v
  }
  return null
}

/** Kiểm VPS này có phải là VPS đích của tín hiệu không (chỉ VPS đích mới được giữ chỗ/báo kết quả cho tín hiệu đó). */
const isTarget = async (env: Env, sid: number, server: string): Promise<boolean> =>
  (await env.DB.prepare('SELECT 1 AS x FROM deliveries WHERE sid = ? AND server = ?').bind(sid, server).first()) !== null

/**
 * Webhook lập lượt giao Telegram trong waitUntil, SAU khi đã bắt đầu đẩy về VPS (đường nóng). VPS nhanh có thể xin giữ chỗ trước khi lượt kịp ghi.
 * Khi đó (tín hiệu còn trẻ hơn chừng này giây) claim tự lập lượt cho tín hiệu đó rồi xét lại, thay vì trả 'unknown' (VPS sẽ gửi một mình,
 * mất đường dự phòng). planTelegram an toàn khi chạy hai lần (INSERT OR IGNORE theo (sid, chat)).
 */
export const TG_PLAN_ON_CLAIM_SEC = 60

async function planOnClaim(env: Env, r: TgResolver, sid: number, now: number): Promise<void> {
  const sig = await env.DB.prepare('SELECT raw, created FROM signals WHERE id = ?').bind(sid).first<{ raw: string; created: number }>()
  if (!sig || now - sig.created > TG_PLAN_ON_CLAIM_SEC) return
  const targets = (await env.DB.prepare('SELECT server FROM deliveries WHERE sid = ?').bind(sid).all<{ server: string }>()).results.map((x) => x.server)
  await planTelegram(env, r, sid, sig.raw, targets, sig.created)
}

/**
 * Lưới an toàn cho đường nóng: webhook lập lượt Telegram trong waitUntil; nếu lần đó lỗi (D1 chập chờn, waitUntil bị cắt) mà VPS cũng
 * không xin giữ chỗ (VPS sập), tín hiệu sẽ không bao giờ có lượt giao = mất tin Telegram. Cron mỗi phút lập lượt cho các tín hiệu còn trẻ
 * hơn TG_PLAN_ON_CLAIM_SEC mà chưa có lượt nào. Cùng giới hạn tuổi với planOnClaim: VPS nhận 'unknown' (tự gửi một mình) chỉ khi tín hiệu đã
 * quá tuổi này hoặc Worker không có nhóm nào cho nó, nên Cron không bao giờ lập lượt cho tín hiệu VPS đã tự gửi (không gửi trùng).
 * Tín hiệu không có nhóm nào thì lập lại vô hại (INSERT OR IGNORE, không ghi gì). Trả số tín hiệu đã lập thêm được lượt.
 */
export async function planMissed(env: Env, r: TgResolver, now: number, max = 20): Promise<number> {
  let n = 0
  try {
    const rows = (
      await env.DB.prepare(
        'SELECT s.id, s.raw, s.created FROM signals s WHERE s.id > (SELECT COALESCE(MAX(id), 0) FROM signals) - 200 AND s.created >= ? AND NOT EXISTS (SELECT 1 FROM tg_deliveries d WHERE d.sid = s.id) ORDER BY s.id LIMIT ?',
      )
        .bind(now - TG_PLAN_ON_CLAIM_SEC, max)
        .all<{ id: number; raw: string; created: number }>()
    ).results
    for (const sig of rows) {
      const targets = (await env.DB.prepare('SELECT server FROM deliveries WHERE sid = ?').bind(sig.id).all<{ server: string }>()).results.map((x) => x.server)
      if (targets.length === 0) continue
      try {
        if ((await planTelegram(env, r, sig.id, sig.raw, targets, sig.created)) > 0) n++
      } catch {
        /* lỗi một tín hiệu không chặn các tín hiệu khác */
      }
    }
  } catch {
    /* bảng chưa có (chưa chạy migration): bỏ qua */
  }
  return n
}

/** `POST /api/tg/claim` (VPS giữ chỗ trước khi gửi). `r` = nguồn nhóm để tự lập lượt khi VPS tới trước (xem TG_PLAN_ON_CLAIM_SEC). */
export async function claimForVps(env: Env, server: string, body: unknown, now: number, r?: TgResolver): Promise<Response> {
  const items = sanitizeTgItems((body as { items?: unknown } | null)?.items)
  const holder = `vps:${server}`
  const results: Record<string, unknown>[] = []
  const planned = new Set<number>()
  for (const it of items) {
    const base = { wid: it.wid, chat: it.chat }
    if (!(await isTarget(env, it.wid, server))) {
      results.push({ ...base, grant: false, state: 'unknown' })
      continue
    }
    // Thứ tự giữ nguyên (xem WORKFLOW-SPEC.md): tìm dòng theo chat VPS gửi, kể cả theo bí danh khi nhóm lên siêu nhóm, TRƯỚC;
    // chỉ khi không thấy mới lập lượt tại chỗ, rồi tìm lại cũng qua bí danh (tránh lập dòng thứ hai cho nhóm đã đổi chat id = gửi trùng).
    let row = await findRow(env, it.wid, it.chat)
    if (!row && r && !planned.has(it.wid)) {
      planned.add(it.wid)
      try {
        await planOnClaim(env, r, it.wid, now)
      } catch {
        /* lập lượt lỗi: xử lý như Worker không biết chat này */
      }
      row = await findRow(env, it.wid, it.chat)
    }
    if (!row) {
      // Worker không biết chat này cho tín hiệu này (nhóm chỉ có ở VPS / chưa đồng bộ): VPS tự gửi một mình, không có dự phòng.
      results.push({ ...base, grant: false, state: 'unknown' })
      continue
    }
    if (row.state !== 'pending') {
      // `reason`: lý do bỏ (no_entry / skip_kind) để VPS ghi đúng và hiện đúng trên giao diện.
      results.push({ ...base, grant: false, state: row.state, ...(row.message_id ? { message_id: row.message_id } : {}), ...(row.state === 'skipped' && row.error ? { reason: row.error } : {}) })
      continue
    }
    if (row.next_at > now || (await olderPending(env, row.chat, row.sid, now))) {
      results.push({ ...base, grant: false, state: 'wait', retry_at: Math.max(row.next_at, now + 2) })
      continue
    }
    const anchor = await entryAnchor(env, row)
    if (anchor.state === 'wait') {
      results.push({ ...base, grant: false, state: 'wait', retry_at: now + TG_ENTRY_RECHECK_SEC })
      continue
    }
    if (anchor.state === 'none') {
      await skipNoEntry(env, row, now)
      results.push({ ...base, grant: false, state: 'skipped', reason: TG_NO_ENTRY })
      continue
    }
    const got = await env.DB.prepare(
      "UPDATE tg_deliveries SET holder = ?, lease_until = ?, updated = ? WHERE sid = ? AND chat = ? AND state = 'pending' AND (holder IS NULL OR holder = ? OR lease_until < ?) RETURNING sid",
    )
      .bind(holder, now + TG_LEASE_SEC, now, it.wid, row.chat, holder, now)
      .first<{ sid: number }>()
    if (!got) {
      results.push({ ...base, grant: false, state: 'held' })
      continue
    }
    results.push({ ...base, grant: true, lease_until: now + TG_LEASE_SEC, reply_to: anchor.reply })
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
    let row = await findRow(env, it.wid, it.chat)
    if (!row && it.ok === false && it.error === TG_DUP) {
      // VPS hủy tín hiệu vì trùng giá trước khi Worker kịp lập lượt giao: ghi sẵn lượt `skipped` để lập lượt sau (INSERT OR IGNORE) không thành `pending`.
      const sig = await env.DB.prepare('SELECT raw FROM signals WHERE id = ?').bind(it.wid).first<{ raw: string }>()
      const prep = sig ? prepareSignal(sig.raw) : null
      await env.DB.prepare(
        "INSERT OR IGNORE INTO tg_deliveries (sid, chat, grp, dkey, kind, pkey, pbase, state, error, holder, lease_until, tries, next_at, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, 'skipped', ?, NULL, 0, 0, 0, ?, ?)",
      )
        .bind(it.wid, it.chat, `${server}:?`, prep?.dedupe ?? null, prep?.parsed.kind ?? 'unknown', prep?.keys?.pkey ?? null, prep?.keys?.pbase ?? null, TG_DUP, now, now)
        .run()
      saved++
      continue
    }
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
    } else if (it.ok === false && it.error === TG_DUP && row.state === 'pending') {
      // VPS hủy tín hiệu vì trùng giá (0.2.3): không bên nào gửi lượt này nữa (kể cả khi Worker đang giữ chỗ và chưa gửi).
      await env.DB.prepare("UPDATE tg_deliveries SET state = 'skipped', error = ?, holder = NULL, lease_until = 0, updated = ? WHERE sid = ? AND chat = ? AND state = 'pending'").bind(TG_DUP, now, row.sid, row.chat).run()
      saved++
    } else if (it.ok === false && it.error === TG_NO_ENTRY && row.state === 'pending' && mine) {
      // VPS bỏ tin cập nhật vì nhóm chưa có tin Entry làm mốc (nhóm chỉ có ở VPS / công tắc của VPS).
      await skipNoEntry(env, row, now)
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
  const anchor = await entryAnchor(env, row)
  if (anchor.state === 'wait') {
    // Tin Entry của lệnh này còn đang chờ gửi: nhả chỗ, xem lại sau (không gửi tin cập nhật trước tin Entry).
    await env.DB.prepare("UPDATE tg_deliveries SET holder = NULL, lease_until = 0, next_at = ?, error = 'wait_entry', updated = ? WHERE sid = ? AND chat = ? AND holder = ?")
      .bind(now + TG_ENTRY_RECHECK_SEC, now, row.sid, row.chat, holder)
      .run()
    return 'later'
  }
  if (anchor.state === 'none') {
    await skipNoEntry(env, row, now)
    return 'done'
  }
  const prep = prepareSignal(row.raw)
  const text = formatSignal(row.raw, prep.parsed, Math.max(0, now - row.s_created), route, row.s_created)
  if (text === null) {
    await env.DB.prepare("UPDATE tg_deliveries SET state = 'skipped', error = 'unparsed', holder = NULL, updated = ? WHERE sid = ? AND chat = ? AND holder = ?").bind(now, row.sid, row.chat, holder).run()
    return 'done'
  }
  const replyTo = route.reply && row.kind === 'update' ? anchor.reply : null
  let chat = row.chat
  let out: TgOutcome = await routeSend(fetchFn, route, chat, text, row.raw, prep.parsed, replyTo)
  if (out.kind === 'migrate') {
    const newChat = out.chat
    try {
      await r.migrate(env, server, id, newChat)
    } catch {
      /* phần quản lý tự sửa ở lần Kiểm tra sau; vẫn gửi vào chat mới */
    }
    await moveChat(env, chat, newChat)
    chat = newChat
    out = await routeSend(fetchFn, route, chat, text, row.raw, prep.parsed, replyTo)
  }
  if (out.kind === 'ok') {
    await recordSent(env, row.sid, chat, 'worker', out.messageId, row.kind, row.pkey, row.pbase, now)
    // Tự thả emoji (send-options 0.2.2 Beta): bên nào gửi tin thì bên đó thả, nên VPS và Worker không thả trùng. Lỗi không ảnh hưởng tin.
    if (route.react && route.react.length > 0 && route.channel !== 'zl' && reactAllowed(row.raw, prep.parsed, route.fmt)) {
      const emoji = pickReaction(route.react)
      if (emoji) {
        const rr = await tgReact(fetchFn, route.token, chat, out.messageId, emoji).catch(() => null)
        if (rr && !rr.ok) console.log(JSON.stringify({ ev: 'tg_react_fail', chat, error: rr.error.slice(0, 120) }))
      }
    }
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
