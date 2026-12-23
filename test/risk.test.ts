import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { type App, createApp } from '../src/server/app'
import { isIncompleteResult, sanitizeSetup } from '../src/shared/makeup'
import { G_RISK, REMOTE_PARAMS, paramsLine, pickSetup, sanitizePatch, validateParamsLine } from '../src/shared/params'
import { RISK_ACKS, dailyLoss, dayStart, floorVol, latchActive, lossPerLot, riskLegLot, riskOpenPrice } from '../src/shared/risk'
import { EA_KEY, baseCfg } from './helpers'

/**
 * Lot theo % rủi ro + giới hạn lỗ trong ngày.
 * Phép tính chạy trong EA (MQL, không biên dịch được ở CI); src/shared/risk.ts là bản tham chiếu cùng công thức.
 * Các ví dụ dưới đây là ví dụ có số trong docs/ea/RISK.md (giả định thông số symbol ghi rõ ở từng ví dụ).
 */

const STD = { min: 0.01, max: 100, step: 0.01 }

describe('lỗ của 1 lot khi chạm SL', () => {
    it('XAUUSD tài khoản USD (100 oz/lot, tick 0.01 = 1 USD): SL cách 10.00 giá → 1000 USD/lot', () => {
        expect(lossPerLot(2650, 2640, 0.01, 1)).toBeCloseTo(1000, 6)
    })
    it('EURUSD tài khoản USD (100k/lot, tick 0.00001 = 1 USD): SL 20 pip → 200 USD/lot', () => {
        expect(lossPerLot(1.085, 1.083, 0.00001, 1)).toBeCloseTo(200, 6)
    })
    it('dữ liệu sàn hỏng hoặc SL trùng giá vào → 0 (EA chuyển sang đường dự phòng)', () => {
        expect(lossPerLot(2650, 2650, 0.01, 1)).toBe(0)
        expect(lossPerLot(2650, 2640, 0, 1)).toBe(0)
        expect(lossPerLot(2650, 2640, 0.01, 0)).toBe(0)
        expect(lossPerLot(Number.NaN, 2640, 0.01, 1)).toBe(0)
    })
    it('giá vào để tính rủi ro là phía XA SL hơn giữa Entry và giá hiện tại', () => {
        expect(riskOpenPrice(true, 2650, 2650.8)).toBe(2650.8) // mua, giá đã chạy lên: SL xa hơn
        expect(riskOpenPrice(true, 2650, 2649.5)).toBe(2650)
        expect(riskOpenPrice(false, 2650, 2649.2)).toBe(2649.2) // bán, giá đã chạy xuống
        expect(riskOpenPrice(false, 2650, 0)).toBe(2650) // chưa có giá: dùng Entry
    })
})

