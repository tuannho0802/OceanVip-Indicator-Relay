import type { Ctx, Env } from './handler'
import { json } from './http'
import { vpsProfitCall } from './parity'
import { type Actor, serverFor } from './telegram'

/**
 * Tab "Terminal" của trang Worker (bản 0.2.4, terminal-health): bảng tình trạng từng terminal của một VPS, nút Xóa terminal đã mất kết nối,
 * số ngày tự gỡ terminal im lặng. Dữ liệu sống ở VPS (Server biết EA nào đang ping), nên Worker hỏi VPS qua đường ký HMAC sẵn có
 * (POST /api/terms/remote, như /api/chart/remote). Mỗi lần hỏi được thì lưu bản chụp vào kv (`termhealth:<server>`) để khi VPS không trả
 * lời trang vẫn hiện bảng gần nhất (ghi rõ giờ chụp). Không cần bảng D1 mới.
 *
 *  - GET   /api/terms/:server           bảng (sống, hoặc bản chụp gần nhất + lý do VPS không trả lời)
 *  - POST  /api/terms/:server/delete    {tid}: VPS kiểm lại (chỉ xóa terminal đã mất kết nối ≥ 60 giây), xóa; tài khoản không còn terminal
 *                                       nào thì Worker gỡ ngay khỏi tab Bật/tắt EA (VPS cũng báo lại qua /api/accounts).
 *  - PATCH /api/terms/:server           {forgetDays}: tự gỡ terminal im lặng quá N ngày (0 = tắt).
 */

type Deps = { now: number; fetchFn: typeof fetch; ctx: Ctx }
const err = (code: number, error: string, message: string): Response => json(code, { ok: false, error, message })
const SNAP = (server: string) => `termhealth:${server}`
const TID_RE = /^[A-Za-z0-9._:@-]{1,64}$/

async function snapshot(env: Env, server: string): Promise<{ at: number; board: unknown } | null> {
  const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(SNAP(server)).first<{ v: string }>()
  if (!r) return null
  try {
    const j = JSON.parse(r.v) as { at?: unknown; board?: unknown }
    return typeof j.at === 'number' && j.board && typeof j.board === 'object' ? { at: j.at, board: j.board } : null
  } catch {
    return null
  }
}

async function keep(env: Env, server: string, now: number, board: unknown): Promise<void> {
  const v = JSON.stringify({ at: now, board })
  // Bảng vài chục terminal chỉ vài KB; quá lớn thì bỏ qua (không giữ bản chụp còn hơn làm hỏng kv).
  if (v.length > 200_000) return
  await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(SNAP(server), v).run()
}

/** Gọi VPS; trả JSON của VPS hoặc lý do không gọi được. */
async function ask(env: Env, server: string, body: Record<string, unknown>, deps: Deps): Promise<{ ok: true; status: number; j: Record<string, unknown> } | { ok: false; why: string }> {
  const r = await vpsProfitCall(env, server, body, deps.now, deps.fetchFn, 15_000, '/api/terms/remote')
  if (!r.ok) return { ok: false, why: r.why.replace('0.1.7', '0.2.4') }
  const j = (await r.res.json().catch(() => null)) as Record<string, unknown> | null
  if (!j) return { ok: false, why: 'VPS không trả lời được.' }
  if (r.res.status === 400 && j.error === 'bad_op') return { ok: false, why: 'Bản cài trên VPS cũ hơn 0.2.4 (chưa có bảng tình trạng terminal). Cập nhật bản cài.' }
  return { ok: true, status: r.res.status, j }
}

export async function termsRoute(req: Request, env: Env, parts: string[], actor: Actor, readBody: () => Promise<Record<string, unknown> | null>, deps: Deps): Promise<Response> {
  const server = parts[2] ?? ''
  const op = parts[3] ?? ''
  if (parts.length > 4 || (op !== '' && op !== 'delete')) return err(404, 'not_found', 'Không tìm thấy')
  const s = await serverFor(env, actor, server)
  if (!s) return err(404, 'no_server', 'Không có VPS này')
  const m = req.method
  if (op === '' && m === 'GET') {
    const r = await ask(env, server, { op: 'board' }, deps)
    if (r.ok && r.status === 200) {
      await keep(env, server, deps.now, r.j)
      return json(200, { ok: true, live: true, at: deps.now, board: r.j })
    }
    const why = r.ok ? 'VPS không trả lời được.' : r.why
    const snap = await snapshot(env, server)
    if (snap) return json(200, { ok: true, live: false, why, at: snap.at, board: snap.board })
    return json(200, { ok: false, why })
  }
  if ((op === 'delete' && m === 'POST') || (op === '' && m === 'PATCH')) {
    if (s.locked === 1 || s.owner_locked === 1) return err(403, 'server_locked', 'VPS hoặc tài khoản chủ VPS đang bị Admin khóa')
    const b = await readBody()
    if (!b) return err(400, 'bad_json', 'Dữ liệu gửi lên không đọc được.')
    let fwd: Record<string, unknown>
    if (op === 'delete') {
      if (typeof b.tid !== 'string' || !TID_RE.test(b.tid)) return err(400, 'bad_tid', 'Mã terminal không hợp lệ.')
      fwd = { op: 'delete', tid: b.tid }
    } else {
      if (!('forgetDays' in b)) return err(400, 'bad_request', 'Thiếu forgetDays.')
      fwd = { op: 'set', forgetDays: b.forgetDays }
    }
    const r = await ask(env, server, fwd, deps)
    // Xóa cần VPS kiểm (chỉ VPS biết EA còn ping không): VPS không trả lời thì không xóa.
    if (!r.ok) return json(200, { ok: false, why: `${r.why} Terminal chỉ xóa được khi VPS đang online (VPS kiểm EA đã mất kết nối thật chưa).` })
    const board = r.j.board
    if (board && typeof board === 'object') await keep(env, server, deps.now, board)
    if (r.j.ok !== true) return json(200, { ok: false, why: typeof r.j.message === 'string' ? r.j.message : 'VPS từ chối.', board: board ?? null })
    if (op === 'delete' && r.j.login_gone === true && typeof r.j.login === 'string' && /^\d{1,20}$/.test(r.j.login)) {
      await env.DB.prepare('DELETE FROM accounts WHERE server = ? AND login = ?').bind(server, r.j.login).run()
    }
    return json(200, { ok: true, live: true, at: deps.now, board, ...(op === 'delete' ? { login: r.j.login ?? null, login_gone: r.j.login_gone === true } : { forgetDays: r.j.forgetDays }) })
  }
  return err(405, 'method_not_allowed', 'Phương thức không hợp lệ')
}
