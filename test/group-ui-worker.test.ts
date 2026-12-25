import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type Env, handle } from '../worker/src/handler'
import { SYNC_KEY, fakeD1 } from './helpers'
import { TOKEN, fail, fakeTelegram, me } from './tg-fake'
import { closePages, trackPage } from './dom'

/**
 * Khung thẻ nhóm nhiều nhóm trên trang quản lý Worker (worker/src/ui-groups.ts, bản 0.2.2 "group-ui"), tab Telegram với route thật
 * (worker/src/telegram.ts, D1 giả): thẻ thu gọn + tóm tắt, mở một nhóm một lúc, tìm/lọc, phần thu gọn có nhãn Beta, Sao chép cài đặt
 * (PATCH thật), chip "Đang gửi cho" ở bot, nhãn Beta ở tab Zalo, GS.sections cho các mục khác. Không gọi Telegram thật.
 */
// Phần/trường của send-options (0.2.2): có khi bản đã gộp send-options, không có ở bản chỉ có group-ui.
const OPT = ['send', 'chart_send_mode', 'auto_react']
const core = (l: (string | null | undefined)[]) => l.filter((k) => !OPT.includes(String(k)))
const WORKER = 'https://relay.example.workers.dev'
const ADMIN_PW = 'admin-initial-pass'
let now = 1_800_000_000
let env: Env & { DB: ReturnType<typeof fakeD1> }
const ctx = { waitUntil: (_p: Promise<unknown>) => {} }
const tg = fakeTelegram((m) => (m === 'getMe' ? me : fail(400, 'không được gửi')))
const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
  if (new URL(String(input)).origin === 'https://api.telegram.org') return tg.fetchFn(input, init)
  return new Response('{"ok":true}')
}) as typeof fetch
const call = (path: string, init: RequestInit & { cookie?: string } = {}) => {
  const { cookie, ...rest } = init
  return handle(new Request(`${WORKER}${path}`, { ...rest, headers: { ...(rest.headers as Record<string, string>), ...(cookie ? { cookie } : {}) } }), env, ctx, { now: () => now, fetchFn })
}
const send = async (method: string, path: string, body?: unknown, cookie?: string) => {
  const r = await call(path, { method, cookie, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  if (r.status >= 400) throw new Error(`${method} ${path}: ${r.status} ${text}`)
  return JSON.parse(text) as Record<string, any>
}
async function login(username: string, password: string): Promise<string> {
  const r = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) })
  return (r.headers.get('set-cookie') ?? '').split(';')[0] as string
}
let admin = ''
beforeEach(async () => {
  now = 1_800_000_000
  env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: ADMIN_PW }
  const c = await login('admin', ADMIN_PW)
  await call('/api/password', { method: 'POST', cookie: c, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ current: ADMIN_PW, next: 'admin-real-pass-9' }) })
  admin = c
  env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, ?, ?, ?)').run('vps-a', 'https://abc-def.trycloudflare.com', now, 1, 'VPS A', now)
})
const windows: { close: () => void }[] = []
afterEach(async () => {
  await closePages(windows)
})

async function seed() {
  const bot = (await send('POST', '/api/tg/vps-a/bots', { name: 'Bot VIP', token: TOKEN }, admin)).id as string
  const a = (await send('POST', '/api/tg/vps-a/chats', { name: 'Nhóm VIP A', chat_id: '-1001111111111', bot }, admin)).id as string
  const b = (await send('POST', '/api/tg/vps-a/chats', { name: 'Nhóm VIP B', chat_id: '-1002222222222', bot }, admin)).id as string
  const c = (await send('POST', '/api/tg/vps-a/chats', { name: 'Nhóm Free C', chat_id: '-1003333333333', bot: null }, admin)).id as string
  return { bot, a, b, c }
}
const chatsOf = async () => (await send('GET', '/api/tg/vps-a', undefined, admin)).chats as Record<string, any>[]

