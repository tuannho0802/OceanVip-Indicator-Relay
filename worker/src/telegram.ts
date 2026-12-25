import { SERVER_ID_RE } from '../../src/shared/connect'
import { signBody } from '../../src/shared/hmac'
import {
  MAX_TG_BOTS,
  MAX_TG_CHATS,
  TG_ID_RE,
  TG_TOMBSTONE_SEC,
  type TgCheck,
  type TgDoc,
  type TgRoute,
  botIdOfToken,
  checkTgBot,
  checkTgChat,
  cleanTgName,
  cleanToken,
  mergeTgDocs,
  newTgId,
  normalizeChatId,
  normalizeTgDoc,
  sameTgDoc,
  followOf,
  parseFollowInput,
  parseTgSymsInput,
  sameTgSyms,
  sanitizeTgDoc,
  sanitizeFollow,
  sanitizeTgSyms,
  tgRoutesOf,
  tgSymsOf,
  tokenHint,
} from '../../src/shared/telegram'
import { type HealthCfg, sanitizeHealthCfg } from '../../src/shared/health'
import {
  type TgFormat,
  type TgTemplates,
  applyFormatEdit,
  DEFAULT_TG_BRAND,
  applyTemplateEdit,
  defaultTgFormat,
  previewTemplate,
  sameTemplates,
  sanitizeTemplates,
  sanitizeTgFormat,
  tgFormatMeta,
} from '../../src/shared/tg-format'
import { serverKey, serverOrigin } from './deliver'
import { parseSendOptsInput, sameSendOpts, sanitizeSendOpts, sendOptsFields, sendOptsJson, sendOptsOfJson, sendOptsView } from '../../src/shared/send-options'
import { chartStyleJson, chartStyleOf, chartStyleOfJson, parseChartStyleInput, sameChartStyle } from '../../src/shared/chart-style'
import { parseSkipInput, sameSkip, skipJson, skipOfJson } from '../../src/shared/msg-skip'
import { healthView, tgHealthRoute } from './health'
import type { Ctx, Env } from './handler'
import { json } from './http'
import { dropServerZl, readZlPart, writeZlPart } from './zalo'
import { type PfPart, sanitizePfPart } from '../../src/shared/profit-cfg'
import { type VsPart, sanitizeVsPart } from '../../src/shared/vps-settings'

/**
 * Bot + nhóm Telegram trên Worker, theo từng VPS (Server ID). Worker giữ BẢN CHÍNH; bản cài trên VPS đồng bộ hai chiều (xem docs/TELEGRAM.md):
 *  - VPS: GET /api/telegram (tải bản của Worker), PUT /api/telegram (gửi bản của VPS, Worker gộp theo từng bản ghi rồi trả bản đã gộp);
 *    /api/pull trả kèm `tg_rev`.
 *  - Trang quản lý: /api/tg/... (Admin, hoặc chủ VPS). Mỗi lần đổi → rev + 1 và báo VPS (POST {vps}/api/tg/notify, ký HMAC) để VPS tải ngay.
 *
 * Token lưu mã hóa AES-GCM trong D1, khóa = HKDF(SYNC_KEY), gắn với (VPS, ID bot): lộ D1 không lộ token. Không bao giờ trả token cho trình duyệt.
 */
export type Actor = { id: number; role: 'admin' | 'user'; username: string }
type Deps = { now: number; fetchFn: typeof fetch; ctx: Ctx }

type BotRow = { id: string; name: string; token_enc: string; token_hint: string; username: string | null; bot_user_id: number | null; updated: number; deleted: number; check_at: number; check_json: string | null }
type ChatRow = {
  id: string
  name: string
  chat_id: string
  bot: string | null
  reply_prev: number
  enabled: number
  updated: number
  deleted: number
  chat_type: string | null
  title: string | null
  check_at: number
  check_json: string | null
  tpl_json: string | null
  need_entry: number
  /** Symbol gửi Telegram (JSON mảng; `[]` = mọi symbol). NULL = chưa từng đặt: mặc định chỉ XAUUSD. */
  syms_json: string | null
  /** Link theo dõi ở dải cuối ảnh tổng kết lợi nhuận ('' = không vẽ). NULL = mặc định. Ảnh do VPS vẽ; Worker chỉ lưu và đồng bộ. */
  follow_url: string | null
  /** Loại tin không gửi vào nhóm (JSON mảng, src/shared/msg-skip.ts). NULL = chưa từng đặt (không bỏ gì). D1 0019. */
  skip_json?: string | null
  /** 1 = nhóm nhận ảnh chart vị thế kèm tin Entry (migration 0018_chart.sql). */
  chart?: number | null
  /** Kiểu ảnh chart của nhóm (JSON, src/shared/chart-style.ts). NULL = mặc định. D1 0020. */
  chart_style_json?: string | null
  /** Tùy chọn gửi (JSON, src/shared/send-options.ts). NULL = mặc định. D1 0026. */
  send_opts_json?: string | null
}

