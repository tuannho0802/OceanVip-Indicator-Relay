import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cloudflaredAsset,
  cloudflaredShaFromNotes,
  cloudflaredReleaseBase,
  ensureCloudflared,
  extractTunnelUrl,
  isLegacyWindows,
  LEGACY_WINDOWS_VERSION,
  QuickTunnel,
  resolveCloudflared,
} from '../src/server/tunnel'

const noop = () => {}
const log = { debug: noop, info: noop, warn: noop, error: noop }

describe('extractTunnelUrl', () => {
  it('lấy địa chỉ trong khung log của cloudflared', () => {
    const text =
      '2026-10-23T10:00:00Z INF |  Your quick Tunnel has been created! Visit it at:  |\n' +
      '2026-10-23T10:00:00Z INF |  https://rapid-lake-demo-7.trycloudflare.com                |\n'
    expect(extractTunnelUrl(text)).toBe('https://rapid-lake-demo-7.trycloudflare.com')
  })

  it('bỏ qua api.trycloudflare.com (máy chủ cấp tunnel, không phải tunnel của mình)', () => {
    const text =
      'ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp'
    expect(extractTunnelUrl(text)).toBeNull()
    expect(extractTunnelUrl(`${text}\nhttps://abc-def.trycloudflare.com`)).toBe(
      'https://abc-def.trycloudflare.com',
    )
  })

  it('không có địa chỉ thì trả null và đổi về chữ thường', () => {
    expect(extractTunnelUrl('INF Registered tunnel connection')).toBeNull()
    expect(extractTunnelUrl('https://ABC-DEF.TryCloudflare.com')).toBe(
      'https://abc-def.trycloudflare.com',
    )
  })
})

describe('cloudflaredAsset', () => {
  it('chọn đúng tệp theo hệ điều hành, hệ lạ thì null', () => {
    expect(cloudflaredAsset('win32', 'x64')).toBe('cloudflared-windows-amd64.exe')
    expect(cloudflaredAsset('linux', 'x64')).toBe('cloudflared-linux-amd64')
    expect(cloudflaredAsset('freebsd', 'x64')).toBeNull()
  })
})

describe('cloudflared cho Windows cũ (Server 2012 R2)', () => {
  it('nhận ra Windows trước 10 qua os.release() (6.x), không nhầm Windows 10/Server 2016+ hay Linux', () => {
    expect(isLegacyWindows('win32', '6.3.9600')).toBe(true) // Server 2012 R2 / Windows 8.1
    expect(isLegacyWindows('win32', '6.1.7601')).toBe(true) // Server 2008 R2 / Windows 7
    expect(isLegacyWindows('win32', '10.0.17763')).toBe(false) // Server 2019
    expect(isLegacyWindows('win32', '10.0.26100')).toBe(false)
    expect(isLegacyWindows('linux', '6.8.0')).toBe(false)
    expect(isLegacyWindows('win32', 'khong-ro')).toBe(false)
  })

  it('Windows cũ tải bản ghim (Go 1.20), máy mới tải bản mới nhất', () => {
    expect(cloudflaredReleaseBase(true)).toBe(
      `https://github.com/cloudflare/cloudflared/releases/download/${LEGACY_WINDOWS_VERSION}`,
    )
    expect(cloudflaredReleaseBase(false)).toBe(
      'https://github.com/cloudflare/cloudflared/releases/latest/download',
    )
    expect(LEGACY_WINDOWS_VERSION).toBe('2023.10.0')
  })
})

