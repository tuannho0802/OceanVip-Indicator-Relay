import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Gateway } from '../src/gateway/gateway'
import { type App, createApp } from '../src/server/app'
import { type ServerConfig, loadConfig } from '../src/server/config'
import { normalizeSettings, readSettings, writeSettings } from '../src/server/settings'
import { SetupController } from '../src/server/setup'
import { signBody } from '../src/shared/hmac'
import { sanitizeParamsItem } from '../src/shared/params'
import { sanitizeAccountReports } from '../src/shared/switch'
import {
  effectiveSymbols,
  formatSymbolFilterMap,
  localSymbolsFor,
  parseSymbolFilterMap,
  parseSymbolList,
  sanitizeSymbols,
  symbolAllowed,
} from '../src/shared/symbols'
import { EA_KEY, SYNC_KEY, WEBHOOK_KEY, baseCfg } from './helpers'

/**
 * Lọc symbol nhận tín hiệu theo từng tài khoản MT: mặc định ALL; danh sách XAUUSD,USDJPY thì chỉ 2 symbol đó được giao cho EA,
 * symbol khác ghi `skipped_symbol` (không lặng lẽ biến mất, không giao lại kể cả bù lệnh). Worker đặt thì thắng bản cài.
 */

describe('src/shared/symbols: đọc danh sách và so khớp', () => {
  it('ALL / trống / * = nhận tất cả ([]); danh sách được chuẩn hóa: viết hoa, bỏ khoảng trắng, bỏ trùng, bỏ tiền tố sàn', () => {
    expect(parseSymbolList('')).toEqual({ ok: true, value: [] })
    expect(parseSymbolList('ALL')).toEqual({ ok: true, value: [] })
    expect(parseSymbolList(' all ')).toEqual({ ok: true, value: [] })
    expect(parseSymbolList('*')).toEqual({ ok: true, value: [] })
    expect(parseSymbolList('tất cả')).toEqual({ ok: true, value: [] })
    expect(parseSymbolList(' xauusd , USDJPY;usdjpy  OANDA:EURUSD')).toEqual({ ok: true, value: ['XAUUSD', 'USDJPY', 'EURUSD'] })
    expect(parseSymbolList(['gold', 'XAUUSD.m'])).toEqual({ ok: true, value: ['GOLD', 'XAUUSD.M'] })
  })

  it('sai: ALL lẫn symbol khác, ký tự lạ, quá dài, quá nhiều', () => {
    expect(parseSymbolList('ALL,XAUUSD').ok).toBe(false)
    expect(parseSymbolList('XAU/USD').ok).toBe(false)
    expect(parseSymbolList('A'.repeat(33)).ok).toBe(false)
    expect(parseSymbolList(Array.from({ length: 51 }, (_, i) => `S${i}`)).ok).toBe(false)
    expect(parseSymbolList(42).ok).toBe(false)
  })

  it('so khớp: không lọc = nhận tất cả; khớp symbol gốc hoặc tên sau ánh xạ; không phân biệt hoa/thường', () => {
    expect(symbolAllowed(null, 'EURUSD')).toBe(true)
    expect(symbolAllowed([], 'EURUSD')).toBe(true)
    const f = ['XAUUSD', 'USDJPY']
    expect(symbolAllowed(f, 'XAUUSD')).toBe(true)
    expect(symbolAllowed(f, 'xauusd')).toBe(true)
    expect(symbolAllowed(f, 'USDJPY')).toBe(true)
    expect(symbolAllowed(f, 'EURUSD')).toBe(false)
    expect(symbolAllowed(f, null)).toBe(false)
    // Người dùng gõ tên ở sàn (GOLD) khi có ánh xạ XAUUSD=GOLD: tín hiệu XAUUSD vẫn được nhận.
    expect(symbolAllowed(['GOLD'], 'XAUUSD', { XAUUSD: 'gold' })).toBe(true)
    expect(symbolAllowed(['GOLD'], 'XAUUSD', null)).toBe(false)
    // Gõ tên gốc thì vẫn khớp dù có ánh xạ.
    expect(symbolAllowed(['XAUUSD'], 'XAUUSD', { XAUUSD: 'GOLD' })).toBe(true)
  })

  it('bộ lọc bản cài: mỗi dòng một tài khoản, dòng * cho phần còn lại; lỗi rõ ràng', () => {
    const r = parseSymbolFilterMap('900001: XAUUSD, USDJPY\n900002 = ALL\n*: xauusd')
    expect(r).toEqual({ ok: true, value: { '900001': ['XAUUSD', 'USDJPY'], '900002': [], '*': ['XAUUSD'] } })
    if (!r.ok) throw new Error('x')
    expect(formatSymbolFilterMap(r.value)).toBe('900001: XAUUSD,USDJPY\n900002: ALL\n*: XAUUSD')
    expect(localSymbolsFor(r.value, '900001')).toEqual(['XAUUSD', 'USDJPY'])
    expect(localSymbolsFor(r.value, '900002')).toEqual([])
    expect(localSymbolsFor(r.value, '777777')).toEqual(['XAUUSD'])
    expect(localSymbolsFor({ '900001': ['XAUUSD'] }, '777777')).toBeNull()
    expect(localSymbolsFor(null, '900001')).toBeNull()
    expect(parseSymbolFilterMap('XAUUSD,USDJPY')).toMatchObject({ ok: false })
    expect(parseSymbolFilterMap('abc: XAUUSD')).toMatchObject({ ok: false })
    expect(parseSymbolFilterMap('900001: XAU/USD')).toMatchObject({ ok: false })
    expect(parseSymbolFilterMap('900001: XAUUSD\n900001: USDJPY')).toMatchObject({ ok: false })
    expect(parseSymbolFilterMap({ '900001': ['XAUUSD'], '*': 'ALL' })).toEqual({ ok: true, value: { '900001': ['XAUUSD'], '*': [] } })
  })

  it('ưu tiên: Worker (kể cả Worker đặt ALL) > bản cài > ALL', () => {
    expect(effectiveSymbols(['XAUUSD'], ['EURUSD'])).toEqual({ list: ['XAUUSD'], source: 'worker' })
    expect(effectiveSymbols([], ['EURUSD'])).toEqual({ list: [], source: 'worker' })
    expect(effectiveSymbols(null, ['EURUSD'])).toEqual({ list: ['EURUSD'], source: 'vps' })
    expect(effectiveSymbols(null, null)).toEqual({ list: [], source: 'all' })
  })

  it('dữ liệu qua mạng: bộ lọc hỏng = coi như chưa đặt (null), không làm hỏng cả lệnh', () => {
    expect(sanitizeSymbols(['xauusd'])).toEqual(['XAUUSD'])
    expect(sanitizeSymbols('XAUUSD')).toBeNull()
    expect(sanitizeSymbols([1])).toBeNull()
    const it0 = sanitizeParamsItem({ login: '111', rev: 1, at: 1, values: {}, symbols: ['XAUUSD'] })
    expect(it0?.symbols).toEqual(['XAUUSD'])
    expect(sanitizeParamsItem({ login: '111', rev: 1, at: 1, values: {} })?.symbols).toBeUndefined()
    expect(sanitizeParamsItem({ login: '111', rev: 1, at: 1, values: {}, symbols: ['<b>'] })?.symbols).toBeUndefined()
    expect(sanitizeAccountReports([{ login: '111', enabled: true, rev: 0, vps_symbols: ['usdjpy'] }])[0]?.vps_symbols).toEqual(['USDJPY'])
    expect(sanitizeAccountReports([{ login: '111', enabled: true, rev: 0, vps_symbols: 'x' }])[0]?.vps_symbols).toBeUndefined()
  })
})

