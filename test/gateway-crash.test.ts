import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Gateway, fetchErrorText, isBenignNetError } from '../src/gateway/gateway'
import { tailLines } from '../src/server/diag-cli'
import { GwWatchdog, WATCH_GRACE_SEC, WATCH_START_GAP_SEC } from '../src/server/gw-watchdog'
import { createLogger } from '../src/server/log'
import { type CmdResult, type Facts, type ProbeResult, diagnose } from '../src/server/mt4-port'
import { EA_KEY, readSource } from './helpers'

/**
 * 0.2.4: Gateway sập ngày 2026-12-31 07:20Z trên VPS (gateway.log: `uncaughtException: Error: aborted at abortIncoming
 * (node:_http_server:840:17) at socketOnClose`) rồi nằm im (tác vụ Ready), EA MT4 báo `Gateway loi, HTTP=-1 err=5203` mỗi 5 phút.
 * Nguyên nhân: EA (WebRequest hết timeout, hoặc IP Helper cắt cổng 80) đóng kết nối khi Gateway đang đọc thân yêu cầu; `for await (req)`
 * ném `aborted`, hàm xử lý async bị từ chối không ai bắt, Node đổi thành uncaughtException và main.ts thoát mã 1; tác vụ chạy thẳng node.exe
 * nên không ai bật lại. Test ở đây tái hiện đúng lỗi đó và khóa ba lớp sửa.
 */

const quiet = { debug() {}, info() {}, warn() {}, error() {} }
const okReply = () => new Response(JSON.stringify({ now: 1000, signals: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = net.createServer()
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port
      s.close(() => resolve(p))
    })
  })

/** Gửi đầu yêu cầu POST + một phần thân (Content-Length lớn hơn phần gửi), rồi cắt kết nối: đúng như EA bỏ đi giữa chừng. */
function abortMidBody(port: number, url = '/v1/poll', sendMs = 80): Promise<void> {
  return new Promise((resolve) => {
    const body = 'login=900001\nserver=Demo\nacks='
    const s = net.connect(port, '127.0.0.1', () => {
      s.write(`POST ${url} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: text/plain\r\nContent-Length: ${body.length + 500}\r\n\r\n${body}`)
      setTimeout(() => {
        s.destroy()
        resolve()
      }, sendMs)
    })
    s.on('error', () => resolve())
  })
}

/** Gửi đủ yêu cầu rồi cắt kết nối trong lúc Gateway còn chờ Server (EA hết timeout 500 ms / 1500 ms). */
function abortWhileWaiting(port: number, waitMs = 150): Promise<void> {
  return new Promise((resolve) => {
    const body = 'login=900001\nserver=Demo\nacks='
    const s = net.connect(port, '127.0.0.1', () => {
      s.write(`POST /v1/poll HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: text/plain\r\nContent-Length: ${body.length}\r\n\r\n${body}`)
      setTimeout(() => {
        s.destroy()
        resolve()
      }, waitMs)
    })
    s.on('error', () => resolve())
  })
}

const getStatus = (port: number): Promise<{ status: number; json: Record<string, unknown> }> =>
  new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/v1/status', method: 'GET', headers: { host: `127.0.0.1:${port}` } }, (res) => {
      let t = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => (t += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(t) }))
    })
    r.on('error', reject)
    r.end()
  })