describe('lot mỗi chân theo % rủi ro', () => {
    it('Ví dụ 1 — XAUUSD, balance 10 000 USD, 1%, SL 10.00: 3 chân x 0.03 lot (rủi ro thật 90 USD ≤ 100)', () => {
        const r = riskLegLot({ base: 10_000, riskPct: 1, lossPerLot: 1000, legs: 3, vol: STD, useMinLot: false })
        expect(r).toMatchObject({ ok: true, lot: 0.03, usedMin: false })
        if (r.ok) {
            expect(r.riskMoney).toBeCloseTo(100, 6)
            expect(r.actualRisk).toBeCloseTo(90, 6)
            expect(r.actualRisk).toBeLessThanOrEqual(r.riskMoney)
        }
    })
    it('Ví dụ 2 — cùng tín hiệu nhưng InpTP3Only (1 chân): 0.10 lot', () => {
        expect(riskLegLot({ base: 10_000, riskPct: 1, lossPerLot: 1000, legs: 1, vol: STD, useMinLot: false })).toMatchObject({ ok: true, lot: 0.1 })
    })
    it('Ví dụ 3 — tài khoản cent XAUUSDc (balance 50 000 USC = 500 USD, giả định 1 lot lỗ 1000 USC khi SL cách 10.00), 2%: 3 x 0.33 lot', () => {
        const lpl = lossPerLot(2650, 2640, 0.001, 0.1) // tick 0.001 giá = 0.1 USC
        expect(lpl).toBeCloseTo(1000, 6)
        const r = riskLegLot({ base: 50_000, riskPct: 2, lossPerLot: lpl, legs: 3, vol: STD, useMinLot: false })
        expect(r).toMatchObject({ ok: true, lot: 0.33 })
        if (r.ok) expect(r.actualRisk).toBeCloseTo(990, 6) // 990 USC = 9.90 USD
    })
    it('Ví dụ 4 — tài khoản nhỏ: lot tính ra < lot tối thiểu → bỏ tín hiệu (risk_lot_small), hoặc lot tối thiểu nếu cho phép (rủi ro thật vượt %)', () => {
        const inp = { base: 200, riskPct: 1, lossPerLot: 1000, legs: 3, vol: STD }
        expect(riskLegLot({ ...inp, useMinLot: false })).toMatchObject({ ok: false, reason: 'small' })
        const m = riskLegLot({ ...inp, useMinLot: true })
        expect(m).toMatchObject({ ok: true, lot: 0.01, usedMin: true })
        if (m.ok) expect(m.actualRisk).toBeCloseTo(30, 6) // 15% của 200 USD: vì vậy mặc định là BỎ
    })
    it('Ví dụ 5 — EURUSD, 5 000 USD, 0.5%, SL 20 pip: 3 x 0.04 lot', () => {
        expect(riskLegLot({ base: 5_000, riskPct: 0.5, lossPerLot: 200, legs: 3, vol: STD, useMinLot: false })).toMatchObject({ ok: true, lot: 0.04 })
    })
    it('làm tròn XUỐNG theo bước lot của sàn, kẹp lot tối đa', () => {
        expect(floorVol(0.0999, STD)).toBe(0.09)
        expect(floorVol(0.1, STD)).toBe(0.1) // không bị 0.09 vì sai số dấu phẩy động
        expect(floorVol(0.37, { min: 0.1, max: 50, step: 0.1 })).toBe(0.3)
        expect(floorVol(1.999, { min: 0.001, max: 50, step: 0.001 })).toBe(1.999)
        expect(floorVol(250, STD)).toBe(100)
        expect(riskLegLot({ base: 10_000_000, riskPct: 10, lossPerLot: 10, legs: 3, vol: STD, useMinLot: false })).toMatchObject({ ok: true, lot: 100 })
    })
    it('không tính được (lỗ/lot = 0, vốn ≤ 0, % = 0) → calc (EA: lot cố định hoặc bỏ theo InpRiskFallback)', () => {
        expect(riskLegLot({ base: 10_000, riskPct: 1, lossPerLot: 0, legs: 3, vol: STD, useMinLot: true })).toMatchObject({ ok: false, reason: 'calc' })
        expect(riskLegLot({ base: -5, riskPct: 1, lossPerLot: 1000, legs: 3, vol: STD, useMinLot: true })).toMatchObject({ ok: false, reason: 'calc' })
        expect(riskLegLot({ base: 10_000, riskPct: 0, lossPerLot: 1000, legs: 3, vol: STD, useMinLot: true })).toMatchObject({ ok: false, reason: 'calc' })
    })
    it('không bao giờ vượt % đã đặt khi không dùng lot tối thiểu (thử nhiều bộ số)', () => {
        for (const base of [137, 999, 5_000, 12_345.67, 250_000])
            for (const pct of [0.25, 0.5, 1, 2, 5])
                for (const lpl of [37.5, 200, 1000, 4321])
                    for (const legs of [1, 3]) {
                        const r = riskLegLot({ base, riskPct: pct, lossPerLot: lpl, legs, vol: STD, useMinLot: false })
                        if (r.ok) expect(r.actualRisk, `${base}/${pct}/${lpl}/${legs}`).toBeLessThanOrEqual(r.riskMoney + 1e-9)
                    }
    })
})

