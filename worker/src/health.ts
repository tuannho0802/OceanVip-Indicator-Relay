import {
  type AlertErr,
  type AlertEvent,
  type AlertMsg,
  type AlertSt,
  type AlertTiming,
  type HealthCfg,
  alertTargetsOf,
  applyHealthEdit,
  buildAlertText,
  defaultHealthCfg,
  enqueueAlert,
  flushAlerts,
  fmtDur,
  pruneAlerts,
  sanitizeHealthCfg,
  sendAlertTest,
  stepAlert,
} from '../../src/shared/health'
import { TG_MAX_AGE_SEC, escapeHtml } from '../../src/shared/telegram-push'
import { normalizeOrigin } from './deliver'
import type { Ctx, Env } from './handler'
import { json } from './http'
import { readHealthCfg, readTgDoc, tgBrand, tgChanged, tgMigrateChat, writeHealthCfg } from './telegram'

/**
 * Cảnh báo sức khỏe phía Worker (xem src/shared/health.ts, docs/HEALTH-ALERTS.md). Chạy trong Cron mỗi phút đã có sẵn, nên không tốn thêm
 * request nào của gói Free; chỉ tốn subrequest (dò VPS qua tunnel, gửi Telegram) trong ngân sách nhỏ dưới đây.
 *
 *  - VPS mất liên lạc: VPS không kéo/gọi Worker (servers.seen) VÀ Worker không gọi được VPS qua tunnel (GET {tunnel}/api/health) quá ngưỡng.
 *    VPS sập thì không tự báo được, nên việc này chỉ Worker làm.
 *  - Gửi tín hiệu sang Telegram lỗi/ứ: D1 tg_deliveries là nguồn sự thật chung của cả hai đường (VPS chính, Worker dự phòng).
 *
 * Trạng thái lưu ở bảng kv, khóa `hstate:<server>` (không cần migration); cấu hình ở `hcfg:<server>` (telegram.ts).
 */

/** Trần dò VPS qua tunnel mỗi lượt Cron (Worker Free: 50 subrequest/lần chạy, đã dùng cho đẩy lại tín hiệu + Telegram dự phòng). */
export const HEALTH_PROBE_MAX = 4
/** Trần gọi Telegram cho cảnh báo mỗi lượt Cron. */
export const HEALTH_SEND_MAX = 6
export const HEALTH_PROBE_TIMEOUT_MS = 5000
/** VPS vừa gọi Worker trong chừng này giây thì coi là sống, khỏi dò tunnel. */
export const VPS_FRESH_SEC = 90
/**
 * Tunnel đang hỏng mà VPS vẫn sống thì VPS chỉ kéo bù theo nhịp OCEAN_POLL_SEC (mặc định 300 giây), nên `seen` có thể cũ tới ~300 giây.
 * Khi tunnel dò không được, chỉ báo "mất liên lạc" nếu VPS im lặng quá max(ngưỡng, 360 giây) để không báo nhầm.
 */
export const TUNNEL_GATE_SEC = 360
const hstateKey = (server: string): string => `hstate:${server}`

type Probe = { at: number; ok_at: number; fails: number; error: string }
type WState = { st: Record<string, AlertSt>; out: AlertMsg[]; errors: Record<string, AlertErr>; probe?: Probe }
type Deps = { now: number; fetchFn: typeof fetch; ctx: Ctx }

async function loadState(env: Env, server: string): Promise<WState> {
  const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(hstateKey(server)).first<{ v: string }>()
  try {
    const j = r ? (JSON.parse(r.v) as Partial<WState>) : {}
    return { st: j.st && typeof j.st === 'object' ? j.st : {}, out: Array.isArray(j.out) ? j.out : [], errors: j.errors && typeof j.errors === 'object' ? j.errors : {}, ...(j.probe ? { probe: j.probe } : {}) }
  } catch {
    return { st: {}, out: [], errors: {} }
  }
}
const saveState = (env: Env, server: string, s: WState) =>
  env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(hstateKey(server), JSON.stringify(s)).run()

