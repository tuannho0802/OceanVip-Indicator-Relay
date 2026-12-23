import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { localTgResolver } from '../src/server/telegram-routes'
import { DEFAULT_FOLLOW_URL, DEFAULT_TG_SYMS, type TgDoc, mergeTgDocs, parseFollowInput, parseTgSymsInput, sanitizeTgDoc, tgRoutesOf, tgSymbolAllowed } from '../src/shared/telegram'
import { symbolAllowed } from '../src/shared/telegram-push'
import { type Env, handle } from '../worker/src/handler'
import { tgRoutes } from '../worker/src/telegram'
import { defaultTgResolver } from '../worker/src/telegram-routes'
import { EA_KEY, SYNC_KEY, baseCfg, fakeD1 } from './helpers'
import { TOKEN, fakeTelegram, me } from './tg-fake'
import { closePages, trackPage } from './dom'

/** Bản 0.1.5: mỗi nhóm Telegram chọn symbol nhận, mặc định chỉ XAUUSD; sửa được ở bản cài và Worker, hai bên đồng bộ. */

describe('symbol gửi Telegram: phần dùng chung', () => {
  it('mặc định chỉ XAUUSD; ALL = mọi symbol; bỏ tiền tố sàn; về mặc định', () => {
    expect(DEFAULT_TG_SYMS).toEqual(['XAUUSD'])
    expect(parseTgSymsInput('xauusd, OANDA:BTCUSD')).toEqual({ ok: true, value: ['XAUUSD', 'BTCUSD'] })
    expect(parseTgSymsInput('ALL')).toEqual({ ok: true, value: [] })
    expect(parseTgSymsInput(null)).toEqual({ ok: true, value: null })
    expect(parseTgSymsInput('mặc định')).toEqual({ ok: true, value: null })
    // Để trống = mọi symbol (yêu cầu 23/12/2026).
    expect(parseTgSymsInput('  ')).toEqual({ ok: true, value: [] })
    expect(parseTgSymsInput('XAUUSD,USDJPY,EURUSD')).toEqual({ ok: true, value: ['XAUUSD', 'USDJPY', 'EURUSD'] })
    expect(parseTgSymsInput('XAU USD!')).toMatchObject({ ok: false })
    expect(tgSymbolAllowed(['XAUUSD'], 'OANDA:XAUUSD')).toBe(true)
    expect(tgSymbolAllowed(['XAUUSD'], 'EURUSD')).toBe(false)
    expect(tgSymbolAllowed([], 'EURUSD')).toBe(true)
    expect(symbolAllowed({ symbols: ['XAUUSD'] }, 'oanda:xauusd')).toBe(true)
  })
  it('link theo dõi của nhóm: mặc định t.me/oceansignalgood, nhận @kenh / t.me/kenh / https, để trống = không vẽ dải', () => {
    expect(DEFAULT_FOLLOW_URL).toBe('https://t.me/oceansignalgood')
    expect(parseFollowInput('@kenhvip')).toEqual({ ok: true, value: 'https://t.me/kenhvip' })
    expect(parseFollowInput('t.me/kenhvip')).toEqual({ ok: true, value: 'https://t.me/kenhvip' })
    expect(parseFollowInput(' https://oceanrelay.com/vip ')).toEqual({ ok: true, value: 'https://oceanrelay.com/vip' })
    expect(parseFollowInput('')).toEqual({ ok: true, value: '' })
    expect(parseFollowInput(null)).toEqual({ ok: true, value: null })
    expect(parseFollowInput('javascript:alert(1)')).toMatchObject({ ok: false })
    expect(parseFollowInput('https://x.com/<b>')).toMatchObject({ ok: false })
    const bot = { id: 'b_aaaaaaaaaaaa', name: 'B', token: TOKEN, updated: 1 }
    const chat = { id: 'c_aaaaaaaaaaaa', name: 'A', chat_id: '-1001', bot: bot.id, reply_prev: true, enabled: true, updated: 10 }
    const set = sanitizeTgDoc({ v: 1, bots: [bot], chats: [{ ...chat, follow: 'https://t.me/kenhvip' }] })
    expect(mergeTgDocs(sanitizeTgDoc({ v: 1, bots: [bot], chats: [{ ...chat, updated: 20 }] }), set, 30).chats[0]?.follow).toBe('https://t.me/kenhvip')
  })
  it('nhóm chưa đặt (bản cũ) đi đường mặc định XAUUSD; bản gộp giữ danh sách khi bên thắng là bản cũ chưa biết syms', () => {
    const chat = { id: 'c_aaaaaaaaaaaa', name: 'A', chat_id: '-1001', bot: 'b_aaaaaaaaaaaa', reply_prev: true, enabled: true, updated: 10 }
    const bot = { id: 'b_aaaaaaaaaaaa', name: 'B', token: TOKEN, updated: 1 }
    const old: TgDoc = sanitizeTgDoc({ v: 1, bots: [bot], chats: [chat] })
    expect(tgRoutesOf(old)[0]?.chat.syms).toEqual(['XAUUSD'])
    const set: TgDoc = sanitizeTgDoc({ v: 1, bots: [bot], chats: [{ ...chat, syms: [] }] })
    expect(set.chats[0]?.syms).toEqual([])
    // Bên kia (bản cũ) sửa tên sau đó, không gửi syms: vẫn giữ ALL.
    const merged = mergeTgDocs(sanitizeTgDoc({ v: 1, bots: [bot], chats: [{ ...chat, name: 'A2', updated: 20 }] }), set, 30)
    expect(merged.chats[0]).toMatchObject({ name: 'A2', syms: [] })
  })
})

