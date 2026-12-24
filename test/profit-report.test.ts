import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Gateway, parseDeals } from '../src/gateway/gateway'
import { type App, createApp } from '../src/server/app'
import { svgToPng } from '../src/server/png'
import { applyProfitEdit, dealSymbolAllowed, defaultProfitCfg, groupOpt, sanitizeDeals } from '../src/server/profit-report'
import { type CardData, type Deal, baseSymbol, buildCaption, buildCardSvg, currencyMark, demoDeals, fmtPct, money, pipSize, summarize } from '../src/shared/profit-card'
import { EA_KEY, baseCfg, readSource } from './helpers'
import { TOKEN } from './tg-fake'

/**
 * Ảnh tổng kết lợi nhuận (bản 0.1.5): EA báo lệnh đã đóng → Gateway → Server (bảng deals) → thẻ SVG → PNG → sendPhoto.
 * Telegram luôn là bản giả (không gọi mạng thật).
 */

const brand = { title: 'Ocean Relay · XAUUSD', badge: 'OCEAN RELAY', logo: null, footer_lead: 'Theo dõi tín hiệu mỗi ngày tại', footer_site: 'oceanrelay.com', footer_btn: 'Vào web ngay →', disclaimer: 'Tham khảo, không phải lời khuyên đầu tư.' }
const card = (over: Partial<CardData> = {}): CardData => ({ kind: 'period', label: 'Tổng kết 6 giờ', at: 1_800_000_000, tz: 420, currency: 'USD', deals: demoDeals(1_800_000_000), base_balance: 12_000, challenge: null, brand, lang: 'vi', ...over })

