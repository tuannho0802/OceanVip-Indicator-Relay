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
3. Ảnh dựng một lần cho mỗi tín hiệu, dùng chung mọi nhóm; chờ nến tối đa 6 giây, không có thì vẽ ảnh không nến (vẫn đủ đường giá,
   ghi chú "No candle data from the EA yet").
4. Telegram: ảnh **trả lời đúng tin Entry**. Zalo (không có trả lời): ảnh gửi ngay sau tin Entry.
5. Ảnh quá 10 phút sau tín hiệu thì bỏ. Lỗi tạm thời (429/5xx) thử lại; không biết Telegram/Zalo đã nhận chưa (hết giờ giữa chừng)
   thì không gửi lại để khỏi trùng ảnh. Chỉ VPS gửi ảnh: khi VPS sập, Worker dự phòng chỉ gửi tin chữ.

## Nến
- Lấy từ EA MT5 0.10.0 / MT4 0.9.0 qua Gateway ([PROTOCOL.md](PROTOCOL.md), mục "Nến cho ảnh chart"): Server hỏi `bars_req`,
  Gateway chuyển dòng `C|`, EA trả `bars=` (giờ UTC). EA đời cũ không bị ảnh hưởng, chỉ không có nến. **EA cần biên dịch lại.**
- Terminal nào trả trước dùng terminal đó. Nến là của sàn (có thể lệch vài pip so với OANDA trên TradingView); đường giá luôn là giá tín hiệu.
- MT4 không có M3: EA gửi M1, Server gộp thành M3 (mốc theo giờ UTC). Khung lạ (không đọc được) thì ảnh không có nến.
- Nến của mỗi tín hiệu được lưu 3 ngày (bảng `chart_bars`) để nút Xem trước vẽ lại đúng ảnh đã gửi.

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
`worker/migrations/0018_chart.sql`. API: `GET /api/chart/preview` (bản cài, chỉ từ chính VPS), `POST /api/chart/remote` (Worker, ký HMAC),
`POST /api/chart/:server/preview` (trang Worker).
