# Quản lý vốn: lot theo % rủi ro và giới hạn lỗ trong ngày (EA MT5 0.8.0 / MT4 0.7.0)

Mặc định **TẮT**: `InpRiskPercent = 0` thì EA dùng lot cố định `InpLotPerOrder` y như bản cũ; `InpDailyLossPct = 0` và `InpDailyLossMoney = 0` thì không có giới hạn lỗ. Đặt được trên chính EA (input) hoặc từ Worker theo từng tài khoản (tab **Bật/tắt EA → Tuỳ chỉnh input → nhóm Quản lý vốn**), như mọi input chỉnh từ xa khác.

> Tính năng đụng trực tiếp tới khối lượng lệnh thật. EA chưa được biên dịch và chạy trên MT4/MT5 thật trong lúc làm (máy làm việc không có MetaEditor). Hãy biên dịch, rồi thử trên **tài khoản demo** của chính sàn bạn dùng trước khi bật trên tài khoản thật.

## Input

| Input | Mặc định | Ý nghĩa |
|---|---|---|
| `InpRiskPercent` | 0 | % vốn chấp nhận mất cho **cả tín hiệu** (tổng 3 chân TP1/TP2/TP3 nếu cùng chạm SL). 0..20. 0 = lot cố định |
| `InpRiskBase` | 0 | Tính % theo 0 = Balance, 1 = Equity |
| `InpRiskUseMinLot` | false | Lot tính ra nhỏ hơn lot tối thiểu của sàn: false = **bỏ tín hiệu** (ack `risk_lot_small`); true = vẫn vào lot tối thiểu (rủi ro thật **lớn hơn** %) |
| `InpRiskFallback` | 0 | Không tính được lot (sàn không báo giá trị tick...): 0 = dùng lot cố định `InpLotPerOrder`, 1 = bỏ tín hiệu (ack `risk_calc`) |
| `InpDailyLossPct` | 0 | Lỗ tối đa trong ngày, % của balance **đầu ngày**. 0 = tắt |
| `InpDailyLossMoney` | 0 | Lỗ tối đa trong ngày, số tiền theo **tiền của tài khoản**. 0 = tắt. Bật cả hai thì ngưỡng nhỏ hơn thắng |
| `InpDayStartHour` | 0 | Giờ bắt đầu ngày giao dịch, **giờ sàn** (0..23) |
| `InpDailyLossCloseAll` | false | Chạm giới hạn thì đóng hết vị thế **của EA** (magic này) |

`InpMaxTotalLots` vẫn áp như cũ (kể cả khi tính lot theo rủi ro).

## Lot theo % rủi ro

```
tiền rủi ro   = Balance (hoặc Equity) × InpRiskPercent / 100
lỗ của 1 lot  = tiền mất khi 1 lot chạy từ giá vào tới SL (tiền tài khoản)
lot mỗi chân  = tiền rủi ro / lỗ của 1 lot / số chân      (3 chân, hoặc 1 nếu InpTP3Only)
              → làm tròn XUỐNG theo bước lot của sàn, kẹp lot tối đa của sàn
```

- **Lỗ của 1 lot.** MT5: `OrderCalcProfit(...)` với giá vào và SL, nên sàn tự quy đổi tiền tệ (cặp chéo, vàng, chỉ số...). Nếu hàm này lỗi thì dùng `khoảng SL / SYMBOL_TRADE_TICK_SIZE × SYMBOL_TRADE_TICK_VALUE_LOSS`. MT4 không có `OrderCalcProfit` nên dùng `khoảng SL / MODE_TICKSIZE × MODE_TICKVALUE`.
- **Giá vào để tính**: phía **xa SL hơn** giữa Entry của tín hiệu và giá hiện tại (Ask khi mua, Bid khi bán). Giá đã chạy ngược về phía TP thì khoảng SL dài hơn và lot nhỏ hơn, nên rủi ro thật không vượt %.
- **SL dùng để tính** là SL thật sẽ đặt lên sàn, đã cộng `InpSLExtend`.
- **Làm tròn xuống** nên rủi ro thật luôn ≤ % đã đặt (trừ khi bật `InpRiskUseMinLot`).
- **Không tính commission.** Sàn tính phí theo lot thì rủi ro thật cao hơn một chút.
- **Bù lệnh** (Server giao lại tín hiệu còn dở): lot được tính lại theo vốn lúc bù, nên có thể lệch chút ít so với các chân đã vào.

