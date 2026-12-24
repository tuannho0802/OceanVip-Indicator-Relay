# Gửi tín hiệu sang nhóm Zalo (bản 0.1.7)

Ocean Relay gửi tín hiệu (và ảnh tổng kết lợi nhuận) sang nhóm Zalo **song song** với Telegram, cùng một đường giao:
VPS gửi chính, Worker gửi dự phòng khi VPS sập, không mất tin, không trùng tin. Mỗi nhóm Zalo có lọc symbol, mẫu tin,
luật "cần tin Entry làm mốc" riêng như nhóm Telegram.

## 1. Zalo cho gì và không cho gì

Ocean Relay dùng **Zalo Bot Platform** (tài liệu: https://docs.zaloplatforms.com/docs/BOT). Không dùng Official Account API
(nhóm chat GMF của OA cần OA đã xác thực và gói trả phí).

| | Telegram | Zalo Bot |
|---|---|---|
| Tạo bot | BotFather | OA "Zalo Bot Manager" → "Tạo bot" (tên bắt đầu bằng "Bot") |
| Token | `123456789:AAE…` | `1234567890:abc…`, gửi về tin nhắn Zalo của người tạo, không hết hạn trừ khi đặt lại |
| Gửi vào nhóm | có | có (tính năng nhóm của Zalo Bot đang Beta) |
| Kênh / Cộng đồng | kênh có | **không**: Bot API không gửi được vào Cộng đồng (Community) |
| Trả lời (reply) tin cũ | có | **không** → tin TP/SL mở đầu bằng dòng trích `↪ BUY XAUUSD · M3 · Entry 4094.540` |
| Kiểm tra bot trong nhóm không cần gửi | getChat / getChatMember | **không có** → "Kiểm tra" chỉ xem token + ID; "Gửi thử" mới chắc chắn |
| Lấy ID nhóm | getChat / thêm bot | getUpdates: bot chỉ nhận tin có **@nhắc tên bot** trong nhóm |
| Độ dài tin | 4096 | 2000 ký tự (caption ảnh cũng 2000) |
| Định dạng | HTML | chữ thường + `text_styles` (đậm, nghiêng, gạch chân, gạch ngang, cỡ chữ, màu) |
| Ảnh | sendPhoto | sendPhoto (JPEG/PNG/WebP, tải lên ≤ 10MB) |
| Giới hạn | ~20 tin/phút/nhóm | **mỗi tin trừ vào hạn mức tin hàng tháng của bot** (Zalo không công bố con số trong tài liệu) |
| @all, sửa/xóa tin | có | không |

## 2. Người dùng làm trên Zalo (một lần)

1. Mở Zalo, tìm OA **Zalo Bot Manager**, bấm menu **Tạo bot**, đặt tên bắt đầu bằng "Bot" (ví dụ "Bot Ocean VIP"). Zalo gửi **token** vào tin nhắn.
2. Trong **Zalo Bot Creator**, bật cho phép bot vào nhóm (nút "Kiểm tra" báo nếu chưa bật: `can_join_groups = false`).
3. **Không đặt webhook** cho bot này. Nếu bot đã dùng webhook cho việc khác thì nút "Lấy ID nhóm" không chạy (Zalo không cho getUpdates khi có webhook): nhập ID nhóm tay.
4. Vào nhóm Zalo → **Thêm thành viên** → tìm tên bot → thêm.
5. Trong nhóm gõ `@Tên bot id` (bot chỉ nhận tin có nhắc tên).
6. Ở trang Zalo của bản cài hoặc Worker: lưu bot (tên + token) → **Kiểm tra** → **Lấy ID nhóm** → chọn nhóm vừa thấy → đặt tên → Lưu → **Gửi thử** (tính 1 tin vào hạn mức tháng).

## 3. Định dạng tin

Nội dung lấy từ đúng bộ dựng tin Telegram (mẫu riêng của nhóm, từ khóa, "Tên cuối tin" của VPS), rồi đổi sang Zalo:
`<b>` → đậm, `<i>` → nghiêng, `<u>`, `<s>` giữ; `<code>`/`<pre>` thành chữ thường; `<blockquote>` thành dòng mở đầu `│ `.
Tin cập nhật (30%, TP, SL) có mốc Entry và nhóm bật **Trích tin Entry**: thêm dòng nghiêng `↪ SIDE SYMBOL · TF · Entry giá` ở đầu.

## 4. Cách giao (giống Telegram)

- Lượt giao chung bảng `tg_outbox` (VPS) / `tg_deliveries` + `tg_messages` (Worker) với khóa chat `zl:<chat_id>`.
  Giữ chỗ (lease) ở Worker, VPS gửi chính, Worker gửi thay sau 12 giây (waitUntil) hoặc Cron 30 giây; chống trùng alert 300 giây; giữ thứ tự trong nhóm.
- Zalo 429 (gửi nhanh / hết hạn mức) và 5xx: hẹn thử lại; 401/403/404/422 (token sai, bot không còn trong nhóm, ID sai): bỏ, ghi lỗi.
  Mất mạng giữa chừng: thử lại (chấp nhận rủi ro trùng thay vì mất, như Telegram).
- `message_id` lưu là `date` (ms) Zalo trả về, chỉ để làm mốc Entry.
- Ảnh tổng kết: nhóm Zalo bật **Nhận ảnh tổng kết** (mặc định bật) nhận cùng ảnh với Telegram, theo symbol của nhóm Zalo; ô **Link theo dõi** riêng từng nhóm Zalo (mặc định https://t.me/oceansignalgood như Telegram, để trống = không vẽ dải cuối ảnh).

## 5. Lưu trữ và đồng bộ

Cấu hình Zalo đi cùng bản đồng bộ Telegram (`TgDoc.zl`, đường `/api/telegram`, rev chung). Bản cài: bảng `zl_bots`, `zl_groups`, `zl_seen`
(SQLite, `meta.zl_schema`). Worker: D1 migration `worker/migrations/0017_zalo.sql` (token mã hóa AES-GCM, khóa riêng từ SYNC_KEY).
Worker chưa chạy migration 0017: VPS vẫn giữ và gửi Zalo một mình (không có đường dự phòng) tới khi chạy migration.
Hợp đồng chi tiết: `round5/contracts/zalo-model.md`.

## Loại tin gửi vào nhóm (bỏ qua từng loại tin)

Như nhóm Telegram: mỗi nhóm Zalo có công tắc từng loại tin (30%, TP1, TP2, TP3, SL, tin khác, ảnh định kỳ, ảnh chạm mốc), Entry luôn gửi. "Nhận ảnh tổng kết" tắt thì nhóm không nhận ảnh nào; khối này chọn riêng từng loại ảnh. Chi tiết: [MSG-SKIP.md](MSG-SKIP.md).
