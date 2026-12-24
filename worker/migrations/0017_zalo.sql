-- Bot + nhóm Zalo theo từng VPS (bản 0.1.7, docs/ZALO.md). Chỉ tạo bảng mới (IF NOT EXISTS) nên chạy lại nhiều lần vẫn an toàn.
-- Đi cùng bản đồng bộ Telegram (TgDoc.zl): rev dùng chung tg_state. Tín hiệu Zalo dùng chung tg_deliveries / tg_messages với khóa chat = 'zl:<chat_id>'.
-- Quy tắc như Telegram: 1 bot nhiều nhóm, 1 nhóm 1 bot (chat_id duy nhất trong một VPS trên các dòng chưa xóa). deleted = 1: tombstone 30 ngày.
CREATE TABLE IF NOT EXISTS zl_bots (
  server TEXT NOT NULL,                      -- servers.id
  id TEXT NOT NULL,                          -- zb_xxxxxxxxxxxx
  name TEXT NOT NULL,
  token_enc TEXT NOT NULL,                   -- token mã hóa AES-GCM (khóa suy ra từ SYNC_KEY), không bao giờ trả cho trình duyệt
  token_hint TEXT NOT NULL,                  -- 1234567890:…ab3x
  updated INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  account_name TEXT,                         -- tên bot Zalo (getMe, khi bấm Kiểm tra)
  can_join_groups INTEGER,                   -- 1/0 theo getMe; NULL = chưa biết
  check_at INTEGER NOT NULL DEFAULT 0,
  check_json TEXT,
  PRIMARY KEY (server, id)
);
CREATE TABLE IF NOT EXISTS zl_groups (
  server TEXT NOT NULL,
  id TEXT NOT NULL,                          -- zg_xxxxxxxxxxxx (ánh xạ lượt giao khóa theo chat_id, mã này để tra cấu hình)
  name TEXT NOT NULL,
  chat_id TEXT NOT NULL,                     -- ID nhóm của Zalo Bot API
  bot TEXT,                                  -- zl_bots.id (NULL = chưa gán)
  enabled INTEGER NOT NULL DEFAULT 1,
  quote_prev INTEGER NOT NULL DEFAULT 1,     -- 1 = tin cập nhật mở đầu bằng dòng trích tin Entry (Zalo không có reply)
  card INTEGER NOT NULL DEFAULT 1,           -- 1 = nhận ảnh tổng kết lợi nhuận
  need_entry INTEGER NOT NULL DEFAULT 1,     -- 1 = tin cập nhật chỉ gửi khi nhóm đã có tin Entry làm mốc
  tpl_json TEXT,                             -- mẫu tin riêng (JSON); NULL = chưa từng đặt
  syms_json TEXT,                            -- symbol nhóm nhận (JSON mảng, '[]' = mọi symbol); NULL = mặc định chỉ XAUUSD
  follow_url TEXT,                           -- link theo dõi ở dải cuối ảnh tổng kết ('' = không vẽ dải); NULL = mặc định như Telegram
  updated INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  check_at INTEGER NOT NULL DEFAULT 0,
  check_json TEXT,
  last_seen INTEGER,                         -- lần cuối thấy nhóm (Lấy ID nhóm / Gửi thử thành công)
  PRIMARY KEY (server, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS zl_groups_chat ON zl_groups (server, chat_id) WHERE deleted = 0;
-- Các chat bot đã thấy qua nút "Lấy ID nhóm" (getUpdates), để nút Kiểm tra nhóm biết ID có thật. Không đồng bộ với VPS.
CREATE TABLE IF NOT EXISTS zl_seen (
  server TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  bot TEXT NOT NULL,
  chat_type TEXT,
  from_name TEXT,
  text TEXT,
  at INTEGER NOT NULL,
  PRIMARY KEY (server, chat_id)
);
