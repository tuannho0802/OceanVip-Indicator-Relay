-- 0020 (bản 0.1.8, round 7 chart-style): kiểu ảnh chart vị thế theo từng nhóm Telegram và Zalo.
-- chart_style_json: JSON các khóa khác mặc định của {labels: buy_sell|long_short, theme: dark|light, up, down, wick (#rrggbb, '' = theo thân nến),
-- tf: entry|M1|M3|M5|M15|M30|H1|H4|D1}. NULL = chưa từng đặt (mặc định: nền tối, BUY/SELL, màu nến TradingView, nến theo khung Entry).
-- Ảnh do VPS dựng; Worker chỉ lưu để sửa ở trang Worker và đồng bộ hai chiều với VPS. Xem docs/CHART.md.
ALTER TABLE tg_chats ADD COLUMN chart_style_json TEXT;
ALTER TABLE zl_groups ADD COLUMN chart_style_json TEXT;
