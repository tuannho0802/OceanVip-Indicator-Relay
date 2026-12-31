import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { WorkerSync } from '../src/server/worker-sync'
import { deriveServerKey } from '../src/shared/connect'
import { type Env, handle } from '../worker/src/handler'
import { EA_KEY, SYNC_KEY, baseCfg, fakeD1 } from './helpers'
import { closePages, trackPage } from './dom'

/**
 * terminal-health (0.2.4) phía Worker: tab Terminal hỏi VPS qua đường ký HMAC, xóa terminal đã mất kết nối (VPS kiểm lại), gỡ tài khoản
 * khỏi tab Bật/tắt EA, bản chụp khi VPS không trả lời, và VPS báo `removed` qua /api/accounts.
 */
const NOW = 1_800_000_000
const VPS = 'vps-term-01'
const WORKER = 'https://worker.test'
const VPS_ORIGIN = 'https://vps-term.trycloudflare.com'
const quiet = { debug() {}, info() {}, warn() {}, error() {} }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('Worker ⇄ VPS: tab Terminal', () => {
  let dir = ''
  let app: App
  let base = ''
  let now = NOW
  let vpsUp = true
  let key = ''
  let env: Env & { DB: ReturnType<typeof fakeD1> }
  let admin = ''
  const ctx = { waitUntil: (_p: Promise<unknown>) => {} }
  const net = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    if (u.origin === VPS_ORIGIN) {
      if (!vpsUp) throw new TypeError('fetch failed')
      return fetch(`${base}${u.pathname}${u.search}`, init)
    }
    if (u.origin === WORKER) return handle(new Request(String(input), init), env, ctx, { now: () => now, fetchFn: net })
    throw new Error(`không được gọi mạng: ${String(input)}`)
  }) as typeof fetch
  const send = async (method: string, p: string, body?: unknown) => {
    const r = await handle(new Request(`${WORKER}${p}`, { method, headers: { origin: WORKER, cookie: admin, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx, { now: () => now, fetchFn: net })
    return { status: r.status, json: (await r.json()) as Record<string, any> }
  }
  const ping = (login: string) =>
    fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ tid: `${login}@B`, login, server: 'B', ea_ver: '0.12.0', acks: [], bars_cap: true, ea_caps: ['bars', 'mt5'] }) })
  const report = async () => {
    const ws = new WorkerSync({ workerUrl: WORKER, syncKey: key, serverId: VPS, pollSec: 30, log: quiet, ingest: () => 'dup', accounts: app.accountReports, removed: () => app.terms.removedLogins(), onRemovedAck: (l) => app.terms.removedAck(l), fetchFn: net, clock: () => now })
    await ws.reportAccounts(true)
  }
  const accounts = () => (env.DB.raw.prepare('SELECT login FROM accounts WHERE server = ? ORDER BY login').all(VPS) as { login: string }[]).map((r) => r.login)

  beforeEach(async () => {
    now = NOW
    vpsUp = true
    dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-terms-'))
    env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: 'admin-initial-pass' }
    const lr = await handle(new Request(`${WORKER}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: WORKER }, body: JSON.stringify({ username: 'admin', password: 'admin-initial-pass' }) }), env, ctx, { now: () => now, fetchFn: net })
    admin = (lr.headers.get('set-cookie') ?? '').split(';')[0] as string
    await send('POST', '/api/password', { current: 'admin-initial-pass', next: 'admin-real-pass-9' })
    env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, ?, ?, ?)').run(VPS, VPS_ORIGIN, now, 1, 'VPS Term', now)
    key = await deriveServerKey(SYNC_KEY, VPS)
    app = createApp(baseCfg({ workerUrl: WORKER, syncKey: key, serverId: VPS, settingsFile: path.join(dir, 'settings.json') }), { clock: () => now })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    for (const l of ['900001', '900002', '900003', '900004']) expect((await ping(l)).status).toBe(200)
    now += 300
    for (const l of ['900001', '900002', '900003']) await ping(l)
    await report()
  })
  const pages: { close: () => void }[] = []
  afterEach(async () => {
    await closePages(pages)
    app.close()
    await sleep(20)
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('bảng 3/4 đang nối; xóa terminal đang nối bị từ chối; xóa terminal đã mất thì VPS xóa và Worker gỡ tài khoản; VPS tắt thì hiện bản chụp, không xóa được', async () => {
    expect(accounts()).toEqual(['900001', '900002', '900003', '900004'])
    const g = await send('GET', `/api/terms/${VPS}`)
    expect(g.json).toMatchObject({ ok: true, live: true, board: { total: 4, online: 3, offline: 1 } })
    const on = await send('POST', `/api/terms/${VPS}/delete`, { tid: '900001@B' })
    expect(on.json.ok).toBe(false)
    expect(on.json.why).toContain('đang kết nối')
    expect(app.store.terminals()).toHaveLength(4)
    expect((await send('POST', `/api/terms/${VPS}/delete`, { tid: 'bad tid <x>' })).status).toBe(400)
    const d = await send('POST', `/api/terms/${VPS}/delete`, { tid: '900004@B' })
    expect(d.json).toMatchObject({ ok: true, login: '900004', login_gone: true, board: { total: 3, online: 3 } })
    expect(app.store.terminals().map((t) => t.login)).toEqual(['900001', '900002', '900003'])
    expect(accounts()).toEqual(['900001', '900002', '900003'])
    // VPS cũng báo `removed` lần kế tiếp; Worker xác nhận → VPS thôi báo.
    expect(app.terms.removedLogins()).toEqual(['900004'])
    await report()
    expect(app.terms.removedLogins()).toEqual([])
    expect(accounts()).toEqual(['900001', '900002', '900003'])
    // Số ngày tự gỡ sửa được từ Worker.
    const s = await send('PATCH', `/api/terms/${VPS}`, { forgetDays: 14 })
    expect(s.json).toMatchObject({ ok: true, forgetDays: 14 })
    expect(app.terms.forgetDays).toBe(14)
    // VPS không trả lời: bảng là bản chụp gần nhất, xóa không được.
    vpsUp = false
    const off = await send('GET', `/api/terms/${VPS}`)
    expect(off.json).toMatchObject({ ok: true, live: false, board: { total: 3 } })
    expect(off.json.why).toContain('Không gọi được VPS')
    const nd = await send('POST', `/api/terms/${VPS}/delete`, { tid: '900003@B' })
    expect(nd.json.ok).toBe(false)
    expect(nd.json.why).toContain('VPS đang online')
  })

  it('xóa ở bản cài: VPS báo `removed` qua /api/accounts, Worker gỡ tài khoản; tài khoản còn terminal khác thì không gỡ', async () => {
    const r = await fetch(`${base}/api/terms/delete`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-setup': '1' }, body: JSON.stringify({ tid: '900004@B' }) })
    expect(r.status).toBe(200)
    expect(accounts()).toContain('900004')
    await report()
    expect(accounts()).toEqual(['900001', '900002', '900003'])
    // Worker đời cũ (không trả removed_ok): VPS giữ để báo lại, không lỗi.
    const raw = await handle(new Request(`${WORKER}/api/accounts`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'x-ocean-server': VPS }, body: JSON.stringify({ accounts: [{ login: '900001', broker: 'B', enabled: true, rev: 0 }], removed: ['900001', 'abc'] }) }), env, ctx, { now: () => now, fetchFn: net })
    // Tài khoản vừa báo trong cùng lần gọi thì không gỡ; chuỗi lạ bị bỏ.
    expect(((await raw.json()) as { removed_ok: string[] }).removed_ok).toEqual([])
    expect(accounts()).toContain('900001')
  })

  it('giao diện Worker: tab Terminal hiện ô 3/4, thẻ mất kết nối có nút Xóa (thẻ đang nối thì nút khóa kèm lý do); Xóa → thẻ biến mất', async () => {
    const deps = { now: () => now, fetchFn: net }
    const page = await (await handle(new Request(`${WORKER}/`), env, ctx, deps)).text()
    const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
    const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/` })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event }
    trackPage(w)
    pages.push(w)
    let cookie = ''
    w.confirm = () => true
    w.fetch = (async (u: string, o: RequestInit = {}) => {
      const r = await handle(new Request(`${WORKER}${u}`, { ...o, headers: { ...(o.headers as object), origin: WORKER, ...(cookie ? { cookie } : {}) } }), env, ctx, deps)
      const sc = r.headers.get('set-cookie')
      if (sc) cookie = sc.split(';')[0] ?? ''
      return r
    }) as typeof fetch
    w.eval(script)
    const doc = dom.window.document
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300; i++) {
        if (cond()) return
        await sleep(15)
      }
      throw new Error(`Chờ quá lâu: ${what}\n${(doc.body.textContent ?? '').slice(0, 600)}`)
    }
    const form = (name: string) => doc.querySelector(`form[data-form="${name}"]`) as HTMLFormElement
    await until(() => !!form('login'), 'form đăng nhập')
    ;(form('login').elements.namedItem('username') as HTMLInputElement).value = 'admin'
    ;(form('login').elements.namedItem('password') as HTMLInputElement).value = 'admin-real-pass-9'
    form('login').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
    await until(() => !!doc.querySelector('[data-act="tab"][data-v="term"]'), 'tab Terminal')
    const tabs = [...doc.querySelectorAll('[data-act="tab"]')].map((b) => b.textContent)
    // Admin có thêm tab Người dùng ở vị trí 2; Terminal đứng ngay sau Kết nối / Người dùng, trước Bật/tắt EA.
    expect(tabs.slice(0, 4)).toEqual(['Kết nối', 'Người dùng', 'Terminal', 'Bật/tắt EA'])
    ;(doc.querySelector('[data-act="tab"][data-v="term"]') as HTMLButtonElement).click()
    await until(() => doc.querySelectorAll('.th-card').length === 4, '4 thẻ terminal')
    expect(doc.querySelector('.th-sum')?.textContent).toContain('3/4đang kết nối')
    expect(doc.querySelector('[data-role="thGw"]')?.textContent).toContain('Gateway')
    const card = (tid: string) => doc.querySelector(`.th-card[data-term="${tid}"]`) as HTMLElement
    expect(card('900004@B').className).toContain('off')
    expect(card('900004@B').textContent).toContain('Mất kết nối 5 phút')
    const live = card('900001@B').querySelector('[data-act="thDelete"]') as HTMLButtonElement
    expect(live.disabled).toBe(true)
    expect(card('900001@B').textContent).toContain('chỉ xóa được terminal đã mất kết nối')
    const del = card('900004@B').querySelector('[data-act="thDelete"]') as HTMLButtonElement
    expect(del.disabled).toBe(false)
    del.click()
    await until(() => doc.querySelectorAll('.th-card').length === 3, 'còn 3 thẻ')
    expect(doc.getElementById('toast')?.textContent).toContain('Đã xóa terminal #900004')
    expect(doc.querySelector('.th-sum')?.textContent).toContain('3/3đang kết nối')
    expect(accounts()).toEqual(['900001', '900002', '900003'])
  })
})
