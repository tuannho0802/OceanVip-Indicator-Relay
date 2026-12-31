import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Gateway } from '../src/gateway/gateway'
import { type App, createApp } from '../src/server/app'
import { MIGRATIONS, Store } from '../src/server/db'
import { type ServerConfig, loadConfig } from '../src/server/config'
import { normalizeSettings, readSettings, writeSettings } from '../src/server/settings'
import { SetupController } from '../src/server/setup'
import { signBody } from '../src/shared/hmac'
import { sanitizeParamsItem } from '../src/shared/params'
import { sanitizeAccountReports } from '../src/shared/switch'
import { effectiveTfs, formatTfFilterMap, localTfsFor, normTf, parseTfFilterMap, parseTfList, sanitizeTfs, tfAllowed } from '../src/shared/tfs'
import { EA_KEY, SYNC_KEY, WEBHOOK_KEY, baseCfg } from './helpers'

/**
 * 0.2.3: lọc khung thời gian (TF) nhận tín hiệu theo từng tài khoản MT. Indicator gửi tín hiệu nhiều khung; có tài khoản nhận mọi khung,
 * có tài khoản chỉ nhận M3. Mặc định ALL. Khung không được nhận ghi `skipped_tf` (không giao lại kể cả bù lệnh). Worker đặt thì thắng bản cài.
 */

