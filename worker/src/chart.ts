import { parseChartStyleInput } from '../../src/shared/chart-style'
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
  const op = parts[3] ?? ''
  if ((op !== 'preview' && op !== 'terminals' && op !== 'check') || parts.length > 4) return err(404, 'not_found', 'Không tìm thấy')
  if (req.method !== 'POST') return err(405, 'method_not_allowed', 'Phương thức không hợp lệ')
  const s = await serverFor(env, actor, server)
  if (!s) return err(404, 'no_server', 'Không có VPS này')
  // 0.2.0: bảng "Terminal lấy nến" và nút "Kiểm tra nến": VPS (có EA) trả danh sách terminal / kết quả kiểm nến, Worker chỉ chuyển.
  if (op === 'terminals' || op === 'check') {
    const b = (await req.json().catch(() => ({}))) as { symbol?: unknown; tf?: unknown; bars?: unknown } | null
    const fwd: Record<string, unknown> = { op }
    if (op === 'check' && b) {
      if (typeof b.symbol === 'string' && /^[A-Za-z0-9:._#-]{1,32}$/.test(b.symbol.trim())) fwd.symbol = b.symbol.trim()
      if (typeof b.tf === 'string' && /^[A-Za-z0-9]{1,4}$/.test(b.tf.trim())) fwd.tf = b.tf.trim()
      if (typeof b.bars === 'number' && Number.isInteger(b.bars)) fwd.bars = b.bars
    }
    const r = await vpsProfitCall(env, server, fwd, deps.now, deps.fetchFn, 25_000, '/api/chart/remote')
    if (!r.ok) return json(200, { ok: false, why: r.why })
    const j = (await r.res.json().catch(() => null)) as Record<string, unknown> | null
    if (!r.res.ok || !j) return json(200, { ok: false, why: r.res.status === 400 ? 'VPS chưa hỗ trợ (cần bản cài 0.2.0).' : 'VPS không trả lời được.' })
    return json(200, { ok: true, data: j })
  }
  // Kiểu ảnh của nhóm (chart-style, 0.1.8): giao diện gửi kèm mã nhóm + kiểu đang hiện (chưa lưu cũng được); VPS kiểm và dựng.
  const body = (await req.json().catch(() => ({}))) as { group?: unknown; style?: unknown } | null
  const fwd: Record<string, unknown> = { op: 'preview' }
  if (body && typeof body.group === 'string' && /^[a-z]{1,3}_[A-Za-z0-9_-]{1,40}$/.test(body.group)) fwd.group = body.group
  if (body && body.style !== undefined) {
    const cs = parseChartStyleInput(body.style)
    if (!cs.ok) return err(400, 'bad_chart_style', cs.error)
    fwd.style = body.style
  }
  const r = await vpsProfitCall(env, server, fwd, deps.now, deps.fetchFn, 20_000, '/api/chart/remote')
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
    if (j && typeof j.error === 'string' && (r.res.status === 500 || r.res.status === 400)) why = j.error.slice(0, 200)
    // VPS bản cũ (0.1.7) không biết kiểu ảnh: ảnh vẫn dựng nhưng theo kiểu mặc định.
  }
  return json(200, { ok: false, why })
}