describe('bản cài: symbol gửi Telegram theo nhóm', () => {
  let app: App
  let base = ''
  let dir = ''
  const windows: { close: () => void }[] = []
  const tg = fakeTelegram(() => me)
  const J = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
  const req = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`${base}${p}`, { method, headers: method === 'GET' ? {} : J, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json()) as Record<string, any> }
  }
  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-tgsym-'))
    const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
    const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: { debug() {}, info() {}, warn() {}, error() {} }, apply: async () => ({ ok: true, error: '' }) })
    app = createApp(cfg, { setup: ctl, telegramFetch: tg.fetchFn })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  })
  afterEach(async () => {
    await closePages(windows)
    app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('nhóm mới mặc định chỉ XAUUSD; đổi sang ALL / danh sách / về mặc định; sai thì báo lỗi', async () => {
    const b = await req('POST', '/api/tg/bots', { name: 'Bot', token: TOKEN })
    const c = await req('POST', '/api/tg/chats', { name: 'Nhóm', chat_id: '-1001', bot: b.json.id })
    const resolver = localTgResolver(() => app.telegram)
    expect(resolver.routes()[0]?.symbols).toEqual(['XAUUSD'])
    expect((await req('GET', '/api/tg')).json.chats[0]).toMatchObject({ syms: ['XAUUSD'], syms_default: true })
    expect((await req('PATCH', `/api/tg/chats/${c.json.id}`, { syms: '' })).json).toMatchObject({ changed: true })
    expect(resolver.routes()[0]?.symbols).toEqual([])
    expect((await req('PATCH', `/api/tg/chats/${c.json.id}`, { syms: 'XAUUSD, BTCUSD' })).status).toBe(200)
    expect(resolver.routes()[0]?.symbols).toEqual(['XAUUSD', 'BTCUSD'])
    expect((await req('PATCH', `/api/tg/chats/${c.json.id}`, { syms: 'BTCUSD,XAUUSD' })).json).toMatchObject({ changed: false })
    expect(app.telegram.doc().chats[0]?.syms).toEqual(['XAUUSD', 'BTCUSD'])
    expect((await req('PATCH', `/api/tg/chats/${c.json.id}`, { syms: null })).status).toBe(200)
    expect((await req('GET', '/api/tg')).json.chats[0]).toMatchObject({ syms: ['XAUUSD'], syms_default: true })
    expect(app.telegram.doc().chats[0]?.syms).toBeUndefined()
    const bad = await req('PATCH', `/api/tg/chats/${c.json.id}`, { syms: 'XAU USD!' })
    expect(bad.status).toBe(400)
    // Link theo dõi riêng của nhóm.
    expect((await req('GET', '/api/tg')).json.chats[0]).toMatchObject({ follow: 'https://t.me/oceansignalgood', follow_default: true })
    expect((await req('PATCH', `/api/tg/chats/${c.json.id}`, { follow: '@kenhvip' })).status).toBe(200)
    expect((await req('GET', '/api/tg')).json.chats[0]).toMatchObject({ follow: 'https://t.me/kenhvip', follow_default: false })
    expect(app.telegram.doc().chats[0]?.follow).toBe('https://t.me/kenhvip')
    expect((await req('PATCH', `/api/tg/chats/${c.json.id}`, { follow: 'ftp://x' })).status).toBe(400)
    const c2 = await req('POST', '/api/tg/chats', { name: 'Nhóm 2', chat_id: '-1002', bot: b.json.id, syms: 'ALL' })
    expect(app.telegram.routes().find((r) => r.chat.id === c2.json.id)?.chat.syms).toEqual([])
  })

  it('giao diện: ô "Symbol gửi Telegram" luôn hiện trên từng nhóm (mặc định XAUUSD), Lưu symbol gửi danh sách mới, để trống = mọi symbol', async () => {
    const b = await req('POST', '/api/tg/bots', { name: 'Bot', token: TOKEN })
    const c = await req('POST', '/api/tg/chats', { name: 'Nhóm', chat_id: '-1001', bot: b.json.id })
    const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/#setup`, pretendToBeVisual: true })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean }
    trackPage(w)
    windows.push(w)
    w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
    w.confirm = () => true
    for (const f of ['app.js', 'setup.js', 'telegram.js']) w.eval(readFileSync(`ui/${f}`, 'utf8'))
    const doc = dom.window.document
    const until = async (cond: () => boolean) => {
      for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 20))
      expect(cond()).toBe(true)
    }
    const box = () => doc.querySelector(`[data-syms="${c.json.id}"]`)
    await until(() => (box()?.textContent ?? '').includes('Đang gửi: XAUUSD (mặc định)'))
    expect((box()?.querySelector('input') as HTMLInputElement).value).toBe('XAUUSD')
    expect((doc.getElementById('tgChatSyms') as HTMLInputElement).value).toBe('XAUUSD')
    ;(box()?.querySelector('input') as HTMLInputElement).value = 'XAUUSD,USDJPY,EURUSD'
    ;([...(box()?.querySelectorAll('button') ?? [])].find((x) => x.textContent === 'Lưu symbol') as HTMLButtonElement).click()
    await until(() => (box()?.textContent ?? '').includes('Đang gửi: XAUUSD, USDJPY, EURUSD'))
    expect(app.telegram.routes()[0]?.chat.syms).toEqual(['XAUUSD', 'USDJPY', 'EURUSD'])
    ;(box()?.querySelector('input') as HTMLInputElement).value = ''
    ;([...(box()?.querySelectorAll('button') ?? [])].find((x) => x.textContent === 'Lưu symbol') as HTMLButtonElement).click()
    await until(() => (box()?.textContent ?? '').includes('Đang gửi: mọi symbol'))
    expect(app.telegram.routes()[0]?.chat.syms).toEqual([])
    // Ô "Link theo dõi" cũng nằm ngay trên dòng nhóm.
    const fbox = () => doc.querySelector(`[data-follow="${c.json.id}"]`)
    expect((fbox()?.querySelector('input') as HTMLInputElement).value).toBe('https://t.me/oceansignalgood')
    ;(fbox()?.querySelector('input') as HTMLInputElement).value = 't.me/kenhvip'
    ;([...(fbox()?.querySelectorAll('button') ?? [])].find((x) => x.textContent === 'Lưu link') as HTMLButtonElement).click()
    await until(() => (fbox()?.querySelector('input') as HTMLInputElement | null)?.value === 'https://t.me/kenhvip')
  })
})