describe('Gateway: EA đóng kết nối giữa chừng không làm tắt Gateway', () => {
  let gw: Gateway | null = null
  const crashes: unknown[] = []
  const onCrash = (e: unknown) => crashes.push(e)
  afterEach(() => {
    gw?.stop()
    gw = null
    process.off('uncaughtException', onCrash)
    process.off('unhandledRejection', onCrash)
    crashes.length = 0
  })

  const start = async (fetchFn: typeof fetch) => {
    process.on('uncaughtException', onCrash)
    process.on('unhandledRejection', onCrash)
    gw = new Gateway({ port: 0, serverUrl: 'http://server.test', key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 2500 }, fetchFn, undefined, quiet)
    gw.wantPort = 0
    await gw.ensureListening()
    return gw.listeningPort
  }

  it('cắt kết nối khi Gateway đang đọc thân yêu cầu (lỗi "aborted" của VPS): không có uncaughtException, Gateway trả lời tiếp', async () => {
    const port = await start(async () => okReply())
    for (let i = 0; i < 5; i++) await abortMidBody(port)
    await sleep(100)
    expect(crashes).toEqual([])
    const st = await getStatus(port)
    expect(st.status).toBe(200)
    expect(st.json.ok).toBe(true)
    expect(Number(st.json.aborted)).toBeGreaterThanOrEqual(5)
    expect(st.json.handlerErrors).toBe(0)
  })

  it('cắt kết nối khi Gateway đang chờ Server trả lời (Server chậm hơn timeout của EA): không ghi vào socket đã đóng, chạy tiếp', async () => {
    const port = await start(async () => {
      await sleep(400)
      return okReply()
    })
    await abortWhileWaiting(port)
    await sleep(500)
    expect(crashes).toEqual([])
    expect((await getStatus(port)).status).toBe(200)
    // Yêu cầu bình thường sau đó vẫn phục vụ được.
    const r = await fetch(`http://127.0.0.1:${port}/v1/poll`, { method: 'POST', body: 'login=900001\nserver=Demo\nacks=' })
    expect(r.status).toBe(200)
    expect(await r.text()).toContain('OK')
  })

  it('/v1/status báo pid, giờ chạy, lần chạy và mã thoát lần trước (vòng giám sát truyền vào)', async () => {
    const port = await start(async () => okReply())
    const j = (await getStatus(port)).json
    expect(j.pid).toBe(process.pid)
    expect(typeof j.uptimeSec).toBe('number')
    expect(j.run).toBeGreaterThanOrEqual(1)
  })
})

