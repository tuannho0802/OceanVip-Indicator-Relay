import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Gateway, POLL_FALLBACK_MS } from '../src/gateway/gateway'
import { type App, createApp } from '../src/server/app'
import { GW_WAIT_MAX_WAITERS, GwVersion } from '../src/server/gw-wait'
import { EA_KEY, WEBHOOK_KEY, baseCfg } from './helpers'

/**
 * EA hỏi nhanh: Server báo phiên bản "có gì mới" qua /api/gw/wait (long-poll), Gateway trả ping nhẹ /v1/poll từ bộ nhớ
 * khi không có gì mới và chỉ hỏi Server khi phiên bản đổi hoặc có ack. EA đời cũ vẫn dùng /v1/ping như trước.
 */

const SELL =
  'OCEAN VIP by Duong | SELL ENTRY | XAUUSD | M3 | Entry: 4118.000 | SL: 4125.970 | TP1 40%: 4111.624 | TP2 80%: 4105.248 | TP3 100%: 4102.060'
const BUY =
  'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M15 | Entry: 4100.000 | SL: 4092.000 | TP1 40%: 4106.400 | TP2 80%: 4112.800 | TP3 100%: 4116.000'

let app: App
let base = ''
let now = 1_000_000
let ms = 5_000_000
/** Đếm số lần Gateway gọi Server theo đường dẫn. */
let calls: Record<string, number> = {}
const countingFetch: typeof fetch = (input, init) => {
  const p = new URL(String(input)).pathname
  calls[p] = (calls[p] ?? 0) + 1
  return fetch(input, init)
}

const hook = (body: string) => fetch(`${base}/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body })
const mkGateway = (f: typeof fetch = countingFetch) =>
  new Gateway({ port: 0, serverUrl: base, key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 1500 }, f, () => now, undefined, () => ms)

const full = (acks = '') => `login=900001\nserver=Demo\nbal=1000\neq=1005\nver=0.7.0\npos=555001,XAUUSD,buy,0.10,4100.00,4092.00,4116.00,12.50\nord=\nacks=${acks}`
const lite = (acks = '') => `login=900001\nserver=Demo\nacks=${acks}`
const wait = (v: string, w: number) =>
  fetch(`${base}/api/gw/wait`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}` }, body: JSON.stringify({ v, ms: w }) })

beforeEach(async () => {
  now = 1_000_000
  ms = 5_000_000
  calls = {}
  app = createApp(baseCfg(), { clock: () => now })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
})
afterEach(() => app.close())

describe('GwVersion (Server, bộ nhớ)', () => {
  it('bump trả lời mọi yêu cầu đang chờ; phiên bản khác thì trả ngay', async () => {
    const g = new GwVersion()
    const v0 = g.version
    expect(v0).toMatch(/^[0-9a-f]{8}:0$/)
    const a = g.wait(v0, 10_000)
    const b = g.wait(v0, 10_000)
    expect(g.waiting).toBe(2)
    g.bump()
    expect(await a.promise).toBe(g.version)
    expect(await b.promise).not.toBe(v0)
    expect(g.waiting).toBe(0)
    expect(await g.wait('khac', 10_000).promise).toBe(g.version)
  })
  it('hết giờ chờ thì trả phiên bản cũ; hủy thì thả waiter', async () => {
    const g = new GwVersion()
    expect(await g.wait(g.version, 20).promise).toBe(g.version)
    const w = g.wait(g.version, 10_000)
    w.cancel()
    expect(await w.promise).toBe(g.version)
    expect(g.waiting).toBe(0)
  })
  it('giới hạn số yêu cầu chờ cùng lúc (quá thì trả ngay, không giữ)', async () => {
    const g = new GwVersion()
    const held = Array.from({ length: GW_WAIT_MAX_WAITERS }, () => g.wait(g.version, 10_000))
    expect(g.waiting).toBe(GW_WAIT_MAX_WAITERS)
    expect(await g.wait(g.version, 10_000).promise).toBe(g.version)
    expect(g.waiting).toBe(GW_WAIT_MAX_WAITERS)
    g.close()
    await Promise.all(held.map((h) => h.promise))
    expect(g.waiting).toBe(0)
  })
})

