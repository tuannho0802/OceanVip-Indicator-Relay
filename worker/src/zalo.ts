import { tgSymsOf } from '../../src/shared/telegram'
import { sanitizeSendOpts, sendOptsFields, sendOptsJson, sendOptsOfJson, sendOptsView } from '../../src/shared/send-options'
import { chartStyleJson, chartStyleOf, chartStyleOfJson } from '../../src/shared/chart-style'
import { skipJson, skipOfJson } from '../../src/shared/msg-skip'
import { type TgFormat, type TgTemplates, defaultTgFormat, sanitizeTemplates } from '../../src/shared/tg-format'
import { sanitizeFollow, sanitizeTgSyms } from '../../src/shared/telegram'
import {
  MAX_ZL_BOTS,
  MAX_ZL_GROUPS,
  type ZlCheck,
  type ZlEdit,
  type ZlGroupDoc,
  type ZlPart,
  type ZlRoute,
  checkZlBot,
  checkZlGroup,
  cleanZlToken,
  discoverZlChats,
  normalizeZlPart,
  zlCreateBot,
  zlCreateGroup,
  zlDeleteBot,
  zlDeleteGroup,
  zlRoutesOf,
  zlSendErrorText,
  zlSendText,
  zlTestMessage,
  zlTokenHint,
  zlUpdateBot,
  zlUpdateGroup,
  zlFollowOf,
} from '../../src/shared/zalo'
import type { Ctx, Env } from './handler'

/**
 * Bot + nhóm Zalo trên Worker, theo từng VPS (D1, migration 0017_zalo.sql). Phần Zalo đi cùng bản đồng bộ Telegram (`TgDoc.zl`):
 * worker/src/telegram.ts gọi `readZlPart` / `writeZlPart` trong readTgDoc / writeTgDoc, nên rev và đường /api/telegram dùng chung.
 * Token mã hóa AES-GCM như Telegram (khóa HKDF(SYNC_KEY) riêng cho Zalo, gắn với VPS + ID bot). Không bao giờ trả token cho trình duyệt.
 *
 * Hàm cho zalo-manage (route /api/zl/:server/... tự kiểm quyền như Telegram): zlView, zlCreateBot..., zlCheckBot, zlDiscover, zlCheckGroup, zlTestGroup.
 * Mỗi lần sửa: rev + 1 và báo VPS (qua `changed` do telegram.ts truyền vào, tránh import vòng).
 */

type BotRow = { id: string; name: string; token_enc: string; token_hint: string; updated: number; deleted: number; account_name: string | null; can_join_groups: number | null; check_at: number; check_json: string | null }
type GroupRow = {
  id: string
  name: string
  chat_id: string
  bot: string | null
  enabled: number
  quote_prev: number
  card: number
  need_entry: number
  tpl_json: string | null
  syms_json: string | null
  follow_url: string | null
  /** Loại tin không gửi vào nhóm (JSON mảng, src/shared/msg-skip.ts). NULL = không bỏ gì. D1 0019. */
  skip_json?: string | null
  updated: number
  deleted: number
  check_at: number
  check_json: string | null
  last_seen: number | null
  /** 1 = ảnh chart vị thế kèm tin Entry (0018_chart.sql). */
  chart?: number | null
  /** Kiểu ảnh chart (JSON, src/shared/chart-style.ts). NULL = mặc định. D1 0020. */
  chart_style_json?: string | null
  /** Tùy chọn gửi (JSON, src/shared/send-options.ts). NULL = mặc định. D1 0026. */
  send_opts_json?: string | null
}

const enc = new TextEncoder()
const b64u = (b: Uint8Array): string => {
  let s = ''
  for (const x of b) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const unb64u = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
async function zlKey(env: Env): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(env.SYNC_KEY ?? ''), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('ocean-relay'), info: enc.encode('ocean-zl-token-v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}
export async function encryptZlToken(env: Env, server: string, id: string, token: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`${server}:${id}`) }, await zlKey(env), enc.encode(token))
  return `z1$${b64u(iv)}$${b64u(new Uint8Array(ct))}`
}
export async function decryptZlToken(env: Env, server: string, id: string, stored: string): Promise<string | null> {
  const [tag, iv, ct] = stored.split('$')
  if (tag !== 'z1' || !iv || !ct) return null
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(iv), additionalData: enc.encode(`${server}:${id}`) }, await zlKey(env), unb64u(ct))
    return cleanZlToken(new TextDecoder().decode(pt))
  } catch {
    return null
  }
}

