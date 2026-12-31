import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { normalizeSettings, readSettings } from '../src/server/settings'
import { deriveServerKey } from '../src/shared/connect'
import { signBody } from '../src/shared/hmac'
import { defaultProfitCfg, pfCfgOf, pfFlat, restampPf, sanitizePfPart } from '../src/shared/profit-cfg'
import { mergeStamped, restamp } from '../src/shared/stamped'
import { mergeTgDocs, sanitizeTgDoc } from '../src/shared/telegram'
import { normalizeVpsSettings, sanitizeVsPart } from '../src/shared/vps-settings'
import { type Env, handle } from '../worker/src/handler'
import { EA_KEY, SYNC_KEY, baseCfg, fakeD1 } from './helpers'
import { closePages, trackPage } from './dom'

/**
 * worker-parity (bản 0.1.7): trang Worker có đủ cài đặt của bản cài (ảnh tổng kết, cài đặt chung của VPS), đồng bộ hai chiều theo từng trường,
 * xem trước ảnh nhờ VPS vẽ (VPS tắt thì Worker vẽ SVG bằng số liệu mẫu), gửi ngay nhờ VPS gửi. Không gọi Telegram/Zalo thật.
 */
const NOW = 1_800_000_000
const VPS = 'vps-par-01'
const WORKER = 'https://worker.test'
const VPS_ORIGIN = 'https://vps-par.trycloudflare.com'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const quiet = { debug() {}, info() {}, warn() {}, error() {} }

describe('gộp theo từng trường (mỗi trường một mốc sửa)', () => {
  it('hai bên sửa cùng lúc hai trường khác nhau: giữ cả hai; cùng một trường: bên sửa sau thắng, hòa thì bên chính', () => {
    const base = restamp(undefined, { a: 1, b: 'x', c: true }, 100)
    const w = restamp(base, { a: 2, b: 'x', c: true }, 110) // Worker đổi a
    const v = restamp(base, { a: 1, b: 'y', c: true }, 111) // VPS đổi b
    expect(mergeStamped(w, v)?.v).toEqual({ a: 2, b: 'y', c: true })
    expect(mergeStamped(v, w)?.v).toEqual({ a: 2, b: 'y', c: true })
    const w2 = restamp(base, { a: 5, b: 'x', c: true }, 120)
    const v2 = restamp(base, { a: 7, b: 'x', c: true }, 130)
    expect(mergeStamped(w2, v2)?.v.a).toBe(7)
    expect(mergeStamped(v2, w2)?.v.a).toBe(7)
    // Sửa hai lần trong cùng một giây vẫn tăng mốc; trường biến mất thành null (không hồi sinh khi gộp).
    const again = restamp(w2, { a: 6, b: 'x' }, 120)
    expect(again.at.a).toBe(121)
    expect(again.v.c).toBeNull()
    expect(mergeStamped(again, w2)?.v.c).toBeNull()
    // Một bên vắng (bản cũ): giữ bên kia.
    expect(mergeStamped(undefined, w)).toBe(w)
  })

  it('ảnh tổng kết: phẳng ⇄ cấu hình, cài riêng nhóm là khóa riêng; phần quá lớn / sai mẫu bị bỏ', () => {
    const c = { ...defaultProfitCfg(), theme: 'gold' as const, groups: { c_aaaaaaaaaaaa: { mode: 'all' as const, ea_only: false } } }
    const p = restampPf(undefined, c, NOW)
    expect(p.v['g:c_aaaaaaaaaaaa']).toEqual({ mode: 'all', ea_only: false })
    expect(pfCfgOf(p)).toEqual(c)
    expect(pfFlat(pfCfgOf(sanitizePfPart(JSON.parse(JSON.stringify(p)))))).toEqual(pfFlat(c))
    expect(sanitizePfPart({ v: { 'x-y': 1 }, at: { 'x-y': NOW } })?.v).toEqual({})
    expect(sanitizePfPart({ v: { logo: 'a'.repeat(600 * 1024) }, at: { logo: NOW } })).toBeUndefined()
    // Giá trị hỏng ở một trường lấy mặc định, các trường khác giữ.
    expect(pfCfgOf({ v: { every_h: 7, theme: 'gold' }, at: { every_h: NOW, theme: NOW } })).toMatchObject({ every_h: 6, theme: 'gold' })
  })

  it('cài đặt chung: Worker và VPS kiểm y như nhau (cùng câu báo lỗi); không bao giờ nhận mã kết nối hay cổng Gateway', () => {
    for (const bad of [{ accounts: '12a' }, { symbolMap: 'XAUUSD' }, { tfs: 'M7' }, { retentionDays: '-1' }]) {
      const a = normalizeVpsSettings(bad)
      const b = normalizeSettings(bad)
      expect(a.ok).toBe(false)
      expect(b.ok).toBe(false)
      if (!a.ok && !b.ok) expect(a.error).toBe(b.error)
    }
    const s = sanitizeVsPart({ v: { tfs: ['M5'], connectCode: 'ocean1.x', gatewayPort: 1234, accounts: ['1x'] }, at: { tfs: NOW, connectCode: NOW, gatewayPort: NOW, accounts: NOW } })
    expect(s?.v).toEqual({ tfs: ['M5'] })
  })

  it('bản đồng bộ cũ (không có pf/vs) gộp với bản mới: giữ phần của bản mới', () => {
    const p = restampPf(undefined, { ...defaultProfitCfg(), theme: 'gold' }, NOW)
    const newer = sanitizeTgDoc({ v: 1, bots: [], chats: [], pf: p, vs: { v: { tfs: ['M5'] }, at: { tfs: NOW } } })
    const older = sanitizeTgDoc({ v: 1, bots: [], chats: [] })
    const m = mergeTgDocs(older, newer, NOW)
    expect(pfCfgOf(m.pf).theme).toBe('gold')
    expect(m.vs?.v.tfs).toEqual(['M5'])
  })
})