describe('số liệu thẻ (giống ảnh mẫu)', () => {
  it('ảnh mẫu: 3 lệnh SELL XAUUSD.s = +94 pip, +1,555.28 $, 3/3 lệnh lãi', () => {
    const s = summarize(demoDeals(0), 12_000)
    expect(s).toMatchObject({ count: 3, wins: 3, losses: 0, total: 1555.28, pips: 94, symbols: ['XAUUSD.s'], sides: ['sell'] })
    expect(money(s.total, 'USD')).toBe('+1,555.28 $')
    expect(money(-12.5, 'USC')).toBe('−12.50 USC')
    expect(fmtPct(35.8)).toBe('+35,8%')
  })
  it('pip theo symbol, có hậu tố của sàn và ghi đè', () => {
    expect(baseSymbol('OANDA:XAUUSD.s')).toBe('XAUUSD')
    expect(baseSymbol('XAUUSDm')).toBe('XAUUSD')
    expect(pipSize('XAUUSD.s')).toBe(0.1)
    expect(pipSize('GOLD')).toBe(0.1)
    expect(pipSize('USDJPY')).toBe(0.01)
    expect(pipSize('EURUSD')).toBe(0.0001)
    expect(pipSize('BTCUSD')).toBe(1)
    expect(pipSize('XAUUSD.s', { XAUUSD: 0.01 })).toBe(0.01)
    expect(currencyMark('USC')).toBe('USC')
    expect(currencyMark('USc')).toBe('USC')
    expect(currencyMark('USD')).toBe('$')
  })
  it('SVG có đủ phần của ảnh mẫu, chữ Việt NFC, thoát ký tự đặc biệt', () => {
    const svg = buildCardSvg(card({ challenge: { name: 'Challenge #02', day: 3, days: 5, pct: 35.8 }, brand: { ...brand, title: 'A <b>&' } }))
    expect(svg.startsWith('<svg')).toBe(true)
    for (const t of ['TỔNG KẾT 6 GIỜ', 'XAUUSD.s', 'SELL', '+94 pip', '3/3 lệnh chốt lãi', 'TỔNG LÃI', '+1,555.28 $', 'Challenge #02 · Ngày 3/5 · Challenge tới giờ +35,8%', 'oceanrelay', '.com', 'Vào web ngay', 'Tham khảo']) expect(svg).toContain(t)
    expect(svg).toContain('A &lt;b&gt;&amp;')
    // Phông không có ký tự →: mũi tên được vẽ bằng đường, không để chữ lỗi.
    expect(svg).not.toContain('→')
    // Lệnh lỗ: chữ TỔNG LỖ, màu đỏ.
    const lose = buildCardSvg(card({ deals: [{ ...demoDeals(0)[0]!, profit: -50 }] }))
    expect(lose).toContain('TỔNG LỖ')
    expect(lose).toContain('url(#lose)')
  })
  it('dải cuối mặc định mời vào kênh Telegram https://t.me/oceansignalgood (bỏ https:// khi vẽ)', () => {
    const d = defaultProfitCfg()
    expect(d).toMatchObject({ footer_lead: 'Follow our signals every day at', footer_site: 'https://t.me/oceansignalgood', footer_btn: 'Join now' })
    const svg = buildCardSvg(card({ lang: 'en', brand: { ...brand, footer_lead: d.footer_lead, footer_site: d.footer_site, footer_btn: d.footer_btn } }))
    expect(svg).toContain('>t.me/</tspan>')
    expect(svg).toContain('>oceansignalgood</tspan>')
    expect(svg).not.toContain('https://')
    expect(svg).toContain('FOLLOW OUR SIGNALS EVERY DAY AT')
    expect(svg).toContain('Join now')
  })
  it('nhiều lệnh: vẽ tối đa 8 dòng, phần còn lại gộp một dòng', () => {
    const many: Deal[] = Array.from({ length: 12 }, (_, i) => ({ ticket: i + 1, symbol: 'XAUUSD', side: 'buy', volume: 0.1, open: 4000, close: 4001, open_time: 1, close_time: 1000 + i, profit: 10 }))
    const svg = buildCardSvg(card({ deals: many }))
    expect(svg).toContain('… và 5 lệnh khác (5/5 lệnh lãi)')
    expect(svg).toContain('+120.00 $')
  })
  it('chữ kèm ảnh: điền chỗ trống, thoát HTML, tối đa 1024 ký tự', () => {
    const c = buildCaption('<b>{title}</b> {headline} · {count} lệnh · {pips} pip · {total}{pct_line} {nope}', card({ brand: { ...brand, title: 'X<y' } }))
    expect(c).toBe('<b>X&lt;y</b> Tổng kết 6 giờ · SELL XAUUSD.s · 3 lệnh · +94 pip · +1,555.28 $ (+13,0% tài khoản) {nope}')
    expect([...buildCaption('a'.repeat(5000), card())].length).toBe(1024)
  })
  it('đổi thành PNG thật (resvg + phông đóng kèm), có chữ Việt', async () => {
    const png = await svgToPng(buildCardSvg(card()))
    expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    expect(png.length).toBeGreaterThan(20_000)
  })
})

