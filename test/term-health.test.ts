import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { signBody } from '../src/shared/hmac'
import { EA_LATEST, type GwFacts, type Mt4Facts, TERM_DELETE_MIN_SEC, type TermFacts, eaCurrent, isProblemResult, resultText, termBoard } from '../src/shared/term-health'
import { EA_KEY, SYNC_KEY, baseCfg } from './helpers'

const NOW = 1_800_000_000
const gwOk: GwFacts = { reportAgoSec: 3, port: 47860, error: '', serverUpSec: 3600 }
const term = (o: Partial<TermFacts> = {}): TermFacts => ({
  rid: 1, tid: '900001@Broker', login: '900001', server: 'Broker', ea_ver: EA_LATEST.MT5, first_seen: NOW - 86400, last_seen: NOW - 2,
  platform: 'MT5', bars_cap: true, flags: { algo: true, conn: true, at: NOW - 2 }, remote_off: false, daily_stop: false, params: null,
  last_problem: null, last_good_at: null, drops24h: 0, ...o,
})
const mt4Bad: Mt4Facts = { inUse: true, autoFix: true, autoPaused: false, quick: { ok: false, agoSec: 30, error: 'ECONNREFUSED' }, lastFix: null, verdict: { ok: false, code: 'rule_dead', title: 'Rule chuyển cổng có nhưng không thông', agoSec: 30 } }

