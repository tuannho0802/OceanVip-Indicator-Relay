# Telegram: bot, nhóm và nút Kiểm tra

Lưu token bot và chat ID **một lần** (kèm tên để dễ nhận ra), rồi chọn bot cho từng nhóm. Sau đó không phải tìm lại token hay chat ID nữa.
Làm được ở cả hai nơi, hai bên tự cập nhật cho nhau:

- **Bản cài trên VPS**: trang Cài đặt (`http://127.0.0.1:8090/#setup`), mục **4 · Telegram**. Chỉ mở được từ chính VPS.
- **Worker**: trang quản lý → tab **Telegram** → chọn VPS. Admin quản lý mọi VPS, người dùng quản lý VPS của mình.

Cấu hình gắn với từng VPS. VPS đẩy tín hiệu sang Telegram là đường chính; Worker giữ cùng cấu hình để đẩy thay khi VPS mất kết nối
(phần đẩy tín hiệu và trả lời tin cũ do một thay đổi khác làm, dựa trên dữ liệu ở đây).

## Quy tắc

- Một bot dùng cho nhiều nhóm; **mỗi nhóm chỉ có một bot**. Thêm lại một chat ID đã có sẽ bị từ chối ("Mỗi nhóm chỉ gắn một bot: sửa dòng đó thay vì thêm mới").
  Quy tắc nằm ở tầng dữ liệu: mỗi nhóm chỉ có một cột `bot`, và chat ID là duy nhất trong một VPS (chỉ mục UNIQUE), cả trên VPS lẫn Worker.
- Mỗi nhóm có hai công tắc: **Nhận tín hiệu** (tắt = tạm không đẩy vào nhóm này) và **Trả lời tin cũ** (khi lệnh chạm SL/TP, bot trả lời vào đúng tin tín hiệu trước đó). Mặc định đều bật.
- Xóa bot: các nhóm đang dùng bot đó về "chưa gán bot" (không nhận tín hiệu) cho tới khi chọn bot khác.
- **Symbol gửi Telegram** (bản 0.1.5): ô này hiện ngay trên từng nhóm/kênh (bản cài: mục Telegram; Worker: tab Telegram), kèm nút **Lưu symbol** và dòng "Đang gửi: …". Mỗi nhóm chỉ nhận tín hiệu của các symbol trong ô. **Mặc định chỉ XAUUSD** (nhóm chưa đặt, kể cả nhóm có từ bản trước). Gõ thêm cách nhau bằng dấu phẩy (`XAUUSD,USDJPY,EURUSD`); **để trống = mọi symbol** (`ALL` cũng được). Hai bên đồng bộ; đường dự phòng của Worker lọc giống hệt. Lưu trong `tg_chats.syms_json` (NULL = mặc định) ở cả SQLite và D1 (`0016_tg_symbols.sql`).
- **Link theo dõi** (bản 0.1.5): ô ngay dưới ô symbol của từng nhóm, nút **Lưu link**. Là link ở dải cuối ảnh tổng kết lợi nhuận gửi vào nhóm đó. Mặc định `https://t.me/oceansignalgood`; nhận `@kenh`, `t.me/kenh`, trang web https; để trống = không vẽ dải. Lưu trong `tg_chats.follow_url` (NULL = mặc định), đồng bộ hai bên.
- **Loại tin gửi vào nhóm** (bản 0.1.7): công tắc từng loại tin (30%, TP1, TP2, TP3, SL, tin khác, ảnh định kỳ, ảnh chạm mốc) ngay trên dòng nhóm; Entry luôn gửi. Lưu `tg_chats.skip_json`, đồng bộ hai bên. Chi tiết: [MSG-SKIP.md](MSG-SKIP.md).
- **Ảnh tổng kết lợi nhuận**: xem [PROFIT-CARD.md](PROFIT-CARD.md).

## Lấy token và chat ID

1. Token: nhắn @BotFather → `/newbot` → chép token dạng `123456789:AAE…`. Dán cả chữ `bot` ở đầu cũng được, hệ thống tự bỏ.
2. Thêm bot vào nhóm. Với **kênh**: thêm bot làm **quản trị** và bật quyền **Đăng bài** (Post messages).
3. Chat ID: mở nhóm trên web.telegram.org/a, chat ID là phần sau dấu `#` trên thanh địa chỉ (supergroup và kênh có dạng `-100…`).
   Kênh/supergroup công khai có thể nhập `@tên_kênh` hoặc `https://t.me/tên_kênh`; lần Kiểm tra đầu tiên tự đổi sang chat ID dạng số (username đổi được, ID số thì không).

## Nút Kiểm tra (không gửi tin nhắn)

Chỉ đọc, dùng đúng ba method của Bot API: `getMe`, `getChat`, `getChatMember` (với ID của chính bot). Không gửi, không ghim, không sửa gì trong nhóm.