describe('src/shared/tfs: chuẩn hóa, đọc danh sách và so khớp', () => {
  it('normTf: kiểu MT và kiểu {{interval}} TradingView về một tên', () => {
    expect(['m3', 'M3', '3', '3m', 'M03'].map(normTf)).toEqual(['M3', 'M3', 'M3', 'M3', 'M3'])
    expect(['60', 'H1', 'M60', '1h'].map(normTf)).toEqual(['H1', 'H1', 'H1', 'H1'])
    expect(['240', 'H4', '4H'].map(normTf)).toEqual(['H4', 'H4', 'H4'])
    expect(['D', '1D', '1440', 'D1', 'H24'].map(normTf)).toEqual(['D1', 'D1', 'D1', 'D1', 'D1'])
    expect(['W', '1W', 'W1'].map(normTf)).toEqual(['W1', 'W1', 'W1'])
    expect(['1M', 'MN', 'MN1', 'M'].map(normTf)).toEqual(['MN1', 'MN1', 'MN1', 'MN1'])
    expect(['45', '15', 'M15'].map(normTf)).toEqual(['M45', 'M15', 'M15'])
    expect(normTf('')).toBe('')
    expect(normTf(null)).toBe('')
    expect(normTf(' x9 ')).toBe('X9')
  })

  it('ALL / trống / * / FULL = mọi khung ([]); danh sách được chuẩn hóa, bỏ trùng', () => {
    for (const v of ['', 'ALL', ' all ', '*', 'tất cả', 'full']) expect(parseTfList(v)).toEqual({ ok: true, value: [] })
    expect(parseTfList(' m3, 3;M15  h1 60')).toEqual({ ok: true, value: ['M3', 'M15', 'H1'] })
    expect(parseTfList(['m5', '240'])).toEqual({ ok: true, value: ['M5', 'H4'] })
  })

  it('sai: ALL lẫn khung khác, ký tự lạ, quá nhiều, không phải chuỗi', () => {
    expect(parseTfList('ALL,M3').ok).toBe(false)
    expect(parseTfList('M3/M5').ok).toBe(false)
    expect(parseTfList('X5').ok).toBe(false)
    expect(parseTfList('M0').ok).toBe(false)
    expect(parseTfList(Array.from({ length: 31 }, (_, i) => `M${i + 1}`)).ok).toBe(false)
    expect(parseTfList(42).ok).toBe(false)
    const bad = parseTfList('M3, X5')
    expect(bad.ok === false && bad.error).toContain('"X5"')
  })

  it('so khớp: không lọc = nhận tất cả; lọc M3 nhận "M3" và "3", bỏ M15; tín hiệu không ghi khung chỉ nhận khi không lọc', () => {
    expect(tfAllowed(null, 'M15')).toBe(true)
    expect(tfAllowed([], 'M15')).toBe(true)
    expect(tfAllowed([], null)).toBe(true)
    expect(tfAllowed(['M3'], 'M3')).toBe(true)
    expect(tfAllowed(['M3'], 'm3')).toBe(true)
    expect(tfAllowed(['M3'], '3')).toBe(true)
    expect(tfAllowed(['M3'], 'M15')).toBe(false)
    expect(tfAllowed(['M3'], null)).toBe(false)
    expect(tfAllowed(['H1', 'H4'], '240')).toBe(true)
  })

  it('bộ lọc bản cài: mỗi dòng một tài khoản, dòng * cho phần còn lại; lỗi rõ ràng', () => {
    const r = parseTfFilterMap('900001: M3\n900002 = ALL\n*: m3, 15')
    expect(r).toEqual({ ok: true, value: { '900001': ['M3'], '900002': [], '*': ['M3', 'M15'] } })
    if (!r.ok) throw new Error('x')
    expect(formatTfFilterMap(r.value)).toBe('900001: M3\n900002: ALL\n*: M3,M15')
    expect(localTfsFor(r.value, '900001')).toEqual(['M3'])
    expect(localTfsFor(r.value, '900002')).toEqual([])
    expect(localTfsFor(r.value, '777777')).toEqual(['M3', 'M15'])
    expect(localTfsFor({ '900001': ['M3'] }, '777777')).toBeNull()
    expect(localTfsFor(null, '900001')).toBeNull()
    expect(parseTfFilterMap('M3,M5')).toMatchObject({ ok: false })
    expect(parseTfFilterMap('abc: M3')).toMatchObject({ ok: false })
    expect(parseTfFilterMap('900001: X3')).toMatchObject({ ok: false })
    expect(parseTfFilterMap('900001: M3\n900001: M5')).toMatchObject({ ok: false })
    expect(parseTfFilterMap({ '900001': ['m3'], '*': 'ALL' })).toEqual({ ok: true, value: { '900001': ['M3'], '*': [] } })
  })

  it('ưu tiên: Worker (kể cả Worker đặt ALL) > bản cài > ALL', () => {
    expect(effectiveTfs(['M3'], ['M15'])).toEqual({ list: ['M3'], source: 'worker' })
    expect(effectiveTfs([], ['M15'])).toEqual({ list: [], source: 'worker' })
    expect(effectiveTfs(null, ['M15'])).toEqual({ list: ['M15'], source: 'vps' })
    expect(effectiveTfs(null, null)).toEqual({ list: [], source: 'all' })
  })

  it('dữ liệu qua mạng: bộ lọc hỏng = coi như chưa đặt, không làm hỏng cả lệnh; Worker/VPS đời cũ không gửi = không đặt', () => {
    expect(sanitizeTfs(['m3', '3'])).toEqual(['M3'])
    expect(sanitizeTfs('M3')).toBeNull()
    expect(sanitizeTfs([3])).toBeNull()
    expect(sanitizeTfs(['<b>'])).toBeNull()
    expect(sanitizeParamsItem({ login: '111', rev: 1, at: 1, values: {}, tfs: ['M3'] })?.tfs).toEqual(['M3'])
    expect(sanitizeParamsItem({ login: '111', rev: 1, at: 1, values: {} })?.tfs).toBeUndefined()
    expect(sanitizeParamsItem({ login: '111', rev: 1, at: 1, values: {}, tfs: ['X'] })?.tfs).toBeUndefined()
    expect(sanitizeAccountReports([{ login: '111', enabled: true, rev: 0, vps_tfs: ['m15'] }])[0]?.vps_tfs).toEqual(['M15'])
    expect(sanitizeAccountReports([{ login: '111', enabled: true, rev: 0, vps_tfs: 'x' }])[0]?.vps_tfs).toBeUndefined()
  })
})

