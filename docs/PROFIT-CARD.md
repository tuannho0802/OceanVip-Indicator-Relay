# Ảnh tổng kết lợi nhuận gửi Telegram (bản 0.1.5, cập nhật 0.1.6)

Bot gửi một ảnh "kết quả lệnh" (bố cục như ảnh mẫu: tiêu đề, logo, symbol + chiều lệnh, tổng pip, từng lệnh với giá mở → giá đóng, lãi, giờ đóng,
TOTAL PROFIT, dòng challenge, dải quảng bá) vào các nhóm Telegram bạn chọn, kèm một dòng chữ. Mặc định tiếng Anh, tên OCEAN VIP, màu Ocean (xanh biển); chọn được tiếng Việt và màu Gold.

## Cài đặt (bản cài trên VPS)

Trang Cài đặt (`http://127.0.0.1:8090/#setup`) → mục **Ảnh tổng kết lợi nhuận**. Chỉ mở được từ chính VPS.

| Mục | Mặc định | Ghi chú |
|---|---|---|
| Tài khoản làm mốc | chưa chọn | Chọn **một** tài khoản MT trên VPS; ảnh chỉ thống kê lệnh của tài khoản này. Chưa chọn = không gửi gì. |
| Nhóm nhận ảnh | chưa chọn | Tối đa 10 nhóm, chọn trong các nhóm của mục Telegram. Nhóm phải đã gán bot. **Mỗi nhóm có cài riêng** (bên dưới) và nhận ảnh của riêng mình. |
| Thống kê (từng nhóm) | theo symbol của nhóm | "Theo symbol của nhóm" = chỉ các symbol trong ô "Symbol gửi Telegram" của nhóm đó (mặc định XAUUSD; khớp cả tên của sàn XAUUSD.s, XAUUSDm và ánh xạ XAUUSD=GOLD). "Mọi symbol" = mọi lệnh của tài khoản. |
| Chỉ lệnh Indicator (từng nhóm) | bật | Bật = chỉ tính lệnh EA vào theo tín hiệu Indicator (đúng `InpMagic` của EA). Tắt = tính cả lệnh vào tay (và EA khác). |
| Tổng kết định kỳ | mỗi 6 giờ | Theo mốc giờ tròn của múi giờ trong mục Telegram (mặc định giờ VN): 00:00, 06:00, 12:00, 18:00. Chọn 1–24 giờ hoặc Tắt. Kỳ không có lệnh nào đóng thì không gửi. Tùy chọn "Bỏ qua kỳ có tổng lỗ". |
| Gửi ngay khi lãi đạt mốc | bật, 1% trong 12 giờ | Tính riêng từng nhóm (theo cài của nhóm). Lãi đã đóng trong X giờ gần nhất ≥ ngưỡng thì gửi ngay. Ngưỡng là % số dư (số dư đầu cửa sổ) hoặc **số tiền** theo tiền tệ tài khoản (USD; tài khoản cent là USC). Gửi xong thì đếm lại từ lúc gửi, nên không gửi lặp cho cùng các lệnh. |
| Ngôn ngữ trên ảnh | English | English hoặc Tiếng Việt (chữ cố định trên ảnh, nhãn "6-hour summary", chữ kèm ảnh mặc định). Đổi ngôn ngữ thì chữ nào còn để mặc định cũng đổi theo; chữ bạn đã tự sửa giữ nguyên. |
| Màu ảnh | Ocean | Ocean (xanh biển → xanh ngọc) hoặc Gold (nâu đêm → vàng kim). |
| Hiện số pip / Hiện % tài khoản | bật | Tắt pip thì góc phải đầu ảnh hiện số tiền thay cho pip. |
| Số dòng lệnh trên ảnh | 8 | 1–8; còn lại gộp một dòng "… and N more trades". |
| Chữ trên ảnh | | Dòng tiêu đề (mặc định "OCEAN VIP · XAUUSD Signals"), chữ trên huy hiệu (mặc định "OCEAN VIP", khi không có logo), logo PNG/JPEG (tối đa 300 KB), dòng mời (mặc định "Follow our signals every day at") + chữ trên nút (mặc định "Join now"). Cấu hình của bản 0.1.5 còn để chữ mặc định cũ ("Ocean Relay", chữ Việt) tự đổi sang mặc định mới khi cập nhật. **Link theo dõi** sửa riêng từng nhóm/kênh ở ô "Link theo dõi" ngay trên dòng của nhóm (bản cài: mục Telegram; Worker: tab Telegram; hai bên đồng bộ): mặc định `https://t.me/oceansignalgood`, nhận `@kenh`, `t.me/kenh` hoặc trang web https; để trống = ảnh gửi vào nhóm đó không có dải cuối, dòng lưu ý. |
| Chữ kèm ảnh | | HTML của Telegram, tối đa 1024 ký tự. Chỗ trống: `{title} {headline} {label} {symbol} {side} {count} {trades_word} {wins} {pips} {pips_word} {total} {pct} {pct_line} {date} {time} {challenge} {site}` (`{trades_word}`/`{pips_word}` = trades/pips hoặc lệnh/pip theo ngôn ngữ). |
| Challenge | tắt | Tên (ví dụ Challenge #02), ngày bắt đầu, số ngày, số dư lúc bắt đầu (để trống = số dư khi lưu). Ảnh hiện "Challenge #02 · Ngày 3/5 · Challenge tới giờ +35,8%" = (số dư hiện tại − số dư gốc) / số dư gốc. |
| Kích thước pip riêng | tự đoán | Vàng 0.1 (như ảnh mẫu: 3595.77 → 3590.70 = 50.7 pip), bạc 0.01, JPY 0.01, crypto/chỉ số 1, dầu 0.01, forex 0.0001. Ghi đè dạng `XAUUSD=0.1`. |

Nút **Xem trước ảnh** / **Xem ảnh chạm mốc** vẽ ảnh theo cài đặt đã lưu, không gửi gì (tài khoản chưa có lệnh thì dùng số liệu mẫu).
Bản 0.1.5 hiện ảnh vỡ ở đây: trang hiện ảnh bằng địa chỉ `blob:` mà chính sách bảo mật của trang (`img-src 'self' data:`) chặn, trên mọi trình duyệt.
Từ 0.1.6 ảnh xem trước hiện bằng `data:`; ảnh gửi Telegram không bị ảnh hưởng (vẽ trên VPS).
Nút **Gửi ngay vào nhóm** gửi mỗi nhóm ảnh các lệnh đã đóng trong chu kỳ vừa qua theo cài của nhóm đó (nhóm không có lệnh khớp thì bỏ qua). Xem trước vẽ cho nhóm đầu tiên đang chọn. Mục "Đã gửi gần đây" ghi kết quả từng nhóm.

## Dữ liệu lấy từ đâu

- EA **MT5 0.9.0 / MT4 0.8.0** báo lịch sử lệnh đã đóng trong ping: `dl=ticket,symbol,side,vol,open,close,openUTC,closeUTC,profit;…`
  (khoảng 26 giờ gần nhất, tối đa 100 lệnh, mỗi 15 nhịp ping và ngay khi số lệnh đang mở giảm) và tiền tệ tài khoản `cur=`.
  Trường thứ 10 `ea`: 1 = lệnh vào có magic của EA (`InpMagic`, lệnh theo tín hiệu Indicator), 0 = lệnh tay hoặc EA khác.
  MT5 gom theo vị thế (`DEAL_POSITION_ID`): giá mở/đóng trung bình theo khối lượng, lãi = lợi nhuận + swap + phí của cả lệnh vào và ra.
  MT4: `OrderProfit() + OrderSwap() + OrderCommission()`. Giờ đổi về UTC (giờ sàn trừ độ lệch, làm tròn 30 phút).
- Gateway chuyển lên Server (`deals`, `currency` trong `/api/gw/ping`). Server lưu bảng `deals` (SQLite schema v7), khóa (tài khoản, ticket), giữ 180 ngày.
- EA đời cũ không gửi `dl=`: Server vẫn chạy bình thường, chỉ không có ảnh (trang Cài đặt báo "EA chưa báo lịch sử lệnh").

## Vẽ ảnh: vì sao không chụp trang HTML

VPS Windows Server không chắc có Edge/Chrome; trình duyệt không giao diện nặng vài trăm MB, khởi động chậm và dễ hỏng sau khi Windows cập nhật.
Ảnh được dựng bằng **SVG** (bố cục như một trang HTML tĩnh, `src/shared/profit-card.ts`) rồi đổi sang PNG bằng **resvg** (bộ vẽ SVG viết bằng Rust,
dịch sang WebAssembly, `@resvg/resvg-wasm`, khoảng 2,5 MB, không cần thư viện nào của Windows), khoảng 0,1 giây một ảnh, rộng 1080 px.
Phông **Be Vietnam Pro** (giấy phép SIL OFL 1.1, `assets/fonts/OFL.txt`) đóng kèm bộ cài, nên chữ Việt luôn hiện đúng. Bộ cài chép `dist/assets/resvg.wasm`
và `dist/assets/fonts/` cạnh `dist/server.mjs`. Phông không có ký tự "→", nên mũi tên giữa giá mở và giá đóng (và trên nút) được vẽ bằng đường.

Ảnh gửi bằng `sendPhoto` (multipart). Lỗi tạm (429, 5xx) thử lại tối đa 3 lần; không biết Telegram đã nhận hay chưa (mất mạng giữa chừng) thì không gửi lại
để tránh trùng ảnh. Nhóm lên supergroup thì tự đổi chat ID. Kỳ đã xử lý được ghi trước khi gửi (`meta.profit_slot`, `meta.profit_goal_at`), nên Server khởi động lại không gửi trùng.
Lần đầu bật (hoặc đổi tài khoản mốc) thì đếm chạm mốc từ lúc đó, không gửi dồn các lệnh cũ.

## API (chỉ từ chính VPS, ghi phải kèm `x-ocean-setup: 1` + JSON)

| Đường | Chức năng |
|---|---|
| `GET /api/profit` | Cấu hình, danh sách tài khoản (số dư, tiền tệ, số lệnh đã báo), nhóm, kỳ tới, tiến độ chạm mốc, nhật ký gửi |
| `PATCH /api/profit` | Lưu (trường vắng = giữ nguyên) |
| `GET /api/profit/preview?kind=period\|goal` | Ảnh PNG xem trước (`x-ocean-demo: 1` khi dùng số liệu mẫu) |
| `POST /api/profit/send` `{kind}` | Gửi ngay ảnh của chu kỳ vừa qua |

Ảnh tổng kết chỉ do VPS gửi (Worker không có lịch sử lệnh). Test: `test/profit-report.test.ts`, `test/profit-ui.test.ts`.