describe('phân loại lỗi và mô tả lỗi fetch', () => {
  it('lỗi kết nối EA là "bình thường", lỗi lập trình thì không', () => {
    const aborted = Object.assign(new Error('aborted'), { code: 'ECONNRESET' })
    expect(isBenignNetError(aborted)).toBe(true)
    expect(isBenignNetError(new Error('aborted'))).toBe(true)
    expect(isBenignNetError(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).toBe(true)
    expect(isBenignNetError(Object.assign(new Error('x'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }))).toBe(true)
    expect(isBenignNetError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(false)
    expect(isBenignNetError(Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' }))).toBe(false)
    expect(isBenignNetError(null)).toBe(false)
    expect(isBenignNetError('aborted')).toBe(false)
  })

  it('"fetch failed" kèm nguyên nhân thật (ECONNREFUSED: Server không chạy / chưa lên)', () => {
    expect(fetchErrorText(new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8090'), { code: 'ECONNREFUSED' }) }))).toBe('fetch failed (ECONNREFUSED)')
    expect(fetchErrorText(new TypeError('fetch failed', { cause: new Error('other side closed') }))).toBe('fetch failed (other side closed)')
    expect(fetchErrorText(new Error('The operation was aborted due to timeout'))).toBe('The operation was aborted due to timeout')
  })

  it('Server tắt: EA hỏi 4 lần/giây nhưng log "ping lỗi" chỉ một dòng mỗi 10 giây, kèm số lần lặp', async () => {
    const warns: string[] = []
    let ms = 1_000_000
    const g = new Gateway(
      { port: 0, serverUrl: 'http://server.test', key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 100 },
      async () => {
        throw new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) })
      },
      undefined,
      { ...quiet, warn: (m: string) => warns.push(m) },
      () => ms,
    )
    for (let i = 0; i < 20; i++) {
      await g.handlePing('login=900001\nserver=Demo\nacks=')
      ms += 250
    }
    expect(warns).toHaveLength(1)
    expect(warns[0]).toContain('fetch failed (ECONNREFUSED)')
    ms += 10_000
    await g.handlePing('login=900001\nserver=Demo\nacks=')
    expect(warns).toHaveLength(2)
    expect(warns[1]).toContain('lặp thêm 19 lần')
    expect(g.lastError).toBe('server: fetch failed (ECONNREFUSED)')
  })
})

/**
 * Dừng tiến trình con và CHỜ nó thoát hẳn rồi mới dọn thư mục tạm. Windows không cho xóa thư mục khi còn tiến trình mở tệp trong đó
 * (gateway.log) hoặc đang dùng nó làm thư mục làm việc: rmSync báo EBUSY (lỗi CI Windows của bản 0.2.4 ngày 2026-12-31, khi test còn
 * chạy qua `tsx` CLI: kill() chỉ giết tiến trình tsx, tiến trình node con của nó vẫn sống giữ tệp log và cổng).
 */
async function stopChild(c: ChildProcess | null): Promise<void> {
  if (!c || c.exitCode !== null || c.signalCode !== null) return
  const gone = new Promise<void>((r) => c.once('exit', () => r()))
  c.kill()
  await Promise.race([gone, sleep(5000)])
  if (c.exitCode === null && c.signalCode === null) {
    c.kill('SIGKILL')
    await Promise.race([gone, sleep(5000)])
  }
}

/** Dọn thư mục tạm: thử lại vài lần (Windows nhả khóa tệp chậm), vẫn khóa thì bỏ qua (thư mục tạm, không phải kết quả test). */
function cleanDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (e) {
    if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
  }
}

describe('tiến trình Gateway thật (src/gateway/main.ts)', () => {
  let child: ChildProcess | null = null
  let dir = ''
  let cwd = ''
  afterEach(async () => {
    await stopChild(child)
    child = null
    for (const d of [dir, cwd]) if (d) cleanDir(d)
    dir = ''
    cwd = ''
  })

  it('EA cắt kết nối giữa chừng nhiều lần: tiến trình KHÔNG thoát (trước 0.2.4 thoát mã 1), log ghi lần chạy lại từ vòng giám sát', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-gwcrash-'))
    // Thư mục làm việc riêng (không phải thư mục log), để log và cwd không cùng khóa một thư mục.
    cwd = mkdtempSync(path.join(os.tmpdir(), 'ocean-gwcwd-'))
    const port = await freePort()
    // MỘT tiến trình node nạp tsx bằng --import (không qua `tsx` CLI, vốn chạy thêm một tiến trình node con mà kill() không giết trên Windows).
    const loader = pathToFileURL(path.resolve('node_modules', 'tsx', 'dist', 'loader.mjs')).href
    child = spawn(process.execPath, ['--import', loader, path.resolve('src/gateway/main.ts')], {
      cwd,
      env: { ...process.env, OCEAN_SERVER_URL: 'http://127.0.0.1:1', OCEAN_EA_KEY: EA_KEY, OCEAN_GW_PORT: String(port), OCEAN_LOG_DIR: dir, OCEAN_GW_RUN: '3', OCEAN_GW_LAST_EXIT: '1', OCEAN_ENV_FILE: path.join(dir, 'none.env') },
      stdio: 'ignore',
    })
    let exited: number | null | undefined
    child.on('exit', (c) => (exited = c))
    // Chờ Gateway mở cổng.
    let up = false
    for (let i = 0; i < 100 && !up; i++) {
      await sleep(150)
      up = await getStatus(port).then(() => true, () => false)
    }
    expect(up).toBe(true)
    for (let i = 0; i < 5; i++) await abortMidBody(port, i % 2 ? '/v1/ping' : '/v1/poll')
    await sleep(500)
    expect(exited).toBeUndefined()
    const st = await getStatus(port)
    expect(st.json.run).toBe(3)
    expect(st.json.lastExit).toBe(1)
    expect(Number(st.json.aborted)).toBeGreaterThanOrEqual(5)
    const log = readFileSync(path.join(dir, 'gateway.log'), 'utf8')
    expect(log).toContain('Gateway chạy lại lần 3 (lần trước thoát mã 1)')
    expect(log).not.toContain('uncaughtException')
    // Tệp log mới có BOM UTF-8 (PowerShell 5 Get-Content đọc đúng tiếng Việt).
    expect(log.charCodeAt(0)).toBe(0xfeff)
  }, 40_000)
})

describe('vòng giám sát run-gateway.cmd và bộ cài', () => {
  const inst = readSource('scripts/install-gateway.ps1')
  it('tác vụ chạy run-gateway.cmd (không chạy thẳng node.exe), vòng lặp bật lại sau 5 giây, truyền lần chạy + mã thoát', () => {
    expect(inst).toContain('New-ScheduledTaskAction -Execute "$InstallDir\\run-gateway.cmd"')
    expect(inst).not.toContain("-Argument 'gateway.mjs'")
    const cmd = inst.slice(inst.indexOf("@'\n@echo off"), inst.indexOf("'@ | Set-Content -Encoding ASCII \"$InstallDir\\run-gateway.cmd\""))
    expect(cmd).toContain(':loop')
    expect(cmd).toContain('set /a OCEAN_GW_RUN+=1')
    expect(cmd).toContain('"%~dp0node.exe" --disable-warning=ExperimentalWarning "%~dp0gateway.mjs"')
    expect(cmd).toContain('set "OCEAN_GW_LAST_EXIT=%ERRORLEVEL%"')
    expect(cmd).toContain('ping -n 6 127.0.0.1 >nul')
    expect(cmd).toContain('goto loop')
    // cmd.exe đọc tệp theo bảng mã ANSI: nội dung phải là ASCII thuần.
    expect([...cmd].every((c) => c.charCodeAt(0) < 128)).toBe(true)
  })
  it('nâng cấp/gỡ cài tắt vòng run-gateway.cmd trước node.exe (không thì nó bật node lại và khóa tệp đang chép)', () => {
    const lib = readSource('scripts/port-lib.ps1')
    expect(lib).toContain("$loop = if ($Kind -eq 'gateway.mjs') { '*run-gateway.cmd*' } else { '*run-server.cmd*' }")
    expect(lib.indexOf("Stop-ByCommandLine 'cmd.exe'")).toBeLessThan(lib.indexOf("Stop-ByCommandLine 'node.exe'"))
    expect(readSource('scripts/uninstall.ps1')).toMatch(/run-\(server\|gateway\)\\\.cmd/)
  })
  it('main.ts: lỗi kết nối EA chỉ ghi log; lỗi lạ mới thoát; có bắt unhandledRejection', () => {
    const m = readSource('src/gateway/main.ts')
    expect(m).toContain("process.on('unhandledRejection'")
    expect(m.indexOf('isBenignNetError(e)')).toBeLessThan(m.indexOf('process.exit(1)'))
  })
})

// ---------- Server canh Gateway ----------

const probeOk = (body = '{"ok":true,"port":47860}'): ProbeResult => ({ ok: true, status: 200, gateway: true, port: 47860, body, error: '', ms: 2 })
const probeDown = (): ProbeResult => ({ ok: false, status: null, gateway: false, port: null, body: '', error: 'bị từ chối kết nối (không có gì nghe cổng này)', ms: 1 })

function rig(state: string | null, opts: { startedAt?: number; link?: { at: number; port: number; error: string }; startCode?: number } = {}) {
  let now = 10_000
  let up = false
  const calls: { id: string; args: string[] }[] = []
  const logs: string[] = []
  const runner = async (id: string, _file: string, args: string[]): Promise<CmdResult> => {
    calls.push({ id, args })
    if (id === 'gw_task_state') return state === null ? { code: 1, stdout: '', stderr: 'No MSFT_ScheduledTask objects found', ms: 5 } : { code: 0, stdout: `${state}\r\n`, stderr: '', ms: 5 }
    if (id === 'start_gateway') return { code: opts.startCode ?? 0, stdout: '', stderr: '', ms: 5 }
    return { code: 0, stdout: '', stderr: '', ms: 1 }
  }
  const w = new GwWatchdog({
    clock: () => now,
    startedAt: opts.startedAt ?? 0,
    gwPort: () => 47860,
    gwLink: () => opts.link ?? { at: 0, port: 0, error: '' },
    runner,
    probe: async () => (up ? probeOk('{"ok":true,"port":47860,"run":2,"uptimeSec":40,"lastExit":1,"aborted":3}') : probeDown()),
    platform: 'win32',
    log: { debug() {}, info: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m) },
  })
  return { w, calls, logs, adv: (s: number) => (now += s), setUp: (v: boolean) => (up = v) }
}

