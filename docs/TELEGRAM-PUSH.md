# Đẩy tín hiệu sang Telegram (hai đường, không trùng, không sót)

Tín hiệu vẫn giao cho EA (MT4/MT5) như cũ; **song song** với đó, mỗi tín hiệu vào lệnh / cập nhật được gửi vào các nhóm Telegram đã gán bot
(phần quản lý bot và nhóm: `contracts/telegram-model.md`, nút Kiểm tra). Alert khuôn lạ (`unknown`) và alert trùng không đi Telegram.

```
TradingView ─► Worker (D1: tg_deliveries, tg_messages = nguồn sự thật)
                 │  đẩy về VPS như cũ                       ▲ giữ chỗ / báo kết quả
                 ▼                                           │
               VPS (bản cài) ── đường CHÍNH ──► Telegram ◄── đường DỰ PHÒNG ── Worker (sau 12 giây / Cron mỗi phút)
```

## Luật chung
1. Mỗi cặp **(tín hiệu Worker, chat Telegram)** là một lượt giao trong `tg_deliveries` ở D1, tạo ngay sau khi Worker lưu alert, song song với việc đẩy về VPS (trong `waitUntil`, để Telegram không làm chậm đường tới EA). VPS nhanh có thể xin giữ chỗ trước khi lượt kịp ghi: khi đó `/api/tgpush/claim` tự lập lượt cho tín hiệu đó (tín hiệu trẻ hơn 60 giây, `TG_PLAN_ON_CLAIM_SEC`) rồi cấp chỗ như thường, không trả `unknown`. Lượt lập trong `waitUntil` mà lỗi (D1 chập chờn, bị cắt) và VPS cũng không xin giữ chỗ thì Cron mỗi phút (`planMissed`) lập lượt cho tín hiệu còn trẻ hơn 60 giây chưa có lượt nào; quá 60 giây thì không lập, vì VPS có thể đã nhận `unknown` và tự gửi.
   Hai VPS cùng cấu hình một nhóm vẫn chỉ một lượt. Alert TradingView gửi lại (cùng khóa chống trùng trong 300 giây) không tạo lượt mới.
2. **Muốn gửi phải giữ chỗ.** VPS gọi `POST /api/tgpush/claim`; Worker cấp hợp đồng 60 giây (`holder`, `lease_until`) cho đúng một bên bằng một câu
   `UPDATE … WHERE holder IS NULL OR lease_until < now … RETURNING` (D1 có một bản chính nên câu này nguyên tử). Bên còn lại nhận `held`.
3. **VPS là đường chính.** Worker chỉ tự gửi khi lượt giao đã chờ **12 giây** mà chưa ai giữ chỗ (ngay trong `waitUntil` của webhook), hoặc Cron
   mỗi phút thấy lượt đã chờ **30 giây** mà chưa ai giữ chỗ / hợp đồng của VPS đã hết hạn.
4. Gửi xong: VPS ghi SQLite **trước** rồi báo `POST /api/tgpush/done` (báo lại tới khi Worker nhận). Worker gửi thì tự ghi D1.
5. VPS không gọi được Worker để giữ chỗ thì **không tự gửi** tín hiệu đến từ Worker (Worker có thể đang gửi thay). Worker gửi sau thời gian ân hạn.
   Tín hiệu đến thẳng VPS (webhook trực tiếp, không có Worker) thì VPS gửi một mình.
6. Telegram trả lỗi: `429` → chờ đúng `retry_after` (lượt giao giữ `next_at`, không bên nào gửi trước mốc đó); `5xx` → thử lại sau 5 giây;
   `migrate_to_chat_id` → gửi lại ngay vào chat mới, báo phần quản lý đổi `chat_id`, chuyển cả bản đồ trả lời sang chat mới;
   Worker ghi bí danh `kv['tgmove:<chat cũ>']` để VPS giữ chỗ/báo kết quả bằng khóa chat cũ cho các tín hiệu đang chờ vẫn khớp (không gửi trùng);
   lỗi vĩnh viễn (bot bị đuổi, chat không tồn tại, thiếu quyền, token sai) → `failed`, báo bên kia để cũng không gửi.
   Hết giờ / rớt mạng giữa chừng (không biết Telegram đã nhận chưa) → thử lại theo nhịp 2, 5, 10, 20, 40, 60, 120, 300 giây.
