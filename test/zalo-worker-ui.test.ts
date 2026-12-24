import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Env, handle } from '../worker/src/handler'
import { type ZlWorkerApi, setZlApi, zlApi } from '../worker/src/zalo-routes'
import { SYNC_KEY, fakeD1 } from './helpers'
import { closePages, trackPage } from './dom'

/**
 * Tab Zalo của trang quản lý Worker (worker/src/ui-zalo.ts) và route /api/zl (worker/src/zalo-routes.ts) với ZlWorkerApi giả trong bộ nhớ:
 * quyền theo VPS, VPS bị khóa, luồng bấm trên trang. Luồng với worker/src/zalo.ts thật + Zalo API giả: test/zalo-manage-real.test.ts.
 */
const WORKER = 'https://relay.example.workers.dev'
const ADMIN_PW = 'admin-initial-pass'
const TOKEN = '1234567890:AbCdEfGhIjKlMnOpQrStUvWxYz012345'
let now = 1_800_000_000
let env: Env & { DB: ReturnType<typeof fakeD1> }
let pending: Promise<unknown>[] = []
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
const fetchFn = (async () => { throw new Error('không được gọi mạng') }) as unknown as typeof fetch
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

type Calls = { fn: string; server: string; id?: string; body?: Record<string, unknown> }[]
function fakeApi(): { api: ZlWorkerApi; calls: Calls } {
  const calls: Calls = []
  const db: Record<string, { bots: Record<string, any>[]; groups: Record<string, any>[] }> = {}
  const of = (s: string) => (db[s] ??= { bots: [], groups: [] })
  let n = 0
  const ok = (x: Record<string, unknown> = {}) => ({ ok: true as const, ...x })
  const api: ZlWorkerApi = {
    view: (_e, s) => ({ bots: of(s).bots.map((b) => ({ ...b, groups: of(s).groups.filter((g) => g.bot === b.id).length })), groups: of(s).groups, sync: { vps_synced: true } }),
    createBot(_e, s, b) {
      calls.push({ fn: 'createBot', server: s, body: b })
      of(s).bots.push({ id: `zb_${String(++n).padStart(12, '0')}`, name: b.name, token_hint: '1234567890:…2345', account_name: null, can_join_groups: null, check: null, token_ok: true })
      return ok()
    },
    updateBot: (_e, s, id, b) => (calls.push({ fn: 'updateBot', server: s, id, body: b }), ok()),
    deleteBot(_e, s, id) {
      calls.push({ fn: 'deleteBot', server: s, id })
      of(s).bots = of(s).bots.filter((b) => b.id !== id)
      return ok()
    },
    checkBot(_e, s, id) {
      calls.push({ fn: 'checkBot', server: s, id })
      const b = of(s).bots.find((x) => x.id === id) as Record<string, any>
      Object.assign(b, { account_name: 'Bot Ocean VIP', can_join_groups: false, check: { at: now, ok: false, level: 'warn', summary: 'bot chưa được phép vào nhóm', items: [{ key: 'groups', ok: false, text: 'Bật cho phép vào nhóm trong Zalo Bot Creator' }] } })
      return ok({ check: b.check })
    },
    discover: (_e, s, id) => (calls.push({ fn: 'discover', server: s, id }), ok({ chats: [{ chat_id: 'grp9988776655', chat_type: 'GROUP', from_name: 'Lan', text: '@Bot id', at: now - 20 }] })),
    createGroup(_e, s, b) {
      calls.push({ fn: 'createGroup', server: s, body: b })
      of(s).groups.push({ id: `zg_${String(++n).padStart(12, '0')}`, name: b.name, chat_id: b.chat_id, bot: b.bot, enabled: true, quote_prev: b.quote_prev, card: b.card, need_entry: b.need_entry, tpl: {}, syms: ['XAUUSD'], syms_default: true, check: null, last_seen: null })
      return ok()
    },
    updateGroup(_e, s, id, b) {
      calls.push({ fn: 'updateGroup', server: s, id, body: b })
      Object.assign(of(s).groups.find((g) => g.id === id) as object, b)
      return ok()
    },
    deleteGroup: (_e, s, id) => (calls.push({ fn: 'deleteGroup', server: s, id }), ok()),
    checkGroup: (_e, s, id) => (calls.push({ fn: 'checkGroup', server: s, id }), ok({ check: null })),
    testGroup: (_e, s, id) => (calls.push({ fn: 'testGroup', server: s, id }), ok({ sent: true })),
    preview: (_e, s, b) => (calls.push({ fn: 'preview', server: s, body: b }), ok({ kind: 'entry', used: 'template', runs: [{ text: 'BUY', st: ['b'] }, { text: ' XAUUSD' }], length: 10, max: 2000, warn: [] })),
    counts: (_e, s) => ({ bots: of(s).bots.length, groups: of(s).groups.length }),
  }
  return { api, calls }
}

