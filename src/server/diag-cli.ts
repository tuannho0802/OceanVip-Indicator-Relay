import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { type DiagCfg, buildDiag, diagFileName } from './diag'
import { writeFileAtomic } from './fsx'
import { redactSecrets } from './log'

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

/** N dòng cuối của một tệp log (đọc tối đa 256 KB cuối tệp), đã che khóa. */
export function tailLines(file: string, n: number): string[] {
  try {
    const buf = readFileSync(file)
    const text = buf.subarray(Math.max(0, buf.length - 256 * 1024)).toString('utf8')
    return text
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .filter((l) => l.trim() !== '')
      .slice(-n)
      .map((l) => redactSecrets(l).slice(0, 600))
  } catch {
    return []
  }
}

/** Các tệp log trong thư mục log (server.log, gateway.log, update...): tên, cỡ, N dòng cuối. */
export function logFiles(dir: string | null, lines = 80): { file: string; size: number; modified: string; tail: string[] }[] {
  if (!dir || !existsSync(dir)) return []
  const out: { file: string; size: number; modified: string; tail: string[] }[] = []
  for (const f of readdirSync(dir).filter((x) => /\.log$/i.test(x) && !/\.\d+\.log$/i.test(x)).sort()) {
    try {
      const st = statSync(path.join(dir, f))
      out.push({ file: f, size: st.size, modified: st.mtime.toISOString(), tail: tailLines(path.join(dir, f), lines) })
    } catch {
      /* bỏ qua tệp không đọc được */
    }
  }
  return out
}

/**
 * `node dist\server.mjs diag`: gói chẩn đoán khi Server KHÔNG chạy được (hoặc không mở được giao diện).
 * Mở DB ở chế độ chỉ đọc (Server đang chạy cũng không sao: WAL cho đọc song song), gom cấu hình + số liệu + đuôi các tệp log,
 * ghi ra <thư mục log>/ocean-diag-....json và in đường dẫn. Trả về mã thoát (0 = ghi được tệp).
 */
export function runOfflineDiag(cfg: DiagCfg, version: string, now = Math.floor(Date.now() / 1000), print: (s: string) => void = console.log): number {
  let report: Record<string, unknown>
  let db: InstanceType<typeof DatabaseSync> | null = null
  try {
    db = cfg.dbFile === ':memory:' ? new DatabaseSync(':memory:') : new DatabaseSync(cfg.dbFile, { readOnly: true })
    report = buildDiag({ db, cfg, version, now })
  } catch (e) {
    report = { diag: 1, generated_at: new Date(now * 1000).toISOString(), app: { version, node: process.version }, db_error: redactSecrets(String((e as Error)?.message ?? e)).slice(0, 300) }
  } finally {
    try {
      db?.close()
    } catch {
      /* đã đóng */
    }
  }
  report.offline = true
  report.log_files = logFiles(cfg.logDir)
  const dir = cfg.logDir ?? cfg.dataDir
  const file = path.join(dir, diagFileName(now, cfg.serverId || cfg.name))
  try {
    writeFileAtomic(file, `${JSON.stringify(report, null, 2)}\n`)
  } catch (e) {
    print(`Không ghi được gói chẩn đoán: ${String((e as Error)?.message ?? e)}`)
    return 1
  }
  print(`Đã ghi gói chẩn đoán: ${file}`)
  print('Gửi tệp này cho người hỗ trợ (tệp KHÔNG chứa khóa, token bot hay mã kết nối).')
  return 0
}
