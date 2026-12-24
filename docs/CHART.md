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

- PATCH nhóm `{chart_style: {...}}` gộp vào kiểu đang có; `{chart_style: null}` về mặc định; giá trị sai trả 400 kèm lời tiếng Việt.
- Chữ BUY/SELL hay LONG/SHORT áp cho cả đầu ảnh, ô Entry, nhãn trên đường Entry và chú thích ảnh. Màu vùng lời/lỗ của hộp vị thế không đổi
  theo màu nến (luôn xanh/đỏ).
- Ảnh dựng một lần cho mỗi (tín hiệu, kiểu); nhóm cùng kiểu dùng chung ảnh. Khung nến khác khung tín hiệu thì Server xin EA nến khung đó và
  đầu ảnh ghi "H1 chart · signal M3"; chú thích ghi "(chart H1)".
- Xem trước: `GET /api/chart/preview?group=<id>&style=<JSON>` (bản cài), `POST /api/chart/:server/preview {group, style}` (Worker).

## Nến
- Lấy từ EA MT5 0.11.0 / MT4 0.10.0 (0.10.0 / 0.9.0 vẫn chạy, kém chắc hơn) qua Gateway ([PROTOCOL.md](PROTOCOL.md), mục "Nến cho ảnh chart"): Server hỏi `bars_req`,
  Gateway chuyển dòng `C|`, EA trả `bars=` (giờ UTC). EA đời cũ không bị ảnh hưởng, chỉ không có nến. **EA cần biên dịch lại.**
- Terminal nào trả trước dùng terminal đó. Nến là của sàn (có thể lệch vài pip so với OANDA trên TradingView); đường giá luôn là giá tín hiệu.
- MT4 không có M3: EA gửi M1, Server gộp thành M3 (mốc theo giờ UTC). Khung lạ (không đọc được) thì ảnh không có nến.
- Nến của mỗi tín hiệu được lưu 3 ngày theo khung (bảng `chart_bars_tf`; bảng `chart_bars` của 0.1.7 vẫn đọc) để nút Xem trước vẽ lại đúng ảnh đã gửi.
- **Chốt chặn nến đúng giờ** (0.1.9, `checkChartBars` trong `src/shared/chart.ts`). Ảnh gửi vào nhóm CHỈ khi qua hết:
  1. EA mới (MT5 0.11.0 / MT4 0.10.0, có dòng `@`): terminal báo lịch sử đã đồng bộ; symbol có tick trong 3 phút; **nến cuối EA gửi chứa tick cuối
     của symbol** (MT4 trả lịch sử cũ của symbol/khung không mở chart thì nến cuối cũ hơn tick cuối: bị bắt, không phụ thuộc đồng hồ); dữ liệu lấy sau
     lúc tín hiệu. EA cũ: nến cuối kết thúc không quá 2 phút trước lúc Server nhận và không nằm ở tương lai.
  2. Nến tới nến chứa giờ Entry (hoặc nến ngay trước), ít nhất 10 nến trước Entry.
  3. Giá Entry nằm trong vùng giá 2 nến cuối ± max(0,15% giá, 2 lần biên độ nến trung bình) (sàn khác OANDA vài giá vẫn qua; sai symbol/tài khoản cent bị chặn).
  Không qua thì xin lại (id mới, cách 3 giây, tối đa 4 lần trong 30 giây). Vẫn không qua thì **không gửi ảnh** (tin chữ Entry không đổi): lượt ảnh
  `skipped`, lỗi `no_fresh_bars:<lý do>` (`no_bars`, `not_synced`, `no_ticks`, `stale`, `future`, `old_snapshot`, `too_few`, `price_far`), log VPS
  dòng "ảnh chart #… lần i/4 …" và "bỏ ảnh …", gói chẩn đoán có mục này. Nến nhớ đệm của lần xin trước không dùng. Chỉ nến đã qua chốt chặn được lưu.
- **Giờ**: EA trừ độ lệch giờ sàn − UTC làm tròn 30 phút. Dòng `@` cho Server biết giờ sàn và TimeGMT của VPS cùng một lúc, nên Server đổi giờ nhận tín
  hiệu (đồng hồ VPS) sang đồng hồ của nến: đồng hồ VPS lệch vài phút không làm Entry lệch nến (log cảnh báo khi lệch từ 1 phút; nên bật đồng bộ giờ Windows).
- **EA giữ ấm lịch sử**: mỗi symbol/khung đã hỏi nến và mỗi tín hiệu Entry nhận được, EA đọc lại mỗi 30 giây (tối đa 4 cặp) để terminal luôn cập nhật;
  yêu cầu đến lúc lịch sử chưa đồng bộ thì EA thử lại mỗi giây, tối đa 4 giây, rồi mới trả.
- Xem trước không có nến đúng giờ: ảnh vẽ đường giá, ghi "Preview only, not sent: <lý do>", `info.reason` cho giao diện.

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