7. Quá 6 giờ vẫn chưa gửi được thì bỏ (`expired`). Gửi trễ hơn 2 phút thì tin có dòng “⏱ Gửi trễ N phút”.
8. Trong một nhóm, tin đi đúng thứ tự tín hiệu: tin mới chờ tin cũ hơn còn đang chờ gửi, tối đa 90 giây.

## Trả lời tin cũ (bật/tắt theo nhóm: `reply_prev`)
- Mỗi tin **vào lệnh** đã gửi được ghi `message_id` vào `tg_messages` (Worker) và `tg_messages` (VPS), khóa theo chat + `SYMBOL|TF|hướng|Entry`.
- Tin **cập nhật** (`SL HIT`, `TP1 HIT`…) tìm tin vào lệnh gần nhất trước nó, cùng chat và cùng khóa (thiếu Entry thì theo `SYMBOL|TF|hướng`),
  rồi gửi kèm `reply_parameters: {message_id, allow_sending_without_reply: true}`. Tin gốc đã bị xóa thì tin cập nhật vẫn đi (không mất tin).
- Ví dụ: Buy XAUUSD (tin 100), Sell XAUUSD (tin 101), Buy chạm SL → tin SL HIT trả lời **tin 100**, không phải tin Sell.
- Hai đường dùng chung một bản đồ: VPS giữ chỗ thì Worker trả kèm `reply_to` (kể cả khi tin gốc do Worker gửi lúc VPS sập); Worker gửi thì đọc
  `tg_messages` mà VPS đã báo lên qua `done`.

## Tin Entry làm mốc và mẫu tin riêng (từ bản thêm mẫu tin)
- Công tắc theo nhóm **"Cần tin Entry làm mốc"** (mặc định bật): tin cập nhật (30%, TP, SL) chỉ gửi khi nhóm đã có tin Entry của cùng lệnh;
  Entry còn đang chờ gửi thì tin cập nhật đợi; không có Entry thì bỏ (`skipped`, `no_entry`). Chi tiết: [TELEGRAM-TEMPLATES.md](TELEGRAM-TEMPLATES.md) mục 4.
- Nội dung tin theo mẫu riêng của nhóm cho từng loại thông báo (Entry, 30%, TP1, TP2, TP3, Stop Loss), nhận diện bằng từ khóa:
  [TELEGRAM-TEMPLATES.md](TELEGRAM-TEMPLATES.md). Nhóm không có mẫu gửi định dạng như trên.

## Các tình huống lỗi và kết quả
| Tình huống | Kết quả |
|---|---|
| VPS sống, tunnel tốt | VPS gửi trong 1–2 giây; Worker không gửi |
| VPS sập / tunnel chết lúc alert tới | Worker gửi sau ~12 giây (Cron lo nếu hết ngân sách waitUntil); VPS sống lại kéo bù thì chỉ ghi `message_id`, không gửi lại |
| VPS chỉ kéo bù (không có tunnel), kéo chậm hơn 12 giây | Worker gửi thay (đúng, không trùng); VPS thấy `sent` |
| VPS giữ chỗ rồi chết trước khi gửi | Worker gửi sau khi hợp đồng 60 giây hết hạn |
| VPS gửi xong, chết **trước khi báo** và không báo được trong 60 giây | **Có thể trùng 1 tin** (Worker gửi lại). Cửa sổ chỉ là khoảnh khắc giữa lúc Telegram trả lời và lúc VPS ghi xong; VPS ghi SQLite trước nên sống lại vẫn báo, Worker ghi nhận `duplicate` |
| Gọi Telegram hết giờ (không rõ đã nhận chưa) | Thử lại: **chấp nhận rủi ro trùng thay vì mất tin**. Bot API không cho bot đọc lịch sử nhóm nên không kiểm tra được |
| VPS không gọi được Worker | VPS không gửi tín hiệu từ Worker; Worker gửi sau 12–30 giây |
| Worker không gọi được Telegram, VPS cũng sập | Tin chờ, thử lại tới 6 giờ |
| Cloudflare sập | Chỉ còn webhook trực tiếp vào VPS (nếu bật): VPS gửi một mình |
| Nhóm chỉ cấu hình ở VPS (chưa đồng bộ lên Worker) | VPS gửi một mình (Worker trả `unknown`), rồi báo lên để Worker có bản đồ trả lời; không có dự phòng cho nhóm đó |
| Nhóm vừa bị tắt ở VPS nhưng Worker còn | VPS nhả chỗ (`release`), Worker quyết theo cấu hình của nó |
| TradingView gửi lại cùng alert | Server và Worker cùng chống trùng 300 giây (`OCEAN_DEDUPE_SEC` khác 300 thì có thể lệch) |
| Hai indicator bắn trùng giá (0.2.3) | Tín hiệu đến sau: lượt giao `skipped` / `dup_signal` ở cả hai đường, bên nào hủy cũng báo bên kia ([SIGNAL-DEDUP.md](SIGNAL-DEDUP.md)) |