describe('trang Cài đặt: lưu bộ lọc symbol theo tài khoản', () => {
  it('normalizeSettings: chuỗi nhiều dòng -> object; trống/null = xóa; sai -> lỗi tiếng Việt', () => {
    expect(normalizeSettings({ symbolFilter: '900001: XAUUSD,USDJPY' })).toEqual({ ok: true, value: { symbolFilter: { '900001': ['XAUUSD', 'USDJPY'] } }, remove: [] })
    expect(normalizeSettings({ symbolFilter: '' })).toEqual({ ok: true, value: {}, remove: ['symbolFilter'] })
    expect(normalizeSettings({ symbolFilter: null })).toEqual({ ok: true, value: {}, remove: ['symbolFilter'] })
    const bad = normalizeSettings({ symbolFilter: '900001 XAUUSD' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toMatch(/SỐ_TÀI_KHOẢN/)
  })

  it('ghi xuống settings.json, đọc lại được; SetupController hiện lại đúng chữ và bản Worker đang đặt', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ocean-sym-'))
    try {
      const env = { OCEAN_EA_KEY: EA_KEY, OCEAN_DATA: dir }
      const cfg = loadConfig(env)
      const file = cfg.settingsFile
      expect(file.startsWith(dir)).toBe(true)
      const ctl = new SetupController({ cfg, env, log: { debug() {}, info() {}, warn() {}, error() {} } as never, apply: async () => null, remoteSymbols: () => ({ '900003': ['GOLD'] }) })
      const r = await ctl.save({ symbolFilter: '900001: xauusd, usdjpy\n*: XAUUSD' })
      expect(r.ok).toBe(true)
      expect(readSettings(file).symbolFilter).toEqual({ '900001': ['XAUUSD', 'USDJPY'], '*': ['XAUUSD'] })
      expect(cfg.symbolFilter).toEqual({ '900001': ['XAUUSD', 'USDJPY'], '*': ['XAUUSD'] })
      const v = ctl.view()
      expect(v.symbolFilter).toBe('900001: XAUUSD,USDJPY\n*: XAUUSD')
      expect(v.remoteSymbols).toEqual({ '900003': 'GOLD' })
      expect((await ctl.save({ symbolFilter: null })).ok).toBe(true)
      expect(cfg.symbolFilter).toBeNull()
      expect(readSettings(file).symbolFilter).toBeUndefined()
      // Tệp sửa tay hỏng một dòng: bỏ cả cài đặt hỏng thay vì làm Server không lên.
      writeSettings(file, { symbolFilter: { abc: ['X'] } as never })
      expect(readSettings(file)).toEqual({})
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })
})

let app: App
let base = ''
let now = 5_000_000

const setup = async (over: Partial<ServerConfig> = {}) => {
  app = createApp(baseCfg({ syncKey: SYNC_KEY, serverId: 'nam-1', ...over }), { clock: () => now })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
}

const alert = (sym: string, entry: number) =>
  `OCEAN VIP by Duong | SELL ENTRY | ${sym} | M3 | Entry: ${entry.toFixed(3)} | SL: ${(entry + 8).toFixed(3)} | TP1 40%: ${(entry - 6).toFixed(3)} | TP2 80%: ${(entry - 12).toFixed(3)} | TP3 100%: ${(entry - 16).toFixed(3)}`
const publish = async (sym: string, entry: number) => ((await (await fetch(`${base}/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body: alert(sym, entry) })).json()) as { id: number }).id
type Ping = { signals: { id: number; symbol: string }[] }
const ping = async (login: string, extra: Record<string, unknown> = {}) =>
  (await (await fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}` }, body: JSON.stringify({ tid: `${login}@Demo`, login, server: 'Demo', ...extra }) })).json()) as Ping
const results = (id: number) => app.store.deliveriesFor([id]).map((d) => `${d.tid}=${d.result}`).sort()
async function pushParams(body: unknown) {
  const text = JSON.stringify(body)
  return fetch(`${base}/api/params`, { method: 'POST', headers: { 'x-ocean-ts': String(now), 'x-ocean-sig': await signBody(SYNC_KEY, now, text) }, body: text })
}

beforeEach(() => {
  now = 5_000_000
})
afterEach(() => app?.close())

describe('Server: lọc symbol khi giao tín hiệu cho EA', () => {
  it('mặc định (không đặt) = nhận mọi symbol', async () => {
    await setup()
    await ping('111')
    await publish('XAUUSD', 2400)
    await publish('EURUSD', 1.1)
    expect((await ping('111')).signals.map((s) => s.symbol)).toEqual(['XAUUSD', 'EURUSD'])
  })

  it('bản cài đặt XAUUSD,USDJPY cho 111: EURUSD bị bỏ, ghi skipped_symbol, không giao lại; tài khoản khác vẫn nhận đủ', async () => {
    await setup({ symbolFilter: { '111': ['XAUUSD', 'USDJPY'] } })
    await ping('111')
    await ping('222')
    const x = await publish('XAUUSD', 2400)
    const e = await publish('EURUSD', 1.1)
    const j = await publish('USDJPY', 150)
    expect((await ping('111')).signals.map((s) => s.id)).toEqual([x, j])
    expect(results(e)).toEqual(['111@Demo=skipped_symbol'])
    expect((await ping('222')).signals.map((s) => s.id)).toEqual([x, e, j])
    // Ping sau không giao lại EURUSD (đã có kết quả), kể cả khi EA chưa ack hai tín hiệu kia.
    expect((await ping('111')).signals.map((s) => s.id)).toEqual([x, j])
    // Trạng thái công khai hiện kết quả và bộ lọc đang áp dụng.
    const st = (await (await fetch(`${base}/api/state`)).json()) as { signals: { id: number; deliveries: { result: string }[] }[]; terminals: { tid: string; symbols: unknown }[] }
    expect(st.signals.find((s) => s.id === e)?.deliveries.map((d) => d.result)).toEqual(['skipped_symbol'])
    expect(st.terminals.find((t) => t.tid.endsWith('111@Demo'))?.symbols).toEqual({ list: ['XAUUSD', 'USDJPY'], source: 'vps' })
  })

  it('dòng * áp cho tài khoản không có dòng riêng; dòng riêng ALL thì nhận hết', async () => {
    await setup({ symbolFilter: { '*': ['XAUUSD'], '222': [] } })
    await ping('111')
    await ping('222')
    await publish('XAUUSD', 2400)
    await publish('EURUSD', 1.1)
    expect((await ping('111')).signals.map((s) => s.symbol)).toEqual(['XAUUSD'])
    expect((await ping('222')).signals.map((s) => s.symbol)).toEqual(['XAUUSD', 'EURUSD'])
  })

  it('khớp tên sau ánh xạ (XAUUSD=GOLD, lọc GOLD) và không phân biệt hoa/thường', async () => {
    await setup({ symbolFilter: { '111': ['GOLD'] }, symbolMap: { XAUUSD: 'gold' } })
    await ping('111')
    await publish('XAUUSD', 2400)
    await publish('EURUSD', 1.1)
    expect((await ping('111')).signals.map((s) => s.symbol)).toEqual(['XAUUSD'])
  })

  it('tín hiệu cập nhật (SL/TP hit) của symbol bị lọc cũng bị bỏ', async () => {
    await setup({ symbolFilter: { '111': ['XAUUSD'] } })
    await ping('111')
    const up = async (sym: string) => ((await (await fetch(`${base}/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body: `OCEAN VIP by Duong | SELL | SL HIT | ${sym} | M3 | Entry: 1.100 | SL: 1.105 | TP: 1.090` })).json()) as { id: number; kind: string })
    const e = await up('EURUSD')
    const x = await up('XAUUSD')
    expect([e.kind, x.kind]).toEqual(['update', 'update'])
    expect((await ping('111')).signals.map((s) => s.id)).toEqual([x.id])
    expect(results(e.id)).toEqual(['111@Demo=skipped_symbol'])
  })

  it('bù lệnh không giao lại tín hiệu đã bị lọc (dù đã quá hạn bình thường)', async () => {
    await setup({ symbolFilter: { '111': ['XAUUSD'] } })
    const setupCfg = { InpAllowTrading: '1', InpMakeupEnable: '1', InpMakeupExpirySec: '600' }
    await ping('111', { setup: setupCfg })
    const e = await publish('EURUSD', 1.1)
    now += 300 // quá hạn bình thường (120 giây) nhưng còn trong cửa sổ bù 600 giây
    const got = await ping('111', { setup: setupCfg })
    expect(got.signals.map((s) => s.id)).not.toContain(e)
    expect(results(e)).toEqual(['111@Demo=skipped_symbol'])
  })

  it('Worker đặt bộ lọc (cùng kênh input từ xa) thì thắng bản cài; Worker bỏ đặt thì quay về bản cài', async () => {
    await setup({ symbolFilter: { '111': ['EURUSD'] } })
    await ping('111')
    expect((await (await pushParams({ login: '111', rev: 1, at: now, values: {}, symbols: ['XAUUSD'] })).json())).toMatchObject({ ok: true, changed: true })
    expect(app.store.remoteSymbols('111')).toEqual(['XAUUSD'])
    await publish('XAUUSD', 2400)
    await publish('EURUSD', 1.1)
    const first = (await ping('111')).signals
    expect(first.map((s) => s.symbol)).toEqual(['XAUUSD'])
    const ack = (list: { id: number }[]) => ({ acks: list.map((s) => ({ id: s.id, result: 'opened:3' })) })
    // Worker đặt ALL: nhận hết, bản cài không còn tác dụng với tài khoản này.
    await pushParams({ login: '111', rev: 2, at: now, values: {}, symbols: [] })
    now += 1
    await ping('111', ack(first))
    await publish('XAUUSD', 2401)
    await publish('EURUSD', 1.2)
    const second = (await ping('111')).signals
    expect(second.map((s) => s.symbol)).toEqual(['XAUUSD', 'EURUSD'])
    await ping('111', ack(second))
    // Worker bỏ đặt (symbols null): theo bản cài (EURUSD).
    await pushParams({ login: '111', rev: 3, at: now, values: {}, symbols: null })
    expect(app.store.remoteSymbols('111')).toBeNull()
    now += 1
    await publish('XAUUSD', 2402)
    await publish('EURUSD', 1.3)
    expect((await ping('111')).signals.map((s) => s.symbol)).toEqual(['EURUSD'])
    // Lệnh cũ đến muộn (rev thấp hơn) không đè được.
    await pushParams({ login: '111', rev: 2, at: now, values: {}, symbols: ['USDJPY'] })
    expect(app.store.remoteSymbols('111')).toBeNull()
  })

  it('báo Worker bộ lọc của bản cài (vps_symbols) để Worker hiển thị; bản cài không đặt thì không báo', async () => {
    await setup({ symbolFilter: { '111': ['XAUUSD', 'USDJPY'] } })
    await ping('111')
    await ping('222')
    const reps = sanitizeAccountReports(app.accountReports())
    expect(reps.find((r) => r.login === '111')?.vps_symbols).toEqual(['XAUUSD', 'USDJPY'])
    expect(reps.find((r) => r.login === '222')?.vps_symbols).toBeUndefined()
  })

  it('qua Gateway thật: EA chỉ thấy dòng S| của symbol được nhận; ack skipped_symbol do Server ghi', async () => {
    await setup({ symbolFilter: { '111': ['XAUUSD'] } })
    const gw = new Gateway({ port: 0, serverUrl: base, key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 2000 }, fetch, () => now)
    await gw.handlePing('login=111\nserver=Demo\ntid=111@Demo')
    await publish('XAUUSD', 2400)
    const e = await publish('EURUSD', 1.1)
    const r = await gw.handlePing('login=111\nserver=Demo\ntid=111@Demo')
    const lines = r.text.split('\n').filter((l) => l.startsWith('S|'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('|XAUUSD|')
    expect(results(e)).toEqual(['111@Demo=skipped_symbol'])
  })
})
