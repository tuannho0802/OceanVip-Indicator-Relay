/**
 * Lot theo % rủi ro + giới hạn lỗ trong ngày: BẢN THAM CHIẾU bằng TypeScript của phép tính mà EA (MQL5/MQL4) chạy.
 *
 * EA không biên dịch được trong CI, nên phép tính được viết lại ở đây để test bằng ví dụ có số cụ thể (XAUUSD, XAUUSDc tài khoản cent,
 * EURUSD, USDJPY...). Hàm MQL tương ứng: `RiskLegLot` / `LossPerLot` / `DailyLossEval` trong ea/OceanRelay.mq5 và .mq4.
 * Đổi công thức ở đây thì đổi cả hai EA (test/risk.test.ts kiểm phần chữ của EA khớp các mã ack và tên input).
 *
 * Quy ước (giống EA):
 *  - Mọi số tiền tính theo TIỀN CỦA TÀI KHOẢN (tài khoản cent = cent: USC). Balance và giá trị tick do sàn báo cùng đơn vị nên
 *    lot tự đúng trên tài khoản cent, nhưng `InpDailyLossMoney` phải nhập theo cent (1000 USC = 10 USD).
 *  - % rủi ro là cho CẢ tín hiệu (tổng các chân TP1/TP2/TP3), chia đều cho từng chân, làm tròn XUỐNG theo bước lot của sàn.
 *  - Khoảng cách SL lấy từ giá vào bất lợi hơn (xa SL hơn) giữa Entry của tín hiệu và giá hiện tại, sau khi đã áp `InpSLExtend`.
 *  - Không tính phí hoa hồng (commission) vào rủi ro: sàn có commission thì rủi ro thật cao hơn một chút.
 */

/** Mã ack mới (kết quả cuối, KHÔNG phải lỗi tạm thời: Server không giao lại để bù). */
export const RISK_ACKS = {
  /** Lỗ trong ngày đã chạm giới hạn: EA ngừng vào lệnh mới tới hết ngày (giờ sàn). */
  dailyStop: 'daily_stop',
  /** Lot tính theo % rủi ro nhỏ hơn lot tối thiểu của sàn (và không cho phép dùng lot tối thiểu). */
  lotSmall: 'risk_lot_small',
  /** Không tính được lot theo rủi ro (sàn không báo giá trị tick...) và người dùng chọn bỏ tín hiệu thay vì dùng lot cố định. */
  calcFail: 'risk_calc',
} as const

export type VolumeSpec = { min: number; max: number; step: number }

/** Số chữ số thập phân của bước lot (0.01 -> 2, 0.001 -> 3, 0.1 -> 1, 1 -> 0). */
export function volDigits(step: number): number {
  if (step >= 1) return 0
  if (step >= 0.1) return 1
  if (step >= 0.01) return 2
  return 3
}

/** Làm tròn XUỐNG theo bước lot, kẹp trần lot tối đa. KHÔNG nâng lên lot tối thiểu (khác `NormVol` của lot cố định). */
export function floorVol(v: number, spec: VolumeSpec): number {
  const st = spec.step > 0 ? spec.step : 0.01
  const f = Math.floor(v / st + 1e-9) * st
  const d = volDigits(st)
  const k = 10 ** d
  return Math.round(Math.min(spec.max > 0 ? spec.max : f, f) * k) / k
}

/**
 * Tiền lỗ khi 1 lot chạy từ `open` tới `sl`, theo tiền tài khoản.
 * MQL5 dùng `OrderCalcProfit` trước (sàn tự quy đổi tiền tệ); hàm này là đường dự phòng của MQL5 và là đường chính của MQL4:
 *   lỗ/lot = |open - sl| / tickSize × tickValue (tickValue = SYMBOL_TRADE_TICK_VALUE_LOSS | MODE_TICKVALUE).
 * Trả 0 nếu dữ liệu sàn không dùng được.
 */
export function lossPerLot(open: number, sl: number, tickSize: number, tickValue: number): number {
  if (!(tickSize > 0) || !(tickValue > 0) || !Number.isFinite(open) || !Number.isFinite(sl)) return 0
  const d = Math.abs(open - sl)
  if (!(d > 0)) return 0
  return (d / tickSize) * tickValue
}

/** Giá vào dùng để tính rủi ro: phía XA SL hơn giữa Entry tín hiệu và giá hiện tại (mua: giá cao hơn, bán: giá thấp hơn). */
export function riskOpenPrice(buy: boolean, entry: number, px: number): number {
  if (!(px > 0)) return entry
  return buy ? Math.max(entry, px) : Math.min(entry, px)
}

