# Ảnh chart vị thế kèm tin Entry (bản 0.1.7)

Mỗi tin **Entry** gửi vào nhóm Telegram/Zalo có thể kèm một ảnh chart nến của symbol, vẽ hộp vị thế Long/Short giống công cụ
"Long Position / Short Position" của TradingView: vùng lời (xanh) từ Entry tới TP3 có vạch TP1, TP2; vùng lỗ (đỏ) từ Entry tới SL;
đường và nhãn trục giá Entry, SL, TP1, TP2, TP3 **đúng giá trong tín hiệu**; nhãn R:R, khoảng cách và % tới TP3/SL.

## Bật / tắt
- Mỗi nhóm Telegram và Zalo có công tắc **"Gửi ảnh chart kèm tin Entry"** (mặc định tắt) ở bản cài (trang Cài đặt, mục Telegram/Zalo) và
  trang Worker (tab Telegram/Zalo). Đồng bộ hai chiều như các công tắc khác (cột `chart`, migration D1 `0018_chart.sql`).
- Nút **Xem trước ảnh** dựng ảnh từ tín hiệu Entry gần nhất (không gửi gì). Chưa có tín hiệu nào thì dùng tín hiệu mẫu BUY XAUUSD M3.
- Ảnh Zalo tính vào hạn mức tin hàng tháng của bot Zalo (mỗi tin Entry thành 2 tin: chữ + ảnh).

## Cách gửi (tin Entry không bao giờ chậm vì ảnh)
1. Entry về Server: Server bắt đầu xin nến của EA ngay (song song với giao lệnh cho EA và gửi tin chữ).
2. Tin chữ Entry gửi như cũ. Gửi xong (hoặc Worker đã gửi thay), nhóm bật ảnh chart thì lập lượt gửi ảnh.
3. Ảnh dựng một lần cho mỗi tín hiệu, dùng chung mọi nhóm; chờ nến tối đa 6 giây mỗi lần xin. 0.1.9: không có nến đúng giờ Entry thì
   KHÔNG gửi ảnh (xem "Chốt chặn nến đúng giờ").
4. Telegram: ảnh **trả lời đúng tin Entry**. Zalo (không có trả lời): ảnh gửi ngay sau tin Entry.
5. Ảnh quá 10 phút sau tín hiệu thì bỏ. Lỗi tạm thời (429/5xx) thử lại; không biết Telegram/Zalo đã nhận chưa (hết giờ giữa chừng)
   thì không gửi lại để khỏi trùng ảnh. Chỉ VPS gửi ảnh: khi VPS sập, Worker dự phòng chỉ gửi tin chữ.

## Kiểu ảnh theo nhóm (bản 0.1.8)
Mỗi nhóm Telegram/Zalo có khối **Kiểu ảnh** (bản cài: dưới công tắc ảnh chart; Worker: trong thẻ nhóm), đồng bộ hai chiều (`chart_style`,
cột `chart_style_json`, migration D1 `0020_chart_style.sql`):

| Trường | Giá trị | Mặc định |
|---|---|---|
| `labels` | `buy_sell` (BUY/SELL) · `long_short` (LONG/SHORT) | `buy_sell` |
| `theme` | `dark` · `light` | `dark` |
| `up`, `down` | màu thân nến tăng/giảm `#rrggbb` | `#089981`, `#f23645` |
| `wick` | `''` = theo màu thân, hoặc `#rrggbb` | `''` |
| `tf` | `entry` (khung của tín hiệu) · M1 M3 M5 M15 M30 H1 H4 D1 | `entry` |
| `bars` (0.2.0) | số nến vẽ trước Entry: 30 · 45 · 60 · 90 · 120 · 150 (cũng là số nến phải liền mạch) | `60` |
| `src` (0.2.0) | số tài khoản MT4/MT5 có nến được vẽ cho nhóm này; `''` = theo cài đặt chung | `''` |
| `check` (0.2.0) | `''` = kiểm chéo theo cài đặt chung · `off` = nhóm này không kiểm chéo | `''` |

