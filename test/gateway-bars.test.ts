import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BARS_RETRY_MS, Gateway, MAX_BARS, parseBars, validBarsReq } from '../src/gateway/gateway'
import { EA_KEY, readSource } from './helpers'

/**
 * Nến cho ảnh chart: Server hỏi qua `bars_req` trong phản hồi /api/gw/ping, Gateway chuyển thành dòng `C|id|SYM|TF|N`
 * (chỉ cho EA báo `cap=bars`), EA trả `bars=` ở yêu cầu kế tiếp, Gateway kiểm và gửi lên Server trong `bars`.
 */

type Reply = { status?: number; body?: Record<string, unknown>; fail?: boolean }
let payloads: Record<string, any>[] = []
let replies: Reply[] = []
let ms = 1_000_000

const fakeFetch: typeof fetch = async (_input, init) => {
  payloads.push(JSON.parse(String(init?.body ?? '{}')))
  const r = replies.shift() ?? {}
  if (r.fail) throw new Error('ECONNREFUSED')
  return new Response(JSON.stringify({ now: 1_000, signals: [], ...(r.body ?? {}) }), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } })
}

const mkGateway = (symbolMap: Record<string, string> = {}) =>
  new Gateway({ port: 0, serverUrl: 'http://server.test', key: EA_KEY, tfs: [], symbolMap, timeoutMs: 1500 }, fakeFetch, () => 1_000, undefined, () => ms)

const fullPing = (extra = '') => `login=900001\nserver=Demo\nbal=1000\neq=1000\nver=0.10.0\npos=\nord=\n${extra}acks=`
const oldPing = (extra = '') => `login=900001\nserver=Demo\nbal=1000\neq=1000\nver=0.9.0\npos=\nord=\n${extra}acks=`
const poll = (extra = '') => `login=900001\nserver=Demo\n${extra}acks=`
const req = (id: number, symbol = 'XAUUSD', tf = 'm3', n = 120) => ({ id, symbol, tf, n })

beforeEach(() => {
  payloads = []
  replies = []
  ms = 1_000_000
})

describe('parseBars (bars= của EA)', () => {
  it('đọc nến hợp lệ, nến cũ trước', () => {
    expect(parseBars('7|3|1700000000,4100.5,4102,4099,4101;1700000180,4101,4103.25,4100.75,4103')).toEqual({
      id: 7,
      tf_min: 3,
      items: [
        [1700000000, 4100.5, 4102, 4099, 4101],
        [1700000180, 4101, 4103.25, 4100.75, 4103],
      ],
    })
  })
  it('đọc mã lỗi; mã lạ hoặc id sai thì bỏ cả câu', () => {
    expect(parseBars('9|err|no_symbol')).toEqual({ id: 9, error: 'no_symbol' })
    expect(parseBars('9|err|bad_tf')).toEqual({ id: 9, error: 'bad_tf' })
    expect(parseBars('9|err|No-Symbol')).toBeNull()
    expect(parseBars('9|err|' + 'a'.repeat(25))).toBeNull()
    expect(parseBars('0|3|1700000000,1,1,1,1')).toBeNull()
    expect(parseBars('-1|3|1700000000,1,1,1,1')).toBeNull()
    expect(parseBars('1.5|3|1700000000,1,1,1,1')).toBeNull()
    expect(parseBars('5|0|1700000000,1,1,1,1')).toBeNull()
    expect(parseBars('5|x|1700000000,1,1,1,1')).toBeNull()
    expect(parseBars('5|3')).toBeNull()
    expect(parseBars(undefined)).toBeNull()
  })
  it('bỏ dòng hỏng: số lạ, h/l sai, giờ không tăng dần, thiếu trường', () => {
    const r = parseBars(
      '1|1|' +
      [
        '1700000000,10,12,9,11', // tốt
        '1700000060,10,10.5,9,11', // h < c
        '1700000060,10,12,10.5,11', // l > o
        '1700000060,abc,12,9,11', // số lạ
        '1700000060,10,12,9', // thiếu trường
        '1700000000,10,12,9,11', // giờ trùng
        '1700000060.5,10,12,9,11', // giờ không nguyên
        '0,10,12,9,11', // giờ 0
        '1700000060,10,Infinity,9,11', // không hữu hạn
        '1700000120,11,11,11,11', // tốt (nến phẳng)
      ].join(';') + ';',
    )
    expect(r).toEqual({ id: 1, tf_min: 1, items: [[1700000000, 10, 12, 9, 11], [1700000120, 11, 11, 11, 11]] })
  })
  it('không còn nến hợp lệ nào thì thành lỗi no_data', () => {
    expect(parseBars('4|5|')).toEqual({ id: 4, error: 'no_data' })
    expect(parseBars('4|5|1700000000,10,9,9,11')).toEqual({ id: 4, error: 'no_data' })
  })
  it(`tối đa ${MAX_BARS} nến, giữ phần mới nhất`, () => {
    const rows = Array.from({ length: 1200 }, (_, i) => `${1_700_000_000 + i * 60},1,2,0.5,1.5`).join(';')
    const r = parseBars(`3|1|${rows}`)
    expect(r && 'items' in r ? r.items.length : 0).toBe(MAX_BARS)
    expect(r && 'items' in r ? r.items[0]?.[0] : 0).toBe(1_700_000_000 + 200 * 60)
  })
})