describe('EA → Gateway → Server: lệnh đã đóng', () => {
  it('Gateway đọc dl=: bỏ dòng hỏng, giữ dòng đúng', () => {
    const d = parseDeals('9001,XAUUSD.s,sell,1.65,3595.77,3590.70,1799990000,1799999229,836.55,1;bad;9002,XAUUSD,hold,1,1,1,1,1,1;0,X,buy,1,1,1,1,1,1;9003,EURUSD,buy,0.10,,,0,1799999300,-3.2,0;9004,XAUUSD,buy,1,1,2,1,1799999400,5;')
    expect(d).toEqual([
      { ticket: 9001, symbol: 'XAUUSD.s', side: 'sell', volume: 1.65, open: 3595.77, close: 3590.7, open_time: 1799990000, close_time: 1799999229, profit: 836.55, ea: 1 },
      { ticket: 9003, symbol: 'EURUSD', side: 'buy', volume: 0.1, open: null, close: null, open_time: null, close_time: 1799999300, profit: -3.2, ea: 0 },
      { ticket: 9004, symbol: 'XAUUSD', side: 'buy', volume: 1, open: 1, close: 2, open_time: 1, close_time: 1799999400, profit: 5, ea: null },
    ])
    expect(sanitizeDeals([{ ticket: 1, symbol: 'XAUUSD', side: 'buy', close_time: 5, profit: '1.5', ea: 1 }, { ticket: -1 }, 'x'])).toEqual([
      { ticket: 1, symbol: 'XAUUSD', side: 'buy', volume: 0, open_price: null, close_price: null, open_time: null, close_time: 5, profit: 1.5, ea: 1 },
    ])
  })

  it('ping của EA mới qua Gateway: Server lưu tiền tệ và lệnh đã đóng, gửi lại không nhân đôi, đóng thêm phần thì cập nhật', async () => {
    let now = 1_800_000_000
    const app = createApp(baseCfg(), { clock: () => now })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    try {
      const gw = new Gateway({ port: 0, serverUrl: base, key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 1500 }, fetch, () => now)
      const ping = (dl: string) => gw.handlePing(`login=900001\nserver=Demo\nbal=10000\neq=10000\nver=0.9.0\ncur=USC\npos=\nord=\ndl=${dl}\nacks=`)
      expect((await ping('7001,XAUUSD.s,sell,1.00,3595.77,3590.70,1799990000,1799999000,500.00,1;')).status).toBe(200)
      await ping('7001,XAUUSD.s,sell,1.00,3595.77,3590.70,1799990000,1799999000,500.00,1;')
      expect(app.store.dealsInfo('900001')).toEqual({ count: 1, last: 1799999000 })
      expect(app.store.terminals()[0]?.currency).toBe('USC')
      now += 10
      await ping('7001,XAUUSD.s,sell,2.00,3595.77,3591.00,1799990000,1799999500,900.00,1;')
      expect(app.store.dealsBetween('900001', 0, now)).toMatchObject([{ ticket: 7001, volume: 2, close_price: 3591, close_time: 1799999500, profit: 900, ea: 1 }])
      // EA cũ (không gửi cur=, dl=): giữ nguyên dữ liệu đã có.
      await gw.handlePing('login=900001\nserver=Demo\nbal=10000\neq=10000\nver=0.8.0\npos=\nord=\nacks=')
      expect(app.store.terminals()[0]?.currency).toBe('USC')
      expect(app.store.dealsInfo('900001').count).toBe(1)
    } finally {
      app.close()
    }
  })

  it('EA MT5/MT4 gửi cur= và dl= (lịch sử lệnh đã đóng), phiên bản mới', () => {
    const mq5 = readSource('ea/OceanRelay.mq5')
    const mq4 = readSource('ea/OceanRelay.mq4')
    expect(mq5).toContain('#define EA_VER "0.11.0"')
    expect(mq4).toContain('#define EA_VER "0.10.0"')
    for (const src of [mq5, mq4]) {
      expect(src).toContain('"cur="')
      expect(src).toContain('"dl=" + BuildDeals()')
      expect(src).toContain('string BuildDeals()')
      // Trường thứ 10: lệnh của EA (đúng magic = lệnh theo Indicator) hay lệnh tay.
    }
    // MT5: gom theo vị thế (DEAL_POSITION_ID), cộng cả swap + phí.
    expect(mq5).toContain('HistorySelectByPosition')
    expect(mq5).toContain('DEAL_COMMISSION')
    expect(mq4).toContain('OrderCommission()')
    expect(mq5).toContain('DEAL_MAGIC) == InpMagic')
    expect(mq4).toContain('(OrderMagicNumber() == InpMagic) ? 1 : 0')
  })
})

