import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { MSG_PRESETS } from '../src/shared/msg-presets'
import { parseAlert } from '../src/shared/parse'
import { SAMPLE_ALERTS, TG_KINDS, TG_PLACEHOLDERS, type TgKind, cleanTemplate, defaultTemplate, htmlRuns, previewTemplate, renderTemplate, templateVars, tgFormatMeta } from '../src/shared/tg-format'
import { appPage } from '../worker/src/ui'
import { BLOCKS_CSS, BLOCKS_JS } from '../worker/src/ui-blocks'
import { type Env, handle } from '../worker/src/handler'
import { EA_KEY, SYNC_KEY, baseCfg, fakeD1 } from './helpers'
import { TOKEN, fail, fakeTelegram, me, ok } from './tg-fake'
import { closePages, trackPage } from './dom'

/** Trình soạn tin dạng khối (Beta, 0.2.2): ui/blocks.js + 10 mẫu có sẵn (src/shared/msg-presets.ts). */

type Block = { t: string; [k: string]: unknown }
type OB = {
  parse: (t: string) => Block[]
  compile: (b: Block[]) => string
  runsKey: (h: string) => string
  runsOf: (h: string) => { text: string; st: string[] }[]
  renderLocal: (t: string, vars: Record<string, string>, known: Record<string, boolean>) => string
  editor: (ta: HTMLTextAreaElement, o: Record<string, unknown>) => HTMLElement & { oceanBlocks: { get: () => string; set: (t: string) => void; blocks: () => Block[] } }
  gallery: (o: Record<string, unknown>) => HTMLElement
  tabs: (box: HTMLElement, o: Record<string, unknown>) => HTMLElement & { oceanActive: () => string }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const windows: { close: () => void }[] = []

function loadOB() {
  const dom = new JSDOM('<!doctype html><body><form id="f"></form></body>', { runScripts: 'outside-only', pretendToBeVisual: true })
  const w = dom.window as unknown as { eval: (s: string) => unknown; oceanBlocks: OB; document: Document; Event: typeof Event; KeyboardEvent: typeof KeyboardEvent; close: () => void }
  w.eval(readFileSync('ui/blocks.js', 'utf8'))
  windows.push(w)
  return w
}
const KNOWN: Record<string, boolean> = Object.fromEntries([...TG_PLACEHOLDERS.map((p) => [p.key, true]), ['timeframe', true]])
const allPresetTemplates = () => MSG_PRESETS.flatMap((p) => (['vi', 'en'] as const).flatMap((l) => TG_KINDS.map((k) => ({ id: p.id, lang: l, kind: k, tpl: p.tpl[l][k] }))))

afterEach(async () => {
  await closePages(windows)
  windows.length = 0
})

describe('ui/blocks.js: tệp chung của bản cài và Worker', () => {
  it('Worker chép y nguyên ui/blocks.js và ui/blocks.css, nhúng vào trang quản lý', async () => {
    expect(BLOCKS_JS.replace(/\r\n/g, '\n')).toBe(readFileSync('ui/blocks.js', 'utf8').replace(/\r\n/g, '\n'))
    expect(BLOCKS_CSS.replace(/\r\n/g, '\n')).toBe(readFileSync('ui/blocks.css', 'utf8').replace(/\r\n/g, '\n'))
    const page = await appPage().text()
    expect(page).toContain('window.oceanBlocks')
    expect(page).toContain('.ob-blk{')
    // Nạp trước CLIENT_JS (tab Telegram/Zalo dùng window.oceanBlocks khi vẽ).
    expect(page.indexOf('window.oceanBlocks = {')).toBeLessThan(page.indexOf('function tgTplEditor'))
  })
  it('mã ES5 nhúng được vào String.raw (không dấu huyền, không "${")', () => {
    const s = readFileSync('ui/blocks.js', 'utf8')
    expect(s).not.toContain('`')
    expect(s).not.toContain('${')
    expect(readFileSync('ui/blocks.css', 'utf8')).not.toContain('`')
    expect(() => new Function(s)).not.toThrow()
    expect(s).not.toMatch(/\b(let|const)\s|=>/)
  })
  it('trang bản cài nạp blocks.css và blocks.js trước telegram.js, zalo.js', () => {
    const html = readFileSync('ui/index.html', 'utf8')
    expect(html).toContain('href="/blocks.css"')
    expect(html.indexOf('/blocks.js')).toBeGreaterThan(html.indexOf('/fx.js'))
    expect(html.indexOf('/blocks.js')).toBeLessThan(html.indexOf('/telegram.js'))
    expect(html.indexOf('/blocks.js')).toBeLessThan(html.indexOf('/zalo.js'))
  })
})

describe('10 mẫu tin có sẵn (tiếng Việt + tiếng Anh, đủ 6 loại)', () => {
  it('10 mẫu, mã riêng, mỗi mẫu có tên/mô tả 2 thứ tiếng và đủ 6 loại; có trong meta của Telegram và Zalo', async () => {
    expect(MSG_PRESETS).toHaveLength(10)
    expect(new Set(MSG_PRESETS.map((p) => p.id)).size).toBe(10)
    for (const p of MSG_PRESETS) {
      for (const l of ['vi', 'en'] as const) {
        expect(p.name[l].length).toBeGreaterThan(2)
        expect(p.desc[l].length).toBeGreaterThan(5)
        expect(Object.keys(p.tpl[l]).sort()).toEqual([...TG_KINDS].sort())
      }
      expect(p.tpl.vi).not.toEqual(p.tpl.en)
    }
    const meta = tgFormatMeta()
    expect(meta.presets).toBe(MSG_PRESETS)
    for (const k of TG_KINDS) expect(meta.sample_vars[k].symbol).toBe('XAUUSD')
    expect(meta.sample_vars.entry.tp1).toBe('3597.828')
    expect(readFileSync('src/server/zalo-routes.ts', 'utf8')).toContain('presets: meta.presets, sample_vars: meta.sample_vars')
    expect(readFileSync('worker/src/zalo-routes.ts', 'utf8')).toContain('presets: meta.presets, sample_vars: meta.sample_vars')
  })
  it('mọi mẫu qua được kiểm tra mẫu, chỉ dùng chỗ trống có thật, dựng ra tin đúng loại, vừa giới hạn Telegram và Zalo', () => {
    const now = 1_800_000_000
    for (const x of allPresetTemplates()) {
      const c = cleanTemplate(x.tpl)
      expect(c.ok, `${x.id}/${x.lang}/${x.kind}`).toBe(true)
      if (!c.ok) continue
      expect(c.value).toBe(x.tpl)
      const r = previewTemplate({ kind: x.kind, template: x.tpl }, undefined, now)
      expect(r.ok, `${x.id}/${x.lang}/${x.kind}`).toBe(true)
      if (!r.ok) continue
      expect(r.kind).toBe(x.kind)
      expect(r.used, `${x.id}/${x.lang}/${x.kind}`).toBe('template')
      expect(r.warn, `${x.id}/${x.lang}/${x.kind}`).toEqual([])
      expect(r.length).toBeLessThan(700)
      const text = r.runs.map((y) => y.text).join('')
      expect(text).toContain('XAUUSD')
      expect(text).toContain('3603.680')
      // Không còn chỗ trống nào sót lại, không dòng nào kiểu "TP: " rỗng.
      expect(text).not.toMatch(/\{[a-z_0-9]+\}/)
      expect(text).not.toMatch(/(TP|SL|Entry):\s*$/m)
    }
  })
  it('tin Entry có đủ giá; tin cập nhật 30%/SL không có dòng TP rỗng', () => {
    for (const p of MSG_PRESETS) {
      for (const l of ['vi', 'en'] as const) {
        const raw = SAMPLE_ALERTS.entry
        const parsed = parseAlert(raw)
        if (parsed.kind === 'unknown') throw new Error('mẫu')
        const html = renderTemplate(p.tpl[l].entry, templateVars(raw, parsed, 'entry', 0))
        for (const v of ['3603.680', '3612.245', '3597.828', '3591.976', '3589.050']) expect(html, `${p.id}/${l}`).toContain(v)
        for (const k of ['protect', 'sl'] as const) expect(p.tpl[l][k]).not.toContain('{tp}')
      }
    }
  })
})

describe('khối ⇄ mẫu: dựng khối từ mẫu, ghép lại y nguyên', () => {
  it('mọi mẫu có sẵn và mẫu mặc định dựng thành khối thường (không có khối HTML nâng cao), ghép lại đúng từng ký tự', () => {
    const B = loadOB().oceanBlocks
    const list = [...allPresetTemplates().map((x) => x.tpl), ...TG_KINDS.map((k) => defaultTemplate(k))]
    for (const t of list) {
      const blocks = B.parse(t)
      expect(blocks.filter((b) => b.t === 'raw'), t).toEqual([])
      expect(B.compile(blocks)).toBe(t)
    }
    const d = B.parse(defaultTemplate('entry'))
    expect(d.map((b) => b.t)).toEqual(['text', 'field', 'field', 'field', 'field', 'field', 'field', 'text'])
    expect(d[1]).toEqual({ t: 'field', icon: '', label: 'Entry', lst: [], sep: ': ', value: '{entry}', vst: ['code'] })
    expect(B.parse('🛑 Cắt lỗ (SL): <code>{sl}</code>')[0]).toEqual({ t: 'field', icon: '🛑', label: 'Cắt lỗ (SL)', lst: [], sep: ': ', value: '{sl}', vst: ['code'] })
    expect(B.parse('━━━━━━━━━━')[0]).toEqual({ t: 'divider', x: '━━━━━━━━━━' })
    expect(B.parse('<blockquote>Entry: {entry}\nSL: {sl}</blockquote>')).toEqual([{ t: 'quote', x: 'Entry: {entry}\nSL: {sl}' }])
  })
  it('mẫu HTML cũ người dùng tự gõ vẫn dùng được: hiện giống hệt, phần lạ giữ nguyên trong khối HTML nâng cao', () => {
    const B = loadOB().oceanBlocks
    const cases = [
      '<i><b>{symbol}</b></i> chạm TP1',
      'A &amp; B &lt;3 {entry}',
      '<b>Dòng 1\nDòng 2</b>\nEntry: {entry}',
      '<pre>{entry}\n{sl}</pre>',
      '<strong>X</strong> <em>y</em> <ins>z</ins> <del>w</del> <tg-spoiler>bí mật</tg-spoiler>',
      '',
      '\n\n',
      '{unknown} giữ nguyên',
      'R:R 1:{rr}',
      '<b>Entry:</b> <code>{entry}</code>',
    ]
    for (const t of cases) {
      if (t.trim() !== '') expect(cleanTemplate(t).ok, t).toBe(true)
      const blocks = B.parse(t)
      expect(B.runsKey(B.compile(blocks)), t).toBe(B.runsKey(t))
    }
    expect(B.parse('<b>Dòng 1\nDòng 2</b>\nEntry: {entry}').map((b) => b.t)).toEqual(['raw', 'field'])
    expect(B.parse('<pre>{entry}\n{sl}</pre>').map((b) => b.t)).toEqual(['raw'])
    expect(B.parse('<b>Entry:</b> <code>{entry}</code>')[0]).toMatchObject({ t: 'field', label: 'Entry:', lst: ['b'], sep: ' ', vst: ['code'] })
  })
  it('gõ thẻ vào khối thì tin hiện đúng chữ đã gõ, không thành định dạng (người dùng không cần biết HTML)', () => {
    const B = loadOB().oceanBlocks
    const t = B.compile([{ t: 'text', segs: [{ x: 'Gõ <b>x</b> & <i>', st: ['b'] }] }])
    expect(t).toBe('<b>Gõ &lt;b&gt;x&lt;/b&gt; &amp; &lt;i&gt;</b>')
    const c = cleanTemplate(t)
    expect(c.ok && c.value).toBe(t)
    expect(htmlRuns(renderTemplate(t, {}))).toEqual([{ text: 'Gõ <b>x</b> & <i>', st: ['b'] }])
  })
  it('thử ngẫu nhiên: mẫu ghép từ nhiều mảnh, sau khi qua khối vẫn hiện giống hệt', () => {
    const B = loadOB().oceanBlocks
    const parts = ['Entry: ', '{entry}', '<b>', '</b>', '<i>', '</i>', '<code>', '</code>', ' ', '\n', '🎯', 'TP1', ' @ ', '━━━', '&amp;', '{tp}', '<u>', '</u>', 'Chạm', ':']
    let seed = 7
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % n
    }
    let checked = 0
    for (let n = 0; n < 1500; n++) {
      let t = ''
      const len = 1 + rnd(14)
      for (let i = 0; i < len; i++) t += parts[rnd(parts.length)]
      const c = cleanTemplate(t)
      if (!c.ok) continue
      checked++
      const back = B.compile(B.parse(c.value))
      expect(B.runsKey(back), JSON.stringify(c.value)).toBe(B.runsKey(c.value))
      expect(cleanTemplate(back).ok, JSON.stringify(back)).toBe(true)
      // Ghép lần hai không đổi nữa.
      expect(B.compile(B.parse(back))).toBe(back)
    }
    expect(checked).toBeGreaterThan(100)
  })
  it('xem trước trên trình duyệt cho cùng kết quả với máy chủ (renderTemplate)', () => {
    const B = loadOB().oceanBlocks
    const sv = tgFormatMeta().sample_vars
    for (const x of allPresetTemplates()) {
      const local = B.runsOf(B.renderLocal(x.tpl, sv[x.kind as TgKind], KNOWN))
      const server = htmlRuns(renderTemplate(x.tpl, sv[x.kind as TgKind]))
      expect(local, `${x.id}/${x.lang}/${x.kind}`).toEqual(server)
    }
  })
})