### Tài khoản cent (ví dụ symbol `XAUUSDc`)

Balance và giá trị tick do sàn báo **cùng một đơn vị tiền tài khoản** (cent, thường ký hiệu USC), nên công thức trên tự đúng, không cần chỉnh gì. Chỉ cần nhớ **`InpDailyLossMoney` nhập theo cent**: muốn dừng khi lỗ 10 USD thì nhập `1000`.

Thông số của từng symbol (kích thước hợp đồng, tick size, tick value, lot tối thiểu, bước lot) khác nhau giữa các sàn và giữa tài khoản thường với cent. Xem trong MT5: chuột phải symbol trong Market Watch → **Specification**. Các ví dụ dưới đây dùng thông số **giả định** để minh họa phép tính; EA luôn đọc thông số thật từ sàn.

### Ví dụ có số (khớp `test/risk.test.ts`)

**Ví dụ 1. XAUUSD, tài khoản USD thường.** Giả định 1 lot = 100 oz, tick size 0.01, tick value 1 USD. Balance 10 000 USD, `InpRiskPercent = 1`. Tín hiệu BUY Entry 2650.00, SL 2640.00.
- Tiền rủi ro = 10 000 × 1% = 100 USD.
- Lỗ của 1 lot = 10.00 / 0.01 × 1 = 1 000 USD.
- Lot mỗi chân = 100 / 1 000 / 3 = 0.0333 → làm tròn xuống **0.03**.
- 3 chân × 0.03 lot: rủi ro thật 90 USD (≤ 100).

**Ví dụ 2. Như ví dụ 1 nhưng `InpTP3Only = true`** (1 chân): 100 / 1 000 / 1 = **0.10 lot**.

**Ví dụ 3. XAUUSDc, tài khoản cent.** Giả định tick size 0.001, tick value 0.1 USC (1 lot lỗ 1 000 USC khi giá chạy 10.00). Balance 50 000 USC (500 USD), `InpRiskPercent = 2`. SL cách 10.00.
- Tiền rủi ro = 50 000 × 2% = 1 000 USC.
- Lỗ của 1 lot = 10.00 / 0.001 × 0.1 = 1 000 USC.
- Lot mỗi chân = 1 000 / 1 000 / 3 = 0.333 → **0.33**. Rủi ro thật 990 USC = 9.90 USD.

**Ví dụ 4. Tài khoản nhỏ.** Như ví dụ 1 nhưng balance 200 USD: tiền rủi ro 2 USD, lot mỗi chân = 2 / 1 000 / 3 = 0.00067, nhỏ hơn lot tối thiểu 0.01.
- `InpRiskUseMinLot = false` (mặc định): **bỏ tín hiệu**, ack `risk_lot_small`.
- `InpRiskUseMinLot = true`: vào 3 × 0.01 lot, rủi ro thật 30 USD = **15%** balance. Vì vậy mặc định là bỏ.

**Ví dụ 5. EURUSD, tài khoản USD.** Giả định 1 lot = 100 000, tick size 0.00001, tick value 1 USD. Balance 5 000 USD, 0.5%, SL 20 pip (0.00200): lỗ của 1 lot = 200 USD, lot mỗi chân = 25 / 200 / 3 = 0.0417 → **0.04**.

## Giới hạn lỗ trong ngày

```
ngày          = từ InpDayStartHour (giờ sàn) tới cùng giờ hôm sau
lãi/lỗ đã đóng = profit + swap + commission (+ fee ở MT5) của các deal mua/bán trong ngày (không tính nạp/rút, credit)
lãi/lỗ đang chạy = profit + swap của mọi vị thế đang mở
lỗ trong ngày  = -(đã đóng + đang chạy) nếu âm, ngược lại 0
balance đầu ngày = balance hiện tại - lãi/lỗ đã đóng
giới hạn       = min(balance đầu ngày × InpDailyLossPct %, InpDailyLossMoney) với các ngưỡng đang bật
```