describe('ensureCloudflared', () => {
  const tmpFile = () => path.join(mkdtempSync(path.join(os.tmpdir(), 'ocean-cf-')), 'cloudflared.exe')
  const sha = (s: string) => createHash('sha256').update(s).digest('hex')
  const REL_URL = 'https://github.com/cloudflare/cloudflared/releases/download/2026.1.0/x'
  // Bản + checksum đã biết (không hỏi GitHub): tệp tải về là 'NEWBIN'.
  const release = (body = 'NEWBIN') => async () => ({ version: '2026.1.0', url: REL_URL, sha256: sha(body) })
  const okFetch = (hits: string[], body = 'NEWBIN') =>
    (async (url: string) => {
      hits.push(url)
      return new Response(body)
    }) as unknown as typeof fetch

  it('chưa có tệp thì hỏi GitHub đúng bản (Windows cũ: bản ghim), tải đúng tag và kiểm SHA-256 rồi mới kiểm chạy được', async () => {
    const file = tmpFile()
    const hits: string[] = []
    const asset = 'cloudflared-windows-amd64.exe'
    const dl = `https://github.com/cloudflare/cloudflared/releases/download/${LEGACY_WINDOWS_VERSION}/${asset}`
    const fetchFn = (async (url: string) => {
      hits.push(url)
      if (url.startsWith('https://api.github.com/'))
        return Response.json({
          tag_name: LEGACY_WINDOWS_VERSION,
          body: `SHA256 Checksums:\n\`\`\`\ncloudflared-linux-amd64: ${'a'.repeat(64)}\n${asset}: ${sha('NEWBIN')}\n\`\`\``,
          assets: [{ name: asset, browser_download_url: dl, digest: null }],
        })
      return new Response('NEWBIN')
    }) as unknown as typeof fetch
    await ensureCloudflared(file, fetchFn, asset, {
      release: (a) => resolveCloudflared(a, true, fetchFn),
      verify: () => true,
    })
    expect(hits).toEqual([`https://api.github.com/repos/cloudflare/cloudflared/releases/tags/${LEGACY_WINDOWS_VERSION}`, dl])
    expect(readFileSync(file, 'utf8')).toBe('NEWBIN')
    expect(existsSync(`${file}.part`)).toBe(false)
  })

  it('SHA-256 không khớp thì bỏ tệp tải về, không chạy', async () => {
    const file = tmpFile()
    const hits: string[] = []
    let verified = 0
    await expect(
      ensureCloudflared(file, okFetch(hits, 'EVILBIN'), 'x', { release: release('NEWBIN'), verify: () => (verified++, true) }),
    ).rejects.toThrow(/SHA-256 không khớp/)
    expect(existsSync(file)).toBe(false)
    expect(existsSync(`${file}.part`)).toBe(false)
    expect(verified).toBe(0)
  })

  it('tệp đã có và chạy được thì dùng luôn, không tải', async () => {
    const file = tmpFile()
    writeFileSync(file, 'OLD')
    const hits: string[] = []
    await ensureCloudflared(file, okFetch(hits), 'x', { release: release(), verify: () => true })
    expect(hits).toEqual([])
    expect(readFileSync(file, 'utf8')).toBe('OLD')
  })

  it('tệp có sẵn nhưng không chạy được (bản mới trên Server 2012 R2) thì xóa và tải lại', async () => {
    const file = tmpFile()
    writeFileSync(file, 'BROKEN')
    const hits: string[] = []
    // Lần kiểm đầu (tệp cũ) hỏng, lần sau (tệp mới tải) chạy được.
    const results = [false, true]
    await ensureCloudflared(file, okFetch(hits), 'x', { release: release(), verify: () => results.shift() ?? true })
    expect(hits).toHaveLength(1)
    expect(readFileSync(file, 'utf8')).toBe('NEWBIN')
  })

  it('tệp do người dùng chỉ định (managed=false) mà hỏng thì báo lỗi, không xóa, không tải', async () => {
    const file = tmpFile()
    writeFileSync(file, 'MINE')
    const hits: string[] = []
    await expect(
      ensureCloudflared(file, okFetch(hits), 'x', { release: release(), verify: () => false, managed: false }),
    ).rejects.toThrow(/OCEAN_CLOUDFLARED/)
    expect(hits).toEqual([])
    expect(readFileSync(file, 'utf8')).toBe('MINE')
  })

  it('tải về mà vẫn không chạy được thì báo lỗi và lần sau không tải lại (tránh tải 55 MB mỗi 30 giây)', async () => {
    const file = tmpFile()
    const hits: string[] = []
    await expect(
      ensureCloudflared(file, okFetch(hits), 'x', { release: release(), verify: () => false }),
    ).rejects.toThrow(/không chạy được/)
    expect(hits).toHaveLength(1)
    await expect(
      ensureCloudflared(file, okFetch(hits), 'x', { release: release(), verify: () => false }),
    ).rejects.toThrow(/không chạy được/)
    expect(hits).toHaveLength(1)
  })

  it('tải lỗi HTTP thì báo lỗi và không để lại tệp dở', async () => {
    const file = tmpFile()
    const bad = (async () => new Response('x', { status: 404 })) as unknown as typeof fetch
    await expect(ensureCloudflared(file, bad, 'x', { release: release(), verify: () => true })).rejects.toThrow(
      /HTTP 404/,
    )
    expect(existsSync(file)).toBe(false)
    expect(existsSync(`${file}.part`)).toBe(false)
  })
})