const err = (code: number, error: string, message: string): Response => json(code, { ok: false, error, message })
const parseTpl = (j: string | null): TgTemplates | undefined => {
  if (j === null || j === undefined) return undefined
  try {
    return sanitizeTemplates(JSON.parse(j)) ?? {}
  } catch {
    return {}
  }
}
const parseSyms = (j: string | null | undefined): string[] | undefined => {
  if (j === null || j === undefined) return undefined
  try {
    return sanitizeTgSyms(JSON.parse(j))
  } catch {
    return undefined
  }
}
const flag = (v: unknown): boolean | null => (v === true || v === 1 ? true : v === false || v === 0 ? false : null)
const parseCheck = (j: string | null): TgCheck | null => {
  if (!j) return null
  try {
    return JSON.parse(j) as TgCheck
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Mã hóa token

const enc = new TextEncoder()
const b64u = (b: Uint8Array): string => {
  let s = ''
  for (const x of b) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const unb64u = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

async function tokenKey(env: Env): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(env.SYNC_KEY ?? ''), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('ocean-relay'), info: enc.encode('ocean-tg-token-v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

export async function encryptToken(env: Env, server: string, id: string, token: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(`${server}:${id}`) }, await tokenKey(env), enc.encode(token))
  return `g1$${b64u(iv)}$${b64u(new Uint8Array(ct))}`
}

/** null = không giải được (SYNC_KEY đã đổi, hoặc dữ liệu hỏng). */
export async function decryptToken(env: Env, server: string, id: string, stored: string): Promise<string | null> {
  const [tag, iv, ct] = stored.split('$')
  if (tag !== 'g1' || !iv || !ct) return null
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(iv), additionalData: enc.encode(`${server}:${id}`) }, await tokenKey(env), unb64u(ct))
    return cleanToken(new TextDecoder().decode(pt))
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Đọc / ghi D1

const stamp = (now: number, prev?: number) => Math.max(now, (prev ?? 0) + 1)

async function botRows(env: Env, server: string, all = false): Promise<BotRow[]> {
  return (await env.DB.prepare(`SELECT id, name, token_enc, token_hint, username, bot_user_id, updated, deleted, check_at, check_json FROM tg_bots WHERE server = ?${all ? '' : ' AND deleted = 0'} ORDER BY id`).bind(server).all<BotRow>()).results
}
async function chatRows(env: Env, server: string, all = false): Promise<ChatRow[]> {
  return (await env.DB.prepare(`SELECT id, name, chat_id, bot, reply_prev, enabled, updated, deleted, chat_type, title, check_at, check_json, tpl_json, need_entry, syms_json, follow_url, skip_json, chart, chart_style_json, send_opts_json FROM tg_chats WHERE server = ?${all ? '' : ' AND deleted = 0'} ORDER BY id`).bind(server).all<ChatRow>()).results
}
const botRow = (env: Env, server: string, id: string) =>
  env.DB.prepare('SELECT id, name, token_enc, token_hint, username, bot_user_id, updated, deleted, check_at, check_json FROM tg_bots WHERE server = ? AND id = ? AND deleted = 0').bind(server, id).first<BotRow>()
const chatRow = (env: Env, server: string, id: string) =>
  env.DB.prepare('SELECT id, name, chat_id, bot, reply_prev, enabled, updated, deleted, chat_type, title, check_at, check_json, tpl_json, need_entry, syms_json, follow_url, skip_json, chart, chart_style_json, send_opts_json FROM tg_chats WHERE server = ? AND id = ? AND deleted = 0').bind(server, id).first<ChatRow>()

// Cấu hình cảnh báo sức khỏe (đi cùng bản đồng bộ Telegram): lưu ở bảng kv, khóa `hcfg:<server>` (không cần migration). Xem health.ts.
export const healthCfgKey = (server: string): string => `hcfg:${server}`
export async function readHealthCfg(env: Env, server: string): Promise<HealthCfg | undefined> {
  const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(healthCfgKey(server)).first<{ v: string }>()
  if (!r) return undefined
  try {
    return sanitizeHealthCfg(JSON.parse(r.v)) ?? undefined
  } catch {
    return undefined
  }
}
export async function writeHealthCfg(env: Env, server: string, cfg: HealthCfg): Promise<void> {
  await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(healthCfgKey(server), JSON.stringify(cfg)).run()
}

// Ảnh tổng kết + cài đặt chung của VPS (bản 0.1.7, worker-parity): bảng kv, khóa `pfpart:<server>` / `vspart:<server>` (không cần migration).
// Giá trị là phần đồng bộ "mỗi trường một mốc sửa" (src/shared/stamped.ts), y như bản VPS gửi lên.
export const pfPartKey = (server: string): string => `pfpart:${server}`
export const vsPartKey = (server: string): string => `vspart:${server}`
async function readKv<T>(env: Env, k: string, fn: (v: unknown) => T | undefined): Promise<T | undefined> {
  const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first<{ v: string }>()
  if (!r) return undefined
  try {
    return fn(JSON.parse(r.v))
  } catch {
    return undefined
  }
}
const writeKv = async (env: Env, k: string, v: unknown): Promise<void> => {
  await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, JSON.stringify(v)).run()
}
export const readPfPart = (env: Env, server: string): Promise<PfPart | undefined> => readKv(env, pfPartKey(server), sanitizePfPart)
export const writePfPart = (env: Env, server: string, p: PfPart): Promise<void> => writeKv(env, pfPartKey(server), p)
export const readVsPart = (env: Env, server: string): Promise<VsPart | undefined> => readKv(env, vsPartKey(server), sanitizeVsPart)
export const writeVsPart = (env: Env, server: string, p: VsPart): Promise<void> => writeKv(env, vsPartKey(server), p)

/** Có thay đổi ngoài các đường /api/tg/... sẵn có (vd cấu hình cảnh báo): rev + 1 và báo VPS tải bản mới. */
export async function tgChanged(env: Env, server: string, now: number, ctx: Ctx, fetchFn: typeof fetch): Promise<number> {
  const rev = await bumpRev(env, server, now)
  ctx.waitUntil(pushTgNotify(env, server, rev, now, fetchFn))
  return rev
}

/** Bản đầy đủ (token đã giải mã, kèm tombstone). Bot không giải được token thì bỏ khỏi bản (VPS sẽ thiếu bot đó tới khi nhập lại token). */
/** `sync = false`: bỏ phần ảnh tổng kết / cài đặt chung (đường đẩy tín hiệu, cảnh báo chỉ cần bot + nhóm; khỏi đọc logo mỗi tín hiệu). */
export async function readTgDoc(env: Env, server: string, now: number, sync = true): Promise<TgDoc> {
  const bots = await botRows(env, server, true)
  const chats = await chatRows(env, server, true)
  const doc: TgDoc = { v: 1, bots: [], chats: [] }
  const health = await readHealthCfg(env, server)
  if (health) doc.health = health
  for (const b of bots) {
    if (b.deleted) doc.bots.push({ id: b.id, name: '', token: '', updated: b.updated, deleted: true })
    else {
      const token = await decryptToken(env, server, b.id, b.token_enc)
      if (token) doc.bots.push({ id: b.id, name: b.name, token, updated: b.updated })
    }
  }
  for (const c of chats) {
    doc.chats.push(
      c.deleted
        ? { id: c.id, name: '', chat_id: '', bot: null, reply_prev: true, enabled: true, updated: c.updated, deleted: true }
        : (() => {
            const tpl = parseTpl(c.tpl_json)
            const syms = parseSyms(c.syms_json)
            const follow = c.follow_url === null || c.follow_url === undefined ? undefined : sanitizeFollow(c.follow_url)
            const skip = skipOfJson(c.skip_json)
            const chartStyle = chartStyleOfJson(c.chart_style_json)
            return {
              id: c.id,
              name: c.name,
              chat_id: c.chat_id,
              bot: c.bot,
              reply_prev: c.reply_prev === 1,
              enabled: c.enabled === 1,
              updated: c.updated,
              ...(c.need_entry === 0 ? { need_entry: false as const } : {}),
              ...(tpl !== undefined ? { tpl } : {}),
              ...(syms !== undefined ? { syms } : {}),
              ...(follow !== undefined ? { follow } : {}),
              ...(skip !== undefined ? { skip } : {}),
              chart: c.chart === 1,
              ...(chartStyle !== undefined ? { chart_style: chartStyle } : {}),
              ...sendOptsFields(sendOptsOfJson(c.send_opts_json)),
            }
          })(),
    )
  }
  const fmt = await readFormat(env, server)
  if (fmt) doc.fmt = fmt
  // Bot + nhóm Zalo (worker/src/zalo.ts). D1 chưa chạy migration 0017 → vắng (gộp sẽ giữ phần Zalo của VPS).
  const zl = await readZlPart(env, server, now)
  if (zl) doc.zl = zl
  if (sync) {
    const pf = await readPfPart(env, server)
    if (pf) doc.pf = pf
    const vs = await readVsPart(env, server)
    if (vs) doc.vs = vs
  }
  return normalizeTgDoc(doc, now)
}

