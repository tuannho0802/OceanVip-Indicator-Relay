-- Mẫu tin Telegram riêng cho từng nhóm theo loại thông báo + "cần tin Entry làm mốc" (docs/TELEGRAM-TEMPLATES.md).
-- tg_chats.tpl_json: JSON {entry, protect, tp1, tp2, tp3, sl} (chỉ các loại đã sửa); '{}' = định dạng mặc định; NULL = chưa từng đặt (bản cũ).
-- tg_chats.need_entry: 1 = tin cập nhật (30%, TP, SL) chỉ gửi khi nhóm đã có tin Entry của cùng lệnh làm mốc (mặc định).
-- tg_state.fmt_json: từ khóa nhận diện loại thông báo + múi giờ của cả VPS; NULL = mặc định.
-- tg_deliveries.anchor: công tắc need_entry của nhóm lúc nhận alert (1 = tin cập nhật cần mốc Entry); dòng cũ = 0 (giữ cách cũ).
-- ALTER TABLE nên chỉ chạy đúng một lần (wrangler d1 migrations apply theo dõi tệp đã áp).
ALTER TABLE tg_chats ADD COLUMN tpl_json TEXT;
ALTER TABLE tg_chats ADD COLUMN need_entry INTEGER NOT NULL DEFAULT 1;
ALTER TABLE tg_state ADD COLUMN fmt_json TEXT;
ALTER TABLE tg_deliveries ADD COLUMN anchor INTEGER NOT NULL DEFAULT 0;
