import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { SetupController } from '../src/server/setup'
import { deriveServerKey } from '../src/shared/connect'
import { VPS_SETTING_KEYS, VS_KEYS, normalizeVpsUpdate, normalizeVsEdit, sanitizeVsPart } from '../src/shared/vps-settings'
import { type Env, handle } from '../worker/src/handler'
import { EA_KEY, SYNC_KEY, baseCfg, fakeD1, readSource } from './helpers'
import { closePages, trackPage } from './dom'

/**
 * ui-parity (bản 0.1.8): Worker sửa được chu kỳ tự kiểm bản mới + Tự cài của VPS (đồng bộ hai chiều qua TgDoc.vs, VPS áp vào Updater),
 * thấy trạng thái cập nhật của VPS; giao diện mới của hai trang (thẻ nhóm, thanh tab, mục lục Cài đặt, nút lên đầu trang) chạy được;
 * và một phép kiểm "đủ cài đặt": mỗi trường cài được theo nhóm Telegram/Zalo trên bản cài đều có chỗ sửa trên trang Worker.
 * Không gọi Telegram/Zalo thật.
 */
const NOW = 1_800_000_000
const VPS = 'vps-uip-01'
const WORKER = 'https://worker.test'
const VPS_ORIGIN = 'https://vps-uip.trycloudflare.com'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const quiet = { debug() {}, info() {}, warn() {}, error() {} }

describe('kiểm hai khóa cập nhật (updHours, updAuto)', () => {
  it('nhận số giờ 0..168 và bật/tắt; sai thì báo tiếng Việt; null hoặc rỗng = về mặc định', () => {
    expect(normalizeVpsUpdate({ updHours: '24', updAuto: false })).toEqual({ ok: true, value: { updHours: 24, updAuto: false }, remove: [] })
    expect(normalizeVpsUpdate({ updHours: 0 })).toMatchObject({ ok: true, value: { updHours: 0 } })
    expect(normalizeVpsUpdate({ updHours: '', updAuto: null })).toEqual({ ok: true, value: {}, remove: ['updHours', 'updAuto'] })
    for (const bad of [{ updHours: 169 }, { updHours: '1.5' }, { updHours: -1 }, { updAuto: 'yes' }]) {
      const r = normalizeVpsUpdate(bad)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toMatch(/Chu kỳ kiểm tra|Tùy chọn tự cài/)
    }
    // Lần sửa từ Worker kiểm cả hai nhóm khóa; settings.json vẫn chỉ có các khóa cũ.
    expect(normalizeVsEdit({ tfs: 'M5', updHours: 12 })).toMatchObject({ ok: true, value: { tfs: ['M5'], updHours: 12 } })
    expect(normalizeVsEdit({ tfs: 'M7', updHours: 12 }).ok).toBe(false)
    expect(VPS_SETTING_KEYS).not.toContain('updHours')
    expect(VS_KEYS).toEqual([...VPS_SETTING_KEYS, 'updHours', 'updAuto'])
  })

  it('bản đồng bộ giữ hai khóa và trạng thái cập nhật đã làm sạch; giá trị hỏng bị bỏ', () => {
    const p = sanitizeVsPart({
      v: { updHours: 24, updAuto: 'x', tfs: ['M5'] },
      at: { updHours: NOW, updAuto: NOW, tfs: NOW },
      eff: { accounts: [], symbolMap: null, tfs: null, retentionDays: 7, defaultRetentionDays: 7, upd: { current: '0.1.8', latest: '<b>9</b>', newer: 'yes', lastCheckAt: NOW * 1000, nextCheckAt: -5, canInstall: true, reason: 'a\u0000b', phase: 'idle' } },
    })
    expect(p?.v).toEqual({ updHours: 24, tfs: ['M5'] })
    expect(p?.eff?.upd).toEqual({ current: '0.1.8', latest: null, newer: false, lastCheckAt: NOW * 1000, nextCheckAt: null, canInstall: true, reason: 'a b', phase: 'idle' })
  })
})