let fake = fakeApi()
let admin = ''
let prevApi: ZlWorkerApi | null = null
beforeEach(async () => {
  now = 1_800_000_000
  pending = []
  prevApi = zlApi()
  fake = fakeApi()
  setZlApi(fake.api)
  env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: ADMIN_PW }
  const c = await login('admin', ADMIN_PW)
  await send('POST', '/api/password', { current: ADMIN_PW, next: 'admin-real-pass-9' }, c)
  admin = c
  for (const [id, owner] of [['vps-a', 1], ['vps-b', null]] as const) env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, ?, ?, ?)').run(id, 'https://abc.trycloudflare.com', now, owner, `VPS ${id}`, now)
})
afterEach(() => setZlApi(prevApi))

describe('Worker /api/zl', () => {
  it('liệt kê VPS kèm số bot/nhóm Zalo; VPS không có hoặc id sai là 404; chưa đăng nhập bị chặn', async () => {
    const l = await send('GET', '/api/zl', undefined, admin)
    expect(l.status).toBe(200)
    expect(l.json.servers.map((s: { id: string }) => s.id).sort()).toEqual(['vps-a', 'vps-b'])
    expect(l.json.crypto).toBe(true)
    expect((await send('GET', '/api/zl/vps-x', undefined, admin)).status).toBe(404)
    expect((await send('POST', '/api/zl/vps-a/bots/zb_bad/check', {}, admin)).status).toBe(404)
    expect((await send('GET', '/api/zl')).status).toBe(401)
    const v = await send('GET', '/api/zl/vps-a', undefined, admin)
    expect(v.json).toMatchObject({ server: { id: 'vps-a' }, text_max: 2000 })
    expect(v.json.fmt_meta.kinds.length).toBeGreaterThan(0)
  })

  it('VPS bị khóa: chỉ được Kiểm tra / Lấy ID nhóm / xem trước, không sửa, không gửi thử', async () => {
    env.DB.raw.prepare('UPDATE servers SET locked = 1 WHERE id = ?').run('vps-a')
    await fake.api.createBot(env, 'vps-a', { name: 'B', token: TOKEN }, { now, fetchFn, ctx })
    const id = (fake.api.view(env, 'vps-a', { now, fetchFn, ctx }) as { bots: { id: string }[] }).bots[0]?.id
    expect((await send('POST', '/api/zl/vps-a/bots', { name: 'x', token: TOKEN }, admin)).status).toBe(403)
    expect((await send('POST', `/api/zl/vps-a/bots/${id}/check`, {}, admin)).status).toBe(200)
    expect((await send('POST', `/api/zl/vps-a/bots/${id}/discover`, {}, admin)).status).toBe(200)
    expect((await send('POST', '/api/zl/vps-a/groups/zg_000000000009/test', {}, admin)).status).toBe(403)
  })

  it('Worker chưa có phần Zalo: báo rõ 503 thay vì lỗi lạ', async () => {
    setZlApi(null)
    const r = await send('GET', '/api/zl', undefined, admin)
    expect(r.status).toBe(503)
    expect(r.json.message).toContain('chưa có phần Zalo')
  })
})