/** Từ khóa/brand/múi giờ đã lưu của VPS (undefined = mặc định). Cho tin Gửi thử của Zalo. */
export const tgFormatOf = (env: Env, server: string): Promise<TgFormat | undefined> => readFormat(env, server)

/** Tên thương hiệu của VPS (mục từ khóa Telegram, mặc định OCEAN VIP): đầu tin cảnh báo, thay cho chữ "Ocean Relay". */
export async function tgBrand(env: Env, server: string): Promise<string> {
  return (await readFormat(env, server))?.brand || DEFAULT_TG_BRAND
}

/** Từ khóa + múi giờ đã lưu của một VPS (undefined = chưa từng sửa: mặc định). */
async function readFormat(env: Env, server: string): Promise<TgFormat | undefined> {
  const r = await env.DB.prepare('SELECT fmt_json FROM tg_state WHERE server = ?').bind(server).first<{ fmt_json: string | null }>()
  if (!r?.fmt_json) return undefined
  try {
    return sanitizeTgFormat(JSON.parse(r.fmt_json))
  } catch {
    return undefined
  }
}
async function writeFormat(env: Env, server: string, fmt: TgFormat): Promise<void> {
  await env.DB.prepare('INSERT INTO tg_state (server, rev, fmt_json) VALUES (?, 0, ?) ON CONFLICT(server) DO UPDATE SET fmt_json = excluded.fmt_json').bind(server, JSON.stringify(fmt)).run()
}

/** Ghi đè bản của một VPS bằng `doc` (đã chuẩn hóa), giữ kết quả Kiểm tra của bản ghi không đổi token/chat ID/bot. */
async function writeTgDoc(env: Env, server: string, doc: TgDoc): Promise<void> {
  if (doc.health) await writeHealthCfg(env, server, doc.health)
  const exBots = new Map((await botRows(env, server, true)).map((b) => [b.id, b]))
  for (const b of doc.bots) {
    const ex = exBots.get(b.id)
    exBots.delete(b.id)
    if (b.deleted) {
      await env.DB.prepare(
        "INSERT INTO tg_bots (server, id, name, token_enc, token_hint, updated, deleted) VALUES (?, ?, '', '', '', ?, 1) ON CONFLICT(server, id) DO UPDATE SET name = '', token_enc = '', token_hint = '', username = NULL, check_json = NULL, deleted = 1, updated = excluded.updated",
      )
        .bind(server, b.id, b.updated)
        .run()
      continue
    }
    const same = ex && !ex.deleted && (await decryptToken(env, server, b.id, ex.token_enc)) === b.token
    if (same) {
      await env.DB.prepare('UPDATE tg_bots SET name = ?, updated = ? WHERE server = ? AND id = ?').bind(b.name, b.updated, server, b.id).run()
      continue
    }
    await env.DB.prepare(
      'INSERT INTO tg_bots (server, id, name, token_enc, token_hint, bot_user_id, updated) VALUES (?,?,?,?,?,?,?) ON CONFLICT(server, id) DO UPDATE SET name = excluded.name, token_enc = excluded.token_enc, token_hint = excluded.token_hint, bot_user_id = excluded.bot_user_id, username = NULL, updated = excluded.updated, deleted = 0, check_at = 0, check_json = NULL',
    )
      .bind(server, b.id, b.name, await encryptToken(env, server, b.id, b.token), tokenHint(b.token), botIdOfToken(b.token), b.updated)
      .run()
  }
  // Bot không giải được token không có trong doc: giữ nguyên (đừng xóa vì người dùng còn nhập lại token được).
  for (const [id, ex] of exBots) if (ex.deleted) await env.DB.prepare('DELETE FROM tg_bots WHERE server = ? AND id = ?').bind(server, id).run()

  const exChats = new Map((await chatRows(env, server, true)).map((c) => [c.id, c]))
  // Giải phóng chat_id trước (chỉ mục UNIQUE), rồi ghi lại từng dòng.
  await env.DB.prepare('UPDATE tg_chats SET deleted = 2 WHERE server = ? AND deleted = 0').bind(server).run()
  for (const c of doc.chats) {
    const ex = exChats.get(c.id)
    exChats.delete(c.id)
    if (c.deleted) {
      await env.DB.prepare(
        "INSERT INTO tg_chats (server, id, name, chat_id, updated, deleted) VALUES (?, ?, '', '', ?, 1) ON CONFLICT(server, id) DO UPDATE SET name = '', chat_id = '', bot = NULL, check_json = NULL, deleted = 1, updated = excluded.updated",
      )
        .bind(server, c.id, c.updated)
        .run()
      continue
    }
    const reset = !ex || ex.deleted === 1 || ex.chat_id !== c.chat_id || ex.bot !== c.bot
    // `tpl` vắng (bản gộp từ VPS cũ, không bên nào có mẫu): giữ cột cũ.
    const tplJson = c.tpl !== undefined ? JSON.stringify(c.tpl) : (ex?.tpl_json ?? null)
    // `syms` vắng (VPS bản cũ): giữ danh sách symbol đang có.
    const symsJson = c.syms !== undefined ? JSON.stringify(c.syms) : (ex?.syms_json ?? null)
    const followUrl = c.follow !== undefined ? c.follow : (ex?.follow_url ?? null)
    await env.DB.prepare(
      `INSERT INTO tg_chats (server, id, name, chat_id, bot, reply_prev, enabled, updated, tpl_json, need_entry, syms_json, follow_url) VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(server, id) DO UPDATE SET name = excluded.name, chat_id = excluded.chat_id, bot = excluded.bot, reply_prev = excluded.reply_prev, enabled = excluded.enabled, updated = excluded.updated, tpl_json = excluded.tpl_json, need_entry = excluded.need_entry, syms_json = excluded.syms_json, follow_url = excluded.follow_url, deleted = 0${reset ? ', check_at = 0, check_json = NULL, chat_type = NULL, title = NULL' : ''}`,
    )
      .bind(server, c.id, c.name, c.chat_id, c.bot, c.reply_prev ? 1 : 0, c.enabled ? 1 : 0, c.updated, tplJson, c.need_entry === false ? 0 : 1, symsJson, followUrl)
      .run()
    // Bỏ qua loại tin (msg-skip): câu riêng; `skip` vắng (VPS bản cũ) thì giữ cột đang có.
    if (c.skip !== undefined) await env.DB.prepare('UPDATE tg_chats SET skip_json = ? WHERE server = ? AND id = ?').bind(skipJson(c.skip), server, c.id).run()
    // Ảnh chart (chart-capture): VPS bản cũ không gửi `chart` thì giữ công tắc đang có.
    if (c.chart !== undefined) await env.DB.prepare('UPDATE tg_chats SET chart = ? WHERE server = ? AND id = ?').bind(c.chart ? 1 : 0, server, c.id).run()
    // Kiểu ảnh chart (chart-style): VPS bản cũ không gửi `chart_style` thì giữ kiểu đang có.
    if (c.chart_style !== undefined) await env.DB.prepare('UPDATE tg_chats SET chart_style_json = ? WHERE server = ? AND id = ?').bind(chartStyleJson(c.chart_style), server, c.id).run()
    // Tùy chọn gửi (send-options, 0.2.2): VPS bản cũ không gửi thì giữ phần đang có.
    if (sanitizeSendOpts(c) !== undefined) await env.DB.prepare('UPDATE tg_chats SET send_opts_json = ? WHERE server = ? AND id = ?').bind(sendOptsJson(sanitizeSendOpts(c)), server, c.id).run()
  }
  for (const id of exChats.keys()) await env.DB.prepare('DELETE FROM tg_chats WHERE server = ? AND id = ?').bind(server, id).run()
  if (doc.fmt) await writeFormat(env, server, doc.fmt)
  // VPS đời cũ không gửi `zl`: giữ phần Zalo đang có.
  if (doc.zl) await writeZlPart(env, server, doc.zl)
  // VPS đời cũ không gửi `pf` / `vs`: giữ phần đang có.
  if (doc.pf) await writePfPart(env, server, doc.pf)
  if (doc.vs) await writeVsPart(env, server, doc.vs)
}

