import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deriveServerKey } from '../src/shared/connect'
import { signBody } from '../src/shared/hmac'
import { type Env, handle } from '../worker/src/handler'
import { decryptToken, tgRoutes } from '../worker/src/telegram'
import { SYNC_KEY, fakeD1 } from './helpers'
import { BOT_ID, TOKEN, fail, fakeTelegram, me, ok } from './tg-fake'
import { closePages, trackPage } from './dom'

const WORKER = 'https://relay.example.workers.dev'
const ADMIN_PW = 'admin-initial-pass'
const VPS_URL = 'https://abc-def.trycloudflare.com'

let now = 1_800_000_000
let env: Env & { DB: ReturnType<typeof fakeD1> }
let pending: Promise<unknown>[] = []
let notifies: { url: string; headers: Record<string, string>; body: string }[] = []
let tg = fakeTelegram(() => me)
let tgChat: Record<string, unknown> = {}
let tgMember: Record<string, unknown> = {}

const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
  const u = new URL(String(input))
  if (u.origin === 'https://api.telegram.org') return tg.fetchFn(input, init)
  notifies.push({ url: u.href, headers: init?.headers as Record<string, string>, body: String(init?.body) })
  return new Response('{"ok":true}')
}) as typeof fetch
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }

const call = (path: string, init: RequestInit & { cookie?: string } = {}) => {
  const { cookie, ...rest } = init
  return handle(new Request(`${WORKER}${path}`, { ...rest, headers: { ...(rest.headers as Record<string, string>), ...(cookie ? { cookie } : {}) } }), env, ctx, { now: () => now, fetchFn })
}
const send = async (method: string, path: string, body?: unknown, cookie?: string) => {
  const r = await call(path, { method, cookie, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  return { status: r.status, text, json: JSON.parse(text) as Record<string, any> }
}
async function login(username: string, password: string): Promise<string> {
  const r = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) })
  return (r.headers.get('set-cookie') ?? '').split(';')[0] as string
}
async function vps(id: string, owner: number | null) {
  env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, ?, ?, ?)').run(id, VPS_URL, now, owner, `VPS ${id}`, now)
}
const vpsCall = async (id: string, method: string, path: string, body?: unknown, key?: string) =>
  call(path, { method, headers: { authorization: `Bearer ${key ?? (await deriveServerKey(SYNC_KEY, id))}`, 'x-ocean-server': id, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })

let admin = ''
beforeEach(async () => {
  now = 1_800_000_000
  pending = []
  notifies = []
  tgChat = { id: -1001234567890, type: 'channel', title: 'Kênh VIP' }
  tgMember = { status: 'administrator', can_post_messages: true }
  tg = fakeTelegram((m) => (m === 'getMe' ? me : m === 'getChat' ? ok(tgChat) : m === 'getChatMember' ? ok(tgMember) : fail(400, 'không được gửi')))
  env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: ADMIN_PW }
  const c = await login('admin', ADMIN_PW)
  await send('POST', '/api/password', { current: ADMIN_PW, next: 'admin-real-pass-9' }, c)
  admin = c
  await vps('vps-a', 1)
})