describe('Worker sửa chu kỳ kiểm / Tự cài của VPS (VPS thật + Worker thật, mạng giả)', () => {
  let now = NOW
  let dir = ''
  let base = ''
  let app: App
  let env: Env & { DB: ReturnType<typeof fakeD1> }
  let admin = ''
  let pending: Promise<unknown>[] = []
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) }
  // Updater giả: giữ cài đặt trong bộ nhớ, ghi lại mỗi lần lưu.
  let upd = { checkHours: 6, autoInstall: true }
  const saves: Record<string, unknown>[] = []
  const update = {
    http: async () => false,
    settings: () => ({ ...upd }),
    saveSettings: (input: unknown) => {
      const b = input as Record<string, unknown>
      if (b.checkHours !== undefined && (typeof b.checkHours !== 'number' || b.checkHours < 0 || b.checkHours > 168)) return { ok: false as const, error: 'sai' }
      saves.push(b)
      upd = { ...upd, ...(b as typeof upd) }
      return { ok: true as const }
    },
    view: () => ({ current: '0.1.8', latest: { version: '0.1.9', tag: 'server-v0.1.9', name: '', publishedAt: '', url: '' }, newer: true, settings: { ...upd }, phase: 'idle', lastCheckAt: NOW * 1000, lastCheckOk: true, lastError: '', rateLimitedUntil: null, nextCheckAt: (NOW + 3600) * 1000, canInstall: false, cannotInstallReason: 'Chỉ tự cài được trên Windows (VPS cài bằng bộ cài).', failedVersion: null, lastInstall: null, installing: null, now: NOW * 1000 }),
  }
  const net = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    if (u.origin === 'https://api.telegram.org') return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { headers: { 'content-type': 'application/json' } })
    if (u.origin === VPS_ORIGIN) return fetch(`${base}${u.pathname}${u.search}`, init)
    if (u.origin === WORKER) return handle(new Request(String(input), init), env, ctx, { now: () => now, fetchFn: net })
    throw new Error(`không được gọi mạng: ${String(input)}`)
  }) as typeof fetch
  const call = (p: string, init: RequestInit = {}) => handle(new Request(`${WORKER}${p}`, { ...init, headers: { ...(init.headers as Record<string, string>), origin: WORKER, cookie: admin } }), env, ctx, { now: () => now, fetchFn: net })
  const send = async (method: string, p: string, body?: unknown) => {
    const r = await call(p, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json()) as Record<string, any> }
  }
  const sync = async () => {
    await Promise.all(pending.splice(0))
    await app.telegram.syncNow()
    app.telegram.onPull({ tg_rev: 9999 })
    await app.telegram.syncNow()
  }

  beforeEach(async () => {
    now = NOW
    pending = []
    upd = { checkHours: 6, autoInstall: true }
    saves.length = 0
    dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-uip-'))
    env = { DB: fakeD1(readFileSync('worker/schema.sql', 'utf8')), SYNC_KEY, ADMIN_PASSWORD: 'admin-initial-pass' }
    const lr = await handle(new Request(`${WORKER}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: WORKER }, body: JSON.stringify({ username: 'admin', password: 'admin-initial-pass' }) }), env, ctx, { now: () => now, fetchFn: net })
    admin = (lr.headers.get('set-cookie') ?? '').split(';')[0] as string
    await send('POST', '/api/password', { current: 'admin-initial-pass', next: 'admin-real-pass-9' })
    env.DB.raw.prepare('INSERT INTO servers (id, url, seen, owner, name, created) VALUES (?, ?, ?, ?, ?, ?)').run(VPS, VPS_ORIGIN, now, 1, 'VPS UIP', now)
    const key = await deriveServerKey(SYNC_KEY, VPS)
    const cfg = baseCfg({ workerUrl: WORKER, syncKey: key, serverId: VPS, settingsFile: path.join(dir, 'settings.json') })
    const setup = new SetupController({ cfg, env: { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir, OCEAN_WORKER_URL: WORKER, OCEAN_SYNC_KEY: key, OCEAN_SERVER_ID: VPS }, log: quiet, apply: async () => null })
    app = createApp(cfg, { clock: () => now, setup, telegramFetch: net, update: update as never, renderPng: async () => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]) })
    await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  })
  afterEach(async () => {
    app.close()
    await sleep(20)
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })

  it('VPS gửi chu kỳ + trạng thái lên Worker; Worker đổi → VPS áp vào Updater; giá trị sai bị Worker từ chối; settings.json không có hai khóa này', async () => {
    await sync()
    const w = await send('GET', `/api/vset/${VPS}`)
    expect(w.status).toBe(200)
    expect(w.json.settings).toMatchObject({ updHours: 6, updAuto: true })
    expect(w.json.eff.upd).toMatchObject({ current: '0.1.8', latest: '0.1.9', newer: true, canInstall: false })

    now += 10
    const p = await send('PATCH', `/api/vset/${VPS}`, { updHours: 24, updAuto: false })
    expect(p.status).toBe(200)
    expect(p.json.settings).toMatchObject({ updHours: 24, updAuto: false })
    await sync()
    expect(upd).toEqual({ checkHours: 24, autoInstall: false })
    expect(saves.at(-1)).toEqual({ checkHours: 24, autoInstall: false })
    // Các khóa khác không bị đụng; settings.json (nếu có) không chứa khóa cập nhật.
    const sf = path.join(dir, 'settings.json')
    if (existsSync(sf)) expect(Object.keys(JSON.parse(readFileSync(sf, 'utf8')))).not.toContain('updHours')

    const bad = await send('PATCH', `/api/vset/${VPS}`, { updHours: 7.5 })
    expect(bad.status).toBe(400)
    expect(bad.json.message).toContain('Chu kỳ kiểm tra')

    // Đổi trên VPS (trang Cài đặt) → Worker thấy sau lần đồng bộ kế tiếp.
    now += 10
    upd = { checkHours: 3, autoInstall: false }
    app.telegram.localChanged()
    await sync()
    expect((await send('GET', `/api/vset/${VPS}`)).json.settings).toMatchObject({ updHours: 3, updAuto: false })
  })

  it('trang Worker thật: tab Cài đặt VPS có khối Cập nhật phần mềm, lưu chu kỳ mới; thẻ nhóm Telegram có huy hiệu trạng thái và cụm nút', async () => {
    const bot = app.telegram.createBot({ name: 'Bot', token: '123456789:AAEabcdefghijklmnopqrstuvwxyz012345' })
    app.telegram.createChat({ name: 'Nhóm VIP', chat_id: '-1001234567890', bot: bot.ok ? bot.id : null })
    await sync()
    const windows: { close: () => void }[] = []
    try {
      const page = await (await call('/')).text()
      const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page)?.[1] ?? ''
      const dom = new JSDOM(page.replace(/<script[\s\S]*<\/script>/, ''), { runScripts: 'outside-only', url: `${WORKER}/` })
      const w = dom.window as unknown as { fetch: typeof fetch; eval: (s: string) => unknown; close: () => void; confirm: () => boolean; Event: typeof Event }
      trackPage(w)
      windows.push(w)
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
      // Nút lên đầu trang được tạo một lần, không nhân lên khi vẽ lại.
      expect(doc.querySelectorAll('button.to-top').length).toBe(1)

      tab('Telegram')
      await until(() => doc.querySelector('[data-tg-chat] .ghead .badge') !== null, 'thẻ nhóm')
      expect(doc.querySelector('[data-tg-chat] .ghead .badge')?.textContent).toBe('Đang nhận tín hiệu')
      expect(doc.querySelectorAll('[data-tg-chat] .gacts button').length).toBe(5) // Kiểm tra, Mẫu tin, Sao chép cài đặt (0.2.2), Sửa, Xóa
      expect(doc.querySelectorAll('[data-tg-chat] form.gf').length).toBe(2)

      tab('Cài đặt VPS')
      await until(() => doc.querySelector('form[data-form="vsUpd"]') !== null, 'khối cập nhật')
      expect(doc.querySelector('form[data-form="vsUpd"]')?.textContent).toContain('VPS đang chạy bản 0.1.8')
      expect(doc.querySelector('form[data-form="vsUpd"]')?.textContent).toContain('0.1.9 (có bản mới)')
      const sel = doc.querySelector('select[name="updHours"]') as HTMLSelectElement
      expect(sel.value).toBe('6')
      sel.value = '12'
      ;(doc.querySelector('form[data-form="vsUpd"]') as HTMLFormElement).dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
      await until(() => (doc.querySelector('select[name="updHours"]') as HTMLSelectElement | null)?.getAttribute('data-v0') === '12', 'đã lưu chu kỳ')
      expect((await send('GET', `/api/vset/${VPS}`)).json.settings).toMatchObject({ updHours: 12, updAuto: true })
      await sync()
      expect(upd.checkHours).toBe(12)

      // 0.2.1: khối "Nến cho ảnh chart" (tab Cài đặt VPS): tự xin bảng terminal; VPS không trả lời thì vẫn sửa được bằng ba ô, Lưu → VPS nhận.
      await until(() => doc.querySelector('form[data-form="vsCt"]') !== null, 'khối nến ảnh chart')
      expect(doc.getElementById('vsCt')?.textContent).toBe('Nến cho ảnh chart: terminal lấy nến')
      await until(() => !/Đang tải danh sách terminal/.test(doc.querySelector('.vs-ct')?.textContent ?? ''), 'bảng terminal đã tải')
      const ct = doc.querySelector('form[data-form="vsCt"]') as HTMLFormElement
      ;(ct.elements.namedItem('chartMain') as HTMLInputElement).value = '5001'
      ;(ct.elements.namedItem('chartOff') as HTMLInputElement).value = '4002, 3001'
      ct.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }))
      for (let i = 0; i < 50; i++) {
        if ((await send('GET', `/api/vset/${VPS}`)).json.settings.chartOff) break
        await sleep(20)
      }
      expect((await send('GET', `/api/vset/${VPS}`)).json.settings).toMatchObject({ chartMain: '5001', chartOff: ['4002', '3001'] })
      await sync()
      expect(JSON.parse(readFileSync(path.join(dir, 'settings.json'), 'utf8'))).toMatchObject({ chartMain: '5001', chartOff: ['4002', '3001'] })
      expect((await (await fetch(`${base}/api/chart/terminals`)).json()) as unknown).toMatchObject({ main: '5001', off: ['4002', '3001'] })
    } finally {
      await closePages(windows)
    }
  })
})

describe('trang Cài đặt của bản cài: mục lục sáng theo mục, nút lên đầu trang', () => {
  it('nạp setup.js không lỗi, tạo đúng một nút lên đầu trang; bấm một mục ở mục lục thì mục đó sáng (aria-current)', async () => {
    const html = readSource('ui/index.html').replace(/<script[^>]*><\/script>/g, '')
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://127.0.0.1:8090/#setup' })
    const w = dom.window as unknown as { eval: (s: string) => unknown; fetch: typeof fetch; close: () => void; scrollTo: () => void }
    w.fetch = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch
    w.scrollTo = () => {}
    trackPage(w)
    ;(dom.window.Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {}
    try {
      w.eval(readSource('ui/fx.js'))
      w.eval(readSource('ui/setup.js'))
      const doc = dom.window.document
      expect(doc.querySelectorAll('button.to-top').length).toBe(1)
      const a = doc.querySelector('.setup-nav a[data-goto="tgCard"]') as HTMLAnchorElement
      a.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
      expect(a.classList.contains('on')).toBe(true)
      expect(a.getAttribute('aria-current')).toBe('true')
      expect(doc.querySelectorAll('.setup-nav a.on').length).toBe(1)
    } finally {
      await closePages([w])
    }
  })

  it('CSS: ô thêm nhóm giữ công tắc một dòng; "sau N phút" của cảnh báo không bẻ dòng; mục lục có kiểu .on', () => {
    expect(readSource('ui/telegram.css')).toContain('.tg-add .tg-inl{flex:none;white-space:nowrap}')
    expect(readSource('ui/app.css')).toContain('.hc-min{')
    expect(readSource('ui/app.css')).toContain('.setup-nav a.on{')
    expect(readSource('ui/health.js')).toContain("el('span','hc-min')")
    expect(readSource('ui/index.html')).toContain('Chu kỳ kiểm và ô Tự cài sửa được cả ở trang Worker')
  })
})

describe('đủ cài đặt: mỗi trường theo nhóm trên bản cài đều sửa được ở trang Worker', () => {
  const worker = ['worker/src/ui-telegram.ts', 'worker/src/ui-zalo.ts', 'worker/src/ui-skip.ts', 'worker/src/ui-chart.ts'].map(readSource).join('\n')
  it('Telegram: bot, nhận tín hiệu, trả lời tin cũ, cần Entry, symbol, link theo dõi, mẫu tin, loại tin, ảnh chart', () => {
    for (const k of ["'data-k': 'enabled'", "'data-k': 'reply_prev'", "'data-k': 'need_entry'", "'data-form': 'tgChatSyms'", "'data-form': 'tgChatFollow'", "'data-form': 'tgTpl'", "'data-change': 'msgSkip'", "'data-k': 'chart'", "'data-change': 'tgChatBot'", "'data-form': 'tgEditChat'", "'data-form': 'tgFmt'"]) expect(worker).toContain(k)
  })
  it('Zalo: bot, nhận tín hiệu, trích Entry, cần Entry, nhận ảnh tổng kết, symbol, link, mẫu tin, gửi thử', () => {
    const zl = readSource('worker/src/ui-zalo.ts')
    for (const k of ["'enabled'", "'quote_prev'", "'need_entry'", "'card'", "'data-form': 'zlGroupSyms'", "'data-form': 'zlGroupFollow'", "'data-change': 'zlGroupBot'", "'data-act': 'zlTestGroup'", "'data-form': 'zlEditGroup'"]) expect(zl).toContain(k)
  })
  it('kiểu ảnh chart theo nhóm (round 7, chart-style): khi có src/shared/chart-style.ts thì trang Worker phải có ô chart_style', () => {
    if (!existsSync('src/shared/chart-style.ts')) return
    expect(worker).toContain('chart_style')
    for (const f of ['labels', 'theme', 'up', 'down', 'wick', 'tf']) expect(readSource('worker/src/ui-chart.ts')).toContain(f)
  })
  it('cài đặt chung của VPS (tab Cài đặt VPS): đủ VS_KEYS', () => {
    const par = readSource('worker/src/ui-parity.ts')
    for (const k of VS_KEYS) expect(par).toContain(`name: '${k}'`)
  })
})
