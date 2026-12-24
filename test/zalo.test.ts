import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { localTgResolver } from '../src/server/telegram-routes'
import { deriveServerKey } from '../src/shared/connect'
import { mergeTgDocs, sanitizeTgDoc } from '../src/shared/telegram'
import { formatSignal } from '../src/shared/tg-format'
import { parseAlert } from '../src/shared/parse'
import {
  type ZlPart,
  checkZlBot,
  checkZlGroup,
  cleanZlToken,
  discoverZlChats,
  mergeZlParts,
  normalizeZlChatId,
  sanitizeZlPart,
  tgHtmlToZalo,
  withQuote,
  zlCreateBot,
  zlCreateGroup,
  zlDeleteBot,
  zlSendPhoto,
  zlSendText,
  zlUpdateGroup,
} from '../src/shared/zalo'
import { type Env, handle as workerHandle } from '../worker/src/handler'
import { defaultTgResolver } from '../worker/src/telegram-routes'
import { zlCheckGroup, zlCreateGroupW, zlDiscover, zlTestGroup, zlView } from '../worker/src/zalo'
import { tgChanged } from '../worker/src/telegram'
import { SYNC_KEY, baseCfg, fakeD1 } from './helpers'
import { ZGROUP, ZGROUP2, ZTOKEN, ZTOKEN2, fakeZalo, zfail } from './zalo-fake'

const NOW = 1_800_000_000
const BUY = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SEND = new Set(['sendMessage', 'sendPhoto', 'sendSticker', 'sendVoice', 'sendFile', 'setWebhook', 'deleteWebhook'])

describe('định dạng tin Zalo', () => {
  it('HTML của Telegram → chữ thường + text_styles (offset UTF-16), giải thực thể, bỏ thẻ lạ', () => {
    const t = tgHtmlToZalo('🟢 <b>BUY XAUUSD</b> · M3\nEntry: <code>4094.540</code>\n<i>OCEAN &amp; VIP</i> <u>x</u> <s>y</s> &lt;tag&gt;')
    expect(t.text).toBe('🟢 BUY XAUUSD · M3\nEntry: 4094.540\nOCEAN & VIP x y <tag>')
    const at = (st: string) => t.styles.filter((s) => s.st.includes(st)).map((s) => t.text.slice(s.start, s.start + s.len))
    expect(at('b')).toEqual(['BUY XAUUSD'])
    expect(at('i')).toEqual(['OCEAN & VIP'])
    expect(at('u')).toEqual(['x'])
    expect(at('s')).toEqual(['y'])
  })

  it('tin mặc định thật của Ocean Relay đổi sang Zalo không còn thẻ; quá 2000 ký tự thì cắt, style cắt theo; chữ Việt NFD thành NFC', () => {
    const html = formatSignal(BUY, parseAlert(BUY), 0, undefined, NOW) as string
    const z = tgHtmlToZalo(html)
    expect(z.text).not.toMatch(/[<>]/)
    expect(z.text).toContain('TP3: 4106.220')
    const long = tgHtmlToZalo(`<b>${'a'.repeat(3000)}</b>`)
    expect(long.text.length).toBe(2000)
    expect(long.styles[0]).toEqual({ start: 0, len: 2000, st: ['b'] })
    expect(tgHtmlToZalo('Tie\u0302\u0301n').text).toBe('Tiến')
    expect(tgHtmlToZalo('<blockquote>a\nb</blockquote>').text).toBe('│ a\n│ b')
  })

  it('dòng trích đặt đầu tin, nghiêng, dời offset style cũ', () => {
    const q = withQuote({ text: 'SL HIT', styles: [{ start: 0, len: 6, st: ['b'] }] }, '↪ BUY XAUUSD · M3 · Entry 1')
    expect(q.text).toBe('↪ BUY XAUUSD · M3 · Entry 1\nSL HIT')
    expect(q.styles).toEqual([
      { start: 0, len: 27, st: ['i'] },
      { start: 28, len: 6, st: ['b'] },
    ])
  })
})

