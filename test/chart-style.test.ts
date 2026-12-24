import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { type ChartSignal, entrySlot, niceStep, positionChartSvg, rrText, spreadLabels } from '../src/server/chart/position-chart'
import { ChartService, chartCaption } from '../src/server/chart/chart-service'
import type { BarsResult, ChartBars } from '../src/server/chart/bars'
import { TelegramPush } from '../src/server/telegram-push'
import { localTgResolver } from '../src/server/telegram-routes'
import { type Bar, aggregateBars, barsReachSignal, cleanBars } from '../src/shared/chart'
import {
  CHART_STYLE_DEFAULT,
  type ChartStyle,
  chartStyleJson,
  chartStyleKey,
  chartStyleOf,
  chartStyleOfJson,
  chartTfFor,
  hexColor,
  parseChartStyleInput,
  sideText,
} from '../src/shared/chart-style'
import { deriveServerKey } from '../src/shared/connect'
import { signBody } from '../src/shared/hmac'
import { mergeTgDocs, sanitizeTgDoc, tgRoutesOf } from '../src/shared/telegram'
import { zaloTgRoutes } from '../src/shared/telegram-push'
import { emptyZlPart, mergeZlParts, zlCreateBot, zlCreateGroup, zlRoutesOf, zlUpdateGroup } from '../src/shared/zalo'
import { type Env, handle } from '../worker/src/handler'
import { CHART_CSS, CHART_JS } from '../worker/src/ui-chart'
import { closePages, trackPage } from './dom'
import { EA_KEY, SYNC_KEY, baseCfg, fakeD1, readSource } from './helpers'
import { TOKEN } from './tg-fake'
import { ZGROUP, ZTOKEN } from './zalo-fake'

/**
 * Kiểu ảnh chart theo nhóm (bản 0.1.8, round 7 "chart-style"): chữ BUY/SELL hay LONG/SHORT, nền tối/sáng, màu nến, khung nến (mặc định theo Entry).
 * Telegram/Zalo KHÔNG BAO GIỜ được gọi thật trong bộ test này.
 */

const quiet = { debug() {}, info() {}, warn() {}, error() {} }
const RAW = 'OCEAN VIP by Duong | BUY ENTRY | OANDA:XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220'
const SIG: ChartSignal = { side: 'buy', symbol: 'OANDA:XAUUSD', tf: 'M3', entry: 4094.54, sl: 4088.7, tp1: 4099.212, tp2: 4103.884, tp3: 4106.22, digits: 3, at: 1_766_543_100 }