describe('bảng tình trạng terminal (thuần)', () => {
  it('terminal tốt: Đang chạy tốt, không xóa được khi đang nối', () => {
    const b = termBoard(NOW, [term()], gwOk, null)
    expect(b).toMatchObject({ total: 1, online: 1, offline: 0, bad: 0, warn: 0, gateway: { state: 'ok' } })
    expect(b.rows[0]).toMatchObject({ key: 't1', state: 'ok', title: 'Đang chạy tốt', can_delete: false, online: true })
    expect(b.rows[0]?.delete_why).toContain('Đang kết nối')
  })

  it('mất kết nối: chỉ xóa được sau đủ 60 giây; đoán lỗi nằm ở chính terminal khi Gateway và terminal khác vẫn ổn', () => {
    const soon = termBoard(NOW, [term(), term({ rid: 2, tid: '900002@B', login: '900002', last_seen: NOW - 30 })], gwOk, null)
    expect(soon.rows[1]).toMatchObject({ state: 'off', online: false, can_delete: false })
    expect(soon.rows[1]?.delete_why).toContain(`${TERM_DELETE_MIN_SEC} giây`)
    const late = termBoard(NOW, [term(), term({ rid: 2, tid: '900002@B', login: '900002', last_seen: NOW - 3700 })], gwOk, null)
    const r = late.rows[1]
    expect(r).toMatchObject({ state: 'off', can_delete: true, delete_why: '', title: 'Mất kết nối 1 giờ 1 phút' })
    expect(r?.issues[0]?.code).toBe('offline')
    expect(r?.issues[0]?.text).toContain('lỗi nằm ở chính terminal này')
    expect(r?.issues[0]?.fix).toContain('err=5203')
    expect(late).toMatchObject({ online: 1, offline: 1, total: 2 })
  })

  it('Gateway im lặng: mọi terminal mất kết nối được gắn đúng nguyên nhân Gateway', () => {
    const b = termBoard(NOW, [term({ last_seen: NOW - 200 })], { ...gwOk, reportAgoSec: 200 }, null)
    expect(b.gateway.state).toBe('bad')
    expect(b.common.map((x) => x.code)).toContain('gateway_down')
    expect(b.rows[0]?.issues[0]).toMatchObject({ code: 'offline_gateway', level: 'bad' })
    expect(b.rows[0]?.issues[0]?.text).toContain('Gateway im lặng')
    // Bộ canh Gateway (gateway-crash) có thì ghi số lần tự bật lại.
    const w = termBoard(NOW, [term()], { ...gwOk, watch: { starts: 2, lastStartAgoSec: 600 } }, null)
    expect(w.gateway).toMatchObject({ state: 'warn' })
    expect(w.gateway.text).toContain('tự bật lại Gateway 2 lần')
  })

  it('MT4 mất kết nối khi đường cổng 80 hỏng: báo cổng 80 + err=5203, chỉ ra bản cài đang tự sửa', () => {
    const b = termBoard(NOW, [term({ platform: 'MT4', ea_ver: EA_LATEST.MT4, last_seen: NOW - 400 }), term({ rid: 2, tid: 'x@B' })], gwOk, mt4Bad)
    expect(b.common.map((x) => x.code)).toEqual(['mt4_port'])
    const i = b.rows[0]?.issues[0]
    expect(i?.code).toBe('offline_mt4_port')
    expect(i?.text).toContain('err=5203')
    expect(i?.auto).toContain('tự kiểm mỗi 2 phút')
    // MT5 không dính lỗi cổng 80.
    expect(b.rows[1]?.state).toBe('ok')
    expect(termBoard(NOW, [term({ platform: 'MT4', ea_ver: EA_LATEST.MT4, last_seen: NOW - 400 })], gwOk, { ...mt4Bad, autoFix: false }).rows[0]?.issues[0]?.auto).toContain('đang TẮT')
  })

  it('đang nối nhưng có lỗi: Algo tắt, mất sàn, tắt từ xa, lỗi EA báo, hay rớt, EA cũ', () => {
    const b = termBoard(NOW, [
      term({ flags: { algo: false, conn: false, at: NOW - 3 } }),
      term({ rid: 2, remote_off: true, last_problem: { result: 'failed:10019', at: NOW - 600, signal: 77 }, drops24h: 4, ea_ver: '0.9.0' }),
    ], gwOk, null)
    expect(b.rows[0]).toMatchObject({ state: 'bad' })
    expect(b.rows[0]?.issues.map((x) => x.code)).toEqual(['algo_off', 'broker_off'])
    expect(b.rows[0]?.title).toBe('Có lỗi: Algo Trading đang tắt · mất kết nối máy chủ sàn')
    const w = b.rows[1]
    expect(w?.state).toBe('warn')
    expect(w?.issues.map((x) => x.code)).toEqual(['remote_off', 'ea_error', 'flapping', 'ea_old'])
    expect(w?.issues.find((x) => x.code === 'ea_error')?.text).toContain('#77')
    expect(w?.issues.find((x) => x.code === 'ea_error')?.text).toContain('không đủ tiền (ký quỹ), mã 10019')
    // Lỗi đã qua (có lệnh vào được sau đó) thì thôi báo.
    const ok = termBoard(NOW, [term({ last_problem: { result: 'failed:10019', at: NOW - 600, signal: 77 }, last_good_at: NOW - 60 })], gwOk, null)
    expect(ok.rows[0]?.state).toBe('ok')
    // Cờ cũ (ping không mang cờ trong 30 giây) không tính.
    expect(termBoard(NOW, [term({ flags: { algo: false, at: NOW - 120 } })], gwOk, null).rows[0]?.state).toBe('ok')
  })

  it('mã lỗi EA và bản EA', () => {
    expect(resultText('failed:10031')).toBe('mất kết nối tới sàn, mã 10031')
    expect(resultText('partial:1/3_no_connection')).toBe('chỉ vào được 1/3 lệnh: terminal mất kết nối tới sàn lúc nhận tín hiệu')
    expect(resultText('no_symbol')).toContain('đổi tên symbol')
    expect(isProblemResult('failed:10019')).toBe(true)
    expect(isProblemResult('opened:3')).toBe(false)
    expect(isProblemResult('skipped_tf')).toBe(false)
    expect(isProblemResult('remote_off')).toBe(false)
    expect(eaCurrent('MT5', '0.12.0')).toBe(true)
    expect(eaCurrent('MT5', '0.13.1')).toBe(true)
    expect(eaCurrent('MT4', '0.6.0')).toBe(false)
    expect(eaCurrent('', '0.6.0')).toBeNull()
  })
})

