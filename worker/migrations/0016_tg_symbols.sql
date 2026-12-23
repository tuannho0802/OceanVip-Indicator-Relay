-- Symbol gửi sang Telegram + link theo dõi của ảnh tổng kết, theo từng nhóm (bản 0.1.5).
-- tg_chats.syms_json: JSON mảng symbol nhóm nhận, '[]' = mọi symbol; NULL = chưa từng đặt = mặc định chỉ XAUUSD.
-- ALTER TABLE nên chỉ chạy đúng một lần (wrangler d1 migrations apply theo dõi tệp đã áp).
-- tg_chats.follow_url: link theo dõi ở dải cuối ảnh tổng kết lợi nhuận của nhóm ('' = không vẽ dải); NULL = mặc định https://t.me/oceansignalgood.
ALTER TABLE tg_chats ADD COLUMN syms_json TEXT;
ALTER TABLE tg_chats ADD COLUMN follow_url TEXT;
