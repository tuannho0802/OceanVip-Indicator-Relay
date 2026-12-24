import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { type ZlStoreLike, zaloPreviewFromTg } from '../src/server/zalo-routes'
import { EA_KEY, baseCfg } from './helpers'
import { closePages, trackPage } from './dom'

/**
 * Giao diện mục Zalo của trang Cài đặt (ui/zalo.js) và route /api/zl (src/server/zalo-routes.ts) với một ZaloStore giả trong bộ nhớ:
 * kiểm luồng bấm trên trang (lưu bot, Lấy ID nhóm → Dùng ID này → Thêm nhóm, Gửi thử có xác nhận, công tắc, symbol), không gọi Zalo thật.
 * Luồng với ZaloStore thật + Zalo API giả nằm ở test/zalo-manage-real.test.ts.
 */
const TOKEN = '1234567890:AbCdEfGhIjKlMnOpQrStUvWxYz012345'
type Call = { fn: string; args: unknown[] }
function fakeStore() {
  const calls: Call[] = []
  let n = 0
  const nid = (p: string) => `${p}_${String(++n).padStart(12, '0')}`
  const bots: Record<string, any>[] = []
  const groups: Record<string, any>[] = []
  const rec = (fn: string, ...args: unknown[]) => calls.push({ fn, args })
  const okv = (x: Record<string, unknown> = {}) => ({ ok: true as const, ...x })
  const bad = (status: number, error: string) => ({ ok: false as const, status, error })
  const store: ZlStoreLike = {
    view: () => ({
      bots: bots.map((b) => ({ ...b, token: undefined, groups: groups.filter((g) => g.bot === b.id).length })),
      groups: groups.map((g) => ({ ...g })),
      limits: { bots: 20, groups: 100 },
    }),
    createBot(b) {
      rec('createBot', b)
      if (typeof b.token !== 'string' || !/^\d{3,20}:[A-Za-z0-9_-]{8,200}$/.test(b.token)) return bad(400, 'Token Zalo không đúng dạng.')
      bots.push({ id: nid('zb'), name: String(b.name || 'Bot'), token: b.token, token_hint: `${b.token.split(':')[0]}:…${b.token.slice(-4)}`, account_name: null, can_join_groups: null, check: null, token_ok: true })
      return okv()
    },
    updateBot(id, b) {
      rec('updateBot', id, b)
      return okv()
    },
    deleteBot(id) {
      rec('deleteBot', id)
      const i = bots.findIndex((x) => x.id === id)
      bots.splice(i, 1)
      for (const g of groups) if (g.bot === id) g.bot = null
      return okv()
    },
    checkBot(id) {
      rec('checkBot', id)
      const b = bots.find((x) => x.id === id) as Record<string, any>
      b.account_name = 'Bot Ocean VIP'
      b.can_join_groups = true
      b.check = { at: Math.floor(Date.now() / 1000), ok: true, level: 'ok', summary: 'token đúng, bot Bot Ocean VIP', items: [{ key: 'token', ok: true, text: 'Token đúng' }, { key: 'groups', ok: true, text: 'Bot được phép vào nhóm' }] }
      return okv({ check: b.check })
    },
    discover(id) {
      rec('discover', id)
      return okv({ chats: [{ chat_id: 'grp9988776655', chat_type: 'GROUP', from_name: 'Lan', text: '@Bot Ocean VIP id', at: Date.now() - 30_000 }, { chat_id: 'usr1122334455', chat_type: 'PRIVATE', from_name: 'Lan', text: 'hi', at: Date.now() }] })
    },
    createGroup(b) {
      rec('createGroup', b)
      groups.push({ id: nid('zg'), name: String(b.name), chat_id: String(b.chat_id), bot: (b.bot as string) ?? null, enabled: true, quote_prev: b.quote_prev !== false, card: b.card !== false, need_entry: b.need_entry !== false, tpl: {}, syms: String(b.syms ?? 'XAUUSD').split(',').map((s) => s.trim()).filter(Boolean), syms_default: false, check: null, last_seen: null })
      return okv()
    },
    updateGroup(id, b) {
      rec('updateGroup', id, b)
      const g = groups.find((x) => x.id === id) as Record<string, any>
      for (const k of ['enabled', 'quote_prev', 'card', 'need_entry', 'bot', 'name', 'chat_id']) if (k in b) g[k] = b[k]
      if (typeof b.syms === 'string') g.syms = b.syms.split(',').map((s) => s.trim()).filter(Boolean)
      return okv()
    },
    deleteGroup(id) {
      rec('deleteGroup', id)
      groups.splice(groups.findIndex((x) => x.id === id), 1)
      return okv()
    },
    checkGroup(id) {
      rec('checkGroup', id)
      const g = groups.find((x) => x.id === id) as Record<string, any>
      g.check = { at: Math.floor(Date.now() / 1000), ok: false, level: 'warn', summary: 'Zalo không cho kiểm tra thành viên nhóm khi không gửi tin', items: [{ key: 'bot', ok: true, text: 'Bot đã gán, token đúng' }, { key: 'member', ok: null, text: 'Bấm Gửi thử để chắc bot ở trong nhóm' }] }
      return okv({ check: g.check })
    },
    async testGroup(id) {
      rec('testGroup', id)
      return okv({ sent: true })
    },
  }
  return { store, calls }
}