describe('trình soạn khối (DOM)', () => {
  const meta = () => JSON.parse(JSON.stringify(tgFormatMeta()))
  function mount(tpl: string, extra: Record<string, unknown> = {}) {
    const w = loadOB()
    const f = w.document.getElementById('f') as HTMLFormElement
    const ta = w.document.createElement('textarea')
    ta.name = 'tpl'
    ta.value = tpl
    const seen: string[] = []
    ta.addEventListener('input', () => seen.push(ta.value))
    const calls: string[] = []
    const ed = w.oceanBlocks.editor(ta, {
      meta: meta(),
      kind: 'entry',
      platform: 'tg',
      brand: 'OCEAN VIP',
      preview: (t: string) => {
        calls.push(t)
        return Promise.resolve({ runs: [{ text: 'máy chủ', st: [] }], length: 7, used: 'template', warn: [] })
      },
      ...extra,
    })
    f.appendChild(ed)
    return { w, f, ta, ed, seen, calls }
  }
  const inputEv = (w: { Event: typeof Event }, el: Element) => el.dispatchEvent(new w.Event('input', { bubbles: true }))

  it('dựng khối từ mẫu, có nhãn Beta, ô mẫu gốc nằm trong mục Chữ thô và vẫn thuộc form', () => {
    const { ed, ta, f } = mount(defaultTemplate('entry'))
    expect(ed.querySelectorAll('.ob-blk')).toHaveLength(8)
    expect(ed.querySelector('.ob-beta')?.textContent).toBe('Beta')
    expect((f.elements.namedItem('tpl') as HTMLTextAreaElement).value).toBe(defaultTemplate('entry'))
    expect(ta.closest('.ob-adv')?.hasAttribute('hidden')).toBe(true)
    // Xem trước ngay bằng giá mẫu, không phải chờ máy chủ.
    expect(ed.querySelector('.ob-bubble')?.textContent).toContain('SELL XAUUSD')
    expect(ed.querySelector('.ob-bubble')?.textContent).toContain('OCEAN VIP')
  })
  it('sửa chữ trong khối → ô mẫu cập nhật và phát sự kiện input (bản nháp của trang tự lưu); xem trước máy chủ sau ~0,6 giây', async () => {
    const { w, ed, ta, seen, calls } = mount(defaultTemplate('entry'))
    const label = ed.querySelectorAll('.ob-blk')[1]?.querySelectorAll('input')[1] as HTMLInputElement
    expect(label.value).toBe('Entry')
    label.value = 'Giá vào'
    inputEv(w, label)
    expect(ta.value.split('\n')[1]).toBe('Giá vào: <code>{entry}</code>')
    expect(seen.at(-1)).toBe(ta.value)
    expect(ed.querySelector('.ob-bubble')?.textContent).toContain('Giá vào: 3603.680')
    await sleep(800)
    expect(calls.at(-1)).toBe(ta.value)
    expect(ed.querySelector('.ob-bubble')?.textContent).toBe('máy chủ')
    expect(ed.querySelector('.ob-info')?.textContent).toContain('máy chủ đã kiểm')
  })
  it('bấm kiểu chữ (B, Chép), thêm/xóa/đổi chỗ/nhân đôi khối, Enter thêm dòng không gửi form', () => {
    const { w, ed, ta, f } = mount('{symbol}')
    let submitted = 0
    f.addEventListener('submit', (e) => {
      e.preventDefault()
      submitted++
    })
    const btn = (row: Element, title: string) => row.querySelector(`button[title="${title}"]`) as HTMLButtonElement
    let row = ed.querySelector('.ob-blk') as HTMLElement
    btn(row, 'In đậm').click()
    expect(ta.value).toBe('<b>{symbol}</b>')
    btn(row, 'Kiểu mã: trên Telegram bấm vào là chép (hợp cho giá). Zalo hiện như chữ thường.').click()
    expect(ta.value).toBe('<b><code>{symbol}</code></b>')
    const sel = ed.querySelector('.ob-add-sel') as HTMLSelectElement
    const opt = [...sel.options].find((o) => o.textContent === 'Đường kẻ') as HTMLOptionElement
    sel.value = opt.value
    sel.dispatchEvent(new w.Event('change', { bubbles: true }))
    expect(ta.value).toBe('<b><code>{symbol}</code></b>\n━━━━━━━━━━━━━━')
    row = ed.querySelectorAll('.ob-blk')[1] as HTMLElement
    btn(row, 'Đưa lên').click()
    expect(ta.value).toBe('━━━━━━━━━━━━━━\n<b><code>{symbol}</code></b>')
    btn(ed.querySelectorAll('.ob-blk')[0] as HTMLElement, 'Nhân đôi khối').click()
    expect(ta.value.split('\n')).toHaveLength(3)
    btn(ed.querySelectorAll('.ob-blk')[0] as HTMLElement, 'Xóa khối').click()
    btn(ed.querySelectorAll('.ob-blk')[0] as HTMLElement, 'Xóa khối').click()
    expect(ta.value).toBe('<b><code>{symbol}</code></b>')
    const inp = ed.querySelector('.ob-blk input') as HTMLInputElement
    const enter = new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    inp.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(true)
    expect(ed.querySelectorAll('.ob-blk')).toHaveLength(2)
    expect(submitted).toBe(0)
    // Backspace ở dòng chữ trống xóa dòng đó.
    const second = ed.querySelectorAll('.ob-blk')[1]?.querySelector('input') as HTMLInputElement
    second.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    expect(ed.querySelectorAll('.ob-blk')).toHaveLength(1)
  })
  it('nút chèn chỗ trống và biểu tượng chèn vào ô đang gõ', () => {
    const { w, ed, ta } = mount('Mua ')
    const inp = ed.querySelector('.ob-blk input') as HTMLInputElement
    inp.focus()
    inp.setSelectionRange(4, 4)
    ;(ed.querySelector('button[title^="{symbol}"]') as HTMLButtonElement).click()
    expect(ta.value).toBe('Mua {symbol}')
    inp.focus()
    inp.setSelectionRange(0, 0)
    ;(ed.querySelector('.ob-emo button[title="Chèn 🔥"]') as HTMLButtonElement).click()
    expect(ta.value).toBe('🔥Mua {symbol}')
    expect(w).toBeTruthy()
  })
  it('sửa ở Chữ thô thì khối dựng lại; Zalo ẩn kiểu chỉ Telegram có', () => {
    const { w, ed, ta } = mount('a')
    ta.value = '<b>X</b>\nSL: <code>{sl}</code>'
    inputEv(w, ta)
    expect([...ed.querySelectorAll('.ob-type')].map((x) => x.textContent)).toEqual(['Dòng chữ', 'Dòng giá'])
    const z = mount('{symbol}', { platform: 'zl' })
    expect(z.ed.querySelector('button[title="Che chữ, bấm mới hiện (chỉ Telegram)"]')).toBeNull()
    expect(z.ed.querySelector('button[title="In đậm"]')).not.toBeNull()
    expect(z.ed.querySelector('.ob-bubble.zl')).not.toBeNull()
  })
  it('thư viện mẫu: đổi tiếng, "Dùng cho loại đang mở" và "Áp cả 6 loại" trả đúng mẫu', () => {
    const w = loadOB()
    const got: unknown[] = []
    const g = w.oceanBlocks.gallery({ meta: meta(), platform: 'tg', current: () => 'tp1', onOne: (k: string, t: string, n: string) => got.push(['one', k, t, n]), onAll: (m: object, n: string) => got.push(['all', m, n]) })
    w.document.body.appendChild(g)
    expect(g.querySelectorAll('.ob-card')).toHaveLength(10)
    const card = g.querySelector('.ob-card[data-preset="vip"]') as HTMLElement
    ;(card.querySelector('.ob-row button') as HTMLButtonElement).click()
    ;(card.querySelector('.ob-pri') as HTMLButtonElement).click()
    const vip = MSG_PRESETS.find((p) => p.id === 'vip')
    expect(got[0]).toEqual(['one', 'tp1', vip?.tpl.vi.tp1, 'VIP Gold'])
    expect(got[1]).toEqual(['all', vip?.tpl.vi, 'VIP Gold'])
    ;([...g.querySelectorAll('.ob-lang button')].find((b) => b.textContent === 'English') as HTMLButtonElement).click()
    ;(g.querySelector('.ob-card[data-preset="emoji"] .ob-pri') as HTMLButtonElement).click()
    expect(got[2]).toEqual(['all', MSG_PRESETS.find((p) => p.id === 'emoji')?.tpl.en, 'Emoji rich'])
    expect(g.querySelector('.ob-card[data-preset="emoji"] .ob-bubble')?.textContent).toContain('Direction')
  })
  it('thẻ loại thông báo: chỉ hiện một loại, nhớ loại đang mở', () => {
    const w = loadOB()
    const box = w.document.createElement('div')
    for (const k of TG_KINDS) {
      const d = w.document.createElement('div')
      d.setAttribute('data-kind', k)
      box.appendChild(d)
    }
    w.document.body.appendChild(box)
    let now = ''
    const bar = w.oceanBlocks.tabs(box, { kinds: TG_KINDS.map((k) => ({ key: k, label: k, own: k === 'sl' })), active: 'tp2', onChange: (k: string) => (now = k) })
    const visible = () => [...box.querySelectorAll('[data-kind]')].filter((x) => !(x as HTMLElement).hidden).map((x) => x.getAttribute('data-kind'))
    expect(visible()).toEqual(['tp2'])
    ;(bar.querySelector('[data-tab="sl"]') as HTMLButtonElement).click()
    expect(visible()).toEqual(['sl'])
    expect(now).toBe('sl')
    expect(bar.querySelector('[data-tab="sl"]')?.textContent).toBe('sl ●')
    expect(bar.oceanActive()).toBe('sl')
  })
})

