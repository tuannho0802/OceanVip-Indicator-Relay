import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { readSettings } from '../src/server/settings'
import { EA_KEY, SYNC_KEY, baseCfg } from './helpers'
import { closePages, trackPage } from './dom'

let dir = ''
let app: App
let base = ''
const windows: { close: () => void }[] = []
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-uitf-'))
  const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json'), webhookKey: '' }) // chưa có Worker lẫn webhook trực tiếp = vừa cài xong
  const ctl = new SetupController({
    cfg,
    env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    apply: async () => ({ ok: true, error: '' }),
    remoteSymbols: () => ({ '900009': ['GOLD'] }),
    remoteTfs: () => ({ '900009': ['M3'] }),
  })
  app = createApp(cfg, { setup: ctl })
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
  const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean }
  trackPage(w)
  w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, { ...o, headers: { ...(o.headers as Record<string, string>), ...extraHeaders } })) as typeof fetch
  w.eval(readFileSync('ui/app.js', 'utf8'))
  w.eval(readFileSync('ui/setup.js', 'utf8'))
  await sleep(500)
  windows.push(w)
  return dom.window.document
}

/** 0.2.3: ô "Chỉ nhận tín hiệu ở các khung (theo từng tài khoản)" và ô khung chung trên trang Cài đặt của bản cài. */
describe('trang Cài đặt: ô lọc khung theo tài khoản', () => {
  it('mặc định trống (mọi khung); nhập nhiều dòng rồi Lưu → lưu xuống tệp, ô hiện lại bản chuẩn hóa, mục Nâng cao mở; hiện tài khoản Worker đang đặt', async () => {
    const doc = await open('#setup')
    const box = doc.getElementById('fTfsAcc') as HTMLTextAreaElement
    expect(box.value).toBe('')
    expect(box.placeholder).toMatch(/ALL/)
    expect((doc.getElementById('fTfs') as HTMLInputElement).value).toBe('')
    expect((doc.getElementById('fTfs') as HTMLInputElement).placeholder).toMatch(/ALL/)
    expect(doc.getElementById('tfsRemote')?.textContent).toContain('900009: M3')
    expect((doc.getElementById('adv') as HTMLDetailsElement).open).toBe(false)
    box.value = '900001: 3\n900002: ALL\n*: m3, M15'
    ;(doc.getElementById('btnSave') as HTMLButtonElement).click()
    await sleep(500)
    expect(doc.getElementById('setupMsg')?.textContent).toContain('Đã lưu')
    expect(readSettings(path.join(dir, 'settings.json')).tfFilter).toEqual({ '900001': ['M3'], '900002': [], '*': ['M3', 'M15'] })
    expect((doc.getElementById('fTfsAcc') as HTMLTextAreaElement).value).toBe('900001: M3\n900002: ALL\n*: M3,M15')
    expect((doc.getElementById('adv') as HTMLDetailsElement).open).toBe(true)
    // Xóa trống rồi Lưu = bỏ cài đặt (mọi tài khoản nhận mọi khung).
    ;(doc.getElementById('fTfsAcc') as HTMLTextAreaElement).value = ''
    ;(doc.getElementById('btnSave') as HTMLButtonElement).click()
    await sleep(500)
    expect(readSettings(path.join(dir, 'settings.json')).tfFilter).toBeUndefined()
  })

  it('nhập sai: hiện lỗi tiếng Việt, không lưu', async () => {
    const doc = await open('#setup')
    ;(doc.getElementById('fTfsAcc') as HTMLTextAreaElement).value = '900001: X9'
    ;(doc.getElementById('btnSave') as HTMLButtonElement).click()
    await sleep(400)
    expect(doc.getElementById('setupMsg')?.textContent).toMatch(/Khung "X9" không hợp lệ/)
    expect(readSettings(path.join(dir, 'settings.json')).tfFilter).toBeUndefined()
  })
})