describe('GwWatchdog: Server tự bật lại tác vụ Gateway khi nó dừng hẳn', () => {
  it('không phải Windows: không làm gì', async () => {
    const w = new GwWatchdog({ clock: () => 1, gwPort: () => 47860, gwLink: () => ({ at: 0, port: 0, error: '' }), platform: 'linux', probe: async () => probeDown() })
    expect(await w.tick()).toBe('not_windows')
  })

  it('Gateway thông: không chạy lệnh Windows nào, nhớ lần chạy / số kết nối EA bỏ dở', async () => {
    const r = rig('Ready')
    r.setUp(true)
    expect(await r.w.tick()).toBe('ok')
    expect(r.calls).toEqual([])
    expect(r.w.view().gateway).toMatchObject({ run: 2, aborted: 3, lastExit: 1 })
  })

  it('tác vụ Ready (tình huống trên VPS 31/12): hỏng 2 lần liền thì Start-ScheduledTask, đếm và ghi log; thông lại thì báo', async () => {
    const r = rig('Ready')
    expect(await r.w.tick()).toBe('down')
    expect(r.calls).toEqual([])
    r.adv(30)
    expect(await r.w.tick()).toBe('started')
    expect(r.calls.map((c) => c.id)).toEqual(['gw_task_state', 'start_gateway'])
    expect(r.calls[1]?.args.join(' ')).toContain("Start-ScheduledTask -TaskName 'Ocean Relay Gateway'")
    expect(r.w.starts).toBe(1)
    expect(r.logs.join('\n')).toContain('Server tự bật lại tác vụ')
    // Chưa đủ 60 giây: không bật lại lần nữa.
    r.adv(30)
    expect(await r.w.tick()).toBe('cooldown')
    r.adv(WATCH_START_GAP_SEC)
    expect(await r.w.tick()).toBe('started')
    expect(r.w.starts).toBe(2)
    r.setUp(true)
    r.adv(30)
    expect(await r.w.tick()).toBe('ok')
    expect(r.logs.join('\n')).toContain('Gateway trả lời lại')
    expect(r.w.view()).toMatchObject({ ok: true, starts: 2, downSec: 0 })
  })

  it('3 phút đầu sau khi Server khởi động (bộ cài đang cài lại Gateway): chỉ quan sát', async () => {
    const r = rig('Ready', { startedAt: 10_000 })
    await r.w.tick()
    r.adv(30)
    expect(await r.w.tick()).toBe('grace')
    expect(r.calls).toEqual([])
    r.adv(WATCH_GRACE_SEC)
    expect(await r.w.tick()).toBe('started')
  })

  it('tác vụ Running (vòng giám sát đang bật lại node.exe) hoặc Disabled (người dùng tắt): không đụng', async () => {
    for (const [state, want] of [['Running', 'running'], ['Disabled', 'disabled']] as const) {
      const r = rig(state)
      await r.w.tick()
      r.adv(30)
      expect(await r.w.tick()).toBe(want)
      expect(r.calls.map((c) => c.id)).toEqual(['gw_task_state'])
    }
  })

  it('máy không có tác vụ Gateway (-NoGateway): không bật gì, 10 phút mới hỏi lại', async () => {
    const r = rig(null)
    await r.w.tick()
    r.adv(30)
    expect(await r.w.tick()).toBe('no_task')
    r.adv(30)
    expect(await r.w.tick()).toBe('no_task')
    expect(r.calls.filter((c) => c.id === 'gw_task_state')).toHaveLength(1)
  })

  it('Gateway vẫn báo về nhưng không mở được cổng: không bật lại (việc đổi cổng của người dùng)', async () => {
    const r = rig('Ready', { link: { at: 10_030, port: 0, error: 'Cổng 47860 đang bị chương trình khác dùng' } })
    await r.w.tick()
    r.adv(30)
    expect(await r.w.tick()).toBe('port_error')
    expect(r.calls).toEqual([])
  })

  it('lệnh bật lỗi: ghi ERROR, view báo lỗi', async () => {
    const r = rig('Ready', { startCode: 1 })
    await r.w.tick()
    r.adv(30)
    expect(await r.w.tick()).toBe('start_failed')
    expect(r.w.view().lastStart).toMatchObject({ ok: false })
  })
})

