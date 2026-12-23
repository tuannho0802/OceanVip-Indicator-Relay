import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { deriveServerKey } from '../src/shared/connect'
import { signBody } from '../src/shared/hmac'
import { type Env, handle as workerHandle } from '../worker/src/handler'
import { SYNC_KEY, baseCfg, fakeD1 } from './helpers'
import { BOT_ID, TOKEN, fail, fakeTelegram, me, ok } from './tg-fake'

const TOKEN2 = '6000000001:BBEhBP0av28lTtrb3XjVbWPAbzzRgN8Zz9q'
const J = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let app: App
let base = ''
let now = 1_800_000_000
let tgChat: Record<string, unknown> = {}
let tgMember: Record<string, unknown> = {}
let tg = fakeTelegram(() => me)

async function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(`${base}${path}`, { method, headers: { ...(method === 'GET' ? {} : J), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  return { status: r.status, text, json: JSON.parse(text) as Record<string, any> }
}

async function start(over: Parameters<typeof baseCfg>[0] = {}, fetchFn?: typeof fetch) {
  tg = fakeTelegram((method) => {
    if (method === 'getMe') return me
    if (method === 'getChat') return ok(tgChat)
    if (method === 'getChatMember') return ok(tgMember)
    return fail(400, 'không được gửi')
  })
  app = createApp(baseCfg(over), { clock: () => now, telegramFetch: fetchFn ?? tg.fetchFn })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
}
let closed = new WeakSet<App>()
afterEach(() => {
  if (app && !closed.has(app)) app.close()
  closed.add(app)
})

describe('bản cài: lưu bot + nhóm, gán bot, kiểm tra', () => {
  beforeEach(async () => {
    now = 1_800_000_000
    tgChat = { id: -1001234567890, type: 'supergroup', title: 'Nhóm VIP', permissions: { can_send_messages: true } }
    tgMember = { status: 'administrator' }
    await start()
  })

  it('lưu bot: token không bao giờ quay lại trình duyệt, chỉ có dạng rút gọn', async () => {
    const r = await req('POST', '/api/tg/bots', { name: 'Bot VIP', token: ` ${TOKEN} ` })
    expect(r.status).toBe(200)
    const v = await req('GET', '/api/tg')
    expect(v.text).not.toContain(TOKEN)
    expect(v.text).not.toContain(TOKEN.split(':')[1])
    expect(v.json.bots).toEqual([expect.objectContaining({ name: 'Bot VIP', token_hint: '7123456789:…Ab3x', bot_user_id: BOT_ID, chats: 0 })])
    expect(v.json.sync).toMatchObject({ mode: 'local' })
    // Lưu trùng token: báo đã có, không tạo bản thứ hai.
    expect((await req('POST', '/api/tg/bots', { name: 'Bot 2', token: TOKEN })).status).toBe(409)
    expect((await req('POST', '/api/tg/bots', { name: 'Bot 3', token: 'abc' })).json.error).toContain('BotFather')
  })

  it('1 bot nhiều nhóm, 1 nhóm 1 bot: thêm lại cùng chat ID bị từ chối, đổi bot = sửa dòng có sẵn', async () => {
    const b1 = (await req('POST', '/api/tg/bots', { name: 'A', token: TOKEN })).json.id as string
    const b2 = (await req('POST', '/api/tg/bots', { name: 'B', token: TOKEN2 })).json.id as string
    const c1 = await req('POST', '/api/tg/chats', { name: 'Nhóm 1', chat_id: '-1001', bot: b1 })
    const c2 = await req('POST', '/api/tg/chats', { name: 'Nhóm 2', chat_id: '-1002', bot: b1 })
    expect(c1.status).toBe(200)
    expect(c2.status).toBe(200)
    const dup = await req('POST', '/api/tg/chats', { name: 'Nhóm 1 lần nữa', chat_id: ' -1001 ', bot: b2 })
    expect(dup.status).toBe(409)
    expect(dup.json.error).toContain('Mỗi nhóm chỉ gắn một bot')
    // Đổi chat ID của nhóm 2 thành chat ID của nhóm 1: cũng bị từ chối.
    expect((await req('PATCH', `/api/tg/chats/${c2.json.id}`, { chat_id: '-1001' })).status).toBe(409)
    expect((await req('PATCH', `/api/tg/chats/${c1.json.id}`, { bot: b2 })).status).toBe(200)
    const v = (await req('GET', '/api/tg')).json
    expect(v.bots.find((b: any) => b.id === b1).chats).toBe(1)
    expect(v.bots.find((b: any) => b.id === b2).chats).toBe(1)
    // Ở tầng dữ liệu: chỉ mục UNIQUE không cho hai dòng sống cùng chat ID kể cả khi ghi thẳng vào DB.
    expect(() => app.store.db.prepare("INSERT INTO tg_chats (id, name, chat_id, bot, updated) VALUES ('c_zzzzzzzzzzzz','x','-1001',NULL,1)").run()).toThrow()
  })

  it('công tắc từng nhóm (nhận tín hiệu, trả lời tin cũ) và routes() cho đường đẩy tín hiệu', async () => {
    const b1 = (await req('POST', '/api/tg/bots', { name: 'A', token: TOKEN })).json.id as string
    const a = (await req('POST', '/api/tg/chats', { name: 'Có bot', chat_id: '-1001', bot: b1, reply_prev: false })).json.id
    await req('POST', '/api/tg/chats', { name: 'Chưa gán', chat_id: '-1002' })
    const off = (await req('POST', '/api/tg/chats', { name: 'Tắt', chat_id: '-1003', bot: b1 })).json.id
    await req('PATCH', `/api/tg/chats/${off}`, { enabled: false })
    expect(app.telegram.routes()).toEqual([{ chat: { id: a, name: 'Có bot', chat_id: '-1001', reply_prev: false, need_entry: true, tpl: {}, syms: ['XAUUSD'] }, bot: { id: b1, name: 'A', token: TOKEN } }])
    await req('PATCH', `/api/tg/chats/${a}`, { reply_prev: true })
    expect(app.telegram.routes()[0]?.chat.reply_prev).toBe(true)
  })

  it('xóa bot: các nhóm dùng bot đó về "chưa gán", token bị xóa khỏi DB', async () => {
    const b1 = (await req('POST', '/api/tg/bots', { name: 'A', token: TOKEN })).json.id as string
    await req('POST', '/api/tg/chats', { name: 'N', chat_id: '-1001', bot: b1 })
    const r = await req('DELETE', `/api/tg/bots/${b1}`)
    expect(r.json).toMatchObject({ ok: true, unassigned: 1 })
    const v = (await req('GET', '/api/tg')).json
    expect(v.bots).toEqual([])
    expect(v.chats[0].bot).toBeNull()
    expect(JSON.stringify(app.store.db.prepare('SELECT * FROM tg_bots').all())).not.toContain(TOKEN)
  })

  it('Kiểm tra nhóm: chỉ đọc (getMe/getChat/getChatMember), lưu kết quả, hiện trên danh sách', async () => {
    const b1 = (await req('POST', '/api/tg/bots', { name: 'A', token: TOKEN })).json.id as string
    const c = (await req('POST', '/api/tg/chats', { name: 'N', chat_id: '-1001234567890', bot: b1 })).json.id
    const r = await req('POST', `/api/tg/chats/${c}/check`)
    expect(r.json).toMatchObject({ ok: true, check: { ok: true, level: 'ok', status: 'administrator' } })
    expect(tg.calls.map((x) => x.method)).toEqual(['getMe', 'getChat', 'getChatMember'])
    const v = (await req('GET', '/api/tg')).json
    expect(v.chats[0]).toMatchObject({ chat_type: 'supergroup', title: 'Nhóm VIP', check: { ok: true } })
    expect(v.bots[0].username).toBe('ocean_signal_bot')
    // Chưa gán bot: báo rõ, không gọi Telegram.
    const c2 = (await req('POST', '/api/tg/chats', { name: 'N2', chat_id: '-1002' })).json.id
    const r2 = await req('POST', `/api/tg/chats/${c2}/check`)
    expect(r2.status).toBe(400)
    expect(r2.json.error).toContain('chưa gán bot')
  })

  it('chỉ từ chính VPS: qua tunnel (cf-connecting-ip) bị 403; ghi thiếu header x-ocean-setup bị 400', async () => {
    expect((await req('GET', '/api/tg', undefined, { 'cf-connecting-ip': '1.2.3.4' })).status).toBe(403)
    expect((await req('POST', '/api/tg/bots', { name: 'A', token: TOKEN }, { 'cf-connecting-ip': '1.2.3.4' })).status).toBe(403)
    const r = await fetch(`${base}/api/tg/bots`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'A', token: TOKEN }) })
    expect(r.status).toBe(400)
    expect((await req('GET', '/api/tg')).json.bots).toEqual([])
  })
})