describe('VPS ⇄ Worker: ảnh tổng kết + cài đặt chung sửa được ở cả hai nơi', () => {
  let dir = ''
  let app: App
  let base = ''
  let now = NOW
  let env: Env & { DB: ReturnType<typeof fakeD1> }
  let admin = ''
  let vpsUp = true
  let pending: Promise<unknown>[] = []
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
  let tgCalls = 0
  // Mạng giả: Worker gọi VPS (https://vps-par…) → Server cục bộ; VPS gọi Worker → handle(); Telegram → đếm (không gửi thật).
  const net = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    if (u.origin === 'https://api.telegram.org') {
      tgCalls++
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { headers: { 'content-type': 'application/json' } })
    }
    if (u.origin === VPS_ORIGIN) {
      if (!vpsUp) throw new TypeError('fetch failed')
      return fetch(`${base}${u.pathname}${u.search}`, init)
    }
    if (u.origin === WORKER) return handle(new Request(String(input), init), env, ctx, { now: () => now, fetchFn: net })
    throw new Error(`không được gọi mạng: ${String(input)}`)
  }) as typeof fetch
  const call = (p: string, init: RequestInit = {}) => handle(new Request(`${WORKER}${p}`, { ...init, headers: { ...(init.headers as Record<string, string>), origin: WORKER, cookie: admin } }), env, ctx, { now: () => now, fetchFn: net })
  const send = async (method: string, p: string, body?: unknown) => {
    const r = await call(p, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json()) as Record<string, any> }
  }
  const local = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', 'x-ocean-setup': '1' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json()) as Record<string, any> }
  }
  /** Một vòng đồng bộ đầy đủ: VPS gửi phần sửa (nếu có) rồi tải bản mới nhất của Worker. */
  const sync = async () => {
    await Promise.all(pending.splice(0))
    await app.telegram.syncNow()
    app.telegram.onPull({ tg_rev: 9999 })
    await app.telegram.syncNow()
  }

  beforeEach(async () => {
    now = NOW
    vpsUp = true
    pending = []
    tgCalls = 0
    dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-parity-'))
    env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: 'admin-initial-pass' }
    const lr = await handle(new Request(`${WORKER}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: WORKER }, body: JSON.stringify({ username: 'admin', password: 'admin-initial-pass' }) }), env, ctx, { now: () => now, fetchFn: net })
    admin = (lr.headers.get('set-cookie') ?? '').split(';')[0] as string
    await send('POST', '/api/password', { current: 'admin-initial-pass', next: 'admin-real-pass-9' })
    env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, ?, ?, ?)').run(VPS, VPS_ORIGIN, now, 1, 'VPS Par', now)
    const key = await deriveServerKey(SYNC_KEY, VPS)
    const cfg = baseCfg({ workerUrl: WORKER, syncKey: key, serverId: VPS, settingsFile: path.join(dir, 'settings.json') })
    const setup = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir, OCEAN_WORKER_URL: WORKER, OCEAN_SYNC_KEY: key, OCEAN_SERVER_ID: VPS }, log: quiet, apply: async () => null })
    app = createApp(cfg, { clock: () => now, setup, telegramFetch: net, renderPng: async () => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]) })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  })
  afterEach(async () => {
    app.close()
    await sleep(20)
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('sửa ảnh tổng kết trên VPS → Worker thấy; sửa trên Worker → VPS nhận; sửa cùng lúc hai trường khác nhau không mất trường nào', async () => {
    const r = await local('PATCH', '/api/profit', { theme: 'gold', every_h: 3, title: 'OCEAN VIP · Gold' })
    expect(r.status).toBe(200)
    await sync()
    const w = await send('GET', `/api/pf/${VPS}`)
    expect(w.status).toBe(200)
    expect(w.json.cfg).toMatchObject({ theme: 'gold', every_h: 3, title: 'OCEAN VIP · Gold' })
    expect(w.json.sync.vps_synced).toBe(true)

    // Cùng lúc: Worker đổi ngôn ngữ + ngưỡng, VPS (chưa kịp tải về) đổi màu lại và chu kỳ.
    now += 10
    const wp = await send('PATCH', `/api/pf/${VPS}`, { lang: 'vi', goal_pct: '2,5' })
    expect(wp.status).toBe(200)
    expect(wp.json.cfg).toMatchObject({ lang: 'vi', goal_pct: 2.5, theme: 'gold' })
    now += 1
    await local('PATCH', '/api/profit', { theme: 'ocean', every_h: 12 })
    now += 1
    await sync()
    const v = (await local('GET', '/api/profit')).json.cfg
    expect(v).toMatchObject({ lang: 'vi', goal_pct: 2.5, theme: 'ocean', every_h: 12 })
    const w2 = (await send('GET', `/api/pf/${VPS}`)).json.cfg
    expect(w2).toEqual(v)

    // Worker kiểm như VPS: chu kỳ sai bị từ chối, câu báo tiếng Việt.
    const bad = await send('PATCH', `/api/pf/${VPS}`, { every_h: 7 })
    expect(bad.status).toBe(400)
    expect(bad.json.message).toContain('Chu kỳ tổng kết')
  })

  it('logo (ảnh ~200 KB) đi cùng bản đồng bộ hai chiều; bỏ logo trên Worker thì VPS cũng bỏ', async () => {
    const logo = `data:image/png;base64,${Buffer.alloc(200 * 1024, 7).toString('base64')}`
    expect((await local('PATCH', '/api/profit', { logo })).status).toBe(200)
    await sync()
    expect((await send('GET', `/api/pf/${VPS}`)).json.cfg.logo).toBe(logo)
    now += 5
    expect((await send('PATCH', `/api/pf/${VPS}`, { logo: null })).status).toBe(200)
    await sync()
    expect((await local('GET', '/api/profit')).json.cfg.logo).toBeNull()
  })

  it('nhóm nhận ảnh + cài riêng nhóm chọn trên Worker → VPS dùng đúng nhóm đó; đổi tài khoản mốc từ Worker thì cửa sổ chạm mốc tính lại', async () => {
    const bot = app.telegram.createBot({ name: 'Bot', token: '123456789:AAEabcdefghijklmnopqrstuvwxyz012345' })
    expect(bot.ok).toBe(true)
    const ch = app.telegram.createChat({ name: 'Nhóm VIP', chat_id: '-1001234567890', bot: bot.ok ? bot.id : null })
    expect(ch.ok).toBe(true)
    const cid = ch.ok ? (ch.id as string) : ''
    await sync()
    app.store.setMeta('profit_goal_map', JSON.stringify({ [cid]: NOW - 100 }))
    now += 5
    const p = await send('PATCH', `/api/pf/${VPS}`, { chats: [cid], groups: { [cid]: { mode: 'all', ea_only: false } }, login: '900001' })
    expect(p.status).toBe(200)
    await sync()
    const c = (await local('GET', '/api/profit')).json.cfg
    expect(c.chats).toEqual([cid])
    expect(c.groups[cid]).toEqual({ mode: 'all', ea_only: false })
    expect(c.login).toBe('900001')
    expect(app.store.getMeta('profit_goal_map')).toBe('{}')
  })

  it('Xem trước trên Worker: VPS vẽ PNG thật theo cấu hình đang thấy trên Worker; VPS tắt thì Worker vẽ SVG bằng số liệu mẫu', async () => {
    now += 3
    await send('PATCH', `/api/pf/${VPS}`, { title: 'Chỉ có trên Worker', theme: 'gold' })
    // Chưa đồng bộ về VPS: ảnh vẫn theo cấu hình của Worker (gửi kèm lời hỏi).
    let seen = ''
    const orig = app.profit.previewPng.bind(app.profit)
    app.profit.previewPng = (c, k, chat, n) => {
      seen = c.title
      return orig(c, k, chat, n)
    }
    const r = await send('POST', `/api/pf/${VPS}/preview`, { kind: 'period' })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ ok: true, source: 'vps', demo: true })
    expect(Buffer.from(r.json.png as string, 'base64').subarray(0, 4)).toEqual(Buffer.from([137, 80, 78, 71]))
    expect(seen).toBe('Chỉ có trên Worker')

    vpsUp = false
    const f = await send('POST', `/api/pf/${VPS}/preview`, { kind: 'goal' })
    expect(f.json).toMatchObject({ ok: true, source: 'worker', demo: true })
    expect(f.json.why).toContain('Không gọi được VPS')
    expect(f.json.svg).toMatch(/^<svg/)
    expect(f.json.svg).toContain('Chỉ có trên Worker')
    // Không vẽ/gửi gì qua Telegram.
    expect(tgCalls).toBe(0)
  })

  it('tiến độ từ VPS (tài khoản, kỳ tới); Gửi ngay nhờ VPS và báo lỗi của VPS nguyên văn; VPS từ chối lời hỏi không có chữ ký đúng', async () => {
    const st = await send('GET', `/api/pf/${VPS}/status`)
    expect(st.json).toMatchObject({ ok: true, vps: true })
    expect(st.json.next_period).toHaveProperty('text')
    const s = await send('POST', `/api/pf/${VPS}/send`, { kind: 'period' })
    expect(s.status).toBe(400)
    expect(s.json.message).toBe('Chưa chọn tài khoản làm mốc.')
    vpsUp = false
    const down = await send('GET', `/api/pf/${VPS}/status`)
    expect(down.json).toMatchObject({ ok: true, vps: false })
    const s2 = await send('POST', `/api/pf/${VPS}/send`, {})
    expect(s2.status).toBe(502)
    expect(s2.json.message).toContain('Chưa gửi được')

    const body = JSON.stringify({ op: 'send' })
    const nosig = await fetch(`${base}/api/profit/remote`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-ts': String(now) }, body })
    expect(nosig.status).toBe(401)
    const wrong = await fetch(`${base}/api/profit/remote`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-ts': String(now), 'x-ocean-sig': await signBody(SYNC_KEY, now, body) }, body })
    expect(wrong.status).toBe(401)
    const old = await fetch(`${base}/api/profit/remote`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-ts': String(now - 900), 'x-ocean-sig': await signBody(await deriveServerKey(SYNC_KEY, VPS), now - 900, body) }, body })
    expect(old.status).toBe(401)
    expect(tgCalls).toBe(0)
  })

  it('cài đặt chung: sửa trên Worker → VPS áp ngay (settings.json + cấu hình đang chạy, không dựng lại kết nối); sửa trên VPS → Worker thấy', async () => {
    await sync()
    const g = await send('GET', `/api/vset/${VPS}`)
    expect(g.json.known).toBe(true)
    expect(g.json.eff).toMatchObject({ retentionDays: 7 })
    now += 5
    const p = await send('PATCH', `/api/vset/${VPS}`, { symbolMap: 'XAUUSD=GOLD, EURUSD=EURUSDm', tfs: 'm5, M15', retentionDays: '14' })
    expect(p.status).toBe(200)
    expect(p.json.settings).toMatchObject({ symbolMap: { XAUUSD: 'GOLD', EURUSD: 'EURUSDm' }, tfs: ['M5', 'M15'], retentionDays: 14 })
    await sync()
    const s = readSettings(path.join(dir, 'settings.json'))
    expect(s).toMatchObject({ symbolMap: { XAUUSD: 'GOLD', EURUSD: 'EURUSDm' }, tfs: ['M5', 'M15'], retentionDays: 14 })
    expect(s.connectCode).toBeUndefined()
    const view = (await local('GET', '/api/setup')).json
    expect(view).toMatchObject({ symbolMap: { XAUUSD: 'GOLD', EURUSD: 'EURUSDm' }, tfs: ['M5', 'M15'], retentionDays: 14 })

    // Sửa trên VPS (trang Cài đặt): Worker thấy giá trị mới và giá trị VPS đang chạy.
    now += 5
    const lv = await local('POST', '/api/setup', { accounts: '900001, 900002', tfs: null })
    expect(lv.status).toBe(200)
    expect(lv.json.view).toMatchObject({ connected: true, serverId: VPS })
    await sync()
    const g2 = (await send('GET', `/api/vset/${VPS}`)).json
    expect(g2.settings).toMatchObject({ accounts: ['900001', '900002'], tfs: null, retentionDays: 14 })
    // 0.2.3: chưa đặt khung chung = mọi khung (VPS báo [] thay vì null = "theo gateway.env").
    expect(g2.eff).toMatchObject({ accounts: ['900001', '900002'], tfs: [] })

    // Sai thì Worker báo đúng câu của VPS và không lưu.
    const bad = await send('PATCH', `/api/vset/${VPS}`, { tfs: 'M7' })
    expect(bad.status).toBe(400)
    expect(bad.json.message).toContain('Khung giờ "M7" không hợp lệ')
    // Ô trống = về mặc định.
    now += 5
    await send('PATCH', `/api/vset/${VPS}`, { symbolMap: '' })
    await sync()
    expect(readSettings(path.join(dir, 'settings.json')).symbolMap).toBeUndefined()
  })

  it('trang Worker thật: tab Ảnh tổng kết (đổi màu, lưu, xem trước) và tab Cài đặt VPS (lưu khung giờ)', async () => {
    await sync()
    const windows: { close: () => void }[] = []
    try {
      const res = await call('/')
      expect(res.headers.get('content-security-policy')).toMatch(/img-src data:/)
      const page = await res.text()
      const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
      const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/` })
      const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event }
      trackPage(w)
      windows.push(w)
      w.confirm = () => true
      w.fetch = (async (u: string, o: RequestInit = {}) => call(u, o)) as typeof fetch
      w.eval(script)
      const doc = dom.window.document
      const until = async (cond: () => boolean, what: string) => {
        for (let i = 0; i < 300; i++) {
          if (cond()) return
          await sleep(20)
        }
        throw new Error(`Chờ quá lâu: ${what}\n${doc.body.textContent?.slice(0, 1200)}`)
      }
      const tab = (label: string) => ([...doc.querySelectorAll('button.tab')].find((b) => b.textContent === label) as HTMLButtonElement).click()
      await until(() => doc.querySelectorAll('button.tab').length > 0, 'trang chính')
      tab('Ảnh tổng kết')
      await until(() => doc.querySelector('form[data-form="pfSave"]') !== null, 'form ảnh tổng kết')
      await until(() => (doc.body.textContent ?? '').includes('Kỳ tới'), 'tiến độ từ VPS')
      const theme = doc.querySelector('select[data-pf="theme"]') as HTMLSelectElement
      theme.value = 'gold'
      theme.dispatchEvent(new w.Event('change', { bubbles: true }))
      const title = doc.querySelector('input[data-pf="title"]') as HTMLInputElement
      title.value = 'Tiêu đề từ trang Worker'
      title.dispatchEvent(new w.Event('input', { bubbles: true }))
      ;(doc.querySelector('form[data-form="pfSave"]') as HTMLFormElement).dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
      await until(() => !doc.querySelector('[data-role="pfDirty"]') && (doc.querySelector('input[data-pf="title"]') as HTMLInputElement)?.value === 'Tiêu đề từ trang Worker', 'đã lưu')
      expect((await send('GET', `/api/pf/${VPS}`)).json.cfg).toMatchObject({ theme: 'gold', title: 'Tiêu đề từ trang Worker' })
      ;([...doc.querySelectorAll('button')].find((b) => b.textContent === 'Xem trước ảnh') as HTMLButtonElement).click()
      await until(() => (doc.querySelector('[data-role="pfPv"] img') as HTMLImageElement | null)?.getAttribute('src')?.startsWith('data:image/png;base64,') === true, 'ảnh xem trước')
      expect(doc.querySelector('[data-role="pfPrevNote"]')?.textContent).toContain('VPS vẽ')

      tab('Cài đặt VPS')
      await until(() => doc.querySelector('form[data-form="vsSave"]') !== null, 'form cài đặt VPS')
      const tfs = doc.querySelector('form[data-form="vsSave"] input[name="tfs"]') as HTMLInputElement
      tfs.value = 'M3, H1'
      ;(doc.querySelector('form[data-form="vsSave"]') as HTMLFormElement).dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
      await until(() => (doc.querySelector('form[data-form="vsSave"] input[name="tfs"]') as HTMLInputElement | null)?.defaultValue === 'M3, H1', 'đã lưu khung giờ')
      await sync()
      expect(readSettings(path.join(dir, 'settings.json')).tfs).toEqual(['M3', 'H1'])
      // Lọc tín hiệu trùng giá (0.2.3): VPS báo giá trị đang dùng; sửa ở Worker thì VPS nhận khi đồng bộ.
      await until(() => (doc.querySelector('form[data-form="vsDedup"]')?.textContent ?? '').includes('VPS đang dùng: bật, lệch tối đa 0, trong 15 phút'), 'lọc trùng VPS đang dùng')
      const dTol = doc.querySelector('form[data-form="vsDedup"] input[name="dedupTol"]') as HTMLInputElement
      dTol.value = '0.5'
      ;(doc.querySelector('form[data-form="vsDedup"] input[name="dedupOn"]') as HTMLInputElement).checked = false
      ;(doc.querySelector('form[data-form="vsDedup"]') as HTMLFormElement).dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
      await until(() => (doc.querySelector('form[data-form="vsDedup"] input[name="dedupTol"]') as HTMLInputElement | null)?.defaultValue === '0.5', 'đã lưu lọc trùng')
      await sync()
      expect(readSettings(path.join(dir, 'settings.json'))).toMatchObject({ dedupOn: false, dedupTol: 0.5 })
      expect(doc.body.textContent).toContain('Chỉ sửa được trên chính VPS')
      expect(tgCalls).toBe(0)
    } finally {
      await closePages(windows)
    }
  })
})
