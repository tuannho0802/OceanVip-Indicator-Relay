import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg, initWasm } from '@resvg/resvg-wasm'

/**
 * Đổi SVG thành PNG trên VPS (ảnh tổng kết lợi nhuận gửi Telegram).
 *
 * Vì sao không "dựng HTML rồi chụp màn hình": VPS Windows Server không chắc có Edge/Chrome, và một trình duyệt không giao diện nặng vài trăm MB,
 * khởi động chậm, dễ hỏng khi Windows cập nhật. Thay vào đó thẻ được vẽ bằng SVG (bố cục cố định, như một trang HTML tĩnh) và resvg (bộ vẽ SVG
 * viết bằng Rust, dịch sang WebAssembly, ~2,5 MB, không phụ thuộc gì của Windows) đổi thành PNG trong khoảng 0,1 giây. Phông Be Vietnam Pro
 * (giấy phép OFL) đóng kèm bộ cài nên chữ Việt luôn hiện đúng, không lệ thuộc phông của máy.
 *
 * Tệp đi kèm (scripts/build.mjs chép vào dist/assets): resvg.wasm + fonts/*.ttf. Chạy từ mã nguồn (tsx, test) thì lấy ở node_modules và assets/.
 */

const here = path.dirname(fileURLToPath(import.meta.url))

function firstExisting(list: string[]): string | null {
  for (const p of list) if (existsSync(p)) return p
  return null
}

/** Thư mục phông: dist/assets/fonts (bản cài) hoặc assets/fonts (mã nguồn). */
export function fontDir(): string | null {
  return firstExisting([path.join(here, 'assets', 'fonts'), path.join(here, '..', '..', 'assets', 'fonts'), path.join(process.cwd(), 'assets', 'fonts')])
}

function wasmPath(): string | null {
  const local = firstExisting([path.join(here, 'assets', 'resvg.wasm')])
  if (local) return local
  try {
    return createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm')
  } catch {
    return null
  }
}

let ready: Promise<{ fonts: Uint8Array[] }> | null = null

function init(): Promise<{ fonts: Uint8Array[] }> {
  if (!ready) {
    ready = (async () => {
      const w = wasmPath()
      if (!w) throw new Error('thiếu resvg.wasm (bộ cài hỏng: cài lại bản mới)')
      await initWasm(readFileSync(w))
      const dir = fontDir()
      if (!dir) throw new Error('thiếu thư mục phông assets/fonts (bộ cài hỏng: cài lại bản mới)')
      const fonts = readdirSync(dir)
        .filter((f) => /\.(ttf|otf)$/i.test(f))
        .sort()
        .map((f) => new Uint8Array(readFileSync(path.join(dir, f))))
      if (fonts.length === 0) throw new Error('thư mục phông rỗng')
      return { fonts }
    })()
    // Lỗi lần đầu (thiếu tệp) thì lần sau thử lại (người dùng có thể đã cài lại).
    ready.catch(() => {
      ready = null
    })
  }
  return ready
}

/** SVG → PNG. `scale` = phóng to (1 = đúng kích thước SVG). Ném lỗi nếu thiếu tệp đi kèm. */
export async function svgToPng(svg: string, scale = 1): Promise<Uint8Array> {
  const { fonts } = await init()
  const r = new Resvg(svg, {
    font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: 'Be Vietnam Pro', sansSerifFamily: 'Be Vietnam Pro' },
    fitTo: scale === 1 ? { mode: 'original' } : { mode: 'zoom', value: scale },
    background: '#ffffff',
  })
  const img = r.render()
  const png = img.asPng()
  img.free()
  r.free()
  return png
}
