import type { IncomingMessage, ServerResponse } from 'node:http'
import { tgFormatMeta } from '../shared/tg-format'
import { ZL_TEXT_MAX, zaloPreviewFromTg } from '../shared/zalo-preview'
import type { TgHttpHelpers, TgResult } from './telegram'

/**
 * Route quản lý bot/nhóm Zalo cho trang Cài đặt bản cài (round5 zalo-manage). Chỉ là lớp HTTP: mọi việc đọc/ghi/kiểm tra/gửi thử nằm trong
 * `ZaloStore` của zalo-core (contracts/zalo-model.md mục 5), route này không đụng bảng zl_* bằng SQL riêng.
 *
 *   GET    /api/zl                        danh sách bot + nhóm + trạng thái đồng bộ Worker (dùng chung với Telegram)
 *   POST   /api/zl/bots                   {name, token}
 *   PATCH  /api/zl/bots/:id               {name?, token?}
 *   DELETE /api/zl/bots/:id
 *   POST   /api/zl/bots/:id/check         getMe, không gửi tin
 *   POST   /api/zl/bots/:id/discover      "Lấy ID nhóm": getUpdates ngắn, không gửi tin
 *   POST   /api/zl/groups                 {name, chat_id, bot?, enabled?, quote_prev?, card?, need_entry?, syms?, follow?, tpl?}
 *   PATCH  /api/zl/groups/:id             như trên, từng phần
 *   DELETE /api/zl/groups/:id
 *   POST   /api/zl/groups/:id/check       không gửi tin
 *   POST   /api/zl/groups/:id/test        gửi MỘT tin thử (trừ hạn mức tin hàng tháng của bot)
 *   POST   /api/zl/preview                xem trước mẫu tin dạng Zalo (chữ thường + in đậm/nghiêng/gạch, tối đa 2000 ký tự)
 *
 * Như /api/tg: chỉ từ chính VPS, mọi lệnh ghi cần header x-ocean-setup: 1 và JSON (chặn trang lạ gửi form ngầm). Token không bao giờ trả về.
 */

export { ZL_TEXT_MAX, zaloPreviewFromTg }
/** id bot `zb_` / nhóm `zg_` + 12 ký tự [a-z0-9] (contracts/zalo-model.md mục 2). */
export const ZL_ID_RE = /^z[bg]_[a-z0-9]{12}$/

type R = TgResult | Promise<TgResult>
/** Dạng tối thiểu của `app.telegram.zalo` (ZaloStore, src/server/zalo.ts) mà route này dùng. */
export type ZlStoreLike = {
  view(): Record<string, unknown>
  createBot(b: Record<string, unknown>): R
  updateBot(id: string, b: Record<string, unknown>): R
  deleteBot(id: string): R
  checkBot(id: string): R
  discover(id: string): R
  createGroup(b: Record<string, unknown>): R
  updateGroup(id: string, b: Record<string, unknown>): R
  deleteGroup(id: string): R
  checkGroup(id: string): R
  testGroup(id: string): R
  preview?(b: Record<string, unknown>): R
}
export type ZlTgLike = {
  syncView(): unknown
  preview(b: Record<string, unknown>): TgResult
}

export async function zaloHttp(
  req: IncomingMessage,
  res: ServerResponse,
  p: string,
  h: TgHttpHelpers,
  get: () => { zalo?: ZlStoreLike; tg: ZlTgLike },
): Promise<boolean> {
  if (p !== '/api/zl' && !p.startsWith('/api/zl/')) return false
  const m = req.method ?? 'GET'
  if (!h.local) return h.json(res, 403, { error: 'local_only' }), true
  const { zalo, tg } = get()
  if (!zalo) return h.json(res, 503, { ok: false, error: 'Bản cài này chưa có phần Zalo.' }), true
  if (m !== 'GET' && (req.headers['x-ocean-setup'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json'))) {
    return h.json(res, 400, { error: 'bad_request' }), true
  }
  let body: Record<string, unknown> = {}
  if (m === 'POST' || m === 'PATCH') {
    try {
      const t = await h.readBody(req, 64 * 1024)
      const v: unknown = t.trim() === '' ? {} : JSON.parse(t)
      if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('x')
      body = v as Record<string, unknown>
    } catch {
      return h.json(res, 400, { ok: false, error: 'Dữ liệu gửi lên không đọc được.' }), true
    }
  }
  const send = async (x: R) => {
    const r = await x
    return r.ok ? h.json(res, 200, r) : h.json(res, r.status, { ok: false, error: r.error })
  }
  const parts = p.split('/').filter(Boolean) // ['api','zl','groups',':id','test']
  const [, , kind, id, act] = parts
  if (parts.length > 5 || (id !== undefined && !ZL_ID_RE.test(id))) return h.json(res, 404, { error: 'not_found' }), true

  if (parts.length === 2 && m === 'GET') {
    const meta = tgFormatMeta()
    return h.json(res, 200, { ...zalo.view(), sync: tg.syncView(), fmt_meta: { kinds: meta.kinds, placeholders: meta.placeholders, template_max: meta.template_max, presets: meta.presets, sample_vars: meta.sample_vars }, text_max: ZL_TEXT_MAX }), true
  }
  if (kind === 'preview' && parts.length === 3 && m === 'POST') {
    return await send(zalo.preview ? zalo.preview(body) : zaloPreviewFromTg(tg.preview(body))), true
  }
  if (kind === 'bots') {
    if (id === undefined && m === 'POST') return await send(zalo.createBot(body)), true
    if (id !== undefined && act === undefined && m === 'PATCH') return await send(zalo.updateBot(id, body)), true
    if (id !== undefined && act === undefined && m === 'DELETE') return await send(zalo.deleteBot(id)), true
    if (id !== undefined && act === 'check' && m === 'POST') return await send(zalo.checkBot(id)), true
    if (id !== undefined && act === 'discover' && m === 'POST') return await send(zalo.discover(id)), true
  }
  if (kind === 'groups') {
    if (id === undefined && m === 'POST') return await send(zalo.createGroup(body)), true
    if (id !== undefined && act === undefined && m === 'PATCH') return await send(zalo.updateGroup(id, body)), true
    if (id !== undefined && act === undefined && m === 'DELETE') return await send(zalo.deleteGroup(id)), true
    if (id !== undefined && act === 'check' && m === 'POST') return await send(zalo.checkGroup(id)), true
    if (id !== undefined && act === 'test' && m === 'POST') return await send(zalo.testGroup(id)), true
  }
  return h.json(res, 404, { error: 'not_found' }), true
}
