import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { ZL_API } from '../src/shared/zalo'
import { type Env, handle } from '../worker/src/handler'
import { setZlApi } from '../worker/src/zalo-routes'
import { zaloWorkerApi } from '../worker/src/zalo-api'
import { EA_KEY, SYNC_KEY, baseCfg, fakeD1 } from './helpers'
import { closePages, trackPage } from './dom'
import { ZGROUP, ZTOKEN, fakeZalo, zfail } from './zalo-fake'

/**
 * zalo-manage với phần lưu trữ/kiểm tra/gửi thử THẬT của zalo-core (ZaloStore trên bản cài, worker/src/zalo.ts trên Worker) và Zalo Bot API giả
 * (test/zalo-fake.ts): bấm trên trang thật, kiểm rằng Kiểm tra và Lấy ID nhóm không gửi tin nào, chỉ Gửi thử mới gửi đúng một tin.
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const UPD = { ok: true, result: { message: { date: 1_750_000_000_000, chat: { id: ZGROUP, chat_type: 'GROUP' }, from: { display_name: 'Lan' }, text: '@Bot Ocean id' } } }
function zaloOnce() {
  let given = false
  return fakeZalo((m) => {
    if (m !== 'getUpdates') return undefined
    if (given) return { body: { ok: true, result: [] } }
    given = true
    return { body: UPD }
  })
}
const sendsOf = (z: ReturnType<typeof fakeZalo>) => z.calls.filter((c) => c.method === 'sendMessage' || c.method === 'sendPhoto')

describe('bản cài: mục Zalo với ZaloStore thật + Zalo giả', () => {
  let dir = ''
  let app: App
  let base = ''
  let z = zaloOnce()
  const windows: { close: () => void }[] = []
  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-zlreal-'))
    z = zaloOnce()
    const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
    const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: { debug() {}, info() {}, warn() {}, error() {} }, apply: async () => ({ ok: true, error: '' }) })
    const net = (async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input)).origin === ZL_API) return z.fetchFn(input, init)
      throw new Error(`không được gọi mạng: ${String(input)}`)
    }) as typeof fetch
    app = createApp(cfg, { setup: ctl, telegramFetch: net })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  })
  afterEach(async () => {
    await closePages(windows)
    app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('lưu bot → Kiểm tra → Lấy ID nhóm → Dùng ID này → Thêm nhóm → Kiểm tra nhóm → Gửi thử: chỉ Gửi thử mới gửi tin', async () => {
    const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/#setup`, pretendToBeVisual: true })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event }
    trackPage(w)
    w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
    w.confirm = () => true
    for (const f of ['fx.js', 'app.js', 'setup.js', 'telegram.js', 'zalo.js']) w.eval(readFileSync(`ui/${f}`, 'utf8'))
    windows.push(w)
    const doc = dom.window.document
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300; i++) {
        if (cond()) return
        await sleep(20)
      }
      throw new Error(`Chờ quá lâu: ${what}\n${doc.getElementById('zlCard')?.textContent?.slice(0, 900)}`)
    }
    const btnIn = (sel: string, label: string) => [...doc.querySelectorAll(`${sel} button`)].find((b) => b.textContent === label) as HTMLButtonElement
    await until(() => (doc.getElementById('zlBots')?.textContent ?? '').includes('Chưa có bot Zalo'), 'trống')
    ;(doc.getElementById('zlBotName') as HTMLInputElement).value = 'Bot Ocean'
    ;(doc.getElementById('zlBotToken') as HTMLInputElement).value = `bot${ZTOKEN}` // dán kèm chữ "bot" ở đầu vẫn nhận
    doc.getElementById('zlBotForm')?.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
    await until(() => doc.querySelector('[data-zl-bot]') !== null, 'bot hiện ra')
    btnIn('[data-zl-bot]', 'Kiểm tra').click()
    await until(() => (doc.querySelector('[data-zl-bot]')?.textContent ?? '').includes('Được vào nhóm'), 'kiểm tra bot')
    btnIn('[data-zl-bot]', 'Lấy ID nhóm').click()
    await until(() => (doc.querySelector('[data-found]')?.textContent ?? '').includes(ZGROUP), 'Lấy ID nhóm')
    btnIn('[data-found]', 'Dùng ID này').click()
    ;(doc.getElementById('zlGroupName') as HTMLInputElement).value = 'Nhóm VIP Zalo'
    doc.getElementById('zlGroupForm')?.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
    await until(() => doc.querySelector('[data-zl-group]') !== null, 'nhóm hiện ra')
    expect(doc.querySelector('[data-zl-group]')?.textContent).toContain('Đang nhận tín hiệu')
    expect(doc.querySelector('[data-zl-group]')?.textContent).toContain('Đang gửi: XAUUSD')
    btnIn('[data-zl-group]', 'Kiểm tra').click()
    await until(() => !!doc.querySelector('[data-zl-group] .zl-check')?.textContent, 'kiểm tra nhóm')
    expect(sendsOf(z)).toHaveLength(0)
    expect(doc.documentElement.outerHTML).not.toContain(ZTOKEN.split(':')[1])
    btnIn('[data-zl-group]', 'Gửi thử').click()
    await until(() => (doc.getElementById('zlMsg')?.textContent ?? '').includes('Đã gửi tin thử'), 'gửi thử')
    expect(sendsOf(z)).toHaveLength(1)
    expect(sendsOf(z)[0]?.params.chat_id).toBe(ZGROUP)
    // Cấu hình nằm trong bản đồng bộ với Worker (cùng tài liệu Telegram).
    expect(app.telegram.doc().zl?.groups[0]).toMatchObject({ name: 'Nhóm VIP Zalo', chat_id: ZGROUP, quote_prev: true, card: true })
  })

  it('Gửi thử lỗi (bot không ở trong nhóm) hiện câu tiếng Việt; Lấy ID nhóm khi bot đặt webhook báo rõ', async () => {
    z = fakeZalo((m) => (m === 'sendMessage' ? zfail(403, 'Bot is not a member of the group') : m === 'getUpdates' ? zfail(400, 'Webhook is already set') : undefined))
    const post = async (p: string, body: unknown = {}) => {
      const r = await fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-setup': '1' }, body: JSON.stringify(body) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    const b = await post('/api/zl/bots', { name: 'Bot', token: ZTOKEN })
    expect(b.status).toBe(200)
    const d = await post(`/api/zl/bots/${b.json.id}/discover`)
    expect(d.status).toBe(409)
    expect(d.json.error).toContain('webhook')
    const g = await post('/api/zl/groups', { name: 'Nhóm', chat_id: ZGROUP, bot: b.json.id })
    const t = await post(`/api/zl/groups/${g.json.id}/test`)
    expect(t.status).toBe(502)
    expect(String(t.json.error)).toMatch(/[ăâđêôơư]/)
    const p = await post('/api/zl/preview', { kind: 'entry' })
    expect(p.status).toBe(200)
    expect(p.json.max).toBe(2000)
  })
})

describe('Worker: tab Zalo với worker/src/zalo.ts thật + Zalo giả', () => {
  const WORKER = 'https://relay.example.workers.dev'
  const now = 1_800_000_000
  let env: Env & { DB: ReturnType<typeof fakeD1> }
  let pending: Promise<unknown>[] = []
  let z = zaloOnce()
  let notifies = 0
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    if (new URL(String(input)).origin === ZL_API) return z.fetchFn(input, init)
    notifies++
    return new Response('{"ok":true}')
  }) as typeof fetch
  const call = (p: string, init: RequestInit & { cookie?: string } = {}) => {
    const { cookie, ...rest } = init
    return handle(new Request(`${WORKER}${p}`, { ...rest, headers: { ...(rest.headers as Record<string, string>), origin: WORKER, ...(cookie ? { cookie } : {}) } }), env, ctx, { now: () => now, fetchFn })
  }
  const send = async (method: string, p: string, body?: unknown, cookie?: string) => {
    const r = await call(p, { method, cookie, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json()) as Record<string, any> }
  }
  let admin = ''
  const windows: { close: () => void }[] = []
  beforeEach(async () => {
    setZlApi(zaloWorkerApi)
    pending = []
    notifies = 0
    z = zaloOnce()
    env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: 'admin-initial-pass' }
    const r = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-initial-pass' }) })
    admin = (r.headers.get('set-cookie') ?? '').split(';')[0] as string
    await send('POST', '/api/password', { current: 'admin-initial-pass', next: 'admin-real-pass-9' }, admin)
    env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, ?, ?, ?)').run('vps-a', 'https://abc.trycloudflare.com', now, 1, 'VPS A', now)
  })
  afterEach(async () => {
    await closePages(windows)
  })

  it('route: lưu bot (token mã hóa, không trả về), báo VPS, đếm trong danh sách VPS, Kiểm tra/Lấy ID không gửi tin, Gửi thử gửi một tin', async () => {
    const b = await send('POST', '/api/zl/vps-a/bots', { name: 'Bot Ocean', token: ZTOKEN }, admin)
    expect(b.status).toBe(200)
    await Promise.all(pending.splice(0))
    expect(notifies).toBeGreaterThan(0)
    expect(JSON.stringify(env.DB.raw.prepare('SELECT * FROM zl_bots').all())).not.toContain(ZTOKEN.split(':')[1])
    const l = await send('GET', '/api/zl', undefined, admin)
    expect(l.json.servers[0]).toMatchObject({ id: 'vps-a', bots: 1, groups: 0 })
    expect((await send('POST', `/api/zl/vps-a/bots/${b.json.id}/check`, {}, admin)).json.check.ok).toBe(true)
    const d = await send('POST', `/api/zl/vps-a/bots/${b.json.id}/discover`, {}, admin)
    expect(d.json.chats[0]).toMatchObject({ chat_id: ZGROUP, chat_type: 'GROUP' })
    const g = await send('POST', '/api/zl/vps-a/groups', { name: 'Nhóm VIP', chat_id: ZGROUP, bot: b.json.id, syms: 'XAUUSD, USDJPY' }, admin)
    expect(g.status).toBe(200)
    await send('POST', `/api/zl/vps-a/groups/${g.json.id}/check`, {}, admin)
    expect(sendsOf(z)).toHaveLength(0)
    const v = await send('GET', '/api/zl/vps-a', undefined, admin)
    expect(JSON.stringify(v.json)).not.toContain(ZTOKEN.split(':')[1])
    expect(v.json.groups[0]).toMatchObject({ name: 'Nhóm VIP', syms: ['XAUUSD', 'USDJPY'], bot: b.json.id })
    expect(v.json.sync).toHaveProperty('vps_synced')
    const t = await send('POST', `/api/zl/vps-a/groups/${g.json.id}/test`, {}, admin)
    expect(t.status).toBe(200)
    expect(sendsOf(z)).toHaveLength(1)
    const p = await send('POST', '/api/zl/vps-a/preview', { kind: 'tp1', template: '<b>{symbol}</b> <code>x</code>' }, admin)
    expect(p.json.max).toBe(2000)
    expect((p.json.runs as { st?: string[] }[]).flatMap((x) => x.st ?? [])).not.toContain('code')
  })

  it('trang thật: thêm bot và nhóm qua tab Zalo, Gửi thử gửi đúng một tin', async () => {
    const page = await (await call('/')).text()
    const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
    const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/` })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event }
    trackPage(w)
    windows.push(w)
    w.confirm = () => true
    w.fetch = (async (u: string, o: RequestInit = {}) => handle(new Request(`${WORKER}${u}`, { ...o, headers: { ...(o.headers as object), origin: WORKER, cookie: admin } }), env, ctx, { now: () => now, fetchFn })) as typeof fetch
    w.eval(script)
    const doc = dom.window.document
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300; i++) {
        if (cond()) return
        await sleep(15)
      }
      throw new Error(`Chờ quá lâu: ${what}\n${doc.body.textContent?.slice(0, 900)}`)
    }
    const form = (n: string) => doc.querySelector(`form[data-form="${n}"]`) as HTMLFormElement
    const submit = (f: Element) => f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
    const click = (sel: string) => (doc.querySelector(sel) as HTMLElement).click()
    await until(() => doc.querySelector('button[data-act="tab"][data-v="zl"]') !== null, 'tab')
    click('button[data-act="tab"][data-v="zl"]')
    await until(() => form('zlAddBot') !== null, 'form bot')
    ;(form('zlAddBot').elements.namedItem('name') as HTMLInputElement).value = 'Bot Ocean'
    ;(form('zlAddBot').elements.namedItem('token') as HTMLInputElement).value = ZTOKEN
    submit(form('zlAddBot'))
    await until(() => doc.querySelector('[data-zl-bot]') !== null, 'bot')
    click('[data-zl-bot] button[data-act="zlDiscover"]')
    await until(() => doc.querySelector('button[data-act="zlUseId"]') !== null, 'Lấy ID nhóm')
    click('button[data-act="zlUseId"]')
    await until(() => (form('zlAddGroup').elements.namedItem('chat_id') as HTMLInputElement).value === ZGROUP, 'điền ID')
    ;(form('zlAddGroup').elements.namedItem('name') as HTMLInputElement).value = 'Nhóm VIP'
    submit(form('zlAddGroup'))
    await until(() => doc.querySelector('[data-zl-group]') !== null, 'nhóm')
    click('[data-zl-group] button[data-act="zlTestGroup"]')
    await until(() => sendsOf(z).length === 1, 'gửi thử')
    expect(doc.body.innerHTML).not.toContain(ZTOKEN.split(':')[1])
  })
})
