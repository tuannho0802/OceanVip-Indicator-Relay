-- Lọc symbol nhận tín hiệu theo từng tài khoản MT (đi cùng bộ input EA từ xa, cùng rev, cùng đường đẩy/kéo bù).
-- symbols: bộ lọc Worker đặt, JSON ["XAUUSD","USDJPY"]; '[]' = ALL; NULL = Worker chưa đặt (VPS dùng bộ lọc của bản cài).
-- vps_symbols: bộ lọc bản cài trên VPS đang đặt cho tài khoản này (VPS báo qua /api/accounts), chỉ để hiển thị; NULL = bản cài không đặt.
-- ALTER TABLE nên chỉ chạy đúng một lần (wrangler d1 migrations apply theo dõi tệp đã áp).
ALTER TABLE account_params ADD COLUMN symbols TEXT;
ALTER TABLE account_params ADD COLUMN vps_symbols TEXT;