describe('/api/gw/wait (Server)', () => {
  it('cần khóa EA', async () => {
    const r = await fetch(`${base}/api/gw/wait`, { method: 'POST', headers: { authorization: 'Bearer sai' }, body: '{"v":"","ms":0}' })
    expect(r.status).toBe(401)
  })
  it('v khác thì trả ngay; v trùng thì giữ tới khi có tín hiệu mới', async () => {
    const v0 = ((await (await wait('', 0)).json()) as { v: string }).v
    expect(v0).toBe(app.gwVersion.version)
    const t0 = Date.now()
    const pending = wait(v0, 10_000)
    await new Promise((r) => setTimeout(r, 50))
    expect(app.gwVersion.waiting).toBe(1)
    expect((await hook(SELL)).status).toBe(200)
    const v1 = ((await (await pending).json()) as { v: string }).v
    expect(v1).not.toBe(v0)
    expect(Date.now() - t0).toBeLessThan(5000)
  })
  it('tín hiệu trùng hoặc body lạ không đổi phiên bản', async () => {
    await hook(SELL)
    const v = app.gwVersion.version
    await hook(SELL)
    await hook('xin chao')
    expect(app.gwVersion.version).toBe(v)
  })
  it('công tắc tài khoản và input từ xa cũng đổi phiên bản', () => {
    const v0 = app.gwVersion.version
    expect(app.applySwitches([{ login: '900001', enabled: false, rev: 1, at: now }])).toBe(true)
    const v1 = app.gwVersion.version
    expect(v1).not.toBe(v0)
    // Áp lại đúng bản cũ: không đổi gì thì không đánh thức Gateway.
    app.applySwitches([{ login: '900001', enabled: false, rev: 1, at: now }])
    expect(app.gwVersion.version).toBe(v1)
  })
  it('Gateway bỏ chờ giữa chừng thì Server thả yêu cầu', async () => {
    const ac = new AbortController()
    const p = fetch(`${base}/api/gw/wait`, {
      method: 'POST', headers: { authorization: `Bearer ${EA_KEY}` }, body: JSON.stringify({ v: app.gwVersion.version, ms: 10_000 }), signal: ac.signal,
    }).catch(() => null)
    await new Promise((r) => setTimeout(r, 50))
    expect(app.gwVersion.waiting).toBe(1)
    ac.abort()
    await p
    await new Promise((r) => setTimeout(r, 50))
    expect(app.gwVersion.waiting).toBe(0)
  })
})

