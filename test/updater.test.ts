import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { isAllowedUrl, parseSha256Sums } from '../src/server/download'
import {
  DEFAULT_UPDATE_REPO,
  SETUP_ASSET,
  SUMS_ASSET,
  Updater,
  type UpdaterOptions,
  compareVersions,
  normalizeUpdateSettings,
  pickRelease,
  releaseAssetUrl,
} from '../src/server/updater'
import { baseCfg } from './helpers'
import { closePage, trackPage } from './dom'

const REPO = DEFAULT_UPDATE_REPO
const noop = () => {}
const quiet = { debug: noop, info: noop, warn: noop, error: noop }
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Chờ điều kiện đúng (tối đa 5 giây) thay vì ngủ cố định: máy CI chậm vẫn không chập chờn. */
async function waitFor(cond: () => boolean, ms = 5000) {
  const end = Date.now() + ms
  while (!cond() && Date.now() < end) await sleep(25)
}
const dirs: string[] = []
const tmp = (p: string) => {
  const d = mkdtempSync(path.join(os.tmpdir(), p))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const SETUP = Buffer.from('MZ-fake-OceanRelay-Setup-0.2.0-'.repeat(50))

function rel(ver: string, over: Record<string, unknown> = {}, assetOver: Record<string, unknown> = {}) {
  const tag = `server-v${ver}`
  return {
    tag_name: tag,
    name: `OCEAN Relay v${ver}`,
    draft: false,
    prerelease: false,
    published_at: '2026-12-20T00:00:00Z',
    assets: [
      { name: SETUP_ASSET, browser_download_url: releaseAssetUrl(REPO, tag, SETUP_ASSET), size: SETUP.length, digest: `sha256:${sha(SETUP)}`, ...assetOver },
      { name: `OceanRelay-${ver}.zip`, browser_download_url: releaseAssetUrl(REPO, tag, `OceanRelay-${ver}.zip`), size: 10 },
      { name: SUMS_ASSET, browser_download_url: releaseAssetUrl(REPO, tag, SUMS_ASSET), size: 200 },
    ],
    ...over,
  }
}

type Gh = {
  releases?: unknown[]
  setup?: Buffer
  sums?: string
  etag?: string
  listStatus?: number
  listHeaders?: Record<string, string>
  redirectTo?: string
}

/** GitHub giả: API danh sách phát hành (có ETag) + tải tệp qua chuyển hướng sang máy chủ lưu trữ như GitHub thật. */
function fakeGitHub(g: Gh) {
  const calls: { url: string; headers: Record<string, string> }[] = []
  const fetchFn = (async (u: string, init: RequestInit = {}) => {
    const headers = Object.fromEntries(Object.entries((init.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
    calls.push({ url: u, headers })
    const url = new URL(u)
    if (url.hostname === 'api.github.com') {
      if (g.listStatus) return new Response('{"message":"limit"}', { status: g.listStatus, headers: g.listHeaders })
      const etag = g.etag ?? '"e1"'
      if (headers['if-none-match'] === etag) return new Response(null, { status: 304, headers: { etag } })
      return Response.json(g.releases ?? [], { headers: { etag } })
    }
    if (url.hostname === 'github.com') {
      const name = decodeURIComponent(url.pathname.split('/').pop() ?? '')
      return new Response(null, { status: 302, headers: { location: `${g.redirectTo ?? 'https://release-assets.githubusercontent.com'}/github-production-release-asset/${name}?sig=x` } })
    }
    if (url.hostname === 'release-assets.githubusercontent.com' || url.hostname === 'evil.example') {
      const name = url.pathname.split('/').pop()
      if (name === SUMS_ASSET) return new Response(g.sums ?? `${sha(g.setup ?? SETUP)}  ${SETUP_ASSET}\r\n${'0'.repeat(64)}  OceanRelay-0.2.0.zip\r\n`)
      if (name === SETUP_ASSET) return new Response(new Uint8Array(g.setup ?? SETUP))
    }
    return new Response('nope', { status: 404 })
  }) as unknown as typeof fetch
  return { fetchFn, calls }
}

function makeInstallDir(withScript = true) {
  const d = tmp('ocean-inst-')
  writeFileSync(path.join(d, 'run-server.cmd'), '@echo off')
  if (withScript) {
    mkdirSync(path.join(d, 'scripts'))
    writeFileSync(path.join(d, 'scripts', 'update-apply.ps1'), '#')
  }
  return d
}

function makeUpdater(g: Gh, over: Partial<UpdaterOptions> = {}) {
  const gh = fakeGitHub(g)
  const dataDir = tmp('ocean-upd-')
  const launched: { job: Record<string, unknown>; installDir: string }[] = []
  const u = new Updater({
    dataDir,
    currentVersion: '0.1.3',
    log: quiet,
    port: 8090,
    fetchFn: gh.fetchFn,
    installDir: makeInstallDir(),
    platform: 'win32',
    idlePollMs: 10,
    launch: async (jobFile, installDir) => {
      launched.push({ job: JSON.parse(readFileSync(jobFile, 'utf8')) as Record<string, unknown>, installDir })
    },
    ...over,
  })
  return { u, gh, dataDir, launched }
}

describe('so sánh phiên bản, chọn bản phát hành, đọc SHA256SUMS', () => {
  it('compareVersions theo số, không theo chữ', () => {
    expect(compareVersions('0.1.10', '0.1.9')).toBeGreaterThan(0)
    expect(compareVersions('0.2.0', '0.10.0')).toBeLessThan(0)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
  })

  it('chỉ nhận server-vX.Y.Z đã phát hành, đủ tệp, đúng địa chỉ của kho; lấy bản cao nhất', () => {
    const list = [
      rel('0.1.9'),
      rel('0.1.10'),
      rel('0.3.0', { draft: true }),
      rel('0.4.0', { prerelease: true }),
      rel('0.5.0', { tag_name: 'worker-v0.5.0' }),
      rel('0.6.0', {}, { browser_download_url: 'https://evil.example/OceanRelay-Setup.exe' }),
      { ...rel('0.7.0'), assets: rel('0.7.0').assets.filter((a) => a.name !== SUMS_ASSET) },
    ]
    const r = pickRelease(list, REPO)
    expect(r?.version).toBe('0.1.10')
    expect(r?.setup.url).toBe(`https://github.com/${REPO}/releases/download/server-v0.1.10/OceanRelay-Setup.exe`)
    expect(r?.setup.digest).toBe(sha(SETUP))
    expect(pickRelease({ message: 'x' }, REPO)).toBeNull()
  })

  it('SHA256SUMS: định dạng sha256sum, có BOM, CRLF, dấu * nhị phân', () => {
    const h = 'A'.repeat(64)
    const m = parseSha256Sums(`\uFEFF${h}  OceanRelay-Setup.exe\r\n${'b'.repeat(64)} *OceanRelay-0.2.0.zip\r\nrác\n`)
    expect(m.get('OceanRelay-Setup.exe')).toBe('a'.repeat(64))
    expect(m.get('OceanRelay-0.2.0.zip')).toBe('b'.repeat(64))
    expect(m.size).toBe(2)
  })

  it('chỉ tải qua HTTPS từ máy chủ GitHub được phép', () => {
    const hosts = ['github.com']
    expect(isAllowedUrl('https://github.com/a', hosts)).toBe(true)
    expect(isAllowedUrl('http://github.com/a', hosts)).toBe(false)
    expect(isAllowedUrl('https://github.com.evil.example/a', hosts)).toBe(false)
    expect(isAllowedUrl('https://user:pw@github.com/a', hosts)).toBe(false)
    expect(isAllowedUrl('https://github.com:8443/a', hosts)).toBe(false)
  })

  it('cài đặt cập nhật: 0 = tắt, 1..168 giờ, tự cài bật/tắt', () => {
    expect(normalizeUpdateSettings({ checkHours: 0, autoInstall: false })).toEqual({ ok: true, value: { checkHours: 0, autoInstall: false } })
    expect(normalizeUpdateSettings({ checkHours: '12' })).toEqual({ ok: true, value: { checkHours: 12 } })
    expect(normalizeUpdateSettings({ checkHours: 169 }).ok).toBe(false)
    expect(normalizeUpdateSettings({ checkHours: 1.5 }).ok).toBe(false)
    expect(normalizeUpdateSettings({ autoInstall: 'yes' }).ok).toBe(false)
  })
})

describe('kiểm bản mới trên GitHub', () => {
  it('gửi User-Agent, lưu ETag; lần sau gửi If-None-Match, GitHub trả 304 thì vẫn giữ bản mới nhất', async () => {
    const { u, gh } = makeUpdater({ releases: [rel('0.2.0')] }, { now: (() => { let t = 1_000_000; return () => (t += 120_000) })() })
    const v1 = await u.check(false)
    expect(v1.latest?.version).toBe('0.2.0')
    expect(v1.newer).toBe(true)
    expect(gh.calls[0]?.headers['user-agent']).toMatch(/^OceanRelay-Server\/0\.1\.3$/)
    expect(gh.calls[0]?.url).toBe(`https://api.github.com/repos/${REPO}/releases?per_page=20`)
    expect(gh.calls[0]?.headers['if-none-match']).toBeUndefined()
    const v2 = await u.check(false)
    expect(gh.calls[1]?.headers['if-none-match']).toBe('"e1"')
    expect(v2.latest?.version).toBe('0.2.0')
    expect(v2.lastCheckOk).toBe(true)
  })

  it('GitHub hết lượt (403, remaining=0): nhớ giờ cho hỏi lại, không hỏi nữa trước giờ đó', async () => {
    const reset = Math.floor(Date.now() / 1000) + 3600
    const { u, gh } = makeUpdater({ listStatus: 403, listHeaders: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) } })
    const v = await u.check(false)
    expect(v.rateLimitedUntil).toBe(reset * 1000)
    expect(v.lastError).toMatch(/giới hạn/)
    await u.check(true)
    await u.check(false)
    expect(gh.calls).toHaveLength(1)
  })

  it('nút Kiểm tra ngay không hỏi GitHub dày hơn 1 lần/phút', async () => {
    const { u, gh } = makeUpdater({ releases: [rel('0.2.0')] })
    await u.check(true)
    await u.check(true)
    expect(gh.calls).toHaveLength(1)
  })

  it('kho không thấy (404) thì báo lỗi rõ, không cài gì', async () => {
    const { u, launched } = makeUpdater({ listStatus: 404 })
    await u.tick()
    expect(u.view().lastError).toMatch(/Không thấy kho/)
    expect(launched).toHaveLength(0)
    u.stop()
  })
})

describe('tự cài bản mới', () => {
  it('có bản mới: tải qua chuyển hướng GitHub, khớp SHA-256, giao job cho trình cập nhật', async () => {
    const { u, gh, dataDir, launched } = makeUpdater({ releases: [rel('0.2.0'), rel('0.1.2')] })
    await u.tick()
    u.stop()
    expect(launched).toHaveLength(1)
    const job = launched[0]?.job as Record<string, unknown>
    expect(job.version).toBe('0.2.0')
    expect(job.from).toBe('0.1.3')
    expect(job.sha256).toBe(sha(SETUP))
    expect(job.port).toBe(8090)
    expect(readFileSync(job.setup as string)).toEqual(SETUP)
    expect(path.dirname(job.setup as string)).toBe(path.join(dataDir, 'updates'))
    expect(String(job.gatewayDir)).toMatch(/OceanRelayGateway$/)
    expect(gh.calls.map((c) => new URL(c.url).hostname)).toEqual(['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'github.com', 'release-assets.githubusercontent.com'])
    expect(u.view().installing?.version).toBe('0.2.0')
    expect(readdirSync(path.join(dataDir, 'updates')).filter((f) => f.endsWith('.part'))).toEqual([])
  })

  it('SHA-256 không khớp SHA256SUMS: bỏ tệp, không cài', async () => {
    const { u, dataDir, launched } = makeUpdater({ releases: [rel('0.2.0', {}, { digest: null })], setup: Buffer.alloc(SETUP.length, 69), sums: `${sha(SETUP)}  ${SETUP_ASSET}\n` })
    await u.tick()
    u.stop()
    expect(launched).toHaveLength(0)
    expect(u.view().lastError).toMatch(/SHA-256 không khớp/)
    expect(existsSync(path.join(dataDir, 'updates', 'OceanRelay-Setup-0.2.0.exe'))).toBe(false)
  })

  it('tệp tải về thiếu/thừa so với dung lượng GitHub báo: bỏ, không cài', async () => {
    const { u, launched } = makeUpdater({ releases: [rel('0.2.0', {}, { digest: null })], setup: Buffer.from('SHORT') })
    await u.tick()
    u.stop()
    expect(launched).toHaveLength(0)
    expect(u.view().lastError).toMatch(/thiếu\/thừa/)
  })

  it('SHA256SUMS khác digest GitHub tự tính: không tải, không cài', async () => {
    const { u, launched } = makeUpdater({ releases: [rel('0.2.0', {}, { digest: `sha256:${'f'.repeat(64)}` })] })
    await u.tick()
    u.stop()
    expect(launched).toHaveLength(0)
    expect(u.view().lastError).toMatch(/digest/)
  })

  it('bị chuyển hướng sang máy chủ lạ: từ chối', async () => {
    const { u, launched } = makeUpdater({ releases: [rel('0.2.0')], redirectTo: 'https://evil.example' })
    await u.tick()
    u.stop()
    expect(launched).toHaveLength(0)
    expect(u.view().lastError).toMatch(/không được phép/)
  })

  it('đang có tín hiệu thì chờ tới lúc rảnh (60 giây không có tín hiệu) mới cài', async () => {
    let n = 0
    const nowSec = () => Math.floor(Date.now() / 1000)
    const { u, launched } = makeUpdater({ releases: [rel('0.2.0')] }, { lastSignalAt: () => (++n < 4 ? nowSec() - 5 : nowSec() - 61) })
    await u.tick()
    u.stop()
    expect(n).toBeGreaterThanOrEqual(4)
    expect(launched).toHaveLength(1)
  })

  it('tín hiệu về liên tục quá thời gian chờ: bỏ lần này, không cài', async () => {
    const nowSec = () => Math.floor(Date.now() / 1000)
    const { u, launched } = makeUpdater({ releases: [rel('0.2.0')] }, { lastSignalAt: () => nowSec(), idleWaitMaxMs: 50 })
    await u.tick()
    u.stop()
    expect(launched).toHaveLength(0)
    expect(u.view().lastError).toMatch(/Chờ lúc rảnh/)
  })

  it('tắt "Tự cài": chỉ báo có bản mới, không tải', async () => {
    const { u, gh, launched } = makeUpdater({ releases: [rel('0.2.0')] })
    expect(u.saveSettings({ autoInstall: false }).ok).toBe(true)
    await u.tick()
    u.stop()
    expect(launched).toHaveLength(0)
    expect(gh.calls).toHaveLength(1)
    expect(u.view().newer).toBe(true)
  })

  it('không phải Windows / không chạy từ bộ cài: vẫn báo bản mới nhưng không tự cài', async () => {
    const a = makeUpdater({ releases: [rel('0.2.0')] }, { platform: 'linux' })
    await a.u.tick()
    a.u.stop()
    expect(a.launched).toHaveLength(0)
    expect(a.u.view().canInstall).toBe(false)
    expect(a.u.view().cannotInstallReason).toMatch(/Windows/)
    const b = makeUpdater({ releases: [rel('0.2.0')] }, { installDir: tmp('ocean-portable-') })
    expect(b.u.view().cannotInstallReason).toMatch(/không chạy từ bộ cài/)
    const c = makeUpdater({ releases: [rel('0.2.0')] }, { disabled: true })
    expect(c.u.view().cannotInstallReason).toMatch(/OCEAN_UPDATE=0/)
  })

  it('bản đã có không mới hơn: không tải gì', async () => {
    const { u, gh, launched } = makeUpdater({ releases: [rel('0.1.3'), rel('0.1.2')] })
    await u.tick()
    u.stop()
    expect(launched).toHaveLength(0)
    expect(gh.calls).toHaveLength(1)
    expect(u.view().newer).toBe(false)
  })

  it('trình cập nhật báo khôi phục bản cũ: ghi lại, không tự cài lại bản đó, nhưng "Cập nhật ngay" vẫn cài được', async () => {
    const { u, dataDir, launched } = makeUpdater({ releases: [rel('0.2.0')] })
    mkdirSync(path.join(dataDir, 'updates'), { recursive: true })
    writeFileSync(path.join(dataDir, 'updates', 'result.json'), `\uFEFF${JSON.stringify({ from: '0.1.3', to: '0.2.0', at: 1, result: 'rolled_back', message: 'Server không trả lời' })}`)
    const v = u.view()
    expect(v.lastInstall?.result).toBe('rolled_back')
    expect(v.failedVersion).toBe('0.2.0')
    expect(existsSync(path.join(dataDir, 'updates', 'result.json'))).toBe(false)
    await u.tick()
    expect(launched).toHaveLength(0)
    const r = await u.install(true)
    u.stop()
    expect(r.ok).toBe(true)
    expect(launched).toHaveLength(1)
  })

  it('Server mới lên đúng phiên bản: đánh dấu cập nhật thành công', () => {
    const dataDir = tmp('ocean-upd-')
    writeFileSync(path.join(dataDir, 'update-state.json'), JSON.stringify({ installing: { version: '0.2.0', from: '0.1.3', startedAt: Date.now() } }))
    const u = new Updater({ dataDir, currentVersion: '0.2.0', log: quiet, port: 8090 })
    const v = u.view()
    expect(v.installing).toBeNull()
    expect(v.lastInstall).toMatchObject({ from: '0.1.3', to: '0.2.0', result: 'ok' })
  })

  it('trình cập nhật im lặng quá 20 phút: coi như hỏng, không tự cài lại bản đó', () => {
    const dataDir = tmp('ocean-upd-')
    writeFileSync(path.join(dataDir, 'update-state.json'), JSON.stringify({ installing: { version: '0.2.0', from: '0.1.3', startedAt: Date.now() - 21 * 60_000 } }))
    const u = new Updater({ dataDir, currentVersion: '0.1.3', log: quiet, port: 8090 })
    const v = u.view()
    expect(v.lastInstall?.result).toBe('unknown')
    expect(v.failedVersion).toBe('0.2.0')
  })

  it('đang chờ trình cập nhật thì không giao lần nữa', async () => {
    const { u, launched } = makeUpdater({ releases: [rel('0.2.0')] })
    await u.tick()
    const r = await u.install(true)
    u.stop()
    expect(r.ok).toBe(false)
    expect(launched).toHaveLength(1)
  })

  it('trình cập nhật không chạy được: báo lỗi, bỏ trạng thái đang cài', async () => {
    const { u } = makeUpdater({ releases: [rel('0.2.0')] }, { launch: async () => { throw new Error('access denied') } })
    await u.tick()
    u.stop()
    expect(u.view().installing).toBeNull()
    expect(u.view().lastError).toMatch(/access denied/)
  })
})

describe('lịch kiểm và cài đặt', () => {
  it('mặc định 6 giờ, lưu vào update-settings.json; 0 = tắt (không hẹn lần kiểm)', () => {
    const { u, dataDir } = makeUpdater({})
    u.start()
    expect(u.settings()).toEqual({ checkHours: 6, autoInstall: true })
    expect(u.view().nextCheckAt).not.toBeNull()
    expect(u.saveSettings({ checkHours: 0 }).ok).toBe(true)
    expect(u.view().nextCheckAt).toBeNull()
    expect(JSON.parse(readFileSync(path.join(dataDir, 'update-settings.json'), 'utf8'))).toEqual({ checkHours: 0, autoInstall: true })
    expect(u.saveSettings({ checkHours: 500 }).ok).toBe(false)
    u.stop()
  })

  it('lần kiểm kế tiếp = lần kiểm trước + chu kỳ (không dồn lượt sau khi khởi động lại)', async () => {
    const { u } = makeUpdater({ releases: [] })
    await u.check(false)
    u.start()
    const v = u.view()
    expect((v.nextCheckAt ?? 0) - (v.lastCheckAt ?? 0)).toBeGreaterThanOrEqual(6 * 3_600_000 - 1000)
    u.stop()
  })
})

describe('/api/update trên Server', () => {
  let app: App | null = null
  afterEach(() => {
    app?.close()
    app = null
  })
  async function start(u: Updater) {
    app = createApp(baseCfg(), { update: u })
    await new Promise<void>((r) => app?.server.listen(0, '127.0.0.1', r))
    return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  }
  const H = { 'content-type': 'application/json', 'x-ocean-setup': '1' }

  it('chỉ từ chính VPS; POST phải có x-ocean-setup; đổi cài đặt và kiểm tra ngay', async () => {
    const { u } = makeUpdater({ releases: [rel('0.2.0')] })
    const base = await start(u)
    expect((await fetch(`${base}/api/update`, { headers: { 'cf-connecting-ip': '8.8.8.8' } })).status).toBe(403)
    const g = (await (await fetch(`${base}/api/update`)).json()) as { current: string; settings: { checkHours: number } }
    expect(g.current).toBe('0.1.3')
    expect(g.settings.checkHours).toBe(6)
    expect((await fetch(`${base}/api/update`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"check"}' })).status).toBe(400)
    const bad = await fetch(`${base}/api/update`, { method: 'POST', headers: H, body: '{"action":"settings","checkHours":-1}' })
    expect(bad.status).toBe(400)
    const ok = (await (await fetch(`${base}/api/update`, { method: 'POST', headers: H, body: '{"action":"settings","checkHours":12,"autoInstall":false}' })).json()) as { ok: boolean; view: { settings: unknown } }
    expect(ok.view.settings).toEqual({ checkHours: 12, autoInstall: false })
    const chk = (await (await fetch(`${base}/api/update`, { method: 'POST', headers: H, body: '{"action":"check"}' })).json()) as { view: { newer: boolean; latest: { version: string } } }
    expect(chk.view.newer).toBe(true)
    expect(chk.view.latest.version).toBe('0.2.0')
    u.stop()
  })

  it('Cập nhật ngay khi chưa có bản mới, hoặc máy không cài được: 400 kèm lý do', async () => {
    const { u } = makeUpdater({ releases: [] }, { platform: 'linux' })
    const base = await start(u)
    const r = await fetch(`${base}/api/update`, { method: 'POST', headers: H, body: '{"action":"install"}' })
    expect(r.status).toBe(400)
    expect(((await r.json()) as { error: string }).error).toMatch(/Windows/)
    u.stop()
  })

  it('giao diện: trang Cài đặt hiện bản đang chạy, chu kỳ 6 giờ; đổi chu kỳ thì lưu', async () => {
    const { u, dataDir } = makeUpdater({ releases: [rel('0.2.0')] })
    await u.check(false)
    const base = await start(u)
    const html = readFileSync('ui/index.html', 'utf8').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: `${base}/#setup`, pretendToBeVisual: true })
    const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void }
    trackPage(w)
    w.fetch = ((p: string, o: RequestInit = {}) => fetch(`${base}${p}`, o)) as typeof fetch
    const doc = dom.window.document
    ;(doc.getElementById('setupView') as HTMLElement).hidden = false
    w.eval(readFileSync('ui/update.js', 'utf8'))
    await waitFor(() => (doc.getElementById('updStatus')?.textContent ?? '').includes('Có bản mới'))
    expect(doc.getElementById('updCard')?.hidden).toBe(false)
    expect(doc.getElementById('updStatus')?.textContent).toContain('Đang chạy phiên bản 0.1.3')
    expect(doc.getElementById('updStatus')?.textContent).toContain('Có bản mới 0.2.0')
    const sel = doc.getElementById('updHours') as HTMLSelectElement
    expect(sel.value).toBe('6')
    sel.value = '24'
    sel.dispatchEvent(new dom.window.Event('change'))
    const file = path.join(dataDir, 'update-settings.json')
    await waitFor(() => existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).checkHours === 24)
    expect(JSON.parse(readFileSync(path.join(dataDir, 'update-settings.json'), 'utf8')).checkHours).toBe(24)
    await closePage(w)
    u.stop()
  })
})