const parseJson = <T>(j: string | null | undefined): T | null => {
  if (!j) return null
  try {
    return JSON.parse(j) as T
  } catch {
    return null
  }
}
const tplOf = (j: string | null): TgTemplates | undefined => (j === null || j === undefined ? undefined : (sanitizeTemplates(parseJson(j)) ?? {}))
const symsOf = (j: string | null): string[] | undefined => (j === null || j === undefined ? undefined : sanitizeTgSyms(parseJson(j)))
const followOfRow = (v: string | null | undefined): string | undefined => (v === null || v === undefined ? undefined : sanitizeFollow(v))

const BOT_COLS = 'id, name, token_enc, token_hint, updated, deleted, account_name, can_join_groups, check_at, check_json'
const GROUP_COLS = 'id, name, chat_id, bot, enabled, quote_prev, card, need_entry, tpl_json, syms_json, follow_url, skip_json, updated, deleted, check_at, check_json, last_seen, chart, chart_style_json, send_opts_json'

async function botRows(env: Env, server: string, all = false): Promise<BotRow[]> {
  return (await env.DB.prepare(`SELECT ${BOT_COLS} FROM zl_bots WHERE server = ?${all ? '' : ' AND deleted = 0'} ORDER BY id`).bind(server).all<BotRow>()).results
}
async function groupRows(env: Env, server: string, all = false): Promise<GroupRow[]> {
  return (await env.DB.prepare(`SELECT ${GROUP_COLS} FROM zl_groups WHERE server = ?${all ? '' : ' AND deleted = 0'} ORDER BY id`).bind(server).all<GroupRow>()).results
}

/**
 * Phần Zalo đầy đủ (token đã giải mã, kèm tombstone). undefined = D1 chưa có bảng Zalo (chưa chạy migration 0017) → coi như Worker chưa biết Zalo,
 * để bản gộp giữ nguyên phần Zalo của VPS. Bot không giải được token thì bỏ khỏi bản (nhập lại token).
 */
export async function readZlPart(env: Env, server: string, now: number): Promise<ZlPart | undefined> {
  let bots: BotRow[]
  let groups: GroupRow[]
  try {
    bots = await botRows(env, server, true)
    groups = await groupRows(env, server, true)
  } catch (e) {
    if (/no such table/i.test(String((e as Error)?.message ?? e))) return undefined
    throw e
  }
  const part: ZlPart = { bots: [], groups: [] }
  for (const b of bots) {
    if (b.deleted) part.bots.push({ id: b.id, name: '', token: '', updated: b.updated, deleted: true })
    else {
      const token = await decryptZlToken(env, server, b.id, b.token_enc)
      if (token) part.bots.push({ id: b.id, name: b.name, token, updated: b.updated })
    }
  }
  for (const g of groups) {
    if (g.deleted) {
      part.groups.push({ id: g.id, name: '', chat_id: '', bot: null, enabled: true, quote_prev: true, card: true, updated: g.updated, deleted: true })
      continue
    }
    const tpl = tplOf(g.tpl_json)
    const syms = symsOf(g.syms_json)
    const follow = followOfRow(g.follow_url)
    const skip = skipOfJson(g.skip_json)
    const chartStyle = chartStyleOfJson(g.chart_style_json)
    part.groups.push({
      id: g.id,
      name: g.name,
      chat_id: g.chat_id,
      bot: g.bot,
      enabled: g.enabled === 1,
      quote_prev: g.quote_prev === 1,
      card: g.card === 1,
      updated: g.updated,
      ...(g.need_entry === 0 ? { need_entry: false as const } : {}),
      ...(tpl !== undefined ? { tpl } : {}),
      ...(syms !== undefined ? { syms } : {}),
      ...(follow !== undefined ? { follow } : {}),
      ...(skip !== undefined ? { skip } : {}),
      chart: g.chart === 1,
      ...(chartStyle !== undefined ? { chart_style: chartStyle } : {}),
      ...sendOptsFields(sendOptsOfJson(g.send_opts_json)),
    })
  }
  return normalizeZlPart(part, now)
}