- PATCH nhóm `{chart_style: {...}}` gộp vào kiểu đang có; `{chart_style: null}` về mặc định; giá trị sai trả 400 kèm lời tiếng Việt.
- Chữ BUY/SELL hay LONG/SHORT áp cho cả đầu ảnh, ô Entry, nhãn trên đường Entry và chú thích ảnh. Màu vùng lời/lỗ của hộp vị thế không đổi
  theo màu nến (luôn xanh/đỏ).
- Ảnh dựng một lần cho mỗi (tín hiệu, kiểu); nhóm cùng kiểu dùng chung ảnh. Khung nến khác khung tín hiệu thì Server xin EA nến khung đó và
  đầu ảnh ghi "H1 chart · signal M3"; chú thích ghi "(chart H1)".
- Xem trước: `GET /api/chart/preview?group=<id>&style=<JSON>` (bản cài), `POST /api/chart/:server/preview {group, style}` (Worker).

## Nến
- Lấy từ EA MT5 0.11.0 / MT4 0.10.0 (0.10.0 / 0.9.0 vẫn chạy, kém chắc hơn) qua Gateway ([PROTOCOL.md](PROTOCOL.md), mục "Nến cho ảnh chart"): Server hỏi `bars_req`,
  Gateway chuyển dòng `C|`, EA trả `bars=` (giờ UTC). EA đời cũ không bị ảnh hưởng, chỉ không có nến. **EA cần biên dịch lại.**
- Terminal nào trả trước dùng terminal đó, trừ khi đã chọn terminal **Vẽ ảnh** (mục "Terminal lấy nến" bên dưới). Nến là của sàn (có thể lệch vài pip so với OANDA trên TradingView); đường giá luôn là giá tín hiệu.
- MT4 không có M3: EA gửi M1, Server gộp thành M3 (mốc theo giờ UTC). Khung lạ (không đọc được) thì ảnh không có nến.
- Nến của mỗi tín hiệu được lưu 3 ngày theo khung (bảng `chart_bars_tf`; bảng `chart_bars` của 0.1.7 vẫn đọc) để nút Xem trước vẽ lại đúng ảnh đã gửi.
- **Chốt chặn nến đúng giờ** (0.1.9, `checkChartBars` trong `src/shared/chart.ts`). Ảnh gửi vào nhóm CHỈ khi qua hết:
  1. EA mới (MT5 0.11.0 / MT4 0.10.0, có dòng `@`): terminal báo lịch sử đã đồng bộ; symbol có tick trong 3 phút; **nến cuối EA gửi chứa tick cuối
     của symbol** (MT4 trả lịch sử cũ của symbol/khung không mở chart thì nến cuối cũ hơn tick cuối: bị bắt, không phụ thuộc đồng hồ); dữ liệu lấy sau
     lúc tín hiệu. EA cũ: nến cuối kết thúc không quá 2 phút trước lúc Server nhận và không nằm ở tương lai.
  2. Nến tới nến chứa giờ Entry (hoặc nến ngay trước), ít nhất 10 nến trước Entry.
  3. **Không có lỗ** (0.2.0, sửa ảnh 14:48): trong các nến sẽ vẽ (số nến `bars` của nhóm, mặc định 60), không thiếu quá 1 nến liên tiếp, trừ lúc thị
     trường nghỉ (`isMarketBreak`: cuối tuần thứ Sáu 20:00 → thứ Hai 00:00 UTC, nghỉ hằng ngày 20:30–23:30 UTC, Thứ Sáu Tuần Thánh, 25/12 và 1/1
     kèm hôm trước đóng sớm, ngày lễ Mỹ đóng sớm; các khoảng nối nhau cũng tính). Khung H4 trở lên không kiểm. Lý do bỏ: `gap`.
  4. Giá Entry nằm trong vùng giá 2 nến cuối ± max(0,15% giá, 2 lần biên độ nến trung bình) (sàn khác OANDA vài giá vẫn qua; sai symbol/tài khoản cent bị chặn).
  Không qua thì xin lại (id mới, cách 3 giây, tối đa 4 lần trong 30 giây). Vẫn không qua thì **không gửi ảnh** (tin chữ Entry không đổi): lượt ảnh
  `skipped`, lỗi `no_fresh_bars:<lý do>` (`no_bars`, `not_synced`, `no_ticks`, `stale`, `future`, `old_snapshot`, `too_few`, `gap`, `price_far`), log VPS
  dòng "ảnh chart #… lần i/4 …" và "bỏ ảnh …", gói chẩn đoán có mục này. Nến nhớ đệm của lần xin trước không dùng. Chỉ nến đã qua chốt chặn được lưu.
