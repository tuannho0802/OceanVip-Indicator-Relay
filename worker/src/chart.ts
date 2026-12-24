import type { Ctx, Env } from './handler'
import { json } from './http'
import { toB64, vpsProfitCall } from './parity'
import { type Actor, serverFor } from './telegram'

/**
 * Ảnh chart vị thế kèm tin Entry (bản 0.1.7, chart-capture) ở trang Worker:
 *  - Công tắc "Gửi ảnh chart" của từng nhóm Telegram/Zalo đi cùng bản đồng bộ (cột `chart`, migration 0018_chart.sql), sửa qua /api/tg, /api/zl.
 *  - POST /api/chart/:server/preview: nhờ VPS dựng ảnh từ tín hiệu Entry gần nhất (VPS có nến của EA, thư viện vẽ và phông), trả PNG base64.
 * Worker không tự vẽ ảnh chart và không gửi ảnh khi chạy dự phòng (chỉ gửi tin chữ): nến chỉ có ở VPS.
 */
type Deps = { now: number; fetchFn: typeof fetch; ctx: Ctx }
const err = (code: number, error: string, message: string): Response => json(code, { ok: false, error, message })

export async function chartRoute(req: Request, env: Env, parts: string[], actor: Actor, deps: Deps): Promise<Response> {
  const server = parts[2] ?? ''
  if (parts[3] !== 'preview' || parts.length > 4) return err(404, 'not_found', 'Không tìm thấy')
  if (req.method !== 'POST') return err(405, 'method_not_allowed', 'Phương thức không hợp lệ')
  const s = await serverFor(env, actor, server)
  if (!s) return err(404, 'no_server', 'Không có VPS này')
  const r = await vpsProfitCall(env, server, { op: 'preview' }, deps.now, deps.fetchFn, 20_000, '/api/chart/remote')
  if (r.ok && r.res.ok && /^image\/png/i.test(r.res.headers.get('content-type') ?? '')) {
    const png = new Uint8Array(await r.res.arrayBuffer())
    let info: unknown = null
    try {
      info = JSON.parse(r.res.headers.get('x-ocean-chart') ?? 'null')
    } catch {
      info = null
    }
    if (png.byteLength > 0) return json(200, { ok: true, png: toB64(png), info })
  }
  let why = r.ok ? 'VPS không dựng được ảnh chart.' : r.why
  if (r.ok) {
    const j = (await r.res.json().catch(() => null)) as { error?: unknown } | null
    if (j && typeof j.error === 'string' && r.res.status === 500) why = j.error.slice(0, 200)
  }
  return json(200, { ok: false, why })
}