async function tgRev(env: Env, server: string): Promise<{ rev: number; fetched_rev: number } | null> {
  return env.DB.prepare('SELECT rev, fetched_rev FROM tg_state WHERE server = ?').bind(server).first<{ rev: number; fetched_rev: number }>()
}

/** Tăng rev sau mỗi thay đổi. */
async function bumpRev(env: Env, server: string, now: number): Promise<number> {
  const r = await env.DB.prepare('INSERT INTO tg_state (server, rev, changed) VALUES (?, 1, ?) ON CONFLICT(server) DO UPDATE SET rev = tg_state.rev + 1, changed = excluded.changed RETURNING rev')
    .bind(server, now)
    .first<{ rev: number }>()
  return r?.rev ?? 0
}

/** Rev để kèm vào /api/pull (null = VPS chưa có cấu hình Telegram nào trên Worker). */
export async function tgPullRev(env: Env, server: string): Promise<number | null> {
  return (await tgRev(env, server))?.rev ?? null
}

/** Báo VPS vừa đổi (một lần, không thử lại: hụt thì VPS thấy `tg_rev` mới ở lần kéo bù kế tiếp). */
export async function pushTgNotify(env: Env, server: string, rev: number, now: number, fetchFn: typeof fetch): Promise<boolean> {
  if (!env.SYNC_KEY) return false
  const origin = await serverOrigin(env, server)
  if (!origin) return false
  const key = await serverKey(env, server)
  const body = JSON.stringify({ rev })
  try {
    const res = await fetchFn(`${origin}/api/tg/notify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ocean-ts': String(now), 'x-ocean-sig': await signBody(key, now, body) },
      body,
      signal: AbortSignal.timeout(4000),
    })
    await res.body?.cancel()
    return res.ok
  } catch {
    return false
  }
}

/** Dọn khi xóa hẳn một VPS. */
export async function dropServerTg(env: Env, server: string): Promise<void> {
  await env.DB.prepare('DELETE FROM tg_bots WHERE server = ?').bind(server).run()
  await env.DB.prepare('DELETE FROM tg_chats WHERE server = ?').bind(server).run()
  await env.DB.prepare('DELETE FROM tg_state WHERE server = ?').bind(server).run()
  await env.DB.prepare('DELETE FROM kv WHERE k IN (?, ?, ?, ?)').bind(healthCfgKey(server), `hstate:${server}`, pfPartKey(server), vsPartKey(server)).run()
  await dropServerZl(env, server)
}

/** Các chat sẽ nhận tín hiệu của một VPS (đang bật, có bot, token giải được). Dành cho đường đẩy dự phòng từ Worker. */
export async function tgRoutes(env: Env, server: string, now: number = Math.floor(Date.now() / 1000)): Promise<TgRoute[]> {
  return tgRoutesOf(await readTgDoc(env, server, now, false))
}

/** Nhóm đã lên supergroup (Telegram trả migrate_to_chat_id khi gửi): đổi chat ID, rev + 1. Dành cho đường đẩy tín hiệu. */
export async function tgMigrateChat(env: Env, server: string, id: string, newChatId: string, now: number = Math.floor(Date.now() / 1000)): Promise<void> {
  await migrateChat(env, server, id, newChatId, now)
}

/** true = đã đổi chat ID. */
async function migrateChat(env: Env, server: string, id: string, newChatId: string, now: number): Promise<boolean> {
  const ex = await chatRow(env, server, id)
  const n = normalizeChatId(newChatId)
  if (!ex || !n || n === ex.chat_id) return false
  const taken = await env.DB.prepare('SELECT 1 AS x FROM tg_chats WHERE server = ? AND chat_id = ? AND deleted = 0').bind(server, n).first()
  if (taken) return false
  await env.DB.prepare('UPDATE tg_chats SET chat_id = ?, updated = ? WHERE server = ? AND id = ?').bind(n, stamp(now, ex.updated), server, id).run()
  await bumpRev(env, server, now)
  return true
}

// ---------------------------------------------------------------------------------------------------------------------------------
// VPS ⇄ Worker (đã xác thực khóa riêng của VPS ở handler.ts)

export async function tgSyncRoute(req: Request, env: Env, server: string, now: number): Promise<Response> {
  if (req.method === 'GET') {
    const doc = await readTgDoc(env, server, now)
    const st = await tgRev(env, server)
    const rev = st?.rev ?? 0
    if (st && st.fetched_rev !== rev) await env.DB.prepare('UPDATE tg_state SET fetched_rev = ? WHERE server = ?').bind(rev, server).run()
    return json(200, { rev, doc })
  }
  if (req.method === 'PUT') {
    const raw = await req.text()
    // Bản có ảnh tổng kết kèm logo (tối đa ~400 KB dạng base64) lớn hơn hẳn phần bot/nhóm.
    if (raw.length > 1024 * 1024) return json(413, { error: 'too_large' })
    let b: { base_rev?: unknown; doc?: unknown }
    try {
      b = JSON.parse(raw) as typeof b
    } catch {
      return json(400, { error: 'bad_json' })
    }
    const incoming = sanitizeTgDoc(b.doc)
    const cur = await readTgDoc(env, server, now)
    const merged = mergeTgDocs(cur, incoming, now)
    let rev = (await tgRev(env, server))?.rev ?? 0
    // D1 chưa có bảng Zalo (chưa chạy migration 0017): phần Zalo không lưu được nên đừng tính là thay đổi.
    const cmpMerged = cur.zl ? merged : { ...merged, zl: undefined }
    if (!sameTgDoc(cmpMerged, cur, now) || rev === 0) {
      await writeTgDoc(env, server, merged)
      rev = await bumpRev(env, server, now)
    }
    await env.DB.prepare('UPDATE tg_state SET fetched_rev = ? WHERE server = ?').bind(rev, server).run()
    return json(200, { rev, doc: await readTgDoc(env, server, now) })
  }
  return json(405, { error: 'method_not_allowed' })
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Trang quản lý

export type ServerRow = { id: string; name: string | null; owner: number | null; locked: number; owner_name: string | null; owner_locked: number | null; seen: number }

async function manageable(env: Env, actor: Actor): Promise<ServerRow[]> {
  const base = "SELECT s.id, s.name, s.owner, s.locked, s.seen, us.username AS owner_name, us.locked AS owner_locked FROM servers s LEFT JOIN users us ON us.id = s.owner WHERE s.id <> ''"
  const st = env.DB.prepare(actor.role === 'admin' ? `${base} ORDER BY s.created DESC, s.seen DESC LIMIT 200` : `${base} AND s.owner = ? ORDER BY s.created DESC, s.seen DESC LIMIT 200`)
  return (await (actor.role === 'admin' ? st : st.bind(actor.id)).all<ServerRow>()).results
}

/** VPS mà người dùng được quản lý (chủ hoặc admin); null = không có / không được. Dùng chung cho các trang theo VPS (parity.ts). */
export async function serverFor(env: Env, actor: Actor, id: string): Promise<ServerRow | null> {
  if (!SERVER_ID_RE.test(id)) return null
  const s = await env.DB.prepare('SELECT s.id, s.name, s.owner, s.locked, s.seen, us.username AS owner_name, us.locked AS owner_locked FROM servers s LEFT JOIN users us ON us.id = s.owner WHERE s.id = ?')
    .bind(id)
    .first<ServerRow>()
  if (!s || (actor.role !== 'admin' && s.owner !== actor.id)) return null
  return s
}

async function view(env: Env, server: string): Promise<Record<string, unknown>> {
  const bots = await botRows(env, server)
  const chats = await chatRows(env, server)
  const st = await tgRev(env, server)
  const used = new Map<string, number>()
  for (const c of chats) if (c.bot) used.set(c.bot, (used.get(c.bot) ?? 0) + 1)
  const out = []
  for (const b of bots.sort((a, z) => a.name.localeCompare(z.name))) {
    out.push({
      id: b.id,
      name: b.name,
      token_hint: b.token_hint,
      username: b.username,
      bot_user_id: b.bot_user_id,
      chats: used.get(b.id) ?? 0,
      check: parseCheck(b.check_json),
      token_ok: (await decryptToken(env, server, b.id, b.token_enc)) !== null,
    })
  }
  return {
    sync: { mode: 'worker', rev: st?.rev ?? 0, fetched_rev: st?.fetched_rev ?? 0, vps_synced: (st?.fetched_rev ?? 0) >= (st?.rev ?? 0) },
    limits: { bots: MAX_TG_BOTS, chats: MAX_TG_CHATS },
    fmt: (await readFormat(env, server)) ?? defaultTgFormat(),
    fmt_meta: tgFormatMeta(),
    bots: out,
    chats: chats
      .sort((a, z) => a.name.localeCompare(z.name))
      .map((c) => ({
        id: c.id,
        name: c.name,
        chat_id: c.chat_id,
        bot: c.bot,
        reply_prev: c.reply_prev === 1,
        enabled: c.enabled === 1,
        need_entry: c.need_entry !== 0,
        chat_type: c.chat_type,
        title: c.title,
        check: parseCheck(c.check_json),
        tpl: parseTpl(c.tpl_json) ?? {},
        syms: tgSymsOf({ syms: parseSyms(c.syms_json) } as { syms?: string[] }),
        syms_default: parseSyms(c.syms_json) === undefined,
        follow: followOf({ follow: c.follow_url === null || c.follow_url === undefined ? undefined : sanitizeFollow(c.follow_url) }),
        follow_default: c.follow_url === null || c.follow_url === undefined,
        skip: skipOfJson(c.skip_json) ?? [],
        chart: c.chart === 1,
        chart_style: chartStyleOf(chartStyleOfJson(c.chart_style_json)),
        ...sendOptsView(sendOptsOfJson(c.send_opts_json), 'tg'),
      })),
  }
}

async function chatConflict(env: Env, server: string, chatId: string, exceptId: string): Promise<string | null> {
  const ex = await env.DB.prepare('SELECT c.name, b.name AS bot_name FROM tg_chats c LEFT JOIN tg_bots b ON b.server = c.server AND b.id = c.bot AND b.deleted = 0 WHERE c.server = ? AND c.chat_id = ? AND c.deleted = 0 AND c.id <> ?')
    .bind(server, chatId, exceptId)
    .first<{ name: string; bot_name: string | null }>()
  if (!ex) return null
  return `Chat ID ${chatId} đã có trong danh sách ("${ex.name}"${ex.bot_name ? `, bot "${ex.bot_name}"` : ''}). Mỗi nhóm chỉ gắn một bot: sửa dòng đó thay vì thêm mới.`
}

async function tokenTaken(env: Env, server: string, token: string, exceptId: string): Promise<string | null> {
  for (const b of await botRows(env, server)) {
    if (b.id === exceptId || b.token_hint !== tokenHint(token)) continue
    if ((await decryptToken(env, server, b.id, b.token_enc)) === token) return `Token này đã được lưu với tên "${b.name}".`
  }
  return null
}

async function count(env: Env, table: 'tg_bots' | 'tg_chats', server: string): Promise<number> {
  return (await env.DB.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE server = ? AND deleted = 0`).bind(server).first<{ c: number }>())?.c ?? 0
}

