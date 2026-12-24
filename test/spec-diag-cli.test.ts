import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runOfflineDiag, tailLines } from '../src/server/diag-cli'
import { Store } from '../src/server/db'
import { parseAlert } from '../src/shared/parse'
import { EA_KEY, WEBHOOK_KEY, baseCfg } from './helpers'

/**
 * Spec: `node dist\server.mjs diag` (và `check-vps.ps1 -Diag` khi Server không trả lời) xuất gói chẩn đoán KHÔNG cần Server chạy:
 * đọc DB chỉ-đọc + đuôi tệp log (đã che khóa), ghi ra thư mục log.
 */
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ'
const BUY = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M15 | Entry: 4100.000 | SL: 4092.000 | TP1 40%: 4106.400 | TP2 80%: 4112.800 | TP3 100%: 4116.000'
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe('runOfflineDiag', () => {
  it('ghi tệp chẩn đoán vào thư mục log, có số liệu DB và đuôi log đã che token', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-diag-'))
    dirs.push(dir)
    const logDir = path.join(dir, 'logs')
    mkdirSync(logDir)
    const dbFile = path.join(dir, 'relay.db')
    const st = new Store(dbFile)
    const p = parseAlert(BUY)
    st.insertSignal(p, BUY, 'k1', 1_000, 300)
    st.db.close()
    writeFileSync(path.join(logDir, 'server.log'), `2026-01-01T00:00:00Z WARN telegram: lỗi https://api.telegram.org/bot${TOKEN}/sendMessage\r\n2026-01-01T00:00:01Z INFO ok\r\n`)
    writeFileSync(path.join(logDir, 'server.1.log'), 'cũ, không lấy\n')
    const out: string[] = []
    const code = runOfflineDiag(baseCfg({ dataDir: dir, dbFile, logDir, name: 'vps test' }), '9.9.9', 2_000, (s) => out.push(s))
    expect(code).toBe(0)
    const f = readdirSync(logDir).find((x) => x.startsWith('ocean-diag-'))
    expect(f).toMatch(/^ocean-diag-vpstest-\d{8}-\d{6}\.json$/)
    expect(out[0]).toContain(f as string)
    const text = readFileSync(path.join(logDir, f as string), 'utf8')
    const d = JSON.parse(text)
    expect(d.offline).toBe(true)
    expect(d.app.version).toBe('9.9.9')
    expect(d.signals.total).toBe(1)
    expect(d.log_files.map((x: { file: string }) => x.file)).toEqual(['server.log'])
    expect(d.log_files[0].tail).toEqual(['2026-01-01T00:00:00Z WARN telegram: lỗi https://api.telegram.org/bot123456789:***/sendMessage', '2026-01-01T00:00:01Z INFO ok'])
    for (const s of [TOKEN, EA_KEY, WEBHOOK_KEY]) expect(text).not.toContain(s)
  })

  it('DB không mở được (không có tệp, hỏng): vẫn ghi gói chẩn đoán kèm lỗi DB', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-diag-'))
    dirs.push(dir)
    writeFileSync(path.join(dir, 'relay.db'), 'đây không phải SQLite')
    const code = runOfflineDiag(baseCfg({ dataDir: dir, dbFile: path.join(dir, 'relay.db'), logDir: null }), '9.9.9', 2_000, () => {})
    expect(code).toBe(0)
    const f = readdirSync(dir).find((x) => x.startsWith('ocean-diag-')) as string
    const d = JSON.parse(readFileSync(path.join(dir, f), 'utf8'))
    expect(JSON.stringify(d)).toMatch(/not a database|db_error|error/i)
  })

  it('tailLines: N dòng cuối, CRLF như LF, tệp không có thì rỗng', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-diag-'))
    dirs.push(dir)
    const f = path.join(dir, 'a.log')
    writeFileSync(f, Array.from({ length: 50 }, (_, i) => `dòng ${i}`).join('\r\n'))
    expect(tailLines(f, 3)).toEqual(['dòng 47', 'dòng 48', 'dòng 49'])
    expect(tailLines(path.join(dir, 'không-có.log'), 3)).toEqual([])
  })
})