describe('giới hạn lỗ trong ngày', () => {
    it('mốc đầu ngày theo giờ sàn và InpDayStartHour', () => {
        const t = Date.UTC(2026, 11, 23, 5, 30) / 1000 // 05:30 giờ sàn
        expect(dayStart(t, 0)).toBe(Date.UTC(2026, 11, 23, 0, 0) / 1000)
        expect(dayStart(t, 7)).toBe(Date.UTC(2026, 11, 22, 7, 0) / 1000) // chưa tới 07:00 → vẫn là ngày hôm trước
        expect(dayStart(Date.UTC(2026, 11, 23, 7, 0) / 1000, 7)).toBe(Date.UTC(2026, 11, 23, 7, 0) / 1000)
        expect(dayStart(t, 99)).toBe(Date.UTC(2026, 11, 22, 23, 0) / 1000) // kẹp 0..23
    })
    it('Ví dụ 6 — balance đầu ngày 10 000, đã đóng lỗ 150, đang chạy lỗ 60, giới hạn 2% → lỗ 210 ≥ 200: NGỪNG', () => {
        const s = dailyLoss({ balance: 9_850, closedToday: -150, floating: -60, pct: 2, money: 0 })
        expect(s.startBalance).toBe(10_000)
        expect(s.loss).toBeCloseTo(210, 6)
        expect(s.limit).toBeCloseTo(200, 6)
        expect(s.hit).toBe(true)
    })
    it('bật cả % và số tiền: ngưỡng nhỏ hơn thắng; lãi thì lỗ = 0', () => {
        expect(dailyLoss({ balance: 10_000, closedToday: 0, floating: 0, pct: 2, money: 150 }).limit).toBe(150)
        expect(dailyLoss({ balance: 10_000, closedToday: 0, floating: 0, pct: 2, money: 300 }).limit).toBe(200)
        expect(dailyLoss({ balance: 10_300, closedToday: 300, floating: -100, pct: 2, money: 0 })).toMatchObject({ loss: 0, hit: false })
        expect(dailyLoss({ balance: 10_000, closedToday: 0, floating: -500, pct: 0, money: 0 })).toMatchObject({ limit: 0, hit: false })
    })
    it('lãi đã đóng bù cho lỗ đang chạy (tính trên cả ngày, toàn tài khoản)', () => {
        expect(dailyLoss({ balance: 10_100, closedToday: 100, floating: -250, pct: 2, money: 0 })).toMatchObject({ loss: 150, hit: false })
    })
    it('chốt giữ tới hết ngày; bỏ chốt khi sang ngày, tắt ngưỡng, hoặc NÂNG giới hạn', () => {
        expect(latchActive(20261223, 200, 20261223, 200)).toBe(true)
        expect(latchActive(20261223, 200, 20261223, 150)).toBe(true) // hạ giới hạn: vẫn ngừng
        expect(latchActive(20261223, 200, 20261224, 200)).toBe(false) // sang ngày mới
        expect(latchActive(20261223, 200, 20261223, 0)).toBe(false) // tắt cả hai ngưỡng
        expect(latchActive(20261223, 200, 20261223, 300)).toBe(false) // nâng giới hạn: kiểm lại với 300
    })
})

