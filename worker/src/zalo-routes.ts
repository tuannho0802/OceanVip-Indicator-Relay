import { SERVER_ID_RE } from '../../src/shared/connect'
import { tgFormatMeta } from '../../src/shared/tg-format'
import type { Ctx, Env } from './handler'
import { json } from './http'

/**
 * Route quản lý bot/nhóm Zalo của trang Worker (round5 zalo-manage). Chỉ kiểm quyền và chuyển lời gọi; đọc/ghi D1, mã hóa token, kiểm tra,
 * "Lấy ID nhóm", gửi thử và báo VPS nằm ở worker/src/zalo.ts của zalo-core (contracts/zalo-model.md mục 5).
 *
 *   GET    /api/zl                              các VPS người xem quản lý (+ số bot/nhóm Zalo)
 *   GET    /api/zl/:server                      bot + nhóm + trạng thái VPS đã nhận bản mới chưa
 *   POST   /api/zl/:server/bots                 PATCH/DELETE /bots/:id, POST /bots/:id/check, POST /bots/:id/discover
 *   POST   /api/zl/:server/groups               PATCH/DELETE /groups/:id, POST /groups/:id/check, POST /groups/:id/test
 *   POST   /api/zl/:server/preview              xem trước mẫu tin dạng Zalo
 *
 * Quyền như Telegram: Admin mọi VPS, User chỉ VPS của mình. VPS hoặc chủ VPS bị khóa: chỉ xem và Kiểm tra (không sửa, không gửi thử).
 */

export const ZL_ID_RE = /^z[bg]_[a-z0-9]{12}$/
export const ZL_TEXT_MAX = 2000

export type ZlActor = { id: number; role: 'admin' | 'user'; username: string }
export type ZlDeps = { now: number; fetchFn: typeof fetch; ctx: Ctx }
export type ZlRes = { ok: true; [k: string]: unknown } | { ok: false; status: number; error: string }
type P<T> = T | Promise<T>
type B = Record<string, unknown>

/** Các hàm zalo-core cung cấp (worker/src/zalo.ts). Mọi hàm ghi tự tăng rev chung với Telegram và báo VPS qua `deps.ctx`. */
export type ZlWorkerApi = {
  view(env: Env, server: string, deps: ZlDeps): P<B>
  createBot(env: Env, server: string, body: B, deps: ZlDeps): P<ZlRes>
  updateBot(env: Env, server: string, id: string, body: B, deps: ZlDeps): P<ZlRes>
  deleteBot(env: Env, server: string, id: string, deps: ZlDeps): P<ZlRes>
  checkBot(env: Env, server: string, id: string, deps: ZlDeps): P<ZlRes>
  discover(env: Env, server: string, id: string, deps: ZlDeps): P<ZlRes>
  createGroup(env: Env, server: string, body: B, deps: ZlDeps): P<ZlRes>
  updateGroup(env: Env, server: string, id: string, body: B, deps: ZlDeps): P<ZlRes>
  deleteGroup(env: Env, server: string, id: string, deps: ZlDeps): P<ZlRes>
  checkGroup(env: Env, server: string, id: string, deps: ZlDeps): P<ZlRes>
  testGroup(env: Env, server: string, id: string, deps: ZlDeps): P<ZlRes>
  preview(env: Env, server: string, body: B, deps: ZlDeps): P<ZlRes>
  /** Số bot/nhóm Zalo chưa xóa của VPS (danh sách VPS). */
  counts(env: Env, server: string): P<{ bots: number; groups: number }>
}

/** Hàm thật do worker/src/zalo-api.ts gắn vào lúc nạp (nối với worker/src/zalo.ts của zalo-core); test gắn bản giả. */
let bound: ZlWorkerApi | null = null
export function setZlApi(api: ZlWorkerApi | null): void {
  bound = api
}
export const zlApi = (): ZlWorkerApi | null => bound

type ServerRow = { id: string; name: string | null; owner: number | null; locked: number; owner_name: string | null; owner_locked: number | null }
const SEL = 'SELECT s.id, s.name, s.owner, s.locked, us.username AS owner_name, us.locked AS owner_locked FROM servers s LEFT JOIN users us ON us.id = s.owner'

const err = (status: number, code: string, message: string) => json(status, { ok: false, error: code, message })
const out = (r: ZlRes) => (r.ok ? json(200, r) : err(r.status, 'zalo', r.error))