describe('validBarsReq (bars_req của Server)', () => {
  it('bỏ mục sai dạng, tối đa 4 mục', () => {
    expect(validBarsReq(undefined)).toEqual([])
    expect(validBarsReq({ id: 1 })).toEqual([])
    const bad = [
      { id: 0, symbol: 'XAUUSD', tf: 'M3', n: 10 },
      { id: 1.5, symbol: 'XAUUSD', tf: 'M3', n: 10 },
      { id: 2, symbol: '', tf: 'M3', n: 10 },
      { id: 3, symbol: 'X'.repeat(33), tf: 'M3', n: 10 },
      { id: 4, symbol: 'XAUUSD', tf: 'M|3', n: 10 },
      { id: 5, symbol: 'XAUUSD', tf: '', n: 10 },
      { id: 6, symbol: 'XAUUSD', tf: 'M3', n: 0 },
      { id: 7, symbol: 'XAUUSD', tf: 'M3', n: 301 },
      { id: 8, symbol: 'XAUUSD', tf: 'M3', n: 2.5 },
      null,
      'C|1|X|M3|10',
    ]
    expect(validBarsReq(bad)).toEqual([])
    const ok = validBarsReq([req(1), req(2), req(3), req(4), req(5)])
    expect(ok.map((x) => x.id)).toEqual([1, 2, 3, 4])
  })
})