describe('resolveCloudflared (checksum cloudflared)', () => {
  const asset = 'cloudflared-windows-amd64.exe'
  const H1 = '1'.repeat(64)
  const H2 = '2'.repeat(64)
  const api = (rel: Record<string, unknown>, status = 200) =>
    (async () => (status === 200 ? Response.json(rel) : new Response('{}', { status }))) as unknown as typeof fetch
  const dl = (tag: string) => `https://github.com/cloudflare/cloudflared/releases/download/${tag}/${asset}`

  it('bản mới nhất: ưu tiên digest GitHub, tải ghim theo tag', async () => {
    const r = await resolveCloudflared(asset, false, api({ tag_name: '2026.2.1', body: '', assets: [{ name: asset, browser_download_url: dl('2026.2.1'), digest: `sha256:${H1}` }] }))
    expect(r).toEqual({ version: '2026.2.1', url: dl('2026.2.1'), sha256: H1 })
  })
  it('không có digest thì đọc mục SHA256 Checksums trong ghi chú phát hành', async () => {
    const r = await resolveCloudflared(asset, false, api({ tag_name: '2026.2.1', body: `x\r\nSHA256 Checksums:\r\n${asset}: ${H2.toUpperCase()}\r\n`, assets: [{ name: asset, browser_download_url: dl('2026.2.1') }] }))
    expect(r.sha256).toBe(H2)
  })
  it('digest và ghi chú khác nhau, hoặc không có checksum: từ chối', async () => {
    await expect(resolveCloudflared(asset, false, api({ tag_name: '2026.2.1', body: `${asset}: ${H2}`, assets: [{ name: asset, browser_download_url: dl('2026.2.1'), digest: `sha256:${H1}` }] }))).rejects.toThrow(/không thống nhất/)
    await expect(resolveCloudflared(asset, false, api({ tag_name: '2026.2.1', body: 'no sums', assets: [{ name: asset, browser_download_url: dl('2026.2.1') }] }))).rejects.toThrow(/không có checksum/)
  })
  it('địa chỉ tải lạ (không phải kho cloudflare/cloudflared) hoặc GitHub giới hạn: từ chối', async () => {
    await expect(resolveCloudflared(asset, false, api({ tag_name: '2026.2.1', body: `${asset}: ${H1}`, assets: [{ name: asset, browser_download_url: 'https://evil.example/x.exe' }] }))).rejects.toThrow(/không có tệp/)
    await expect(resolveCloudflared(asset, false, api({}, 403))).rejects.toThrow(/giới hạn/)
  })
  it('đọc checksum không lẫn tệp có tên dài hơn (fips, .deb)', () => {
    const body = `cloudflared-fips-linux-amd64: ${H1}\ncloudflared-linux-amd64.deb: ${H1}\ncloudflared-linux-amd64: ${H2}`
    expect(cloudflaredShaFromNotes(body, 'cloudflared-linux-amd64')).toBe(H2)
  })
})

/** cloudflared giả: mỗi lần `spawn` tạo một tiến trình mà test điều khiển được. */
function fakeSpawn() {
  type Fake = EventEmitter & {
    stdout: PassThrough
    stderr: PassThrough
    kill: () => void
    killed: boolean
  }
  const procs: Fake[] = []
  const argv: string[][] = []
  const spawnFn = ((_cmd: string, _args: string[]) => {
    argv.push(_args)
    const proc = new EventEmitter() as Fake
    proc.stdout = new PassThrough()
    proc.stderr = new PassThrough()
    proc.killed = false
    proc.kill = () => {
      proc.killed = true
      proc.emit('exit', 0)
    }
    procs.push(proc)
    return proc
  }) as never
  return { spawnFn, procs, argv }
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms))