describe('dữ liệu Zalo: token, ID nhóm, gộp, sửa', () => {
  it('token và ID nhóm', () => {
    expect(cleanZlToken(` bot${ZTOKEN} `)).toBe(ZTOKEN)
    expect(cleanZlToken('abc')).toBeNull()
    expect(normalizeZlChatId(` zl:${ZGROUP} `)).toBe(ZGROUP)
    expect(normalizeZlChatId('a b')).toBeNull()
  })

  it('1 bot nhiều nhóm, 1 nhóm 1 bot; xóa bot → nhóm về chưa gán; mặc định XAUUSD, trích tin Entry, nhận ảnh, cần Entry làm mốc', () => {
    let p: ZlPart = { bots: [], groups: [] }
    const b = zlCreateBot(p, { name: 'Bot A', token: ZTOKEN }, NOW, 'zb_aaaaaaaaaaaa')
    if (!b.ok) throw new Error(b.error)
    p = b.part
    expect(zlCreateBot(p, { name: 'Trùng', token: ZTOKEN }, NOW).ok).toBe(false)
    const g1 = zlCreateGroup(p, { name: 'Nhóm 1', chat_id: ZGROUP, bot: 'zb_aaaaaaaaaaaa' }, NOW, 'zg_aaaaaaaaaaaa')
    if (!g1.ok) throw new Error(g1.error)
    p = g1.part
    const g2 = zlCreateGroup(p, { name: 'Nhóm 2', chat_id: ZGROUP2, bot: 'zb_aaaaaaaaaaaa' }, NOW, 'zg_bbbbbbbbbbbb')
    if (!g2.ok) throw new Error(g2.error)
    p = g2.part
    const dup = zlCreateGroup(p, { name: 'Lại nhóm 1', chat_id: ZGROUP }, NOW)
    expect(dup).toMatchObject({ ok: false, status: 409 })
    expect(p.groups[0]).toMatchObject({ enabled: true, quote_prev: true, card: true })
    expect(p.groups[0]?.need_entry).toBeUndefined()
    expect(p.groups[0]?.syms).toBeUndefined()
    const u = zlUpdateGroup(p, 'zg_aaaaaaaaaaaa', { syms: '', need_entry: false, quote_prev: false }, NOW + 1)
    if (!u.ok) throw new Error(u.error)
    expect(u.part.groups[0]).toMatchObject({ syms: [], need_entry: false, quote_prev: false })
    const d = zlDeleteBot(u.part, 'zb_aaaaaaaaaaaa', NOW + 2)
    if (!d.ok) throw new Error(d.error)
    expect(d.unassigned).toBe(2)
    expect(d.part.groups.every((g) => g.bot === null)).toBe(true)
    expect(d.part.bots[0]).toMatchObject({ deleted: true, token: '' })
  })

  it('gộp: bên vắng phần Zalo (bản cũ) không làm mất phần Zalo của bên kia; theo từng bản ghi, mới hơn thắng', () => {
    const part: ZlPart = { bots: [{ id: 'zb_aaaaaaaaaaaa', name: 'A', token: ZTOKEN, updated: NOW }], groups: [] }
    const withZl = sanitizeTgDoc({ v: 1, bots: [], chats: [], zl: part })
    const oldDoc = sanitizeTgDoc({ v: 1, bots: [], chats: [] })
    expect(oldDoc.zl).toBeUndefined()
    expect(mergeTgDocs(oldDoc, withZl, NOW).zl?.bots).toHaveLength(1)
    expect(mergeTgDocs(withZl, oldDoc, NOW).zl?.bots).toHaveLength(1)
    const newer = { bots: [{ id: 'zb_aaaaaaaaaaaa', name: 'A mới', token: ZTOKEN, updated: NOW + 5 }], groups: [] }
    expect(mergeZlParts(part, newer, NOW)?.bots[0]?.name).toBe('A mới')
    expect(mergeZlParts(newer, part, NOW)?.bots[0]?.name).toBe('A mới')
    // Bản ghi hỏng bị bỏ, không ném lỗi.
    expect(sanitizeZlPart({ bots: [{ id: 'x', name: 'a', token: ZTOKEN, updated: 1 }], groups: [{ id: 'zg_bad', chat_id: '!' }] })).toEqual({ bots: [], groups: [] })
  })
})

