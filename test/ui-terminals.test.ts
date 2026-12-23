import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Gateway } from '../src/gateway/gateway'
import { type App, createApp } from '../src/server/app'
import { EA_KEY, baseCfg } from './helpers'
import { closePages, trackPage } from './dom'

// Cột "Terminal MT5": thứ tự thẻ cố định khi EA ping/rớt/nối lại, lệnh mặc định thu gọn và nhớ trạng thái mở/gọn.
let app: App
let base = ''
let now = 7_000_000
type W = { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; localStorage: Storage }
const windows: W[] = []

beforeEach(async () => {
    now = 7_000_000
    app = createApp(baseCfg(), { clock: () => now })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
})
afterEach(async () => {
    await closePages(windows)
    app.close()
})

const gw = () => new Gateway({ port: 0, serverUrl: base, key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 1500 }, fetch, () => now)
const ping = (g: Gateway, login: string, extra = '') => g.handlePing(`login=${login}\nserver=Demo\nbal=1000\neq=1000\nver=0.4.0\nord=${extra}`)
const POS = 'pos=555001,XAUUSD,buy,0.10,4100,4092,4116,12.5;555002,EURUSD,sell,0.05,1.1,1.2,1.0,-2.25'
type Term = { key: string; tid: string; online: boolean }
const state = async () => (await (await fetch(`${base}/api/state`)).json()) as { terminals: Term[] }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function render(store?: Record<string, string>): Promise<{ doc: Document; w: W }> {
    const dom = new JSDOM(readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/, ''), { runScripts: 'outside-only', url: `${base}/` })
    const w = dom.window as unknown as W
    trackPage(w)
    for (const [k, v] of Object.entries(store ?? {})) w.localStorage.setItem(k, v)
    w.fetch = ((u: string, o?: RequestInit) => fetch(`${base}${u}`, o)) as typeof fetch
    w.eval(readFileSync('ui/app.js', 'utf8'))
    await sleep(400)
    windows.push(w)
    return { doc: dom.window.document, w }
}
const repoll = async (w: W) => {
    await w.eval('poll()')
    await sleep(50)
}
const order = (doc: Document) => [...doc.querySelectorAll('#terms .card.term b')].map((b) => b.textContent)

describe('Terminal MT5: thứ tự cố định', () => {
    it('/api/state giữ thứ tự kết nối lần đầu dù terminal khác vừa ping hoặc rớt rồi nối lại; key ổn định', async () => {
        const g = gw()
        await ping(g, '900001')
        now += 1
        await ping(g, '900002')
        now += 1
        await ping(g, '900003')
        const first = await state()
        expect(first.terminals.map((t) => t.tid)).toEqual(['•••001@Demo', '•••002@Demo', '•••003@Demo'])
        expect(new Set(first.terminals.map((t) => t.key)).size).toBe(3)

        // 900001 rớt (không ping 60s) trong lúc 900003 vẫn ping; sau đó 900001 nối lại.
        now += 60
        await ping(g, '900003')
        let s = await state()
        expect(s.terminals.map((t) => t.tid)).toEqual(['•••001@Demo', '•••002@Demo', '•••003@Demo'])
        expect(s.terminals[0]?.online).toBe(false)
        now += 1
        await ping(g, '900001')
        s = await state()
        expect(s.terminals.map((t) => t.tid)).toEqual(['•••001@Demo', '•••002@Demo', '•••003@Demo'])
        expect(s.terminals.map((t) => t.key)).toEqual(first.terminals.map((t) => t.key))
    })

    it('giao diện: thẻ giữ chỗ, thẻ không đổi dữ liệu không bị dựng lại, terminal mất kết nối vẫn ở chỗ cũ', async () => {
        const g = gw()
        await ping(g, '900001')
        now += 1
        await ping(g, '900002')
        const { doc, w } = await render()
        expect(order(doc)).toEqual(['#•••001', '#•••002'])
        const card1 = doc.querySelector('#terms .card.term')

        now += 1
        await ping(g, '900002') // chỉ 900002 ping: trước đây sẽ nhảy lên đầu
        await repoll(w)
        expect(order(doc)).toEqual(['#•••001', '#•••002'])
        expect(doc.querySelector('#terms .card.term')).toBe(card1) // cùng phần tử DOM, không dựng lại

        now += 60
        await ping(g, '900002')
        await repoll(w)
        expect(order(doc)).toEqual(['#•••001', '#•••002'])
        expect(doc.querySelector('#terms .card.term')?.classList.contains('off')).toBe(true)
        expect(doc.querySelectorAll('#terms .card.term')).toHaveLength(2)
    })
})

describe('Terminal MT5: lệnh mặc định thu gọn', () => {
    it('bảng lệnh đang mở và lệnh chờ gọn lại, tóm tắt số lệnh/lot/P/L', async () => {
        await ping(gw(), '900001', `701,XAUUSD,buylimit,0.01,4100,4092,4106.4,240\n${POS}`)
        const { doc } = await render()
        const pos = doc.querySelector<HTMLDetailsElement>('details.fold[data-part=pos]')
        const ord = doc.querySelector<HTMLDetailsElement>('details.fold[data-part=ord]')
        expect(pos?.open).toBe(false)
        expect(ord?.open).toBe(false)
        const sum = pos?.querySelector('summary')?.textContent ?? ''
        expect(sum).toContain('Lệnh đang mở (2)')
        expect(sum).toContain('Buy 1 / Sell 1')
        expect(sum).toContain('0.15 lot')
        expect(sum).toContain('+10.25')
        expect(ord?.querySelector('summary')?.textContent).toContain('Lệnh chờ (1)')
        expect(pos?.querySelector('table')?.textContent).toContain('555001') // dữ liệu vẫn có, chỉ ẩn
    })

    it('mở một thẻ thì giữ mở qua các lần làm mới (kể cả khi dữ liệu đổi) và nhớ trong localStorage', async () => {
        const g = gw()
        await ping(g, '900001', '\n' + POS)
        await ping(g, '900002', '\n' + POS)
        const { doc, w } = await render()
        const pos = () => [...doc.querySelectorAll<HTMLDetailsElement>('details.fold[data-part=pos]')]
        pos()[1]!.open = true
        await sleep(20) // sự kiện toggle
        now += 1
        await ping(g, '900002', '\n' + POS.replace('12.5', '30')) // P/L đổi -> thẻ dựng lại
        await repoll(w)
        expect(pos().map((d) => d.open)).toEqual([false, true])
        expect(pos()[1]!.querySelector('summary')?.textContent).toContain('+27.75')
        const saved = w.localStorage.getItem('ocean.termui.v1') ?? ''
        expect(JSON.parse(saved)).toEqual({ [(await state()).terminals[1]!.key]: { pos: 1 } })

        // Mở lại trang: vẫn nhớ.
        const again = await render({ 'ocean.termui.v1': saved })
        expect([...again.doc.querySelectorAll<HTMLDetailsElement>('details.fold[data-part=pos]')].map((d) => d.open)).toEqual([false, true])
    })
})