/** /api/tg (danh sách VPS) và /api/tg/:server/... */
export async function tgRoute(req: Request, env: Env, parts: string[], actor: Actor, readBody: () => Promise<Record<string, unknown> | null>, deps: Deps): Promise<Response> {
  const m = req.method
  const { now } = deps
  if (parts.length === 2) {
    if (m !== 'GET') return err(405, 'method_not_allowed', 'Phương thức không hợp lệ')
    const servers = await manageable(env, actor)
    const out = []
    for (const s of servers) {
      const st = await tgRev(env, s.id)
      out.push({
        id: s.id,
        name: s.name || s.id,
        owner_name: actor.role === 'admin' ? s.owner_name : null,
        locked: s.locked === 1 || s.owner_locked === 1,
        bots: await count(env, 'tg_bots', s.id),
        chats: await count(env, 'tg_chats', s.id),
        vps_synced: (st?.fetched_rev ?? 0) >= (st?.rev ?? 0),
      })
    }
    return json(200, { now, servers: out, crypto: Boolean(env.SYNC_KEY) })
  }
  const server = parts[2] ?? ''
  const s = await serverFor(env, actor, server)
  if (!s) return err(404, 'no_server', 'Không có VPS này')
  const kind = parts[3]
  const id = parts[4]
  const act = parts[5]
  // Cảnh báo sức khỏe hệ thống (health.ts): /api/tg/:server/health (GET, PATCH) và /health/test (POST).
  if (kind === 'health') return tgHealthRoute(req, env, server, s.locked === 1 || s.owner_locked === 1, id, readBody, deps)
  if (parts.length > 6 || (id !== undefined && !TG_ID_RE.test(id))) return err(404, 'not_found', 'Không tìm thấy')
  if (parts.length === 3 && m === 'GET') return json(200, { now, server: { id: s.id, name: s.name || s.id }, ...(await view(env, server)), health: await healthView(env, server, now) })

  const locked = s.locked === 1 || s.owner_locked === 1
  if (locked && !(act === 'check' && m === 'POST')) return err(403, 'server_locked', 'VPS hoặc tài khoản chủ VPS đang bị Admin khóa')
  if (!env.SYNC_KEY) return err(503, 'sync_disabled', 'Worker chưa có secret SYNC_KEY (cần để mã hóa token). Admin thêm SYNC_KEY ở Cloudflare Dashboard → Workers & Pages → ocean-relay → Settings → Variables and Secrets.')

  const changed = async (r: Record<string, unknown>): Promise<Response> => {
    const rev = await bumpRev(env, server, now)
    deps.ctx.waitUntil(pushTgNotify(env, server, rev, now, deps.fetchFn))
    return json(200, { ok: true, rev, ...r })
  }

  let body: Record<string, unknown> = {}
  if (m === 'POST' || m === 'PATCH') {
    const b = await readBody()
    if (!b) return err(400, 'bad_json', 'Dữ liệu gửi lên không đọc được')
    body = b
  }

  if (kind === 'preview' && parts.length === 4 && m === 'POST') {
    const r = previewTemplate(body, (await readFormat(env, server)) ?? defaultTgFormat(), now)
    return r.ok ? json(200, r) : err(400, 'bad_template', r.error)
  }
  if (kind === 'format' && parts.length === 4 && m === 'PATCH') {
    const stored = await readFormat(env, server)
    const cur = stored ?? defaultTgFormat()
    const r = applyFormatEdit(cur, body, stamp(now, stored?.updated))
    if (!r.ok) return err(400, 'bad_format', r.error)
    if (stored && JSON.stringify({ ...r.value, updated: 0 }) === JSON.stringify({ ...cur, updated: 0 })) return json(200, { ok: true, changed: false, fmt: cur })
    await writeFormat(env, server, r.value)
    return changed({ changed: true, fmt: r.value })
  }
  if (kind === 'bots' && id === undefined && m === 'POST') {
    const name = cleanTgName(body.name)
    const token = cleanToken(body.token)
    if (!name) return err(400, 'bad_name', 'Nhập tên để nhận ra bot (ví dụ: Bot tín hiệu VIP).')
    if (!token) return err(400, 'bad_token', 'Token không đúng dạng. Token lấy ở BotFather, dạng 123456789:AAE… (số, dấu hai chấm, rồi khoảng 35 ký tự).')
    if ((await count(env, 'tg_bots', server)) >= MAX_TG_BOTS) return err(400, 'too_many', `Tối đa ${MAX_TG_BOTS} bot.`)
    const taken = await tokenTaken(env, server, token, '')
    if (taken) return err(409, 'token_taken', taken)
    const bid = newTgId('b')
    await env.DB.prepare('INSERT INTO tg_bots (server, id, name, token_enc, token_hint, bot_user_id, updated) VALUES (?,?,?,?,?,?,?)')
      .bind(server, bid, name, await encryptToken(env, server, bid, token), tokenHint(token), botIdOfToken(token), stamp(now))
      .run()
    return changed({ id: bid })
  }

  if (kind === 'bots' && id !== undefined) {
    const ex = await botRow(env, server, id)
    if (!ex) return err(404, 'no_bot', 'Không có bot này')
    if (act === 'check' && m === 'POST') {
      const token = await decryptToken(env, server, id, ex.token_enc)
      if (!token) return err(409, 'token_unreadable', 'Không đọc được token đã lưu (SYNC_KEY của Worker đã đổi?). Nhập lại token cho bot này.')
      const check = await checkTgBot(deps.fetchFn, token, now)
      await env.DB.prepare('UPDATE tg_bots SET check_at = ?, check_json = ?, username = COALESCE(?, username), bot_user_id = COALESCE(?, bot_user_id) WHERE server = ? AND id = ? AND token_enc = ?')
        .bind(check.at, JSON.stringify(check), check.bot?.username ?? null, check.bot?.id ?? null, server, id, ex.token_enc)
        .run()
      return json(200, { ok: true, check })
    }
    if (act !== undefined) return err(404, 'not_found', 'Không tìm thấy')
    if (m === 'PATCH') {
      const name = 'name' in body ? cleanTgName(body.name) : ex.name
      if (!name) return err(400, 'bad_name', 'Tên bot không được để trống.')
      let tokenEnc = ex.token_enc
      let hint = ex.token_hint
      let botUser = ex.bot_user_id
      let tokenChanged = false
      if (typeof body.token === 'string' && body.token.trim() !== '') {
        const t = cleanToken(body.token)
        if (!t) return err(400, 'bad_token', 'Token mới không đúng dạng (123456789:AAE…). Để trống nếu không đổi token.')
        if ((await decryptToken(env, server, id, ex.token_enc)) !== t) {
          const taken = await tokenTaken(env, server, t, id)
          if (taken) return err(409, 'token_taken', taken)
          tokenEnc = await encryptToken(env, server, id, t)
          hint = tokenHint(t)
          botUser = botIdOfToken(t)
          tokenChanged = true
        }
      }
      if (name === ex.name && !tokenChanged) return json(200, { ok: true, id, changed: false })
      await env.DB.prepare(`UPDATE tg_bots SET name = ?, token_enc = ?, token_hint = ?, bot_user_id = ?, updated = ?${tokenChanged ? ', username = NULL, check_at = 0, check_json = NULL' : ''} WHERE server = ? AND id = ?`)
        .bind(name, tokenEnc, hint, botUser, stamp(now, ex.updated), server, id)
        .run()
      if (tokenChanged) await env.DB.prepare('UPDATE tg_chats SET check_at = 0, check_json = NULL WHERE server = ? AND bot = ?').bind(server, id).run()
      return changed({ id, changed: true })
    }
    if (m === 'DELETE') {
      const rows = (await env.DB.prepare('SELECT id, updated FROM tg_chats WHERE server = ? AND bot = ? AND deleted = 0').bind(server, id).all<{ id: string; updated: number }>()).results
      for (const r of rows) await env.DB.prepare('UPDATE tg_chats SET bot = NULL, updated = ?, check_at = 0, check_json = NULL WHERE server = ? AND id = ?').bind(stamp(now, r.updated), server, r.id).run()
      await env.DB.prepare("UPDATE tg_bots SET deleted = 1, name = '', token_enc = '', token_hint = '', username = NULL, check_json = NULL, updated = ? WHERE server = ? AND id = ?").bind(stamp(now, ex.updated), server, id).run()
      await env.DB.prepare('DELETE FROM tg_bots WHERE server = ? AND deleted = 1 AND updated < ?').bind(server, now - TG_TOMBSTONE_SEC).run()
      return changed({ id, unassigned: rows.length })
    }
  }

  if (kind === 'chats' && id === undefined && m === 'POST') {
    const name = cleanTgName(body.name)
    const chatId = normalizeChatId(body.chat_id)
    if (!name) return err(400, 'bad_name', 'Nhập tên để nhận ra nhóm/kênh (ví dụ: Nhóm VIP XAUUSD).')
    if (!chatId) return err(400, 'bad_chat_id', 'Chat ID không đúng. Dùng số (nhóm/kênh thường bắt đầu bằng -100…, chat riêng là số dương) hoặc @tên_kênh công khai.')
    if ((await count(env, 'tg_chats', server)) >= MAX_TG_CHATS) return err(400, 'too_many', `Tối đa ${MAX_TG_CHATS} nhóm/kênh.`)
    const conflict = await chatConflict(env, server, chatId, '')
    if (conflict) return err(409, 'chat_taken', conflict)
    let bot: string | null = null
    if (body.bot !== undefined && body.bot !== null && body.bot !== '') {
      if (typeof body.bot !== 'string' || !TG_ID_RE.test(body.bot) || !(await botRow(env, server, body.bot))) return err(400, 'no_bot', 'Bot được chọn không còn tồn tại. Tải lại trang.')
      bot = body.bot
    }
    let syms: string[] | null = null
    if ('syms' in body) {
      const sr = parseTgSymsInput(body.syms)
      if (!sr.ok) return err(400, 'bad_symbols', sr.error)
      syms = sr.value
    }
    let follow: string | null = null
    if ('follow' in body) {
      const fr = parseFollowInput(body.follow)
      if (!fr.ok) return err(400, 'bad_follow', fr.error)
      follow = fr.value
    }
    const sk = 'skip' in body ? parseSkipInput(body.skip) : null
    if (sk && !sk.ok) return err(400, 'bad_skip', sk.error)
    const cs = 'chart_style' in body ? parseChartStyleInput(body.chart_style) : null
    if (cs && !cs.ok) return err(400, 'bad_chart_style', cs.error)
    const so = parseSendOptsInput(body, undefined, 'tg')
    if (!so.ok) return err(400, 'bad_send_opts', so.error)
    const cid = newTgId('c')
    await env.DB.prepare("INSERT INTO tg_chats (server, id, name, chat_id, bot, reply_prev, enabled, need_entry, updated, tpl_json, syms_json, follow_url) VALUES (?,?,?,?,?,?,?,?,?,'{}',?,?)")
      .bind(server, cid, name, chatId, bot, flag(body.reply_prev) === false ? 0 : 1, flag(body.enabled) === false ? 0 : 1, flag(body.need_entry) === false ? 0 : 1, stamp(now), syms === null ? null : JSON.stringify(syms), follow)
      .run()
    if (sk?.ok) await env.DB.prepare('UPDATE tg_chats SET skip_json = ? WHERE server = ? AND id = ?').bind(skipJson(sk.value), server, cid).run()
    // Ảnh chart vị thế (chart-capture): mặc định tắt.
    if (flag(body.chart) === true) await env.DB.prepare('UPDATE tg_chats SET chart = 1 WHERE server = ? AND id = ?').bind(server, cid).run()
    if (cs?.ok) await env.DB.prepare('UPDATE tg_chats SET chart_style_json = ? WHERE server = ? AND id = ?').bind(chartStyleJson(cs.value), server, cid).run()
    // Tùy chọn gửi (send-options, 0.2.2): câu riêng.
    if (so.touched) await env.DB.prepare('UPDATE tg_chats SET send_opts_json = ? WHERE server = ? AND id = ?').bind(sendOptsJson(so.value), server, cid).run()
    return changed({ id: cid })
  }

  if (kind === 'chats' && id !== undefined) {
    const ex = await chatRow(env, server, id)
    if (!ex) return err(404, 'no_chat', 'Không có nhóm/kênh này')
    if (act === 'check' && m === 'POST') {
      if (!ex.bot) return err(400, 'no_bot', 'Nhóm này chưa gán bot. Chọn bot rồi bấm Kiểm tra.')
      const b = await botRow(env, server, ex.bot)
      const token = b ? await decryptToken(env, server, b.id, b.token_enc) : null
      if (!b || !token) return err(400, 'no_bot', 'Bot của nhóm này không còn hoặc không đọc được token. Chọn bot khác hoặc nhập lại token.')
      const so = sendOptsOfJson(ex.send_opts_json)
      const check = await checkTgChat(deps.fetchFn, token, ex.chat_id, now, so?.auto_react_enabled ? { react: so.auto_react_emojis } : {})
      let migrated = false
      if (check.migrated_to && !locked) migrated = await migrateChat(env, server, id, check.migrated_to, now)
      if (check.migrated_to && !migrated) check.items.push({ key: 'migrate_conflict', ok: null, text: `Chat ID mới ${check.migrated_to} chưa tự đổi được (đã có ở dòng khác hoặc VPS đang bị khóa).` })
      await env.DB.prepare('UPDATE tg_chats SET check_at = ?, check_json = ?, chat_type = COALESCE(?, chat_type), title = COALESCE(?, title) WHERE server = ? AND id = ? AND deleted = 0')
        .bind(check.at, JSON.stringify(check), check.chat?.type ?? null, check.chat?.title ?? null, server, id)
        .run()
      if (check.bot) await env.DB.prepare('UPDATE tg_bots SET username = ?, bot_user_id = ? WHERE server = ? AND id = ? AND token_enc = ?').bind(check.bot.username, check.bot.id, server, b.id, b.token_enc).run()
      if (migrated) deps.ctx.waitUntil(tgPullRev(env, server).then((rev) => (rev !== null ? pushTgNotify(env, server, rev, now, deps.fetchFn) : false)))
      return json(200, { ok: true, check, migrated })
    }
    if (act !== undefined) return err(404, 'not_found', 'Không tìm thấy')
    if (m === 'PATCH') {
      const name = 'name' in body ? cleanTgName(body.name) : ex.name
      if (!name) return err(400, 'bad_name', 'Tên nhóm/kênh không được để trống.')
      const chatId = 'chat_id' in body ? normalizeChatId(body.chat_id) : ex.chat_id
      if (!chatId) return err(400, 'bad_chat_id', 'Chat ID không đúng. Dùng số (-100…) hoặc @tên_kênh công khai.')
      if (chatId !== ex.chat_id) {
        const conflict = await chatConflict(env, server, chatId, id)
        if (conflict) return err(409, 'chat_taken', conflict)
      }
      let bot = ex.bot
      if ('bot' in body) {
        if (body.bot === null || body.bot === '') bot = null
        else if (typeof body.bot !== 'string' || !TG_ID_RE.test(body.bot) || !(await botRow(env, server, body.bot))) return err(400, 'no_bot', 'Bot được chọn không còn tồn tại. Tải lại trang.')
        else bot = body.bot
      }
      const rp = 'reply_prev' in body ? flag(body.reply_prev) : ex.reply_prev === 1
      const en = 'enabled' in body ? flag(body.enabled) : ex.enabled === 1
      const ne = 'need_entry' in body ? flag(body.need_entry) : ex.need_entry !== 0
      if (rp === null || en === null || ne === null) return err(400, 'bad_flag', 'Công tắc phải là bật/tắt.')
      // Ảnh chart vị thế kèm tin Entry (chart-capture).
      const ch = 'chart' in body ? flag(body.chart) : ex.chart === 1
      if (ch === null) return err(400, 'bad_flag', 'Công tắc phải là bật/tắt.')
      const chartChanged = ch !== (ex.chart === 1)
      const oldTpl = parseTpl(ex.tpl_json)
      const tp = 'tpl' in body ? applyTemplateEdit(oldTpl ?? {}, body.tpl) : { ok: true as const, value: oldTpl }
      if (!tp.ok) return err(400, 'bad_template', tp.error)
      const sameTpl = !('tpl' in body) || (oldTpl !== undefined && sameTemplates(oldTpl, tp.value))
      const oldSyms = parseSyms(ex.syms_json)
      let syms = oldSyms
      if ('syms' in body) {
        const sr = parseTgSymsInput(body.syms)
        if (!sr.ok) return err(400, 'bad_symbols', sr.error)
        syms = sr.value ?? undefined
      }
      let follow = ex.follow_url ?? null
      if ('follow' in body) {
        const fr = parseFollowInput(body.follow)
        if (!fr.ok) return err(400, 'bad_follow', fr.error)
        follow = fr.value
      }
      // Bỏ qua loại tin (msg-skip): ghi bằng câu UPDATE riêng bên dưới.
      const oldSkip = skipOfJson(ex.skip_json)
      const sk = 'skip' in body ? parseSkipInput(body.skip) : null
      if (sk && !sk.ok) return err(400, 'bad_skip', sk.error)
      const skipChanged = sk !== null && sk.ok && (oldSkip === undefined || !sameSkip(oldSkip, sk.value))
      // Kiểu ảnh chart (chart-style): gộp phần gửi lên vào kiểu đang có; null = về mặc định. Câu UPDATE riêng bên dưới.
      const oldStyle = chartStyleOfJson(ex.chart_style_json)
      const cs = 'chart_style' in body ? parseChartStyleInput(body.chart_style, oldStyle) : null
      if (cs && !cs.ok) return err(400, 'bad_chart_style', cs.error)
      const styleChanged = cs !== null && cs.ok && (oldStyle === undefined || !sameChartStyle(oldStyle, cs.value))
      // Tùy chọn gửi (send-options, 0.2.2): câu UPDATE riêng bên dưới.
      const oldSend = sendOptsOfJson(ex.send_opts_json)
      const so = parseSendOptsInput(body, oldSend, 'tg')
      if (!so.ok) return err(400, 'bad_send_opts', so.error)
      const sendChanged = so.touched && (oldSend === undefined || !sameSendOpts(oldSend, so.value))
      if (!sendChanged && !styleChanged && !skipChanged && follow === (ex.follow_url ?? null) && name === ex.name && chatId === ex.chat_id && bot === ex.bot && rp === (ex.reply_prev === 1) && en === (ex.enabled === 1) && ne === (ex.need_entry !== 0) && sameTpl && sameTgSyms(oldSyms, syms) && !chartChanged) return json(200, { ok: true, id, changed: false })
      const reset = chatId !== ex.chat_id || bot !== ex.bot
      await env.DB.prepare(`UPDATE tg_chats SET name = ?, chat_id = ?, bot = ?, reply_prev = ?, enabled = ?, need_entry = ?, tpl_json = ?, syms_json = ?, follow_url = ?, updated = ?${reset ? ', check_at = 0, check_json = NULL, chat_type = NULL, title = NULL' : ''} WHERE server = ? AND id = ?`)
        .bind(name, chatId, bot, rp ? 1 : 0, en ? 1 : 0, ne ? 1 : 0, tp.value === undefined ? null : JSON.stringify(tp.value), syms === undefined ? null : JSON.stringify(syms), follow, stamp(now, ex.updated), server, id)
        .run()
      if (skipChanged && sk?.ok) await env.DB.prepare('UPDATE tg_chats SET skip_json = ? WHERE server = ? AND id = ?').bind(skipJson(sk.value), server, id).run()
      if (chartChanged) await env.DB.prepare('UPDATE tg_chats SET chart = ? WHERE server = ? AND id = ?').bind(ch ? 1 : 0, server, id).run()
      if (styleChanged && cs?.ok) await env.DB.prepare('UPDATE tg_chats SET chart_style_json = ? WHERE server = ? AND id = ?').bind(chartStyleJson(cs.value), server, id).run()
      if (sendChanged) await env.DB.prepare('UPDATE tg_chats SET send_opts_json = ? WHERE server = ? AND id = ?').bind(sendOptsJson(so.value), server, id).run()
      return changed({ id, changed: true })
    }
    if (m === 'DELETE') {
      await env.DB.prepare("UPDATE tg_chats SET deleted = 1, name = '', chat_id = '', bot = NULL, check_json = NULL, updated = ? WHERE server = ? AND id = ?").bind(stamp(now, ex.updated), server, id).run()
      await env.DB.prepare('DELETE FROM tg_chats WHERE server = ? AND deleted = 1 AND updated < ?').bind(server, now - TG_TOMBSTONE_SEC).run()
      return changed({ id })
    }
  }
  return err(405, 'method_not_allowed', 'Phương thức không hợp lệ')
}