## Hạn mức
- Worker Free: tối đa 50 subrequest ra ngoài mỗi lần chạy (Cloudflare giữ nguyên mức này ở bản đổi 11/02/2026; gói Paid nay mặc định 10.000).
  Cron gửi tối đa 15 tin Telegram mỗi phút, webhook tự gửi tối đa 10 chat cho một alert; D1 tính vào hạn mức dịch vụ Cloudflare (1.000).
- Mỗi tín hiệu từ Worker tốn VPS thêm 2 request Worker (claim + done), chỉ khi có nhóm Telegram.
- Telegram: khoảng 1 tin/giây mỗi chat và 20 tin/phút mỗi nhóm; vượt thì 429 + `retry_after`, đã xử lý như trên. Không dùng `allow_paid_broadcast`.
- Chỉ dùng D1 (nhất quán mạnh khi không bật đọc bản sao). KV nhất quán dần nên không dùng để giữ chỗ.

## API (Worker, xác thực như `/api/pull`)
- `POST /api/tgpush/claim` `{items:[{wid, chat}]}` → `{now, results:[{wid, chat, grant:true, lease_until, reply_to} | {wid, chat, grant:false, state:'sent'|'failed'|'skipped'|'held'|'wait'|'unknown', reason?:'no_entry', message_id?, retry_at?}]}`
- `POST /api/tgpush/done` `{items:[{wid, chat, ok:true, message_id, moved_to?} | {wid, chat, ok:false, error}]}` (`error:'release'` = nhả chỗ, `error:'no_entry'` = bỏ vì nhóm chưa có tin Entry làm mốc, `error:'dup_signal'` = VPS hủy tín hiệu vì trùng giá, [SIGNAL-DEDUP.md](SIGNAL-DEDUP.md)) → `{ok, saved, duplicate?}`
- Chỉ VPS là đích của tín hiệu (`deliveries`) mới giữ chỗ / báo được cho tín hiệu đó.

## Dữ liệu
- Worker D1 `worker/migrations/0008_telegram_push.sql`: `tg_deliveries`, `tg_messages`. Dọn hằng ngày (cùng Cron dọn tín hiệu): lượt giao 7 ngày, bản đồ trả lời 30 ngày.
- VPS SQLite (tạo bằng `CREATE TABLE IF NOT EXISTS` khi chạy, không đổi mảng MIGRATIONS): `tg_outbox`, `tg_messages`. Dọn mỗi giờ cùng mốc.
- Không lưu token trong các bảng này; token lấy từ phần quản lý lúc gửi và không bao giờ vào log hay thông báo lỗi.

## Mã
`src/shared/telegram-push.ts` (nội dung tin, thoát HTML, khóa vị thế, gọi sendMessage, phân loại lỗi) · `src/server/telegram-push.ts` (đường chính) ·
`worker/src/telegram-push.ts` (giữ chỗ, dự phòng, Cron) · `*/telegram-routes.ts` (cầu nối duy nhất tới phần quản lý bot/nhóm) · `test/telegram-push.test.ts`.