/** Ghi đè phần Zalo của một VPS (đã chuẩn hóa), giữ kết quả Kiểm tra của bản ghi không đổi token/ID nhóm/bot. Bảng chưa có thì bỏ qua. */
export async function writeZlPart(env: Env, server: string, part: ZlPart): Promise<void> {
  let exBotsList: BotRow[]
  try {
    exBotsList = await botRows(env, server, true)
  } catch (e) {
    if (/no such table/i.test(String((e as Error)?.message ?? e))) return
    throw e
  }
  const exBots = new Map(exBotsList.map((b) => [b.id, b]))
  for (const b of part.bots) {
    const ex = exBots.get(b.id)
    exBots.delete(b.id)
    if (b.deleted) {
      await env.DB.prepare(
        "INSERT INTO zl_bots (server, id, name, token_enc, token_hint, updated, deleted) VALUES (?, ?, '', '', '', ?, 1) ON CONFLICT(server, id) DO UPDATE SET name = '', token_enc = '', token_hint = '', account_name = NULL, can_join_groups = NULL, check_json = NULL, deleted = 1, updated = excluded.updated",
      )
        .bind(server, b.id, b.updated)
        .run()
      continue
    }
    const same = ex && !ex.deleted && (await decryptZlToken(env, server, b.id, ex.token_enc)) === b.token
    if (same) {
      await env.DB.prepare('UPDATE zl_bots SET name = ?, updated = ? WHERE server = ? AND id = ?').bind(b.name, b.updated, server, b.id).run()
      continue
    }
    await env.DB.prepare(
      'INSERT INTO zl_bots (server, id, name, token_enc, token_hint, updated) VALUES (?,?,?,?,?,?) ON CONFLICT(server, id) DO UPDATE SET name = excluded.name, token_enc = excluded.token_enc, token_hint = excluded.token_hint, account_name = NULL, can_join_groups = NULL, updated = excluded.updated, deleted = 0, check_at = 0, check_json = NULL',
    )
      .bind(server, b.id, b.name, await encryptZlToken(env, server, b.id, b.token), zlTokenHint(b.token), b.updated)
      .run()
  }
  // Bot không giải được token không có trong part: giữ nguyên (còn nhập lại token được). Tombstone đã hết hạn: xóa.
  for (const [id, ex] of exBots) if (ex.deleted) await env.DB.prepare('DELETE FROM zl_bots WHERE server = ? AND id = ?').bind(server, id).run()

  const exGroups = new Map((await groupRows(env, server, true)).map((g) => [g.id, g]))
  await env.DB.prepare('UPDATE zl_groups SET deleted = 2 WHERE server = ? AND deleted = 0').bind(server).run()
  for (const g of part.groups) {
    const ex = exGroups.get(g.id)
    exGroups.delete(g.id)
    if (g.deleted) {
      await env.DB.prepare(
        "INSERT INTO zl_groups (server, id, name, chat_id, updated, deleted) VALUES (?, ?, '', '', ?, 1) ON CONFLICT(server, id) DO UPDATE SET name = '', chat_id = '', bot = NULL, check_json = NULL, deleted = 1, updated = excluded.updated",
      )
        .bind(server, g.id, g.updated)
        .run()
      continue
    }
    const reset = !ex || ex.deleted === 1 || ex.chat_id !== g.chat_id || ex.bot !== g.bot
    await env.DB.prepare(
      `INSERT INTO zl_groups (server, id, name, chat_id, bot, enabled, quote_prev, card, need_entry, tpl_json, syms_json, follow_url, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(server, id) DO UPDATE SET name = excluded.name, chat_id = excluded.chat_id, bot = excluded.bot, enabled = excluded.enabled, quote_prev = excluded.quote_prev, card = excluded.card, need_entry = excluded.need_entry, tpl_json = excluded.tpl_json, syms_json = excluded.syms_json, follow_url = excluded.follow_url, updated = excluded.updated, deleted = 0${reset ? ', check_at = 0, check_json = NULL' : ''}`,
    )
      .bind(server, g.id, g.name, g.chat_id, g.bot, g.enabled ? 1 : 0, g.quote_prev ? 1 : 0, g.card ? 1 : 0, g.need_entry === false ? 0 : 1, g.tpl === undefined ? null : JSON.stringify(g.tpl), g.syms === undefined ? null : JSON.stringify(g.syms), g.follow === undefined ? null : g.follow, g.updated)
      .run()
    // Bỏ qua loại tin (msg-skip): câu riêng, không đụng danh sách cột ở trên.
    await env.DB.prepare('UPDATE zl_groups SET skip_json = ? WHERE server = ? AND id = ?').bind(skipJson(g.skip), server, g.id).run()
    // Ảnh chart (chart-capture): bản cũ không gửi `chart` thì giữ công tắc đang có.
    if (g.chart !== undefined) await env.DB.prepare('UPDATE zl_groups SET chart = ? WHERE server = ? AND id = ?').bind(g.chart ? 1 : 0, server, g.id).run()
    // Kiểu ảnh chart (chart-style): bản cũ không gửi `chart_style` thì giữ kiểu đang có.
    if (g.chart_style !== undefined) await env.DB.prepare('UPDATE zl_groups SET chart_style_json = ? WHERE server = ? AND id = ?').bind(chartStyleJson(g.chart_style), server, g.id).run()
    // Tùy chọn gửi (send-options, 0.2.2): bản cũ không gửi thì giữ phần đang có.
    if (sanitizeSendOpts(g) !== undefined) await env.DB.prepare('UPDATE zl_groups SET send_opts_json = ? WHERE server = ? AND id = ?').bind(sendOptsJson(sanitizeSendOpts(g)), server, g.id).run()
  }
  for (const id of exGroups.keys()) await env.DB.prepare('DELETE FROM zl_groups WHERE server = ? AND id = ?').bind(server, id).run()
}