- **Ảnh 14:48 (lỗi người dùng gặp ở 0.1.8)**: Entry 14:48 nhưng nến dừng ~13:05 rồi có vài nến từ 14:45, trục giờ nhảy 13:00 → 15:00. MT4 có lỗ trong
  lịch sử M1 của symbol không mở chart (MT4 chỉ tải lịch sử khi chart mở; khi không mở, nến mới dựng từ tick nên lịch sử cũ + lỗ + nến mới).
  Lightweight Charts xếp nến theo thứ tự (không theo giờ) nên lỗ bị "gập" lại. Nến cuối vẫn chứa tick cuối, nên chốt chặn 0.1.9 cho qua; 0.2.0 chặn
  bằng điều kiện 3 ở trên. EA (MT4 0.11.0 / MT5 0.12.0, input `InpBarsOpenChart`, mặc định bật) thấy lỗ thì **mở chart symbol/khung đó** (một lần
  mỗi cặp, `ChartOpen`) để terminal tải đoạn thiếu và giữ lịch sử luôn mới; Server xin lại sau 3 giây. EA không tự kết luận "chưa đồng bộ" vì lỗ
  (EA không biết hết ngày nghỉ), Server quyết. Chart EA mở ra cứ để đó (đóng đi thì MT4 lại thôi cập nhật lịch sử của symbol/khung đó).
- **Bảng terminal** (0.2.1): thanh bên trang Cài đặt có lối vào **Nến ảnh chart** (mục nằm ngay trước Telegram). Mỗi terminal có công tắc **Lấy nến**
  (`chartOff` = các tài khoản tắt: Server không gửi yêu cầu nến tới terminal đó, câu cũ của nó cũng bỏ), **Vai trò** Tự động / Vẽ ảnh / Kiểm chéo, **Bản EA**
  (EA không báo `cap=bars,mt4|mt5` = trước 0.2.0, nên biên dịch lại; EA không gửi nến thì không bao giờ dùng). **Tự động**: chờ câu của mọi terminal bật Lấy nến
  (tối đa 3) và vẽ bằng terminal có nến khung thật (`srcMin = tfMin`, VD MT5 M3) trước, MT4 gộp từ M1 sau. Dòng **Ảnh gần nhất** đọc `chart_bars_tf` (cột
  `login`, `src_min`, `ok` thêm ở 0.2.1). Nến lưu bởi bản trước 0.2.1 (không có `ok = 1`) không bao giờ được dùng lại, kể cả cho Xem trước. EA không gửi dòng `@`
  bị chặn (`old_ea`).
- **Terminal lấy nến** (0.2.0): trang Cài đặt mục **6 · Terminal lấy nến cho ảnh chart** (và tab Cài đặt VPS của Worker) liệt kê terminal MT4/MT5 đang
  kết nối (tài khoản, sàn, MT4/MT5 theo `cap=bars,mt4|mt5` của EA, bản EA, có gửi nến không, còn kết nối không). Mỗi terminal chọn vai trò:
  **Vẽ ảnh** (một terminal; `chartMain`), **Kiểm chéo** (tối đa 2; `chartCheck`), hoặc Không dùng. Nút **Kiểm tra nến** (symbol + khung) xin nến của
  MỌI terminal ngay, chờ hết thời gian chờ, kiểm từng bộ như ảnh thật (tới giờ hiện tại, đồng bộ, liền mạch) và so các terminal với nhau; không gửi gì.
  API: `GET /api/chart/terminals`, `POST /api/chart/check {symbol, tf, bars?}` (chỉ từ chính VPS, POST cần `x-ocean-setup: 1`); Worker:
  `POST /api/chart/:server/terminals`, `POST /api/chart/:server/check` (chuyển qua `/api/chart/remote` op `terminals` / `check`, ký HMAC).
  Lưu vai trò: `POST /api/setup {chartMain, chartCheck}` (null = bỏ), hoặc PATCH `/api/vset/:server` từ Worker. Mỗi nhóm đổi riêng bằng `src`/`check` trong Kiểu ảnh.
