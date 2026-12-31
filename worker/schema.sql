-- Hàng đợi tín hiệu của Worker. Worker không đọc hiểu alert: chỉ lưu body gốc rồi chia cho từng Server.
CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created INTEGER NOT NULL,           -- giây Unix lúc Worker nhận
  raw TEXT NOT NULL,                  -- body gốc của alert TradingView
  pushed INTEGER NOT NULL DEFAULT 0,  -- (cũ, không dùng nữa: trạng thái giao nằm ở bảng deliveries)
  owner INTEGER,                      -- users.id của chủ Webhook (NULL = kênh chung)
  hook INTEGER,                       -- hooks.id
  recv_ms INTEGER                     -- ms Unix lúc Worker nhận webhook (khớp migrations/0009_fast_path_latency.sql)
);
CREATE INDEX IF NOT EXISTS signals_pending ON signals (pushed, id);
CREATE TABLE IF NOT EXISTS kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
-- Mỗi Server (một người dùng/VPS) tự đăng ký khi liên lạc lần đầu bằng khóa riêng suy ra từ mã kết nối.
CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY,                -- Server ID trong mã kết nối ('' = Server đời cũ dùng khóa gốc)
  url TEXT,                           -- địa chỉ HTTPS hiện tại của VPS (Quick Tunnel đổi mỗi lần chạy)
  seen INTEGER NOT NULL DEFAULT 0,    -- giây Unix lần cuối Server liên lạc
  owner INTEGER,                      -- users.id; NULL = VPS đời cũ/do Admin cấp bằng dòng lệnh
  name TEXT,
  locked INTEGER NOT NULL DEFAULT 0,  -- 1 = Admin khóa VPS này
  created INTEGER NOT NULL DEFAULT 0
);
-- Mỗi tín hiệu x mỗi Server nhận: tín hiệu giao cho Server nào thì Server đó mới thấy.
CREATE TABLE IF NOT EXISTS deliveries (
  sid INTEGER NOT NULL,               -- signals.id
  server TEXT NOT NULL,               -- servers.id
  pushed INTEGER NOT NULL DEFAULT 0,  -- 1 = Server đã nhận (qua push hoặc kéo bù + ack)
  at_ms INTEGER,                      -- ms Unix (giờ Worker) lúc VPS xác nhận đã nhận (khớp 0009_fast_path_latency.sql)
  via TEXT,                           -- 'push' | 'pull'
  ea_ms INTEGER,                      -- VPS báo: ms từ VPS nhận tới terminal đầu tiên nhận
  fill_ms INTEGER,                    -- VPS báo: ms từ VPS nhận tới EA đầu tiên báo vào lệnh
  PRIMARY KEY (sid, server)
);
CREATE INDEX IF NOT EXISTS deliveries_pending ON deliveries (server, pushed, sid);
-- ==== Phân quyền Admin/User (khớp migrations/0003_users.sql) ====
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,            -- chữ thường, số, . _ -  (3-32 ký tự)
  pass_hash TEXT NOT NULL,                  -- p1$<vòng lặp>$<salt>$<hash> (PBKDF2-SHA256)
  role TEXT NOT NULL DEFAULT 'user',        -- 'admin' | 'user'
  must_change INTEGER NOT NULL DEFAULT 1,   -- 1 = phải đổi mật khẩu trước khi dùng
  locked INTEGER NOT NULL DEFAULT 0,        -- 1 = Admin khóa: không đăng nhập, mọi VPS + webhook của user ngừng chạy
  max_servers INTEGER NOT NULL DEFAULT 1,   -- hạn mức VPS
  max_hooks INTEGER NOT NULL DEFAULT 1,     -- hạn mức Webhook URL
  can_add_server INTEGER NOT NULL DEFAULT 1,-- 0 = đang khóa việc thêm VPS mới
  can_add_hook INTEGER NOT NULL DEFAULT 1,  -- 0 = đang khóa việc tạo Webhook URL mới
  fails INTEGER NOT NULL DEFAULT 0,         -- số lần sai mật khẩu liên tiếp
  locked_until INTEGER NOT NULL DEFAULT 0,  -- giây Unix: tạm chặn đăng nhập do sai nhiều lần
  created INTEGER NOT NULL DEFAULT 0,
  last_login INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,              -- SHA-256 của token trong cookie (không lưu token thô)
  user_id INTEGER NOT NULL,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