let dir = ''
let app: App
let base = ''
let fake = fakeStore()
const windows: { close: () => void }[] = []
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-zlui-'))
  const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
  const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: { debug() {}, info() {}, warn() {}, error() {} }, apply: async () => ({ ok: true, error: '' }) })
  app = createApp(cfg, { setup: ctl, telegramFetch: (async () => { throw new Error('không được gọi mạng') }) as unknown as typeof fetch })
  fake = fakeStore()
  ;(app.telegram as unknown as { zalo: ZlStoreLike }).zalo = fake.store
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
})
afterEach(async () => {
  await closePages(windows)
  app.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

async function open(hash: string, confirmAnswer = true) {
  const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/${hash}`, pretendToBeVisual: true })
  const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: (m: string) => boolean; Event: typeof Event }
  trackPage(w)
  w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
  const asked: string[] = []
  w.confirm = (m: string) => (asked.push(m), confirmAnswer)
  for (const f of ['fx.js', 'app.js', 'setup.js', 'telegram.js', 'zalo.js']) w.eval(readFileSync(`ui/${f}`, 'utf8'))
  windows.push(w)
  const doc = dom.window.document
  const card = () => doc.getElementById('zlCard') as HTMLElement
  const until = async (cond: () => boolean, what: string) => {
    for (let i = 0; i < 200; i++) {
      if (cond()) return
      await sleep(20)
    }
    throw new Error(`Chờ quá lâu: ${what}\n${card().textContent?.slice(0, 800)}`)
  }
  const btnIn = (sel: string, label: string) => [...doc.querySelectorAll(`${sel} button`)].find((b) => b.textContent === label) as HTMLButtonElement
  const submit = (id: string) => doc.getElementById(id)?.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
  return { doc, w, until, card, btnIn, submit, asked }
}

describe('trang Cài đặt: mục Zalo', () => {
  it('có hướng dẫn từng bước (mở sẵn khi chưa có bot), mục trong menu, ô token chỉ tạo khi mở Cài đặt', async () => {
    const { doc, until, card } = await open('#setup')
    await until(() => (doc.getElementById('zlBots')?.textContent ?? '').includes('Chưa có bot Zalo'), 'danh sách bot trống')
    expect(doc.querySelector('.setup-nav [data-goto="zlCard"]')?.textContent).toBe('Zalo')
    const guide = doc.getElementById('zlGuide') as HTMLDetailsElement
    expect(guide.open).toBe(true)
    const g = guide.textContent ?? ''
    for (const s of ['Zalo Bot Manager', 'Tạo bot', 'bắt đầu bằng chữ Bot', 'webhook', 'Thêm thành viên', '@Tên bot id', 'Lấy ID nhóm', 'Gửi thử']) expect(g).toContain(s)
    expect(card().textContent).toContain('2000 ký tự')
    expect(card().textContent).toContain('hạn mức tin hàng tháng')
    expect((doc.getElementById('zlBotToken') as HTMLInputElement).type).toBe('password')
  })

  it('lưu bot → Kiểm tra → Lấy ID nhóm → Dùng ID này → Thêm nhóm → Gửi thử (có xác nhận); token không hiện lại', async () => {
    const { doc, until, btnIn, submit, asked } = await open('#setup')
    await until(() => (doc.getElementById('zlBots')?.textContent ?? '').includes('Chưa có bot Zalo'), 'trống')
    ;(doc.getElementById('zlBotName') as HTMLInputElement).value = 'Bot VIP'
    ;(doc.getElementById('zlBotToken') as HTMLInputElement).value = TOKEN
    submit('zlBotForm')
    await until(() => doc.querySelector('[data-zl-bot]') !== null, 'bot hiện ra')
    expect((doc.getElementById('zlBotToken') as HTMLInputElement).value).toBe('')
    expect(doc.documentElement.outerHTML).not.toContain(TOKEN.split(':')[1])
    expect((doc.querySelector('[data-zl-bot]') as HTMLElement).dataset.fxKey).toMatch(/^zbot-zb_/)
    btnIn('[data-zl-bot]', 'Kiểm tra').click()
    await until(() => (doc.querySelector('[data-zl-bot]')?.textContent ?? '').includes('Được vào nhóm'), 'kết quả kiểm tra')
    btnIn('[data-zl-bot]', 'Lấy ID nhóm').click()
    await until(() => (doc.querySelector('[data-found]')?.textContent ?? '').includes('grp9988776655'), 'danh sách nhóm vừa nhắc bot')
    expect(doc.querySelector('[data-found]')?.textContent).toContain('Chat riêng')
    btnIn('[data-found]', 'Dùng ID này').click()
    expect((doc.getElementById('zlGroupId') as HTMLInputElement).value).toBe('grp9988776655')
    expect((doc.getElementById('zlGroupBot') as HTMLSelectElement).value).toMatch(/^zb_/)
    ;(doc.getElementById('zlGroupName') as HTMLInputElement).value = 'Nhóm VIP Zalo'
    submit('zlGroupForm')
    await until(() => doc.querySelector('[data-zl-group]') !== null, 'nhóm hiện ra')
    const cg = fake.calls.find((c) => c.fn === 'createGroup')?.args[0] as Record<string, unknown>
    expect(cg).toMatchObject({ name: 'Nhóm VIP Zalo', chat_id: 'grp9988776655', quote_prev: true, need_entry: true, card: true, syms: 'XAUUSD' })
    // Nhóm đã có thì danh sách "Lấy ID nhóm" ghi "Đã có" thay cho nút.
    await until(() => (doc.querySelector('[data-found]')?.textContent ?? '').includes('Đã có: Nhóm VIP Zalo'), 'đã có')
    btnIn('[data-zl-group]', 'Kiểm tra').click()
    await until(() => (doc.querySelector('[data-zl-group]')?.textContent ?? '').includes('Chưa chắc'), 'kiểm tra nhóm')
    expect(fake.calls.some((c) => c.fn === 'testGroup')).toBe(false)
    btnIn('[data-zl-group]', 'Gửi thử').click()
    await until(() => fake.calls.some((c) => c.fn === 'testGroup'), 'gửi thử')
    expect(asked.at(-1)).toContain('hạn mức tin hàng tháng')
    await until(() => (doc.getElementById('zlMsg')?.textContent ?? '').includes('Đã gửi tin thử'), 'báo đã gửi')
  })

  it('Gửi thử bị hủy ở hộp xác nhận thì không gửi; công tắc và symbol lưu đúng trường', async () => {
    await fake.store.createBot({ name: 'Bot A', token: TOKEN })
    await fake.store.createGroup({ name: 'Nhóm A', chat_id: 'grp1234567', bot: 'zb_000000000001' })
    const { doc, until, btnIn, submit } = await open('#setup', false)
    await until(() => doc.querySelector('[data-zl-group]') !== null, 'nhóm')
    ;(doc.getElementById('zlBotName') as HTMLInputElement).value = 'x'
    submit('zlBotForm') // token trống: báo lỗi, không gọi Server
    expect(doc.getElementById('zlMsg')?.textContent).toContain('Dán token')
    expect(fake.calls.filter((c) => c.fn === 'createBot').length).toBe(1)
    btnIn('[data-zl-group]', 'Gửi thử').click()
    await sleep(80)
    expect(fake.calls.some((c) => c.fn === 'testGroup')).toBe(false)
    const tog = doc.querySelector('[data-zl-group] input[data-k="quote_prev"]') as HTMLInputElement
    tog.checked = false
    tog.dispatchEvent(new (doc.defaultView as unknown as { Event: typeof Event }).Event('change'))
    await until(() => fake.calls.some((c) => c.fn === 'updateGroup' && (c.args[1] as Record<string, unknown>).quote_prev === false), 'tắt trích tin')
    const sy = doc.querySelector('[data-zl-group] input[data-k="syms"]') as HTMLInputElement
    sy.value = 'XAUUSD, USDJPY'
    btnIn('[data-zl-group] [data-syms]', 'Lưu symbol').click()
    await until(() => fake.calls.some((c) => c.fn === 'updateGroup' && (c.args[1] as Record<string, unknown>).syms === 'XAUUSD, USDJPY'), 'lưu symbol')
    await until(() => (doc.querySelector('[data-zl-group]')?.textContent ?? '').includes('Đang gửi: XAUUSD, USDJPY'), 'hiện symbol mới')
  })
})

describe('/api/zl', () => {
  it('chỉ từ chính VPS, ghi cần x-ocean-setup + JSON, id sai là 404, token không trả về', async () => {
    await fake.store.createBot({ name: 'Bot A', token: TOKEN })
    const g = await fetch(`${base}/api/zl`)
    const j = (await g.json()) as Record<string, any>
    expect(g.status).toBe(200)
    expect(JSON.stringify(j)).not.toContain(TOKEN.split(':')[1])
    expect(j.text_max).toBe(2000)
    expect(j.fmt_meta.kinds.length).toBeGreaterThan(0)
    expect(j.sync.mode).toBe('local')
    expect((await fetch(`${base}/api/zl/bots`, { method: 'POST', body: '{}' })).status).toBe(400)
    expect((await fetch(`${base}/api/zl/bots/zb_bad/check`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-setup': '1' }, body: '{}' })).status).toBe(404)
    const r = await fetch(`${base}/api/zl/bots/zb_000000000001/discover`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-setup': '1' }, body: '{}' })
    expect(((await r.json()) as Record<string, any>).chats.length).toBe(2)
  })

  it('xem trước dạng Zalo: bỏ kiểu mã/spoiler, đếm theo 2000 ký tự', async () => {
    const r = await fetch(`${base}/api/zl/preview`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-setup': '1' }, body: JSON.stringify({ kind: 'entry', template: '<b>{side}</b> <code>{symbol}</code>' }) })
    const j = (await r.json()) as Record<string, any>
    expect(r.status).toBe(200)
    expect(j.max).toBe(2000)
    const st = (j.runs as { st?: string[] }[]).flatMap((x) => x.st ?? [])
    expect(st).toContain('b')
    expect(st).not.toContain('code')
    const long = zaloPreviewFromTg({ ok: true, runs: [{ text: 'x'.repeat(2100) }], warn: [] })
    expect(long.ok && (long.warn as string[]).join(' ')).toContain('quá 2000')
  })
})
