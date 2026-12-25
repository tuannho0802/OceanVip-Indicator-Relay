-- 0026 (bản 0.2.2, round 9 send-options, Beta): tùy chọn gửi theo từng nhóm Telegram và Zalo.
-- send_opts_json: JSON {chart_send_mode: separate|with_entry, auto_react_enabled: 0/1, auto_react_emojis: [emoji]}.
--   chart_send_mode = with_entry: ảnh chart gửi CHUNG tin Entry (một tin ảnh, chữ Entry làm chú thích; ảnh do VPS dựng).
--   auto_react_*: bot tự thả một emoji ngẫu nhiên vào tin tín hiệu vừa gửi (chỉ Telegram; Zalo Bot API không có reaction).
-- NULL = chưa từng đặt (mặc định: gửi ảnh riêng, tắt tự thả emoji). Worker lưu để sửa ở trang Worker và đồng bộ hai chiều với VPS.
ALTER TABLE tg_chats ADD COLUMN send_opts_json TEXT;
ALTER TABLE zl_groups ADD COLUMN send_opts_json TEXT;
