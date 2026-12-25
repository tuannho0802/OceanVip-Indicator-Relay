# Tùy chọn gửi theo nhóm (Beta, bản 0.2.2)

Mỗi nhóm Telegram và nhóm Zalo có khối **"Gửi ảnh & emoji (Beta)"** ở trang Cài đặt của bản cài (mục Telegram / Zalo) và ở trang Worker
(tab Telegram / Zalo). Hai nơi cùng một bộ trường, đồng bộ hai chiều. Mã: `src/shared/send-options.ts`.

| Trường | Giá trị | Mặc định |
|---|---|---|
| `chart_send_mode` | `separate` (gửi riêng) / `with_entry` (gửi chung với tin Entry) | `separate` |
| `auto_react_enabled` | bật/tắt tự thả emoji (chỉ Telegram) | tắt |
| `auto_react_emojis` | danh sách emoji (1 đến 12, trong bảng Telegram cho bot dùng) | 🔥 👍 💯 🏆 ⚡ 👏 |

Lưu: SQLite cột `tg_chats.send_opts_json`, `zl_groups.send_opts_json`; D1 migration `0026_send_options.sql`. NULL = mặc định.
Bản đồng bộ: ba trường nằm thẳng trong bản ghi nhóm, đi cùng nhau; bản cũ không gửi trường nào thì gộp giữ phần của bên kia.

## Ảnh chart: gửi riêng hay gửi chung với tin Entry

Chỉ có tác dụng khi nhóm bật "Gửi ảnh chart kèm tin Entry".

- **Gửi riêng** (như 0.2.1): tin chữ Entry đi ngay; ảnh đi sau vài giây, trả lời đúng tin Entry (Zalo: ngay sau tin Entry).
- **Gửi chung với tin Entry**: một tin ảnh, chữ Entry (đúng mẫu tin của nhóm) làm chú thích.
  - VPS giữ chỗ ở Worker như mọi tin, rồi chờ ảnh tối đa **15 giây** tính từ lúc nhận tín hiệu (`CHART_WITH_ENTRY_WAIT_SEC`). Mỗi vòng giữ chỗ
    lại là gia hạn, nên Worker không gửi thay trong lúc chờ. Ảnh xong là gửi ngay (không chờ nhịp 2 giây).
  - Ảnh bị bỏ (nến không đúng giờ Entry, xem `docs/CHART.md`): gửi chữ ngay, không có ảnh.
  - Quá 15 giây chưa có ảnh: gửi chữ; ảnh (nếu có) đi riêng khi xong như chế độ gửi riêng.
  - Telegram/Zalo từ chối tin ảnh: gửi chữ ngay (tin Entry không bao giờ mất); ảnh thử đi riêng.
  - Chú thích quá dài (Telegram 1024 ký tự sau khi bỏ thẻ HTML, Zalo 2000): gửi chữ, ảnh đi riêng.
  - Tin 30%/TP/SL trả lời tin ảnh (bản đồ message_id như tin chữ).
  - Zalo: chú thích ảnh là chữ thường (Zalo Bot API không ghi định dạng cho chú thích ảnh), đỡ 1 tin hạn mức mỗi lệnh.
  - VPS sập lúc đang chờ: hợp đồng giữ chỗ hết sau 60 giây thì Worker gửi chữ thay (Worker không dựng ảnh). VPS sống lại thì gửi ảnh riêng.

## Tự thả emoji

Sau khi gửi tin tín hiệu vào nhóm Telegram, bot thả **một** emoji ngẫu nhiên trong danh sách của nhóm vào tin đó (`setMessageReaction`).

- Bên nào gửi tin thì bên đó thả (VPS sau 1,5 đến 5 giây; Worker ngay sau khi gửi thay), nên không thả trùng.
- Bot thường chỉ thả được 1 reaction mỗi tin, và chỉ dùng được các emoji trong `TG_REACTION_EMOJIS` (danh sách của Bot API). Emoji khác bị từ chối
  lúc lưu.
- Không thả vào tin chạm SL. Thả lỗi (nhóm tắt reaction, thiếu quyền, tin đã xóa) chỉ ghi log, tin vẫn tính là đã gửi.
- Nút **Kiểm tra** của nhóm (khi đang bật) báo nếu nhóm tắt các emoji đã chọn (`getChat.available_reactions`). Chỉ đọc, không gửi gì.
- **Zalo**: Zalo Bot API (getMe, getUpdates, sendMessage, sendPhoto, sendSticker, sendVoice, sendChatAction, webhook) không có hàm reaction,
  nên nhóm Zalo không bật được; giao diện ghi rõ.
