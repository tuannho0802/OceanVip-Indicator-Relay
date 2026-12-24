import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { appPage } from '../worker/src/ui'
import { FX_CSS, FX_JS } from '../worker/src/ui-fx'

/** Hiệu ứng giao diện dùng chung: bản cài (ui/fx.js) và trang Worker (worker/src/ui-fx.ts) phải là cùng một mã. */
describe('ui/fx.js', () => {
  it('Worker chép y nguyên ui/fx.js', () => {
    expect(FX_JS.replace(/\r\n/g, '\n')).toBe(readFileSync('ui/fx.js', 'utf8').replace(/\r\n/g, '\n'))
  })
  it('mã ES5 nhúng được vào String.raw (không dấu huyền, không "${")', () => {
    const s = readFileSync('ui/fx.js', 'utf8')
    expect(s).not.toContain('`')
    expect(s).not.toContain('${')
    expect(() => new Function(s)).not.toThrow()
  })
  it('trang bản cài nạp fx.js trước các tệp khác', () => {
    const html = readFileSync('ui/index.html', 'utf8')
    expect(html.indexOf('/fx.js')).toBeGreaterThan(0)
    expect(html.indexOf('/fx.js')).toBeLessThan(html.indexOf('/app.js'))
  })
})

/** Lớp animation dùng chung (round 5): CSS chung, hộp xác nhận, swap, không còn chỗ nào bật/tắt đột ngột bằng confirm của trình duyệt. */
describe('ui/fx.css + oceanFx', () => {
  const load = () => {
    const dom = new JSDOM('<!doctype html><body><div id="box"></div></body>', { runScripts: 'outside-only' })
    const w = dom.window as unknown as { eval: (s: string) => unknown; confirm: (m: string) => boolean; oceanFx: Record<string, (...a: unknown[]) => unknown>; document: Document; close: () => void }
    w.eval(readFileSync('ui/fx.js', 'utf8'))
    return w
  }
  it('Worker chép y nguyên ui/fx.css và nhúng vào trang quản lý', async () => {
    expect(FX_CSS.replace(/\r\n/g, '\n')).toBe(readFileSync('ui/fx.css', 'utf8').replace(/\r\n/g, '\n'))
    const page = await appPage().text()
    expect(page).toContain('.fx-modal{')
    expect(page).toContain('.fx-ghost{')
  })
  it('trang bản cài nạp fx.css', () => {
    expect(readFileSync('ui/index.html', 'utf8')).toContain('href="/fx.css"')
  })
  it('các khối display:...!important vẫn ẩn được bằng thuộc tính hidden', () => {
    const css = readFileSync('ui/telegram.css', 'utf8').replace(/\r\n/g, '\n')
    for (const m of css.matchAll(/(?:^|\n|})\.([a-z-]+)\{display:(?!none)[a-z-]+!important/g)) expect(css, m[1]).toMatch(new RegExp('\\.' + m[1] + '\\[hidden\\]'))
  })
  it('không còn gọi window.confirm trực tiếp (dùng hộp xác nhận có hiệu ứng, thiếu fx.js mới quay về confirm)', () => {
    for (const f of ['ui/app.js', 'ui/setup.js', 'ui/telegram.js', 'ui/profit.js', 'ui/health.js', 'ui/update.js', 'worker/src/ui.ts', 'worker/src/ui-telegram.ts', 'worker/src/ui-health.ts', 'ui/zalo.js', 'worker/src/ui-zalo.ts']) {
      const s = readFileSync(f, 'utf8')
      const direct = s.split(/\r?\n/).filter((l) => /window\.confirm\(/.test(l) && !/oceanFx|askFx|function ask/.test(l) && !/^\s*if \(window\.confirm\(msg\)\) return fn\(\)/.test(l) && !/f\.ask\(|^\s*if \(window\.confirm\(text\)\) return yes\(\)/.test(l))
      expect(direct, f).toEqual([])
    }
  })
  it('ask: không có Web Animations thì dùng window.confirm, gọi onYes/onNo ngay (đồng bộ)', () => {
    const w = load()
    const said: string[] = []
    w.confirm = (m) => { said.push(m); return said.length === 1 }
    let yes = 0
    let no = 0
    expect(w.oceanFx.ask('Xóa?', () => { yes++; return 'r' }, { onNo: () => no++ })).toBe('r')
    expect(yes).toBe(1)
    expect(w.oceanFx.ask('Xóa nữa?', () => { yes++ }, { onNo: () => no++ })).toBe(false)
    expect([yes, no]).toEqual([1, 1])
    expect(said).toEqual(['Xóa?', 'Xóa nữa?'])
    expect(w.document.querySelector('.fx-modal')).toBeNull()
    w.close()
  })
  it('confirm trả Promise<boolean>', async () => {
    const w = load()
    w.confirm = () => false
    await expect(w.oceanFx.confirm('Có?')).resolves.toBe(false)
    w.confirm = () => true
    await expect(w.oceanFx.confirm('Có?')).resolves.toBe(true)
    w.close()
  })
  it('swap/replace/remove/img chạy đúng việc khi không có hiệu ứng', () => {
    const w = load()
    const doc = w.document
    const box = doc.getElementById('box') as HTMLElement
    expect(w.oceanFx.swap(box, () => { box.innerHTML = '<div data-fx-key="a">A</div>'; return 7 })).toBe(7)
    expect(box.textContent).toBe('A')
    const b = doc.createElement('div')
    b.textContent = 'B'
    w.oceanFx.replace(box.firstElementChild, b)
    expect(box.textContent).toBe('B')
    w.oceanFx.remove(b)
    expect(box.children.length).toBe(0)
    const img = doc.createElement('img')
    let applied = false
    w.oceanFx.img(img, 'data:image/png;base64,AA==', { apply: () => { applied = true } })
    expect(img.getAttribute('src')).toBe('data:image/png;base64,AA==')
    expect(applied).toBe(true)
    expect(doc.querySelector('.fx-ghost')).toBeNull()
    w.close()
  })
})