describe('gọi Zalo Bot API (bản giả)', () => {
  it('Kiểm tra bot và Kiểm tra nhóm KHÔNG gửi tin; nhóm luôn nhắc rằng Zalo không cho kiểm thành viên khi không gửi', async () => {
    const z = fakeZalo()
    const c = await checkZlBot(z.fetchFn, ZTOKEN, NOW)
    expect(c).toMatchObject({ ok: true, level: 'ok', bot: { name: 'Bot Ocean', can_join_groups: true } })
    const g = await checkZlGroup(z.fetchFn, ZTOKEN, ZGROUP, null, NOW)
    expect(g.ok).toBe(true)
    expect(g.level).toBe('warn')
    expect(g.items.find((i) => i.key === 'member')?.text).toContain('Gửi thử')
    expect(z.calls.every((x) => !SEND.has(x.method))).toBe(true)
    // Token sai / bot chưa được vào nhóm.
    const bad = fakeZalo((m) => (m === 'getMe' ? zfail(401, 'Unauthorized') : undefined))
    expect((await checkZlBot(bad.fetchFn, ZTOKEN, NOW)).summary).toContain('Token sai')
    const nojoin = fakeZalo((m) => (m === 'getMe' ? { body: { ok: true, result: { id: '1', account_name: 'Bot X', can_join_groups: false } } } : undefined))
    expect((await checkZlBot(nojoin.fetchFn, ZTOKEN, NOW)).level).toBe('bad')
  })

  it('Lấy ID nhóm: đọc getUpdates (một update hoặc mảng), nhóm lên trước; webhook đang đặt thì báo rõ; không gửi tin', async () => {
    let n = 0
    const z = fakeZalo((m) => {
      if (m !== 'getUpdates') return undefined
      n++
      if (n === 1) return { body: { ok: true, result: { event_name: 'message.text.received', message: { message_id: 'x', date: 1750316131602, from: { id: 'u1', display_name: 'Ted' }, chat: { id: 'privatechat01', chat_type: 'PRIVATE' }, text: 'hi' } } } }
      if (n === 2) return { body: { ok: true, result: [{ message: { date: 1750316131700, from: { id: 'u2', display_name: 'Lan' }, chat: { id: ZGROUP, chat_type: 'GROUP' }, text: '@Bot Ocean id' } }] } }
      return zfail(408, 'Request timeout')
    })
    const r = await discoverZlChats(z.fetchFn, ZTOKEN, { timeoutSec: 1 })
    expect(r).toMatchObject({ ok: true, chats: [{ chat_id: ZGROUP, chat_type: 'GROUP', from_name: 'Lan' }, { chat_id: 'privatechat01', chat_type: 'PRIVATE' }] })
    expect(z.calls.every((x) => !SEND.has(x.method))).toBe(true)
    const wh = fakeZalo((m) => (m === 'getUpdates' ? zfail(400, 'Webhook is already set') : undefined))
    expect(await discoverZlChats(wh.fetchFn, ZTOKEN)).toMatchObject({ ok: false, webhook: true })
  })

  it('gửi chữ: text_styles, không HTML; lỗi → thử lại / bỏ; mất mạng → chưa rõ (thử lại); token không bao giờ vào lỗi', async () => {
    const z = fakeZalo()
    const o = await zlSendText(z.fetchFn, ZTOKEN, ZGROUP, { text: 'Xin chào', styles: [{ start: 0, len: 3, st: ['b'] }] })
    expect(o.kind).toBe('ok')
    expect(z.calls[0]?.params).toEqual({ chat_id: ZGROUP, text: 'Xin chào', text_styles: [{ start: 0, len: 3, st: ['b'] }] })
    expect((await zlSendText(fakeZalo(() => zfail(429)).fetchFn, ZTOKEN, ZGROUP, { text: 'a', styles: [] })).kind).toBe('retry')
    expect((await zlSendText(fakeZalo(() => zfail(503)).fetchFn, ZTOKEN, ZGROUP, { text: 'a', styles: [] })).kind).toBe('retry')
    expect((await zlSendText(fakeZalo(() => zfail(422, 'cannot send')).fetchFn, ZTOKEN, ZGROUP, { text: 'a', styles: [] })).kind).toBe('fatal')
    const t = await zlSendText(fakeZalo(() => 'timeout').fetchFn, ZTOKEN, ZGROUP, { text: 'a', styles: [] })
    expect(t).toEqual({ kind: 'unknown', error: 'zl_timeout' })
    const leak = await zlSendText(fakeZalo(() => zfail(400, `bad token ${ZTOKEN}`)).fetchFn, ZTOKEN, ZGROUP, { text: 'a', styles: [] })
    expect(JSON.stringify(leak)).not.toContain(ZTOKEN.split(':')[1])
  })

  it('gửi ảnh: multipart trường photo + caption chữ thường; ảnh quá 10MB thì không gọi Zalo', async () => {
    const z = fakeZalo()
    const o = await zlSendPhoto(z.fetchFn, ZTOKEN, ZGROUP, new Uint8Array([137, 80, 78, 71]), 'Tổng kết 6 giờ')
    expect(o.kind).toBe('ok')
    expect(z.calls[0]).toMatchObject({ method: 'sendPhoto', params: { chat_id: ZGROUP, caption: 'Tổng kết 6 giờ', photo: '<file>' } })
    expect((await zlSendPhoto(z.fetchFn, ZTOKEN, ZGROUP, new Uint8Array(11 * 1024 * 1024), '')).kind).toBe('fatal')
    expect(z.calls).toHaveLength(1)
  })
})