describe('cấu hình ảnh tổng kết', () => {
  const ctx = { logins: new Set(['111']), liveChats: new Set(['c_aaaaaaaaaaaa']), balanceOf: () => 5000 }
  it('mặc định: 6 giờ, chạm mốc 1% trong 12 giờ; mỗi nhóm theo symbol của nhóm, chỉ lệnh Indicator', () => {
    expect(defaultProfitCfg()).toMatchObject({ every_h: 6, goal_on: true, window_h: 12, goal_mode: 'pct', goal_pct: 1, groups: {} })
    expect(groupOpt(defaultProfitCfg(), 'c_aaaaaaaaaaaa')).toEqual({ mode: 'group', ea_only: true })
  })
  it('kiểm dữ liệu, báo lỗi tiếng Việt', () => {
    const d = defaultProfitCfg()
    expect(applyProfitEdit(d, { login: '222' }, ctx)).toEqual({ ok: false, error: expect.stringContaining('không có trên VPS') })
    expect(applyProfitEdit(d, { every_h: 7 }, ctx)).toEqual({ ok: false, error: expect.stringContaining('Chu kỳ') })
    expect(applyProfitEdit(d, { goal_mode: 'amount', goal_amount: 0 }, ctx)).toEqual({ ok: false, error: expect.stringContaining('số tiền') })
    const r = applyProfitEdit(d, { login: '111', chats: ['c_aaaaaaaaaaaa'], goal_mode: 'amount', goal_amount: '1.500,5'.replace('.', ''), groups: { c_aaaaaaaaaaaa: { mode: 'all', ea_only: false } }, pips: 'XAUUSD=0.1', challenge: { on: true, start: '2026-12-21', days: 5 } }, ctx)
    expect(r.ok && r.cfg).toMatchObject({ login: '111', chats: ['c_aaaaaaaaaaaa'], goal_mode: 'amount', goal_amount: 1500.5, groups: { c_aaaaaaaaaaaa: { mode: 'all', ea_only: false } }, pips: { XAUUSD: 0.1 }, challenge: { on: true, base: 5000 } })
    expect(applyProfitEdit(d, { groups: { c_aaaaaaaaaaaa: { mode: 'x' } } }, ctx)).toMatchObject({ ok: false })
    expect(applyProfitEdit(d, { logo: 'data:text/html;base64,AAAA' }, ctx)).toEqual({ ok: false, error: expect.stringContaining('PNG') })
  })
  it('lọc symbol khớp tên sàn có hậu tố và ánh xạ', () => {
    expect(dealSymbolAllowed(['XAUUSD'], 'XAUUSD.s')).toBe(true)
    expect(dealSymbolAllowed(['XAUUSD'], 'XAUUSDm')).toBe(true)
    expect(dealSymbolAllowed(['XAUUSD'], 'EURUSD')).toBe(false)
    expect(dealSymbolAllowed(['XAUUSD'], 'GOLD', { XAUUSD: 'GOLD' })).toBe(true)
    expect(dealSymbolAllowed([], 'EURUSD')).toBe(true)
  })
})