async function probeVps(url: string, fetchFn: typeof fetch): Promise<{ ok: boolean; error: string }> {
  try {
    const res = await fetchFn(`${url}/api/health`, { signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS) })
    await res.body?.cancel()
    return res.ok ? { ok: true, error: '' } : { ok: false, error: `HTTP ${res.status}` }
  } catch (e) {
    return { ok: false, error: (e as Error)?.name === 'TimeoutError' ? 'timeout' : 'network' }
  }
}

type TgRow = { grp: string; n: number; c: number | null; e: string | null }

/**
 * Một lượt kiểm cho mọi VPS có chọn nhóm nhận cảnh báo. Trả số tin cảnh báo đã gửi được (mỗi nhóm tính một).
 * Lỗi của một VPS không làm hỏng VPS khác.
 */
export async function cronHealth(env: Env, fetchFn: typeof fetch, now: number, o: { probeMax?: number; sendMax?: number } = {}): Promise<number> {
  const rows = (await env.DB.prepare("SELECT k, v FROM kv WHERE k LIKE 'hcfg:%' ORDER BY k LIMIT 100").all<{ k: string; v: string }>()).results
  const cfgs: { server: string; cfg: HealthCfg }[] = []
  for (const r of rows) {
    let cfg: HealthCfg | null = null
    try {
      cfg = sanitizeHealthCfg(JSON.parse(r.v))
    } catch {
      cfg = null
    }
    const server = r.k.slice(5)
    if (cfg && cfg.chats.length > 0) cfgs.push({ server, cfg })
    // Bỏ hết nhóm nhận cảnh báo: dọn trạng thái cũ (bật lại thì bắt đầu từ trạng thái hiện tại).
    else await env.DB.prepare('DELETE FROM kv WHERE k = ?').bind(hstateKey(server)).run()
  }
  if (cfgs.length === 0) return 0

  // Telegram: một lần đọc cho mọi VPS. Chỉ mục (state, created) nên chỉ quét các lượt đang chờ / lỗi gần đây, không quét cả bảng.
  const tgMin = Math.min(...cfgs.map((x) => x.cfg.tg_min)) * 60
  const anyTg = cfgs.some((x) => x.cfg.tg)
  const stuck = anyTg
    ? (await env.DB.prepare("SELECT grp, COUNT(*) AS n, MIN(created) AS c, NULL AS e FROM tg_deliveries WHERE state = 'pending' AND created > ? AND created < ? GROUP BY grp LIMIT 200").bind(now - TG_MAX_AGE_SEC, now - tgMin).all<TgRow>()).results
    : []
  const failed = anyTg
    ? (await env.DB.prepare("SELECT grp, COUNT(*) AS n, NULL AS c, MAX(error) AS e FROM tg_deliveries WHERE state = 'failed' AND created > ? AND updated > ? GROUP BY grp LIMIT 200").bind(now - TG_MAX_AGE_SEC, now - 1800).all<TgRow>()).results
    : []

  let probes = o.probeMax ?? HEALTH_PROBE_MAX
  let calls = o.sendMax ?? HEALTH_SEND_MAX
  let sent = 0
  for (const { server, cfg } of cfgs) {
    try {
      const srv = await env.DB.prepare('SELECT s.name, s.url, s.seen, s.locked, (SELECT locked FROM users WHERE id = s.owner) AS owner_locked FROM servers s WHERE s.id = ?')
        .bind(server)
        .first<{ name: string | null; url: string | null; seen: number; locked: number; owner_locked: number | null }>()
      // VPS đã xóa / bị Admin khóa: không theo dõi.
      if (!srv || srv.locked === 1 || srv.owner_locked === 1) continue
      const s = await loadState(env, server)
      const before = JSON.stringify(s)
      const events: AlertEvent[] = []
      const live = new Set<string>()
      const step = (key: string, bad: boolean, t: AlertTiming, down: string, up: string) => {
        live.add(key)
        const r = stepAlert(s.st[key], bad, now, t)
        r.st.text = bad ? down : up
        s.st[key] = r.st
        if (r.event) events.push({ key, kind: r.event, text: r.event === 'down' ? down : up, flaps: r.st.downs.length })
      }

      // 1) VPS mất liên lạc
      if (cfg.vps && srv.seen > 0) {
        const url = normalizeOrigin(srv.url)
        const p: Probe = s.probe ?? { at: 0, ok_at: 0, fails: 0, error: '' }
        if (url && now - srv.seen >= VPS_FRESH_SEC && probes > 0 && calls > 0) {
          probes--
          const r = await probeVps(url, fetchFn)
          p.at = now
          if (r.ok) Object.assign(p, { ok_at: now, fails: 0, error: '' })
          else Object.assign(p, { fails: p.fails + 1, error: r.error })
        }
        if (!url) p.fails = 0
        s.probe = p
        const aliveAt = Math.max(srv.seen, p.ok_at)
        const limit = cfg.vps_min * 60
        const gate = url && p.fails > 0 ? Math.max(limit, TUNNEL_GATE_SEC) : limit
        const silent = now - aliveAt
        step(
          'vps',
          silent >= gate,
          { downAfter: 0, upAfter: 0 },
          `VPS mất liên lạc với Worker ${fmtDur(silent)}: VPS không gọi Worker${url ? ' và Worker không gọi được VPS qua tunnel' : ' (VPS chưa báo địa chỉ tunnel)'}. Tín hiệu mới chưa tới được EA. Kiểm tra VPS còn chạy, mạng, và Server Ocean Relay.`,
          'VPS đã liên lạc lại với Worker.',
        )
      }

      // 2) Gửi tín hiệu sang Telegram lỗi / ứ (lượt giao của mọi nhóm thuộc VPS này)
      if (cfg.tg) {
        const pre = `${server}:`
        const mine = (list: TgRow[]) => list.filter((x) => x.grp.startsWith(pre))
        const late = mine(stuck).filter((x) => x.c !== null && now - x.c >= cfg.tg_min * 60)
        const bad = mine(failed)
        const parts: string[] = []
        for (const x of [...late, ...bad].slice(0, 5)) {
          const id = x.grp.slice(pre.length)
          const nm = (await env.DB.prepare('SELECT name FROM tg_chats WHERE server = ? AND id = ?').bind(server, id).first<{ name: string }>())?.name ?? id
          parts.push(
            x.e === null
              ? `nhóm “${escapeHtml(nm)}”: ${x.n} tin chờ gửi quá ${fmtDur(now - (x.c ?? now))}`
              : `nhóm “${escapeHtml(nm)}”: ${x.n} tin gửi lỗi${x.e ? ` (${escapeHtml(x.e.slice(0, 100))})` : ''}`,
          )
        }
        step('tg', parts.length > 0, { downAfter: 0, upAfter: 600 }, `Gửi tín hiệu sang Telegram đang có vấn đề: ${parts.join('; ')}. Bấm Kiểm tra ở nhóm đó trong tab Telegram.`, 'Gửi tín hiệu sang Telegram đã bình thường lại.')
      }

      pruneAlerts(s.st, now, (k) => live.has(k))
      if (events.length > 0) enqueueAlert(s.out, buildAlertText(`${await tgBrand(env, server)} · ${srv.name || server}`, events, now) as string, events.every((e) => e.kind === 'up'), cfg.chats, now)
      if (s.out.length > 0 && calls > 0) {
        const targets = alertTargetsOf(await readTgDoc(env, server, now, false), cfg)
        const r = await flushAlerts(s.out, targets, fetchFn, now, calls, (id, chat) => tgMigrateChat(env, server, id, chat, now))
        calls -= r.calls
        sent += r.sent
        Object.assign(s.errors, r.errors)
      }
      for (const id of Object.keys(s.errors)) if (!cfg.chats.includes(id) || now - (s.errors[id] as AlertErr).at > 86400) delete s.errors[id]
      if (JSON.stringify(s) !== before) await saveState(env, server, s)
    } catch (e) {
      console.log(JSON.stringify({ at: 'health', server, error: String(e).slice(0, 160) }))
    }
  }
  return sent
}