describe('bản cài: lưu Zalo, đồng bộ với Worker cùng bản Telegram, đi vào đường đẩy', () => {
  const VPS = 'vps-zl-01'
  let app: App
  let now = NOW
  let workerEnv: Env & { DB: ReturnType<typeof fakeD1> }
  let zalo = fakeZalo()
  let wcalls: { method: string; path: string }[] = []

  async function start(schema = readFileSync('worker/schema.sql', 'utf8')) {
    workerEnv = { DB: fakeD1(schema), SYNC_KEY }
    const key = await deriveServerKey(SYNC_KEY, VPS)
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input))
      if (u.origin === 'https://bot-api.zaloplatforms.com') return zalo.fetchFn(input, init)
      if (u.origin === 'https://api.telegram.org') throw new Error('không gọi Telegram trong test này')
      wcalls.push({ method: init?.method ?? 'GET', path: u.pathname })
      return workerHandle(new Request(String(input), init), workerEnv, { waitUntil() {} }, { now: () => now })
    }) as typeof fetch
    app = createApp(baseCfg({ workerUrl: 'https://worker.test', syncKey: key, serverId: VPS }), { clock: () => now, telegramFetch: fetchFn })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    void (app.server.address() as AddressInfo)
  }
  beforeEach(() => {
    now = NOW
    wcalls = []
    zalo = fakeZalo()
  })
  afterEach(() => app.close())

  it('lưu bot + nhóm ở VPS → Worker nhận (token mã hóa) → sửa ở Worker → VPS tải về; nhóm thành lượt giao "zl:<id>"', async () => {
    await start()
    const zs = app.telegram.zalo
    const b = zs.createBot({ name: 'Bot Zalo', token: ZTOKEN })
    expect(b.ok).toBe(true)
    const g = zs.createGroup({ name: 'Nhóm Zalo VIP', chat_id: ZGROUP, bot: b.ok ? b.id : null })
    expect(g.ok).toBe(true)
    expect(JSON.stringify(zs.view())).not.toContain(ZTOKEN.split(':')[1])
    await sleep(400)
    await app.telegram.syncNow()
    expect(wcalls.some((c) => c.method === 'PUT' && c.path === '/api/telegram')).toBe(true)
    const rows = workerEnv.DB.raw.prepare('SELECT * FROM zl_bots').all() as Record<string, unknown>[]
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain(ZTOKEN.split(':')[1])
    expect(rows[0]).toMatchObject({ server: VPS, name: 'Bot Zalo', token_hint: '1234567890:…-456' })
    expect(workerEnv.DB.raw.prepare('SELECT chat_id, bot, quote_prev, card, need_entry FROM zl_groups').all()).toEqual([{ chat_id: ZGROUP, bot: b.ok ? b.id : '', quote_prev: 1, card: 1, need_entry: 1 }])

    // Worker: đường dự phòng thấy nhóm Zalo (token giải mã được).
    const wr = await defaultTgResolver.routes(workerEnv, VPS)
    expect(wr).toEqual([expect.objectContaining({ chat: `zl:${ZGROUP}`, token: ZTOKEN, channel: 'zl', symbols: ['XAUUSD'], reply: true })])

    // Sửa ở Worker (như trang quản lý của Worker): thêm nhóm thứ hai → rev + 1 → VPS tải về.
    const deps = { now: now + 10, fetchFn: zalo.fetchFn, ctx: { waitUntil() {} }, changed: tgChanged }
    const w2 = await zlCreateGroupW(workerEnv, VPS, { name: 'Từ Worker', chat_id: ZGROUP2, bot: b.ok ? b.id : null, syms: 'ALL' }, deps)
    expect(w2.ok).toBe(true)
    now += 20
    app.telegram.onPull({ tg_rev: 99 })
    await sleep(400)
    await app.telegram.syncNow()
    expect(zs.view().groups.map((x) => [x.name, x.syms])).toEqual([
      ['Nhóm Zalo VIP', ['XAUUSD']],
      ['Từ Worker', []],
    ])
    expect((await zlView(workerEnv, VPS)).groups).toHaveLength(2)

    // VPS: đường chính thấy cả hai nhóm Zalo.
    const lr = localTgResolver(() => app.telegram).routes()
    // Thứ tự nhóm theo id ngẫu nhiên: so sánh sau khi xếp theo chat.
    expect(lr.map((r) => [r.chat, r.channel, r.symbols]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
      [`zl:${ZGROUP}`, 'zl', ['XAUUSD']],
      [`zl:${ZGROUP2}`, 'zl', []],
    ])
    expect(zalo.calls).toHaveLength(0)
  })

  it('Worker chưa chạy migration 0017 (chưa có bảng Zalo): VPS giữ cấu hình Zalo, không đồng bộ lặp mãi', async () => {
    const schema = readFileSync('worker/schema.sql', 'utf8').split('-- Bot + nhóm Zalo')[0] as string
    await start(schema)
    app.telegram.zalo.createBot({ name: 'Bot Zalo', token: ZTOKEN })
    await sleep(400)
    await app.telegram.syncNow()
    const puts = wcalls.filter((c) => c.method === 'PUT').length
    expect(puts).toBe(1)
    await sleep(500)
    expect(wcalls.filter((c) => c.method === 'PUT').length).toBe(puts)
    expect(app.telegram.zalo.view().bots).toHaveLength(1)
  })

  it('Kiểm tra / Lấy ID nhóm / Gửi thử ở VPS và Worker: chỉ Gửi thử mới gửi tin', async () => {
    await start()
    zalo = fakeZalo((m) => (m === 'getUpdates' ? { body: { ok: true, result: { message: { date: 1, chat: { id: ZGROUP, chat_type: 'GROUP' }, from: { display_name: 'Lan' }, text: '@Bot id' } } } } : undefined))
    const zs = app.telegram.zalo
    const b = zs.createBot({ name: 'Bot Zalo', token: ZTOKEN })
    const bid = b.ok ? String(b.id) : ''
    expect(await zs.checkBot(bid)).toMatchObject({ ok: true, check: { ok: true } })
    const d = await zs.discover(bid)
    expect(d).toMatchObject({ ok: true, chats: [{ chat_id: ZGROUP, chat_type: 'GROUP', saved: null }] })
    const g = zs.createGroup({ name: 'Nhóm', chat_id: ZGROUP, bot: bid })
    const gid = g.ok ? String(g.id) : ''
    const c = await zs.checkGroup(gid)
    expect(c).toMatchObject({ ok: true, check: { ok: true } })
    expect((c as unknown as { check: { items: { key: string; ok: boolean | null }[] } }).check.items.find((i) => i.key === 'seen')?.ok).toBe(true)
    expect(zalo.calls.every((x) => !SEND.has(x.method))).toBe(true)
    expect(await zs.testGroup(gid)).toMatchObject({ ok: true, sent: true })
    expect(zalo.sends()).toHaveLength(1)
    expect(String(zalo.sends()[0]?.params.text)).toContain('tin thử')

    // Worker: cùng các nút.
    await sleep(400)
    await app.telegram.syncNow()
    const deps = { now, fetchFn: zalo.fetchFn, ctx: { waitUntil() {} }, changed: tgChanged }
    expect(await zlDiscover(workerEnv, VPS, bid, deps)).toMatchObject({ ok: true, chats: [{ chat_id: ZGROUP, saved: { id: gid } }] })
    expect(await zlCheckGroup(workerEnv, VPS, gid, deps)).toMatchObject({ ok: true })
    expect(zalo.sends()).toHaveLength(1)
    expect(await zlTestGroup(workerEnv, VPS, gid, deps)).toMatchObject({ ok: true, sent: true })
    expect(zalo.sends()).toHaveLength(2)
    // Bot bị xóa khỏi nhóm: Gửi thử báo câu dễ hiểu.
    zalo = fakeZalo((m) => (m === 'sendMessage' ? zfail(422, 'not allowed') : undefined))
    expect(await zlTestGroup(workerEnv, VPS, gid, { ...deps, fetchFn: zalo.fetchFn })).toMatchObject({ ok: false, error: expect.stringContaining('bot chưa ở trong nhóm') })
  })

  it('token thứ hai, xóa bot ở VPS: nhóm về chưa gán, không còn lượt giao Zalo', async () => {
    await start()
    const zs = app.telegram.zalo
    const b1 = zs.createBot({ name: 'A', token: ZTOKEN })
    zs.createBot({ name: 'B', token: ZTOKEN2 })
    zs.createGroup({ name: 'N', chat_id: ZGROUP, bot: b1.ok ? b1.id : null })
    expect(localTgResolver(() => app.telegram).routes()).toHaveLength(1)
    expect(zs.deleteBot(b1.ok ? String(b1.id) : '')).toMatchObject({ ok: true, unassigned: 1 })
    expect(localTgResolver(() => app.telegram).routes()).toHaveLength(0)
    expect(zs.view().groups[0]?.bot).toBeNull()
  })
})

