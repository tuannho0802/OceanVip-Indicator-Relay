// Script PowerShell của bộ cài phải chạy được trên Windows Server 2012 R2 (PowerShell 4.0, .NET 4.5) lẫn Windows mới,
// kiểm quyền đúng khi chạy bằng SYSTEM (Server và trình cập nhật chạy bằng SYSTEM), và báo lỗi tiếng Việt không vỡ chữ.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { launchErrorText } from '../src/server/updater.js'

const SCRIPTS = path.resolve(__dirname, '..', 'scripts')
const ps1 = readdirSync(SCRIPTS).filter((f) => f.endsWith('.ps1'))
const read = (f: string) => readFileSync(path.join(SCRIPTS, f))
const text = (f: string) => read(f).toString('utf8').replace(/^\uFEFF/, '')

/** pwsh (PowerShell 7) để chạy thử; không có thì bỏ qua phần chạy thật (CI Ubuntu/Windows của GitHub có sẵn). */
function findPwsh(): string | null {
  for (const c of [process.env.OCEAN_PWSH, 'pwsh'].filter(Boolean) as string[]) {
    const r = spawnSync(c, ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8', timeout: 60_000 })
    if (r.status === 0 && Number(r.stdout.trim()) >= 7) return c
  }
  return null
}
const PWSH = findPwsh()

describe('script PowerShell chạy được trên Windows Server 2012 R2', () => {
  it('có các script cần kiểm', () => {
    expect(ps1).toEqual(expect.arrayContaining(['update-apply.ps1', 'install-server.ps1', 'install-gateway.ps1']))
  })

  it.each(ps1)('%s: có chữ không phải ASCII thì phải lưu UTF-8 có BOM (PowerShell 4/5 đọc tệp không BOM theo ANSI, chữ Việt vỡ)', (f) => {
    const b = read(f)
    const hasBom = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf
    // eslint-disable-next-line no-control-regex
    if (/[^\x00-\x7f]/.test(text(f))) expect(hasBom).toBe(true)
  })

  it.each(ps1)('%s: không kiểm quyền bằng tên (IsInRole("Administrator") là tài khoản người dùng, sai với SYSTEM)', (f) => {
    expect(text(f)).not.toMatch(/\.IsInRole\(\s*['"]/)
    expect(text(f)).not.toMatch(/IsInRole\(\s*\[Security\.Principal\.WindowsBuiltInRole\]/) // dùng SID, rõ ràng hơn
  })

  it.each(['update-apply.ps1', 'install-server.ps1', 'install-gateway.ps1'])('%s: kiểm quyền theo SID SYSTEM + nhóm Administrators', (f) => {
    const s = text(f)
    expect(s).toContain("'S-1-5-18'")
    expect(s).toContain("SecurityIdentifier 'S-1-5-32-544'")
  })

  const PS5_ONLY: [RegExp, string][] = [
    [/::new\(/, '::new() cần PowerShell 5'],
    [/ToUnixTime(Milli)?Seconds/, 'DateTimeOffset.ToUnixTime* cần .NET 4.6'],
    [/-NoNewline\b/, '-NoNewline cần PowerShell 5'],
    [/\b(Expand|Compress)-Archive\b/, '*-Archive cần PowerShell 5'],
    [/utf8NoBOM/i, 'utf8NoBOM chỉ có ở PowerShell 6+'],
    [/-AsHashtable\b/, '-AsHashtable cần PowerShell 6'],
    [/^\s*using\s+namespace\b/m, 'using namespace cần PowerShell 5'],
    [/^\s*class\s+\w+/m, 'class cần PowerShell 5'],
    [/\bNew-TemporaryFile\b/, 'New-TemporaryFile cần PowerShell 5'],
    [/\bGet-Clipboard\b/, 'Get-Clipboard cần PowerShell 5'],
  ]
  it.each(ps1)('%s: không dùng lệnh chỉ có từ PowerShell 5/.NET 4.6', (f) => {
    const s = text(f)
    for (const [re, why] of PS5_ONLY) expect(re.test(s), `${f}: ${why}`).toBe(false)
  })

  it.each(ps1)('%s: Invoke-RestMethod/Invoke-WebRequest có -UseBasicParsing (PowerShell 4 chạy bằng SYSTEM không có IE)', (f) => {
    for (const line of text(f).split(/\r?\n/)) {
      for (const m of line.matchAll(/Invoke-(RestMethod|WebRequest)\b[^|;)}]*/g)) expect(m[0], `${f}: ${line.trim()}`).toContain('-UseBasicParsing')
    }
  })

  it.each(['check-vps.ps1', 'test-alert.ps1'])('%s: gọi HTTPS thì bật TLS 1.2 (PowerShell 4 mặc định chưa có)', (f) => {
    expect(text(f)).toMatch(/SecurityProtocol\s*=\s*\[Net\.ServicePointManager\]::SecurityProtocol\s+-bor\s+3072/)
  })

  it('update-apply.ps1: lỗi được bắt và ghi một dòng ASCII cho Server, không để PowerShell in "At ...char:" kèm chữ vỡ', () => {
    const s = text('update-apply.ps1')
    expect(s).toMatch(/\[Console\]::OutputEncoding\s*=\s*New-Object Text\.UTF8Encoding/)
    expect(s).toContain("'OCEAN-ERROR: \"'")
    // kiểm quyền nằm trong try, lỗi đi qua Write-OceanError
    const tryAt = s.indexOf('\ntry {')
    expect(tryAt).toBeGreaterThan(0)
    expect(s.indexOf('Test-OceanAdmin)')).toBeGreaterThan(tryAt)
    expect(s).toMatch(/catch \{\s*\n\s*\$msg = \$_\.Exception\.Message\s*\n\s*Write-OceanError \$msg/)
  })
})

describe('launchErrorText: lý do lỗi từ stderr của update-apply.ps1', () => {
  it('giải dòng OCEAN-ERROR về đúng chữ tiếng Việt', () => {
    const err = 'OCEAN-ERROR: "Tr\\u00ecnh c\\u1eadp nh\\u1eadt ph\\u1ea3i ch\\u1ea1y b\\u1eb1ng SYSTEM ho\\u1eb7c quy\\u1ec1n Administrator (\\u0111ang l\\u00e0 NT AUTHORITY\\\\SYSTEM)."\r\n'
    expect(launchErrorText(err)).toBe('Trình cập nhật phải chạy bằng SYSTEM hoặc quyền Administrator (đang là NT AUTHORITY\\SYSTEM).')
  })

  it('có dòng OCEAN-ERROR thì bỏ phần PowerShell tự in thêm', () => {
    const err = 'Write-Error noise\r\nOCEAN-ERROR: "job.json thi\\u1ebfu sha256"\r\nAt C:\\x.ps1:5 char:3\r\n'
    expect(launchErrorText(err)).toBe('job.json thiếu sha256')
  })

  it('stderr của bản 0.1.5 (chữ đã vỡ): giữ dòng đầu, bỏ vị trí "At C:\\...char:129"', () => {
    const old =
      "C?n quy?n Administrator/SYSTEM.\r\nAt C:\\Program Files\\OceanRelay\\scripts\\update-apply.ps1:16 char:129\r\n+ ... sInRole('Administrator')) { throw 'C?n quy?n Administrator/SYSTEM.' }\r\n+                                ~~~~\r\n    + CategoryInfo          : OperationStopped: (C?n quy?n Administrator/SYSTEM.:String) [], RuntimeException\r\n"
    expect(launchErrorText(old)).toBe('C?n quy?n Administrator/SYSTEM.')
    expect(launchErrorText('Lỗi gì đó At C:\\a\\update-apply.ps1:16 char:129 + ...')).toBe('Lỗi gì đó')
  })

  it('rỗng hoặc dòng OCEAN-ERROR hỏng', () => {
    expect(launchErrorText('')).toBe('')
    expect(launchErrorText('OCEAN-ERROR: "\\uZZZZ"\nfallback')).toBe('OCEAN-ERROR: "\\uZZZZ"')
  })
})

describe.skipIf(!PWSH)('update-apply.ps1 chạy thật bằng pwsh', () => {
  const pwsh = PWSH as string
  const run = (args: string[], input?: string) =>
    spawnSync(pwsh, ['-NoProfile', '-NonInteractive', ...args], { encoding: 'utf8', timeout: 120_000, input })

  it.each(ps1)('%s: cú pháp hợp lệ', (f) => {
    const p = path.join(SCRIPTS, f).replace(/'/g, "''")
    const r = run(['-Command', `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${p}', [ref]$null, [ref]$e); $e.Count`])
    expect(r.stdout.trim()).toBe('0')
  })

  /** Lấy đúng các hàm trong update-apply.ps1 (theo AST) rồi chạy thử, không chạy phần còn lại của script. */
  function callFns(body: string) {
    const dir = mkdtempSync(path.join(tmpdir(), 'ocean-ps-'))
    const harness = path.join(dir, 'h.ps1')
    const src = path.join(SCRIPTS, 'update-apply.ps1').replace(/'/g, "''")
    writeFileSync(
      harness,
      '\uFEFF' +
        `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${src}', [ref]$null, [ref]$null)\n` +
        `foreach ($f in $ast.FindAll({ param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -in 'Write-OceanError', 'Get-UnixMs' }, $true)) { . ([scriptblock]::Create($f.Extent.Text)) }\n` +
        body,
    )
    return run(['-File', harness])
  }

  it('Write-OceanError: một dòng toàn ASCII, Server giải ra đúng chữ Việt (cả \\ và ")', () => {
    const msg = 'Cần quyền Administrator/SYSTEM: "C:\\Program Files\\OceanRelay" – đổi tên được ✓'
    const r = callFns(`Write-OceanError '${msg.replace(/'/g, "''")}'\n`)
    expect(r.status).toBe(0)
    const line = r.stderr.split(/\r?\n/).find((l) => l.startsWith('OCEAN-ERROR: '))
    expect(line).toBeTruthy()
    // eslint-disable-next-line no-control-regex
    expect(line).toMatch(/^[\x20-\x7e]+$/)
    expect(launchErrorText(r.stderr)).toBe(msg)
  })

  it('Get-UnixMs: đúng mốc thời gian (không cần .NET 4.6)', () => {
    const before = Date.now()
    const r = callFns('Get-UnixMs\n')
    expect(r.status).toBe(0)
    const v = Number(r.stdout.trim())
    expect(v).toBeGreaterThanOrEqual(before - 2000)
    expect(v).toBeLessThanOrEqual(Date.now() + 2000)
  })

  it('lỗi ở chế độ Launch: thoát mã 1 kèm dòng OCEAN-ERROR, không phải lỗi PowerShell thô', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ocean-job-'))
    const r = run(['-File', path.join(SCRIPTS, 'update-apply.ps1'), '-Mode', 'Launch', '-Job', path.join(dir, 'khong-co.json')])
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/OCEAN-ERROR: "/)
    const why = launchErrorText(r.stderr)
    expect(why.length).toBeGreaterThan(0)
    expect(why).not.toMatch(/char:\d+/)
  })
})