/** Phần "Cảnh báo hệ thống" của tab Telegram. */
export async function healthView(env: Env, server: string, _now: number): Promise<Record<string, unknown>> {
  const cfg = (await readHealthCfg(env, server)) ?? defaultHealthCfg()
  const live = new Set((await env.DB.prepare('SELECT id FROM tg_chats WHERE server = ? AND deleted = 0 AND bot IS NOT NULL').bind(server).all<{ id: string }>()).results.map((r) => r.id))
  const s = await loadState(env, server)
  return {
    cfg,
    missing: cfg.chats.filter((id) => !live.has(id)),
    active: Object.entries(s.st)
      .filter(([, st]) => st.bad)
      .map(([key, st]) => ({ key, text: st.text ?? key, since: st.since, sent: st.sent })),
    queued: s.out.length,
    errors: s.errors,
    probe: s.probe ?? null,
  }
}

/** /api/tg/:server/health: GET (xem), PATCH (sửa cấu hình, đồng bộ sang VPS), POST /health/test (gửi một tin thử). */
export async function tgHealthRoute(req: Request, env: Env, server: string, locked: boolean, sub: string | undefined, readBody: () => Promise<Record<string, unknown> | null>, deps: Deps): Promise<Response> {
  const fail = (code: number, error: string, message: string) => json(code, { ok: false, error, message })
  const m = req.method
  if (sub === undefined && m === 'GET') return json(200, { ok: true, health: await healthView(env, server, deps.now) })
  if (locked) return fail(403, 'server_locked', 'VPS hoặc tài khoản chủ VPS đang bị Admin khóa')
  if (!env.SYNC_KEY) return fail(503, 'sync_disabled', 'Worker chưa có secret SYNC_KEY.')
  if (sub === undefined && m === 'PATCH') {
    const body = await readBody()
    if (!body) return fail(400, 'bad_json', 'Dữ liệu gửi lên không đọc được')
    const cur = (await readHealthCfg(env, server)) ?? defaultHealthCfg()
    const live = new Set((await env.DB.prepare('SELECT id FROM tg_chats WHERE server = ? AND deleted = 0').bind(server).all<{ id: string }>()).results.map((r) => r.id))
    const r = applyHealthEdit(cur, body, live, deps.now)
    if (!r.ok) return fail(400, 'bad_health', r.error)
    await writeHealthCfg(env, server, r.cfg)
    const rev = await tgChanged(env, server, deps.now, deps.ctx, deps.fetchFn)
    return json(200, { ok: true, rev, health: await healthView(env, server, deps.now) })
  }
  if (sub === 'test' && m === 'POST') {
    const cfg = (await readHealthCfg(env, server)) ?? defaultHealthCfg()
    const doc = await readTgDoc(env, server, deps.now, false)
    const targets = [...alertTargetsOf(doc, cfg).values()]
    if (targets.length === 0) return fail(400, 'no_targets', 'Chưa chọn nhóm nhận cảnh báo nào (hoặc nhóm đã chọn chưa gán bot). Chọn nhóm rồi bấm Lưu trước.')
    const name = (await env.DB.prepare('SELECT name FROM servers WHERE id = ?').bind(server).first<{ name: string | null }>())?.name
    return json(200, { ok: true, results: await sendAlertTest(targets, `${await tgBrand(env, server)} · ${name || server}`, deps.fetchFn, deps.now) })
  }
  return fail(404, 'not_found', 'Không tìm thấy')
}