CREATE TABLE IF NOT EXISTS hooks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner INTEGER NOT NULL,                   -- users.id
  name TEXT NOT NULL,
  key TEXT NOT NULL UNIQUE,                 -- khóa trong URL (?key=...)
  server TEXT,                              -- NULL = giao cho mọi VPS của owner; có giá trị = chỉ VPS đó
  locked INTEGER NOT NULL DEFAULT 0,
  last_used INTEGER NOT NULL DEFAULT 0,
  hits INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS hooks_owner ON hooks (owner);
CREATE TABLE IF NOT EXISTS revoked_servers (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS servers_owner ON servers (owner);
CREATE INDEX IF NOT EXISTS signals_owner ON signals (owner, id);

-- ==== Bật/tắt EA từ xa + cấp quyền theo tài khoản MT (khớp migrations/0004_ea_access.sql) ====
CREATE TABLE IF NOT EXISTS accounts (
  server TEXT NOT NULL,                      -- servers.id
  login TEXT NOT NULL,                       -- số tài khoản MT4/MT5 (chỉ chữ số)
  broker TEXT,                               -- tên máy chủ sàn (để nhận diện)
  seen INTEGER NOT NULL DEFAULT 0,           -- giây Unix lần VPS báo gần nhất
  enabled INTEGER NOT NULL DEFAULT 1,        -- công tắc mong muốn: 1 = nhận tín hiệu, 0 = tắt
  rev INTEGER NOT NULL DEFAULT 0,            -- tăng 1 mỗi lần đổi công tắc
  applied_rev INTEGER NOT NULL DEFAULT 0,    -- rev mà VPS đã xác nhận áp dụng (rev > applied_rev = còn chờ VPS)
  changed INTEGER NOT NULL DEFAULT 0,        -- giây Unix lần đổi công tắc gần nhất
  changed_by INTEGER,                        -- users.id người đổi
  PRIMARY KEY (server, login)
);
-- server_access: Admin cho phép một User thấy VPS này (kèm danh sách tài khoản ở account_grants).
CREATE TABLE IF NOT EXISTS server_access (
  user_id INTEGER NOT NULL,
  server TEXT NOT NULL,
  created INTEGER NOT NULL DEFAULT 0,
  granted_by INTEGER,
  PRIMARY KEY (user_id, server)
);
CREATE INDEX IF NOT EXISTS server_access_server ON server_access (server);
-- account_grants: trong VPS đó, User được thấy và bật/tắt đúng những tài khoản MT này (tài khoản còn lại User không biết có).
CREATE TABLE IF NOT EXISTS account_grants (
  user_id INTEGER NOT NULL,
  server TEXT NOT NULL,
  login TEXT NOT NULL,
  PRIMARY KEY (user_id, server, login)
);
CREATE INDEX IF NOT EXISTS account_grants_server ON account_grants (server, login);

-- ==== Tuỳ chỉnh input EA từ xa (khớp migrations/0005_ea_params.sql) ====
CREATE TABLE IF NOT EXISTS account_params (
  server TEXT NOT NULL,                      -- servers.id
  login TEXT NOT NULL,                       -- số tài khoản MT4/MT5 (chỉ chữ số)
  vals TEXT NOT NULL DEFAULT '{}',           -- JSON { khóa input: giá trị số } đã kiểm theo danh sách cho phép (src/shared/params.ts)
  rev INTEGER NOT NULL DEFAULT 0,            -- tăng 1 mỗi lần đổi bộ ghi đè
  applied_rev INTEGER NOT NULL DEFAULT 0,    -- rev mà VPS đã xác nhận đang giữ (rev > applied_rev = còn chờ VPS)
  ea_rev INTEGER NOT NULL DEFAULT 0,         -- rev mà EA đã xác nhận áp (rev > ea_rev = còn chờ EA)
  setup TEXT NOT NULL DEFAULT '{}',          -- JSON input hiện tại của EA do VPS báo (chỉ các khóa tuỳ chỉnh được)
  changed INTEGER NOT NULL DEFAULT 0,        -- giây Unix lần đổi gần nhất
  changed_by INTEGER,                        -- users.id người đổi
  symbols TEXT,                              -- lọc symbol Worker đặt (JSON, '[]' = ALL, NULL = chưa đặt) (khớp migrations/0007_symbol_filter.sql)
  vps_symbols TEXT,                          -- lọc symbol bản cài trên VPS đang đặt (VPS báo, chỉ hiển thị)
  tfs TEXT,                                  -- lọc khung Worker đặt (JSON, '[]' = ALL, NULL = chưa đặt) (khớp migrations/0027_tf_filter.sql)
  vps_tfs TEXT,                              -- lọc khung bản cài trên VPS đang đặt (VPS báo, chỉ hiển thị)
  PRIMARY KEY (server, login)
);
-- ==== Bot + nhóm Telegram theo VPS (khớp migrations/0006_telegram.sql) ====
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
  tpl_json TEXT,                             -- mẫu tin riêng của nhóm (JSON), NULL = chưa đặt (khớp migrations/0015_tg_templates.sql)
  need_entry INTEGER NOT NULL DEFAULT 1,     -- 1 = tin cập nhật chỉ gửi khi nhóm đã có tin Entry làm mốc
  syms_json TEXT,                            -- symbol gửi Telegram (JSON mảng, '[]' = mọi symbol), NULL = mặc định chỉ XAUUSD (0016_tg_symbols.sql)
  follow_url TEXT,                           -- link theo dõi ở dải cuối ảnh tổng kết ('' = không vẽ), NULL = mặc định (0016_tg_symbols.sql)
  chart INTEGER NOT NULL DEFAULT 0,          -- 1 = gửi ảnh chart vị thế kèm tin Entry (0018_chart.sql)
  skip_json TEXT,                            -- loại tin không gửi vào nhóm (JSON mảng), NULL = không bỏ gì (0019_msg_skip.sql)
  chart_style_json TEXT,                     -- kiểu ảnh chart của nhóm (JSON), NULL = mặc định (0020_chart_style.sql)
  send_opts_json TEXT,                       -- kiểu gửi ảnh chart + tự thả emoji (JSON), NULL = mặc định (0026_send_options.sql)
  PRIMARY KEY (server, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS tg_chats_chat ON tg_chats (server, chat_id) WHERE deleted = 0;
CREATE TABLE IF NOT EXISTS tg_state (
  server TEXT PRIMARY KEY,                   -- servers.id
  rev INTEGER NOT NULL DEFAULT 0,            -- tăng 1 mỗi lần cấu hình Telegram của VPS đổi
  fetched_rev INTEGER NOT NULL DEFAULT 0,    -- rev mà VPS đã tải về (rev > fetched_rev = VPS chưa nhận bản mới)
  changed INTEGER NOT NULL DEFAULT 0,
  fmt_json TEXT                              -- từ khóa nhận diện + múi giờ (JSON), NULL = mặc định (0015)
);
-- ==== Đẩy tín hiệu Telegram hai đường (khớp migrations/0008_telegram_push.sql) ====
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
  anchor INTEGER NOT NULL DEFAULT 0,         -- 1 = tin cập nhật cần mốc Entry (0015)
  PRIMARY KEY (sid, chat)
);
CREATE INDEX IF NOT EXISTS tg_deliveries_due ON tg_deliveries (state, created);
CREATE INDEX IF NOT EXISTS tg_deliveries_chat ON tg_deliveries (chat, state, sid);
CREATE INDEX IF NOT EXISTS tg_deliveries_dkey ON tg_deliveries (chat, dkey, created);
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

-- Bot + nhóm Zalo (migrations/0017_zalo.sql).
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
  chart INTEGER NOT NULL DEFAULT 0,          -- 1 = gửi ảnh chart vị thế kèm tin Entry (0018_chart.sql)
  skip_json TEXT,                            -- loại tin không gửi vào nhóm (JSON mảng), NULL = không bỏ gì (0019_msg_skip.sql)
  chart_style_json TEXT,                     -- kiểu ảnh chart của nhóm (JSON), NULL = mặc định (0020_chart_style.sql)
  send_opts_json TEXT,                       -- kiểu gửi ảnh chart + tự thả emoji (JSON), NULL = mặc định (0026_send_options.sql)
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