describe('Worker: bot + nhóm Telegram theo VPS', () => {
  it('Admin lưu bot và nhóm: token mã hóa trong D1, không bao giờ trả cho trình duyệt; báo VPS có ký HMAC', async () => {
    const b = await send('POST', '/api/tg/vps-a/bots', { name: 'Bot VIP', token: TOKEN }, admin)
    expect(b.status).toBe(200)
    const c = await send('POST', '/api/tg/vps-a/chats', { name: 'Kênh VIP', chat_id: '-1001234567890', bot: b.json.id }, admin)
    expect(c.status).toBe(200)
    await Promise.all(pending)
    const raw = JSON.stringify(env.DB.raw.prepare('SELECT * FROM tg_bots').all())
    expect(raw).not.toContain(TOKEN.split(':')[1])
    expect(await decryptToken(env, 'vps-a', b.json.id, (env.DB.raw.prepare('SELECT token_enc FROM tg_bots').get() as { token_enc: string }).token_enc)).toBe(TOKEN)
    // Mã hóa gắn với (VPS, bot): chép sang bot khác không giải được.
    expect(await decryptToken(env, 'vps-b', b.json.id, (env.DB.raw.prepare('SELECT token_enc FROM tg_bots').get() as { token_enc: string }).token_enc)).toBeNull()
    const v = await send('GET', '/api/tg/vps-a', undefined, admin)
    expect(v.text).not.toContain(TOKEN.split(':')[1])
    expect(v.json.bots[0]).toMatchObject({ name: 'Bot VIP', token_hint: '7123456789:…Ab3x', chats: 1, token_ok: true })
    expect(v.json.sync).toMatchObject({ rev: 2, fetched_rev: 0, vps_synced: false })
    // Mỗi thay đổi: báo VPS /api/tg/notify, ký bằng khóa riêng của VPS.
    expect(notifies.map((n) => n.url)).toEqual([`${VPS_URL}/api/tg/notify`, `${VPS_URL}/api/tg/notify`])
    const key = await deriveServerKey(SYNC_KEY, 'vps-a')
    const n = notifies[1] as (typeof notifies)[number]
    expect(n.headers['x-ocean-sig']).toBe(await signBody(key, Number(n.headers['x-ocean-ts']), n.body))
    expect(JSON.parse(n.body)).toEqual({ rev: 2 })
    expect(await tgRoutes(env, 'vps-a', now)).toEqual([{ chat: { id: c.json.id, name: 'Kênh VIP', chat_id: '-1001234567890', reply_prev: true, need_entry: true, tpl: {}, syms: ['XAUUSD'] }, bot: { id: b.json.id, name: 'Bot VIP', token: TOKEN } }])
  })

  it('1 nhóm 1 bot: thêm trùng chat ID bị từ chối (kể cả ghi thẳng D1); 2 VPS khác nhau thì độc lập', async () => {
    const b = (await send('POST', '/api/tg/vps-a/bots', { name: 'A', token: TOKEN }, admin)).json.id
    expect((await send('POST', '/api/tg/vps-a/chats', { name: 'N', chat_id: '-1001', bot: b }, admin)).status).toBe(200)
    const dup = await send('POST', '/api/tg/vps-a/chats', { name: 'N2', chat_id: '-1001' }, admin)
    expect(dup.status).toBe(409)
    expect(dup.json.message).toContain('Mỗi nhóm chỉ gắn một bot')
    expect(() => env.DB.raw.prepare("INSERT INTO tg_chats (server, id, name, chat_id, updated) VALUES ('vps-a', 'c_zzzzzzzzzzzz', 'x', '-1001', 1)").run()).toThrow()
    await vps('vps-b', 1)
    expect((await send('POST', '/api/tg/vps-b/chats', { name: 'N', chat_id: '-1001' }, admin)).status).toBe(200)
    // Gán bot của VPS khác: không được.
    expect((await send('POST', '/api/tg/vps-b/chats', { name: 'N3', chat_id: '-1003', bot: b }, admin)).status).toBe(400)
  })

  it('User chỉ quản lý VPS của mình; VPS của người khác như không tồn tại', async () => {
    const u = await send('POST', '/api/users', { username: 'nam' }, admin)
    const uc = await login('nam', u.json.password)
    await send('POST', '/api/password', { current: u.json.password, next: 'nam-new-pass-1' }, uc)
    expect((await send('GET', '/api/tg', undefined, uc)).json.servers).toEqual([])
    expect((await send('GET', '/api/tg/vps-a', undefined, uc)).status).toBe(404)
    expect((await send('POST', '/api/tg/vps-a/bots', { name: 'x', token: TOKEN }, uc)).status).toBe(404)
    await vps('nam-1', u.json.id)
    expect((await send('GET', '/api/tg', undefined, uc)).json.servers.map((s: any) => s.id)).toEqual(['nam-1'])
    expect((await send('POST', '/api/tg/nam-1/bots', { name: 'x', token: TOKEN }, uc)).status).toBe(200)
    expect((await send('GET', '/api/tg/vps-a', undefined)).status).toBe(401)
  })

  it('Kiểm tra nhóm: chỉ getMe/getChat/getChatMember, kết quả lưu lại; thiếu quyền Đăng bài thì nói rõ', async () => {
    const b = (await send('POST', '/api/tg/vps-a/bots', { name: 'A', token: TOKEN }, admin)).json.id
    const c = (await send('POST', '/api/tg/vps-a/chats', { name: 'Kênh', chat_id: '-1001234567890', bot: b }, admin)).json.id
    const r = await send('POST', `/api/tg/vps-a/chats/${c}/check`, {}, admin)
    expect(r.json).toMatchObject({ ok: true, check: { ok: true, status: 'administrator', bot: { id: BOT_ID } } })
    expect(tg.calls.map((x) => x.method)).toEqual(['getMe', 'getChat', 'getChatMember'])
    expect(tg.calls.every((x) => x.token === TOKEN)).toBe(true)
    tgMember = { status: 'administrator', can_post_messages: false }
    const r2 = await send('POST', `/api/tg/vps-a/chats/${c}/check`, {}, admin)
    expect(r2.json.check).toMatchObject({ ok: false, level: 'bad' })
    const v = (await send('GET', '/api/tg/vps-a', undefined, admin)).json
    expect(v.chats[0]).toMatchObject({ chat_type: 'channel', title: 'Kênh VIP', check: { ok: false } })
    expect(v.bots[0].username).toBe('ocean_signal_bot')
  })

  it('VPS bị khóa: không sửa được (vẫn bấm Kiểm tra được)', async () => {
    const b = (await send('POST', '/api/tg/vps-a/bots', { name: 'A', token: TOKEN }, admin)).json.id
    env.DB.raw.prepare("UPDATE servers SET locked = 1 WHERE id = 'vps-a'").run()
    expect((await send('PATCH', `/api/tg/vps-a/bots/${b}`, { name: 'B' }, admin)).status).toBe(403)
    expect((await send('POST', `/api/tg/vps-a/bots/${b}/check`, {}, admin)).status).toBe(200)
  })

  it('đồng bộ với VPS: /api/pull có tg_rev; GET /api/telegram trả bản có token (chỉ với khóa đúng); PUT gộp', async () => {
    const pull0 = (await (await vpsCall('vps-a', 'GET', '/api/pull')).json()) as Record<string, unknown>
    expect(pull0.tg_rev).toBeUndefined()
    const b = (await send('POST', '/api/tg/vps-a/bots', { name: 'A', token: TOKEN }, admin)).json.id
    const pull1 = (await (await vpsCall('vps-a', 'GET', '/api/pull')).json()) as Record<string, unknown>
    expect(pull1.tg_rev).toBe(1)
    expect((await vpsCall('vps-a', 'GET', '/api/telegram', undefined, 'sai-khoa')).status).toBe(401)
    const g = (await (await vpsCall('vps-a', 'GET', '/api/telegram')).json()) as { rev: number; doc: { bots: { token: string }[] } }
    expect(g.rev).toBe(1)
    expect(g.doc.bots[0]?.token).toBe(TOKEN)
    expect((await send('GET', '/api/tg/vps-a', undefined, admin)).json.sync.vps_synced).toBe(true)
    // VPS gửi bản có thêm một nhóm: Worker gộp, rev tăng, trả bản đã gộp.
    const doc = { v: 1, bots: [{ id: b, name: 'A', token: TOKEN, updated: now }], chats: [{ id: 'c_fromvps00001', name: 'Từ VPS', chat_id: '-1009', bot: b, reply_prev: false, enabled: true, updated: now + 1 }] }
    const p = (await (await vpsCall('vps-a', 'PUT', '/api/telegram', { base_rev: 1, doc })).json()) as { rev: number; doc: { chats: { name: string; reply_prev: boolean }[] } }
    expect(p.rev).toBe(2)
    expect(p.doc.chats).toEqual([expect.objectContaining({ name: 'Từ VPS', reply_prev: false })])
    // Gửi lại y hệt: không đổi gì thì rev giữ nguyên.
    expect(((await (await vpsCall('vps-a', 'PUT', '/api/telegram', { base_rev: 2, doc: p.doc })).json()) as { rev: number }).rev).toBe(2)
  })

  it('xóa VPS: dọn sạch bot + nhóm Telegram của VPS đó', async () => {
    await send('POST', '/api/tg/vps-a/bots', { name: 'A', token: TOKEN }, admin)
    expect((await send('DELETE', '/api/servers/vps-a', undefined, admin)).status).toBe(200)
    expect(env.DB.raw.prepare('SELECT COUNT(*) AS c FROM tg_bots').get()).toEqual({ c: 0 })
    expect(env.DB.raw.prepare('SELECT COUNT(*) AS c FROM tg_state').get()).toEqual({ c: 0 })
  })
})