describe('trang Cài đặt trên VPS: ô lọc khung theo tài khoản (tfFilter)', () => {
  it('normalizeSettings: chuỗi nhiều dòng -> map; trống/null = bỏ cài đặt; sai = câu lỗi tiếng Việt', () => {
    expect(normalizeSettings({ tfFilter: '900001: m3\n*: ALL' })).toEqual({ ok: true, value: { tfFilter: { '900001': ['M3'], '*': [] } }, remove: [] })
    expect(normalizeSettings({ tfFilter: '' })).toEqual({ ok: true, value: {}, remove: ['tfFilter'] })
    expect(normalizeSettings({ tfFilter: null })).toEqual({ ok: true, value: {}, remove: ['tfFilter'] })
    const bad = normalizeSettings({ tfFilter: '900001 M3' })
    expect(bad.ok).toBe(false)
    expect(!bad.ok && bad.error).toContain('SỐ_TÀI_KHOẢN')
  })

  it('SetupController: lưu, áp ngay vào cấu hình đang chạy, hiện lại đúng dạng + tài khoản Worker đang đặt; bỏ đặt về null', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-tf-'))
    try {
      const env = { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }
      const cfg = loadConfig(env)
      const file = cfg.settingsFile
      const ctl = new SetupController({ cfg, env, log: { debug() {}, info() {}, warn() {}, error() {} } as never, apply: async () => null, remoteTfs: () => ({ '900003': ['M15'] }) })
      const r = await ctl.save({ tfFilter: '900001: 3\n*: m3, M15' })
      expect(r.ok).toBe(true)
      expect(readSettings(file).tfFilter).toEqual({ '900001': ['M3'], '*': ['M3', 'M15'] })
      expect(cfg.tfFilter).toEqual({ '900001': ['M3'], '*': ['M3', 'M15'] })
      const v = ctl.view()
      expect(v.tfFilter).toBe('900001: M3\n*: M3,M15')
      expect(v.remoteTfs).toEqual({ '900003': 'M15' })
      expect((await ctl.save({ tfFilter: null })).ok).toBe(true)
      expect(cfg.tfFilter).toBeNull()
      expect(readSettings(file).tfFilter).toBeUndefined()
      writeSettings(file, { tfFilter: { abc: ['M3'] } as never })
      expect(readSettings(file)).toEqual({})
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })
})

describe('Server SQLite: migration 8 thêm cột params.tfs, dữ liệu cũ giữ nguyên', () => {
  it('DB ở schema 7 (bản 0.2.2) có bộ lọc symbol: nâng lên giữ dữ liệu, tfs = NULL (Worker chưa đặt)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-tfmig-'))
    const file = path.join(dir, 'relay.db')
    try {
      const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
      const old = new DatabaseSync(file)
      for (let v = 0; v < 7; v++) old.exec(MIGRATIONS[v] as string)
      old.exec('PRAGMA user_version = 7')
      old.exec(`INSERT INTO params (login, rev, vals, ea_rev, updated, symbols) VALUES ('111', 4, '{}', 4, 1, '["XAUUSD"]')`)
      old.close()
      const st = new Store(file)
      expect((st.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(MIGRATIONS.length)
      expect(st.remoteSymbols('111')).toEqual(['XAUUSD'])
      expect(st.remoteTfs('111')).toBeNull()
      st.db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })
})

let app: App
let base = ''
let now = 6_000_000

const setup = async (over: Partial<ServerConfig> = {}) => {
  app = createApp(baseCfg({ syncKey: SYNC_KEY, serverId: 'nam-1', ...over }), { clock: () => now })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
}

let price = 2400
const alert = (tf: string, sym = 'XAUUSD') => {
  price += 1
  const e = price
  return `OCEAN VIP by Duong | SELL ENTRY | ${sym} | ${tf} | Entry: ${e.toFixed(3)} | SL: ${(e + 8).toFixed(3)} | TP1 40%: ${(e - 6).toFixed(3)} | TP2 80%: ${(e - 12).toFixed(3)} | TP3 100%: ${(e - 16).toFixed(3)}`
}
const hook = async (body: string) => ((await (await fetch(`${base}/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body })).json()) as { id: number; kind: string })
const publish = async (tf: string, sym = 'XAUUSD') => (await hook(alert(tf, sym))).id
type Ping = { signals: { id: number; tf: string }[]; config: { tfs: unknown } }
const ping = async (login: string, extra: Record<string, unknown> = {}) =>
  (await (await fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}` }, body: JSON.stringify({ tid: `${login}@Demo`, login, server: 'Demo', ...extra }) })).json()) as Ping
const results = (id: number) => app.store.deliveriesFor([id]).map((d) => `${d.tid}=${d.result}`).sort()
async function pushParams(body: unknown) {
  const text = JSON.stringify(body)
  return fetch(`${base}/api/params`, { method: 'POST', headers: { 'x-ocean-ts': String(now), 'x-ocean-sig': await signBody(SYNC_KEY, now, text) }, body: text })
}
const ack = (list: { id: number }[]) => ({ acks: list.map((s) => ({ id: s.id, result: 'opened:3' })) })

beforeEach(() => {
  now = 6_000_000
})
afterEach(() => app?.close())