// ---------------------------------------------------------------------------------------------------------------------------------
// Tích hợp: bản cài (Telegram + Zalo) và trang Worker

describe('bản cài: soạn bằng khối và mẫu có sẵn trên trang Cài đặt', () => {
  let dir = ''
  let app: App
  let base = ''
  const tg = fakeTelegram((m) => (m === 'getMe' ? me : m === 'getChat' ? ok({ id: -1001, type: 'supergroup', title: 'Nhóm' }) : m === 'getChatMember' ? ok({ status: 'administrator' }) : fail(400, 'không')))
  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-blocks-'))
    const cfg = baseCfg({ settingsFile: path.join(dir, 'settings.json') })
    const ctl = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }, log: { debug() {}, info() {}, warn() {}, error() {} }, apply: async () => ({ ok: true, error: '' }) })
    app = createApp(cfg, { setup: ctl, telegramFetch: tg.fetchFn })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  })
  afterEach(() => {
    app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  async function open() {
    const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/#setup`, pretendToBeVisual: true })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event }
    trackPage(w)
    windows.push(w)
    w.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
    w.confirm = () => true
    for (const f of ['fx.js', 'app.js', 'setup.js', 'blocks.js', 'telegram.js', 'zalo.js']) w.eval(readFileSync(`ui/${f}`, 'utf8'))
    const doc = dom.window.document
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300; i++) {
        if (cond()) return
        await sleep(20)
      }
      throw new Error(`Chờ quá lâu: ${what}`)
    }
    return { doc, w, until }
  }
  const H = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
  const clickYes = async (doc: Document) => {
    for (let i = 0; i < 50; i++) {
      const y = [...doc.querySelectorAll('.fx-modal button')].find((b) => b.textContent === 'Áp cả 6 loại') as HTMLButtonElement | undefined
      if (y) return y.click()
      await sleep(20)
    }
  }

  it('Telegram: mở Mẫu tin → thẻ 6 loại + thư viện 10 mẫu; Áp cả 6 loại lưu xuống VPS; sửa khối rồi Lưu lưu đúng mẫu', async () => {
    const b = (await (await fetch(`${base}/api/tg/bots`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'Bot', token: TOKEN }) })).json()) as { id: string }
    await fetch(`${base}/api/tg/chats`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'Nhóm VIP', chat_id: '-1001', bot: b.id }) })
    const { doc, until } = await open()
    await until(() => doc.querySelector('[data-chat]') !== null, 'nhóm')
    ;([...doc.querySelectorAll('[data-chat] button')].find((x) => x.textContent?.startsWith('Mẫu tin')) as HTMLButtonElement).click()
    await until(() => doc.querySelectorAll('.tg-kind .ob').length === 6, '6 trình soạn')
    expect(doc.querySelectorAll('.ob-tabs .ob-tab')).toHaveLength(6)
    expect([...doc.querySelectorAll('.tg-kind')].filter((x) => !(x as HTMLElement).hidden)).toHaveLength(1)
    expect(doc.querySelectorAll('.ob-gal .ob-card')).toHaveLength(10)
    ;(doc.querySelector('.ob-card[data-preset="classic"] .ob-pri') as HTMLButtonElement).click()
    await clickYes(doc)
    const classic = MSG_PRESETS[0]?.tpl.vi
    await until(() => JSON.stringify(app.telegram.view().chats[0]?.tpl ?? {}) === JSON.stringify(classic), 'lưu 6 mẫu')
    // Sửa khối Entry rồi Lưu.
    await until(() => doc.querySelectorAll('.tg-kind[data-kind="entry"] .ob-blk').length > 0, 'vẽ lại')
    const kind = doc.querySelector('.tg-kind[data-kind="entry"]') as HTMLElement
    const first = kind.querySelector('.ob-blk input') as HTMLInputElement
    first.value = '🚀 '
    first.dispatchEvent(new (doc.defaultView as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
    ;([...kind.querySelectorAll('.tg-top button')].find((x) => x.textContent === 'Lưu') as HTMLButtonElement).click()
    await until(() => (app.telegram.view().chats[0]?.tpl?.entry ?? '').startsWith('🚀 <b>{side} {symbol}</b>'), 'lưu mẫu Entry')
  })

  it('Zalo: cùng thư viện mẫu, thẻ loại và trình soạn khối kiểu Zalo', async () => {
    const r = await fetch(`${base}/api/zl/groups`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'Nhóm Zalo', chat_id: 'grp1234567' }) })
    expect(r.status).toBeLessThan(300)
    const { doc, until } = await open()
    await until(() => [...doc.querySelectorAll('#zlCard button')].some((x) => x.textContent?.startsWith('Mẫu tin')), 'nhóm Zalo')
    ;([...doc.querySelectorAll('#zlCard button')].find((x) => x.textContent?.startsWith('Mẫu tin')) as HTMLButtonElement).click()
    await until(() => doc.querySelectorAll('#zlCard .ob').length === 6, '6 trình soạn Zalo')
    expect(doc.querySelectorAll('#zlCard .ob-bubble.zl').length).toBeGreaterThan(5)
    expect(doc.querySelectorAll('#zlCard .ob-gal .ob-card')).toHaveLength(10)
    ;(doc.querySelector('#zlCard .ob-card[data-preset="minimal"] .ob-pri') as HTMLButtonElement).click()
    await clickYes(doc)
    const got = await (await fetch(`${base}/api/zl`)).json()
    for (let i = 0; i < 100 && !JSON.stringify(got).includes('@ <code>'); i++) {
      await sleep(30)
      Object.assign(got, await (await fetch(`${base}/api/zl`)).json())
    }
    expect((got as { groups: { tpl: Record<string, string> }[] }).groups[0]?.tpl).toEqual(MSG_PRESETS.find((p) => p.id === 'minimal')?.tpl.vi)
  })
})