describe('QuickTunnel', () => {
  const tunnels: QuickTunnel[] = []
  afterEach(() => {
    for (const t of tunnels.splice(0)) t.stop()
    vi.restoreAllMocks()
  })

  const OK = () => new Response('{"status":"ok"}')
  const DEAD = () => new Response('error code: 1033', { status: 530 })
  /** fetch giả của tunnel: `mode` đổi được giữa chừng (ok / chết 530 / không gọi được). */
  const net = (mode: { v: 'ok' | 'dead' | 'throw' } = { v: 'ok' }) => {
    const calls: string[] = []
    const fetchFn = (async (u: string) => {
      calls.push(u)
      if (mode.v === 'throw') throw new Error('getaddrinfo ENOTFOUND')
      return mode.v === 'ok' ? OK() : DEAD()
    }) as unknown as typeof fetch
    return { mode, calls, fetchFn }
  }

  function make(extra: Partial<ConstructorParameters<typeof QuickTunnel>[0]> = {}) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-tunnel-'))
    const sp = fakeSpawn()
    const changes: (string | null)[] = []
    const urlFile = path.join(dir, 'tunnel-url.txt')
    const t = new QuickTunnel({
      port: 8080,
      binPath: path.join(dir, 'cloudflared'),
      urlFile,
      log,
      onChange: (u) => changes.push(u),
      spawnFn: sp.spawnFn,
      ensureBin: async () => {},
      killStale: () => {},
      backoffMs: [5],
      healthEveryMs: 10,
      graceMs: 0,
      registerTimeoutMs: 100_000,
      ...extra,
    })
    tunnels.push(t)
    return { t, sp, changes, urlFile }
  }
  const REG = 'INF Registered tunnel connection connIndex=0 connection=abc event=0 ip=1.2.3.4 location=sgn01 protocol=quic\n'
  const UNREG = 'INF Unregistered tunnel connection connIndex=0\n'

  it('địa chỉ chỉ được báo sau khi cloudflared nối tới Cloudflare (dòng Registered) và KHÔNG gọi thử địa chỉ mới (tránh DNS của VPS nhớ "không tồn tại")', async () => {
    const n = net({ v: 'dead' })
    const { t, sp, changes, urlFile } = make({ fetchFn: n.fetchFn, graceMs: 100_000 })
    t.start()
    await tick()
    sp.procs[0]?.stderr.write('INF |  https://one-aaa.trycloudflare.com  |\n')
    await tick(60)
    expect(t.url()).toBeNull() // chưa nối: chưa báo, chưa ghi tệp
    expect(changes).toEqual([])
    expect(existsSync(urlFile)).toBe(false)
    expect(t.status()).toMatchObject({ state: 'connecting', url: null, lastUrl: 'https://one-aaa.trycloudflare.com' })
    sp.procs[0]?.stderr.write(REG)
    await tick(30)
    expect(t.url()).toBe('https://one-aaa.trycloudflare.com')
    expect(changes).toEqual(['https://one-aaa.trycloudflare.com'])
    expect(readFileSync(urlFile, 'utf8').trim()).toBe('https://one-aaa.trycloudflare.com')
    expect(t.status()).toMatchObject({ state: 'ok', connections: 1 })
    expect(n.calls).toEqual([]) // không một lần gọi thử nào trong cả quá trình
  })

  it('chạy cloudflared bằng http2 (TCP 7844) trước; lần chạy không nối được tới Cloudflare thì canh quá hạn, giết và lần sau đổi sang quic; nối được rồi thì giữ nguyên giao thức', async () => {
    const n = net()
    const { t, sp, changes } = make({ fetchFn: n.fetchFn, registerTimeoutMs: 60, healthEveryMs: 100_000 })
    t.start()
    await tick()
    expect(sp.argv[0]).toEqual(expect.arrayContaining(['--protocol', 'http2']))
    sp.procs[0]?.stderr.write('INF |  https://stuck-aaa.trycloudflare.com  |\nERR Failed to dial a quic connection error="timeout"\n')
    await tick(90) // không có dòng Registered: quá hạn (canh 60ms), lần chạy thứ hai vừa bắt đầu
    expect(sp.procs[0]?.killed).toBe(true)
    expect(changes).toEqual([]) // không bao giờ báo địa chỉ chưa nối được
    expect(sp.argv[1]).toEqual(expect.arrayContaining(['--protocol', 'quic']))
    sp.procs[1]?.stderr.write(`https://ok-bbb.trycloudflare.com\n${REG}`)
    await tick(30)
    expect(changes).toEqual(['https://ok-bbb.trycloudflare.com'])
    sp.procs[1]?.emit('exit', 1) // quic nối được từng rồi: lần sau vẫn quic
    await tick(60)
    expect(sp.argv[2]).toEqual(expect.arrayContaining(['--protocol', 'quic']))
  })

  it('dòng Registered đến trước dòng địa chỉ vẫn báo được', async () => {
    const { t, sp, changes } = make({ fetchFn: net().fetchFn })
    t.start()
    await tick()
    sp.procs[0]?.stderr.write(REG)
    await tick(10)
    expect(changes).toEqual([])
    sp.procs[0]?.stderr.write('https://late-ccc.trycloudflare.com\n')
    await tick(30)
    expect(changes).toEqual(['https://late-ccc.trycloudflare.com'])
  })

  it('lỗi/cảnh báo của cloudflared được ghi vào log Server (không im lặng)', async () => {
    const warns: string[] = []
    const { t, sp } = make({ fetchFn: net().fetchFn, log: { debug() {}, info() {}, error() {}, warn: (m: string) => warns.push(m) } as never })
    t.start()
    await tick()
    sp.procs[0]?.stderr.write('2026-11-10T07:00:00Z ERR Unable to establish connection with Cloudflare edge error="dial tcp: i/o timeout"\n')
    await tick(30)
    expect(warns.some((w) => w.startsWith('cloudflared:') && w.includes('i/o timeout'))).toBe(true)
  })

  it('cloudflared thoát thì báo null, chạy lại và nhận địa chỉ MỚI', async () => {
    const { t, sp, changes, urlFile } = make({ fetchFn: net().fetchFn, healthEveryMs: 100_000 })
    t.start()
    await tick()
    sp.procs[0]?.stderr.write(`https://one-aaa.trycloudflare.com\n${REG}`)
    await tick(40)
    sp.procs[0]?.emit('exit', 1)
    await tick(60)
    expect(sp.procs).toHaveLength(2)
    expect(existsSync(urlFile)).toBe(false)
    expect(t.status()).toMatchObject({ state: 'down', restarts: 1, lastUrl: 'https://one-aaa.trycloudflare.com' })
    sp.procs[1]?.stdout.write(`https://two-bbb.trycloudflare.com\n${REG}`)
    await tick(40)
    expect(t.url()).toBe('https://two-bbb.trycloudflare.com')
    expect(changes).toEqual(['https://one-aaa.trycloudflare.com', null, 'https://two-bbb.trycloudflare.com'])
  })

  it('tunnel khỏe thì không bị khởi động lại, có ghi độ trễ lần kiểm', async () => {
    const n = net()
    const { t, sp } = make({ fetchFn: n.fetchFn })
    t.start()
    await tick()
    sp.procs[0]?.stderr.write(`https://ok-ddd.trycloudflare.com\n${REG}`)
    await tick(120)
    expect(n.calls.length).toBeGreaterThan(1)
    expect(n.calls[0]).toBe('https://ok-ddd.trycloudflare.com/api/health')
    expect(sp.procs).toHaveLength(1)
    expect(sp.procs[0]?.killed).toBe(false)
    expect(t.status()).toMatchObject({ state: 'ok', restarts: 0 })
    expect(typeof t.status().rttMs).toBe('number')
  })

  it('chập chờn không làm tunnel đổi: vài lần kiểm hỏng xen kẽ thì KHÔNG báo null cho Worker và KHÔNG chạy lại', async () => {
    const mode = { v: 'ok' as 'ok' | 'dead' | 'throw' }
    const n = net(mode)
    const { t, sp, changes } = make({ fetchFn: n.fetchFn, maxFails: 3, healthEveryMs: 15 })
    t.start()
    await tick()
    sp.procs[0]?.stderr.write(`https://flaky-eee.trycloudflare.com\n${REG}`)
    await tick(10)
    for (let i = 0; i < 4; i++) {
      mode.v = 'dead'
      await tick(20) // khoảng 1 lần kiểm hỏng (chưa tới ngưỡng 3)
      mode.v = 'ok'
      await tick(50) // kiểm lại thông: đếm hỏng về 0
    }
    expect(sp.procs).toHaveLength(1)
    expect(sp.procs[0]?.killed).toBe(false)
    expect(changes).toEqual(['https://flaky-eee.trycloudflare.com'])
    expect(t.status().state).toBe('ok')
  })

  it('hỏng HẲN (Cloudflare 530/1033) đủ số lần liên tiếp thì giết cloudflared và xin địa chỉ mới', async () => {
    const n = net({ v: 'dead' })
    const { t, sp, changes } = make({ fetchFn: n.fetchFn, maxFails: 3 })
    t.start()
    await tick()
    sp.procs[0]?.stderr.write(`https://dead-fff.trycloudflare.com\n${REG}`)
    await tick(150)
    expect(sp.procs[0]?.killed).toBe(true)
    expect(sp.procs.length).toBeGreaterThanOrEqual(2)
    expect(changes.slice(0, 2)).toEqual(['https://dead-fff.trycloudflare.com', null])
    expect(t.status().restarts).toBeGreaterThanOrEqual(1)
  })

  it('VPS không tự gọi được địa chỉ (DNS/mạng) nhưng cloudflared vẫn còn kết nối: không giết tunnel, không đổi địa chỉ', async () => {
    const n = net({ v: 'throw' })
    const { t, sp, changes } = make({ fetchFn: n.fetchFn, maxFails: 2 })
    t.start()
    await tick()
    sp.procs[0]?.stderr.write(`https://dns-ggg.trycloudflare.com\n${REG}`)
    await tick(150)
    expect(n.calls.length).toBeGreaterThan(3)
    expect(sp.procs).toHaveLength(1)
    expect(sp.procs[0]?.killed).toBe(false)
    expect(changes).toEqual(['https://dns-ggg.trycloudflare.com'])
    expect(t.status().error).toMatch(/không gọi được tunnel/)
  })

  it('log Unregistered tunnel connection (cloudflared tự nối lại từng kết nối) KHÔNG làm báo null cho Worker', async () => {
    const { t, sp, changes } = make({ fetchFn: net().fetchFn, healthEveryMs: 100_000 })
    t.start()
    await tick()
    sp.procs[0]?.stderr.write(`https://stay-hhh.trycloudflare.com\n${REG}${REG}`)
    await tick(30)
    sp.procs[0]?.stderr.write(UNREG + UNREG) // mất hết kết nối trong chốc lát
    await tick(30)
    expect(t.url()).toBe('https://stay-hhh.trycloudflare.com')
    expect(t.status()).toMatchObject({ state: 'ok', connections: 0 })
    sp.procs[0]?.stderr.write(REG)
    await tick(30)
    expect(changes).toEqual(['https://stay-hhh.trycloudflare.com'])
    expect(sp.procs).toHaveLength(1)
  })

  it('log bị cắt giữa dòng (địa chỉ và dòng Registered đến từng mảnh) vẫn đọc đúng', async () => {
    const { t, sp } = make({ fetchFn: net({ v: 'dead' }).fetchFn, graceMs: 100_000 })
    t.start()
    await tick()
    sp.procs[0]?.stderr.write('INF |  https://split-ggg.try')
    sp.procs[0]?.stderr.write('cloudflare.com  |\nINF Regis')
    sp.procs[0]?.stderr.write('tered tunnel connection connIndex=0\n')
    await tick(30)
    expect(t.status()).toMatchObject({ state: 'ok', url: 'https://split-ggg.trycloudflare.com', connections: 1 })
  })

  it('dọn cloudflared sót đúng một lần khi bắt đầu, trước khi chạy tiến trình mới', async () => {
    const killStale = vi.fn()
    const { t, sp } = make({ killStale, healthEveryMs: 100_000 })
    t.start()
    await tick()
    sp.procs[0]?.emit('exit', 1)
    await tick(60)
    expect(sp.procs.length).toBeGreaterThanOrEqual(2)
    expect(killStale).toHaveBeenCalledTimes(1)
    expect(killStale.mock.calls[0]?.[0]).toMatch(/cloudflared$/)
  })

  it('stop() dừng tiến trình và không chạy lại nữa', async () => {
    const { t, sp } = make({ healthEveryMs: 100_000 })
    t.start()
    await tick()
    t.stop()
    await tick(60)
    expect(sp.procs[0]?.killed).toBe(true)
    expect(sp.procs).toHaveLength(1)
  })
})
