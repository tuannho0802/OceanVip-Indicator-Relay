import { signBody } from '../../src/shared/hmac'
import { CARD_THEMES, type CardKind, DEFAULT_CAPTION, buildCardSvg, demoDeals, summarize } from '../../src/shared/profit-card'
import { PROFIT_EVERY, PROFIT_TEXTS, type ProfitCfg, applyProfitEdit, cardLabel, groupOpt, pfCfgOf, restampPf } from '../../src/shared/profit-cfg'
import { DEFAULT_FOLLOW_URL, followOf, sanitizeFollow, tgSymsOf } from '../../src/shared/telegram'
import { DEDUP_DEFAULT } from '../../src/shared/sig-dedup'
import { DEFAULT_RETENTION_DAYS, VS_KEYS, type VsPart, normalizeVsEdit, restampVs, vsFlat } from '../../src/shared/vps-settings'
import { serverKey, serverOrigin } from './deliver'
import type { Ctx, Env } from './handler'
import { json } from './http'
import { type Actor, readPfPart, readVsPart, serverFor, tgChanged, writePfPart, writeVsPart } from './telegram'
import { readZlPart } from './zalo'

/**
 * Trang Worker có đủ cài đặt như bản cài trên VPS (bản 0.1.7, worker-parity):
 *
 *  - /api/pf/:server            GET cấu hình ảnh tổng kết (+ nhóm Telegram/Zalo, tài khoản đã biết), PATCH sửa (kiểm y như VPS).
 *  - /api/pf/:server/status     GET hỏi VPS: số dư, số lệnh đã báo, tiến độ chạm mốc, kỳ tới, nhật ký gửi (chỉ VPS có lịch sử lệnh).
 *  - /api/pf/:server/preview    POST ảnh xem trước. Nhờ VPS vẽ PNG thật qua đường Worker → VPS sẵn có (cùng resvg + phông đóng kèm như ảnh
 *                               gửi đi, lệnh thật của tài khoản mốc); VPS không trả lời thì Worker tự dựng SVG bằng số liệu mẫu (trình duyệt vẽ).
 *  - /api/pf/:server/send       POST gửi ngay: nhờ VPS gửi (token + lịch sử lệnh ở VPS), theo cấu hình đang thấy trên trang Worker.
 *  - /api/vset/:server          GET / PATCH cài đặt chung của VPS: tài khoản MT5, ánh xạ symbol, khung giờ, số ngày tự xóa.
 *
 * Lưu trong kv (pfpart:/vspart:, telegram.ts), đi cùng bản đồng bộ Telegram (TgDoc.pf / TgDoc.vs): mỗi lần sửa tăng rev chung và báo VPS
 * (tgChanged) như sửa bot/nhóm; VPS sửa thì gửi lên khi đồng bộ. Mỗi trường một mốc sửa nên sửa cùng lúc hai nơi không mất phần nào.
 */

