// Gom Server và Gateway thành hai tệp ESM đơn (dist/server.mjs, dist/gateway.mjs) chạy bằng Node 22.13+.
// `node:sqlite` có sẵn trong Node nên không đóng gói; mã nạp nó bằng createRequire nên chạy được cả khi đã gom.
import { cpSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { build } from 'esbuild'

const version = JSON.parse(readFileSync('package.json', 'utf8')).version
for (const name of ['server', 'gateway']) {
  await build({
    entryPoints: [`src/${name}/main.ts`],
    outfile: `dist/${name}.mjs`,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    legalComments: 'none',
    external: ['node:sqlite'],
    banner: { js: "import { createRequire as __cr } from 'node:module';const require = __cr(import.meta.url);" },
    define: { 'process.env.OCEAN_VERSION': JSON.stringify(version) },
  })
}
// Ảnh tổng kết lợi nhuận: bộ vẽ SVG → PNG (resvg, WebAssembly) và phông Be Vietnam Pro (OFL) đi kèm Server (src/server/png.ts tìm ở dist/assets).
mkdirSync('dist/assets', { recursive: true })
cpSync(createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm'), 'dist/assets/resvg.wasm')
cpSync('assets/fonts', 'dist/assets/fonts', { recursive: true })
// Ảnh chart vị thế (0.1.7): TradingView Lightweight Charts™ bản standalone (Apache-2.0) + giấy phép, chạy trong môi trường giả lập (src/server/chart/lwc-env.ts).
const lwcDir = path.dirname(createRequire(import.meta.url).resolve('lightweight-charts/package.json'))
cpSync(path.join(lwcDir, 'dist', 'lightweight-charts.standalone.production.js'), 'dist/assets/lightweight-charts.js')
cpSync(path.join(lwcDir, 'LICENSE'), 'dist/assets/LICENSE-lightweight-charts.txt')
console.log(`built dist/server.mjs, dist/gateway.mjs, dist/assets (v${version})`)