async function openPage(patch?: (script: string) => string) {
  const page = await (await call('/')).text()
  const raw = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
  const script = patch ? patch(raw) : raw
  const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/` })
  const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: (m: string) => boolean; Event: typeof Event; localStorage: Storage }
  trackPage(w)
  windows.push(w)
  const asked: string[] = []
  w.confirm = (m: string) => (asked.push(m), true)
  w.fetch = (async (u: string, o: RequestInit = {}) =>
    handle(new Request(`${WORKER}${u}`, { ...o, headers: { ...(o.headers as object), origin: WORKER, cookie: admin } }), env, ctx, { now: () => now, fetchFn })) as typeof fetch
  w.eval(script)
  const doc = dom.window.document
  const until = async (cond: () => boolean, what: string) => {
    for (let i = 0; i < 300; i++) {
      if (cond()) return
      await new Promise((r) => setTimeout(r, 15))
    }
    throw new Error(`Chờ quá lâu: ${what}\n${doc.body.textContent?.slice(0, 900)}`)
  }
  const click = (sel: string) => (doc.querySelector(sel) as HTMLElement).click()
  await until(() => doc.querySelector('button[data-act="tab"][data-v="tg"]') !== null, 'tab Telegram')
  expect(doc.querySelector('button[data-act="tab"][data-v="zl"]')?.hasAttribute('data-beta')).toBe(true)
  expect(doc.querySelector('button[data-act="tab"][data-v="zl"]')?.textContent).toBe('Zalo')
  click('button[data-act="tab"][data-v="tg"]')
  const card = (id: string) => doc.querySelector(`[data-tg-chat="${id}"]`) as HTMLElement
  const body = (id: string) => card(id).querySelector('.gs-body') as HTMLElement
  const shown = () => [...doc.querySelectorAll('.gs-card[data-gs-kind="tg"]')].filter((r) => !(r as HTMLElement).hidden).map((r) => r.querySelector('.gs-tog h3')?.textContent)
  return { doc, w, until, click, card, body, shown, asked }
}

describe('Worker: tab Telegram nhiều nhóm gọn (ui-groups.ts)', () => {
  it('thẻ thu gọn có tóm tắt, mở một nhóm một lúc, tìm không dấu, lọc trạng thái và bot, phần thu gọn và nhãn Beta', async () => {
    const s = await seed()
    const { doc, w, until, click, card, body, shown } = await openPage()
    await until(() => doc.querySelectorAll('.gs-card[data-gs-kind="tg"]').length === 3, 'ba thẻ nhóm')
    for (const id of [s.a, s.b, s.c]) expect(body(id).hidden).toBe(true)
    const head = card(s.a).querySelector('.ghead') as HTMLElement
    expect(head.textContent).toContain('Bot: Bot VIP')
    expect(head.textContent).toContain('XAUUSD')
    expect(card(s.c).querySelector('.gs-bot')?.textContent).toBe('Chưa gán bot')
    const tools = doc.querySelector('[data-gs-tools="tg"]') as HTMLElement
    expect(tools.hidden).toBe(false)
    expect([...tools.querySelectorAll('.gs-f')].map((b) => b.textContent)).toEqual(['Tất cả 3', 'Đang nhận 2', 'Tạm tắt 0', 'Chưa gán bot 1'])
    // Bot: chip các nhóm đang dùng bot.
    expect([...doc.querySelectorAll(`[data-gs-pairs="${s.bot}"] .gs-link`)].map((b) => b.textContent)).toEqual(['Nhóm VIP A', 'Nhóm VIP B'])

    click(`[data-tg-chat="${s.a}"] .gs-tog`)
    expect(body(s.a).hidden).toBe(false)
    click(`[data-tg-chat="${s.b}"] .gs-tog`)
    expect(body(s.b).hidden).toBe(false)
    expect(body(s.a).hidden).toBe(true)
    expect(JSON.parse(w.localStorage.getItem('ocean.wgroups.v1') as string).open).toEqual({ [`tg:${s.b}`]: 1 })
    // Phần thu gọn: Symbol và link, Loại tin, Ảnh chart (Beta). Ô và nút cũ vẫn ở trong.
    const secs = [...card(s.b).querySelectorAll('.gs-sec')].map((d) => (d as HTMLElement).dataset.gsSec)
    expect(core(secs)).toEqual(['filter', 'types', 'chart'])
    expect(card(s.b).querySelector('[data-gs-sec="chart"] summary .beta-badge')?.textContent).toBe('Beta')
    expect(card(s.b).querySelector('[data-gs-sec="filter"] form[data-form="tgChatSyms"]')).not.toBeNull()
    expect(card(s.b).querySelector('[data-gs-sec="types"] .skiprow')).not.toBeNull()
    expect(card(s.b).querySelector('[data-gs-sec="chart"] .chart-blk')).not.toBeNull()
    expect([...card(s.b).querySelectorAll('.gacts button')].map((b) => b.textContent)).toEqual(['Kiểm tra', 'Mẫu tin', 'Sao chép cài đặt', 'Sửa', 'Xóa'])

    // Lưu symbol trong phần thu gọn: trang vẽ lại, thẻ vẫn mở, tóm tắt đổi.
    const f = card(s.b).querySelector('form[data-form="tgChatSyms"]') as HTMLFormElement
    ;(f.elements.namedItem('syms') as HTMLInputElement).value = 'EURUSD'
    f.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
    await until(() => (card(s.b)?.querySelector('.ghead')?.textContent ?? '').includes('EURUSD'), 'tóm tắt symbol mới')
    expect(body(s.b).hidden).toBe(false)

    // Tìm và lọc ngay trên trang (không vẽ lại, ô tìm giữ chữ). Trang vừa vẽ lại sau khi lưu: lấy thanh mới.
    const tools2 = doc.querySelector('[data-gs-tools="tg"]') as HTMLElement
    const q = tools2.querySelector('[data-gs-q="tg"]') as HTMLInputElement
    q.value = 'free'
    q.dispatchEvent(new w.Event('input', { bubbles: true }))
    expect(shown()).toEqual(['Nhóm Free C'])
    expect(doc.querySelector('[data-gs-count="tg"]')?.textContent).toBe('Đang hiện 1/3 nhóm')
    q.value = 'khong co'
    q.dispatchEvent(new w.Event('input', { bubbles: true }))
    expect((doc.querySelector('[data-gs-none="tg"]') as HTMLElement).hidden).toBe(false)
    q.value = ''
    q.dispatchEvent(new w.Event('input', { bubbles: true }))
    click('[data-gs-tools="tg"] [data-act="gsFilter"][data-v="nobot"]')
    expect(shown()).toEqual(['Nhóm Free C'])
    click('[data-gs-tools="tg"] [data-act="gsFilter"][data-v="all"]')
    const bs = tools2.querySelector('[data-gs-bot="tg"]') as HTMLSelectElement
    bs.value = s.bot
    bs.dispatchEvent(new w.Event('change', { bubbles: true }))
    expect(shown().sort()).toEqual(['Nhóm VIP A', 'Nhóm VIP B'])
    bs.value = ''
    bs.dispatchEvent(new w.Event('change', { bubbles: true }))
    // Bấm chip ở bot: mở đúng nhóm A (B tự thu lại).
    click(`[data-gs-pairs="${s.bot}"] .gs-link[data-id="${s.a}"]`)
    expect(body(s.a).hidden).toBe(false)
    expect(body(s.b).hidden).toBe(true)
  })

  it('Sao chép cài đặt: PATCH thật từ A sang B và C, giữ tên, chat ID, bot, công tắc', async () => {
    const s = await seed()
    await send('PATCH', `/api/tg/vps-a/chats/${s.a}`, { syms: 'EURUSD, USDJPY', skip: ['tp2'], reply_prev: false, chart: true, chart_style: { labels: 'long_short' }, tpl: { sl: 'SL {symbol}' } }, admin)
    await send('PATCH', `/api/tg/vps-a/chats/${s.c}`, { enabled: false }, admin)
    const { doc, until, click, card, asked } = await openPage()
    await until(() => doc.querySelectorAll('.gs-card[data-gs-kind="tg"]').length === 3, 'ba thẻ nhóm')
    click(`[data-tg-chat="${s.a}"] .gs-tog`)
    click(`[data-tg-chat="${s.a}"] [data-act="gsCopy"]`)
    await until(() => card(s.a)?.querySelector('.gs-copy') !== null, 'hộp sao chép')
    const box = card(s.a).querySelector('.gs-copy') as HTMLElement
    expect(core([...box.querySelectorAll('[data-gs-field]')].map((i) => (i as HTMLElement).getAttribute('data-gs-field')))).toEqual(['reply_prev', 'need_entry', 'syms', 'follow', 'skip', 'chart', 'tpl'])
    click(`[data-tg-chat="${s.a}"] [data-act="gsCopyGo"]`)
    expect(box.querySelector('.gs-copy-res')?.textContent).toBe('Chọn ít nhất một nhóm để chép sang.')
    ;(box.querySelector(`[data-gs-to="${s.b}"]`) as HTMLInputElement).checked = true
    ;(box.querySelector(`[data-gs-to="${s.c}"]`) as HTMLInputElement).checked = true
    click(`[data-tg-chat="${s.a}"] [data-act="gsCopyGo"]`)
    await until(() => (doc.getElementById('toast')?.textContent ?? '').match(/Đã chép \d+ phần cài đặt sang 2 nhóm/) !== null, 'báo chép xong')
    expect(asked.at(-1)).toContain('Nhóm VIP B')
    const v = await chatsOf()
    const a = v.find((x) => x.id === s.a) as Record<string, any>
    for (const id of [s.b, s.c]) {
      const x = v.find((y) => y.id === id) as Record<string, any>
      expect([x.syms, x.skip, x.reply_prev, x.chart, x.chart_style, x.tpl]).toEqual([a.syms, a.skip, false, true, a.chart_style, { sl: 'SL {symbol}' }])
    }
    const c = v.find((y) => y.id === s.c) as Record<string, any>
    expect([c.name, c.chat_id, c.bot, c.enabled]).toEqual(['Nhóm Free C', '-1003333333333', null, false])
    await until(() => card(s.a)?.querySelector('.gs-copy') === null, 'hộp sao chép đóng')
  })

  it('GS.sections và GS.copy: mục khác thêm phần vào thẻ nhóm (nhãn Beta, chữ tóm tắt, chip) và vào hộp sao chép', async () => {
    const s = await seed()
    // Giống cách mục send-options sẽ đăng ký trong CLIENT_JS (sau GS_JS).
    const extra = "GS.sections.push({ key: 'send', label: 'Cách gửi ảnh và emoji', order: 60, beta: true, kinds: ['tg'], summary: function (k, g) { return 'Thử ' + g.name }, chip: function () { return 'Tự thả emoji' }, view: function (k, g, d) { return h('div', { class: 'x-send', text: k + ':' + g.id + ':' + d.chats.length }) } });" +
      "GS.copy.push({ key: 'x_field', label: 'Trường thử', kinds: ['tg'], get: function (g) { return { need_entry: false } } });"
    const { doc, until, click, card } = await openPage((sc) => sc.replace('  var GS_KEY =', `  ${extra}\n  var GS_KEY =`))
    await until(() => doc.querySelectorAll('.gs-card[data-gs-kind="tg"]').length === 3, 'ba thẻ nhóm')
    expect([...card(s.a).querySelectorAll('.gs-sec')].map((d) => (d as HTMLElement).dataset.gsSec)).toEqual(['filter', 'types', 'chart', 'send'])
    expect(card(s.a).querySelector('[data-gs-sec="send"] summary')?.textContent).toBe('Cách gửi ảnh và emojiBetaThử Nhóm VIP A')
    expect(card(s.a).querySelector('[data-gs-sec="send"] .x-send')?.textContent).toBe(`tg:${s.a}:3`)
    expect(card(s.a).querySelector('.gs-sum')?.textContent).toContain('Tự thả emoji')
    click(`[data-tg-chat="${s.a}"] .gs-tog`)
    click(`[data-tg-chat="${s.a}"] [data-act="gsCopy"]`)
    await until(() => card(s.a)?.querySelector('[data-gs-field="x_field"]') !== null, 'trường thêm trong hộp sao chép')
    const src = readFileSync('worker/src/ui-groups.ts', 'utf8')
    const js = src.slice(src.indexOf('GS_JS = String.raw'))
    expect(js.slice(20)).not.toContain('${')
  })
})
