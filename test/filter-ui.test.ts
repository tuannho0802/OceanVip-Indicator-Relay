import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Gateway } from '../src/gateway/gateway'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { readSettings } from '../src/server/settings'
import { normTf } from '../src/shared/tfs'
import { PICK_CSS, PICK_JS } from '../worker/src/ui-pick'
import { EA_KEY, baseCfg, readSource } from './helpers'
import { closePages, trackPage } from './dom'

/**
 * 0.2.4 (filter-ui): mục Nâng cao bấm chọn (ui/pick.js). Ô chữ gốc vẫn là nơi giữ giá trị và định dạng lưu không đổi:
 * dữ liệu cũ hiện ngay trong bộ chọn, bấm chọn ghi lại đúng chữ kiểu cũ, Lưu ra settings.json như trước.
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('ui/pick.js là bản gốc của PICK_JS (Worker)', () => {
  it('hai bản giống hệt; không có dấu huyền / "${" (String.raw)', () => {
    expect(PICK_JS.replace(/\r\n/g, '\n')).toBe(readSource('ui/pick.js'))
    expect(PICK_CSS.replace(/\r\n/g, '\n')).toBe(readSource('ui/pick.css'))
    for (const t of [PICK_JS, PICK_CSS]) {
      expect(t.includes('`')).toBe(false)
      expect(t.includes('${')).toBe(false)
    }
  })
  it('normTf trong trình duyệt khớp src/shared/tfs.ts', () => {
    const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' })
    const w = dom.window as unknown as { eval: (s: string) => unknown; oceanPick: { normTf: (s: string) => string } }
    w.eval(readSource('ui/pick.js'))
    for (const x of ['m3', '3', '60', '240', '1440', 'D', '1D', 'W', '1M', 'MN', '4H', '15M', 'M60', 'H24', 'h1', ' m 5 ', 'X9', '0'])
      expect(w.oceanPick.normTf(x), x).toBe(normTf(x))
    dom.window.close()
  })
})

let dir = ''
let app: App
let base = ''
const windows: { close: () => void }[] = []

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-pick-'))
  const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
  const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: { debug() {}, info() {}, warn() {}, error() {} }, apply: async () => null })
  app = createApp(cfg, { setup: ctl })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  const g = new Gateway({ port: 0, serverUrl: base, key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 1500 }, fetch, () => Math.floor(Date.now() / 1000))
  await g.handlePing('login=900001\nserver=Exness-Real\nbal=1000\neq=1000\nver=0.12.0\nord=\npos=1,GOLD,buy,0.1,4100,4090,4120,1')
  await g.handlePing('login=900002\nserver=IC-Demo\nbal=1000\neq=1000\nver=0.12.0\nord=')
})
afterEach(async () => {
  await closePages(windows)
  app.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

type Win = { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; Event: typeof Event; KeyboardEvent: typeof KeyboardEvent }
async function open() {
  const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/#setup`, pretendToBeVisual: true })
  const w = dom.window as unknown as Win
  trackPage(w)
  w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
  w.eval(readFileSync('ui/pick.js', 'utf8'))
  w.eval(readFileSync('ui/app.js', 'utf8'))
  w.eval(readFileSync('ui/setup.js', 'utf8'))
  windows.push(w)
  const doc = dom.window.document
  const until = async (ok: () => boolean, what: string) => {
    for (let i = 0; i < 150; i++) {
      if (ok()) return
      await sleep(20)
    }
    throw new Error('không thấy: ' + what)
  }
  await until(() => !!doc.querySelector('.pk-acc-tfs .pk-rows') && doc.getElementById('advSum')?.textContent !== 'không bắt buộc', 'bộ chọn đã dựng, cài đặt đã nạp')
  const v = (id: string) => (doc.getElementById(id) as HTMLInputElement).value
  const box = (id: string) => doc.querySelector(`.pk[data-pk-for="${id}"]`) as HTMLElement
  const row = (id: string, acc: string) => box(id).querySelector(`.pk-row[data-acc="${acc}"]`) as HTMLElement
  const click = (e: Element | null) => (e as HTMLElement).click()
  const type = (inp: HTMLInputElement, text: string, key = 'Enter') => {
    inp.focus()
    inp.value = text
    inp.dispatchEvent(new w.Event('input', { bubbles: true }))
    inp.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  }
  const save = async () => {
    click(doc.getElementById('btnSave'))
    await until(() => /Đã lưu/.test(doc.getElementById('setupMsg')?.textContent ?? ''), 'đã lưu')
  }
  return { doc, w, until, v, box, row, click, type, save }
}

describe('trang Cài đặt > Nâng cao: bấm chọn thay cho gõ chữ', () => {
  it('ô chữ gốc ẩn sau bộ chọn; bấm tài khoản gợi ý, bấm khung → ô chữ đúng định dạng cũ, Lưu ra settings.json như trước', async () => {
    const p = await open()
    const raw = p.doc.getElementById('fTfsAcc') as HTMLTextAreaElement
    expect(raw.classList.contains('pk-src')).toBe(true)
    expect(p.doc.getElementById('advSum')?.textContent).toMatch(/Chưa lọc/)
    // Tài khoản đã thấy trên máy: đủ số (chỉ trang Cài đặt trên VPS mới có), kèm online.
    const sug = [...p.box('fTfsAcc').querySelectorAll('.pk-adds button[data-acc]')].map((b) => b.getAttribute('data-acc'))
    expect(sug).toEqual(['900001', '900002', '*'])
    p.click(p.box('fTfsAcc').querySelector('.pk-adds button[data-acc="900001"]'))
    expect(p.row('fTfsAcc', '900001').textContent).toMatch(/đang online · Exness-Real/)
    p.click(p.row('fTfsAcc', '900001').querySelector('button.pk-chip[data-v="M3"]'))
    p.click(p.row('fTfsAcc', '900001').querySelector('button.pk-chip[data-v="M15"]'))
    expect(raw.value).toBe('900001: M3, M15')
    // Dòng mặc định * và khung lạ gõ tay (có chuẩn hóa: 120 -> H2).
    p.click(p.box('fTfsAcc').querySelector('.pk-adds button[data-acc="*"]'))
    p.type(p.row('fTfsAcc', '*').querySelector('input.pk-in') as HTMLInputElement, '120')
    expect(raw.value).toBe('900001: M3, M15\n*: H2')
    // Gõ sai: báo lỗi, không đổi.
    p.type(p.row('fTfsAcc', '*').querySelector('input.pk-in') as HTMLInputElement, 'X9')
    expect(p.row('fTfsAcc', '*').querySelector('.pk-err')?.textContent).toMatch(/Khung "X9" không hợp lệ/)
    expect(raw.value).toBe('900001: M3, M15\n*: H2')
    // Symbol theo tài khoản: gõ "btc" chọn gợi ý đầu (mũi tên xuống + Enter), thêm XAUUSD bằng nút gợi ý.
    p.click(p.box('fSyms').querySelector('.pk-adds button[data-acc="900002"]'))
    const inp = p.row('fSyms', '900002').querySelector('input.pk-in') as HTMLInputElement
    inp.focus()
    inp.value = 'btc'
    inp.dispatchEvent(new p.w.Event('input', { bubbles: true }))
    const opts = [...p.row('fSyms', '900002').querySelectorAll('[role="option"] b')].map((x) => x.textContent)
    expect(opts[0]).toBe('BTCUSD')
    inp.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    inp.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    p.click(p.row('fSyms', '900002').querySelector('button.pk-sug[data-v="XAUUSD"]'))
    expect(p.v('fSyms')).toBe('900002: BTCUSD, XAUUSD')
    // Khung chung: bấm M5 rồi Tất cả → ô trống (= mọi khung, như cũ).
    p.click(p.box('fTfs').querySelector('button.pk-chip[data-v="M5"]'))
    expect(p.v('fTfs')).toBe('M5')
    // Đổi tên symbol: thêm cặp XAUUSD → GOLD (gợi ý tên ở sàn lấy từ lệnh đang mở của EA).
    p.click(p.box('fMap').querySelector('button.pk-new'))
    const [from, to] = [...p.box('fMap').querySelectorAll('input.pk-in')] as HTMLInputElement[]
    p.type(from!, 'oanda:xauusd')
    to!.focus()
    to!.dispatchEvent(new p.w.Event('focus'))
    expect([...p.box('fMap').querySelectorAll('[role="option"] b')].map((x) => x.textContent)).toContain('GOLD')
    p.type(to!, 'GOLD')
    expect(p.v('fMap')).toBe('XAUUSD=GOLD')
    // Lọc trùng: chip 30 phút.
    p.click(p.doc.querySelector('.pk[data-pk-for="fDdMin"] button.pk-chip[data-v="30"]'))
    expect(p.v('fDdMin')).toBe('30')
    await p.save()
    const s = readSettings(path.join(dir, 'settings.json'))
    expect(s.tfFilter).toEqual({ '900001': ['M3', 'M15'], '*': ['H2'] })
    expect(s.symbolFilter).toEqual({ '900002': ['BTCUSD', 'XAUUSD'] })
    expect(s.tfs).toEqual(['M5'])
    expect(s.symbolMap).toEqual({ XAUUSD: 'GOLD' })
    expect(p.doc.getElementById('advSum')?.textContent).toMatch(/Đang lọc: khung chung M5 · khung theo 2 tài khoản · symbol theo 1 tài khoản · đổi tên 1 symbol/)
    // Sau khi lưu bộ chọn hiện lại đúng giá trị đã chuẩn hóa.
    await p.until(() => !!p.row('fTfsAcc', '900001')?.querySelector('button.pk-chip.on[data-v="M15"]'), 'thẻ 900001 sau khi lưu')
    // Tất cả khung ở ô chung = ô trống, Xóa thẻ = bỏ dòng.
    p.click(p.box('fTfs').querySelector('button.pk-chip[data-v="ALL"]'))
    expect(p.v('fTfs')).toBe('')
    p.click(p.row('fTfsAcc', '900001').querySelector('button.pk-del'))
    expect(p.v('fTfsAcc')).toBe('*: H2')
  })

  it('giá trị cũ (gõ tay) nạp vào bộ chọn; "Gõ dạng chữ" vẫn sửa được và bộ chọn đọc lại; dòng hỏng được giữ nguyên', async () => {
    const p = await open()
    const raw = p.doc.getElementById('fSyms') as HTMLTextAreaElement
    p.click(p.box('fSyms').querySelector('button.pk-rawbtn'))
    expect(raw.classList.contains('pk-src-show')).toBe(true)
    raw.value = '900001: xauusd, usdjpy\n*: ALL\nrác'
    raw.dispatchEvent(new p.w.Event('input', { bubbles: true }))
    expect([...p.row('fSyms', '900001').querySelectorAll('.pk-tag')].map((t) => t.getAttribute('data-v'))).toEqual(['XAUUSD', 'USDJPY'])
    expect(p.row('fSyms', '*').querySelector('button.pk-chip.on')?.getAttribute('data-v')).toBe('ALL')
    expect(p.box('fSyms').querySelector('.pk-warn')?.textContent).toMatch(/1 dòng chưa đọc được.*rác/)
    // Bỏ USDJPY bằng nút ×: dòng hỏng vẫn còn ở cuối (người dùng tự sửa/xóa), không mất dữ liệu.
    p.click(p.row('fSyms', '900001').querySelector('.pk-tag[data-v="USDJPY"] button.pk-x'))
    expect(raw.value).toBe('900001: XAUUSD\n*: ALL\nrác')
    // Lưu với dòng hỏng: máy chủ báo lỗi như trước.
    p.click(p.doc.getElementById('btnSave'))
    await p.until(() => /phải có dạng/.test(p.doc.getElementById('setupMsg')?.textContent ?? ''), 'lỗi dòng hỏng')
  })

  it('mục 2: tài khoản bấm chọn từ terminal đã thấy; Mọi tài khoản = ô trống', async () => {
    const p = await open()
    await p.until(() => !!p.box('fAccounts')?.querySelector('button.pk-sug[data-v="900002"]'), 'gợi ý tài khoản')
    p.click(p.box('fAccounts').querySelector('button.pk-sug[data-v="900002"]'))
    expect(p.v('fAccounts')).toBe('900002')
    p.type(p.box('fAccounts').querySelector('input.pk-in') as HTMLInputElement, '12ab')
    expect(p.box('fAccounts').querySelector('.pk-err')?.textContent).toMatch(/không phải số tài khoản/)
    p.type(p.box('fAccounts').querySelector('input.pk-in') as HTMLInputElement, '900009', ',')
    expect(p.v('fAccounts')).toBe('900002, 900009')
    p.click(p.box('fAccounts').querySelector('button.pk-chip[data-v="ALL"]'))
    expect(p.v('fAccounts')).toBe('')
  })

  it('/api/setup kèm tài khoản đã thấy (đủ số) chỉ cho người trên VPS; /api/state vẫn che số', async () => {
    const r = (await (await fetch(`${base}/api/setup`)).json()) as { knownAccounts: { login: string; online: boolean }[] }
    expect(r.knownAccounts.map((a) => a.login)).toEqual(['900001', '900002'])
    expect(r.knownAccounts.every((a) => a.online)).toBe(true)
    const st = (await (await fetch(`${base}/api/state`)).json()) as { terminals: { login: string }[] }
    expect(st.terminals.map((t) => t.login)).toEqual(['•••001', '•••002'])
  })
})