describe('bản cài: chat nhóm thường lên supergroup', () => {
  it('Kiểm tra tự cập nhật chat ID mới', async () => {
    const tgm = fakeTelegram((m, p) =>
      m === 'getMe' ? me : m === 'getChat' && p.chat_id === '-4012345678' ? fail(400, 'Bad Request: group chat was upgraded to a supergroup chat', { migrate_to_chat_id: -1009 }) : m === 'getChat' ? ok({ id: -1009, type: 'supergroup', title: 'N' }) : ok({ status: 'member' }),
    )
    await start({}, tgm.fetchFn)
    const b1 = (await req('POST', '/api/tg/bots', { name: 'A', token: TOKEN })).json.id as string
    const c = (await req('POST', '/api/tg/chats', { name: 'N', chat_id: '-4012345678', bot: b1 })).json.id
    const r = await req('POST', `/api/tg/chats/${c}/check`)
    expect(r.json).toMatchObject({ ok: true, migrated: true, chat: { chat_id: '-1009' } })
  })
})

describe('bản cài ⇄ Worker: đồng bộ hai chiều', () => {
  const VPS = 'vps-tg-01'
  let workerEnv: Env & { DB: ReturnType<typeof fakeD1> }
  let wcalls: { method: string; path: string }[] = []

  beforeEach(async () => {
    now = 1_800_000_000
    wcalls = []
    workerEnv = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY }
    const key = await deriveServerKey(SYNC_KEY, VPS)
    const tgFake = fakeTelegram(() => me)
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input))
      if (u.origin === 'https://api.telegram.org') return tgFake.fetchFn(input, init)
      wcalls.push({ method: init?.method ?? 'GET', path: u.pathname })
      return workerHandle(new Request(String(input), init), workerEnv, { waitUntil() {} }, { now: () => now })
    }) as typeof fetch
    await start({ workerUrl: 'https://worker.test', syncKey: key, serverId: VPS }, fetchFn)
  })

  it('sửa trên VPS được gửi lên Worker; Worker lưu token đã mã hóa', async () => {
    const b = (await req('POST', '/api/tg/bots', { name: 'A', token: TOKEN })).json.id as string
    await req('POST', '/api/tg/chats', { name: 'N', chat_id: '-1001', bot: b })
    await sleep(500)
    await app.telegram.syncNow()
    expect(wcalls.some((c) => c.method === 'PUT' && c.path === '/api/telegram')).toBe(true)
    const rows = workerEnv.DB.raw.prepare('SELECT * FROM tg_bots').all() as Record<string, unknown>[]
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain(TOKEN.split(':')[1])
    expect(rows[0]).toMatchObject({ server: VPS, name: 'A', token_hint: '7123456789:…Ab3x' })
    expect(workerEnv.DB.raw.prepare('SELECT chat_id, bot FROM tg_chats').all()).toEqual([{ chat_id: '-1001', bot: b }])
    expect((await req('GET', '/api/tg')).json.sync).toMatchObject({ mode: 'worker', dirty: false, error: '' })
  })

  it('đổi trên Worker: /api/pull báo tg_rev mới, VPS tải về; /api/tg/notify có chữ ký thì VPS tải ngay', async () => {
    const b = (await req('POST', '/api/tg/bots', { name: 'A', token: TOKEN })).json.id as string
    await sleep(400)
    await app.telegram.syncNow()
    // Giả lập Worker đổi tên bot (như người dùng sửa ở trang Worker).
    workerEnv.DB.raw.prepare("UPDATE tg_bots SET name = 'Đổi ở Worker', updated = ? WHERE id = ?").run(now + 10, b)
    workerEnv.DB.raw.prepare('UPDATE tg_state SET rev = rev + 1').run()
    app.telegram.onPull({ tg_rev: 99 })
    await sleep(400)
    await app.telegram.syncNow()
    expect((await req('GET', '/api/tg')).json.bots[0].name).toBe('Đổi ở Worker')

    // notify: sai chữ ký bị 401, đúng thì 200.
    const key = await deriveServerKey(SYNC_KEY, VPS)
    const body = JSON.stringify({ rev: 100 })
    const bad = await fetch(`${base}/api/tg/notify`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-ts': String(now), 'x-ocean-sig': 'x' }, body })
    expect(bad.status).toBe(401)
    const good = await fetch(`${base}/api/tg/notify`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-ts': String(now), 'x-ocean-sig': await signBody(key, now, body) }, body })
    expect(good.status).toBe(200)
  })

  it('sửa cùng lúc ở hai nơi: gộp theo từng bản ghi, không mất bên nào', async () => {
    const b = (await req('POST', '/api/tg/bots', { name: 'A', token: TOKEN })).json.id as string
    await sleep(400)
    await app.telegram.syncNow()
    // Worker thêm một nhóm (trực tiếp vào D1 như trang Worker làm), VPS thêm một nhóm khác khi chưa kịp tải về.
    workerEnv.DB.raw.prepare("INSERT INTO tg_chats (server, id, name, chat_id, bot, updated) VALUES (?, 'c_worker000001', 'Từ Worker', '-1005', ?, ?)").run(VPS, b, now + 5)
    workerEnv.DB.raw.prepare('UPDATE tg_state SET rev = rev + 1').run()
    await req('POST', '/api/tg/chats', { name: 'Từ VPS', chat_id: '-1006', bot: b })
    await sleep(400)
    await app.telegram.syncNow()
    const names = (await req('GET', '/api/tg')).json.chats.map((c: any) => c.name).sort()
    expect(names).toEqual(['Từ VPS', 'Từ Worker'])
    expect((workerEnv.DB.raw.prepare('SELECT name FROM tg_chats WHERE deleted = 0 ORDER BY name').all() as { name: string }[]).map((r) => r.name)).toEqual(['Từ VPS', 'Từ Worker'])
  })

  it('Worker không trả lời: thay đổi vẫn lưu trên VPS, báo lỗi đồng bộ, lần sau tự gửi', async () => {
    app.close()
    closed.add(app)
    let down = true
    const real = (async (input: string | URL | Request, init?: RequestInit) => {
      if (down) throw new Error('fetch failed')
      return workerHandle(new Request(String(input), init), workerEnv, { waitUntil() {} }, { now: () => now })
    }) as typeof fetch
    await start({ workerUrl: 'https://worker.test', syncKey: await deriveServerKey(SYNC_KEY, VPS), serverId: VPS }, real)
    await req('POST', '/api/tg/bots', { name: 'A', token: TOKEN })
    await sleep(400)
    await app.telegram.syncNow()
    expect((await req('GET', '/api/tg')).json.sync).toMatchObject({ dirty: true, error: 'fetch failed' })
    down = false
    app.telegram.onPull({ tg_rev: 0 })
    await sleep(400)
    await app.telegram.syncNow()
    expect((await req('GET', '/api/tg')).json.sync).toMatchObject({ dirty: false, error: '' })
    expect(workerEnv.DB.raw.prepare('SELECT COUNT(*) AS c FROM tg_bots').get()).toEqual({ c: 1 })
  })
})

describe('kéo bù đưa tg_rev cho phần Telegram', () => {
  it('WorkerSync gọi onPull với phản hồi /api/pull (có tg_rev khi Worker có cấu hình Telegram)', async () => {
    const { WorkerSync } = await import('../src/server/worker-sync')
    const VPS = 'vps-pull-01'
    const env: Env & { DB: ReturnType<typeof fakeD1> } = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY }
    env.DB.raw.prepare("INSERT INTO tg_state (server, rev) VALUES (?, 7)").run(VPS)
    const seen: unknown[] = []
    const sync = new WorkerSync({
      workerUrl: 'https://worker.test', syncKey: await deriveServerKey(SYNC_KEY, VPS), serverId: VPS, pollSec: 300,
      log: { debug() {}, info() {}, warn() {}, error() {} }, ingest: () => 'new', onPull: (d) => seen.push(d.tg_rev),
      fetchFn: (async (i: string | URL | Request, init?: RequestInit) => workerHandle(new Request(String(i), init), env, { waitUntil() {} }, { now: () => now })) as typeof fetch,
    })
    expect(await sync.pullOnce()).toBe(true)
    expect(seen).toEqual([7])
  })
})