describe('Gateway: dòng C| cho EA', () => {
  it('EA mới (cap=bars): dòng C| ánh xạ symbol, TF viết hoa; payload báo bars_cap', async () => {
    const gw = mkGateway({ XAUUSD: 'GOLD' })
    replies.push({ body: { bars_req: [req(11, 'xauusd', 'm3', 120), req(12, 'EURUSD', '1D', 50), { id: -1 }] } })
    const r = await gw.handlePing(fullPing('cap=bars\n'))
    expect(r.status).toBe(200)
    expect(r.text.split('\n')).toEqual(['OK', 'C|11|GOLD|M3|120', 'C|12|EURUSD|1D|50'])
    expect(payloads[0]?.bars_cap).toBe(true)
    expect(payloads[0]?.bars).toBeUndefined()
  })
  it('EA MT4 0.11.0 / MT5 0.12.0 báo cap=bars,mt4 / cap=bars,mt5: vẫn nhận C|, payload báo ea_caps (bảng Terminal lấy nến hiện MT4/MT5)', async () => {
    const gw = mkGateway({})
    replies.push({ body: { bars_req: [req(21, 'XAUUSD', 'M3', 160)] } })
    const r = await gw.handlePing(fullPing('cap=bars,mt4\n'))
    expect(r.text.split('\n')).toEqual(['OK', 'C|21|XAUUSD|M3|160'])
    expect(payloads[0]).toMatchObject({ bars_cap: true, ea_caps: ['bars', 'mt4'] })
    const gw5 = mkGateway({})
    replies.push({ body: {} })
    await gw5.handlePing(fullPing('cap=bars,MT5,<x>\n'))
    expect(payloads[1]).toMatchObject({ bars_cap: true, ea_caps: ['bars', 'mt5'] })
  })
  it('EA cũ (không có cap=bars, kể cả ver=0.9.0) KHÔNG bao giờ nhận dòng C|', async () => {
    const gw = mkGateway()
    replies.push({ body: { bars_req: [req(11)] } }, { body: { bars_req: [req(12)] } })
    const r = await gw.handlePing(oldPing())
    expect(r.text).toBe('OK')
    expect(payloads[0]?.bars_cap).toBe(false)
    // Ping nhẹ không mang cap: dùng cap đã nhớ từ ping đầy đủ.
    ms += 2_000
    const p = await gw.handlePoll(poll())
    expect(p.text).toBe('OK\nF|1')
  })
  it('ping nhẹ dùng cap đã nhớ của terminal; terminal chưa ping đầy đủ thì không gửi C|', async () => {
    const gw = mkGateway()
    replies.push({ body: { bars_req: [req(21)] } })
    expect((await gw.handlePoll(poll())).text).toBe('OK\nF|1')
    await gw.handlePing(fullPing('cap=bars\n'))
    ms += 2_000
    replies.push({ body: { bars_req: [req(22, 'XAUUSD', 'H4', 100)] } })
    expect((await gw.handlePoll(poll())).text).toBe('OK\nF|1\nC|22|XAUUSD|H4|100')
    // Ping đầy đủ sau đó không còn cap (EA hạ cấp): thôi gửi.
    await gw.handlePing(oldPing())
    ms += 2_000
    replies.push({ body: { bars_req: [req(23)] } })
    expect((await gw.handlePoll(poll())).text).toBe('OK\nF|1')
  })
  it('phản hồi có dòng C| không tính là "đã phục vụ": ping nhẹ sau vẫn hỏi Server', async () => {
    const gw = mkGateway()
    gw.version = 'v1'
    await gw.handlePing(fullPing('cap=bars\n'))
    // Có tín hiệu mới (phiên bản đổi): ping nhẹ hỏi Server, Server kèm yêu cầu nến.
    gw.version = 'v2'
    replies.push({ body: { bars_req: [req(31)] } })
    expect((await gw.handlePoll(poll())).text).toBe('OK\nF|1\nC|31|XAUUSD|M3|120')
    const n = payloads.length
    // Không có gì mới nhưng câu trả lời có C| có thể đã lạc: hỏi Server lại.
    expect((await gw.handlePoll(poll())).text).toBe('OK\nF|1')
    expect(payloads.length).toBe(n + 1)
    // Lần này không có C|: đã phục vụ tới v1, ping nhẹ kế tiếp trả từ bộ nhớ.
    expect((await gw.handlePoll(poll())).text).toBe('OK\nF|0')
    expect(payloads.length).toBe(n + 1)
  })
})

