# Bỏ qua từng loại tin theo nhóm (bản 0.1.7)

Mỗi nhóm Telegram và mỗi nhóm Zalo có khối **"Loại tin gửi vào nhóm"** (bản cài: mục Telegram / Zalo, ngay dưới Link theo dõi; Worker: tab Telegram / Zalo). Công tắc bật = gửi loại tin đó vào nhóm, tắt = bỏ qua. Mặc định bật hết (không bỏ gì).

| Loại | Nhận ra bằng |
|---|---|
| **Entry (luôn gửi)** | tin vào lệnh. Khóa bật, không tắt được: là tin mốc của lệnh, tin sau trả lời (Telegram) hoặc trích (Zalo) đúng tin này |
| 30%, TP1, TP2, TP3, SL | từ khóa loại thông báo (như mẫu tin, sửa ở "Từ khóa nhận diện") |
| Tin khác | tin cập nhật của lệnh không khớp từ khóa loại nào |
| Ảnh định kỳ, Ảnh chạm mốc | ảnh tổng kết lợi nhuận (cả nút Gửi ngay cũng bỏ nhóm đã tắt và báo tên nhóm) |

Ảnh chart vị thế kèm tin Entry có công tắc riêng. Cảnh báo sức khỏe hệ thống chọn nhóm ở mục Cảnh báo, không nằm ở đây.

## Cách chạy (không mất, không trùng, không đứt chuỗi trả lời)

- Tin cập nhật luôn trả lời/trích **tin Entry** của lệnh (bảng `tg_messages` chỉ giữ tin Entry), nên bỏ 30%/TP1 không làm TP2/SL sau đó mất chỗ trả lời.
- Có Worker: **Worker quyết lúc nhận alert** (lượt giao tạo thẳng ở trạng thái `skipped`, lỗi `skip_kind`). VPS xin giữ chỗ nhận `skipped` và không tự gửi; đường dự phòng (12 giây, Cron) cũng không gửi. Chỉ một bên quyết nên hai bản cấu hình lệch nhau vài giây không làm vừa bỏ vừa gửi.
- Không có Worker, hoặc Worker không giữ lượt giao của nhóm (nhóm chỉ có ở VPS): VPS tự xét theo cấu hình của mình.
- Ảnh chạm mốc: nhóm đang tắt thì mốc đếm lại liên tục, bật lại không gửi ngay vì lệnh dồn lúc còn tắt.

## Lưu và đồng bộ

- `TgChatDoc.skip` / nhóm Zalo `skip` (mảng loại, `src/shared/msg-skip.ts`), đi cùng bản đồng bộ Telegram (`PUT /api/telegram`). Vắng = bản cũ: khi gộp giữ danh sách của bên kia; `[]` = đã bật lại hết (lần sửa mới thắng).
- SQLite VPS: cột `skip_json` ở `tg_chats` (bậc 5) và `zl_groups` (bậc 2), tự nâng khi chạy. D1 Worker: `migrations/0019_msg_skip.sql`.
- API: `PATCH /api/tg/chats/:id` và `PATCH /api/zl/groups/:id` (bản cài), `PATCH /api/tg/<vps>/chats/:id`, `PATCH /api/zl/<vps>/groups/:id` (Worker) nhận `{skip: ["tp1","sl"]}` hoặc `{skip: null}` (bật lại hết). Có `entry` → lỗi 400.
