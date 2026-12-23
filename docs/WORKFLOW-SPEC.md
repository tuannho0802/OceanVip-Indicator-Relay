# Đặc tả luồng tín hiệu (các bất biến hệ thống phải giữ)

Tài liệu này gom các quy tắc mà mã đang dựa vào nhưng trước đây nằm rải rác trong chú thích. Mỗi quy tắc có test giữ nó;
đổi quy tắc thì sửa cả tài liệu này lẫn test tương ứng (cột "Test").

## 1. Các mốc thời gian

| Hằng số | Giá trị | Ở đâu | Ý nghĩa |
|---|---|---|---|
| `SKEW_SEC` | 300 s | `src/shared/hmac.ts` | Lệch giờ tối đa Worker ⇄ VPS cho các lệnh ký HMAC (`/api/ingest`, `/api/ping`, `/api/switch`, `/api/params`). Quá ngưỡng → `401 bad_time` (lỗi vĩnh viễn, Worker không thử lại). |
| `OCEAN_MAX_AGE_SEC` | 120 s | Server | Tín hiệu cũ hơn chừng này không giao cho EA nữa (trừ bù lệnh). |
| `OCEAN_DEDUPE_SEC` | 300 s | Server | Cửa sổ chống trùng theo khóa `symbol/tf/side/entry`. |
| `TG_DEDUPE_SEC` | 300 s | Worker | Chống trùng lượt giao Telegram (khớp `OCEAN_DEDUPE_SEC`). |
| `PUSH_RETRY_MS` / `PUSH_BUDGET_MS` | 0,1,2,4,6,8 s / 26 s | Worker | Đẩy về VPS ngay trong `waitUntil`. |
| `FLUSH_MIN_AGE_SEC`..`FLUSH_WINDOW_SEC` | 20..170 s | Worker cron | Cron mỗi phút đẩy lại tín hiệu chưa giao trong khoảng tuổi này. |
| `PULL_WINDOW_SEC` = `PENDING_GRACE_SEC` | 3600 s | Worker | VPS chỉ kéo bù được tín hiệu trong 1 giờ; Worker không xóa tín hiệu chưa giao trẻ hơn 1 giờ. |
| `MAX_MAKEUP_SEC` | 1800 s | `src/shared/makeup.ts` | Cửa sổ bù lệnh tối đa của EA (mặc định 300 s). |
| `protectSec` | max(maxAge, 1800) + 60 s | `src/server/retention.ts` | Tín hiệu trẻ hơn chừng này không bao giờ bị Server xóa (kể cả "Xóa tất cả đã xong"). |
| `TG_FAST_GRACE_SEC` / `TG_CRON_GRACE_SEC` | 12 s / 30 s | Worker | Worker chỉ tự gửi Telegram khi VPS chưa giữ chỗ sau chừng này. |
| `TG_LEASE_SEC` | 60 s | Worker | Hợp đồng giữ chỗ gửi Telegram. |

## 2. Giao nhận Worker → Server: đúng một lần

1. Worker lưu D1 rồi mới trả 200 cho TradingView; mỗi VPS đích một dòng `deliveries (sid, server, pushed=0)`.
2. Ba đường cùng có thể chuyển một tín hiệu: đẩy ngay, cron đẩy lại, VPS kéo bù. Server khử trùng theo `wid` (chỉ mục duy nhất), nên
   chạy chồng nhau vẫn chỉ một dòng. Test: `worker.test.ts` "push và kéo bù cùng chuyển một tín hiệu".
3. **Chống trùng theo khóa nội dung tính quanh giờ Worker nhận tín hiệu** (`received_at = giờ VPS − tuổi do Worker tính`), không quanh giờ
   VPS xử lý. VPS sập lâu hơn `OCEAN_DEDUPE_SEC` mà TradingView bắn hai lần thì lúc kéo bù vẫn chỉ thành một dòng (trước bản sửa: thành
   hai dòng và nhóm Telegram nhận thêm một tin trùng). Test: `audit-workflow.test.ts` "Lỗi 1".
4. Server trả 2xx cho cả tín hiệu trùng (`duplicate: true`) để Worker đánh dấu `pushed=1` và thôi đẩy.
5. `/api/ack` chỉ đánh dấu các dòng `deliveries` của chính VPS gọi; id rác hoặc không thuộc VPS đó bị bỏ qua.