describe('Gateway /v1/poll (ping nhẹ)', () => {
  it('không có gì mới thì trả từ bộ nhớ, không gọi Server', async () => {
    const gw = mkGateway()
    expect(await gw.waitOnce(0)).toBe(0)
    expect(gw.waitMode).toBe('on')
    await gw.handlePing(full()) // terminal đăng ký, Server ghi vị thế
    calls = {}
    for (let i = 0; i < 20; i++) expect((await gw.handlePoll(lite())).text).toBe('OK\nF|0')
    expect(calls['/api/gw/ping'] ?? 0).toBe(0)
    expect(gw.pollStats.cached).toBe(20)
  })
  it('có tín hiệu mới: Gateway biết qua /api/gw/wait và ping nhẹ kế tiếp lấy ngay', async () => {
    const gw = mkGateway()
    await gw.waitOnce(0)
    await gw.handlePing(full())
    const waiting = gw.waitOnce(10_000)
    await new Promise((r) => setTimeout(r, 30))
    await hook(SELL)
    expect(await waiting).toBe(0)
    const out = await gw.handlePoll(lite())
    expect(out.status).toBe(200)
    const lines = out.text.split('\n')
    expect(lines[0]).toBe('OK')
    expect(lines[1]).toBe('F|1')
    expect(lines[2]).toMatch(/^S\|1\|sell\|XAUUSD\|M3\|4118\|4125.97\|4111.624\|4105.248\|4102.06\|\d+$/)
  })
  it('câu trả lời có tín hiệu mà EA chưa ack: ping nhẹ sau vẫn hỏi Server (phòng EA hết timeout), ack xong thì thôi', async () => {
    const gw = mkGateway()
    await gw.waitOnce(0)
    await gw.handlePing(full())
    await hook(SELL)
    await gw.waitOnce(0)
    expect((await gw.handlePoll(lite())).text.split('\n')).toHaveLength(3)
    // Câu trả lời trên coi như không tới EA (EA hết timeout, không có ack): lần sau Server giao lại.
    expect((await gw.handlePoll(lite())).text.split('\n')).toHaveLength(3)
    // EA ack: Gateway hỏi Server ngay (có ack), Server ghi kết quả và không giao lại.
    expect((await gw.handlePoll(lite('1:opened:3'))).text).toBe('OK\nF|1')
    expect((await gw.handlePoll(lite())).text).toBe('OK\nF|0')
    const st = (await (await fetch(`${base}/api/state`)).json()) as { signals: { id: number; acks?: { result: string }[] }[] }
    expect(JSON.stringify(st)).toContain('opened:3')
  })
  it('ping nhẹ không xóa vị thế/số dư Server đã lưu', async () => {
    const gw = mkGateway()
    await gw.handlePing(full())
    await hook(SELL)
    await gw.handlePoll(lite())
    const st = (await (await fetch(`${base}/api/state`)).json()) as { terminals: { balance: number; positions: { ticket: number }[] }[] }
    expect(st.terminals).toHaveLength(1)
    expect(st.terminals[0]?.balance).toBe(1000)
    expect(st.terminals[0]?.positions.map((p) => p.ticket)).toEqual([555001])
  })
  it('tài khoản bị tắt từ xa: ping nhẹ báo R|0 ngay', async () => {
    const gw = mkGateway()
    await gw.waitOnce(0)
    await gw.handlePing(full())
    expect((await gw.handlePoll(lite())).text).toBe('OK\nF|0')
    app.applySwitches([{ login: '900001', enabled: false, rev: 1, at: now }])
    await gw.waitOnce(0)
    expect((await gw.handlePoll(lite())).text).toBe('OK\nF|1\nR|0')
  })
  it('Server đời cũ (không có /api/gw/wait): ping nhẹ hỏi Server tối đa 1 lần/giây', async () => {
    const old: typeof fetch = (input, init) =>
      new URL(String(input)).pathname === '/api/gw/wait' ? Promise.resolve(new Response('{"error":"not_found"}', { status: 404 })) : countingFetch(input, init)
    const gw = mkGateway(old)
    expect(await gw.waitOnce(0)).toBe(60_000)
    expect(gw.waitMode).toBe('off')
    await gw.handlePing(full())
    calls = {}
    expect((await gw.handlePoll(lite())).text).toBe('OK\nF|0')
    ms += POLL_FALLBACK_MS - 1
    expect((await gw.handlePoll(lite())).text).toBe('OK\nF|0')
    ms += 1
    await hook(BUY)
    expect((await gw.handlePoll(lite())).text).toMatch(/^OK\nF\|1\nS\|1\|buy\|/)
    expect(calls['/api/gw/ping']).toBe(1)
  })
  it('Server mất liên lạc: ping nhẹ báo lỗi cho EA và giữ ack để gửi lại', async () => {
    const gw = mkGateway()
    await gw.waitOnce(0)
    await gw.handlePing(full())
    await hook(SELL)
    await gw.waitOnce(0)
    await gw.handlePoll(lite())
    app.close()
    expect(await gw.waitOnce(0)).toBeGreaterThan(0)
    expect(gw.version).toBeNull()
    const r = await gw.handlePoll(lite('1:opened:3'))
    expect(r.status).toBe(502)
    expect(r.text).toBe('ERR server_unreachable')
    // Ack chưa tới Server được giữ trong Gateway và gửi kèm lần hỏi sau (như ping đầy đủ).
    expect((gw as unknown as { pendingAcks: Map<string, unknown[]> }).pendingAcks.get('900001@Demo')).toEqual([{ id: 1, result: 'opened:3' }])
    // Mở lại để afterEach đóng được.
    app = createApp(baseCfg(), { clock: () => now })
  })
  it('sai dạng thì 400', async () => {
    const gw = mkGateway()
    expect((await gw.handlePoll('server=Demo')).status).toBe(400)
  })
  it('stopWatch hủy ngay yêu cầu chờ đang treo', async () => {
    const gw = mkGateway()
    await gw.waitOnce(0)
    const t0 = Date.now()
    const p = gw.waitOnce(10_000)
    await new Promise((r) => setTimeout(r, 30))
    gw.stopWatch()
    await p
    expect(Date.now() - t0).toBeLessThan(3000)
  })
})

