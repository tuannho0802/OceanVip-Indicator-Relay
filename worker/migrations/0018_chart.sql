-- 0018 (bản 0.1.7, chart-capture): ảnh chart vị thế Long/Short gửi kèm tin Entry, bật/tắt theo từng nhóm Telegram và Zalo (mặc định tắt).
-- Ảnh do VPS dựng (nến lấy từ EA qua Gateway); Worker chỉ lưu công tắc để sửa ở trang Worker và đồng bộ hai chiều với VPS.
ALTER TABLE tg_chats ADD COLUMN chart INTEGER NOT NULL DEFAULT 0;
ALTER TABLE zl_groups ADD COLUMN chart INTEGER NOT NULL DEFAULT 0;