describe('Worker: symbol gửi Telegram theo nhóm', () => {
  const WORKER = 'https://relay.example.workers.dev'
  const now = 1_800_000_000
  it('mặc định XAUUSD, PATCH syms, đường dự phòng của Worker lọc theo danh sách', async () => {
    const env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: 'admin-initial-pass' } as Env & { DB: ReturnType<typeof fakeD1> }
    const ctx = { waitUntil: (_p: Promise<unknown>) => undefined }
    const fetchFn = (async () => new Response('{"ok":true}')) as unknown as typeof fetch
    const call = (p: string, init: RequestInit & { cookie?: string } = {}) => {
      const { cookie, ...rest } = init
      return handle(new Request(`${WORKER}${p}`, { ...rest, headers: { ...(rest.headers as Record<string, string>), ...(cookie ? { cookie } : {}) } }), env, ctx, { now: () => now, fetchFn })
    }
    const lr = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-initial-pass' }) })
    const cookie = (lr.headers.get('set-cookie') ?? '').split(';')[0] as string
    const send = async (method: string, p: string, body?: unknown) => {
      const r = await call(p, { method, cookie, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    await send('POST', '/api/password', { current: 'admin-initial-pass', next: 'admin-real-pass-9' })
    env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, ?, ?, ?)').run('vps-a', 'https://x.trycloudflare.com', now, 1, 'VPS a', now)
    const b = await send('POST', '/api/tg/vps-a/bots', { name: 'Bot', token: TOKEN })
    const c = await send('POST', '/api/tg/vps-a/chats', { name: 'Kênh', chat_id: '-1001234567890', bot: b.json.id })
    expect((await defaultTgResolver.routes(env, 'vps-a'))[0]?.symbols).toEqual(['XAUUSD'])
    const v = await send('GET', '/api/tg/vps-a')
    expect(v.json.chats[0]).toMatchObject({ syms: ['XAUUSD'], syms_default: true })
    expect((await send('PATCH', `/api/tg/vps-a/chats/${c.json.id}`, { syms: 'XAUUSD, USDJPY' })).status).toBe(200)
    expect((await defaultTgResolver.routes(env, 'vps-a'))[0]?.symbols).toEqual(['XAUUSD', 'USDJPY'])
    expect((await tgRoutes(env, 'vps-a', now))[0]?.chat.syms).toEqual(['XAUUSD', 'USDJPY'])
    expect((await send('PATCH', `/api/tg/vps-a/chats/${c.json.id}`, { syms: 'ALL' })).status).toBe(200)
    expect((await defaultTgResolver.routes(env, 'vps-a'))[0]?.symbols).toEqual([])
    expect((await send('PATCH', `/api/tg/vps-a/chats/${c.json.id}`, { syms: '!!' })).status).toBe(400)
    // Giao diện Worker có ô "Symbol gửi Telegram".
    expect((await send('PATCH', `/api/tg/vps-a/chats/${c.json.id}`, { syms: '' })).status).toBe(200)
    expect((await defaultTgResolver.routes(env, 'vps-a'))[0]?.symbols).toEqual([])
    expect((await send('PATCH', `/api/tg/vps-a/chats/${c.json.id}`, { follow: '@kenhvip' })).status).toBe(200)
    expect((await send('GET', '/api/tg/vps-a')).json.chats[0]).toMatchObject({ follow: 'https://t.me/kenhvip', follow_default: false })
    expect((await send('PATCH', `/api/tg/vps-a/chats/${c.json.id}`, { follow: 'bad url' })).status).toBe(400)
    const ui = readFileSync('worker/src/ui-telegram.ts', 'utf8')
    expect(ui).toContain("'data-form': 'tgChatFollow'")
    expect(ui).toContain("'data-form': 'tgChatSyms'")
    expect(ui).toContain('Lưu symbol')
  })
})
