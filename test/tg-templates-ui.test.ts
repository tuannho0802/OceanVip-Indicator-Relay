import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { EA_KEY, baseCfg } from './helpers'
import { TOKEN, fail, fakeTelegram, me, ok } from './tg-fake'
import { type Env, handle } from '../worker/src/handler'
import { SYNC_KEY, fakeD1 } from './helpers'
import { closePages, trackPage } from './dom'

let dir = ''
let app: App
let base = ''
const windows: { close: () => void }[] = []
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const tg = fakeTelegram((m) =>
  m === 'getMe' ? me : m === 'getChat' ? ok({ id: -1001234567890, type: 'supergroup', title: 'Nhóm VIP', permissions: { can_send_messages: false } }) : m === 'getChatMember' ? ok({ status: 'member' }) : fail(400, 'không được gửi'),
)

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-tgui-'))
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

async function open(hash: string, extraHeaders: Record<string, string> = {}) {
  const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/${hash}`, pretendToBeVisual: true })
  const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event }
  trackPage(w)
  w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, { ...o, headers: { ...(o.headers as Record<string, string>), ...extraHeaders } })) as typeof fetch
  w.confirm = () => true
  w.eval(readFileSync('ui/app.js', 'utf8'))
  w.eval(readFileSync('ui/setup.js', 'utf8'))
  w.eval(readFileSync('ui/telegram.js', 'utf8'))
  windows.push(w)
  const doc = dom.window.document
  const until = async (cond: () => boolean, what: string) => {
    for (let i = 0; i < 200; i++) {
      if (cond()) return
      await sleep(20)
    }
    throw new Error(`Chờ quá lâu: ${what}\n${doc.getElementById('tgCard')?.textContent?.slice(0, 600)}`)
  }
  return { doc, w, until }
}


describe('trang Cài đặt (bản cài): mẫu tin theo loại thông báo, mốc Entry, từ khóa', () => {
  it('mở "Mẫu tin" của nhóm: 6 loại, xem trước tiếng Việt, lưu, về mặc định; công tắc "Cần tin Entry làm mốc"; lưu từ khóa và thử alert', async () => {
    const b = (await (await fetch(`${base}/api/tg/bots`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-setup': '1' }, body: JSON.stringify({ name: 'Bot', token: TOKEN }) })).json()) as { id: string }
    await fetch(`${base}/api/tg/chats`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-setup': '1' }, body: JSON.stringify({ name: 'Nhóm VIP', chat_id: '-1001', bot: b.id }) })
    const { doc, w, until } = await open('#setup')
    await until(() => doc.querySelector('[data-chat]') !== null, 'nhóm hiện ra')
    const need = doc.querySelector('[data-chat] input[data-k="need_entry"]') as HTMLInputElement
    expect(need.checked).toBe(true)
    need.checked = false
    need.dispatchEvent(new w.Event('change', { bubbles: true }))
    await until(() => app.telegram.view().chats[0]?.need_entry === false, 'lưu công tắc mốc Entry')
    await until(() => !(doc.querySelector('[data-chat] input[data-k="need_entry"]') as HTMLInputElement).checked, 'vẽ lại')
    const tplBtn = () => [...doc.querySelectorAll('[data-chat] button')].find((x) => x.textContent?.startsWith('Mẫu tin')) as HTMLButtonElement
    tplBtn().click()
    await until(() => doc.querySelectorAll('.tg-kind').length === 6, '6 loại mẫu')
    expect([...doc.querySelectorAll('.tg-kind .tg-name')].map((x) => x.textContent)).toEqual(['Vào lệnh (Entry)', 'Bảo vệ 30% (gần TP1)', 'Chạm TP1', 'Chạm TP2', 'Chạm TP3', 'Chạm Stop Loss'])
    const kind = (k: string) => doc.querySelector(`.tg-kind[data-kind="${k}"]`) as HTMLElement
    const ta = kind('protect').querySelector('textarea') as HTMLTextAreaElement
    expect(ta.value).toContain('{status}')
    // Gõ tiếng Việt dạng dấu tách rời (NFD) như một số bộ gõ trên Windows.
    ta.value = '🛡️ <b>{symbol}</b> đã bảo vệ vốn 30%'.normalize('NFD')
    ta.dispatchEvent(new w.Event('input', { bubbles: true }))
    const kbtn = (k: string, label: string) => [...kind(k).querySelectorAll('button')].find((x) => x.textContent === label) as HTMLButtonElement
    kbtn('protect', 'Xem trước').click()
    await until(() => (kind('protect').querySelector('.tg-prev')?.textContent ?? '') !== '', 'bản xem trước')
    expect(kind('protect').querySelector('.tg-prev')?.textContent).toBe('🛡️ XAUUSD đã bảo vệ vốn 30%')
    expect(kind('protect').querySelector('.tg-prev .st-b')?.textContent).toBe('XAUUSD')
    expect(kind('protect').textContent).toContain('Nhận là: Bảo vệ 30% (gần TP1)')
    kbtn('protect', 'Lưu').click()
    await until(() => app.telegram.view().chats[0]?.tpl.protect !== undefined, 'lưu mẫu')
    expect(app.telegram.view().chats[0]?.tpl).toEqual({ protect: '🛡️ <b>{symbol}</b> đã bảo vệ vốn 30%' })
    await until(() => kind('protect')?.querySelector('.tg-badge')?.textContent === 'Mẫu riêng', 'nhãn mẫu riêng')
    expect(tplBtn().textContent).toBe('Mẫu tin (1)')
    // Mẫu sai: báo lỗi tiếng Việt, không lưu.
    const ta2 = kind('sl').querySelector('textarea') as HTMLTextAreaElement
    ta2.value = '<b>chưa đóng'
    kbtn('sl', 'Lưu').click()
    await until(() => (doc.getElementById('tgMsg')?.textContent ?? '').includes('chưa đóng'), 'lỗi mẫu')
    expect(app.telegram.view().chats[0]?.tpl.sl).toBeUndefined()
    kbtn('protect', 'Về mặc định').click()
    await until(() => app.telegram.view().chats[0]?.tpl.protect === undefined, 'về mặc định')
    // Từ khóa + thử alert.
    await until(() => doc.querySelector('#tgFmt input[aria-label="Từ khóa Chạm Stop Loss"]') !== null, 'ô từ khóa')
    const kw = doc.querySelector('#tgFmt input[aria-label="Từ khóa Chạm Stop Loss"]') as HTMLInputElement
    expect(kw.value).toContain('SL HIT')
    kw.value = 'Đã chạm SL, SL HIT'
    ;[...doc.querySelectorAll('#tgFmt button')].find((x) => x.textContent === 'Lưu từ khóa')?.dispatchEvent(new w.Event('click', { bubbles: true }))
    await until(() => app.telegram.format().keywords.sl.includes('Đã chạm SL'), 'lưu từ khóa')
    await until(() => doc.getElementById('tgTryAlert') !== null, 'ô thử')
    ;(doc.getElementById('tgTryAlert') as HTMLTextAreaElement).value = 'OCEAN VIP by Duong | BUY | da cham sl | XAUUSD | M3 | Entry: 1 | SL: 0.5 | TP: 2'
    ;[...doc.querySelectorAll('#tgFmt button')].find((x) => x.textContent === 'Thử nhận diện')?.dispatchEvent(new w.Event('click', { bubbles: true }))
    await until(() => (doc.getElementById('tgFmt')?.textContent ?? '').includes('Nhận là: Chạm Stop Loss'), 'kết quả thử')
  }, 30_000)

  it('phông chữ: trang ưu tiên Segoe UI (đủ dấu tiếng Việt trên Windows) trước phông chung; trang khai báo UTF-8', () => {
    expect(readFileSync('ui/app.css', 'utf8')).toMatch(/body\{[^}]*font:14px\/1\.45 "Segoe UI",system-ui/)
    expect(readFileSync('ui/index.html', 'utf8')).toContain('<meta charset="utf-8">')
    expect(readFileSync('ui/telegram.css', 'utf8')).toMatch(/\.tg-ta\{[^}]*Consolas/)
  })
})

describe('trang Worker: tab Telegram có mẫu tin, mốc Entry, từ khóa', () => {
  it('mở mẫu tin của nhóm, xem trước, lưu; bật/tắt mốc Entry; lưu từ khóa', async () => {
    const WORKER = 'https://relay.example.workers.dev'
    const env: Env & { DB: ReturnType<typeof fakeD1> } = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: 'admin-initial-pass' }
    const now = 1_800_000_000
    const ctx = { waitUntil() {} }
    const fetchFn = (async () => new Response('{"ok":true}')) as unknown as typeof fetch
    const call = (path: string, init: RequestInit = {}) => handle(new Request(`${WORKER}${path}`, init), env, ctx, { now: () => now, fetchFn })
    let r = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-initial-pass' }) })
    let cookie = (r.headers.get('set-cookie') ?? '').split(';')[0] as string
    await call('/api/password', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ current: 'admin-initial-pass', next: 'admin-real-pass-9' }) })
    r = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-real-pass-9' }) })
    cookie = (r.headers.get('set-cookie') ?? '').split(';')[0] as string
    env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, ?, ?, ?)').run('vps-a', 'https://a.trycloudflare.com', now, 1, 'VPS A', now)
    const j = { 'content-type': 'application/json', cookie, origin: WORKER }
    const bot = (await (await call('/api/tg/vps-a/bots', { method: 'POST', headers: j, body: JSON.stringify({ name: 'Bot', token: TOKEN }) })).json()) as { id: string }
    await call('/api/tg/vps-a/chats', { method: 'POST', headers: j, body: JSON.stringify({ name: 'Nhóm', chat_id: '-1001', bot: bot.id }) })

    const page = await (await call('/', { headers: { cookie } })).text()
    const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
    const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/` })
    const ww = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event }
    trackPage(ww)
    windows.push(ww)
    ww.confirm = () => true
    ww.fetch = (async (u: string, o: RequestInit = {}) => handle(new Request(`${WORKER}${u}`, { ...o, headers: { ...(o.headers as object), origin: WORKER, cookie } }), env, ctx, { now: () => now, fetchFn })) as typeof fetch
    ww.eval(script)
    const d = dom.window.document
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300; i++) {
        if (cond()) return
        await sleep(15)
      }
      throw new Error(`Chờ quá lâu: ${what}\n${d.body.textContent?.slice(0, 600)}`)
    }
    await until(() => d.querySelector('button[data-act="tab"][data-v="tg"]') !== null, 'tab')
    ;(d.querySelector('button[data-act="tab"][data-v="tg"]') as HTMLElement).click()
    await until(() => d.querySelector('[data-tg-chat]') !== null, 'nhóm')
    const sw = d.querySelector('input[data-change="tgChatFlag"][data-k="need_entry"]') as HTMLInputElement
    expect(sw.checked).toBe(true)
    sw.checked = false
    sw.dispatchEvent(new ww.Event('change', { bubbles: true }))
    await until(() => (env.DB.raw.prepare('SELECT need_entry FROM tg_chats').get() as { need_entry: number }).need_entry === 0, 'lưu mốc Entry')
    await until(() => d.querySelector('button[data-act="tgEdit"][data-k^="tc_"]') !== null, 'nút mẫu tin')
    ;(d.querySelector('button[data-act="tgEdit"][data-k^="tc_"]') as HTMLElement).click()
    await until(() => d.querySelectorAll('form[data-form="tgTpl"]').length === 6, '6 mẫu')
    const f = d.querySelector('form[data-form="tgTpl"][data-kind="tp1"]') as HTMLFormElement
    const ta = f.querySelector('textarea') as HTMLTextAreaElement
    ta.value = '🎯 <b>{symbol}</b> chạm TP1 · {side_vn}'
    ta.dispatchEvent(new ww.Event('input', { bubbles: true }))
    ;(f.querySelector('button[data-act="tgPreview"]') as HTMLElement).click()
    await until(() => (d.querySelector('form[data-form="tgTpl"][data-kind="tp1"] .tgprev')?.textContent ?? '') !== '', 'xem trước')
    expect(d.querySelector('form[data-form="tgTpl"][data-kind="tp1"] .tgprev')?.textContent).toBe('🎯 XAUUSD chạm TP1 · BÁN')
    // Bản nháp còn nguyên sau khi trang vẽ lại.
    expect((d.querySelector('form[data-form="tgTpl"][data-kind="tp1"] textarea') as HTMLTextAreaElement).value).toBe('🎯 <b>{symbol}</b> chạm TP1 · {side_vn}')
    d.querySelector('form[data-form="tgTpl"][data-kind="tp1"]')?.dispatchEvent(new ww.Event('submit', { bubbles: true, cancelable: true }))
    await until(() => (env.DB.raw.prepare('SELECT tpl_json FROM tg_chats').get() as { tpl_json: string }).tpl_json.includes('chạm TP1'), 'lưu mẫu')
    const ff = () => d.querySelector('form[data-form="tgFmt"]') as HTMLFormElement
    await until(() => ff() !== null, 'form từ khóa')
    ;(ff().elements.namedItem('kw_protect') as HTMLInputElement).value = 'Bảo vệ vốn, TP 30% PROTECTED'
    ff().dispatchEvent(new ww.Event('submit', { bubbles: true, cancelable: true }))
    await until(() => String((env.DB.raw.prepare('SELECT fmt_json FROM tg_state').get() as { fmt_json: string | null } | undefined)?.fmt_json ?? '').includes('Bảo vệ vốn'), 'lưu từ khóa')
  })
})
