import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { localTgResolver } from '../src/server/telegram-routes'
import { deriveServerKey } from '../src/shared/connect'
import { type TgDoc, mergeTgDocs, sanitizeTgDoc, tgRoutesOf } from '../src/shared/telegram'
import { zaloTgRoutes } from '../src/shared/telegram-push'
import { emptyZlPart, mergeZlParts, zlCreateBot, zlCreateGroup, zlRoutesOf, zlUpdateGroup } from '../src/shared/zalo'
import { type Env, handle } from '../worker/src/handler'
import { tgChanged } from '../worker/src/telegram'
import { defaultTgResolver } from '../worker/src/telegram-routes'
import { zlUpdateGroupW, zlView } from '../worker/src/zalo'
import { SYNC_KEY, baseCfg, fakeD1 } from './helpers'
import { ZGROUP, ZTOKEN, fakeZalo } from './zalo-fake'

/**
 * Round 6 gộp: công tắc ảnh chart (`chart`, chart-capture) và danh sách loại tin bỏ qua (`skip`, msg-skip) nằm cạnh nhau trên cùng nhóm
 * Telegram/Zalo. Kiểm hai trường không đè nhau khi đọc/ghi, gộp hai bản, nâng SQLite và đồng bộ VPS ⇄ Worker. Không gọi Telegram/Zalo thật.
 */

const TOKEN = '123456789:AAEhBP0av28d0aDqSaaaaaaaaaaaaaaaaaa'

describe('round 6: chart + skip trên cùng nhóm (phần dùng chung)', () => {
  it('Telegram: sanitize/route giữ cả hai; bản cũ (không biết cả hai) thắng thì gộp giữ cả hai của bên kia', () => {
    const bot = { id: 'b_aaaaaaaaaaaa', name: 'B', token: TOKEN, updated: 1 }
    const chat = { id: 'c_aaaaaaaaaaaa', name: 'A', chat_id: '-1001', bot: bot.id, reply_prev: true, enabled: true, updated: 10 }
    const mine: TgDoc = sanitizeTgDoc({ v: 1, bots: [bot], chats: [{ ...chat, chart: true, skip: ['tp2', 'card_period'] }] })
    expect(mine.chats[0]).toMatchObject({ chart: true, skip: ['tp2', 'card_period'] })
    expect(tgRoutesOf(mine)[0]?.chat).toMatchObject({ chart: true, skip: ['tp2', 'card_period'] })
    const old = sanitizeTgDoc({ v: 1, bots: [bot], chats: [{ ...chat, name: 'A2', updated: 20 }] })
    expect(mergeTgDocs(old, mine, 30).chats[0]).toMatchObject({ name: 'A2', chart: true, skip: ['tp2', 'card_period'] })
    // Bản mới hơn chỉ đổi một trường: trường kia giữ nguyên giá trị của chính nó.
    const newer = sanitizeTgDoc({ v: 1, bots: [bot], chats: [{ ...chat, chart: false, skip: ['tp2', 'card_period'], updated: 25 }] })
    expect(mergeTgDocs(newer, mine, 30).chats[0]).toMatchObject({ chart: false, skip: ['tp2', 'card_period'] })
  })

  it('Zalo: sửa chart rồi skip qua zlUpdateGroup không làm mất trường kia; gộp với bản cũ giữ cả hai', () => {
    const b = zlCreateBot(emptyZlPart(), { name: 'Bot', token: ZTOKEN }, 100, 'zb_aaaaaaaaaaaa')
    if (!b.ok) throw new Error(b.error)
    const g = zlCreateGroup(b.part, { name: 'Nhóm', chat_id: ZGROUP, bot: b.id }, 100, 'zg_aaaaaaaaaaaa')
    if (!g.ok) throw new Error(g.error)
    const c = zlUpdateGroup(g.part, g.id, { chart: true }, 101)
    if (!c.ok) throw new Error(c.error)
    const s = zlUpdateGroup(c.part, g.id, { skip: ['sl'] }, 102)
    if (!s.ok) throw new Error(s.error)
    expect(s.changed).toBe(true)
    expect(s.part.groups[0]).toMatchObject({ chart: true, skip: ['sl'] })
    expect(zlUpdateGroup(s.part, g.id, { chart: true, skip: ['sl'] }, 103)).toMatchObject({ ok: true, changed: false })
    expect(zlRoutesOf(s.part)[0]?.group).toMatchObject({ chart: true, skip: ['sl'] })
    expect(zaloTgRoutes(zlRoutesOf(s.part), undefined)[0]).toMatchObject({ chart: true, skip: ['sl'] })
    const old = { bots: s.part.bots, groups: s.part.groups.map((x) => ({ ...x, name: 'Đổi', updated: 200, skip: undefined, chart: undefined })) }
    expect(mergeZlParts(old, s.part, 300)?.groups[0]).toMatchObject({ name: 'Đổi', chart: true, skip: ['sl'] })
  })
})

