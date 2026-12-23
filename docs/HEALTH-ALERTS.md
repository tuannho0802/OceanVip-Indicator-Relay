# Cảnh báo sức khỏe hệ thống qua Telegram

Bot báo vào nhóm bạn chọn khi hệ thống ngừng đánh lệnh mà không ai để ý, và báo thêm một tin khi đã hồi phục.
Dùng lại bot và nhóm đã lưu ở mục Telegram (docs/TELEGRAM.md). Mặc định **chưa chọn nhóm nào nên không gửi gì**.

## Bật ở đâu

- **Bản cài trên VPS**: trang Cài đặt → mục **4 · Telegram** → phần **Cảnh báo hệ thống** (chỉ mở được từ chính VPS).
- **Worker**: trang quản lý → tab **Telegram** → chọn VPS → phần **Cảnh báo hệ thống**.

Hai nơi dùng chung một cấu hình (đi cùng bản đồng bộ Telegram, bản sửa sau thắng). Chọn nhóm, bật/tắt từng loại, đặt ngưỡng phút, bấm **Lưu cảnh báo**,
rồi **Gửi thử** để xem nhóm nhận được tin chưa (tin thử gửi im lặng). Nên dùng **một nhóm riêng cho quản trị**, không trộn vào nhóm tín hiệu.
Một nhóm có thể vừa nhận tín hiệu vừa nhận cảnh báo; tắt "Nhận tín hiệu" ở nhóm quản trị nếu chỉ muốn nhận cảnh báo. Tối đa 10 nhóm nhận cảnh báo.

## Loại cảnh báo

| Loại | Ai phát hiện | Khi nào báo | Mặc định |
|---|---|---|---|
| VPS mất liên lạc | Worker (Cron mỗi phút) | VPS không gọi Worker **và** Worker không gọi được VPS qua tunnel (`GET {tunnel}/api/health`) quá ngưỡng | bật, 5 phút |
| Terminal mất liên lạc | VPS (mỗi 15 giây) | EA không ping quá ngưỡng (EA bị gỡ, terminal treo/tắt, Gateway ngừng) | bật, 3 phút |
| Terminal mất kết nối sàn | VPS | EA báo `conn=0` liên tục quá ngưỡng ở trên | cùng công tắc với dòng trên |
| Algo Trading tắt | VPS | EA báo `algo=0` liên tục 30 giây (chỉ khi EA đang được phép vào lệnh, `InpAllowTrading = true`) | bật |
| Gửi Telegram lỗi/ứ | Worker (có Worker) hoặc VPS (chạy một mình) | Có tin tín hiệu chờ gửi quá ngưỡng, hoặc có tin gửi lỗi trong 30 phút qua | bật, 5 phút |

- VPS sập thì không tự báo được, nên chỉ Worker báo "VPS mất liên lạc". Terminal và Algo Trading chỉ VPS biết, nên VPS báo (VPS gửi thẳng Telegram).
  Hai bên báo những việc khác nhau nên không bao giờ trùng tin.
- Worker chỉ dò tunnel khi VPS đã hơn 90 giây chưa gọi Worker (tối đa 4 VPS mỗi phút). Khi tunnel dò không được, Worker chờ ít nhất 6 phút
  (VPS sống mà tunnel hỏng thì chỉ kéo bù mỗi 300 giây) để không báo nhầm. Không có địa chỉ tunnel thì VPS kéo bù mỗi 30 giây nên dùng đúng ngưỡng đã đặt.
- Chạy lại Server trên VPS: chờ đủ một ngưỡng "Terminal mất liên lạc" để EA kịp nối lại, rồi mới báo terminal nào chưa quay lại.
- Terminal im lặng quá 1 ngày thì thôi theo dõi (coi như đã gỡ).

## Chống spam