describe('Kiểm tra kết nối MT4: gọi tên "Gateway không chạy" và hiện Server canh Gateway', () => {
  const probe = (over: Partial<ProbeResult> = {}): ProbeResult => ({ ok: true, status: 200, gateway: true, port: 47860, body: '{"ok":true,"port":47860}', error: '', ms: 3, ...over })
  const RULE = { listenAddress: '127.0.0.1', listenPort: 80, connectAddress: '127.0.0.1', connectPort: 47860 }
  const facts = (over: Partial<Facts> = {}): Facts => ({
    windows: true, gwPort: 47860, gwReportAgoSec: 5, gwError: '', direct: probe(), via80: probe(), rules: [RULE],
    svc: { state: 'Running', start: 'Auto', pid: 924 }, listeners80: [{ address: '127.0.0.1', port: 80, pid: 924 }],
    procs: [{ pid: 924, name: 'svchost.exe', services: ['iphlpsvc'] }], mt4: [], ...over,
  })

  it('Gateway chết, rule cổng 80 vẫn đúng: lỗi gateway_down (không phải rule), nói rõ err=5203 và Server sẽ tự bật lại', () => {
    const v = diagnose(facts({ direct: probeDown(), via80: probeDown(), gwReportAgoSec: 4000, watch: { active: true, starts: 0, lastStart: null, taskState: 'Ready', downSec: 70 } }))
    expect(v.code).toBe('gateway_down')
    expect(v.title).toBe('Gateway không chạy')
    expect(v.detail).toContain('err=5203')
    expect(v.detail).toContain('Server cũng tự bật lại')
    expect(v.fix).toEqual(['start_gateway', 'wait'])
    expect(v.checks.find((c) => c.id === 'gwwatch')?.text).toContain('tác vụ Ocean Relay Gateway: Ready')
  })

  it('Gateway thông nhưng từng tự chạy lại: dòng Gateway vàng, ghi số lần, mã thoát, kết nối EA bỏ dở', () => {
    const v = diagnose(facts({ direct: probe({ body: '{"ok":true,"port":47860,"run":3,"uptimeSec":125,"lastExit":1,"aborted":7}' }), watch: { active: true, starts: 1, lastStart: { agoSec: 300, ok: true, out: '' }, taskState: 'Ready', downSec: 0 } }))
    expect(v.ok).toBe(true)
    const g = v.checks.find((c) => c.id === 'gateway')
    expect(g?.state).toBe('warn')
    expect(g?.text).toContain('đã tự chạy lại 2 lần (lần trước thoát mã 1)')
    expect(g?.text).toContain('EA bỏ dở 7 kết nối')
    expect(v.checks.find((c) => c.id === 'gwwatch')).toMatchObject({ state: 'warn' })
    expect(v.checks.find((c) => c.id === 'gwwatch')?.text).toContain('đã tự bật lại tác vụ 1 lần')
  })
})

describe('log có BOM UTF-8', () => {
  it('tệp mới bắt đầu bằng đúng một BOM; đọc đuôi log bỏ BOM', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-bom-'))
    try {
      const log = createLogger('info', dir, 'gateway')
      log.warn('ping lỗi: thử')
      log.info('dòng hai')
      const t = readFileSync(path.join(dir, 'gateway.log'), 'utf8')
      expect(t.charCodeAt(0)).toBe(0xfeff)
      expect(t.split('\uFEFF')).toHaveLength(2)
      expect(tailLines(path.join(dir, 'gateway.log'), 5)[0]).toMatch(/^\d{4}-/)
      // Tệp cũ không có BOM: không chèn BOM vào giữa tệp.
      writeFileSync(path.join(dir, 'server.log'), 'cũ\n')
      createLogger('info', dir, 'server').info('mới')
      expect(readFileSync(path.join(dir, 'server.log'), 'utf8')).not.toContain('\uFEFF')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
