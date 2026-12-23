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

describe('trang Cài đặt: mục Telegram', () => {
  it('lưu bot, thêm nhóm (tự chọn bot duy nhất), Kiểm tra báo thiếu quyền gửi tin; token không hiện trên trang', async () => {
    const { doc, w, until } = await open('#setup')
    await until(() => (doc.getElementById('tgBots')?.textContent ?? '').includes('Chưa có bot'), 'danh sách bot trống')
    ;(doc.getElementById('tgBotName') as HTMLInputElement).value = 'Bot VIP'
    ;(doc.getElementById('tgBotToken') as HTMLInputElement).value = TOKEN
    doc.getElementById('tgBotForm')?.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
    await until(() => doc.querySelector('[data-bot]') !== null, 'bot hiện ra')
    expect((doc.getElementById('tgBotToken') as HTMLInputElement).value).toBe('')
    expect(doc.getElementById('tgBots')?.textContent).toContain('7123456789:…Ab3x')
    expect((doc.getElementById('tgChatBot') as HTMLSelectElement).value).not.toBe('')
    ;(doc.getElementById('tgChatName') as HTMLInputElement).value = 'Nhóm VIP'
    ;(doc.getElementById('tgChatId') as HTMLInputElement).value = '-1001234567890'
    doc.getElementById('tgChatForm')?.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
    await until(() => doc.querySelector('[data-chat]') !== null, 'nhóm hiện ra')
    const btn = [...doc.querySelectorAll('[data-chat] button')].find((b) => b.textContent === 'Kiểm tra') as HTMLButtonElement
    btn.click()
    await until(() => (doc.querySelector('[data-chat]')?.textContent ?? '').includes('Chưa đạt'), 'kết quả kiểm tra')
    expect(doc.querySelector('[data-chat]')?.textContent).toContain('tắt quyền gửi tin')
    expect(doc.documentElement.outerHTML).not.toContain(TOKEN.split(':')[1])
    expect(doc.getElementById('tgSync')?.textContent).toContain('Chưa kết nối Worker')
  })

  it('trùng chat ID: hiện lỗi dễ hiểu', async () => {
    const { doc, w, until } = await open('#setup')
    await until(() => doc.getElementById('tgChats')?.textContent !== '', 'tải xong')
    for (let i = 0; i < 2; i++) {
      ;(doc.getElementById('tgChatName') as HTMLInputElement).value = `N${i}`
      ;(doc.getElementById('tgChatId') as HTMLInputElement).value = '-1001'
      doc.getElementById('tgChatForm')?.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
      await sleep(300)
    }
    expect(doc.getElementById('tgMsg')?.textContent).toContain('Mỗi nhóm chỉ gắn một bot')
    expect(doc.querySelectorAll('[data-chat]')).toHaveLength(1)
  })

  it('xem từ xa (qua tunnel): không tải được mục Telegram', async () => {
    const r = await fetch(`${base}/api/tg`, { headers: { 'cf-connecting-ip': '1.2.3.4' } })
    expect(r.status).toBe(403)
    const { doc } = await open('#setup', { 'cf-connecting-ip': '1.2.3.4' })
    await sleep(500)
    expect(doc.getElementById('setupView')?.hidden).toBe(true)
    expect(doc.querySelector('[data-bot]')).toBeNull()
  })
})