describe('bản cài: /api/terms, xóa terminal, tự gỡ, báo Worker', () => {
  let app: App | null = null
  afterEach(() => {
    app?.close()
    app = null
  })
  let t = NOW
  const start = async (over: Parameters<typeof baseCfg>[0] = {}) => {
    t = NOW
    app = createApp(baseCfg({ syncKey: SYNC_KEY, ...over }), { clock: () => t })
    await new Promise<void>((r) => app?.server.listen(0, '127.0.0.1', r))
    return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  }
  const ping = (base: string, login: string, extra: Record<string, unknown> = {}) =>
    fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ tid: `${login}@B`, login, server: 'B', ea_ver: '0.12.0', acks: [], bars_cap: true, ea_caps: ['bars', 'mt5'], ...extra }) })
  const H = { 'content-type': 'application/json', 'x-ocean-setup': '1' }
  type B = { total: number; online: number; rows: { tid: string; state: string; can_delete: boolean; title: string; issues: { code: string }[] }[]; forgetDays: number; recent: unknown[] }

  it('chỉ từ chính VPS; xóa bị từ chối khi đang nối / vừa mất; đủ 60 giây thì xóa, tài khoản báo Worker gỡ; EA nối lại thì hiện lại', async () => {
    const base = await start()
    expect((await ping(base, '900001')).status).toBe(200)
    expect((await ping(base, '900002')).status).toBe(200)
    expect((await fetch(`${base}/api/terms`, { headers: { 'x-forwarded-for': '1.2.3.4' } })).status).toBe(403)
    expect((await fetch(`${base}/api/terms/delete`, { method: 'POST', body: '{"tid":"900002@B"}' })).status).toBe(400)
    let b = (await (await fetch(`${base}/api/terms`)).json()) as B
    expect(b).toMatchObject({ total: 2, online: 2, forgetDays: 7 })
    const del = () => fetch(`${base}/api/terms/delete`, { method: 'POST', headers: H, body: JSON.stringify({ tid: '900002@B' }) })
    let r = await del()
    expect(r.status).toBe(409)
    expect(((await r.json()) as { error: string }).error).toBe('online')
    t += 30
    expect((await ping(base, '900001')).status).toBe(200)
    r = await del()
    expect(((await r.json()) as { error: string }).error).toBe('too_soon')
    t += 40
    expect((await ping(base, '900001')).status).toBe(200)
    b = (await (await fetch(`${base}/api/terms`)).json()) as B
    expect(b.rows.find((x) => x.tid === '900002@B')).toMatchObject({ state: 'off', can_delete: true })
    // /api/state (công khai) có dòng trạng thái ngắn, không có số tài khoản trong chữ.
    const st = (await (await fetch(`${base}/api/state`)).json()) as { terminals: { health: { state: string; text: string } }[] }
    expect(st.terminals.map((x) => x.health.state)).toEqual(['ok', 'off'])
    expect(JSON.stringify(st.terminals.map((x) => x.health))).not.toContain('900002')
    r = await del()
    const d = (await r.json()) as { ok: boolean; login_gone: boolean; board: B }
    expect(r.status).toBe(200)
    expect(d).toMatchObject({ ok: true, login_gone: true })
    expect(d.board.total).toBe(1)
    expect(app?.store.terminals().map((x) => x.tid)).toEqual(['900001@B'])
    expect(app?.accountReports().map((x) => x.login)).toEqual(['900001'])
    expect(app?.terms.removedLogins()).toEqual(['900002'])
    // Worker xác nhận thì thôi báo.
    app?.terms.removedAck(['900002'])
    expect(app?.terms.removedLogins()).toEqual([])
    // EA nối lại: terminal tự hiện lại như terminal mới.
    expect((await ping(base, '900002')).status).toBe(200)
    expect(app?.store.terminals().map((x) => x.tid)).toEqual(['900001@B', '900002@B'])
    // Không có terminal này: 409 not_found.
    expect(((await (await fetch(`${base}/api/terms/delete`, { method: 'POST', headers: H, body: '{"tid":"nope"}' })).json()) as { error: string }).error).toBe('not_found')
  })

  it('trang Worker gọi /api/terms/remote có chữ ký: xem bảng, xóa, đổi số ngày tự gỡ; sai chữ ký bị từ chối', async () => {
    const base = await start()
    await ping(base, '900001')
    await ping(base, '900002')
    t += 120
    await ping(base, '900001')
    const call = async (body: unknown, sigKey = SYNC_KEY) => {
      const raw = JSON.stringify(body)
      return fetch(`${base}/api/terms/remote`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ocean-ts': String(t), 'x-ocean-sig': await signBody(sigKey, t, raw) }, body: raw })
    }
    expect((await call({ op: 'board' }, 'sai-khoa-0123456789abcdef0123456789')).status).toBe(401)
    const b = (await (await call({ op: 'board' })).json()) as B
    expect(b.rows.map((x) => x.state)).toEqual(['ok', 'off'])
    expect(((await (await call({ op: 'delete', tid: '900001@B' })).json()) as { error: string }).error).toBe('online')
    const d = (await (await call({ op: 'delete', tid: '900002@B' })).json()) as { ok: boolean; login: string; login_gone: boolean }
    expect(d).toMatchObject({ ok: true, login: '900002', login_gone: true })
    expect((await call({ op: 'set', forgetDays: 'x' })).status).toBe(400)
    const s = (await (await call({ op: 'set', forgetDays: 30 })).json()) as { ok: boolean; forgetDays: number }
    expect(s).toMatchObject({ ok: true, forgetDays: 30 })
    expect(app?.terms.forgetDays).toBe(30)
    expect(((await (await fetch(`${base}/api/terms`)).json()) as B).recent).toHaveLength(1)
  })

  it('tự xử lý: đếm số lần rớt, MT4 vừa rớt thì kiểm ngay cổng 80, tự gỡ terminal im lặng quá N ngày (0 = tắt)', async () => {
    const base = await start()
    await ping(base, '900001')
    await ping(base, '900004', { tid: '900004@B', ea_caps: ['bars', 'mt4'], ea_ver: '0.11.0' })
    await app?.terms.tick()
    // Mỗi lần: mất 30 giây (rớt) rồi nối lại.
    for (let i = 0; i < 3; i++) {
      t += 30
      await ping(base, '900001')
      const r = await app?.terms.tick()
      expect(r?.drops).toEqual(['900004@B'])
      // MT4 vừa rớt: đã gọi lượt tự kiểm cổng 80 (máy test không phải Windows nên lượt đó dừng sớm), tối đa 1 lần/phút.
      expect(r?.nudged).toBe(i === 0 || i === 2)
      await ping(base, '900004', { tid: '900004@B', ea_caps: ['bars', 'mt4'], ea_ver: '0.11.0' })
      await app?.terms.tick()
    }
    let b = (await (await fetch(`${base}/api/terms`)).json()) as B & { rows: { tid: string; drops24h?: number }[] }
    const row = b.rows.find((x) => x.tid === '900004@B') as unknown as { drops24h: number; issues: { code: string }[] }
    expect(row.drops24h).toBe(3)
    expect(row.issues.map((x) => x.code)).toContain('flapping')
    // Tắt tự gỡ: im lặng 8 ngày vẫn giữ.
    app?.terms.setForgetDays(0)
    t += 8 * 86400
    await ping(base, '900001')
    expect((await app?.terms.tick())?.forgot).toEqual([])
    app?.terms.setForgetDays(7)
    expect((await app?.terms.tick())?.forgot).toEqual(['900004@B'])
    b = (await (await fetch(`${base}/api/terms`)).json()) as B
    expect(b.rows.map((x) => x.tid)).toEqual(['900001@B'])
    expect(app?.terms.removedLogins()).toEqual(['900004'])
  })
})
