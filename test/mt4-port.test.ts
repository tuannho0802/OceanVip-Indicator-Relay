import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import {
  AUTO_FIX_GAP_SEC,
  type CmdResult,
  type Facts,
  Mt4Port,
  type ProbeResult,
  type Runner,
  diagnose,
  httpProbe,
  netstatLinesFor,
  parseNetstatListeners,
  parsePortproxy,
  parseSvcJson,
  stepCmd,
  svcScript,
} from '../src/server/mt4-port'
import { nullLogger } from '../src/server/log'
import { SetupController } from '../src/server/setup'
import { EA_KEY, baseCfg } from './helpers'
import { closePages, trackPage } from './dom'

// ---------- Đầu ra Windows thật (chép từ VPS Windows Server 2012 R2 ngày 2026-12-31) và bản dịch ----------

const NETSH_EN = `
Listen on ipv4:             Connect to ipv4:

Address         Port        Address         Port
--------------- ----------  --------------- ----------
127.0.0.1       80          127.0.0.1       47860

`
const NETSH_VI = `
Nghe trên ipv4:             Kết nối tới ipv4:

Địa chỉ         Cổng        Địa chỉ         Cổng
--------------- ----------  --------------- ----------
127.0.0.1       80          127.0.0.1       47800
0.0.0.0         8443        10.0.0.5        443
`
const NETSTAT_EN = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       700
  TCP    127.0.0.1:80           0.0.0.0:0              LISTENING       924
  TCP    127.0.0.1:8090         0.0.0.0:0              LISTENING       3120
  TCP    127.0.0.1:47860        0.0.0.0:0              LISTENING       3388
  TCP    127.0.0.1:47860        127.0.0.1:51234        ESTABLISHED     3388
  TCP    127.0.0.1:51234        127.0.0.1:80           ESTABLISHED     5004
`
// Windows tiếng Việt / tiếng Đức: chữ trạng thái khác, cột địa chỉ giống nhau.
const NETSTAT_VI = `
Kết nối đang hoạt động

  Giao thức  Địa chỉ cục bộ        Địa chỉ ngoài          Trạng thái      PID
  TCP    0.0.0.0:80             0.0.0.0:0              ĐANG NGHE       4
  TCP    [::]:80                [::]:0                 ĐANG NGHE       4
  TCP    10.0.0.2:80            203.0.113.9:443        ĐÃ THIẾT LẬP    4
