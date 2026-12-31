-- Lọc khung thời gian (TF) nhận tín hiệu theo từng tài khoản MT (0.2.3). Đi cùng bộ input EA từ xa, cùng rev, cùng đường đẩy/kéo bù,
-- y như lọc symbol (0007_symbol_filter.sql).
-- tfs: bộ lọc Worker đặt, JSON ["M3","M15"]; '[]' = ALL (mọi khung); NULL = Worker chưa đặt (VPS dùng bộ lọc của bản cài).
-- vps_tfs: bộ lọc bản cài trên VPS đang đặt cho tài khoản này (VPS báo qua /api/accounts), chỉ để hiển thị; NULL = bản cài không đặt.
-- ALTER TABLE nên chỉ chạy đúng một lần (wrangler d1 migrations apply theo dõi tệp đã áp).
ALTER TABLE account_params ADD COLUMN tfs TEXT;
ALTER TABLE account_params ADD COLUMN vps_tfs TEXT;