describe('gửi ảnh: định kỳ và chạm mốc', () => {
  let app: App
  let base = ''
  let now = 0
  let photos: { token: string; chat: string; caption: string; size: number }[] = []
  let chatId = ''
  let tgReply: () => Response = () => new Response(JSON.stringify({ ok: true, result: { message_id: 1, chat: { id: -1001 } } }))
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    const m = /^\/bot([^/]+)\/(\w+)$/.exec(u.pathname)
    if (u.origin !== 'https://api.telegram.org' || !m || m[2] !== 'sendPhoto') throw new Error(`gọi lạ: ${u.href}`)
    const f = init?.body as FormData
    const photo = f.get('photo') as Blob
    photos.push({ token: m[1] as string, chat: String(f.get('chat_id')), caption: String(f.get('caption') ?? ''), size: photo.size })
    return tgReply()
  }) as typeof fetch
  const J = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
  const req = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, { method, headers: method === 'GET' ? {} : J, body: body === undefined ? undefined : JSON.stringify(body) })
    const buf = Buffer.from(await r.arrayBuffer())
    return { status: r.status, type: r.headers.get('content-type') ?? '', buf, json: (r.headers.get('content-type') ?? '').includes('json') ? (JSON.parse(buf.toString('utf8')) as Record<string, any>) : null }
  }
  const deal = (ticket: number, close_time: number, profit: number, symbol = 'XAUUSD.s', ea: number | null = 1) => ({ ticket, symbol, side: 'sell' as const, volume: 1, open_price: 3600, close_price: 3595, open_time: close_time - 300, close_time, profit, ea })

  beforeEach(async () => {
    // 2026-12-23 05:50 giờ VN: kỳ 6 giờ kế tiếp là 06:00.
    now = Date.UTC(2026, 11, 22, 22, 50) / 1000
    photos = []
    tgReply = () => new Response(JSON.stringify({ ok: true, result: { message_id: 1, chat: { id: -1001 } } }))
    app = createApp(baseCfg(), { clock: () => now, telegramFetch: fetchFn, renderPng: async (svg) => new TextEncoder().encode(svg) })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const b = app.telegram.createBot({ name: 'Bot', token: TOKEN })
    const c = app.telegram.createChat({ name: 'Nhóm VIP', chat_id: '-1001', bot: b.ok ? b.id : null })
    app.store.upsertTerminal({ tid: 't1', now, login: '111', server: 'Demo', balance: 10_000, currency: 'USD' })
    chatId = c.ok ? String(c.id) : ''
    const r = await req('PATCH', '/api/profit', { login: '111', chats: [chatId] })
    expect(r.status).toBe(200)
  })
  afterEach(() => app.close())

  it('định kỳ: lần đầu chỉ đặt mốc; qua 06:00 gửi các lệnh XAUUSD của kỳ 00:00-06:00, không gửi lại', async () => {
    app.store.upsertDeals('111', [deal(1, now - 3600, 30), deal(2, now - 1800, 20), deal(3, now - 600, 40, 'EURUSD'), deal(4, now - 8 * 3600, 99)], now)
    expect(await app.profit.tick()).toEqual([])
    now += 11 * 60 // 06:01
    expect(await app.profit.tick()).toEqual(['period'])
    expect(photos).toHaveLength(1)
    expect(photos[0]).toMatchObject({ token: TOKEN, chat: '-1001' })
    // Mặc định tiếng Anh (bản 0.1.6), tên OCEAN VIP.
    expect(photos[0]?.caption).toContain('6-hour summary')
    expect(photos[0]?.caption).toContain('<b>OCEAN VIP · XAUUSD Signals</b>')
    expect(photos[0]?.caption).toContain('2 trades')
    expect(photos[0]?.caption).toContain('+50.00 $')
    expect(await app.profit.tick()).toEqual([])
    expect(photos).toHaveLength(1)
    // Kỳ không có lệnh nào: không gửi.
    now += 6 * 3600
    expect(await app.profit.tick()).toEqual([])
    const v = await req('GET', '/api/profit')
    expect(v.json?.log[0]).toMatchObject({ kind: 'period', count: 2, total: '+50.00 $', results: [{ chat: 'Nhóm VIP', ok: true }] })
  })

  it('cài riêng từng nhóm: nhóm A theo symbol của nhóm + chỉ lệnh Indicator, nhóm B mọi symbol + cả lệnh tay; mỗi nhóm một ảnh riêng', async () => {
    const b2 = app.telegram.createChat({ name: 'Nhóm B', chat_id: '-1002', bot: app.telegram.view().bots[0]?.id ?? null })
    const idB = b2.ok ? String(b2.id) : ''
    // Nhóm A nhận tín hiệu XAUUSD + USDJPY (ô "Symbol gửi Telegram").
    app.telegram.updateChat(chatId, { syms: 'XAUUSD, USDJPY' })
    await req('PATCH', '/api/profit', { chats: [chatId, idB], groups: { [idB]: { mode: 'all', ea_only: false } } })
    app.store.upsertDeals('111', [deal(1, now - 3600, 30), deal(2, now - 1800, 20, 'USDJPY'), deal(3, now - 600, 40, 'EURUSD'), deal(4, now - 700, 7, 'XAUUSD.s', 0)], now)
    await app.profit.tick()
    now += 11 * 60
    expect(await app.profit.tick()).toEqual(['period', 'period'])
    const a = photos.find((p) => p.chat === '-1001')
    const b = photos.find((p) => p.chat === '-1002')
    expect(a?.caption).toContain('2 trades')
    expect(a?.caption).toContain('+50.00 $')
    expect(b?.caption).toContain('4 trades')
    expect(b?.caption).toContain('+97.00 $')
    const v = await req('GET', '/api/profit')
    expect(v.json?.chats.find((x: { id: string }) => x.id === idB).opt).toEqual({ mode: 'all', ea_only: false })
  })

  it('link theo dõi riêng từng nhóm: ảnh xem trước của nhóm vẽ đúng link của nhóm đó', async () => {
    app.telegram.updateChat(chatId, { follow: '@kenhvip' })
    const r = await req('GET', `/api/profit/preview?kind=period&chat=${chatId}`)
    expect(r.buf.toString('utf8')).toContain('>kenhvip</tspan>')
    app.telegram.updateChat(chatId, { follow: '' })
    const r2 = await req('GET', `/api/profit/preview?kind=period&chat=${chatId}`)
    expect(r2.buf.toString('utf8')).not.toContain('FOLLOW OUR SIGNALS')
  })

  it('chạm mốc 1%: lãi đã đóng trong 12 giờ đạt 1% số dư thì gửi ngay, rồi đếm lại từ lúc gửi', async () => {
    await req('PATCH', '/api/profit', { every_h: 0 })
    await app.profit.tick() // đặt mốc bắt đầu đếm
    now += 60
    app.store.upsertDeals('111', [deal(10, now - 10, 50)], now)
    expect(await app.profit.tick()).toEqual([])
    now += 60
    // Số dư 10.000 (đã gồm lãi): đầu cửa sổ ≈ 10.000 − 110 = 9.890 → mốc 98,90.
    app.store.upsertTerminal({ tid: 't1', now, balance: 10_000 })
    app.store.upsertDeals('111', [deal(11, now - 5, 60)], now)
    expect(await app.profit.tick()).toEqual(['goal'])
    expect(photos[0]?.caption).toContain('Target +1% in 12h')
    expect(await app.profit.tick()).toEqual([])
    now += 60
    app.store.upsertDeals('111', [deal(12, now - 5, 10)], now)
    expect(await app.profit.tick()).toEqual([])
    expect(photos).toHaveLength(1)
  })

  it('ngưỡng theo số tiền (tài khoản cent: USC) và bỏ qua kỳ lỗ', async () => {
    app.store.upsertTerminal({ tid: 't1', now, currency: 'USC' })
    await req('PATCH', '/api/profit', { goal_mode: 'amount', goal_amount: 500, skip_loss: true })
    await app.profit.tick()
    app.store.upsertDeals('111', [deal(20, now - 30, -40)], now)
    now += 11 * 60
    expect(await app.profit.tick()).toEqual([])
    app.store.upsertDeals('111', [deal(21, now - 30, 600)], now)
    expect(await app.profit.tick()).toEqual(['goal'])
    expect(photos[0]?.caption).toContain('+600.00 USC')
  })

  it('chưa chọn nhóm hoặc tài khoản: không gửi gì; Telegram 429 thì thử lại; nhóm lỗi vĩnh viễn thì ghi lỗi', async () => {
    await req('PATCH', '/api/profit', { chats: [] })
    await app.profit.tick()
    app.store.upsertDeals('111', [deal(30, now - 30, 500)], now)
    now += 11 * 60
    expect(await app.profit.tick()).toEqual([])
    expect(photos).toHaveLength(0)
    const v = await req('GET', '/api/profit')
    const chat = v.json?.chats[0].id as string
    await req('PATCH', '/api/profit', { chats: [chat] })
    let n = 0
    tgReply = () => (++n === 1 ? new Response(JSON.stringify({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 0.01 } }), { status: 429 }) : new Response(JSON.stringify({ ok: false, error_code: 403, description: 'bot was kicked' }), { status: 403 }))
    const s = await req('POST', '/api/profit/send', { kind: 'period' })
    expect(s.status).toBe(200)
    expect(photos).toHaveLength(2)
    expect(s.json?.sent[0].results).toEqual([{ chat: 'Nhóm VIP', ok: false, error: expect.stringContaining('tg_403') }])
  })

  it('Xem trước không gửi gì; tài khoản chưa có lệnh thì vẽ bằng số liệu mẫu; chỉ mở được từ chính VPS', async () => {
    const r = await req('GET', '/api/profit/preview?kind=goal')
    expect(r.status).toBe(200)
    expect(r.type).toBe('image/png')
    expect(r.buf.toString('utf8')).toContain('TARGET +1% IN 12H')
    expect(photos).toHaveLength(0)
    const s = await req('POST', '/api/profit/send', { kind: 'period' })
    expect(s.status).toBe(400)
    expect(s.json?.error).toContain('chưa có lệnh')
    // Thiếu header của trang Cài đặt: từ chối.
    const bad = await fetch(`${base}/api/profit`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' })
    expect(bad.status).toBe(400)
  })
})
