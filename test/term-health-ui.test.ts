import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { nullLogger } from '../src/server/log'
import { SetupController } from '../src/server/setup'
import { EA_KEY, baseCfg } from './helpers'
import { closePages, trackPage } from './dom'

/** terminal-health (0.2.4): giao diện bản cài: mục Tình trạng terminal ở trang Cài đặt, ô x/y cạnh tiêu đề, dòng trạng thái trên thẻ. */
const NOW = 1_800_000_000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('bản cài: mục Tình trạng terminal', () => {
  let app: App | null = null
  const pages: { close: () => void }[] = []
  afterEach(async () => {
    await closePages(pages)
    app?.close()
    app = null
  })
  let t = NOW
  const start = async () => {
    t = NOW
    const cfg = baseCfg()
    const setup = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY }, log: nullLogger, apply: async () => null })
    app = createApp(cfg, { setup, clock: () => t })
    await new Promise<void>((r) => app?.server.listen(0, '127.0.0.1', r))
    return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  }
  const ping = (base: string, login: string, extra: Record<string, unknown> = {}) =>
    fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ tid: `${login}@B`, login, server: 'B', ea_ver: '0.12.0', acks: [], bars_cap: true, ea_caps: ['bars', 'mt5'], ...extra }) })
  const open = (base: string, hash: string) => {
    const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/${hash}`, pretendToBeVisual: true })
    const win = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean }
    trackPage(win)
    win.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
    win.confirm = () => true
    for (const f of ['app.js', 'setup.js', 'terms.js']) win.eval(readFileSync(`ui/${f}`, 'utf8'))
    pages.push(win)
    return dom.window.document
  }
  const until = async (doc: Document, cond: () => boolean, what: string) => {
    for (let i = 0; i < 200; i++) {
      if (cond()) return
      await sleep(20)
    }
    throw new Error(`Chờ quá lâu: ${what}\n${(doc.body.textContent ?? '').slice(0, 600)}`)
  }

  it('trang Cài đặt: ô tổng 3/4, Gateway, thẻ có lỗi rõ ràng; nút Xóa khóa khi đang nối, bấm Xóa terminal đã mất thì biến mất; lưu số ngày tự gỡ', async () => {
    const base = await start()
    for (const l of ['900001', '900002', '900003', '900004']) await ping(base, l)
    t += 300
    await fetch(`${base}/api/gw/config`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ port: 47860, error: '' }) })
    await ping(base, '900001', { algo: false, conn: true })
    await ping(base, '900002')
    await ping(base, '900003')
    const doc = open(base, '#setup')
    await until(doc, () => doc.querySelectorAll('#tmBody .tm-card').length === 4, '4 thẻ terminal')
    expect((doc.getElementById('secTerms') as HTMLElement).hidden).toBe(false)
    expect([...doc.querySelectorAll('.setup-nav a')].map((a) => a.textContent).slice(0, 2)).toEqual(['Trạng thái', 'Terminal'])
    expect(doc.querySelector('.tm-sum')?.textContent).toBe('3/4đang kết nối1có lỗi0cần xem1mất kết nối')
    expect(doc.querySelector('.tm-gw')?.textContent).toContain('Gateway đang chạy ở cổng 47860')
    const card = (tid: string) => doc.querySelector(`.tm-card[data-tid="${tid}"]`) as HTMLElement
    expect(card('900001@B').className).toContain('bad')
    expect(card('900001@B').textContent).toContain('Có lỗi: Algo Trading đang tắt')
    expect(card('900001@B').textContent).toContain('Cách sửa: Bấm nút Algo Trading')
    expect(card('900004@B').textContent).toContain('Mất kết nối 5 phút')
    expect(card('900004@B').textContent).toContain('lỗi nằm ở chính terminal này')
    const liveBtn = card('900002@B').querySelector('button') as HTMLButtonElement
    expect(liveBtn.disabled).toBe(true)
    expect(card('900002@B').textContent).toContain('Đang kết nối: chỉ xóa được terminal đã mất kết nối.')
    ;(card('900004@B').querySelector('button') as HTMLButtonElement).click()
    await until(doc, () => doc.querySelectorAll('#tmBody .tm-card').length === 3, 'còn 3 thẻ')
    expect(doc.getElementById('tmMsg')?.textContent).toContain('Đã xóa terminal #900004')
    expect(doc.querySelector('.tm-sum')?.textContent).toContain('3/3')
    expect(doc.getElementById('tmBody')?.textContent).toContain('Đã xóa gần đây')
    ;(doc.getElementById('tmForget') as HTMLInputElement).value = '30'
    ;(doc.getElementById('tmSave') as HTMLButtonElement).click()
    await until(doc, () => (doc.getElementById('tmMsg')?.textContent ?? '').includes('30 ngày'), 'lưu 30 ngày')
    expect(app?.terms.forgetDays).toBe(30)
  })

  it('trang chính: ô "3/4 đang nối" cạnh tiêu đề Terminal MT5 và dòng trạng thái màu trên từng thẻ', async () => {
    const base = await start()
    for (const l of ['900001', '900002']) await ping(base, l)
    t += 120
    await fetch(`${base}/api/gw/config`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ port: 47860, error: '' }) })
    await ping(base, '900001')
    const doc = open(base, '')
    await until(doc, () => !(doc.getElementById('termPill') as HTMLElement).hidden, 'ô đếm terminal')
    expect(doc.getElementById('termPill')?.textContent).toBe('1/2 đang nối')
    expect(doc.getElementById('termPill')?.className).toContain('warn')
    const hl = [...doc.querySelectorAll('#terms .term-hl')].map((x) => [x.className, x.textContent])
    expect(hl).toEqual([['term-hl ok', 'Đang chạy tốt'], ['term-hl off', 'Mất kết nối 2 phút']])
  })
})
