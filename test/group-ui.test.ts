import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { EA_KEY, baseCfg } from './helpers'
import { TOKEN } from './tg-fake'
import { closePages, trackPage } from './dom'

/**
 * Khung thẻ nhóm nhiều nhóm (bản 0.2.2, round 9 "group-ui"): ui/groups.js dùng cho mục Telegram và Zalo của trang Cài đặt.
 * Thanh tìm/lọc (trạng thái, bot), thẻ thu gọn mở một nhóm một lúc, phần thu gọn bên trong, nhãn Beta, "Sao chép cài đặt" sang nhóm khác
 * (gọi PATCH thật của Server, SQLite thật), chip "Đang gửi cho" ở bot, addSection cho các mục khác. Không gọi Telegram/Zalo thật.
 */
// Phần/trường của send-options (0.2.2): có khi bản đã gộp send-options, không có ở bản chỉ có group-ui.
const OPT = ['send', 'chart_send_mode', 'auto_react']
const core = (l: (string | null | undefined)[]) => l.filter((k) => !OPT.includes(String(k)))
const ZTOKEN = '1234567890:AbCdEfGhIjKlMnOpQrStUvWxYz012345'
let dir = ''
let app: App
let base = ''
const windows: { close: () => void }[] = []
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const HDR = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
const noNet = (async () => {
  throw new Error('không được gọi mạng')
}) as unknown as typeof fetch

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-gsui-'))
  const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
  const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: { debug() {}, info() {}, warn() {}, error() {} }, apply: async () => ({ ok: true, error: '' }) })
  app = createApp(cfg, { setup: ctl, telegramFetch: noNet })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
})
afterEach(async () => {
  await closePages(windows)
  app.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

async function api(method: string, p: string, body?: unknown): Promise<Record<string, any>> {
  const r = await fetch(`${base}${p}`, method === 'GET' ? {} : { method, headers: HDR, body: JSON.stringify(body ?? {}) })
  const j = (await r.json()) as Record<string, any>
  if (!r.ok || j.ok === false) throw new Error(`${method} ${p}: ${r.status} ${JSON.stringify(j)}`)
  return j
}

/** Một bot Telegram + ba nhóm: VIP A, VIP B (cùng bot), Free C (chưa gán bot). */
async function seedTg() {
  await api('POST', '/api/tg/bots', { name: 'Bot VIP', token: TOKEN })
  const bot = (await api('GET', '/api/tg')).bots[0].id as string
  await api('POST', '/api/tg/chats', { name: 'Nhóm VIP A', chat_id: '-1001111111111', bot })
  await api('POST', '/api/tg/chats', { name: 'Nhóm VIP B', chat_id: '-1002222222222', bot })
  await api('POST', '/api/tg/chats', { name: 'Nhóm Free C', chat_id: '-1003333333333', bot: null })
  const chats = (await api('GET', '/api/tg')).chats as Record<string, any>[]
  const by = (n: string) => chats.find((c) => c.name === n) as Record<string, any>
  return { bot, a: by('Nhóm VIP A'), b: by('Nhóm VIP B'), c: by('Nhóm Free C') }
}

async function open(files = ['fx.js', 'app.js', 'setup.js', 'chart.js', 'groups.js', 'telegram.js', 'zalo.js']) {
  const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/#setup`, pretendToBeVisual: true })
  const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: (m: string) => boolean; Event: typeof Event; localStorage: Storage; oceanGroups: any; tgRender: () => void }
  trackPage(w)
  w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
  const asked: string[] = []
  w.confirm = (m: string) => (asked.push(m), true)
  for (const f of files) w.eval(readFileSync(`ui/${f}`, 'utf8'))
  windows.push(w)
  const doc = dom.window.document
  const until = async (cond: () => boolean, what: string) => {
    for (let i = 0; i < 250; i++) {
      if (cond()) return
      await sleep(20)
    }
    throw new Error(`Chờ quá lâu: ${what}\n${doc.getElementById('tgCard')?.textContent?.slice(0, 800)}`)
  }
  const cardOf = (id: string) => doc.querySelector(`#tgChats [data-chat="${id}"]`) as HTMLElement
  const bodyOf = (id: string) => cardOf(id).querySelector(':scope > .gs-body') as HTMLElement
  const shown = () => [...doc.querySelectorAll('#tgChats .gs-card')].filter((r) => !(r as HTMLElement).hidden).map((r) => r.querySelector('.gs-tog .tg-name')?.textContent)
  return { doc, w, until, cardOf, bodyOf, shown, asked }
}

describe('trang Cài đặt: nhiều nhóm Telegram gọn (ui/groups.js)', () => {
  it('thẻ thu gọn có tóm tắt (bot, symbol, trạng thái); mở một nhóm một lúc; tìm theo tên không dấu; lọc trạng thái và bot', async () => {
    const s = await seedTg()
    const { doc, w, until, cardOf, bodyOf, shown } = await open()
    await until(() => doc.querySelectorAll('#tgChats .gs-card').length === 3, 'ba thẻ nhóm')
    // Thu gọn sẵn: chỉ thấy dòng tóm tắt.
    for (const c of [s.a, s.b, s.c]) expect(bodyOf(c.id).hidden).toBe(true)
    const head = cardOf(s.a.id).querySelector('.gs-head') as HTMLElement
    expect(head.textContent).toContain('Bot: Bot VIP')
    expect(head.textContent).toContain('XAUUSD')
    expect(head.textContent).toContain('Đang nhận tín hiệu')
    expect(cardOf(s.c.id).querySelector('.gs-bot')?.textContent).toBe('Chưa gán bot')
    // Công tắc Nhận tín hiệu ở ngay dòng tóm tắt.
    expect(head.querySelector('input[data-k="enabled"]')).not.toBeNull()
    const tools = doc.querySelector('[data-gs-tools="tg"]') as HTMLElement
    expect(tools.hidden).toBe(false)
    expect(tools.querySelector('[data-gs-filter="all"]')?.textContent).toBe('Tất cả 3')
    expect(tools.querySelector('[data-gs-filter="nobot"]')?.textContent).toBe('Chưa gán bot 1')

    // Mở A rồi mở B: A tự thu lại.
    ;(cardOf(s.a.id).querySelector('.gs-tog') as HTMLButtonElement).click()
    expect(bodyOf(s.a.id).hidden).toBe(false)
    expect(cardOf(s.a.id).querySelector('.gs-tog')?.getAttribute('aria-expanded')).toBe('true')
    ;(cardOf(s.b.id).querySelector('.gs-tog') as HTMLButtonElement).click()
    expect(bodyOf(s.b.id).hidden).toBe(false)
    expect(bodyOf(s.a.id).hidden).toBe(true)
    // Trạng thái mở giữ qua lần vẽ lại.
    w.tgRender()
    expect(bodyOf(s.b.id).hidden).toBe(false)
    expect(JSON.parse(w.localStorage.getItem('ocean.groups.v1') as string).open[`tg:${s.b.id}`]).toBe(1)

    // Tìm không dấu: "vip b" khớp "Nhóm VIP B"; "nhom" khớp cả ba.
    const q = tools.querySelector('.gs-q') as HTMLInputElement
    q.value = 'vip b'
    q.dispatchEvent(new w.Event('input'))
    expect(shown()).toEqual(['Nhóm VIP B'])
    expect(tools.querySelector('.gs-count')?.textContent).toBe('Đang hiện 1/3 nhóm')
    q.value = 'NHOM'
    q.dispatchEvent(new w.Event('input'))
    expect(shown()).toHaveLength(3)
    q.value = 'không có nhóm này'
    q.dispatchEvent(new w.Event('input'))
    expect(doc.querySelector('#tgChats .gs-none')?.textContent).toContain('Không có nhóm nào khớp')
    q.value = ''
    q.dispatchEvent(new w.Event('input'))
    expect(doc.querySelector('#tgChats .gs-none')).toBeNull()
    // Lọc "Chưa gán bot" và lọc theo bot.
    ;(tools.querySelector('[data-gs-filter="nobot"]') as HTMLButtonElement).click()
    expect(shown()).toEqual(['Nhóm Free C'])
    ;(tools.querySelector('[data-gs-filter="all"]') as HTMLButtonElement).click()
    const bs = tools.querySelector('.gs-botsel') as HTMLSelectElement
    expect([...bs.options].map((o) => o.textContent)).toEqual(['Mọi bot', 'Bot VIP (2 nhóm)', 'Chưa gán bot'])
    bs.value = s.bot
    bs.dispatchEvent(new w.Event('change'))
    expect(shown()).toEqual(['Nhóm VIP A', 'Nhóm VIP B'])
    // Bộ lọc vẫn đúng sau khi danh sách vẽ lại (ví dụ sau khi lưu).
    w.tgRender()
    expect(shown()).toEqual(['Nhóm VIP A', 'Nhóm VIP B'])
    bs.value = ''
    bs.dispatchEvent(new w.Event('change'))
    // Mở hết / Thu gọn hết.
    ;(tools.querySelector('[data-gs-all="open"]') as HTMLButtonElement).click()
    for (const c of [s.a, s.b, s.c]) expect(bodyOf(c.id).hidden).toBe(false)
    ;(tools.querySelector('[data-gs-all="close"]') as HTMLButtonElement).click()
    for (const c of [s.a, s.b, s.c]) expect(bodyOf(c.id).hidden).toBe(true)
  })

  it('bên trong nhóm: phần thu gọn (Symbol, Loại tin, Mẫu tin dựng khi mở, Ảnh chart có nhãn Beta); lưu vẫn chạy như cũ', async () => {
    const s = await seedTg()
    const { doc, w, until, cardOf } = await open()
    await until(() => doc.querySelectorAll('#tgChats .gs-card').length === 3, 'ba thẻ nhóm')
    const card = cardOf(s.a.id)
    ;(card.querySelector('.gs-tog') as HTMLButtonElement).click()
    const secs = [...card.querySelectorAll('.gs-sec')].map((d) => (d as HTMLElement).dataset.gsSec)
    expect(core(secs)).toEqual(['filter', 'types', 'messages', 'chart'])
    const chart = card.querySelector('[data-gs-sec="chart"]') as HTMLDetailsElement
    expect(chart.querySelector('summary .beta-badge')?.textContent).toBe('Beta')
    expect(card.querySelector('[data-gs-sec="filter"] summary')?.textContent).toContain('Đang gửi: XAUUSD')
    // Mẫu tin chỉ dựng khi mở phần.
    const msgs = card.querySelector('[data-gs-sec="messages"]') as HTMLDetailsElement
    expect(msgs.querySelector('textarea')).toBeNull()
    msgs.open = true
    msgs.dispatchEvent(new w.Event('toggle'))
    expect(msgs.querySelectorAll('textarea').length).toBeGreaterThan(3)
    // Lưu symbol trong phần thu gọn: PATCH thật, tóm tắt đổi theo.
    const syi = card.querySelector('[data-syms] input') as HTMLInputElement
    syi.value = 'XAUUSD, EURUSD'
    ;[...card.querySelectorAll('[data-syms] button')].find((b) => b.textContent === 'Lưu symbol')?.dispatchEvent(new w.Event('click'))
    await until(() => (cardOf(s.a.id).querySelector('.gs-head')?.textContent ?? '').includes('XAUUSD, EURUSD'), 'tóm tắt symbol mới')
    // Thẻ vẫn mở, phần Mẫu tin vẫn mở sau khi tải lại danh sách.
    expect((cardOf(s.a.id).querySelector(':scope > .gs-body') as HTMLElement).hidden).toBe(false)
    expect((cardOf(s.a.id).querySelector('[data-gs-sec="messages"]') as HTMLDetailsElement).open).toBe(true)
    // Bỏ qua một loại tin: chip "Bỏ 1 loại tin" ở dòng tóm tắt.
    const tp1 = cardOf(s.a.id).querySelector('input[data-skip-kind="tp1"]') as HTMLInputElement
    tp1.checked = false
    tp1.dispatchEvent(new w.Event('change'))
    await until(() => (cardOf(s.a.id).querySelector('.gs-sum')?.textContent ?? '').includes('Bỏ 1 loại tin'), 'chip bỏ loại tin')
    expect((await api('GET', '/api/tg')).chats.find((c: any) => c.id === s.a.id).skip).toEqual(['tp1'])
  })

  it('Sao chép cài đặt: chép symbol, loại tin, link, mẫu tin, ảnh chart từ A sang B (C giữ nguyên); không đụng tên, chat ID, bot, công tắc', async () => {
    const s = await seedTg()
    await api('PATCH', `/api/tg/chats/${s.a.id}`, { syms: 'EURUSD, USDJPY', skip: ['tp1', 'sl'], follow: 'https://t.me/kenhvip', reply_prev: false, chart: true, chart_style: { theme: 'light' }, tpl: { entry: '<b>{side} {symbol}</b>' } })
    await api('PATCH', `/api/tg/chats/${s.b.id}`, { enabled: false, tpl: { tp1: 'TP1 cũ {symbol}' } })
    const { doc, w, until, cardOf, asked } = await open()
    await until(() => doc.querySelectorAll('#tgChats .gs-card').length === 3, 'ba thẻ nhóm')
    ;(cardOf(s.a.id).querySelector('.gs-tog') as HTMLButtonElement).click()
    ;(cardOf(s.a.id).querySelector('[data-gs-copy-open]') as HTMLButtonElement).click()
    const box = cardOf(s.a.id).querySelector('[data-gs-copy]') as HTMLElement
    expect(box).not.toBeNull()
    expect([...box.querySelectorAll('[data-copy-to]')].map((i) => (i.parentNode as HTMLElement).textContent?.trim()).sort()).toEqual(['Nhóm Free C', 'Nhóm VIP B'])
    const fields = [...box.querySelectorAll('[data-copy-field]')].map((i) => (i as HTMLElement).dataset.copyField)
    expect(core(fields)).toEqual(['reply_prev', 'need_entry', 'syms', 'follow', 'skip', 'chart', 'tpl'])
    // Chưa chọn nhóm: báo, không gọi Server.
    ;(box.querySelector('[data-copy-go]') as HTMLButtonElement).click()
    expect(box.querySelector('.gs-copy-res')?.textContent).toBe('Chọn ít nhất một nhóm để chép sang.')
    ;(box.querySelector(`[data-copy-to="${s.b.id}"]`) as HTMLInputElement).checked = true
    ;(box.querySelector('[data-copy-go]') as HTMLButtonElement).click()
    await until(() => (doc.getElementById('tgMsg')?.textContent ?? '').match(/Đã chép \d+ phần cài đặt sang 1 nhóm/) !== null, 'báo chép xong')
    expect(asked.at(-1)).toContain('Nhóm VIP B')
    const v = (await api('GET', '/api/tg')).chats as Record<string, any>[]
    const a = v.find((c) => c.id === s.a.id) as Record<string, any>
    const b = v.find((c) => c.id === s.b.id) as Record<string, any>
    const c = v.find((x) => x.id === s.c.id) as Record<string, any>
    expect(b.syms).toEqual(['EURUSD', 'USDJPY'])
    expect(b.skip).toEqual(a.skip)
    expect(b.follow).toBe('https://t.me/kenhvip')
    expect(b.reply_prev).toBe(false)
    expect(b.chart).toBe(true)
    expect(b.chart_style).toEqual(a.chart_style)
    // Mẫu tin: giống hệt A (mẫu TP1 riêng của B bị bỏ vì A dùng mặc định).
    expect(b.tpl).toEqual({ entry: '<b>{side} {symbol}</b>' })
    // Giữ nguyên tên, chat ID, bot, công tắc Nhận tín hiệu của B.
    expect([b.name, b.chat_id, b.bot, b.enabled]).toEqual(['Nhóm VIP B', '-1002222222222', s.bot, false])
    // C không đổi.
    expect(c.syms).toEqual(['XAUUSD'])
    expect(c.skip).toEqual([])
    // Hộp chép đã đóng sau khi xong.
    await until(() => cardOf(s.a.id).querySelector('[data-gs-copy]') === null, 'hộp chép đóng')
    void w
  })

  it('bot: chip "Đang gửi cho" liệt kê nhóm của bot, bấm chip mở đúng nhóm; nhãn Beta ở Zalo và Nến ảnh chart', async () => {
    const s = await seedTg()
    const { doc, until, cardOf } = await open()
    await until(() => doc.querySelectorAll('#tgChats .gs-card').length === 3, 'ba thẻ nhóm')
    const pairs = doc.querySelector(`#tgBots [data-gs-pairs="${s.bot}"]`) as HTMLElement
    expect([...pairs.querySelectorAll('.gs-link')].map((b) => b.textContent)).toEqual(['Nhóm VIP A', 'Nhóm VIP B'])
    ;([...pairs.querySelectorAll('.gs-link')][1] as HTMLButtonElement).click()
    expect((cardOf(s.b.id).querySelector(':scope > .gs-body') as HTMLElement).hidden).toBe(false)
    // Nhãn Beta vẽ bằng CSS từ data-beta: chữ tiêu đề không đổi.
    expect(doc.querySelector('.setup-nav [data-goto="zlCard"]')?.hasAttribute('data-beta')).toBe(true)
    expect(doc.querySelector('.setup-nav [data-goto="ctCard"]')?.hasAttribute('data-beta')).toBe(true)
    expect(doc.querySelector('#zlCard > h2')?.hasAttribute('data-beta')).toBe(true)
    expect(doc.querySelector('#ctCard > h2')?.hasAttribute('data-beta')).toBe(true)
    const css = readFileSync('ui/groups.css', 'utf8')
    expect(css).toContain('[data-beta]::after{content:"Beta"')
    const html = readFileSync('ui/index.html', 'utf8')
    expect(html.indexOf('src="/groups.js"')).toBeGreaterThan(0)
    expect(html.indexOf('src="/groups.js"')).toBeLessThan(html.indexOf('src="/telegram.js"'))
    expect(html).toContain('href="/groups.css"')
  })

  it('addSection: mục khác thêm phần (ví dụ cách gửi ảnh) vào thẻ nhóm, có nhãn Beta, tóm tắt và nút lưu dùng ctx.patch', async () => {
    const s = await seedTg()
    const { doc, w, until, cardOf } = await open()
    await until(() => doc.querySelectorAll('#tgChats .gs-card').length === 3, 'ba thẻ nhóm')
    const seen: string[] = []
    w.oceanGroups.addSection({
      key: 'send', label: 'Cách gửi ảnh và emoji', order: 60, beta: true, platforms: ['tg'],
      summary: (g: any) => (g.need_entry ? 'Cần Entry' : 'Không cần Entry'), chip: () => 'Tự thả emoji',
      render: (g: any, ctx: any) => {
        seen.push(`${ctx.platform}:${g.id}:${typeof ctx.patch}:${Array.isArray(ctx.data.chats)}`)
        const b = doc.createElement('button')
        b.className = 'test-send'
        b.textContent = 'Tắt cần Entry'
        b.addEventListener('click', () => ctx.patch({ need_entry: false }, 'Đã lưu.'))
        return b
      },
    })
    const card = cardOf(s.a.id)
    expect([...card.querySelectorAll('.gs-sec')].map((d) => (d as HTMLElement).dataset.gsSec)).toEqual(['filter', 'types', 'messages', 'chart', 'send'])
    expect(card.querySelector('[data-gs-sec="send"] summary .beta-badge')).not.toBeNull()
    expect(card.querySelector('.gs-sum')?.textContent).toContain('Tự thả emoji')
    expect(seen).toContain(`tg:${s.a.id}:function:true`)
    ;(card.querySelector('.test-send') as HTMLButtonElement).click()
    let a: Record<string, any> = {}
    for (let i = 0; i < 100 && a.need_entry !== false; i++) {
      await sleep(20)
      a = (await api('GET', '/api/tg')).chats.find((c: any) => c.id === s.a.id)
    }
    expect(a.need_entry).toBe(false)
  })

  it('không có ui/groups.js (trang cũ): vẽ phẳng như bản 0.2.1, mọi ô vẫn có', async () => {
    const s = await seedTg()
    const { doc, until, cardOf } = await open(['fx.js', 'app.js', 'setup.js', 'telegram.js'])
    await until(() => doc.querySelectorAll('#tgChats [data-chat]').length === 3, 'ba nhóm')
    expect(doc.querySelector('.gs-card')).toBeNull()
    expect(doc.querySelector('[data-gs-tools]')).toBeNull()
    expect(cardOf(s.a.id).querySelector('[data-syms] input')).not.toBeNull()
    expect([...cardOf(s.a.id).querySelectorAll('button')].some((b) => b.textContent === 'Mẫu tin')).toBe(true)
  })
})

describe('trang Cài đặt: nhiều nhóm Zalo gọn (ui/groups.js)', () => {
  it('thanh tìm/lọc, thẻ thu gọn, Ảnh chart Beta, Sao chép cài đặt giữa các nhóm Zalo', async () => {
    await api('POST', '/api/zl/bots', { name: 'Bot Ocean VIP', token: ZTOKEN })
    const bot = (await api('GET', '/api/zl')).bots[0].id as string
    await api('POST', '/api/zl/groups', { name: 'Zalo VIP 1', chat_id: 'grp1111111111', bot })
    await api('POST', '/api/zl/groups', { name: 'Zalo VIP 2', chat_id: 'grp2222222222', bot })
    const gs = (await api('GET', '/api/zl')).groups as Record<string, any>[]
    const g1 = gs.find((g) => g.name === 'Zalo VIP 1') as Record<string, any>
    const g2 = gs.find((g) => g.name === 'Zalo VIP 2') as Record<string, any>
    await api('PATCH', `/api/zl/groups/${g1.id}`, { syms: 'USDJPY', quote_prev: false, card: false, skip: ['other'] })
    const { doc, until } = await open()
    const zc = (id: string) => doc.querySelector(`#zlGroups [data-zl-group="${id}"]`) as HTMLElement
    await until(() => doc.querySelectorAll('#zlGroups .gs-card').length === 2, 'hai thẻ nhóm Zalo')
    expect((doc.querySelector('[data-gs-tools="zl"]') as HTMLElement).hidden).toBe(false)
    expect(zc(g1.id).querySelector('.gs-head')?.textContent).toContain('USDJPY')
    ;(zc(g1.id).querySelector('.gs-tog') as HTMLButtonElement).click()
    expect(zc(g1.id).querySelector('[data-gs-sec="chart"] summary .beta-badge')).not.toBeNull()
    expect([...zc(g1.id).querySelectorAll('.gs-bar button')].map((b) => b.textContent)).toEqual(['Kiểm tra', 'Gửi thử', 'Sao chép cài đặt', 'Sửa', 'Xóa'])
    ;(zc(g1.id).querySelector('[data-gs-copy-open]') as HTMLButtonElement).click()
    const box = zc(g1.id).querySelector('[data-gs-copy]') as HTMLElement
    expect(core([...box.querySelectorAll('[data-copy-field]')].map((i) => (i as HTMLElement).dataset.copyField))).toEqual(['quote_prev', 'need_entry', 'card', 'syms', 'follow', 'skip', 'chart', 'tpl'])
    ;(box.querySelector(`[data-copy-to="${g2.id}"]`) as HTMLInputElement).checked = true
    ;(box.querySelector('[data-copy-go]') as HTMLButtonElement).click()
    await until(() => (doc.getElementById('zlMsg')?.textContent ?? '').includes('Đã chép'), 'báo chép xong')
    const b = ((await api('GET', '/api/zl')).groups as Record<string, any>[]).find((g) => g.id === g2.id) as Record<string, any>
    expect([b.syms, b.quote_prev, b.card, b.skip, b.name, b.chat_id]).toEqual([['USDJPY'], false, false, ['other'], 'Zalo VIP 2', 'grp2222222222'])
  })
})