describe('input từ xa nhóm Quản lý vốn', () => {
    const keys = REMOTE_PARAMS.filter((p) => p.group === G_RISK).map((p) => p.key)
    it('đủ 8 khóa, chỉnh được từ Worker, đi qua dòng P| và Gateway chấp nhận', () => {
        expect(keys).toEqual(['InpRiskPercent', 'InpRiskBase', 'InpRiskUseMinLot', 'InpRiskFallback', 'InpDailyLossPct', 'InpDailyLossMoney', 'InpDayStartHour', 'InpDailyLossCloseAll'])
        const p = sanitizePatch({ InpRiskPercent: 1.5, InpRiskBase: 1, InpDailyLossMoney: 100_000_000, InpDayStartHour: 7, InpDailyLossCloseAll: true })
        expect(p.ok).toBe(true)
        if (!p.ok) return
        const line = paramsLine(9, p.set)
        expect(line).toContain('InpDailyLossMoney=100000000.00')
        expect(validateParamsLine(line)).toBe(line)
    })
    it('chặn giá trị nguy hiểm: % rủi ro > 20, giờ 24, cơ sở tính khác 0/1, số âm', () => {
        for (const bad of [{ InpRiskPercent: 25 }, { InpDayStartHour: 24 }, { InpRiskBase: 2 }, { InpDailyLossPct: -1 }, { InpDailyLossMoney: -5 }, { InpRiskFallback: 3 }])
            expect(sanitizePatch(bad).ok, JSON.stringify(bad)).toBe(false)
    })
    it('pickSetup chuyển cờ DailyStop (0/1) lên Worker nhưng KHÔNG chuyển số tiền lỗ (đổi liên tục, tốn request)', () => {
        expect(pickSetup({ InpRiskPercent: '1.00', DailyStop: '1', DailyLoss: '210.00', DailyLimit: '200.00' })).toEqual({ InpRiskPercent: '1.00', DailyStop: '1' })
        expect(pickSetup({ DailyStop: 'yes' })).toEqual({})
    })
    it('mã ack mới là kết quả cuối: Server không giao lại để bù', () => {
        for (const a of Object.values(RISK_ACKS)) {
            expect(isIncompleteResult(a), a).toBe(false)
            expect(isIncompleteResult(`partial:1/3_${a}`), a).toBe(false)
        }
    })
})