describe('round 6: chart + skip lưu và đồng bộ VPS ⇄ Worker', () => {
  const SERVER = 'vps-round6'
  let app: App
  let now = 1_800_000_000
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  afterEach(() => app.close())

  it('bản cài PATCH cả hai cùng lúc → D1 có cả chart và skip_json → sửa ở Worker → VPS tải về đủ cả hai (Telegram và Zalo)', async () => {
    const zalo = fakeZalo()
    const workerEnv: Env & { DB: ReturnType<typeof fakeD1> } = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY }
    const key = await deriveServerKey(SYNC_KEY, SERVER)
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input))
      if (u.origin === 'https://bot-api.zaloplatforms.com') return zalo.fetchFn(input, init)
      if (u.origin === 'https://api.telegram.org') throw new Error('không gọi Telegram trong test này')
      return handle(new Request(String(input), init), workerEnv, { waitUntil() {} }, { now: () => now })
    }) as typeof fetch
    app = createApp(baseCfg({ workerUrl: 'https://worker.test', syncKey: key, serverId: SERVER }), { clock: () => now, telegramFetch: fetchFn })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const J = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
    const req = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(`${base}${p}`, { method, headers: method === 'GET' ? {} : J, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    const b = await req('POST', '/api/tg/bots', { name: 'Bot', token: TOKEN })
    const c = await req('POST', '/api/tg/chats', { name: 'Nhóm VIP', chat_id: '-1001', bot: b.json.id })
    const cid = c.json.id as string
    expect((await req('GET', '/api/tg')).json.chats[0]).toMatchObject({ skip: [], chart: false })
    expect((await req('PATCH', `/api/tg/chats/${cid}`, { chart: true, skip: ['tp1'] })).json).toMatchObject({ ok: true, changed: true })
    // Chỉ đổi một trường: trường kia giữ nguyên.
    expect((await req('PATCH', `/api/tg/chats/${cid}`, { skip: ['tp1', 'sl'] })).json).toMatchObject({ ok: true, changed: true })
    expect((await req('PATCH', `/api/tg/chats/${cid}`, { chart: true })).json).toMatchObject({ changed: false })
    expect((await req('GET', '/api/tg')).json.chats[0]).toMatchObject({ skip: ['tp1', 'sl'], chart: true })
    expect(localTgResolver(() => app.telegram).routes()[0]).toMatchObject({ chart: true, skip: ['tp1', 'sl'] })

    const zs = app.telegram.zalo
    const zb = zs.createBot({ name: 'Bot Zalo', token: ZTOKEN })
    const zg = zs.createGroup({ name: 'Nhóm Zalo', chat_id: ZGROUP, bot: zb.ok ? zb.id : null })
    const gid = (zg.ok ? zg.id : '') as string
    expect((await req('PATCH', `/api/zl/groups/${gid}`, { chart: true })).status).toBe(200)
    expect((await req('PATCH', `/api/zl/groups/${gid}`, { skip: ['protect'] })).status).toBe(200)
    expect(zs.view().groups[0]).toMatchObject({ chart: true, skip: ['protect'] })

    await sleep(400)
    await app.telegram.syncNow()
    expect(workerEnv.DB.raw.prepare('SELECT chart, skip_json FROM tg_chats').all()).toEqual([{ chart: 1, skip_json: '["tp1","sl"]' }])
    expect(workerEnv.DB.raw.prepare('SELECT chart, skip_json FROM zl_groups').all()).toEqual([{ chart: 1, skip_json: '["protect"]' }])
    // Worker dự phòng chỉ gửi chữ (ảnh chart chỉ VPS gửi), nên lượt giao của Worker chỉ cần `skip`.
    expect((await defaultTgResolver.routes(workerEnv, SERVER)).map((r) => r.skip)).toEqual([['tp1', 'sl'], ['protect']])
    expect(((await zlView(workerEnv, SERVER)) as { groups: Record<string, unknown>[] }).groups[0]).toMatchObject({ chart: true, skip: ['protect'] })

    // Sửa ở Worker: Telegram tắt chart (skip giữ nguyên), Zalo đổi skip (chart giữ nguyên).
    workerEnv.DB.raw.prepare('UPDATE servers SET owner = 1 WHERE id = ?').run(SERVER)
    const call = (p: string, init: RequestInit & { cookie?: string } = {}) => {
      const { cookie, ...rest } = init
      return handle(new Request(`https://worker.test${p}`, { ...rest, headers: { ...(rest.headers as Record<string, string>), ...(cookie ? { cookie } : {}) } }), { ...workerEnv, ADMIN_PASSWORD: 'admin-initial-pass' }, { waitUntil() {} }, { now: () => now, fetchFn })
    }
    const lr = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-initial-pass' }) })
    const cookie = (lr.headers.get('set-cookie') ?? '').split(';')[0] as string
    const send = async (method: string, p: string, body?: unknown) => {
      const r = await call(p, { method, cookie, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    await send('POST', '/api/password', { current: 'admin-initial-pass', next: 'admin-real-pass-9' })
    now += 10
    expect((await send('PATCH', `/api/tg/${SERVER}/chats/${cid}`, { chart: false })).json).toMatchObject({ ok: true, changed: true })
    expect((await send('GET', `/api/tg/${SERVER}`)).json.chats[0]).toMatchObject({ chart: false, skip: ['tp1', 'sl'] })
    const w = await zlUpdateGroupW(workerEnv, SERVER, gid, { skip: ['card_goal'] }, { now, fetchFn: zalo.fetchFn, ctx: { waitUntil() {} }, changed: tgChanged })
    expect(w.ok).toBe(true)
    now += 20
    app.telegram.onPull({ tg_rev: 99 })
    await sleep(400)
    await app.telegram.syncNow()
    expect(app.telegram.doc().chats[0]).toMatchObject({ chart: false, skip: ['tp1', 'sl'] })
    expect(zs.view().groups[0]).toMatchObject({ chart: true, skip: ['card_goal'] })
    expect(zalo.calls).toHaveLength(0)
  })
})
