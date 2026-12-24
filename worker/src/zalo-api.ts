import { defaultTgFormat, previewTemplate, sanitizeTgFormat, type TgFormat } from '../../src/shared/tg-format'
import { zaloPreviewFromTg } from '../../src/shared/zalo-preview'
import type { Env } from './handler'
import { tgChanged } from './telegram'
import {
  zlCheckBot,
  zlCheckGroup,
  zlCreateBotW,
  zlCreateGroupW,
  zlDeleteBotW,
  zlDeleteGroupW,
  zlDiscover,
  zlTestGroup,
  zlUpdateBotW,
  zlUpdateGroupW,
  zlView,
  type ZlDeps as CoreDeps,
} from './zalo'
import { type ZlDeps, type ZlWorkerApi, setZlApi } from './zalo-routes'

/**
 * Nối route quản lý Zalo (zalo-routes.ts, zalo-manage) với các hàm thật của worker/src/zalo.ts (zalo-core). Nạp tệp này (app.ts) là gắn.
 * Mọi lệnh ghi tăng rev chung với Telegram và báo VPS (tgChanged), như sửa Telegram.
 */
async function readFmt(env: Env, server: string): Promise<TgFormat | undefined> {
  const r = await env.DB.prepare('SELECT fmt_json FROM tg_state WHERE server = ?').bind(server).first<{ fmt_json: string | null }>()
  if (!r?.fmt_json) return undefined
  try {
    return sanitizeTgFormat(JSON.parse(r.fmt_json))
  } catch {
    return undefined
  }
}
const core = (env: Env, server: string, d: ZlDeps): CoreDeps => ({ ...d, changed: tgChanged, format: () => readFmt(env, server) })
const missing = (e: unknown) => /no such table/i.test(String((e as Error)?.message ?? e))

export const zaloWorkerApi: ZlWorkerApi = {
  async view(env, server) {
    const v = await zlView(env, server)
    const st = await env.DB.prepare('SELECT rev, fetched_rev FROM tg_state WHERE server = ?').bind(server).first<{ rev: number; fetched_rev: number }>()
    return { ...v, sync: { vps_synced: (st?.fetched_rev ?? 0) >= (st?.rev ?? 0) } }
  },
  createBot: (env, server, b, d) => zlCreateBotW(env, server, b, core(env, server, d)),
  updateBot: (env, server, id, b, d) => zlUpdateBotW(env, server, id, b, core(env, server, d)),
  deleteBot: (env, server, id, d) => zlDeleteBotW(env, server, id, core(env, server, d)),
  checkBot: (env, server, id, d) => zlCheckBot(env, server, id, core(env, server, d)),
  discover: (env, server, id, d) => zlDiscover(env, server, id, core(env, server, d)),
  createGroup: (env, server, b, d) => zlCreateGroupW(env, server, b, core(env, server, d)),
  updateGroup: (env, server, id, b, d) => zlUpdateGroupW(env, server, id, b, core(env, server, d)),
  deleteGroup: (env, server, id, d) => zlDeleteGroupW(env, server, id, core(env, server, d)),
  checkGroup: (env, server, id, d) => zlCheckGroup(env, server, id, core(env, server, d)),
  testGroup: (env, server, id, d) => zlTestGroup(env, server, id, core(env, server, d)),
  async preview(env, server, b, d) {
    const r = previewTemplate(b, (await readFmt(env, server)) ?? defaultTgFormat(), d.now)
    return r.ok ? zaloPreviewFromTg({ ...r, ok: true as const }) : { ok: false, status: 400, error: r.error }
  },
  async counts(env, server) {
    try {
      const b = await env.DB.prepare('SELECT COUNT(*) AS n FROM zl_bots WHERE server = ? AND deleted = 0').bind(server).first<{ n: number }>()
      const g = await env.DB.prepare('SELECT COUNT(*) AS n FROM zl_groups WHERE server = ? AND deleted = 0').bind(server).first<{ n: number }>()
      return { bots: b?.n ?? 0, groups: g?.n ?? 0 }
    } catch (e) {
      if (missing(e)) return { bots: 0, groups: 0 }
      throw e
    }
  },
}

setZlApi(zaloWorkerApi)