| Kiểm | Đạt khi |
|---|---|
| Token | `getMe` trả lời (401 = token sai/đã thu hồi). Nếu bot tắt *Allow Groups* ở BotFather thì có lưu ý. |
| Bot thấy chat | `getChat` trả lời. `chat not found` = sai chat ID hoặc bot chưa vào nhóm; `kicked` / `not a member` được báo riêng. |
| Bot có trong chat | `getChatMember` trả `creator`, `administrator`, `member` hoặc `restricted` còn `is_member`. `left` / `kicked` = không. |
| Đủ quyền gửi | Kênh: quản trị có `can_post_messages`. Nhóm/supergroup: quản trị luôn gửi được; thành viên gửi được khi nhóm không tắt `can_send_messages` (và bot không bị hạn chế). |
| Lưu ý | Chế độ chậm (`slow_mode_delay`) với bot không phải quản trị; nhóm bật Chủ đề (Topics). |

- Nhóm thường lên supergroup: Telegram trả `migrate_to_chat_id`; Kiểm tra tự đi theo và **tự cập nhật chat ID** (đồng bộ sang bên kia).
- Chat riêng: Telegram không cho biết người đó đã chặn bot hay chưa nếu không gửi tin; `getChat` thành công nghĩa là họ đã từng bấm Start.
- Mục "Tin nhắn riêng" của kênh (`is_direct_messages`, Bot API 9.2) không dùng để đẩy tín hiệu: báo dùng chat ID của chính kênh.
- Mạng lỗi, Telegram 5xx hoặc 429 (`retry_after`) hiện là **Chưa chắc** (thử lại sau), không phải **Chưa đạt**.
- Đã đối chiếu Bot API 10.5 (22/11/2026): `getMe` nay trả `BotFullInfo` (vẫn có `id`, `username`, `can_join_groups`), `ChatMemberAdministrator` có thêm quyền mới nhưng `can_post_messages` (kênh) và `can_send_messages` (nhóm) vẫn là hai trường quyết định việc gửi tin.

## Lưu trữ và bảo mật

- Token **không bao giờ** trả về trình duyệt sau khi lưu: giao diện chỉ thấy dạng rút gọn `123456789:…Ab3x`. Đổi token = nhập token mới (để trống = giữ).
- VPS: bảng `tg_bots`, `tg_chats` trong cùng tệp SQLite của Server (phiên bản riêng ở `meta.tg_schema`). Token lưu thô, cùng mức bảo vệ với `settings.json` (đang chứa mã kết nối).
- Worker: migration `0006_telegram.sql` (bảng `tg_bots`, `tg_chats`, `tg_state`). Token mã hóa AES-GCM, khóa suy ra từ secret `SYNC_KEY` (HKDF), gắn với (VPS, bot):
  lộ D1 không lộ token. Đổi `SYNC_KEY` thì phải nhập lại token (trang báo "không đọc được token đã lưu").
- Lỗi gọi Telegram không bao giờ chứa token (đã lọc).

## Đồng bộ VPS ⇄ Worker

| Đường | Ý nghĩa |
|---|---|
| `GET /api/telegram` (VPS gọi Worker, khóa riêng của VPS) | Tải bản của Worker (có token, qua HTTPS). |
| `PUT /api/telegram` `{base_rev, doc}` | VPS gửi bản của mình; Worker **gộp theo từng bản ghi** (bản sửa sau thắng, xóa cũng được đồng bộ nhờ tombstone 30 ngày), rev + 1, trả bản đã gộp. |
| `/api/pull` | Trả thêm `tg_rev`; VPS thấy rev mới hơn thì tải về. |
| `POST {vps}/api/tg/notify` | Worker báo "vừa đổi" (ký HMAC như `/api/switch`), VPS tải ngay; hụt thì lần kéo bù sau lo. |

Sửa trên VPS khi Worker không trả lời: vẫn lưu trên VPS, mục Telegram hiện "chưa đồng bộ được", và tự gửi lên ở lần liên lạc sau.
Hai nơi cùng thêm một chat ID: giữ bản thêm sau, bản kia bị gỡ (vẫn đúng quy tắc 1 nhóm 1 bot).

Hợp đồng dữ liệu chi tiết cho phần đẩy tín hiệu: `routes()` (bản cài) / `tgRoutes(env, server)` (Worker) trả các nhóm đang bật có bot kèm token;
`tgCall()` trong `src/shared/telegram.ts` để gọi Bot API; gặp `migrate_to_chat_id` khi gửi thì gọi `migrateChat()` / `tgMigrateChat()`.
Ánh xạ tin nhắn nên khóa theo ID bản ghi nhóm (`c_…`), không theo chat ID (chat ID có thể đổi).

## Cảnh báo hệ thống

Cùng bot và nhóm ở đây dùng để báo khi VPS/terminal mất liên lạc, Algo Trading bị tắt hoặc gửi tín hiệu sang Telegram bị lỗi: chọn nhóm nhận ở phần
**Cảnh báo hệ thống** (cả bản cài lẫn Worker). Cấu hình đi cùng bản đồng bộ (`TgDoc.health`). Chi tiết: docs/HEALTH-ALERTS.md.

## Giới hạn

- Tối đa 50 bot và 200 nhóm mỗi VPS. Kiểm tra một nhóm tốn tối đa 5 request Telegram (Worker gói Free cho 50 subrequest mỗi lần gọi).
- VPS đời cũ (không có Server ID) không có tab Telegram trên Worker; bản cài vẫn tự quản lý được.
