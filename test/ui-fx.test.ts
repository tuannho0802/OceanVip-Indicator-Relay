import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FX_JS } from '../worker/src/ui-fx'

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