describe('ảnh tổng kết lợi nhuận cũng gửi vào nhóm Zalo', () => {
  let app: App
  let now = Date.UTC(2026, 11, 22, 22, 50) / 1000
  afterEach(() => app.close())

  it('nhóm Zalo bật "Nhận ảnh tổng kết" (mặc định) nhận sendPhoto, caption chữ thường; tắt thì không nhận', async () => {
    const z = fakeZalo()
    app = createApp(baseCfg(), { clock: () => now, telegramFetch: z.fetchFn, renderPng: async (svg) => new TextEncoder().encode(svg.slice(0, 100)) })
    const zs = app.telegram.zalo
    const b = zs.createBot({ name: 'Bot', token: ZTOKEN })
    const g = zs.createGroup({ name: 'Nhóm Zalo', chat_id: ZGROUP, bot: b.ok ? b.id : null })
    app.store.upsertTerminal({ tid: 't1', now, login: '111', server: 'Demo', balance: 10_000, currency: 'USD' })
    const cfg = app.store.getMeta('profit_cfg')
    app.store.setMeta('profit_cfg', JSON.stringify({ ...(cfg ? JSON.parse(cfg) : {}), login: '111' }))
    const deal = (ticket: number, close_time: number, profit: number) => ({ ticket, symbol: 'XAUUSD.s', side: 'sell' as const, volume: 1, open_price: 3600, close_price: 3595, open_time: close_time - 300, close_time, profit, ea: 1 })
    app.store.upsertDeals('111', [deal(1, now - 3600, 30), deal(2, now - 1800, 20)], now)
    await app.profit.tick()
    now += 11 * 60
    expect(await app.profit.tick()).toContain('period')
    const photos = z.calls.filter((c) => c.method === 'sendPhoto')
    expect(photos).toHaveLength(1)
    expect(photos[0]?.params.chat_id).toBe(ZGROUP)
    expect(String(photos[0]?.params.caption)).not.toMatch(/<\/?b>/)
    expect(String(photos[0]?.params.caption)).toContain('OCEAN VIP')
    zs.updateGroup(g.ok ? String(g.id) : '', { card: false })
    now += 6 * 3600
    app.store.upsertDeals('111', [deal(3, now - 600, 50)], now)
    await app.profit.tick()
    expect(z.calls.filter((c) => c.method === 'sendPhoto')).toHaveLength(1)
  })
})