describe('Worker: tab Zalo trên trang quản lý (giao diện thật)', () => {
  const windows: { close: () => void }[] = []
  afterEach(async () => {
    await closePages(windows)
  })

  it('hướng dẫn, lưu bot, Kiểm tra, Lấy ID nhóm → Dùng ID này → Thêm nhóm, công tắc, Gửi thử có xác nhận, xem trước mẫu', async () => {
    const page = await (await call('/')).text()
    const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
    expect(script).toContain('zlView')
    const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/` })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: (m: string) => boolean; Event: typeof Event }
    trackPage(w)
    windows.push(w)
    const asked: string[] = []
    w.confirm = (m: string) => (asked.push(m), true)
    w.fetch = (async (u: string, o: RequestInit = {}) =>
      handle(new Request(`${WORKER}${u}`, { ...o, headers: { ...(o.headers as object), origin: WORKER, cookie: admin } }), env, ctx, { now: () => now, fetchFn })) as typeof fetch
    w.eval(script)
    const doc = dom.window.document
    const text = () => doc.body.textContent ?? ''
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300; i++) {
        if (cond()) return
        await new Promise((r) => setTimeout(r, 15))
      }
      throw new Error(`Chờ quá lâu: ${what}\n${text().slice(0, 900)}`)
    }
    const form = (n: string) => doc.querySelector(`form[data-form="${n}"]`) as HTMLFormElement
    const fill = (f: HTMLFormElement, v: Record<string, string>) => {
      for (const [k, x] of Object.entries(v)) (f.elements.namedItem(k) as HTMLInputElement).value = x
    }
    const submit = (f: Element) => f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
    const click = (sel: string) => (doc.querySelector(sel) as HTMLElement).click()
    await until(() => doc.querySelector('button[data-act="tab"][data-v="zl"]') !== null, 'tab Zalo')
    click('button[data-act="tab"][data-v="zl"]')
    await until(() => form('zlAddBot') !== null, 'form thêm bot')
    const guide = doc.querySelector('[data-role="zlGuide"]') as HTMLDetailsElement
    expect(guide.open).toBe(true)
    for (const s of ['Zalo Bot Manager', 'Tạo bot', 'bắt đầu bằng chữ “Bot”', 'webhook', 'Thêm thành viên', '@Tên bot id', 'Gửi thử']) expect(guide.textContent).toContain(s)
    expect(text()).toContain('2000 ký tự')
    fill(form('zlAddBot'), { name: 'Bot VIP', token: TOKEN })
    submit(form('zlAddBot'))
    await until(() => doc.querySelector('[data-zl-bot]') !== null, 'bot hiện ra')
    expect((doc.querySelector('[data-zl-bot]') as HTMLElement).getAttribute('data-fx-key')).toMatch(/^zbot-/)
    expect(fake.calls.find((c) => c.fn === 'createBot')).toMatchObject({ server: 'vps-a', body: { name: 'Bot VIP', token: TOKEN } })
    click('[data-zl-bot] button[data-act="zlCheckBot"]')
    await until(() => text().includes('Chưa cho vào nhóm'), 'kết quả kiểm tra')
    click('[data-zl-bot] button[data-act="zlDiscover"]')
    await until(() => doc.querySelector('button[data-act="zlUseId"]') !== null, 'nhóm vừa nhắc bot')
    click('button[data-act="zlUseId"]')
    await until(() => (form('zlAddGroup').elements.namedItem('chat_id') as HTMLInputElement).value === 'grp9988776655', 'điền ID nhóm')
    fill(form('zlAddGroup'), { name: 'Nhóm VIP Zalo' })
    submit(form('zlAddGroup'))
    await until(() => doc.querySelector('[data-zl-group]') !== null, 'nhóm hiện ra')
    expect(fake.calls.find((c) => c.fn === 'createGroup')?.body).toMatchObject({ name: 'Nhóm VIP Zalo', chat_id: 'grp9988776655', quote_prev: true, need_entry: true, card: true, syms: 'XAUUSD' })
    expect((fake.calls.find((c) => c.fn === 'createGroup')?.body as Record<string, unknown>).bot).toMatch(/^zb_/)
    const sw = doc.querySelector('[data-zl-group] input[data-k="card"]') as HTMLInputElement
    sw.checked = false
    sw.dispatchEvent(new w.Event('change', { bubbles: true }))
    await until(() => fake.calls.some((c) => c.fn === 'updateGroup' && c.body?.card === false), 'tắt ảnh')
    click('[data-zl-group] button[data-act="zlTestGroup"]')
    await until(() => fake.calls.some((c) => c.fn === 'testGroup'), 'gửi thử')
    expect(asked.at(-1)).toContain('hạn mức tin hàng tháng')
    click('[data-zl-group] button[data-act="zlEdit"][data-k^="t"]')
    await until(() => doc.querySelector('[data-role="zlTpl"]') !== null, 'mẫu tin')
    click('[data-role="zlTpl"] button[data-act="zlPreview"]')
    await until(() => (doc.querySelector('[data-role="zlPrev"]')?.textContent ?? '').includes('/2000 ký tự'), 'xem trước')
    expect(doc.body.innerHTML).not.toContain(TOKEN.split(':')[1])
  })
})