describe('Worker: tab Telegram trên trang quản lý (giao diện thật)', () => {
  const windows: { close: () => void }[] = []
  afterEach(async () => {
    await closePages(windows)
  })

  it('thêm bot, thêm nhóm có gán bot, bấm Kiểm tra: hiện kết quả tiếng Việt, token không xuất hiện trên trang', async () => {
    const res = await call('/')
    const page = await res.text()
    const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
    const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/` })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event }
    trackPage(w)
    windows.push(w)
    w.confirm = () => true
    w.fetch = (async (u: string, o: RequestInit = {}) =>
      handle(new Request(`${WORKER}${u}`, { ...o, headers: { ...(o.headers as object), origin: WORKER, cookie: admin } }), env, ctx, { now: () => now, fetchFn })) as typeof fetch
    w.eval(script)
    const doc = dom.window.document
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300; i++) {
        if (cond()) return
        await new Promise((r) => setTimeout(r, 15))
      }
      throw new Error(`Chờ quá lâu: ${what}\n${doc.body.textContent?.slice(0, 800)}`)
    }
    const form = (n: string) => doc.querySelector(`form[data-form="${n}"]`) as HTMLFormElement
    const fill = (f: HTMLFormElement, v: Record<string, string>) => {
      for (const [k, x] of Object.entries(v)) (f.elements.namedItem(k) as HTMLInputElement).value = x
    }
    const submit = (f: Element) => f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
    await until(() => doc.querySelector('button[data-act="tab"][data-v="tg"]') !== null, 'tab Telegram')
    ;(doc.querySelector('button[data-act="tab"][data-v="tg"]') as HTMLElement).click()
    await until(() => form('tgAddBot') !== null, 'form thêm bot')
    fill(form('tgAddBot'), { name: 'Bot VIP', token: TOKEN })
    submit(form('tgAddBot'))
    await until(() => doc.querySelector('[data-tg-bot]') !== null, 'bot hiện ra')
    expect(doc.body.textContent).toContain('7123456789:…Ab3x')
    fill(form('tgAddChat'), { name: 'Kênh VIP', chat_id: '-1001234567890' })
    submit(form('tgAddChat'))
    await until(() => doc.querySelector('[data-tg-chat]') !== null, 'nhóm hiện ra')
    expect((doc.querySelector('select[data-change="tgChatBot"]') as HTMLSelectElement).value).not.toBe('')
    ;(doc.querySelector('button[data-act="tgCheckChat"]') as HTMLElement).click()
    await until(() => doc.querySelector('[data-tg-chat] [data-role="tgCheck"]') !== null, 'kết quả kiểm tra')
    expect(doc.querySelector('[data-tg-chat]')?.textContent).toContain('đủ quyền gửi tin')
    expect(doc.documentElement.outerHTML).not.toContain(TOKEN.split(':')[1])
    // Tắt "Trả lời tin cũ" ngay trên dòng nhóm.
    const sw = doc.querySelector('input[data-change="tgChatFlag"][data-k="reply_prev"]') as HTMLInputElement
    sw.checked = false
    sw.dispatchEvent(new w.Event('change', { bubbles: true }))
    await until(() => (env.DB.raw.prepare('SELECT reply_prev FROM tg_chats').get() as { reply_prev: number }).reply_prev === 0, 'lưu công tắc')
  })
})
