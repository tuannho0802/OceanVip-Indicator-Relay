import { readFileSync, writeFileSync } from 'node:fs'
const js = readFileSync('ui/pick.js', 'utf8'), css = readFileSync('ui/pick.css', 'utf8')
for (const [n, t] of [['pick.js', js], ['pick.css', css]]) if (t.includes('`') || t.includes('${')) throw new Error(n + ' has backtick or ${')
const out = `/**
 * Bộ chọn bấm-chọn cho ô lọc (khung giờ, symbol, tài khoản, đổi tên symbol, lọc theo từng tài khoản), bản 0.2.4.
 * Bản chép y nguyên của ui/pick.js và ui/pick.css (giao diện bản cài); test/filter-ui.test.ts kiểm hai bản giống nhau.
 * Sửa ở ui/ rồi chép lại vào đây (node scripts/sync-pick.mjs).
 * LƯU Ý: nằm trong String.raw nên KHÔNG dùng dấu huyền và chuỗi "\${" trong mã JS/CSS.
 */
export const PICK_JS = String.raw\`${js}\`

export const PICK_CSS = String.raw\`${css}\`
`
writeFileSync('worker/src/ui-pick.ts', out)