- Tính trên **toàn tài khoản** (cả lệnh tay, lệnh EA khác), vì mục đích là bảo vệ tài khoản. Chỉ khóa việc **vào lệnh mới của EA này**.
- Chạm giới hạn thì EA:
  1. ngừng vào lệnh mới: tín hiệu mới, lượt thử lại và bù lệnh đều trả ack `daily_stop` (kết quả cuối, Server không giao lại);
  2. hủy lệnh chờ (bù lệnh) của EA, vì khớp sau đó cũng là lệnh mới;
  3. nếu `InpDailyLossCloseAll = true`: đóng mọi vị thế của EA (magic này), thử lại mỗi 5 giây nếu sàn từ chối;
  4. báo lên: dòng "Quan ly von" trên biểu đồ, log tab Experts, `cfg=` có `DailyLoss`, `DailyLimit`, `DailyStop=1` (gửi ngay ở nhịp ping kế tiếp). Giao diện VPS hiện chip đỏ trên thẻ terminal; Worker hiện nhãn **NGỪNG: LỖ NGÀY** ở dòng tài khoản và cảnh báo trong form input.
- **Đã chạm là giữ tới hết ngày**, kể cả khi equity hồi lại. Trạng thái lưu ở Global Variable `OCEANDLS_<login>` (ngày) và `OCEANDLL_<login>` (giới hạn lúc chạm), nên khởi động lại EA hay MT5 vẫn giữ.
- Bỏ chốt khi: sang ngày mới (mốc `InpDayStartHour`), tắt cả hai ngưỡng, hoặc **nâng** giới hạn cao hơn mức lúc chạm (EA kiểm lại ngay với giới hạn mới). Hạ giới hạn thì vẫn ngừng.

**Ví dụ 6.** Balance đầu ngày 10 000 USD, `InpDailyLossPct = 2` (giới hạn 200 USD). Đã đóng lỗ 150 USD, đang chạy lỗ 60 USD: lỗ trong ngày 210 ≥ 200 → ngừng vào lệnh tới `InpDayStartHour` hôm sau. Nếu đặt thêm `InpDailyLossMoney = 150` thì giới hạn là 150 (ngưỡng nhỏ hơn).

**MT4:** lãi/lỗ đã đóng đọc từ lịch sử lệnh mà terminal đã tải. Tab **Account History** phải hiện ít nhất từ đầu ngày (chuột phải → Today hoặc All History), nếu không EA sẽ thấy lỗ đã đóng ít hơn thực tế.

## Mã ack mới

| Ack | Nghĩa |
|---|---|
| `daily_stop` | Lỗ trong ngày đã chạm giới hạn, EA ngừng vào lệnh mới |
| `risk_lot_small` | Lot theo % rủi ro nhỏ hơn lot tối thiểu và `InpRiskUseMinLot = false` |
| `risk_calc` | Không tính được lot theo rủi ro và `InpRiskFallback = 1` |

Cả ba là kết quả cuối (`isIncompleteResult` trả false): Server không giao lại để bù.

## Bản tham chiếu và test

Công thức được viết lại bằng TypeScript ở `src/shared/risk.ts` (cùng tên hàm `LegLot`/`LossPerLot`/`DailyLossEval` trong EA) và kiểm bằng `test/risk.test.ts`: các ví dụ trên, làm tròn theo bước lot, không bao giờ vượt % khi không dùng lot tối thiểu, mốc đầu ngày, chốt ngừng, giới hạn input từ xa, và phần chữ của hai EA (mặc định tắt, mọi đường vào lệnh lấy lot qua `LegLot`, `daily_stop` chặn trước lọc giờ/tin, khóa trạng thái trong `cfg=`). Đổi công thức thì đổi cả hai EA và file tham chiếu.