describe('EA (MQ5 + MQ4) khớp bản tham chiếu', () => {
    const EAS = { mq5: readFileSync('ea/OceanRelay.mq5', 'utf8'), mq4: readFileSync('ea/OceanRelay.mq4', 'utf8') }
    for (const [name, src] of Object.entries(EAS)) {
        it(`${name}: mặc định TẮT (lot cố định như cũ, không giới hạn lỗ)`, () => {
            expect(src).toMatch(/input double\s+InpRiskPercent\s*=\s*0\.0;/)
            expect(src).toMatch(/input double\s+InpDailyLossPct\s*=\s*0\.0;/)
            expect(src).toMatch(/input double\s+InpDailyLossMoney\s*=\s*0\.0;/)
            expect(src).toMatch(/input bool\s+InpDailyLossCloseAll\s*=\s*false;/)
            expect(src).toMatch(/input bool\s+InpRiskUseMinLot\s*=\s*false;/)
            expect(src).toMatch(/if\s*\(rv_InpRiskPercent <= 0\)\s*\n?\s*return fixedLot;/)
        })
        it(`${name}: mọi đường vào lệnh lấy lot qua LegLot (không còn lot cố định viết thẳng)`, () => {
            // Chỉ còn đúng 1 chỗ tính lot cố định: bên trong LegLot.
            expect(src.match(/NormVol\((?:symbol|sym), rv_InpTP3Only \? rv_InpLotPerOrder \* 3 : rv_InpLotPerOrder\)/g)?.length).toBe(1)
            expect((src.match(/= LegLot\(/g) ?? []).length).toBe(2) // tín hiệu mới + Server giao lại để bù
            expect(src).toContain('double fixedLot = NormVol(sym, rv_InpTP3Only ? rv_InpLotPerOrder * 3 : rv_InpLotPerOrder);')
        })
        it(`${name}: ack đúng mã Server hiểu, daily_stop chặn trước lọc giờ/tin, báo trạng thái trong cfg=`, () => {
            for (const a of Object.values(RISK_ACKS)) expect(src, a).toContain(`"${a}"`)
            const eb = src.slice(src.indexOf('string EntryBlocked()'), src.indexOf('return code;', src.indexOf('string EntryBlocked()')))
            expect(eb.indexOf('DailyStopText()')).toBeGreaterThan(0)
            expect(eb.indexOf('DailyStopText()')).toBeLessThan(eb.indexOf('PauseBlockText()'))
            for (const k of ['DailyLoss', 'DailyLimit', 'DailyStop']) expect(src, k).toContain(`CfgKv("${k}"`)
            expect(src).toContain('"OCEANDLS_"')
            expect(src).toMatch(/g_pingN = 0; \/\/ bao Server\/Worker ngay/)
        })
        it(`${name}: cfg= không vượt giới hạn khóa của Server`, () => {
            const fn = src.slice(src.indexOf('string BuildCfg()'), src.indexOf('return s;', src.indexOf('string BuildCfg()')))
            const n = (fn.match(/CfgKv\("/g) ?? []).length
            expect(n).toBeLessThanOrEqual(64)
            const cfg = Object.fromEntries([...fn.matchAll(/CfgKv\("(\w+)"/g)].map((m) => [m[1], '1']))
            expect(Object.keys(sanitizeSetup(cfg) ?? {}).length).toBe(n)
        })
    }
    it('MQ5 dùng OrderCalcProfit (sàn tự quy đổi tiền) và dự phòng TICK_VALUE_LOSS; MQ4 dùng MODE_TICKVALUE/MODE_TICKSIZE', () => {
        expect(EAS.mq5).toContain('OrderCalcProfit(buy ? ORDER_TYPE_BUY : ORDER_TYPE_SELL, sym, 1.0, open, sl, p)')
        expect(EAS.mq5).toContain('SYMBOL_TRADE_TICK_VALUE_LOSS')
        expect(EAS.mq4).toContain('MarketInfo(sym, MODE_TICKVALUE)')
        expect(EAS.mq4).toContain('MarketInfo(sym, MODE_TICKSIZE)')
    })
})

describe('Server: EA báo đang ngừng vì lỗ trong ngày', () => {
    let app: App | undefined
    afterEach(() => app?.close())

    it('lưu setup, báo Worker khi DailyStop đổi (không báo khi chỉ số tiền lỗ đổi), /api/state hiện cho giao diện VPS', async () => {
        let changed = 0
        const now = 5_000_000
        app = createApp(baseCfg({ syncKey: 'k'.repeat(40), serverId: 'nam-1' }), { clock: () => now, onParamsChanged: () => void changed++ })
        await new Promise<void>((r) => app?.server.listen(0, '127.0.0.1', r))
        const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
        const ping = (setup: Record<string, string>) =>
            fetch(`${base}/api/gw/ping`, { method: 'POST', headers: { authorization: `Bearer ${EA_KEY}` }, body: JSON.stringify({ tid: '777@Demo', login: '777', server: 'Demo', setup }) })
        const cfg = { InpAllowTrading: '1', InpRiskPercent: '1.00', DailyLoss: '50.00', DailyLimit: '200.00', DailyStop: '0' }
        expect((await ping(cfg)).status).toBe(200) // tài khoản mới
        const c0 = changed
        await ping({ ...cfg, DailyLoss: '120.00' })
        expect(changed).toBe(c0) // chỉ số tiền đổi: không gọi Worker
        await ping({ ...cfg, DailyLoss: '210.00', DailyStop: '1' })
        expect(changed).toBe(c0 + 1)
        expect(app.store.setupOf('777')).toMatchObject({ InpRiskPercent: '1.00', DailyStop: '1' })
        const st = (await (await fetch(`${base}/api/state`)).json()) as { terminals: { setup: Record<string, string> | null }[] }
        expect(st.terminals[0]?.setup).toMatchObject({ DailyStop: '1', DailyLoss: '210.00', DailyLimit: '200.00' })
    })
})
