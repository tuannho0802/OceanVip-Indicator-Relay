-- Bot + nhóm Telegram theo từng VPS (xem docs/TELEGRAM.md). Chỉ tạo bảng mới (IF NOT EXISTS) nên chạy lại nhiều lần vẫn an toàn.
-- Quy tắc 1 bot nhiều nhóm, 1 nhóm 1 bot: mỗi chat chỉ có một cột `bot`, và chat_id là duy nhất trong một VPS (trên các dòng chưa xóa).
-- deleted = 1: tombstone (giữ 30 ngày để VPS biết mà xóa theo khi đồng bộ).
CREATE TABLE IF NOT EXISTS tg_bots (
  server TEXT NOT NULL,                      -- servers.id
  id TEXT NOT NULL,                          -- b_xxxxxxxxxxxx (không đổi suốt đời bản ghi)
  name TEXT NOT NULL,                        -- tên hiển thị
  token_enc TEXT NOT NULL,                   -- token mã hóa AES-GCM (khóa suy ra từ SYNC_KEY), không bao giờ trả cho trình duyệt
  token_hint TEXT NOT NULL,                  -- dạng rút gọn để hiển thị: 123456789:…Ab3x
  username TEXT,                             -- @username của bot (lấy khi bấm Kiểm tra)
  bot_user_id INTEGER,                       -- ID Telegram của bot (phần trước dấu hai chấm của token)
  updated INTEGER NOT NULL,                  -- giây Unix lần sửa gần nhất (dùng khi gộp với bản trên VPS)
  deleted INTEGER NOT NULL DEFAULT 0,
  check_at INTEGER NOT NULL DEFAULT 0,       -- lần bấm Kiểm tra gần nhất
  check_json TEXT,                           -- kết quả Kiểm tra (JSON)
  PRIMARY KEY (server, id)
);
CREATE TABLE IF NOT EXISTS tg_chats (
  server TEXT NOT NULL,                      -- servers.id
  id TEXT NOT NULL,                          -- c_xxxxxxxxxxxx (không đổi suốt đời bản ghi; ánh xạ tin nhắn khóa theo ID này)
  name TEXT NOT NULL,                        -- tên hiển thị
  chat_id TEXT NOT NULL,                     -- -100…, -…, số dương (chat riêng) hoặc @username
  bot TEXT,                                  -- tg_bots.id: đúng MỘT bot (NULL = chưa gán)
  reply_prev INTEGER NOT NULL DEFAULT 1,     -- 1 = trả lời vào tin tín hiệu trước đó
  enabled INTEGER NOT NULL DEFAULT 1,        -- 1 = đẩy tín hiệu vào chat này
  updated INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  chat_type TEXT,                            -- private / group / supergroup / channel (lấy khi Kiểm tra)
  title TEXT,
  check_at INTEGER NOT NULL DEFAULT 0,
  check_json TEXT,
  PRIMARY KEY (server, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS tg_chats_chat ON tg_chats (server, chat_id) WHERE deleted = 0;
CREATE TABLE IF NOT EXISTS tg_state (
  server TEXT PRIMARY KEY,                   -- servers.id
  rev INTEGER NOT NULL DEFAULT 0,            -- tăng 1 mỗi lần cấu hình Telegram của VPS đổi
  fetched_rev INTEGER NOT NULL DEFAULT 0,    -- rev mà VPS đã tải về (rev > fetched_rev = VPS chưa nhận bản mới)
  changed INTEGER NOT NULL DEFAULT 0
);