describe('trang Worker: soạn bằng khối và mẫu có sẵn ở tab Telegram', () => {
  it('Áp cả 6 loại lưu vào D1; sửa khối rồi Lưu', async () => {
    const WORKER = 'https://relay.example.workers.dev'
    const env: Env & { DB: ReturnType<typeof fakeD1> } = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: 'admin-initial-pass' }
    const now = 1_800_000_000
    const ctx = { waitUntil() {} }
    const fetchFn = (async () => new Response('{"ok":true}')) as unknown as typeof fetch
    const call = (p: string, init: RequestInit = {}) => handle(new Request(`${WORKER}${p}`, init), env, ctx, { now: () => now, fetchFn })
    let r = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-initial-pass' }) })
    let cookie = (r.headers.get('set-cookie') ?? '').split(';')[0] as string
    await call('/api/password', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ current: 'admin-initial-pass', next: 'admin-real-pass-9' }) })
    r = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-real-pass-9' }) })
    cookie = (r.headers.get('set-cookie') ?? '').split(';')[0] as string
    env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, ?, ?, ?)').run('vps-a', 'https://a.trycloudflare.com', now, 1, 'VPS A', now)
    const j = { 'content-type': 'application/json', cookie, origin: WORKER }
    const bot = (await (await call('/api/tg/vps-a/bots', { method: 'POST', headers: j, body: JSON.stringify({ name: 'Bot', token: TOKEN }) })).json()) as { id: string }
    await call('/api/tg/vps-a/chats', { method: 'POST', headers: j, body: JSON.stringify({ name: 'Nhóm', chat_id: '-1001', bot: bot.id }) })
    const page = await (await call('/', { headers: { cookie } })).text()
    const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
    const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/`, pretendToBeVisual: true })
    const ww = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event }
    trackPage(ww)
    windows.push(ww)
    ww.confirm = () => true
    ww.fetch = (async (u: string, o: RequestInit = {}) => handle(new Request(`${WORKER}${u}`, { ...o, headers: { ...(o.headers as object), origin: WORKER, cookie } }), env, ctx, { now: () => now, fetchFn })) as typeof fetch
    ww.eval(script)
    const d = dom.window.document
    const until = async (cond: () => boolean, what: string) => {
      for (let i = 0; i < 300; i++) {
        if (cond()) return
        await sleep(15)
      }
      throw new Error(`Chờ quá lâu: ${what}\n${d.body.textContent?.slice(0, 400)}`)
    }
    await until(() => d.querySelector('button[data-act="tab"][data-v="tg"]') !== null, 'tab')
    ;(d.querySelector('button[data-act="tab"][data-v="tg"]') as HTMLElement).click()
    await until(() => d.querySelector('button[data-act="tgEdit"][data-k^="tc_"]') !== null, 'nút mẫu tin')
    ;(d.querySelector('button[data-act="tgEdit"][data-k^="tc_"]') as HTMLElement).click()
    await until(() => d.querySelectorAll('form[data-form="tgTpl"] .ob').length === 6, '6 trình soạn')
    expect(d.querySelectorAll('[data-role="tgTpl"] .ob-tab')).toHaveLength(6)
    expect(d.querySelectorAll('[data-role="tgTpl"] .ob-card')).toHaveLength(10)
    const tplOf = () => JSON.parse(String((env.DB.raw.prepare('SELECT tpl_json FROM tg_chats').get() as { tpl_json: string | null }).tpl_json ?? '{}'))
    ;(d.querySelector('.ob-card[data-preset="hashtag"] .ob-pri') as HTMLElement).click()
    for (let i = 0; i < 50; i++) {
      const y = [...d.querySelectorAll('.fx-modal button')].find((b) => b.textContent === 'Áp cả 6 loại') as HTMLButtonElement | undefined
      if (y) {
        y.click()
        break
      }
      await sleep(20)
    }
    await until(() => JSON.stringify(tplOf()) === JSON.stringify(MSG_PRESETS.find((p) => p.id === 'hashtag')?.tpl.vi), 'lưu 6 mẫu vào D1')
    await until(() => d.querySelectorAll('form[data-form="tgTpl"] .ob').length === 6, 'vẽ lại')
    // Mở thẻ SL, đổi kiểu dòng đầu thành in đậm rồi Lưu.
    ;(d.querySelector('[data-role="tgTpl"] .ob-tab[data-tab="sl"]') as HTMLElement).click()
    const f = d.querySelector('form[data-form="tgTpl"][data-kind="sl"]') as HTMLFormElement
    expect(f.hidden).toBe(false)
    ;(f.querySelector('.ob-blk button[title="In đậm"]') as HTMLElement).click()
    expect((f.elements.namedItem('tpl') as HTMLTextAreaElement).value.split('\n')[0]).toBe('<b>#{symbol} #SL</b>')
    f.dispatchEvent(new ww.Event('submit', { bubbles: true, cancelable: true }))
    await until(() => String(tplOf().sl ?? '').startsWith('<b>#{symbol} #SL</b>'), 'lưu mẫu SL')
  })
})