describe('Server: lọc khung khi giao tín hiệu cho EA', () => {
  it('mặc định (không đặt gì) = mọi tài khoản nhận mọi khung; khung chung gửi xuống Gateway là [] (mọi khung)', async () => {
    await setup()
    await ping('111')
    await publish('M1')
    await publish('M3')
    await publish('H4')
    const p = await ping('111')
    expect(p.signals.map((s) => s.tf)).toEqual(['M1', 'M3', 'H4'])
    expect(p.config.tfs).toEqual([])
  })

  it('đúng ví dụ của bạn: 111 chỉ M3, 222 nhận mọi khung; khung khác ghi skipped_tf ở 111, không giao lại', async () => {
    await setup({ tfFilter: { '111': ['M3'] } })
    await ping('111')
    await ping('222')
    const a = await publish('M3')
    const b = await publish('M15')
    const c = await publish('H1')
    expect((await ping('111')).signals.map((s) => s.id)).toEqual([a])
    expect(results(b)).toEqual(['111@Demo=skipped_tf'])
    expect(results(c)).toEqual(['111@Demo=skipped_tf'])
    expect((await ping('222')).signals.map((s) => s.id)).toEqual([a, b, c])
    // Ping sau không giao lại M15/H1 cho 111, kể cả khi EA chưa ack M3.
    expect((await ping('111')).signals.map((s) => s.id)).toEqual([a])
    const st = (await (await fetch(`${base}/api/state`)).json()) as { signals: { id: number; deliveries: { result: string }[] }[]; terminals: { tid: string; tfs: unknown }[] }
    expect(st.signals.find((s) => s.id === b)?.deliveries.map((d) => d.result)).toContain('skipped_tf')
    expect(st.terminals.find((t) => t.tid.endsWith('111@Demo'))?.tfs).toEqual({ list: ['M3'], source: 'vps' })
    expect(st.terminals.find((t) => t.tid.endsWith('222@Demo'))?.tfs).toEqual({ list: [], source: 'all' })
  })

  it('indicator gửi khung kiểu TradingView ("3") vẫn khớp bộ lọc M3; dòng * áp cho tài khoản không có dòng riêng', async () => {
    await setup({ tfFilter: { '*': ['M3'], '222': [] } })
    await ping('111')
    await ping('222')
    const a = await publish('3')
    const b = await publish('15')
    expect((await ping('111')).signals.map((s) => s.id)).toEqual([a])
    expect((await ping('222')).signals.map((s) => s.id)).toEqual([a, b])
  })

  it('kết hợp với lọc symbol: phải qua cả hai', async () => {
    await setup({ tfFilter: { '111': ['M3'] }, symbolFilter: { '111': ['XAUUSD'] } })
    await ping('111')
    const ok = await publish('M3', 'XAUUSD')
    const badTf = await publish('M15', 'XAUUSD')
    const badSym = await publish('M3', 'EURUSD')
    expect((await ping('111')).signals.map((s) => s.id)).toEqual([ok])
    expect(results(badTf)).toEqual(['111@Demo=skipped_tf'])
    expect(results(badSym)).toEqual(['111@Demo=skipped_symbol'])
  })

  it('tín hiệu cập nhật (SL/TP hit) của khung bị lọc cũng bị bỏ', async () => {
    await setup({ tfFilter: { '111': ['M3'] } })
    await ping('111')
    const up = (tf: string) => hook(`OCEAN VIP by Duong | SELL | SL HIT | XAUUSD | ${tf} | Entry: 2400.000 | SL: 2408.000 | TP: 2390.000`)
    const m15 = await up('M15')
    const m3 = await up('M3')
    expect([m15.kind, m3.kind]).toEqual(['update', 'update'])
    expect((await ping('111')).signals.map((s) => s.id)).toEqual([m3.id])
    expect(results(m15.id)).toEqual(['111@Demo=skipped_tf'])
  })

  it('bù lệnh không giao lại tín hiệu đã bị lọc khung (dù đã quá hạn bình thường)', async () => {
    await setup({ tfFilter: { '111': ['M3'] } })
    const setupCfg = { InpAllowTrading: '1', InpMakeupEnable: '1', InpMakeupExpirySec: '600' }
    await ping('111', { setup: setupCfg })
    const e = await publish('M15')
    now += 300
    const got = await ping('111', { setup: setupCfg })
    expect(got.signals.map((s) => s.id)).not.toContain(e)
    expect(results(e)).toEqual(['111@Demo=skipped_tf'])
  })

  it('Worker đặt (cùng kênh input từ xa) thì thắng bản cài; Worker đặt ALL = nhận hết; Worker bỏ đặt về bản cài; rev cũ không đè', async () => {
    await setup({ tfFilter: { '111': ['M15'] } })
    await ping('111')
    expect(await (await pushParams({ login: '111', rev: 1, at: now, values: {}, tfs: ['M3'] })).json()).toMatchObject({ ok: true, changed: true })
    expect(app.store.remoteTfs('111')).toEqual(['M3'])
    await publish('M3')
    await publish('M15')
    const first = (await ping('111')).signals
    expect(first.map((s) => s.tf)).toEqual(['M3'])
    await pushParams({ login: '111', rev: 2, at: now, values: {}, tfs: [] })
    now += 1
    await ping('111', ack(first))
    await publish('M3')
    await publish('M15')
    const second = (await ping('111')).signals
    expect(second.map((s) => s.tf)).toEqual(['M3', 'M15'])
    await ping('111', ack(second))
    await pushParams({ login: '111', rev: 3, at: now, values: {}, tfs: null })
    expect(app.store.remoteTfs('111')).toBeNull()
    now += 1
    await publish('M3')
    await publish('M15')
    expect((await ping('111')).signals.map((s) => s.tf)).toEqual(['M15'])
    await pushParams({ login: '111', rev: 2, at: now, values: {}, tfs: ['H1'] })
    expect(app.store.remoteTfs('111')).toBeNull()
  })

  it('Worker đặt lọc symbol và lọc khung cùng lúc: hai bộ lọc đi chung một rev, đổi cái này không xóa cái kia', async () => {
    await setup()
    await ping('111')
    await pushParams({ login: '111', rev: 1, at: now, values: {}, symbols: ['XAUUSD'], tfs: ['M3'] })
    expect(app.store.remoteSymbols('111')).toEqual(['XAUUSD'])
    expect(app.store.remoteTfs('111')).toEqual(['M3'])
  })

  it('báo Worker bộ lọc khung của bản cài (vps_tfs); bản cài không đặt thì không báo', async () => {
    await setup({ tfFilter: { '111': ['M3', 'M15'] } })
    await ping('111')
    await ping('222')
    const reps = sanitizeAccountReports(app.accountReports())
    expect(reps.find((r) => r.login === '111')?.vps_tfs).toEqual(['M3', 'M15'])
    expect(reps.find((r) => r.login === '222')?.vps_tfs).toBeUndefined()
  })

  it('qua Gateway thật có gateway.env cũ (OCEAN_TFS=M3,M5,M15,H1): mặc định vẫn đủ khung; 111 chỉ thấy dòng S| khung M3', async () => {
    await setup({ tfFilter: { '111': ['M3'] } })
    const gw = new Gateway({ port: 0, serverUrl: base, key: EA_KEY, tfs: ['M3', 'M5', 'M15', 'H1'], symbolMap: {}, timeoutMs: 2000 }, fetch, () => now)
    await gw.handlePing('login=222\nserver=Demo\ntid=222@Demo')
    expect(gw.tfs).toEqual([])
    await gw.handlePing('login=111\nserver=Demo\ntid=111@Demo')
    await publish('M3')
    const h4 = await publish('H4')
    const m30 = await publish('M30')
    const l111 = (await gw.handlePing('login=111\nserver=Demo\ntid=111@Demo')).text.split('\n').filter((l) => l.startsWith('S|'))
    expect(l111).toHaveLength(1)
    expect(l111[0]).toContain('|M3|')
    const l222 = (await gw.handlePing('login=222\nserver=Demo\ntid=222@Demo')).text.split('\n').filter((l) => l.startsWith('S|'))
    expect(l222.map((l) => l.split('|')[4])).toEqual(['M3', 'H4', 'M30'])
    expect(results(h4)).toEqual(['111@Demo=skipped_tf'])
    expect(results(m30)).toEqual(['111@Demo=skipped_tf'])
  })

  it('khung chung của VPS vẫn là cổng ngoài cùng: đặt M3,M15 thì tài khoản ALL cũng không nhận H1 (Gateway ghi skipped_tf)', async () => {
    await setup({ tfs: ['M3', 'M15'] })
    const gw = new Gateway({ port: 0, serverUrl: base, key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 2000 }, fetch, () => now)
    await gw.handlePing('login=222\nserver=Demo\ntid=222@Demo')
    expect(gw.tfs).toEqual(['M3', 'M15'])
    await publish('M3')
    const h1 = await publish('60')
    const lines = (await gw.handlePing('login=222\nserver=Demo\ntid=222@Demo')).text.split('\n').filter((l) => l.startsWith('S|'))
    expect(lines.map((l) => l.split('|')[4])).toEqual(['M3'])
    await gw.handlePing('login=222\nserver=Demo\ntid=222@Demo')
    expect(results(h1)).toEqual(['222@Demo=skipped_tf'])
  })
})
