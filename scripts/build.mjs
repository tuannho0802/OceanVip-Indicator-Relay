// Gom Server và Gateway thành hai tệp ESM đơn (dist/server.mjs, dist/gateway.mjs) chạy bằng Node 22.13+.
// `node:sqlite` có sẵn trong Node nên không đóng gói; mã nạp nó bằng createRequire nên chạy được cả khi đã gom.
import { cpSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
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
console.log(`built dist/server.mjs, dist/gateway.mjs, dist/assets (v${version})`)