describe('Gateway: bars= của EA lên Server', () => {
  const BARS = 'bars=41|3|1700000000,10,12,9,11;1700000180,11,13,10,12\n'
  it('ping nhẹ có bars hợp lệ luôn hỏi Server (lite + bars)', async () => {
    const gw = mkGateway()
    gw.version = 'v1'
    await gw.handlePing(fullPing('cap=bars\n'))
    expect((await gw.handlePoll(poll())).text).toBe('OK\nF|0')
    const n = payloads.length
    expect((await gw.handlePoll(poll(BARS))).text).toBe('OK\nF|1')
    expect(payloads.length).toBe(n + 1)
    expect(payloads[n]).toMatchObject({ lite: true, bars: { id: 41, tf_min: 3, items: [[1700000000, 10, 12, 9, 11], [1700000180, 11, 13, 10, 12]] } })
    // Đã gửi xong: không gửi lại.
    expect((await gw.handlePoll(poll())).text).toBe('OK\nF|0')
  })
  it('ping nhẹ có bars sai dạng thì không làm "mới" (không hỏi Server)', async () => {
    const gw = mkGateway()
    gw.version = 'v1'
    await gw.handlePing(fullPing('cap=bars\n'))
    await gw.handlePoll(poll())
    const n = payloads.length
    expect((await gw.handlePoll(poll('bars=xx|3|1,2,3,4,5\n'))).text).toBe('OK\nF|0')
    expect(payloads.length).toBe(n)
  })
  it('ping đầy đủ mang bars và lỗi của EA', async () => {
    const gw = mkGateway()
    await gw.handlePing(fullPing('cap=bars\nbars=42|err|no_data\n'))
    expect(payloads[0]).toMatchObject({ bars: { id: 42, error: 'no_data' }, bars_cap: true, ea_ver: '0.10.0' })
    expect(payloads[0]?.lite).toBeUndefined()
  })
  it('Server lỗi: giữ bars, gửi lại ở yêu cầu kế tiếp; quá 30 giây thì bỏ', async () => {
    const gw = mkGateway()
    gw.version = 'v1'
    await gw.handlePing(fullPing('cap=bars\n'))
    replies.push({ fail: true })
    expect((await gw.handlePoll(poll(BARS))).status).toBe(502)
    // Yêu cầu sau (EA cũng gửi lại, hoặc không): bars còn treo làm ping nhẹ hỏi Server.
    replies.push({ status: 500 })
    expect((await gw.handlePoll(poll())).status).toBe(502)
    ms += 5_000
    const n = payloads.length
    expect((await gw.handlePoll(poll())).text).toBe('OK\nF|1')
    expect(payloads[n]?.bars?.id).toBe(41)
    expect((await gw.handlePoll(poll())).text).toBe('OK\nF|0')

    // Hụt rồi quá BARS_RETRY_MS: bỏ.
    replies.push({ fail: true })
    await gw.handlePoll(poll('bars=43|err|bad_tf\n'))
    ms += BARS_RETRY_MS + 1
    const m = payloads.length
    expect((await gw.handlePoll(poll())).text).toBe('OK\nF|0')
    expect(payloads.length).toBe(m)
  })
  it('câu trả lời mới hơn thay câu còn treo (mới nhất thắng)', async () => {
    const gw = mkGateway()
    await gw.handlePing(fullPing('cap=bars\n'))
    replies.push({ fail: true }, { fail: true })
    await gw.handlePoll(poll('bars=50|err|no_data\n'))
    await gw.handlePoll(poll('bars=51|err|no_symbol\n'))
    expect(payloads.at(-1)?.bars).toEqual({ id: 51, error: 'no_symbol' })
    // Yêu cầu sau: gửi lại câu 51 (câu 50 đã bị thay), xong thì thôi.
    ms += 2_000
    await gw.handlePoll(poll())
    expect(payloads.at(-1)?.bars).toEqual({ id: 51, error: 'no_symbol' })
    ms += 2_000
    await gw.handlePoll(poll())
    expect(payloads.at(-1)?.bars).toBeUndefined()
  })
})

describe('Gateway HTTP: thân yêu cầu lớn (1000 nến)', () => {
  let gw: Gateway
  afterEach(() => gw.stop())
  it('nhận thân ~100 KB, từ chối > 256 KB', async () => {
    gw = mkGateway()
    const srv = gw.listen()
    await new Promise<void>((r) => (srv.listening ? r() : srv.once('listening', () => r())))
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
    const rows = Array.from({ length: 1000 }, (_, i) => `${1_700_000_000 + i * 60},4100.123,4101.456,4099.789,4100.555`).join(';')
    const body = poll(`bars=60|1|${rows}\npad=${'x'.repeat(40_000)}\n`)
    expect(body.length).toBeGreaterThan(64 * 1024)
    const r = await fetch(`${base}/v1/poll`, { method: 'POST', body })
    expect(r.status).toBe(200)
    const sent = payloads.at(-1)?.bars
    expect(sent?.items.length).toBe(1000)
    const big = await fetch(`${base}/v1/poll`, { method: 'POST', body: 'x'.repeat(300 * 1024) })
    expect(big.status).toBe(413)
  })
})

