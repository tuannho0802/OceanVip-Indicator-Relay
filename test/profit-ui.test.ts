import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { EA_KEY, baseCfg } from './helpers'
import { TOKEN, fakeTelegram, me } from './tg-fake'
import { closePages, trackPage } from './dom'

/** Trang Cài đặt → "Ảnh tổng kết lợi nhuận": chọn tài khoản mốc + nhóm, đổi ngưỡng, Lưu, Xem trước (không gửi). */

let dir = ''
let app: App
let base = ''
const windows: { close: () => void }[] = []
const tg = fakeTelegram(() => me)

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-pfui-'))
  const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
  const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: { debug() {}, info() {}, warn() {}, error() {} }, apply: async () => ({ ok: true, error: '' }) })
  app = createApp(cfg, { setup: ctl, telegramFetch: tg.fetchFn, renderPng: async () => new Uint8Array([137, 80, 78, 71]) })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
})
afterEach(async () => {
  await closePages(windows)
  app.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe('trang Cài đặt: Ảnh tổng kết lợi nhuận', () => {
  it('chọn tài khoản mốc + nhóm, ngưỡng số tiền, lưu; Xem trước hiện ảnh mà không gửi Telegram', async () => {
    const b = app.telegram.createBot({ name: 'Bot', token: TOKEN })
    const c = app.telegram.createChat({ name: 'Nhóm VIP', chat_id: '-1001', bot: b.ok ? b.id : null })
    app.store.upsertTerminal({ tid: 't1', now: 1, login: '5550001', server: 'Exness-MT5', balance: 2000, currency: 'USC' })
    const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/#setup`, pretendToBeVisual: true })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event; URL: { createObjectURL?: unknown } }
    trackPage(w)
    windows.push(w)
    w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
    w.confirm = () => true
    // Không giả URL.createObjectURL nữa: ảnh xem trước phải là data: URL (CSP của trang chặn blob:, bản 0.1.5 hiện ảnh vỡ).
    w.URL.createObjectURL = () => {
      throw new Error('không được dùng blob: URL (CSP img-src chặn)')
    }
    for (const f of ['app.js', 'setup.js', 'telegram.js', 'profit.js']) w.eval(readFileSync(`ui/${f}`, 'utf8'))
    const doc = dom.window.document
    const until = async (cond: () => boolean) => {
      for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 20))
      expect(cond()).toBe(true)
    }
    await until(() => doc.getElementById('pfLogin') !== null)
    expect(doc.getElementById('pfCard')?.textContent).toContain('5550001')
    // Mỗi nhóm một dòng: nhận ảnh + thống kê theo symbol của nhóm (mặc định XAUUSD) hay mọi symbol + chỉ lệnh Indicator.
    const row = doc.querySelector('#pfChats [data-group]') as HTMLElement
    expect(row.textContent).toContain('Theo symbol của nhóm (XAUUSD)')
    expect((row.querySelector('[data-k="ea"]') as HTMLInputElement).checked).toBe(true)
    ;(doc.getElementById('pfLogin') as HTMLSelectElement).value = '5550001'
    ;(row.querySelector('[data-k="on"]') as HTMLInputElement).checked = true
    ;(row.querySelector('[data-k="mode"]') as HTMLSelectElement).value = 'all'
    ;(row.querySelector('[data-k="ea"]') as HTMLInputElement).checked = false
    ;(doc.getElementById('pfGoalMode') as HTMLSelectElement).value = 'amount'
    ;(doc.getElementById('pfGoalAmt') as HTMLInputElement).value = '500'
    ;(doc.getElementById('pfWindow') as HTMLInputElement).value = '8'
    ;([...doc.querySelectorAll('#pfCard button')].find((x) => x.textContent === 'Lưu') as HTMLButtonElement).click()
    await until(() => (doc.getElementById('pfMsg')?.textContent ?? '') === 'Đã lưu.')
    const cid = c.ok ? String(c.id) : ''
    expect(app.profit.cfg()).toMatchObject({ login: '5550001', chats: [cid], goal_mode: 'amount', goal_amount: 500, window_h: 8, groups: { [cid]: { mode: 'all', ea_only: false } } })
    ;([...doc.querySelectorAll('#pfCard button')].find((x) => x.textContent === 'Xem trước ảnh') as HTMLButtonElement).click()
    await until(() => (doc.getElementById('pfMsg')?.textContent ?? '').includes('số liệu mẫu'))
    const img = doc.getElementById('pfPreview') as HTMLImageElement
    expect(img.hidden).toBe(false)
    expect(img.src.startsWith('data:image/png;base64,')).toBe(true)
    // CSP thật của trang cho phép ảnh data: (không cho blob:), nên ảnh xem trước hiện được.
    const csp = (await fetch(`${base}/`)).headers.get('content-security-policy') ?? ''
    expect(csp).toMatch(/img-src[^;]*\bdata:/)
    expect(csp).not.toMatch(/img-src[^;]*blob:/)
    expect(tg.calls.filter((x) => x.method !== 'getMe')).toHaveLength(0)
  })
})