export type RiskLotInput = {
  /** Balance hoặc Equity (theo InpRiskBase), tiền tài khoản. */
  base: number
  /** InpRiskPercent: % của `base` chấp nhận mất nếu MỌI chân chạm SL. */
  riskPct: number
  /** Tiền lỗ của 1 lot khi chạm SL (lossPerLot / OrderCalcProfit). */
  lossPerLot: number
  /** Số chân của tín hiệu: 3 (TP1/TP2/TP3) hoặc 1 (InpTP3Only). */
  legs: number
  vol: VolumeSpec
  /** InpRiskUseMinLot: lot tính ra nhỏ hơn lot tối thiểu thì vẫn vào lot tối thiểu (rủi ro thật lớn hơn %). */
  useMinLot: boolean
}

export type RiskLotResult =
  | { ok: true; lot: number; riskMoney: number; actualRisk: number; usedMin: boolean }
  | { ok: false; reason: 'calc' | 'small'; riskMoney: number; rawLeg: number }

/** Lot MỖI CHÂN theo % rủi ro (bản tham chiếu của `RiskLegLot` trong EA). */
export function riskLegLot(i: RiskLotInput): RiskLotResult {
  const riskMoney = i.base > 0 && i.riskPct > 0 ? (i.base * i.riskPct) / 100 : 0
  const legs = i.legs >= 1 ? Math.floor(i.legs) : 1
  if (!(riskMoney > 0) || !(i.lossPerLot > 0)) return { ok: false, reason: 'calc', riskMoney, rawLeg: 0 }
  const rawLeg = riskMoney / i.lossPerLot / legs
  let lot = floorVol(rawLeg, i.vol)
  let usedMin = false
  if (lot < i.vol.min - 1e-9 || lot <= 0) {
    if (!i.useMinLot) return { ok: false, reason: 'small', riskMoney, rawLeg }
    lot = i.vol.min
    usedMin = true
  }
  return { ok: true, lot, riskMoney, actualRisk: lot * legs * i.lossPerLot, usedMin }
}

/** Mốc đầu ngày giao dịch (giây, giờ sàn) theo giờ bắt đầu ngày `hour` (0..23). Ví dụ hour=7: ngày chạy 07:00 -> 06:59:59 hôm sau. */
export function dayStart(nowSec: number, hour: number): number {
  const h = Math.max(0, Math.min(23, Math.floor(hour))) * 3600
  return Math.floor((nowSec - h) / 86400) * 86400 + h
}

export type DailyLossInput = {
  /** Balance hiện tại. */
  balance: number
  /** Lãi/lỗ ĐÃ ĐÓNG từ đầu ngày (profit + swap + commission + fee của các deal mua/bán; không tính nạp/rút). */
  closedToday: number
  /** Lãi/lỗ ĐANG CHẠY của các vị thế đang mở (profit + swap). */
  floating: number
  /** InpDailyLossPct (0 = tắt): % của balance đầu ngày. */
  pct: number
  /** InpDailyLossMoney (0 = tắt): số tiền, theo tiền tài khoản. */
  money: number
}

export type DailyLossState = {
  /** Balance đầu ngày = balance - lãi/lỗ đã đóng trong ngày. */
  startBalance: number
  /** Số tiền đang lỗ trong ngày (>= 0; đang lãi thì 0). */
  loss: number
  /** Giới hạn đang áp (số nhỏ hơn của hai ngưỡng đang bật); 0 = không bật ngưỡng nào. */
  limit: number
  hit: boolean
}

/** Bản tham chiếu của `DailyLossEval` trong EA: tính trên TOÀN tài khoản (cả lệnh tay, lệnh EA khác). */
export function dailyLoss(i: DailyLossInput): DailyLossState {
  const startBalance = i.balance - i.closedToday
  const pnl = i.closedToday + i.floating
  const loss = pnl < 0 ? -pnl : 0
  let limit = 0
  if (i.pct > 0 && startBalance > 0) limit = (startBalance * i.pct) / 100
  if (i.money > 0 && (limit === 0 || i.money < limit)) limit = i.money
  return { startBalance, loss, limit, hit: limit > 0 && loss >= limit - 1e-9 }
}

/**
 * Chốt "đã ngừng trong ngày": đã chạm thì giữ tới hết ngày dù sau đó equity hồi lại. Bỏ chốt khi sang ngày mới, khi tắt cả hai ngưỡng,
 * hoặc khi người dùng NÂNG giới hạn cao hơn mức lúc chạm (rồi kiểm lại ngay với giới hạn mới).
 */
export function latchActive(latchDay: number, latchLimit: number, today: number, limitNow: number): boolean {
  return latchDay === today && limitNow > 0 && limitNow <= latchLimit + 1e-9
}

/** Khóa trạng thái EA báo kèm `cfg=` (không phải input): `DailyStop=0|1`. Server chuyển tiếp lên Worker (xem pickSetup). */
export const DAILY_STOP_KEY = 'DailyStop'