describe('Gateway HTTP: EA mới và EA cũ cùng chạy', () => {
  it('/v1/poll và /v1/ping cùng phục vụ; /v1/status có thông tin hỏi nhanh', async () => {
    const gw = mkGateway()
    const srv = gw.listen()
    await new Promise((r) => srv.once('listening', r))
    const gwBase = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
    try {
      await gw.waitOnce(0)
      const ping = await fetch(`${gwBase}/v1/ping`, { method: 'POST', body: full() })
      expect(await ping.text()).toBe('OK')
      const poll = await fetch(`${gwBase}/v1/poll`, { method: 'POST', body: lite() })
      expect(await poll.text()).toBe('OK\nF|0')
      await hook(SELL)
      await gw.waitOnce(0)
      // EA đời cũ vẫn nhận tín hiệu qua /v1/ping như trước (không có dòng F|).
      const old = await (await fetch(`${gwBase}/v1/ping`, { method: 'POST', body: full() })).text()
      expect(old.split('\n')[0]).toBe('OK')
      expect(old).not.toContain('F|')
      expect(old.split('\n')[1]).toMatch(/^S\|1\|/)
      const st = (await (await fetch(`${gwBase}/v1/status`)).json()) as { fast: { mode: string; cached: number } }
      expect(st.fast.mode).toBe('on')
      expect(st.fast.cached).toBe(1)
      // Trình duyệt (có Origin) vẫn bị chặn ở đường mới.
      expect((await fetch(`${gwBase}/v1/poll`, { method: 'POST', body: lite(), headers: { origin: 'http://evil.test' } })).status).toBe(403)
    } finally {
      gw.stop()
    }
  })
})

const EAS = { mq5: readFileSync('ea/OceanRelay.mq5', 'utf8'), mq4: readFileSync('ea/OceanRelay.mq4', 'utf8') }

describe.each(Object.entries(EAS))('EA %s: hỏi nhanh', (_name, src) => {
  it('có input hỏi nhanh 250 ms (0 = tắt) và timeout ngắn riêng', () => {
    expect(src).toMatch(/input int\s+InpFastPollMs\s*=\s*250;/)
    expect(src).toMatch(/input int\s+InpFastTimeoutMs\s*=\s*500;/)
  })
  it('dùng timer mili giây, lỗi thì quay về timer 1 giây', () => {
    expect(src).toContain('EventSetMillisecondTimer(')
    expect(src).toContain('EventSetTimer(1)')
  })
  it('việc mỗi giây (BreakEven, lọc giờ, dọn lệnh bù) vẫn chạy theo nhịp 1 giây, không theo nhịp hỏi nhanh', () => {
    const t = src.slice(src.indexOf('void OnTimer()'), src.indexOf('BuildPositions()'))
    expect(t).toContain('g_nextSecMs')
    expect(t.indexOf('g_nextSecMs')).toBeLessThan(t.indexOf('ManageBreakEven()'))
  })
  it('ping nhẹ gọi /v1/poll, chỉ gửi login/server/tid/acks; Gateway cũ (404) thì tạm tắt và thử lại sau', () => {
    const fn = src.slice(src.indexOf('void FastPoll()'), src.indexOf('}\n', src.indexOf('HandleResponse(', src.indexOf('void FastPoll()'))))
    expect(fn).toContain('"/v1/poll"')
    expect(fn).toContain('InpFastTimeoutMs')
    expect(fn).not.toContain('BuildPositions')
    expect(fn).not.toContain('BuildOrders')
    expect(fn).toContain('"acks=" + g_acks')
    expect(fn).toContain('404')
    expect(fn).toContain('"F|1"')
  })
  it('ping đầy đủ /v1/ping giữ nguyên định dạng cũ', () => {
    expect(src).toContain('InpGateway + "/v1/ping"')
  })
})