- **Kiểm chéo** (0.1.9, chọn terminal từ 0.2.0; tùy chọn, mặc định tắt). Cài: mở một tài khoản MT5 demo ở sàn khác, cài terminal đó trên VPS, gắn EA
  OceanRelay (giữ `InpAllowTrading=false`: chỉ theo dõi), thêm số tài khoản demo vào ô "Tài khoản" của trang Cài đặt (nếu ô đó có liệt kê), rồi ở mục 6
  chọn terminal chính là **Vẽ ảnh** và terminal demo là **Kiểm chéo**. Khi có kiểm chéo: Server xin nến của mọi terminal (chờ terminal vẽ ảnh và ít nhất
  một terminal kiểm chéo, mỗi lần tối đa 6 giây); ảnh chỉ gửi khi nến của terminal vẽ ảnh và của ít nhất một terminal kiểm chéo đều qua chốt chặn ở trên,
  và MỌI terminal kiểm chéo đã qua chốt chặn đều `crossCheckBars` khớp: cùng nến cuối, ≥ 80% của 20 nến cuối
  cùng giờ, khoảng lệch cố định giữa hai sàn ≤ 0,1% giá, phần lệch còn lại của giá đóng: trung vị ≤ max(0,01% giá, 30% biên độ nến), lớn nhất ≤ 3 lần.
  Lý do bỏ ảnh: `cross_missing` (terminal thứ hai chưa trả nến đúng giờ), `cross_mismatch` (nến hai sàn không đi cùng nhau), `main_missing` (tài khoản
  vẽ ảnh chưa trả). Chọn Vẽ ảnh mà không chọn Kiểm chéo thì chỉ vẽ nến của tài khoản đó.
- **Giờ**: EA trừ độ lệch giờ sàn − UTC làm tròn 30 phút. Dòng `@` cho Server biết giờ sàn và TimeGMT của VPS cùng một lúc, nên Server đổi giờ nhận tín
  hiệu (đồng hồ VPS) sang đồng hồ của nến: đồng hồ VPS lệch vài phút không làm Entry lệch nến (log cảnh báo khi lệch từ 1 phút; nên bật đồng bộ giờ Windows).
- **EA giữ ấm lịch sử**: mỗi symbol/khung đã hỏi nến và mỗi tín hiệu Entry nhận được, EA đọc lại mỗi 30 giây (tối đa 4 cặp) để terminal luôn cập nhật;
  yêu cầu đến lúc lịch sử chưa đồng bộ thì EA thử lại mỗi giây, tối đa 4 giây, rồi mới trả.
- Xem trước không có nến đúng giờ: ảnh vẽ đường giá, ghi "Preview only, not sent: <lý do>", `info.reason` + `info.detail` cho giao diện;
  `info.source` = terminal vẽ ảnh / kiểm chéo áp cho nhóm.
- Chữ TP/SL trong hộp chỉ đặt khi dải giữa vạch đó và vạch kế bên cao từ 18 px (ảnh 14:48: TP2 và TP3 sát nhau, chữ đè lên vạch); giá vẫn ở trục phải.

## M3 trên MT4: người khác làm thế nào (nghiên cứu 0.2.0)
- MT4 chỉ có 9 khung chuẩn (M1 M5 M15 M30 H1 H4 D1 W1 MN), không có M3. Cách phổ biến: (a) "Period Converter" / offline chart (`.hst` tự dựng từ M1,
  mở bằng File > Open Offline; cần EA/script chạy liên tục để cập nhật), (b) indicator/EA đọc M1 và gộp. Ocean Relay làm cách (b) ở Server (gộp theo
  mốc UTC, khớp M3 của TradingView), không cần offline chart.