describe('EA (MQL) hiểu C| và gửi bars=', () => {
  const EAS = { mq5: readSource('ea/OceanRelay.mq5'), mq4: readSource('ea/OceanRelay.mq4') }
  it('phiên bản mới: MT5 0.12.0, MT4 0.11.0 (nến đúng giờ, mở chart khi lịch sử có lỗ), có dòng lịch sử thay đổi', () => {
    expect(EAS.mq5).toContain('#define EA_VER "0.12.0"')
    expect(EAS.mq4).toContain('#define EA_VER "0.11.0"')
    expect(EAS.mq5).toMatch(/\/\/\| v0\.10\.0: NEN CHO ANH CHART/)
    expect(EAS.mq4).toMatch(/\/\/\| v0\.9\.0: NEN CHO ANH CHART/)
    expect(EAS.mq5).toMatch(/\/\/\| v0\.11\.0: NEN DUNG GIO/)
    expect(EAS.mq4).toMatch(/\/\/\| v0\.10\.0: NEN DUNG GIO/)
    expect(EAS.mq5).toMatch(/\/\/\| v0\.12\.0: lich su co LO/)
    expect(EAS.mq4).toMatch(/\/\/\| v0\.11\.0: lich su co LO/)
  })
  describe.each(Object.entries(EAS))('%s', (_name, src) => {
    it('đọc dòng C| TRƯỚC bộ đọc tín hiệu (không ack nhầm id yêu cầu nến)', () => {
      const fn = src.slice(src.indexOf('void HandleResponse(string text)'))
      const c = fn.indexOf('StringFind(lines[i], "C|") == 0')
      const split = fn.indexOf("StringSplit(lines[i], '|', f)")
      expect(c).toBeGreaterThan(0)
      expect(split).toBeGreaterThan(c)
      expect(fn.slice(c, split)).toContain('OnBarsRequest(lines[i])')
    })
    it('ping đầy đủ báo cap=bars; ping đầy đủ và ping nhẹ đều mang bars= đang chờ', () => {
      expect(src).toMatch(/"cap=bars,mt[45]\\n"/)
      expect(src).toContain('"bars=" + g_barsAns')
      for (const fn of ['void Ping()', 'void FastPoll()']) {
        const start = src.indexOf(fn)
        const body = src.slice(start, src.indexOf('WebRequest(', start))
        expect(body, fn).toContain('BarsKv()')
        const after = src.slice(start, src.indexOf('HandleResponse(', start + 1) + 1)
        expect(after, fn).toContain('BarsDelivered(sentBars)')
      }
    })
    it('mã lỗi, giới hạn 1000 nến, 30 giây, chọn symbol, nến UTC, ghép chuỗi theo khối', () => {
      for (const s of ['"err|bad_tf"', '"err|no_symbol"', '"err|no_data"']) expect(src, s).toContain(s)
      expect(src).toMatch(/want2 > 1000\) \? 1000/)
      expect(src).toContain('30000')
      expect(src).toContain('SymbolSelect(sym, true)')
      expect(src).toMatch(/CopyRates\(sym, (BarsPeriod\(useMin\)|per), 0, cnt, r\)/)
      expect(src).toContain('ArraySetAsSeries(r, false)')
      expect(src).toContain('(long)r[k].time - off')
      // 0.1.9: lệch giờ sàn − UTC làm tròn 30 phút (đồng hồ VPS lệch tới 15 phút vẫn đúng).
      expect(src).toMatch(/MathRound\(.*\/ 1800\.0\) \* 1800/)
      expect(src).not.toMatch(/\/ 900\.0\) \* 900/)
      expect(src).toContain('StringAdd(chunk,')
    })
  })
  it('danh sách khung đúng nền tảng', () => {
    expect(EAS.mq5).toContain('int mins[] = {10080, 1440, 720, 480, 360, 240, 180, 120, 60, 30, 20, 15, 12, 10, 6, 5, 4, 3, 2, 1};')
    expect(EAS.mq4).toContain('int mins[] = {10080, 1440, 240, 60, 30, 15, 5, 1};')
    for (const p of ['PERIOD_M2', 'PERIOD_M3', 'PERIOD_M4', 'PERIOD_M6', 'PERIOD_M10', 'PERIOD_M12', 'PERIOD_M20', 'PERIOD_H2', 'PERIOD_H3', 'PERIOD_H6', 'PERIOD_H8', 'PERIOD_H12'])
      expect(EAS.mq5, p).toContain(`return ${p};`)
    // MT4 không có các khung này: dùng sẽ lỗi biên dịch.
    const mq4Bars = EAS.mq4.slice(EAS.mq4.indexOf('ENUM_TIMEFRAMES BarsPeriod'), EAS.mq4.indexOf('void BarsOffTick'))
    for (const p of ['PERIOD_M2', 'PERIOD_M3', 'PERIOD_H2', 'PERIOD_H12']) expect(mq4Bars, p).not.toMatch(new RegExp(`\\b${p}\\b`))
    // MT5 dùng giờ sàn tính liên tục; MT4 chỉ đo độ lệch khi có tick mới.
    expect(EAS.mq5).toContain('(long)TimeTradeServer() - (long)TimeGMT()')
    expect(EAS.mq4).not.toContain('TimeTradeServer()')
    expect(EAS.mq4).toContain('BarsOffTick();')
  })
})