- Mỗi lượt kiểm gộp mọi sự cố thành **một** tin. Tin "hồi phục" gửi im lặng (không rung chuông).
- Một sự cố đã báo thì không báo lại tới khi hồi phục. Báo "hồi phục" khi tốt liên tục: terminal 10 giây, kết nối sàn / Algo 30 giây, Telegram 10 phút.
- Chập chờn: một sự cố đã báo "mất" thì **15 phút** sau mới báo "mất" lần nữa; tin ghi "chập chờn: N lần trong 1 giờ". Tunnel rớt rồi lên lại
  trong 15 phút không thành một tràng tin.
- Tin không gửi được: 429 chờ đúng `retry_after`, lỗi tạm / mất mạng thử lại lùi dần (2, 5, 10… 300 giây), quá 1 giờ thì bỏ.
  Lỗi vĩnh viễn (bot bị đuổi, thiếu quyền) thì bỏ nhóm đó và hiện lỗi ở phần Cảnh báo. Nhóm lên supergroup thì tự đổi chat ID và gửi lại.

## Nội dung tin

```
OCEAN VIP · VPS Nam
🔴 Terminal TK …678 (Exness-MT5Real) mất liên lạc: không ping 4 phút (EA bị gỡ, terminal treo/tắt, hoặc Gateway ngừng).
🔴 Algo Trading đang TẮT ở terminal TK …912 (ICMarkets-Live): EA sẽ không vào lệnh. Bật lại nút Algo Trading trên terminal.
03:42 UTC · 23/12
```
Chữ đầu tin là tên thương hiệu ở ô "Tên cuối tin" của mục từ khóa Telegram (mặc định OCEAN VIP; để trống thì dùng OCEAN VIP).
Số tài khoản chỉ hiện 3 số cuối (nhóm cảnh báo có thể có người khác). Không bao giờ có token trong tin hay trong lỗi.

## Hạn mức

- Worker: chạy trong Cron mỗi phút đã có nên **không tốn thêm request**. Mỗi lượt tối đa 4 lần dò tunnel + 6 lần gọi Telegram (dưới mức 50 subrequest
  của gói Free cùng với phần đẩy lại tín hiệu và Telegram dự phòng). Đọc D1: hai câu theo chỉ mục `(state, created)` của `tg_deliveries` cho mọi VPS.
- VPS: tối đa 10 lần gọi Telegram mỗi 15 giây; thực tế chỉ khi có sự cố.

## Dữ liệu

- Cấu hình: `TgDoc.health` (`src/shared/health.ts`, `HealthCfg`). Bản cài: `meta.tg_health`. Worker: bảng `kv`, khóa `hcfg:<server>`. Không cần migration.
- Trạng thái: bản cài `meta.health_state`; Worker `kv` khóa `hstate:<server>`. Xóa VPS trên Worker thì xóa cả hai khóa.
- EA (MQL4/MQL5) thêm hai dòng vào ping: `algo=1|0`, `conn=1|0`. Gateway chuyển thành `algo`, `conn` (boolean) trong `/api/gw/ping`. EA và Gateway đời cũ
  vẫn chạy bình thường, chỉ không có cảnh báo Algo Trading / kết nối sàn.

## API

| Đường | Ý nghĩa |
|---|---|
| Bản cài `GET /api/tg/health` | `{health, missing, status: {active, queued, errors}}` |
| Bản cài `PATCH /api/tg/health` | `{chats?, vps?, vps_min?, term?, term_min?, algo?, tg?, tg_min?}` (chỉ từ chính VPS, header `x-ocean-setup: 1`) |
| Bản cài `POST /api/tg/health/test` | Gửi một tin thử tới các nhóm đã chọn |
| Worker `GET/PATCH /api/tg/:server/health`, `POST /api/tg/:server/health/test` | Như trên (Admin hoặc chủ VPS). `GET /api/tg/:server` trả thêm `health` |

## Mã

`src/shared/health.ts` (cấu hình, máy trạng thái, nội dung, gửi) · `src/server/health.ts` (theo dõi trên VPS) · `worker/src/health.ts` (Cron, API) ·
`ui/health.js` · `worker/src/ui-health.ts` · `test/health-alerts.test.ts`.