- Diễn đàn MQL5 (các chủ đề "4066 ERR_HISTORY_WILL_UPDATED", "iClose of other symbol returns old data", "history gaps in MT4"): MT4 chỉ tải lịch sử của
  symbol/khung khi có chart mở hoặc khi được gọi lặp lại; lỗi 4066 chỉ báo một lần, các lần sau trả dữ liệu cũ. Lời khuyên chung: mở chart symbol/khung
  cần dùng (hoặc giữ một chart ẩn), gọi lại sau vài giây, kiểm nến cuối so với `MarketInfo(MODE_TIME)`. 0.2.0 làm cả ba và thêm kiểm lỗ.
- MT5 có M3 thật và tự tải lịch sử (`SERIES_SYNCHRONIZED`), nhưng lỗ vẫn có thể có khi terminal mất kết nối: cùng chốt chặn áp cho MT5.

## Vì sao không lấy nến/ảnh từ TradingView (nghiên cứu 0.1.9)
- **Charting Library / Advanced Charts**: không kèm dữ liệu giá, phải tự cấp datafeed; giấy phép chỉ cho dùng trên website công khai, cần xin quyền truy cập.
- **Lightweight Charts™** (đang dùng, Apache-2.0): cũng không kèm dữ liệu, chỉ vẽ.
- **Widget TradingView**: là iframe, trang ngoài không đọc được nến. Chụp widget bằng trình duyệt tự động (VD Cloudflare Browser Rendering: gói miễn phí
  10 phút trình duyệt mỗi ngày) trái Điều khoản TradingView (§12a cấm công cụ tự động thu nội dung; §3 dữ liệu chỉ để hiển thị cho người xem, cấm phân phối),
  mỗi ảnh mất vài giây, nến là OANDA chứ không phải sàn của EA, và không đặt được hộp vị thế đúng giá lên ảnh chụp.
- Nếu muốn nến giống hệt TradingView (OANDA:XAUUSD), cách hợp lệ là lấy nến từ API của chính nhà cung cấp (VD OANDA v20, cần tài khoản OANDA): chưa làm.

## Vì sao vẽ như vậy
- Thư viện: **TradingView Lightweight Charts™ 5.4** (mã nguồn mở, Apache-2.0). Bản này không có sẵn công cụ Long/Short, nên hộp vị thế
  là một *series primitive* tự vẽ; nến, trục, lưới, đường giá là của thư viện. Bản *Advanced Charts* có công cụ đó nhưng cần giấy phép
  thương mại của TradingView nên không dùng. Ảnh ghi nguồn "Chart: TradingView Lightweight Charts™ · tradingview.com" như giấy phép yêu cầu;
  giấy phép đi kèm bộ cài (`dist/assets/LICENSE-lightweight-charts.txt`).
- VPS Windows Server 2012 R2 không chạy được Chrome/Edge mới, và gói canvas native cần thư viện C++ của Windows. Nên thư viện chạy trong
  một môi trường giả lập trình duyệt tối thiểu (`src/server/chart/lwc-env.ts`, `node:vm`): mọi nét vẽ Canvas 2D được ghi thành SVG
  (`svg-canvas.ts`), rồi resvg (WebAssembly, đã đi kèm cho ảnh tổng kết) đổi thành PNG. Không cài thêm gì trên VPS.
- Dựng một ảnh khoảng 0,05–0,3 giây (lần đầu lâu hơn vì nạp WebAssembly), chạy trong tiến trình Server sau khi tin chữ đã đi.

## Tệp
`src/shared/chart.ts`, `src/server/chart/*`, `worker/src/chart.ts`, `worker/src/ui-chart.ts`, `ui/chart.js`, `ui/chart.css`,
`worker/migrations/0018_chart.sql`, `src/shared/chart-style.ts`, `worker/migrations/0020_chart_style.sql`. API: `GET /api/chart/preview` (bản cài, chỉ từ chính VPS), `POST /api/chart/remote` (Worker, ký HMAC),
`POST /api/chart/:server/preview` (trang Worker).