function m1Bars(end: number, n: number, stepMin = 1): number[][] {
  const out: number[][] = []
  let p = 4090
  const span = stepMin * 60
  for (let i = n - 1; i >= 0; i--) {
    const t = Math.floor(end / span) * span - i * span
    const o = p
    const c = o + Math.sin(i / 9) * 0.6
    out.push([t, Number(o.toFixed(3)), Number((Math.max(o, c) + 0.4).toFixed(3)), Number((Math.min(o, c) - 0.4).toFixed(3)), Number(c.toFixed(3))])
    p = c
  }
  return out
}
const BARS = aggregateBars(cleanBars(m1Bars(SIG.at, 270)), 1, 3)
/** Màu nền vùng chart (khung ngay dưới dải ô giá). */
const plot = (svg: string): string | undefined => /translate\(0 \d+\)"><rect width="\d+" height="\d+" fill="(#[0-9a-f]{6})"/.exec(svg)?.[1]

describe('chart-style: phần dùng chung', () => {
  it('mặc định, đọc giá trị hỏng về mặc định, màu #rgb mở rộng, khung lạ về "entry"', () => {
    expect(chartStyleOf(undefined)).toEqual(CHART_STYLE_DEFAULT)
    expect(CHART_STYLE_DEFAULT).toEqual({ labels: 'buy_sell', theme: 'dark', up: '#089981', down: '#f23645', wick: '', tf: 'entry', bars: 60, src: '', check: '' })
    expect(chartStyleOf({ labels: 'x', theme: 'blue', up: 'red', down: '#ABC', wick: '#12345', tf: 'm15' })).toEqual({ ...CHART_STYLE_DEFAULT, down: '#aabbcc', tf: 'M15' })
    expect(chartStyleOf({ tf: 'W1' }).tf).toBe('entry')
    expect(hexColor('#FFF')).toBe('#ffffff')
    expect(hexColor('rgb(1,2,3)')).toBeNull()
    expect(sideText('buy', 'buy_sell')).toBe('BUY')
    expect(sideText('sell', 'long_short')).toBe('SHORT')
    expect(chartTfFor(undefined, 'm3')).toBe('M3')
    expect(chartTfFor(chartStyleOf({ tf: 'H1' }), 'M3')).toBe('H1')
  })

  it('ô người dùng gửi: gộp một phần vào kiểu đang có, null = về mặc định, giá trị sai báo lỗi tiếng Việt', () => {
    const base = chartStyleOf({ theme: 'light', up: '#2962ff' })
    const r = parseChartStyleInput({ labels: 'long_short' }, base)
    expect(r).toEqual({ ok: true, value: { ...base, labels: 'long_short' } })
    expect(parseChartStyleInput(null, base)).toEqual({ ok: true, value: CHART_STYLE_DEFAULT })
    expect(parseChartStyleInput({ wick: '' }, chartStyleOf({ wick: '#111111' }))).toMatchObject({ ok: true, value: { wick: '' } })
    expect(parseChartStyleInput({ tf: 'entry' })).toMatchObject({ ok: true, value: { tf: 'entry' } })
    for (const bad of [{ labels: 'up_down' }, { theme: 'blue' }, { up: 'xanh' }, { down: '#12' }, { wick: 'x' }, { tf: 'W1' }, 'dark', [1]]) {
      const x = parseChartStyleInput(bad)
      expect(x.ok, JSON.stringify(bad)).toBe(false)
      if (!x.ok) expect(x.error).toMatch(/[ảạắầếịọớưở]|Kiểu|Khung|Màu|Chữ|Nền/)
    }
  })

  it('lưu DB: NULL = chưa đặt; chỉ ghi khóa khác mặc định; khóa ổn định cho bộ nhớ đệm ảnh', () => {
    expect(chartStyleJson(undefined)).toBeNull()
    expect(chartStyleJson(CHART_STYLE_DEFAULT)).toBe('{}')
    const s = chartStyleOf({ theme: 'light', labels: 'long_short', tf: 'H1' })
    expect(JSON.parse(chartStyleJson(s) as string)).toEqual({ labels: 'long_short', theme: 'light', tf: 'H1' })
    expect(chartStyleOfJson(chartStyleJson(s))).toEqual(s)
    expect(chartStyleOfJson('hỏng')).toBeUndefined()
    expect(chartStyleOfJson(null)).toBeUndefined()
    expect(chartStyleKey(s)).not.toBe(chartStyleKey(CHART_STYLE_DEFAULT))
  })

  it('đồng bộ: bản cũ không gửi `chart_style` thì giữ kiểu bên kia (Telegram và Zalo); route mang kiểu của nhóm', () => {
    const style = chartStyleOf({ theme: 'light', labels: 'long_short' })
    const chat = (updated: number, cs?: unknown) => ({ id: 'c_aaaaaaaaaaaa', name: 'G', chat_id: '-1001', bot: 'b_aaaaaaaaaaaa', reply_prev: true, enabled: true, updated, ...(cs === undefined ? {} : { chart_style: cs }) })
    const bot = { id: 'b_aaaaaaaaaaaa', name: 'B', token: TOKEN, updated: 1 }
    const mine = sanitizeTgDoc({ v: 1, bots: [bot], chats: [chat(10, style)] })
    const old = sanitizeTgDoc({ v: 1, bots: [bot], chats: [chat(20)] })
    expect(mine.chats[0]?.chart_style).toEqual(style)
    expect(old.chats[0]?.chart_style).toBeUndefined()
    const merged = mergeTgDocs(old, mine, 100)
    expect(merged.chats[0]?.chart_style).toEqual(style)
    expect(tgRoutesOf(merged)[0]?.chat.chart_style).toEqual(style)
    // Bản mới hơn đặt kiểu khác thì bản đó thắng.
    expect(mergeTgDocs(sanitizeTgDoc({ v: 1, bots: [bot], chats: [chat(30, CHART_STYLE_DEFAULT)] }), mine, 100).chats[0]?.chart_style).toEqual(CHART_STYLE_DEFAULT)

    const g = (updated: number, cs?: ChartStyle) => ({ id: 'zg_aaaaaaaaaaaa', name: 'Z', chat_id: 'abcdef123456', bot: null, enabled: true, quote_prev: true, card: true, updated, ...(cs === undefined ? {} : { chart_style: cs }) })
    expect(mergeZlParts({ bots: [], groups: [g(20)] }, { bots: [], groups: [g(10, style)] }, 100)?.groups[0]?.chart_style).toEqual(style)
    // Zalo: PATCH gộp một phần; route của đường đẩy mang chartStyle.
    let p = emptyZlPart()
    const b = zlCreateBot(p, { name: 'Bot', token: ZTOKEN }, 100)
    if (!b.ok) throw new Error('bot')
    p = b.part
    const cg = zlCreateGroup(p, { name: 'Nhóm', chat_id: ZGROUP, bot: b.id, chart: true }, 101)
    if (!cg.ok) throw new Error('group')
    p = cg.part
    const u1 = zlUpdateGroup(p, cg.id, { chart_style: { theme: 'light' } }, 102)
    expect(u1).toMatchObject({ ok: true, changed: true })
    if (!u1.ok) throw new Error('u1')
    const u2 = zlUpdateGroup(u1.part, cg.id, { chart_style: { tf: 'H4' } }, 103)
    if (!u2.ok) throw new Error('u2')
    expect(u2.part.groups[0]?.chart_style).toMatchObject({ theme: 'light', tf: 'H4' })
    expect(zlUpdateGroup(u2.part, cg.id, { chart_style: { tf: 'H4' } }, 104)).toMatchObject({ ok: true, changed: false })
    expect(zlUpdateGroup(u2.part, cg.id, { chart_style: { up: 'đỏ' } }, 104)).toMatchObject({ ok: false, status: 400 })
    expect(zaloTgRoutes(zlRoutesOf(u2.part), undefined)[0]?.chartStyle).toMatchObject({ theme: 'light', tf: 'H4' })
  })
})

describe('chart-style: ảnh', () => {
  it('BUY/SELL mặc định; LONG/SHORT theo nhóm (nhãn đầu ảnh, ô Entry, đường Entry, chú thích)', () => {
    const def = positionChartSvg(SIG, BARS, {})
    expect(def).toContain('>BUY<')
    expect(def).toContain('BUY 4094.540 · R:R 1:2')
    expect(def).not.toContain('LONG')
    const ls = positionChartSvg({ ...SIG, side: 'sell', sl: 4100.38, tp1: 4089.868, tp2: 4085.196, tp3: 4082.86 }, BARS, { style: chartStyleOf({ labels: 'long_short' }) })
    expect(ls).toContain('>SHORT<')
    expect(ls).toContain('SHORT 4094.540 · R:R 1:2')
    expect(ls).not.toContain('>SELL<')
    expect(chartCaption(SIG, chartStyleOf({ labels: 'long_short' }))).toBe('LONG XAUUSD · M3 · Entry 4094.540')
    expect(chartCaption(SIG, CHART_STYLE_DEFAULT, 'H1')).toBe('BUY XAUUSD · M3 (chart H1) · Entry 4094.540')
  })

  it('nền sáng/tối, màu nến tăng/giảm/râu riêng; khung nến khác khung tín hiệu ghi trên đầu ảnh', () => {
    const dark = positionChartSvg(SIG, BARS, {})
    const light = positionChartSvg(SIG, BARS, { style: chartStyleOf({ theme: 'light' }) })
    expect(plot(dark)).toBe('#131722')
    expect(plot(light)).toBe('#ffffff')
    const custom = positionChartSvg(SIG, BARS, { style: chartStyleOf({ up: '#2962ff', down: '#ff9800', wick: '#787b86' }) })
    // Lightweight Charts vẽ thân/râu bằng màu được đặt (dạng #hex hoặc rgb()).
    expect((custom.match(/#2962ff|rgb\(41, 98, 255\)/g) ?? []).length).toBeGreaterThan(10)
    expect((custom.match(/#ff9800|rgb\(255, 152, 0\)/g) ?? []).length).toBeGreaterThan(10)
    expect(custom).toMatch(/#787b86|rgb\(120, 123, 134\)/)
    const h1 = positionChartSvg(SIG, aggregateBars(BARS, 3, 60), { chartTf: 'H1' })
    expect(h1).toContain('H1 chart · signal M3')
    expect(positionChartSvg(SIG, BARS, {})).not.toContain('chart · signal')
  })

  it('nhãn trục giá không chồng nhau (mức giá gần nhau), thứ tự giữ đúng; bước giá tròn', () => {
    const ys = [100, 104, 108, 300, 302]
    const out = spreadLabels(ys, 22, 2, 0, 400)
    const sorted = [...out].sort((a, b) => a - b)
    for (let i = 1; i < sorted.length; i++) expect((sorted[i] as number) - (sorted[i - 1] as number)).toBeGreaterThanOrEqual(24 - 1e-9)
    expect(out[0]).toBeLessThan(out[1] as number)
    expect(out[3]).toBeLessThan(out[4] as number)
    // Dồn ở mép dưới thì đẩy ngược lên, không tràn khỏi khung.
    const edge = spreadLabels([390, 392, 395], 22, 2, 0, 400)
    expect(Math.max(...edge)).toBeLessThanOrEqual(400 - 11)
    expect(niceStep(33, 10)).toBe(2.5)
    expect(niceStep(20, 10)).toBe(2)
    expect(niceStep(0.0042, 10)).toBeCloseTo(0.0005, 10)
    expect(rrText({ entry: 10, sl: 9, tp3: 11.5 })).toBe('1:1.5')
    expect(rrText({ entry: 10, sl: 10, tp3: 11 })).toBe('—')
  })

  it('mọi kiểu đều đổi được ra PNG (resvg)', async () => {
    const { svgToPng } = await import('../src/server/png')
    for (const st of [{}, { theme: 'light' }, { labels: 'long_short', theme: 'light', up: '#26a69a', down: '#ef5350', wick: '#5d606b' }]) {
      const png = await svgToPng(positionChartSvg(SIG, BARS, { style: chartStyleOf(st) }))
      expect([...png.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
    }
    const empty = await svgToPng(positionChartSvg(SIG, null, { style: chartStyleOf({ theme: 'light' }) }))
    expect(empty.byteLength).toBeGreaterThan(1000)
  })
})

/** Telegram giả nhận cả JSON (sendMessage) lẫn multipart (sendPhoto). */
function fakeTg() {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  let mid = 500
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    const m = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(u.pathname)
    if (u.origin !== 'https://api.telegram.org' || !m) throw new Error(`gọi lạ: ${u.href}`)
    const params: Record<string, unknown> = {}
    if (init?.body instanceof FormData) for (const [k, v] of init.body.entries()) params[k] = typeof v === 'string' ? v : `<file ${(v as File).name} ${(v as File).size}>`
    else Object.assign(params, JSON.parse(String(init?.body ?? '{}')))
    calls.push({ method: m[2] as string, params })
    return new Response(JSON.stringify({ ok: true, result: { message_id: ++mid, chat: { id: Number(params.chat_id) } } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { fetchFn, calls }
}

describe('chart-style: bản cài', () => {
  let app: App | null = null
  afterEach(async () => {
    if (app) await new Promise<void>((r) => app?.server.close(() => r()))
    app?.close()
    app = null
  })

  async function setup(chartWaitMs = 40) {
    const tg = fakeTg()
    const svgs: string[] = []
    app = createApp(baseCfg({ syncKey: SYNC_KEY }), { log: quiet, chartWaitMs, telegramFetch: tg.fetchFn, renderPng: async (svg) => (svgs.push(svg), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])) })
    await new Promise<void>((r) => app?.server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const bot = app.telegram.createBot({ name: 'A', token: TOKEN })
    if (!bot.ok) throw new Error('bot')
    const a = app
    const ping = async (body: Record<string, unknown>) => {
      const res = await fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ tid: '123@Broker', login: '123', server: 'Broker', ...body }) })
      return (await res.json()) as { bars_req?: { id: number; symbol: string; tf: string; n: number }[] }
    }
    const push = new TelegramPush({ db: a.store.db, log: quiet, resolver: localTgResolver(() => a.telegram), worker: () => null, fetchFn: tg.fetchFn, autoKick: false, onEntrySent: (x) => a.chart.entrySent(x) })
    return { tg, svgs, base, bot: bot.id as string, ping, push }
  }
  const J = { 'content-type': 'application/json', 'x-ocean-setup': '1' }

  it('PATCH chart_style: gộp một phần, không đổi thì changed=false, null về mặc định, sai thì 400; đi trong bản đồng bộ và route', async () => {
    const { base, bot } = await setup()
    const a = app as App
    const c = a.telegram.createChat({ name: 'VIP', chat_id: '-1001234567890', bot, chart: true, chart_style: { theme: 'light' } })
    if (!c.ok) throw new Error('chat')
    const cid = c.id as string
    const req = async (method: string, p: string, body?: unknown) => {
      const r = await fetch(`${base}${p}`, { method, headers: method === 'GET' ? {} : J, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    expect((await req('GET', '/api/tg')).json.chats[0].chart_style).toEqual({ ...CHART_STYLE_DEFAULT, theme: 'light' })
    expect((await req('PATCH', `/api/tg/chats/${cid}`, { chart_style: { labels: 'long_short', up: '#2962FF' } })).json).toMatchObject({ ok: true, changed: true })
    expect((await req('PATCH', `/api/tg/chats/${cid}`, { chart_style: { labels: 'long_short' } })).json).toMatchObject({ ok: true, changed: false })
    expect((await req('GET', '/api/tg')).json.chats[0].chart_style).toEqual({ ...CHART_STYLE_DEFAULT, theme: 'light', labels: 'long_short', up: '#2962ff' })
    const bad = await req('PATCH', `/api/tg/chats/${cid}`, { chart_style: { tf: 'W1' } })
    expect(bad.status).toBe(400)
    expect(String(bad.json.error ?? bad.json.message)).toContain('Khung nến')
    expect(a.telegram.doc().chats[0]?.chart_style).toMatchObject({ theme: 'light', labels: 'long_short' })
    expect(localTgResolver(() => a.telegram).routes()[0]?.chartStyle).toMatchObject({ theme: 'light', labels: 'long_short' })
    expect((await req('PATCH', `/api/tg/chats/${cid}`, { chart_style: null })).json).toMatchObject({ changed: true })
    expect((await req('GET', '/api/tg')).json.chats[0].chart_style).toEqual(CHART_STYLE_DEFAULT)
    // Nhóm Zalo qua trang bản cài.
    const zs = a.telegram.zalo
    const zb = zs.createBot({ name: 'Bot Zalo', token: ZTOKEN })
    const zg = zs.createGroup({ name: 'Nhóm Zalo', chat_id: ZGROUP, bot: zb.ok ? zb.id : null })
    const gid = (zg.ok ? zg.id : '') as string
    expect((await req('PATCH', `/api/zl/groups/${gid}`, { chart_style: { theme: 'light', tf: 'M15' } })).status).toBe(200)
    expect(zs.view().groups[0]?.chart_style).toEqual({ ...CHART_STYLE_DEFAULT, theme: 'light', tf: 'M15' })
    expect(a.telegram.chartStyleOf(gid)).toMatchObject({ tf: 'M15' })
    expect((await req('PATCH', `/api/zl/groups/${gid}`, { chart_style: { labels: 'x' } })).status).toBe(400)
  })

  it('hai nhóm hai kiểu: mỗi nhóm nhận ảnh theo kiểu của mình (chữ, nền, khung nến riêng); xin nến khung H1 cho nhóm chọn H1', async () => {
    const { tg, svgs, bot, ping, push } = await setup(4000)
    const a = app as App
    const c1 = a.telegram.createChat({ name: 'Mặc định', chat_id: '-1001111111111', bot, chart: true })
    const c2 = a.telegram.createChat({ name: 'Sáng', chat_id: '-1002222222222', bot, chart: true, chart_style: { labels: 'long_short', theme: 'light', tf: 'H1' } })
    if (!c1.ok || !c2.ok) throw new Error('chat')
    a.ingestFromWorker({ wid: 7, age: 0, raw: RAW })
    const sid = a.store.recentSignals(1)[0]?.id as number
    // Prefetch xin nến cả M3 (nhóm mặc định) lẫn H1 (nhóm chọn H1).
    const r1 = await ping({ acks: [] })
    const tfs = (r1.bars_req ?? []).map((x) => x.tf).sort()
    expect(tfs).toEqual(['H1', 'M3'])
    const now = Math.floor(Date.now() / 1000)
    // MT4 có H1 thật: EA gửi nến H1 (90 cây); M3 thì gửi M1 để Server gộp.
    // EA mới gửi kèm dòng @ (0.2.1: EA không có @ không bao giờ được vẽ).
    const meta = { off: 0, bnow: now, gmt: now, tick: now, sync: true }
    for (const q of r1.bars_req ?? []) await ping({ bars: q.tf === 'H1' ? { id: q.id, tf_min: 60, items: m1Bars(now, 90, 60), meta } : { id: q.id, tf_min: 1, items: m1Bars(now, 270), meta } })
    push.enqueue(sid)
    await push.tick()
    await a.chart.tick()
    await vi.waitFor(() => expect(a.chart.statusFor([sid]).filter((x) => x.state === 'sent')).toHaveLength(2))
    const photos = tg.calls.filter((c) => c.method === 'sendPhoto')
    const cap = (chat: string) => String(photos.find((p) => p.params.chat_id === chat)?.params.caption)
    expect(cap('-1001111111111')).toContain('BUY XAUUSD · M3 · Entry 4094.540')
    expect(cap('-1002222222222')).toContain('LONG XAUUSD · M3 (chart H1) · Entry 4094.540')
    expect(svgs).toHaveLength(2)
    expect(svgs.some((s) => plot(s) === '#ffffff' && s.includes('>LONG<') && s.includes('H1 chart · signal M3'))).toBe(true)
    expect(svgs.some((s) => plot(s) === '#131722' && s.includes('>BUY<'))).toBe(true)
    // Nến lưu theo khung: xem trước nhóm H1 dùng lại nến H1, không xin EA nữa.
    expect(a.chartBars.stored(sid, 'H1')?.tfMin).toBe(60)
    expect(a.chartBars.stored(sid, 'M3')?.tfMin).toBe(3)
  })

  it('xem trước theo nhóm: ?group= dùng kiểu đã lưu, ?style= (chưa lưu) đè lên; style sai 400; Worker ký HMAC gửi kèm group/style', async () => {
    const { base, svgs, bot } = await setup()
    const a = app as App
    const c = a.telegram.createChat({ name: 'VIP', chat_id: '-1001234567890', bot, chart_style: { theme: 'light' } })
    if (!c.ok) throw new Error('chat')
    const r1 = await fetch(`${base}/api/chart/preview?group=${c.id}`)
    expect(r1.status).toBe(200)
    expect(JSON.parse(r1.headers.get('x-ocean-chart') ?? '{}').style).toMatchObject({ theme: 'light', labels: 'buy_sell' })
    expect(plot(svgs.at(-1) ?? '')).toBe('#ffffff')
    const r2 = await fetch(`${base}/api/chart/preview?group=${c.id}&style=${encodeURIComponent(JSON.stringify({ labels: 'long_short' }))}`)
    expect(JSON.parse(r2.headers.get('x-ocean-chart') ?? '{}').style).toMatchObject({ theme: 'light', labels: 'long_short' })
    expect(svgs.at(-1)).toContain('>LONG<')
    expect((await fetch(`${base}/api/chart/preview?style=${encodeURIComponent('{"tf":"W1"}')}`)).status).toBe(400)
    expect((await fetch(`${base}/api/chart/preview?style=khong-phai-json`)).status).toBe(400)
    const body = JSON.stringify({ op: 'preview', group: c.id, style: { tf: 'H4' } })
    const ts = Math.floor(Date.now() / 1000)
    const good = await fetch(`${base}/api/chart/remote`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-ts': String(ts), 'x-ocean-sig': await signBody(SYNC_KEY, ts, body) }, body })
    expect(good.status).toBe(200)
    expect(JSON.parse(good.headers.get('x-ocean-chart') ?? '{}')).toMatchObject({ chart_tf: 'H4', style: { theme: 'light', tf: 'H4' } })
    // 0.2.0: Worker xin bảng terminal qua /api/chart/remote (ký HMAC); không ký thì từ chối.
    const tb = JSON.stringify({ op: 'terminals' })
    const ts2 = Math.floor(Date.now() / 1000)
    const tr = await fetch(`${base}/api/chart/remote`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-ts': String(ts2), 'x-ocean-sig': await signBody(SYNC_KEY, ts2, tb) }, body: tb })
    expect(tr.status).toBe(200)
    expect(await tr.json()).toMatchObject({ terminals: [], main: '', check: [] })
    expect((await fetch(`${base}/api/chart/remote`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-ts': String(ts2), 'x-ocean-sig': 'x' }, body: tb })).status).not.toBe(200)
    // Xem trước gửi kèm nguồn nến của nhóm (info.source).
    const r3 = await fetch(`${base}/api/chart/preview?group=${c.id}&style=${encodeURIComponent(JSON.stringify({ src: '700777', check: 'off', bars: 90 }))}`)
    expect(JSON.parse(r3.headers.get('x-ocean-chart') ?? '{}')).toMatchObject({ source: { main: '700777', check: [] }, style: { bars: 90, src: '700777', check: 'off' } })
  })
})

describe('chart-style: đồng bộ hai chiều với Worker (D1 0020)', () => {
  const SERVER = 'vps-chart-style'
  let app: App
  let now = 1_800_000_000
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  afterEach(() => app.close())

  it('sửa ở VPS → Worker có chart_style_json → sửa ở Worker (PATCH, sai thì 400) → VPS tải về; xem trước ở Worker kiểm style trước khi gọi VPS', async () => {
    const workerEnv: Env & { DB: ReturnType<typeof fakeD1> } = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY }
    const key = await deriveServerKey(SYNC_KEY, SERVER)
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(input))
      if (u.origin === 'https://api.telegram.org' || u.origin === 'https://bot-api.zaloplatforms.com') throw new Error('không gọi Telegram/Zalo trong test này')
      return handle(new Request(String(input), init), workerEnv, { waitUntil() {} }, { now: () => now })
    }) as typeof fetch
    app = createApp(baseCfg({ workerUrl: 'https://worker.test', syncKey: key, serverId: SERVER }), { clock: () => now, telegramFetch: fetchFn })
    const b = app.telegram.createBot({ name: 'Bot', token: TOKEN })
    const c = app.telegram.createChat({ name: 'Nhóm VIP', chat_id: '-1001', bot: b.ok ? b.id : null })
    const cid = (c.ok ? c.id : '') as string
    expect(app.telegram.updateChat(cid, { chart_style: { theme: 'light', labels: 'long_short' } })).toMatchObject({ ok: true, changed: true })
    await sleep(400)
    await app.telegram.syncNow()
    expect(JSON.parse((workerEnv.DB.raw.prepare('SELECT chart_style_json FROM tg_chats').get() as { chart_style_json: string }).chart_style_json)).toEqual({ labels: 'long_short', theme: 'light' })

    workerEnv.DB.raw.prepare('UPDATE servers SET owner = 1 WHERE id = ?').run(SERVER)
    const call = (p: string, init: RequestInit & { cookie?: string } = {}) => {
      const { cookie, ...rest } = init
      return handle(new Request(`https://worker.test${p}`, { ...rest, headers: { ...(rest.headers as Record<string, string>), ...(cookie ? { cookie } : {}) } }), { ...workerEnv, ADMIN_PASSWORD: 'admin-initial-pass' }, { waitUntil() {} }, { now: () => now, fetchFn })
    }
    const lr = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-initial-pass' }) })
    const cookie = (lr.headers.get('set-cookie') ?? '').split(';')[0] as string
    const send = async (method: string, p: string, body?: unknown) => {
      const r = await call(p, { method, cookie, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      return { status: r.status, json: (await r.json()) as Record<string, any> }
    }
    await send('POST', '/api/password', { current: 'admin-initial-pass', next: 'admin-real-pass-9' })
    expect((await send('GET', `/api/tg/${SERVER}`)).json.chats[0].chart_style).toEqual({ ...CHART_STYLE_DEFAULT, theme: 'light', labels: 'long_short' })
    now += 10
    expect((await send('PATCH', `/api/tg/${SERVER}/chats/${cid}`, { chart_style: { up: 'xanh' } })).status).toBe(400)
    expect((await send('PATCH', `/api/tg/${SERVER}/chats/${cid}`, { chart_style: { tf: 'M15', wick: '#787B86' } })).json).toMatchObject({ ok: true, changed: true })
    expect((await send('GET', `/api/tg/${SERVER}`)).json.chats[0].chart_style).toEqual({ ...CHART_STYLE_DEFAULT, theme: 'light', labels: 'long_short', tf: 'M15', wick: '#787b86' })
    expect((await send('POST', `/api/chart/${SERVER}/preview`, { group: cid, style: { theme: 'blue' } })).status).toBe(400)
    expect((await send('PATCH', `/api/tg/${SERVER}/chats/${cid}`, { chart_style: { bars: 77 } })).status).toBe(400)
    expect((await send('PATCH', `/api/tg/${SERVER}/chats/${cid}`, { chart_style: { bars: 90, src: '700777', check: 'off' } })).json).toMatchObject({ ok: true, changed: true })
    expect((await send('POST', `/api/chart/${SERVER}/terminals`, {})).json).toMatchObject({ ok: false })
    now += 20
    app.telegram.onPull({ tg_rev: 99 })
    await sleep(400)
    await app.telegram.syncNow()
    expect(app.telegram.doc().chats[0]?.chart_style).toEqual({ ...CHART_STYLE_DEFAULT, theme: 'light', labels: 'long_short', tf: 'M15', wick: '#787b86', bars: 90, src: '700777', check: 'off' })
  })
})

describe('chart-style: giao diện', () => {
  const pages: { close: () => void }[] = []
  afterEach(() => closePages(pages))

  it('bản cài: khối Kiểu ảnh hiện đúng giá trị, đổi ô nào lưu đúng khóa đó, "Về mặc định" gửi null, xem trước gửi group + style', async () => {
    const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'http://127.0.0.1:8090/' })
    type W = { oceanChart: { row: (g: unknown, save: (b: unknown) => void) => HTMLElement }; eval: (s: string) => void; fetch: typeof fetch; close: () => void; document: Document; Event: typeof Event }
    const w = trackPage(dom.window as unknown as W)
    pages.push(w)
    const urls: string[] = []
    w.fetch = (async (u: string) => {
      urls.push(u)
      return new Response(JSON.stringify({ message: 'thử' }), { status: 400, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    w.eval(readSource('ui/chart.js'))
    const saves: unknown[] = []
    const el = w.oceanChart.row({ id: 'c_aaaaaaaaaaaa', chart: true, chart_style: { labels: 'long_short', theme: 'light', up: '#2962ff', down: '#f23645', wick: '', tf: 'H1' } }, (b) => saves.push(b))
    w.document.body.append(el)
    const sels = [...el.querySelectorAll('select')] as HTMLSelectElement[]
    // 0.2.0: ba ô nguồn nến đứng đầu (Số nến trước Entry, Nến lấy từ, Kiểm chéo), rồi chữ, nền, khung nến.
    expect(sels.map((s) => s.value)).toEqual(['60', '', '', 'long_short', 'light', 'H1'])
    expect(el.textContent).toContain('Nền sáng · LONG/SHORT · nến H1 · 60 nến · nến theo cài đặt chung')
    const colors = [...el.querySelectorAll('input[type=color]')] as HTMLInputElement[]
    expect(colors.map((c) => c.value)).toEqual(['#2962ff', '#f23645', '#787b86'])
    expect(colors[2]?.disabled).toBe(true)
    sels[3]!.value = 'buy_sell'
    sels[3]!.dispatchEvent(new w.Event('change'))
    sels[5]!.value = 'entry'
    sels[5]!.dispatchEvent(new w.Event('change'))
    const wickSame = el.querySelector('.oc-wick input[type=checkbox]') as HTMLInputElement
    wickSame.checked = false
    wickSame.dispatchEvent(new w.Event('change'))
    sels[0]!.value = '90'
    sels[0]!.dispatchEvent(new w.Event('change'))
    sels[2]!.value = 'off'
    sels[2]!.dispatchEvent(new w.Event('change'))
    ;([...el.querySelectorAll('button')] as HTMLButtonElement[]).find((b) => b.textContent === 'Về mặc định')?.click()
    expect(saves).toEqual([{ chart_style: { labels: 'buy_sell' } }, { chart_style: { tf: 'entry' } }, { chart_style: { wick: '#787b86' } }, { chart_style: { bars: 90 } }, { chart_style: { check: 'off' } }, { chart_style: null }])
    ;([...el.querySelectorAll('button')] as HTMLButtonElement[]).find((b) => b.textContent === 'Xem trước ảnh')?.click()
    // 0.2.0: khối Kiểu ảnh tải danh sách terminal (ô "Nến lấy từ") rồi mới tới ảnh xem trước.
    expect(urls.filter((u) => u.startsWith('/api/chart/terminals')).length).toBeLessThanOrEqual(1)
    await vi.waitFor(() => expect(urls.filter((u) => u.startsWith('/api/chart/preview'))).toHaveLength(1))
    const q = new URL(urls.find((u) => u.startsWith('/api/chart/preview')) as string, 'http://x').searchParams
    expect(q.get('group')).toBe('c_aaaaaaaaaaaa')
    expect(JSON.parse(q.get('style') as string)).toMatchObject({ labels: 'buy_sell', theme: 'light', tf: 'entry', up: '#2962ff', wick: '#787b86' })
    await vi.waitFor(() => expect(el.textContent).toContain('thử'))
    expect(readSource('ui/chart.css')).toContain('.oc-style-grid')
  })

  it('Worker: khối Kiểu ảnh có đủ trường của bản cài (chữ, nền, khung nến, nến tăng/giảm/râu), PATCH chart_style, xem trước gửi group + style', () => {
    for (const s of ["'labels'", "'theme'", "'tf'", "'up'", "'down'", "'wick'", "'bars'", "'src'", "'check'", 'Số nến trước Entry', 'Tắt cho nhóm này', "gap: 'lịch sử nến có lỗ", 'cross_mismatch', 'main_missing', 'wick_same', 'chart_style: part', "'/api/chart/' + server + '/preview', { group:", 'chartStyleReset', 'Theo Entry', 'LONG / SHORT'])
      expect(CHART_JS, s).toContain(s)
    // Nằm trong String.raw của trang: không được có dấu huyền hay "${".
    expect(CHART_JS).not.toMatch(/`|\$\{/)
    expect(CHART_CSS).toContain('.chart-grid')
    expect(readSource('worker/migrations/0020_chart_style.sql')).toMatch(/ALTER TABLE tg_chats ADD COLUMN chart_style_json TEXT;[\s\S]*ALTER TABLE zl_groups ADD COLUMN chart_style_json TEXT;/)
    expect((readSource('worker/schema.sql').match(/chart_style_json TEXT/g) ?? []).length).toBe(2)
  })
})

describe('chart-style: nến phải tới đúng lúc tín hiệu (lỗi ảnh 13:00 nến dừng ở 12:40)', () => {
  const AT = Date.UTC(2026, 11, 24, 6, 0, 20) / 1000 // 13:00:20 giờ VN
  const m3 = (endT: number, n: number): Bar[] => cleanBars(Array.from({ length: n }, (_, i) => {
    const t = Math.floor(endT / 180) * 180 - (n - 1 - i) * 180
    return [t, 3640 + i * 0.1, 3640.5 + i * 0.1, 3639.5 + i * 0.1, 3640.2 + i * 0.1]
  }))

  it('barsReachSignal: nến cuối là nến tín hiệu hoặc ngay trước đó; dừng 18 phút trước là cũ', () => {
    expect(barsReachSignal(m3(AT, 90), AT, 3)).toBe(true)
    expect(barsReachSignal(m3(AT - 180, 90), AT, 3)).toBe(true)
    expect(barsReachSignal(m3(AT - 18 * 60, 90), AT, 3)).toBe(false)
    expect(barsReachSignal([], AT, 3)).toBe(false)
  })

  it('entrySlot: nến cũ thì chừa ô trống tới đúng giờ tín hiệu; nến đủ thì hộp bắt đầu ở nến chứa lúc tín hiệu', () => {
    expect(entrySlot(m3(AT, 90), AT, 180)).toEqual({ index: 89, gap: 0 })
    expect(entrySlot(m3(AT - 18 * 60, 90), AT, 180)).toEqual({ index: 95, gap: 6 })
    expect(entrySlot([], AT, 180)).toEqual({ index: 0, gap: 0 })
  })

  function service(answers: (BarsResult | null)[]) {
    const app = createApp(baseCfg(), { log: quiet })
    const svgs: string[] = []
    const calls: string[] = []
    const remembered: number[] = []
    const fake = {
      stored: () => null,
      fetchMany: async (_s: string, tf: string) => {
        calls.push(tf)
        const a = answers.shift()
        return a ? [a] : []
      },
      cached: () => null,
      remember: (_id: number, r: BarsResult) => void remembered.push(r.bars[r.bars.length - 1]?.t ?? 0),
    } as unknown as ChartBars
    const svc = new ChartService({ db: app.store.db, log: quiet, bars: fake, routes: () => [], format: () => undefined, render: async (svg) => (svgs.push(svg), new Uint8Array([1])), clock: () => AT, retryGapMs: 1 })
    app.store.db.prepare("INSERT INTO signals (raw, kind, received_at, dedupe, status) VALUES (?, 'entry', ?, 'd-' || abs(random()), 'new')").run(RAW, AT)
    const sid = (app.store.db.prepare('SELECT MAX(id) AS id FROM signals').get() as { id: number }).id
    return { app, svc, svgs, calls, remembered, sid }
  }
  // Giá quanh Entry 4094.54 của RAW. EA mới (có @, MT5 M3 thật): Server nhận lúc AT + 5 giây, tick cuối lúc AT + 3.
  const near = (endT: number, n: number): Bar[] => m3(endT, n).map((b) => ({ ...b, o: b.o + 445, h: b.h + 445, l: b.l + 445, c: b.c + 445 }))
  const res = (bars: Bar[]): BarsResult => ({ bars, tfMin: 3, srcMin: 3, srcLast: bars[bars.length - 1]?.t ?? 0, meta: { off: 0, bnow: AT + 5, gmt: AT + 5, tick: AT + 3, sync: true }, tid: 't', at: AT + 5 })

  it('EA trả nến cũ lần đầu → xin lại; lần sau đủ thì vẽ nến mới và lưu', async () => {
    const x = service([res(near(AT - 18 * 60, 90)), res(near(AT, 90))])
    try {
      const img = await x.svc.image(x.sid)
      expect(img?.candles).toBe(true)
      expect(x.calls).toEqual(['M3', 'M3'])
      expect(x.svgs[0]).toContain('Candles: MT4/MT5 broker feed · M3')
      expect(x.svgs[0]).not.toContain('EA data ends')
      expect(x.remembered).toEqual([Math.floor(AT / 180) * 180])
    } finally {
      x.app.close()
    }
  })

  it('0.1.9: vẫn cũ sau mọi lần xin lại → KHÔNG vẽ, KHÔNG gửi ảnh (ảnh 13:00 nến dừng 12:42 không bao giờ ra nữa), không lưu', async () => {
    const x = service([res(near(AT - 18 * 60, 90)), res(near(AT - 18 * 60, 90)), res(near(AT - 18 * 60, 90)), res(near(AT - 18 * 60, 90))])
    try {
      const img = await x.svc.image(x.sid)
      expect(img?.png).toBeNull()
      // Lịch sử dừng 12:42 nhưng tick cuối lúc 13:00: nến cuối không chứa tick cuối = lịch sử chưa cập nhật.
      expect(img?.skip).toBe('not_synced')
      expect(x.calls).toEqual(['M3', 'M3', 'M3', 'M3'])
      expect(x.svgs).toEqual([])
      expect(x.remembered).toEqual([])
    } finally {
      x.app.close()
    }
  })

  it('EA không trả kịp: không dùng nến nhớ đệm, không vẽ ảnh không nến', async () => {
    const x = service([null, null, null, null])
    try {
      const img = await x.svc.image(x.sid)
      expect(img?.png).toBeNull()
      expect(img?.skip).toBe('no_bars')
      expect(x.svgs).toEqual([])
    } finally {
      x.app.close()
    }
  })
})