export async function dropServerZl(env: Env, server: string): Promise<void> {
  for (const t of ['zl_bots', 'zl_groups', 'zl_seen']) {
    try {
      await env.DB.prepare(`DELETE FROM ${t} WHERE server = ?`).bind(server).run()
    } catch {
      /* chưa chạy migration 0017 */
    }
  }
}

/** Nhóm Zalo sẽ nhận tín hiệu (đường đẩy dự phòng đọc). Bảng chưa có = không có nhóm. */
export async function zlRoutes(env: Env, server: string, now: number = Math.floor(Date.now() / 1000)): Promise<ZlRoute[]> {
  return zlRoutesOf(await readZlPart(env, server, now))
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Cho zalo-manage

export type ZlDeps = {
  now: number
  fetchFn: typeof fetch
  ctx: Ctx
  /** rev + 1 và báo VPS (telegram.ts: tgChanged). */
  changed: (env: Env, server: string, now: number, ctx: Ctx, fetchFn: typeof fetch) => Promise<number>
  /** Từ khóa/brand/múi giờ của VPS (tin Gửi thử). Vắng = mặc định. */
  format?: () => Promise<TgFormat | undefined>
}
export type ZlResult = { ok: true; [k: string]: unknown } | { ok: false; status: number; error: string }

const MIGRATE_HINT = 'Worker chưa có bảng Zalo: chạy migration D1 0017_zalo.sql (wrangler d1 migrations apply) rồi thử lại.'

export async function zlView(env: Env, server: string): Promise<Record<string, unknown>> {
  let bots: BotRow[]
  let groups: GroupRow[]
  try {
    bots = await botRows(env, server)
    groups = await groupRows(env, server)
  } catch (e) {
    if (/no such table/i.test(String((e as Error)?.message ?? e))) return { bots: [], groups: [], limits: { bots: MAX_ZL_BOTS, groups: MAX_ZL_GROUPS }, error: MIGRATE_HINT }
    throw e
  }
  const used = new Map<string, number>()
  for (const g of groups) if (g.bot) used.set(g.bot, (used.get(g.bot) ?? 0) + 1)
  const okTok = new Map<string, boolean>()
  for (const b of bots) okTok.set(b.id, (await decryptZlToken(env, server, b.id, b.token_enc)) !== null)
  return {
    limits: { bots: MAX_ZL_BOTS, groups: MAX_ZL_GROUPS },
    bots: bots.map((b) => ({
      id: b.id,
      name: b.name,
      token_hint: b.token_hint,
      account_name: b.account_name,
      can_join_groups: b.can_join_groups === null ? null : b.can_join_groups === 1,
      groups: used.get(b.id) ?? 0,
      check: parseJson<ZlCheck>(b.check_json),
      token_ok: okTok.get(b.id) === true,
    })),
    groups: groups.map((g) => groupView(g)),
  }
}

function groupView(g: GroupRow): Record<string, unknown> {
  const syms = symsOf(g.syms_json)
  return {
    id: g.id,
    name: g.name,
    chat_id: g.chat_id,
    bot: g.bot,
    enabled: g.enabled === 1,
    quote_prev: g.quote_prev === 1,
    card: g.card === 1,
    need_entry: g.need_entry !== 0,
    tpl: tplOf(g.tpl_json) ?? {},
    syms: tgSymsOf(syms === undefined ? {} : { syms }),
    syms_default: syms === undefined,
    follow: zlFollowOf({ follow: followOfRow(g.follow_url) }),
    follow_default: followOfRow(g.follow_url) === undefined,
    skip: skipOfJson(g.skip_json) ?? [],
    check: parseJson<ZlCheck>(g.check_json),
    last_seen: g.last_seen,
    chart: g.chart === 1,
    chart_style: chartStyleOf(chartStyleOfJson(g.chart_style_json)),
    ...sendOptsView(sendOptsOfJson(g.send_opts_json), 'zl'),
  }
}

async function apply(env: Env, server: string, d: ZlDeps, fn: (p: ZlPart) => ZlEdit): Promise<ZlResult> {
  const cur = await readZlPart(env, server, d.now)
  if (!cur) return { ok: false, status: 503, error: MIGRATE_HINT }
  const r = fn(cur)
  if (!r.ok) return r
  if (r.changed) {
    await writeZlPart(env, server, normalizeZlPart(r.part, d.now))
    await d.changed(env, server, d.now, d.ctx, d.fetchFn)
  }
  return { ok: true, id: r.id, changed: r.changed, ...(r.unassigned !== undefined ? { unassigned: r.unassigned } : {}) }
}

export const zlCreateBotW = (env: Env, server: string, b: Record<string, unknown>, d: ZlDeps) => apply(env, server, d, (p) => zlCreateBot(p, b, d.now))
export const zlUpdateBotW = (env: Env, server: string, id: string, b: Record<string, unknown>, d: ZlDeps) => apply(env, server, d, (p) => zlUpdateBot(p, id, b, d.now))
export const zlDeleteBotW = (env: Env, server: string, id: string, d: ZlDeps) => apply(env, server, d, (p) => zlDeleteBot(p, id, d.now))
export const zlCreateGroupW = (env: Env, server: string, b: Record<string, unknown>, d: ZlDeps) => apply(env, server, d, (p) => zlCreateGroup(p, b, d.now))
export const zlUpdateGroupW = (env: Env, server: string, id: string, b: Record<string, unknown>, d: ZlDeps) => apply(env, server, d, (p) => zlUpdateGroup(p, id, b, d.now))
export const zlDeleteGroupW = (env: Env, server: string, id: string, d: ZlDeps) => apply(env, server, d, (p) => zlDeleteGroup(p, id, d.now))

async function liveBot(env: Env, server: string, id: string): Promise<{ row: BotRow; token: string | null } | null> {
  const row = await env.DB.prepare(`SELECT ${BOT_COLS} FROM zl_bots WHERE server = ? AND id = ? AND deleted = 0`).bind(server, id).first<BotRow>()
  return row ? { row, token: await decryptZlToken(env, server, id, row.token_enc) } : null
}
const liveGroup = (env: Env, server: string, id: string) => env.DB.prepare(`SELECT ${GROUP_COLS} FROM zl_groups WHERE server = ? AND id = ? AND deleted = 0`).bind(server, id).first<GroupRow>()
const RETYPE = 'Không giải được token đã lưu (SYNC_KEY của Worker đã đổi). Nhập lại token cho bot này.'

/** Kiểm tra bot (getMe). Không gửi tin. */
export async function zlCheckBot(env: Env, server: string, id: string, d: ZlDeps): Promise<ZlResult> {
  const b = await liveBot(env, server, id)
  if (!b) return { ok: false, status: 404, error: 'Không có bot Zalo này.' }
  if (!b.token) return { ok: false, status: 400, error: RETYPE }
  const check = await checkZlBot(d.fetchFn, b.token, d.now)
  const join = check.bot?.can_join_groups
  await env.DB.prepare('UPDATE zl_bots SET check_at = ?, check_json = ?, account_name = COALESCE(?, account_name), can_join_groups = COALESCE(?, can_join_groups) WHERE server = ? AND id = ? AND token_enc = ?')
    .bind(check.at, JSON.stringify(check), check.bot?.name ?? null, join === undefined || join === null ? null : join ? 1 : 0, server, id, b.row.token_enc)
    .run()
  return { ok: true, check }
}

/** "Lấy ID nhóm" (getUpdates). Không gửi tin. */
export async function zlDiscover(env: Env, server: string, id: string, d: ZlDeps): Promise<ZlResult> {
  const b = await liveBot(env, server, id)
  if (!b) return { ok: false, status: 404, error: 'Không có bot Zalo này.' }
  if (!b.token) return { ok: false, status: 400, error: RETYPE }
  const r = await discoverZlChats(d.fetchFn, b.token)
  if (!r.ok) return { ok: false, status: r.webhook ? 409 : 502, error: r.error }
  const known = new Map((await groupRows(env, server)).map((g) => [g.chat_id, g]))
  for (const c of r.chats) {
    await env.DB.prepare(
      'INSERT INTO zl_seen (server, chat_id, bot, chat_type, from_name, text, at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(server, chat_id) DO UPDATE SET bot = excluded.bot, chat_type = excluded.chat_type, from_name = excluded.from_name, text = excluded.text, at = excluded.at',
    )
      .bind(server, c.chat_id, id, c.chat_type, c.from_name, c.text, d.now)
      .run()
    await env.DB.prepare('UPDATE zl_groups SET last_seen = ? WHERE server = ? AND chat_id = ? AND deleted = 0').bind(d.now, server, c.chat_id).run()
  }
  const chats = r.chats.map((c) => {
    const g = known.get(c.chat_id)
    return { ...c, saved: g ? { id: g.id, name: g.name } : null }
  })
  return { ok: true, chats, hint: chats.length === 0 ? 'Chưa thấy tin nào. Thêm bot vào nhóm, gõ "@Tên bot id" trong nhóm rồi bấm lại.' : '' }
}

/** Kiểm tra nhóm: không gửi tin (Zalo không có getChat). */
export async function zlCheckGroup(env: Env, server: string, id: string, d: ZlDeps): Promise<ZlResult> {
  const g = await liveGroup(env, server, id)
  if (!g) return { ok: false, status: 404, error: 'Không có nhóm Zalo này.' }
  const b = g.bot ? await liveBot(env, server, g.bot) : null
  if (b && !b.token) return { ok: false, status: 400, error: RETYPE }
  const seen = await env.DB.prepare('SELECT at FROM zl_seen WHERE server = ? AND chat_id = ?').bind(server, g.chat_id).first<{ at: number }>()
  const check = await checkZlGroup(d.fetchFn, b?.token ?? null, g.chat_id, seen?.at ?? null, d.now)
  await env.DB.prepare('UPDATE zl_groups SET check_at = ?, check_json = ? WHERE server = ? AND id = ? AND deleted = 0').bind(check.at, JSON.stringify(check), server, id).run()
  const row = await liveGroup(env, server, id)
  return { ok: true, check, group: row ? groupView(row) : null }
}

/** Gửi thử một tin vào nhóm (tính vào hạn mức tin hàng tháng của bot). */
export async function zlTestGroup(env: Env, server: string, id: string, d: ZlDeps): Promise<ZlResult> {
  const g = await liveGroup(env, server, id)
  if (!g) return { ok: false, status: 404, error: 'Không có nhóm Zalo này.' }
  if (!g.bot) return { ok: false, status: 400, error: 'Nhóm này chưa gán bot Zalo. Chọn bot rồi bấm Gửi thử.' }
  const b = await liveBot(env, server, g.bot)
  if (!b) return { ok: false, status: 400, error: 'Bot của nhóm này không còn. Chọn bot khác.' }
  if (!b.token) return { ok: false, status: 400, error: RETYPE }
  const fmt = (await d.format?.()) ?? defaultTgFormat()
  const out = await zlSendText(d.fetchFn, b.token, g.chat_id, zlTestMessage(g.name, fmt.brand, d.now, fmt.tz))
  if (out.kind === 'ok') {
    await env.DB.prepare('UPDATE zl_groups SET last_seen = ? WHERE server = ? AND id = ?').bind(d.now, server, id).run()
    return { ok: true, sent: true }
  }
  return { ok: false, status: 502, error: zlSendErrorText(out.error) }
}

export type { ZlGroupDoc }
