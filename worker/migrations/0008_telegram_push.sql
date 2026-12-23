-- Đẩy tín hiệu sang Telegram hai đường (VPS chính, Worker dự phòng) + trả lời tin cũ. Chỉ tạo bảng mới, chạy lại an toàn.
-- Bảng bot/nhóm thuộc migration 0006_telegram.sql (phần quản lý); file này không đụng tới chúng.
--
-- tg_deliveries: mỗi (tín hiệu, chat Telegram) một lượt giao. Bên muốn gửi (VPS hoặc Worker) phải giữ chỗ (holder + lease_until) trước,
-- nên tại một thời điểm chỉ một bên gửi; gửi xong ghi message_id. Đây là nguồn sự thật chung của cả hai đường.
CREATE TABLE IF NOT EXISTS tg_deliveries (
  sid INTEGER NOT NULL,                      -- signals.id (= wid ở VPS)
  chat TEXT NOT NULL,                        -- chat_id của Telegram (dạng chuỗi; đổi theo khi nhóm lên siêu nhóm)
  grp TEXT NOT NULL,                         -- '<servers.id>:<mã chat của phần quản lý>' để tra token + công tắc trả lời lúc gửi
  dkey TEXT,                                 -- khóa chống trùng (giống Server) để alert gửi lại không thành hai tin
  kind TEXT NOT NULL,                        -- 'entry' | 'update'
  pkey TEXT,                                 -- 'SYMBOL|TF|side|entry' (nối tin cập nhật với tin vào lệnh)
  pbase TEXT,                                -- 'SYMBOL|TF|side' (khi tin cập nhật thiếu Entry)
  state TEXT NOT NULL DEFAULT 'pending',     -- pending | sent | failed | skipped
  holder TEXT,                               -- bên đang giữ chỗ: 'vps:<servers.id>' hoặc 'worker:<ngẫu nhiên>'; NULL = trống
  lease_until INTEGER NOT NULL DEFAULT 0,    -- giây Unix hết hạn giữ chỗ
  tries INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,        -- chưa được thử lại trước mốc này (Telegram 429 retry_after, chờ lùi dần)
  message_id INTEGER,                        -- message_id Telegram khi đã gửi
  sent_by TEXT,                              -- 'worker' | 'vps:<servers.id>'
  error TEXT,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (sid, chat)
);
CREATE INDEX IF NOT EXISTS tg_deliveries_due ON tg_deliveries (state, created);
CREATE INDEX IF NOT EXISTS tg_deliveries_chat ON tg_deliveries (chat, state, sid);
CREATE INDEX IF NOT EXISTS tg_deliveries_dkey ON tg_deliveries (chat, dkey, created);
-- tg_messages: message_id của tin VÀO LỆNH đã gửi ở mỗi chat (bên nào gửi cũng ghi về đây) để tin SL/TP HIT trả lời đúng tin đó.
CREATE TABLE IF NOT EXISTS tg_messages (
  chat TEXT NOT NULL,
  sid INTEGER NOT NULL,
  pkey TEXT,
  pbase TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (chat, sid)
);
CREATE INDEX IF NOT EXISTS tg_messages_pkey ON tg_messages (chat, pkey, sid);
CREATE INDEX IF NOT EXISTS tg_messages_pbase ON tg_messages (chat, pbase, sid);