type Deps = { now: number; fetchFn: typeof fetch; ctx: Ctx }
const err = (code: number, error: string, message: string): Response => json(code, { ok: false, error, message })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Hỏi VPS (POST /api/profit/remote, ký HMAC bằng khóa riêng của VPS). Lỗi mạng / VPS cũ → { ok: false, why }. */
/** `path`: đường trên VPS (mặc định /api/profit/remote; ảnh chart dùng /api/chart/remote, cùng chữ ký). */
export async function vpsProfitCall(env: Env, server: string, body: Record<string, unknown>, now: number, fetchFn: typeof fetch, timeoutMs: number, path = '/api/profit/remote'): Promise<{ ok: true; res: Response } | { ok: false; why: string }> {
  if (!env.SYNC_KEY) return { ok: false, why: 'Worker chưa có SYNC_KEY.' }
  const origin = await serverOrigin(env, server)
  if (!origin) return { ok: false, why: 'VPS chưa báo địa chỉ cho Worker (đang tắt, mất mạng, hoặc tunnel chưa chạy).' }
  const raw = JSON.stringify(body)
  try {
    const res = await fetchFn(`${origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ocean-ts': String(now), 'x-ocean-sig': await signBody(await serverKey(env, server), now, raw) },
      body: raw,
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.status === 404) {
      await res.body?.cancel()
      return { ok: false, why: 'Bản cài trên VPS cũ hơn 0.1.7 (chưa có tính năng này). Cập nhật bản cài.' }
    }
    if (res.status === 401) {
      await res.body?.cancel()
      return { ok: false, why: 'VPS từ chối chữ ký (lệch giờ quá 5 phút, hoặc VPS đang dùng mã kết nối khác).' }
    }
    return { ok: true, res }
  } catch (e) {
    const t = (e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError'
    return { ok: false, why: t ? 'VPS không trả lời kịp.' : 'Không gọi được VPS.' }
  }
}

async function tgChats(env: Env, server: string): Promise<{ id: string; name: string; bot: boolean; enabled: boolean; syms: string[]; follow: string }[]> {
  const rows = (
    await env.DB.prepare('SELECT id, name, bot, enabled, syms_json, follow_url FROM tg_chats WHERE server = ? AND deleted = 0 ORDER BY name').bind(server).all<{ id: string; name: string; bot: string | null; enabled: number; syms_json: string | null; follow_url: string | null }>()
  ).results
  return rows.map((c) => {
    let syms: string[] | undefined
    try {
      const j: unknown = c.syms_json === null ? undefined : JSON.parse(c.syms_json)
      syms = Array.isArray(j) ? j.filter((x): x is string => typeof x === 'string') : undefined
    } catch {
      syms = undefined
    }
    return { id: c.id, name: c.name, bot: c.bot !== null, enabled: c.enabled === 1, syms: tgSymsOf({ syms }), follow: followOf({ follow: c.follow_url === null ? undefined : sanitizeFollow(c.follow_url) }) }
  })
}

async function knownAccounts(env: Env, server: string): Promise<{ login: string; broker: string | null; seen: number }[]> {
  try {
    return (await env.DB.prepare('SELECT login, broker, seen FROM accounts WHERE server = ? ORDER BY seen DESC LIMIT 100').bind(server).all<{ login: string; broker: string | null; seen: number }>()).results
  } catch {
    return []
  }
}

async function pfView(env: Env, server: string, now: number): Promise<Record<string, unknown>> {
  const part = await readPfPart(env, server)
  const c = pfCfgOf(part)
  const chats = await tgChats(env, server)
  let zalo: { id: string; name: string; syms: string[] }[] = []
  try {
    const zl = await readZlPart(env, server, now)
    zalo = (zl?.groups ?? []).filter((g) => !g.deleted && g.enabled && g.card && g.bot).map((g) => ({ id: g.id, name: `Zalo: ${g.name}`, syms: g.syms ?? ['XAUUSD'] }))
  } catch {
    zalo = []
  }
  const st = await env.DB.prepare('SELECT rev, fetched_rev FROM tg_state WHERE server = ?').bind(server).first<{ rev: number; fetched_rev: number }>()
  return {
    ok: true,
    now,
    cfg: c,
    // Lần đầu (VPS chưa gửi cấu hình lên, Worker cũng chưa sửa): đang là mặc định.
    stored: part !== undefined,
    defaults: { en: { ...PROFIT_TEXTS.en, caption: DEFAULT_CAPTION }, vi: { ...PROFIT_TEXTS.vi, caption: DEFAULT_CAPTION } },
    themes: CARD_THEMES,
    every: PROFIT_EVERY,
    accounts: await knownAccounts(env, server),
    chats: chats.map((ch) => ({ ...ch, opt: groupOpt(c, ch.id) })),
    zalo,
    missing: c.chats.filter((id) => !chats.some((ch) => ch.id === id && ch.bot && ch.enabled)),
    sync: { vps_synced: (st?.fetched_rev ?? 0) >= (st?.rev ?? 0) },
  }
}

/** Số dư VPS báo lần gần nhất (để challenge lấy số dư lúc bật khi người dùng để trống). */
const balKey = (server: string): string => `pfbal:${server}`
async function lastBalances(env: Env, server: string): Promise<Record<string, number>> {
  const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(balKey(server)).first<{ v: string }>()
  try {
    const j: unknown = r ? JSON.parse(r.v) : {}
    return isObj(j) ? (Object.fromEntries(Object.entries(j).filter(([, v]) => typeof v === 'number')) as Record<string, number>) : {}
  } catch {
    return {}
  }
}

/** Ảnh xem trước dựng ngay trên Worker (VPS không trả lời): SVG cùng bố cục, số liệu mẫu, trình duyệt vẽ bằng phông của máy. */
function workerPreviewSvg(c: ProfitCfg, kind: CardKind, follow: string, now: number): string {
  const deals = demoDeals(now)
  const total = summarize(deals, null).total
  return buildCardSvg({
    kind,
    label: cardLabel(c, kind, 'USD'),
    at: now,
    tz: 420,
    currency: 'USD',
    deals,
    base_balance: 12000 - total > 0 ? 12000 : null,
    challenge: c.challenge.on ? { name: c.challenge.name, day: 1, days: c.challenge.days, pct: 3.5 } : null,
    brand: { title: c.title, badge: c.badge, logo: c.logo, footer_lead: c.footer_lead, footer_site: follow, footer_btn: c.footer_btn, disclaimer: c.disclaimer },
    pips: c.pips,
    lang: c.lang,
    theme: c.theme,
    show_pips: c.show_pips,
    show_pct: c.show_pct,
    max_rows: c.max_rows,
  })
}

export const toB64 = (u: Uint8Array): string => {
  let bin = ''
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** /api/pf/:server[/status|/preview|/send] */
export async function pfRoute(req: Request, env: Env, parts: string[], actor: Actor, readBody: () => Promise<Record<string, unknown> | null>, deps: Deps): Promise<Response> {
  const m = req.method
  const { now } = deps
  const server = parts[2] ?? ''
  const s = await serverFor(env, actor, server)
  if (!s) return err(404, 'no_server', 'Không có VPS này')
  const locked = s.locked === 1 || s.owner_locked === 1
  const sub = parts[3]
  if (parts.length > 4) return err(404, 'not_found', 'Không tìm thấy')

  if (sub === undefined) {
    if (m === 'GET') return json(200, await pfView(env, server, now))
    if (m !== 'PATCH') return err(405, 'method_not_allowed', 'Phương thức không hợp lệ')
    if (locked) return err(403, 'server_locked', 'VPS hoặc tài khoản chủ VPS đang bị Admin khóa')
    const b = await readBody()
    if (!b) return err(400, 'bad_json', 'Dữ liệu gửi lên không đọc được (logo tối đa 300 KB).')
    const part = await readPfPart(env, server)
    const cur = pfCfgOf(part)
    const accs = await knownAccounts(env, server)
    const bal = await lastBalances(env, server)
    const chats = await tgChats(env, server)
    const r = applyProfitEdit(cur, b, {
      // Worker chỉ biết tài khoản VPS đã báo; chưa báo tài khoản nào thì không chặn (VPS kiểm lại khi nhận).
      logins: accs.length ? new Set(accs.map((a) => a.login)) : null,
      liveChats: new Set(chats.map((c) => c.id)),
      balanceOf: (l) => bal[l] ?? null,
    })
    if (!r.ok) return err(400, 'bad_profit', r.error)
    const next = restampPf(part, r.cfg, now)
    if (part && JSON.stringify(next) === JSON.stringify(part)) return json(200, { ...(await pfView(env, server, now)), saved: true, changed: false })
    await writePfPart(env, server, next)
    await tgChanged(env, server, now, deps.ctx, deps.fetchFn)
    return json(200, { ...(await pfView(env, server, now)), saved: true, changed: true })
  }

  if (sub === 'status') {
    if (m !== 'GET') return err(405, 'method_not_allowed', 'Phương thức không hợp lệ')
    const c = pfCfgOf(await readPfPart(env, server))
    const r = await vpsProfitCall(env, server, { op: 'status', cfg: c }, now, deps.fetchFn, 6000)
    if (!r.ok) return json(200, { ok: true, vps: false, why: r.why })
    const j = (await r.res.json().catch(() => null)) as Record<string, unknown> | null
    if (!r.res.ok || !j || j.ok !== true) return json(200, { ok: true, vps: false, why: 'VPS trả lỗi khi đọc tiến độ.' })
    // Nhớ số dư để challenge lấy số dư lúc bật (Worker không có số dư riêng).
    if (Array.isArray(j.accounts)) {
      const m2: Record<string, number> = {}
      for (const a of j.accounts) if (isObj(a) && typeof a.login === 'string' && typeof a.balance === 'number') m2[a.login] = a.balance
      await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(balKey(server), JSON.stringify(m2)).run()
    }
    return json(200, { ok: true, vps: true, accounts: j.accounts, goals: j.goals, next_period: j.next_period, log: j.log, challenge_text: j.challenge_text, zalo: j.zalo, missing: j.missing })
  }

  if (sub === 'preview') {
    if (m !== 'POST') return err(405, 'method_not_allowed', 'Phương thức không hợp lệ')
    const b = (await readBody()) ?? {}
    const kind: CardKind = b.kind === 'goal' ? 'goal' : 'period'
    const chat = typeof b.chat === 'string' && /^c_[a-z0-9]{12}$/.test(b.chat) ? b.chat : null
    const c = pfCfgOf(await readPfPart(env, server))
    const r = await vpsProfitCall(env, server, { op: 'preview', cfg: c, kind, chat }, now, deps.fetchFn, 15_000)
    if (r.ok && r.res.ok && /^image\/png/i.test(r.res.headers.get('content-type') ?? '')) {
      const png = new Uint8Array(await r.res.arrayBuffer())
      if (png.byteLength > 0) return json(200, { ok: true, source: 'vps', demo: r.res.headers.get('x-ocean-demo') === '1', png: toB64(png) })
    }
    let why = r.ok ? 'VPS không vẽ được ảnh.' : r.why
    if (r.ok && !r.res.ok) {
      const j = (await r.res.json().catch(() => null)) as { error?: unknown } | null
      if (typeof j?.error === 'string') why = j.error
    } else if (r.ok) await r.res.body?.cancel()
    const chats = await tgChats(env, server)
    const first = chats.find((x) => x.id === chat) ?? chats.find((x) => c.chats.includes(x.id))
    return json(200, { ok: true, source: 'worker', demo: true, why, svg: workerPreviewSvg(c, kind, first?.follow ?? DEFAULT_FOLLOW_URL, now) })
  }

  if (sub === 'send') {
    if (m !== 'POST') return err(405, 'method_not_allowed', 'Phương thức không hợp lệ')
    if (locked) return err(403, 'server_locked', 'VPS hoặc tài khoản chủ VPS đang bị Admin khóa')
    const b = (await readBody()) ?? {}
    const c = pfCfgOf(await readPfPart(env, server))
    const r = await vpsProfitCall(env, server, { op: 'send', cfg: c, kind: b.kind === 'goal' ? 'goal' : 'period' }, now, deps.fetchFn, 25_000)
    if (!r.ok) return err(502, 'vps_unreachable', `Chưa gửi được: ${r.why} Ảnh do VPS vẽ và gửi (lịch sử lệnh nằm ở VPS).`)
    const j = (await r.res.json().catch(() => null)) as Record<string, unknown> | null
    if (!j) return err(502, 'vps_bad', 'VPS trả dữ liệu không đọc được.')
    if (!r.res.ok || j.ok !== true) return err(r.res.status >= 400 && r.res.status < 500 ? 400 : 502, 'send_failed', typeof j.error === 'string' ? j.error : 'VPS không gửi được.')
    return json(200, { ok: true, sent: j.sent, skipped: j.skipped })
  }
  return err(404, 'not_found', 'Không tìm thấy')
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Cài đặt chung của VPS

async function vsView(env: Env, server: string): Promise<Record<string, unknown>> {
  const part = await readVsPart(env, server)
  const st = await env.DB.prepare('SELECT rev, fetched_rev FROM tg_state WHERE server = ?').bind(server).first<{ rev: number; fetched_rev: number }>()
  const v = part?.v ?? {}
  const val = (k: string): unknown => (k in v ? v[k] : null)
  return {
    ok: true,
    // null = chưa đặt trên trang (theo server.env / mặc định của bộ cài).
    settings: Object.fromEntries(VS_KEYS.map((k) => [k, val(k)])),
    eff: part?.eff ?? null,
    known: part !== undefined,
    default_retention: part?.eff?.defaultRetentionDays ?? DEFAULT_RETENTION_DAYS,
    default_dedup: DEDUP_DEFAULT,
    sync: { vps_synced: (st?.fetched_rev ?? 0) >= (st?.rev ?? 0) },
  }
}

/** /api/vset/:server: GET / PATCH {accounts?, symbolMap?, tfs?, retentionDays?, updHours?, updAuto?, dedupOn?, dedupTol?, dedupMin?} (chuỗi như ô nhập trên VPS; '' hoặc null = về mặc định). */
export async function vsRoute(req: Request, env: Env, parts: string[], actor: Actor, readBody: () => Promise<Record<string, unknown> | null>, deps: Deps): Promise<Response> {
  const m = req.method
  const { now } = deps
  const server = parts[2] ?? ''
  if (parts.length !== 3) return err(404, 'not_found', 'Không tìm thấy')
  const s = await serverFor(env, actor, server)
  if (!s) return err(404, 'no_server', 'Không có VPS này')
  if (m === 'GET') return json(200, await vsView(env, server))
  if (m !== 'PATCH') return err(405, 'method_not_allowed', 'Phương thức không hợp lệ')
  if (s.locked === 1 || s.owner_locked === 1) return err(403, 'server_locked', 'VPS hoặc tài khoản chủ VPS đang bị Admin khóa')
  const b = await readBody()
  if (!b) return err(400, 'bad_json', 'Dữ liệu gửi lên không đọc được.')
  const input: Record<string, unknown> = {}
  for (const k of VS_KEYS) {
    if (!(k in b)) continue
    const x = b[k]
    // Ô trống = bỏ cài đặt đó (giống trang Cài đặt trên VPS).
    input[k] = x === null || (typeof x === 'string' && x.trim() === '') ? null : x
  }
  const n = normalizeVsEdit(input)
  if (!n.ok) return err(400, 'bad_settings', n.error)
  const part = await readVsPart(env, server)
  const cur: Record<string, unknown> = { ...vsFlat({}), ...(part?.v ?? {}) }
  for (const k of n.remove) cur[k] = null
  for (const [k, v] of Object.entries(n.value)) cur[k] = v
  const settings = Object.fromEntries(Object.entries(cur).filter(([, v]) => v !== null))
  const next: VsPart = { ...restampVs(part, settings, now), ...(part?.eff ? { eff: part.eff } : {}) }
  if (part && JSON.stringify(next) === JSON.stringify(part)) return json(200, { ...(await vsView(env, server)), saved: true, changed: false })
  await writeVsPart(env, server, next)
  await tgChanged(env, server, now, deps.ctx, deps.fetchFn)
  return json(200, { ...(await vsView(env, server)), saved: true, changed: true })
}