export async function zlRoute(req: Request, env: Env, parts: string[], actor: ZlActor, readBody: () => Promise<B | null>, deps: ZlDeps, api: ZlWorkerApi | null = bound): Promise<Response> {
  const m = req.method
  if (!api) return err(503, 'zalo_missing', 'Worker này chưa có phần Zalo (cần bản Worker 0.1.7 trở lên).')
  if (parts.length === 2) {
    if (m !== 'GET') return err(405, 'method_not_allowed', 'Phương thức không hợp lệ')
    const st = env.DB.prepare(actor.role === 'admin' ? `${SEL} WHERE s.id <> '' ORDER BY s.created DESC, s.seen DESC LIMIT 200` : `${SEL} WHERE s.id <> '' AND s.owner = ? ORDER BY s.created DESC, s.seen DESC LIMIT 200`)
    const rows = (await (actor.role === 'admin' ? st : st.bind(actor.id)).all<ServerRow>()).results
    const servers = []
    for (const s of rows) {
      const c = await api.counts(env, s.id)
      servers.push({ id: s.id, name: s.name || s.id, owner_name: actor.role === 'admin' ? s.owner_name : null, locked: s.locked === 1 || s.owner_locked === 1, bots: c.bots, groups: c.groups })
    }
    return json(200, { now: deps.now, servers, crypto: Boolean(env.SYNC_KEY) })
  }
  const server = parts[2] ?? ''
  if (!SERVER_ID_RE.test(server)) return err(404, 'no_server', 'Không có VPS này')
  const s = await env.DB.prepare(`${SEL} WHERE s.id = ?`).bind(server).first<ServerRow>()
  if (!s || (actor.role !== 'admin' && s.owner !== actor.id)) return err(404, 'no_server', 'Không có VPS này')
  const [, , , kind, id, act] = parts
  if (parts.length > 6 || (id !== undefined && !ZL_ID_RE.test(id))) return err(404, 'not_found', 'Không tìm thấy')
  if (parts.length === 3) {
    if (m !== 'GET') return err(405, 'method_not_allowed', 'Phương thức không hợp lệ')
    const meta = tgFormatMeta()
    return json(200, {
      now: deps.now,
      server: { id: s.id, name: s.name || s.id },
      ...(await api.view(env, server, deps)),
      fmt_meta: { kinds: meta.kinds, placeholders: meta.placeholders, template_max: meta.template_max, presets: meta.presets, sample_vars: meta.sample_vars },
      text_max: ZL_TEXT_MAX,
    })
  }
  const locked = s.locked === 1 || s.owner_locked === 1
  const readOnly = (act === 'check' || act === 'discover') && m === 'POST'
  if (locked && !readOnly && kind !== 'preview') return err(403, 'server_locked', 'VPS hoặc tài khoản chủ VPS đang bị Admin khóa')
  if (!env.SYNC_KEY) return err(503, 'sync_disabled', 'Worker chưa có secret SYNC_KEY (cần để mã hóa token). Admin thêm SYNC_KEY ở Cloudflare Dashboard → Workers & Pages → ocean-relay → Settings → Variables and Secrets.')

  let body: B = {}
  if (m === 'POST' || m === 'PATCH') {
    const b = await readBody()
    if (!b) return err(400, 'bad_json', 'Dữ liệu gửi lên không đọc được')
    body = b
  }
  if (kind === 'preview' && parts.length === 4 && m === 'POST') return out(await api.preview(env, server, body, deps))
  if (kind === 'bots') {
    if (id === undefined && m === 'POST') return out(await api.createBot(env, server, body, deps))
    if (id !== undefined && act === undefined && m === 'PATCH') return out(await api.updateBot(env, server, id, body, deps))
    if (id !== undefined && act === undefined && m === 'DELETE') return out(await api.deleteBot(env, server, id, deps))
    if (id !== undefined && act === 'check' && m === 'POST') return out(await api.checkBot(env, server, id, deps))
    if (id !== undefined && act === 'discover' && m === 'POST') return out(await api.discover(env, server, id, deps))
  }
  if (kind === 'groups') {
    if (id === undefined && m === 'POST') return out(await api.createGroup(env, server, body, deps))
    if (id !== undefined && act === undefined && m === 'PATCH') return out(await api.updateGroup(env, server, id, body, deps))
    if (id !== undefined && act === undefined && m === 'DELETE') return out(await api.deleteGroup(env, server, id, deps))
    if (id !== undefined && act === 'check' && m === 'POST') return out(await api.checkGroup(env, server, id, deps))
    if (id !== undefined && act === 'test' && m === 'POST') return out(await api.testGroup(env, server, id, deps))
  }
  return err(404, 'not_found', 'Không tìm thấy')
}