`
const NETSTAT_DE = `  TCP    127.0.0.1:80           0.0.0.0:0              ABHÖREN         1888\n`

const SVC_JSON = '{"svc":{"state":"Running","start":"Auto","pid":924},"procs":{"pid":924,"name":"svchost.exe","services":["iphlpsvc","WinHttpAutoProxySvc"]}}'

describe('đọc đầu ra lệnh Windows', () => {
  it('netsh portproxy: tiếng Anh và tiếng Việt, bỏ dòng tiêu đề/gạch', () => {
    expect(parsePortproxy(NETSH_EN)).toEqual([{ listenAddress: '127.0.0.1', listenPort: 80, connectAddress: '127.0.0.1', connectPort: 47860 }])
    expect(parsePortproxy(NETSH_VI)).toEqual([
      { listenAddress: '127.0.0.1', listenPort: 80, connectAddress: '127.0.0.1', connectPort: 47800 },
      { listenAddress: '0.0.0.0', listenPort: 8443, connectAddress: '10.0.0.5', connectPort: 443 },
    ])
    expect(parsePortproxy('')).toEqual([])
    expect(parsePortproxy(NETSH_EN.replace(/\n/g, '\r\n'))).toHaveLength(1)
  })

  it('netstat: nhận socket đang nghe theo địa chỉ đầu kia 0.0.0.0:0, mọi ngôn ngữ', () => {
    expect(parseNetstatListeners(NETSTAT_EN, 80)).toEqual([{ address: '127.0.0.1', port: 80, pid: 924 }])
    expect(parseNetstatListeners(NETSTAT_EN, 47860)).toEqual([{ address: '127.0.0.1', port: 47860, pid: 3388 }])
    expect(parseNetstatListeners(NETSTAT_VI, 80)).toEqual([
      { address: '0.0.0.0', port: 80, pid: 4 },
      { address: '[::]', port: 80, pid: 4 },
    ])
    expect(parseNetstatListeners(NETSTAT_DE, 80)).toEqual([{ address: '127.0.0.1', port: 80, pid: 1888 }])
    // Kết nối đang mở tới cổng 80 (đầu kia là :80) không phải người nghe.
    expect(parseNetstatListeners('  TCP    127.0.0.1:51234        127.0.0.1:80           ESTABLISHED     5004', 80)).toEqual([])
    expect(netstatLinesFor(NETSTAT_EN, [80])).toHaveLength(2)
  })

  it('JSON dịch vụ: procs một phần tử (PowerShell gỡ mảng), BOM, rác trước JSON, hỏng', () => {
    expect(parseSvcJson(SVC_JSON)).toEqual({ svc: { state: 'Running', start: 'Auto', pid: 924 }, procs: [{ pid: 924, name: 'svchost.exe', services: ['iphlpsvc', 'WinHttpAutoProxySvc'] }] })
    expect(parseSvcJson(`\uFEFF${'{"svc":null,"procs":[{"pid":4,"name":"System","services":"x"},{"pid":9,"name":"nginx.exe","services":[]}]}'}`)).toEqual({
      svc: null,
      procs: [
        { pid: 4, name: 'System', services: ['x'] },
        { pid: 9, name: 'nginx.exe', services: [] },
      ],
    })
    expect(parseSvcJson('WARNING: abc\r\n{"svc":{"state":"Stopped","start":"Disabled","pid":0},"procs":[]}')?.svc).toEqual({ state: 'Stopped', start: 'Disabled', pid: 0 })
    expect(parseSvcJson('')).toBeNull()
    expect(parseSvcJson('Get-CimInstance : lỗi')).toBeNull()
  })

  it('script đọc dịch vụ chỉ chứa PID là số (không chèn được gì)', () => {
    const s = svcScript([924, 4, -1, 1.5, Number.NaN] as number[])
    expect(s).toContain('@(924,4)')
    expect(s).not.toContain('NaN')
  })
})

// ---------- Quyết định ----------

const probe = (over: Partial<ProbeResult> = {}): ProbeResult => ({ ok: true, status: 200, gateway: true, port: 47860, body: '{"ok":true,"port":47860}', error: '', ms: 3, ...over })
const down = (error = 'bị từ chối kết nối (không có gì nghe cổng này)'): ProbeResult => ({ ok: false, status: null, gateway: false, port: null, body: '', error, ms: 2 })
const RULE = { listenAddress: '127.0.0.1', listenPort: 80, connectAddress: '127.0.0.1', connectPort: 47860 }
const facts = (over: Partial<Facts> = {}): Facts => ({
  windows: true,
  gwPort: 47860,
  gwReportAgoSec: 5,
  gwError: '',
  direct: probe(),
  via80: probe(),
  rules: [RULE],
  svc: { state: 'Running', start: 'Auto', pid: 924 },
  listeners80: [{ address: '127.0.0.1', port: 80, pid: 924 }],
  procs: [{ pid: 924, name: 'svchost.exe', services: ['iphlpsvc'] }],
  mt4: [{ tid: '•••504@Broker-Live', online: true, lastSeenAgoSec: 2 }],
  ...over,
})

describe('diagnose: tách đúng từng lỗi', () => {
  it('thông: ok, không cần sửa; MT4 online thì không nhắc việc trong MT4', () => {
    const v = diagnose(facts())
    expect(v).toMatchObject({ code: 'ok', ok: true, fix: null })
    expect(v.mt4Todo).toEqual([])
    expect(v.checks.every((c) => c.state === 'ok')).toBe(true)
  })

  it('thông nhưng MT4 chưa online: nhắc Allow WebRequest + InpGateway', () => {
    const v = diagnose(facts({ mt4: [] }))
    expect(v.ok).toBe(true)
    expect(v.mt4Todo.join(' ')).toContain('http://127.0.0.1')
    expect(v.mt4Todo.join(' ')).toContain('InpGateway')
  })

  it('thông mà IP Helper để Manual: vẫn ok, đề nghị đặt Auto (không tự làm)', () => {
    const v = diagnose(facts({ svc: { state: 'Running', start: 'Manual', pid: 924 } }))
    expect(v).toMatchObject({ code: 'ok', ok: true, fix: ['enable_iphlp'], auto: false })
  })

  it('đúng ca ngày 2026-12-31: rule có, svchost 924 nghe 127.0.0.1:80, Gateway 200, mà cổng 80 "Unable to connect" → rule chết', () => {
    const v = diagnose(facts({ via80: down('kết nối bị cắt (ECONNRESET)') }))
    expect(v.code).toBe('rule_dead')
    expect(v.fix).toEqual(['delete', 'restart_iphlp', 'wait', 'add', 'restart_iphlp', 'wait'])
    expect(v.auto).toBe(true)
    expect(v.checks.find((c) => c.id === 'port80')?.state).toBe('ok')
    expect(v.mt4Todo.length).toBeGreaterThan(0)
  })

  it('Gateway tắt: báo Gateway, sửa = bật lại tác vụ Gateway', () => {
    const v = diagnose(facts({ direct: down(), via80: down(), gwReportAgoSec: null }))
    expect(v).toMatchObject({ code: 'gateway_down', fix: ['start_gateway', 'wait'], auto: true })
  })

  it('Gateway không mở được cổng của nó: không tự sửa, chỉ cách đổi cổng', () => {
    const v = diagnose(facts({ direct: down(), via80: down(), gwError: 'EADDRINUSE 47860' }))
    expect(v).toMatchObject({ code: 'gateway_port_error', fix: null, auto: false })
    expect(v.manual).toContain('Cổng Gateway')
  })

  it('rule trỏ cổng cũ (đổi Cổng Gateway mà chưa chạy lại lệnh) → trỏ lại', () => {
    const v = diagnose(facts({ via80: down(), rules: parsePortproxy(NETSH_VI) }))
    expect(v.code).toBe('rule_wrong_target')
    expect(v.fix).toEqual(['delete', 'add', 'restart_iphlp', 'wait'])
    expect(v.checks.find((c) => c.id === 'rule')?.text).toContain('47800')
  })

  it('rule trỏ sai mà địa chỉ nghe lạ: không tự gỡ', () => {
    const v = diagnose(facts({ via80: down(), rules: [{ listenAddress: '*', listenPort: 80, connectAddress: '127.0.0.1', connectPort: 1 }] }))
    expect(v).toMatchObject({ code: 'rule_wrong_target', fix: null })
  })

  it('chưa có rule: cài mới (add + khởi động lại IP Helper)', () => {
    const v = diagnose(facts({ via80: down(), rules: [], listeners80: [], mt4: [] }))
    expect(v).toMatchObject({ code: 'rule_missing', fix: ['add', 'restart_iphlp', 'wait'], auto: true })
  })

  it('cổng 80 bị IIS/HTTP.sys (PID 4) giữ: nói tên, không tự sửa', () => {
    const v = diagnose(facts({ via80: probe({ ok: false, status: 404, gateway: false, body: '<html>IIS</html>' }), rules: [], listeners80: parseNetstatListeners(NETSTAT_VI, 80), procs: [{ pid: 4, name: 'System', services: [] }] }))
    expect(v).toMatchObject({ code: 'port_busy', fix: null, auto: false })
    expect(v.detail).toContain('HTTP.sys')
    expect(v.checks.find((c) => c.id === 'via80')?.text).toContain('KHÔNG phải Gateway')
  })

  it('cổng 80 bị nginx giữ dù rule đúng: vẫn là port_busy, nêu tên + dịch vụ', () => {
    const v = diagnose(facts({ via80: down(), listeners80: [{ address: '0.0.0.0', port: 80, pid: 1888 }], procs: [{ pid: 1888, name: 'nginx.exe', services: ['nginx'] }] }))
    expect(v.code).toBe('port_busy')
    expect(v.detail).toContain('nginx.exe PID 1888 (dịch vụ: nginx)')
  })

  it('IP Helper dừng / bị Disabled: bật lại (Disabled thì đặt Auto trước)', () => {
    const st = diagnose(facts({ via80: down(), svc: { state: 'Stopped', start: 'Auto', pid: 0 }, listeners80: [] }))
    expect(st).toMatchObject({ code: 'svc_stopped', fix: ['start_iphlp', 'wait'], auto: true })
    const dis = diagnose(facts({ via80: down(), svc: { state: 'Stopped', start: 'Disabled', pid: 0 }, listeners80: [], rules: [] }))
    expect(dis).toMatchObject({ code: 'svc_disabled', fix: ['enable_iphlp', 'start_iphlp', 'wait', 'add', 'restart_iphlp', 'wait'] })
  })

  it('không phải Windows / không đọc được gì', () => {
    expect(diagnose(facts({ windows: false })).code).toBe('not_windows')
    expect(diagnose(facts({ via80: down(), rules: null, svc: null, listeners80: null })).code).toBe('unknown')
  })
})

describe('lệnh sửa cố định', () => {
  it('đúng tham số, cổng là số đã kiểm', () => {
    expect(stepCmd('add', 47860)?.args).toEqual(['interface', 'portproxy', 'add', 'v4tov4', 'listenaddress=127.0.0.1', 'listenport=80', 'connectaddress=127.0.0.1', 'connectport=47860'])
    expect(stepCmd('delete', 47860)?.args).toEqual(['interface', 'portproxy', 'delete', 'v4tov4', 'listenaddress=127.0.0.1', 'listenport=80'])
    expect(stepCmd('delete', 47860, '0.0.0.0')?.label).toContain('listenaddress=0.0.0.0')
    // Địa chỉ lạ không bao giờ vào lệnh.
    expect(stepCmd('delete', 47860, '1.2.3.4;calc')?.label).toContain('listenaddress=127.0.0.1 ')
    expect(stepCmd('enable_iphlp', 47860)?.args).toEqual(['config', 'iphlpsvc', 'start=', 'auto'])
    expect(stepCmd('restart_iphlp', 47860)?.args.at(-1)).toContain('Restart-Service iphlpsvc -Force')
    expect(stepCmd('start_gateway', 47860)?.args.at(-1)).toContain("Start-ScheduledTask -TaskName 'Ocean Relay Gateway'")
    expect(stepCmd('wait', 47860)).toBeNull()
    expect(() => stepCmd('add', 0)).toThrow()
    expect(() => stepCmd('add', 80.5)).toThrow()
  })
})

// ---------- Máy Windows giả: rule / IP Helper / cổng 80 thay đổi theo lệnh chạy ----------

type World = { rules: { lp: number; cp: number }[]; svcState: 'Running' | 'Stopped'; svcStart: 'Auto' | 'Manual' | 'Disabled'; dead: boolean; gateway: boolean; ran: string[]; busy80?: number }

function fakeWindows(w: World): { runner: Runner; probe: (port: number) => Promise<ProbeResult> } {
  const ok = (stdout = ''): CmdResult => ({ code: 0, stdout, stderr: '', ms: 1 })
  const runner: Runner = async (id, _file, args) => {
    const a = args.join(' ')
    if (id === 'portproxy') {
      const rows = w.rules.map((r) => `127.0.0.1       ${r.lp}          127.0.0.1       ${r.cp}`).join('\n')
      return ok(rows ? `\nListen on ipv4:             Connect to ipv4:\n\nAddress         Port        Address         Port\n--------------- ----------  --------------- ----------\n${rows}\n` : '')
    }
    if (id === 'netstat') {
      const l: string[] = []
      if (w.svcState === 'Running' && w.rules.some((r) => r.lp === 80)) l.push('  TCP    127.0.0.1:80           0.0.0.0:0              LISTENING       924')
      if (w.busy80) l.push(`  TCP    0.0.0.0:80             0.0.0.0:0              LISTENING       ${w.busy80}`)
      if (w.gateway) l.push('  TCP    127.0.0.1:47860        0.0.0.0:0              LISTENING       3388')
      return ok(l.join('\r\n'))
    }
    if (id === 'svc') return ok(JSON.stringify({ svc: { state: w.svcState, start: w.svcStart, pid: w.svcState === 'Running' ? 924 : 0 }, procs: w.svcState === 'Running' ? { pid: 924, name: 'svchost.exe', services: ['iphlpsvc'] } : [] }))
    w.ran.push(id)
    if (id === 'delete') {
      const before = w.rules.length
      w.rules = w.rules.filter((r) => r.lp !== 80)
      return before === w.rules.length ? { code: 1, stdout: 'The system cannot find the file specified.', stderr: '', ms: 1 } : ok('')
    }
    if (id === 'add') {
      const m = /connectport=(\d+)/.exec(a)
      w.rules.push({ lp: 80, cp: Number(m?.[1]) })
      return ok('')
    }
    if (id === 'restart_iphlp') {
      // Rule chết chỉ hết khi đã xóa rule rồi khởi động lại IP Helper (đúng như trên VPS 2012 R2).
      if (!w.rules.some((r) => r.lp === 80)) w.dead = false
      w.svcState = 'Running'
      return ok('')
    }
    if (id === 'start_iphlp') return w.svcStart === 'Disabled' ? { code: 1, stdout: '', stderr: 'Service cannot be started (Disabled)', ms: 1 } : ((w.svcState = 'Running'), ok(''))
    if (id === 'enable_iphlp') return (w.svcStart = 'Auto'), ok('[SC] ChangeServiceConfig SUCCESS')
    if (id === 'start_gateway') return (w.gateway = true), ok('')
    return { code: 1, stdout: '', stderr: `lệnh lạ ${id}`, ms: 1 }
  }
  const probe = async (port: number): Promise<ProbeResult> => {
    if (port === 47860) return w.gateway ? probe200() : down()
    if (w.busy80) return { ok: false, status: 404, gateway: false, port: null, body: 'IIS', error: '', ms: 1 }
    const route = w.svcState === 'Running' && !w.dead && w.rules.find((r) => r.lp === 80)
    if (!route) return down()
    return route.cp === 47860 && w.gateway ? probe200() : down('kết nối bị cắt (ECONNRESET)')
  }
  return { runner, probe }
}
const probe200 = () => probe()

const memMeta = () => {
  const m = new Map<string, string>()
  return { getMeta: (k: string) => m.get(k) ?? null, setMeta: (k: string, v: string) => void m.set(k, v) }
}

function svc(w: World, opts: { mt4?: boolean; now?: () => number } = {}) {
  const fw = fakeWindows(w)
  let t = 1_000_000
  const clock = opts.now ?? (() => t)
  const s = new Mt4Port({
    meta: memMeta(),
    log: nullLogger,
    clock,
    gwPort: () => 47860,
    gwLink: () => ({ at: clock() - 3, port: w.gateway ? 47860 : 0, error: '' }),
    mt4Terminals: () => (opts.mt4 === false ? [] : [{ tid: '•••504@B', online: !w.dead, lastSeenAgoSec: 1 }]),
    runner: fw.runner,
    probe: fw.probe,
    platform: 'win32',
    sleep: async () => undefined,
  })
  return { s, advance: (sec: number) => (t += sec) }
}

describe('Mt4Port: sửa thật trên máy giả', () => {
  it('rule chết: Sửa chạy đúng chuỗi lệnh của người dùng rồi kiểm lại thông', async () => {
    const w: World = { rules: [{ lp: 80, cp: 47860 }], svcState: 'Running', svcStart: 'Auto', dead: true, gateway: true, ran: [] }
    const { s } = svc(w)
    const fr = await s.fix('manual')
    expect(fr.before).toBe('rule_dead')
    expect(w.ran).toEqual(['delete', 'restart_iphlp', 'add', 'restart_iphlp'])
    expect(fr.fixed).toBe(true)
    expect(fr.after.verdict.code).toBe('ok')
    expect(fr.steps.map((x) => x.cmd)).toContain('netsh interface portproxy add v4tov4 listenaddress=127.0.0.1 listenport=80 connectaddress=127.0.0.1 connectport=47860')
    // Debug: có đủ đầu ra thô từng lệnh đọc.
    expect(fr.after.raw.map((r) => r.id)).toEqual(['probe_gateway', 'probe_80', 'portproxy', 'netstat', 'svc'])
  })

  it('Disabled + chưa có rule: đặt Auto, bật dịch vụ, thêm rule', async () => {
    const w: World = { rules: [], svcState: 'Stopped', svcStart: 'Disabled', dead: false, gateway: true, ran: [] }
    const { s } = svc(w)
    const fr = await s.fix('manual')
    expect(fr.before).toBe('svc_disabled')
    expect(w.ran).toEqual(['enable_iphlp', 'start_iphlp', 'add', 'restart_iphlp'])
    expect(fr.fixed).toBe(true)
  })

  it('cổng 80 bị chương trình khác giữ: không chạy lệnh nào', async () => {
    const w: World = { rules: [], svcState: 'Running', svcStart: 'Auto', dead: false, gateway: true, ran: [], busy80: 4 }
    const { s } = svc(w)
    const fr = await s.fix('manual')
    expect(fr.before).toBe('port_busy')
    expect(fr.steps).toEqual([])
    expect(w.ran).toEqual([])
  })

  it('tự kiểm: tắt / chưa dùng MT4 / thông thì không chạy lệnh Windows nào', async () => {
    const w: World = { rules: [{ lp: 80, cp: 47860 }], svcState: 'Running', svcStart: 'Auto', dead: false, gateway: true, ran: [] }
    const a = svc(w)
    expect(await a.s.tick()).toBe('ok')
    const b = svc({ ...w, rules: [], ran: [] }, { mt4: false })
    expect(await b.s.tick()).toBe('not_mt4')
    const meta = memMeta()
    const c = new Mt4Port({ meta, log: nullLogger, clock: () => 1, gwPort: () => 47860, gwLink: () => ({ at: 0, port: 0, error: '' }), mt4Terminals: () => [], platform: 'win32' })
    meta.setMeta('mt4port_cfg', JSON.stringify({ autoFix: false }))
    expect(await c.tick()).toBe('off')
    const d = new Mt4Port({ meta: memMeta(), log: nullLogger, clock: () => 1, gwPort: () => 47860, gwLink: () => ({ at: 0, port: 0, error: '' }), mt4Terminals: () => [], platform: 'linux' })
    expect(await d.tick()).toBe('not_windows')
    expect(w.ran).toEqual([])
  })

  it('tự kiểm: rule chết thì tự sửa; cách 15 phút mới sửa lại; hỏng 3 lần liền thì ngừng', async () => {
    const w: World = { rules: [{ lp: 80, cp: 47860 }], svcState: 'Running', svcStart: 'Auto', dead: true, gateway: true, ran: [] }
    const { s, advance } = svc(w)
    expect(await s.tick()).toBe('fixed')
    expect(s.view().lastFix).toMatchObject({ source: 'auto', before: 'rule_dead', fixed: true })
    // Hỏng lại ngay (lần này sửa không ăn): trong 15 phút thì chờ.
    w.dead = true
    const brokenRestart = fakeWindows(w)
    ;(s as unknown as { o: { runner: Runner } }).o.runner = async (id, f, a, t) => (id === 'restart_iphlp' ? { code: 1, stdout: '', stderr: 'Access denied', ms: 1 } : brokenRestart.runner(id, f, a, t))
    advance(60)
    expect(await s.tick()).toBe('cooldown')
    for (let i = 0; i < 3; i++) {
      advance(AUTO_FIX_GAP_SEC + 1)
      expect(await s.tick()).toBe('fix_failed')
    }
    advance(AUTO_FIX_GAP_SEC + 1)
    expect(await s.tick()).toBe('paused')
    expect(s.view()).toMatchObject({ autoPaused: true, autoFails: 3 })
  })

  it('tự kiểm: rule mất mà không thấy MT4 gần đây (có thể người dùng tự gỡ) thì chỉ báo, không tự thêm', async () => {
    const w: World = { rules: [{ lp: 80, cp: 47860 }], svcState: 'Running', svcStart: 'Auto', dead: false, gateway: true, ran: [] }
    const { s } = svc(w, { mt4: false })
    await s.check() // thấy rule một lần → máy dùng MT4
    w.rules = []
    expect(await s.tick()).toBe('reported')
    expect(w.ran).toEqual([])
  })
})

// ---------- Route trên Server thật + giao diện ----------

describe('route /api/mt4port và trang Cài đặt', () => {
  let app: App | null = null
  const pages: { close: () => void }[] = []
  afterEach(async () => {
    await closePages(pages)
    app?.close()
    app = null
  })
  const start = async (w: World) => {
    const fw = fakeWindows(w)
    const cfg = baseCfg({ webhookKey: 'webhook-key-1234567890' })
    const setup = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY }, log: nullLogger, apply: async () => null })
    app = createApp(cfg, { setup, mt4Port: { runner: fw.runner, probe: fw.probe, platform: 'win32', sleep: async () => undefined } })
    await new Promise<void>((r) => app?.server.listen(0, '127.0.0.1', r))
    return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  }
  const H = { 'content-type': 'application/json', 'x-ocean-setup': '1' }

  it('chỉ từ chính VPS; POST phải có header; body không điều khiển được lệnh', async () => {
    const w: World = { rules: [{ lp: 80, cp: 47860 }], svcState: 'Running', svcStart: 'Auto', dead: true, gateway: true, ran: [] }
    const base = await start(w)
    expect((await fetch(`${base}/api/mt4port`, { headers: { 'x-forwarded-for': '1.2.3.4' } })).status).toBe(403)
    expect((await fetch(`${base}/api/mt4port/fix`, { method: 'POST', headers: { 'x-ocean-setup': '1', 'content-type': 'application/json', 'cf-connecting-ip': '1.2.3.4' }, body: '{}' })).status).toBe(403)
    expect((await fetch(`${base}/api/mt4port/fix`, { method: 'POST', body: '{}' })).status).toBe(400)
    expect(w.ran).toEqual([])
    const v = (await (await fetch(`${base}/api/mt4port`)).json()) as { autoFix: boolean; windows: boolean }
    expect(v).toMatchObject({ autoFix: true, windows: true })
    const ck = (await (await fetch(`${base}/api/mt4port/check`, { method: 'POST', headers: H, body: '{}' })).json()) as { report: { verdict: { code: string } } }
    expect(ck.report.verdict.code).toBe('rule_dead')
    const fx = (await (await fetch(`${base}/api/mt4port/fix`, { method: 'POST', headers: H, body: JSON.stringify({ steps: ['delete'], cmd: 'calc.exe', port: 1 }) })).json()) as { fix: { fixed: boolean } }
    expect(fx.fix.fixed).toBe(true)
    expect(w.ran).toEqual(['delete', 'restart_iphlp', 'add', 'restart_iphlp'])
    expect(w.rules).toEqual([{ lp: 80, cp: 47860 }])
    const off = (await (await fetch(`${base}/api/mt4port`, { method: 'PATCH', headers: H, body: '{"autoFix":false}' })).json()) as { autoFix: boolean }
    expect(off.autoFix).toBe(false)
    expect((await fetch(`${base}/api/mt4port`, { method: 'PATCH', headers: H, body: '{"autoFix":"yes"}' })).status).toBe(400)
    // Gói chẩn đoán có phần mt4_port.
    const diag = (await (await fetch(`${base}/api/diag`)).json()) as { live: { mt4_port: { autoFix: boolean; last: { verdict: { code: string } } } } }
    expect(diag.live.mt4_port.last.verdict.code).toBe('ok')
  })

  it('giao diện: Kiểm tra kết nối MT4 → báo rule chết; Sửa ngay → thông; Debug hiện lệnh thô', async () => {
    const w: World = { rules: [{ lp: 80, cp: 47860 }], svcState: 'Running', svcStart: 'Auto', dead: true, gateway: true, ran: [] }
    const base = await start(w)
    const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/#setup`, pretendToBeVisual: true })
    const win = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean }
    trackPage(win)
    win.fetch = ((u: string, o: RequestInit = {}) => fetch(`${base}${u}`, o)) as typeof fetch
    win.confirm = () => true
    win.eval(readFileSync('ui/app.js', 'utf8'))
    win.eval(readFileSync('ui/setup.js', 'utf8'))
    win.eval(readFileSync('ui/mt4port.js', 'utf8'))
    pages.push(win)
    const doc = dom.window.document
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    await sleep(400)
    ;(doc.getElementById('mt4Check') as HTMLButtonElement).click()
    await sleep(400)
    expect(doc.getElementById('mt4Verdict')?.textContent).toContain('Rule chuyển cổng có nhưng không thông')
    expect(doc.getElementById('mt4Fix')?.hidden).toBe(false)
    expect(doc.getElementById('mt4Checks')?.textContent).toContain('IP Helper đang nghe 127.0.0.1:80')
    expect(doc.getElementById('mt4Todo')?.hidden).toBe(false)
    ;(doc.getElementById('mt4Fix') as HTMLButtonElement).click()
    await sleep(500)
    expect(doc.getElementById('mt4Msg')?.textContent).toContain('Đã sửa xong')
    expect(doc.getElementById('mt4Verdict')?.textContent).toContain('đang thông')
    ;(doc.getElementById('mt4Debug') as HTMLButtonElement).click()
    await sleep(100)
    const raw = doc.getElementById('mt4Raw')?.textContent ?? ''
    expect(raw).toContain('netsh interface portproxy delete v4tov4 listenaddress=127.0.0.1 listenport=80')
    expect(raw).toContain('> netsh interface portproxy show v4tov4')
    expect(doc.getElementById('mt4DebugBox')?.hidden).toBe(false)
    // Mục Trạng thái có dòng MT4.
    expect(doc.getElementById('checks')?.textContent).toContain('MT4: đường cổng 80 thông')
  })
})

describe('httpProbe (gọi thử thật qua mạng loopback)', () => {
  it('nhận ra Gateway, trang lạ và cổng đóng', async () => {
    const gw = createServer((_q, r) => r.end(JSON.stringify({ ok: true, port: 47860, lastServerOk: 1 })))
    const iis = createServer((_q, r) => {
      r.statusCode = 404
      r.end('<html>Not Found</html>')
    })
    await Promise.all([new Promise<void>((r) => gw.listen(0, '127.0.0.1', r)), new Promise<void>((r) => iis.listen(0, '127.0.0.1', r))])
    const pg = (gw.address() as AddressInfo).port
    const pi = (iis.address() as AddressInfo).port
    try {
      expect(await httpProbe(pg, 2000)).toMatchObject({ ok: true, status: 200, gateway: true, port: 47860 })
      expect(await httpProbe(pi, 2000)).toMatchObject({ ok: false, status: 404, gateway: false })
    } finally {
      gw.close()
      iis.close()
    }
    const closed = await httpProbe(pg, 2000)
    expect(closed).toMatchObject({ ok: false, status: null, gateway: false })
    expect(closed.error).not.toBe('')
  })
})
