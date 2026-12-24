import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Gateway } from '../src/gateway/gateway'
import { type App, createApp } from '../src/server/app'
import { EA_KEY, WEBHOOK_KEY, baseCfg } from './helpers'

/**
 * Spec luồng tín hiệu trên bản cài (webhook trực tiếp + Worker đẩy/kéo bù → Server → Gateway → EA), các trường hợp ngoài đời:
 * body có nháy / ký tự vô hình, cùng alert về hai đường, Worker gửi lại, VPS sập rồi kéo bù muộn, TradingView bắn hai lần.
 */
const BUY = 'OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M15 | Entry: 4100.000 | SL: 4092.000 | TP1 40%: 4106.400 | TP2 80%: 4112.800 | TP3 100%: 4116.000'
const LINE = 'S|1|buy|XAUUSD|M15|4100|4092|4106.4|4112.8|4116|0'

let app: App
let base = ''
let now = 1_000_000
const hook = (body: string) => fetch(`${base}/webhook?key=${WEBHOOK_KEY}`, { method: 'POST', body })
const ea = (acks = '') => `login=900001\nserver=Demo\nbal=1000\neq=1005\nver=0.1.0\nacks=${acks}`
const gateway = () => new Gateway({ port: 0, serverUrl: base, key: EA_KEY, tfs: [], symbolMap: {}, timeoutMs: 1500 }, fetch, () => now)
const signals = () => app.store.recentSignals(50)

beforeEach(async () => {
  now = 1_000_000
  app = createApp(baseCfg(), { clock: () => now })
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
})
afterEach(() => app.close())

describe('body biến thể vẫn tới EA', () => {
  it.each([
    ['nháy kép bao ngoài', `"${BUY}"`],
    ['BOM + zero-width + CRLF', `\uFEFF${BUY.replace('XAUUSD', 'XAUUSD\u200B')}\r\n`],
  ])('%s: lưu là vào lệnh và giao đúng dòng cho EA', async (_n, body) => {
    const gw = gateway()
    expect((await gw.handlePing(ea())).text).toBe('OK')
    now += 1
    expect(await (await hook(body)).json()).toMatchObject({ ok: true, kind: 'entry' })
    expect((await gw.handlePing(ea())).text.split('\n')).toEqual(['OK', LINE])
  })
})

describe('chống trùng giữa các đường', () => {
  it('cùng alert về thẳng webhook rồi qua Worker (trong cửa sổ chống trùng): chỉ một tín hiệu', async () => {
    await hook(BUY)
    now += 2
    expect(app.ingestFromWorker({ wid: 77, age: 2, raw: BUY }, 'push')).toBe('dup')
    expect(signals()).toHaveLength(1)
  })

  it('Worker gửi lại cùng wid (đẩy rồi kéo bù, kể cả sau cửa sổ chống trùng): không thành tín hiệu thứ hai', async () => {
    expect(app.ingestFromWorker({ wid: 5, age: 0, raw: BUY }, 'push')).toBe('new')
    now += 3600
    expect(app.ingestFromWorker({ wid: 5, age: 3600, raw: BUY }, 'pull')).toBe('dup')
    expect(signals()).toHaveLength(1)
  })

  it('VPS sập 20 phút rồi kéo bù: TradingView bắn hai lần cách 2 giây vẫn chỉ một tín hiệu (tính theo giờ Worker nhận)', async () => {
    now += 1200
    expect(app.ingestFromWorker({ wid: 10, age: 1200, raw: BUY }, 'pull')).toBe('new')
    expect(app.ingestFromWorker({ wid: 11, age: 1198, raw: BUY }, 'pull')).toBe('dup')
    const s = signals()
    expect(s).toHaveLength(1)
    expect(s[0]?.received_at).toBe(now - 1200)
  })

  it('cùng giá nhưng khác khung giờ / khác chiều: hai tín hiệu khác nhau', async () => {
    await hook(BUY)
    await hook(BUY.replace('M15', 'H1'))
    expect(signals()).toHaveLength(2)
  })

  it('tín hiệu kéo bù quá hạn giao (maxAgeSec) vẫn lưu nhưng không giao cho EA', async () => {
    const gw = gateway()
    await gw.handlePing(ea())
    now += 1000
    expect(app.ingestFromWorker({ wid: 20, age: 600, raw: BUY }, 'pull')).toBe('new')
    expect((await gw.handlePing(ea())).text).toBe('OK')
  })
})