6. **Symbol luôn là symbol trần.** Alert ghi `OANDA:XAUUSD` / `FX:EURUSD` (TradingView `{{exchange}}:{{ticker}}`) được đọc thành `XAUUSD` /
   `EURUSD` ngay ở bộ đọc dùng chung (`src/shared/parse.ts`), nên giao cho EA, ánh xạ symbol, lọc symbol theo tài khoản, chống trùng và
   Telegram đều dùng symbol trần. Test: `audit-workflow.test.ts` "Lỗi 5".

## 3. Đồng hồ lệch

- Tuổi tín hiệu luôn do Worker tính (`age`), nên EA thấy tuổi đúng dù đồng hồ VPS lệch.
- Lệch quá `SKEW_SEC`: đường đẩy hỏng (`bad_time`, Worker ghi chẩn đoán `push:<id>` và gợi ý VPS kéo dày 30 s), đường kéo bù
  (không ký theo giờ) vẫn chạy nên tín hiệu không mất. Test: `audit-workflow.test.ts` "Đồng hồ lệch".

## 4. Server → Gateway → EA

- Server giao tín hiệu `id > cursor` của terminal, còn hạn, chưa có bản ghi giao nhận. Terminal mới có `cursor = MAX(id)` nên không nhận tín hiệu cũ.
- Gateway giữ ack chưa gửi được trong bộ nhớ và **gộp** (không ghi đè) khi EA ping chồng nhau; chỉ bỏ những ack vừa gửi thành công.
  Ghi đè trước đây làm mất ack `opened:3` → Server tưởng chưa giao. Test: `audit-workflow.test.ts` "Lỗi 3".
- Giới hạn đã biết: Gateway khởi động lại thì mất ack đang chờ trong bộ nhớ; EA chống mở lệnh hai lần bằng Global Variable nên chỉ ảnh hưởng
  kết quả hiển thị (`received` thay vì `opened:3`).

## 5. Dọn dữ liệu

- Server: tự dọn theo `retentionDays`, nút "Xóa cũ hơn N ngày"/"Xóa tất cả đã xong". Không bao giờ xóa tín hiệu trẻ hơn `protectSec`
  (EA còn nhận hoặc còn bù lệnh). Test: `audit-workflow.test.ts` "Lỗi 2", `retention.test.ts`.
- Worker: cron 20:00 UTC dọn theo số ngày Admin chọn; không xóa tín hiệu chưa giao trẻ hơn 1 giờ. Lượt giao Telegram dọn sau 7 ngày
  (đang chờ: 14 ngày), bản đồ trả lời sau 30 ngày.

## 6. Telegram hai đường

- Worker là nơi quyết định duy nhất ai gửi (giữ chỗ trên D1). VPS giữ chỗ trước khi gửi; Worker chỉ gửi khi quá thời gian ân hạn mà không ai giữ.
- Nhóm lên siêu nhóm: bên nào gặp `migrate_to_chat_id` cũng chuyển mọi lượt giao + bản đồ trả lời sang chat mới, và Worker ghi bí danh
  `kv['tgmove:<chat cũ>'] = <chat mới>`. VPS vẫn giữ chỗ/báo kết quả bằng khóa chat CŨ cho các tín hiệu đang chờ; Worker tra theo bí danh nên
  không trả `unknown` (trước bản sửa: VPS gửi một mình, Worker cũng gửi = tin trùng). Test: `audit-workflow.test.ts` "Lỗi 4".
- `unknown` = Worker không có lượt giao cho chat này (nhóm chỉ có ở VPS): VPS tự gửi một mình rồi báo kết quả để Worker có bản đồ trả lời.

## 7. Schema

- Server (SQLite, `PRAGMA user_version`): mỗi migration chạy trong một giao dịch; hỏng thì quay lui và giữ nguyên số phiên bản để lần sau
  chạy lại. Nâng từ MỌI phiên bản cũ phải ra đúng cấu trúc của bản cài mới và giữ dữ liệu. Thêm migration: chỉ nối vào cuối mảng
  `MIGRATIONS`, không sửa migration cũ. Test: `audit-workflow.test.ts` "Nâng cấp SQLite", `security.test.ts`.
- Worker (D1): chỉ dùng `wrangler d1 migrations apply` (setup.mjs và deploy.yml), không nạp `schema.sql` lên D1 thật. `schema.sql` phải luôn
  bằng kết quả áp lần lượt mọi migration. Migration có `ALTER TABLE` chỉ chạy đúng một lần. Số migration vòng 2 đã chia trước
  (0009..0014). Test: `worker-schema.test.ts`, `worker-users.test.ts`.
