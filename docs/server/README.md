# `src/server/` — Server (VPS)

Node 22.13+, SQLite (`node:sqlite`), không phụ thuộc thư viện ngoài. Đóng gói bằng `scripts/build.mjs` thành `dist/server.mjs`.

| Tệp | Vai trò |
|---|---|
| `main.ts` | Điểm vào: nạp cấu hình, logger, tạo app, bật `WorkerSync` và `QuickTunnel`, bật cron dọn tín hiệu (`retention.ts`), lệnh `info`. Lỗi cấu hình ghi vào log tệp rồi thoát mã 2 |
| `config.ts` | `loadConfig(env, settings)` kiểm tra mọi biến `OCEAN_*` rồi áp `settings.json` lên trên (khóa dài/ký tự, Worker URL đi cùng SYNC_KEY, URL dạng `https://host`). Ném `ConfigError` với thông báo rõ |
| `gw-wait.ts` | `GwVersion`: phiên bản "có gì mới cho EA" trong bộ nhớ (tăng khi có tín hiệu mới, công tắc, input từ xa) và hàng chờ của `/api/gw/wait` (long-poll, ≤ 25 giây, ≤ 32 yêu cầu) |
| `app.ts` | HTTP: webhook trực tiếp, `/api/ingest`, `/api/gw/ping`, `/api/gw/wait`, `/api/gw/config`, `/api/state|info|health`, `POST /api/signals/purge` (nút xóa log, chỉ từ chính VPS), tệp tĩnh. Chống dò khóa, che tài khoản, header bảo mật. `createApp(cfg, deps)` nhận `clock` để test |
| `retention.ts` | Cron dọn tín hiệu đã xong (tương ứng `worker/src/retention.ts`): mỗi ngày một lần vào giờ `OCEAN_RETENTION_HOUR` (mặc định 03:00 giờ VPS), xóa tín hiệu cũ hơn `retentionDays` (mặc định 7, 0 = tắt), dọn bù nếu VPS tắt đúng giờ đó; `purgeNow` dùng chung cho nút xóa thủ công; giữ tín hiệu còn hạn giao cho EA |
| `db.ts` | `Store` trên SQLite, migration theo `PRAGMA user_version` (v1 bảng gốc, v2 `wid`/`src`/`meta`, v3 `terminals.setup`/`orders`). Con trỏ terminal, giao/ack, chống trùng |
| `settings.ts` | Đọc/ghi nguyên tử `settings.json`, kiểm tra dữ liệu người dùng nhập (tiếng Việt, rõ lỗi), gộp vào env |
| `setup.ts` | `SetupController`: lưu cài đặt từ giao diện (kiểm tra → thử dựng cấu hình → ghi tệp → áp vào `cfg` → dựng lại Worker/tunnel) |
| `runtime.ts` | `Runtime`: giữ `WorkerSync` + `QuickTunnel`; `apply()` dựng lại theo cấu hình hiện hành và thử liên lạc Worker một lần |
| `worker-sync.ts` | `WorkerSync`: kéo bù `/api/pull`, ack, báo địa chỉ tunnel. Lỗi thì giãn nhịp (×2, tối đa 120 s) |
| `tunnel.ts` | `QuickTunnel`: tải/chạy `cloudflared`, đọc địa chỉ `*.trycloudflare.com`, gọi `onChange`. Hỗ trợ Windows cũ |
| `ratelimit.ts` | `FailLimiter`: đếm lần sai khóa theo IP trong cửa sổ trượt |
| `log.ts` | Logger console + tệp xoay vòng; không bao giờ nhận khóa |

## Điểm cần biết
- **Một đường nạp tín hiệu** (`ingest` trong `app.ts`) cho cả webhook trực tiếp và Worker.
- **Giờ của tín hiệu từ Worker** = giờ Worker nhận (`now - age`), nên đồng hồ VPS lệch không làm tín hiệu "già" sai.
- **IP thật**: chỉ tin `cf-connecting-ip` khi kết nối đến từ loopback (tunnel).
- **Trang Cài đặt chỉ cho máy cục bộ** (`isLocalAdmin` trong `app.ts`): loopback + không có header của tunnel + Host/Origin đúng + header `x-ocean-setup`. Giao diện bị lộ ra Internet qua tunnel (chỉ xem) nên yêu cầu qua tunnel luôn bị 403.
- **Cấu hình xuống Gateway**: `/api/gw/ping` trả kèm `config: {tfs, symbolMap}` (null = để Gateway dùng `gateway.env`). `/api/gw/config` (Gateway gọi mỗi 5 giây) trả thêm `gatewayPort` và nhận lại cổng Gateway đang nghe thật + lỗi (cổng bị chiếm...), để trang Cài đặt hiện trạng thái Gateway (`/api/info.gateway`, chỉ cho máy cục bộ).
- **Bù lệnh**: `/api/gw/ping` lưu `setup`/`orders` do EA báo (qua Gateway) và, nếu EA bật bù lệnh (`makeupWindow`), giao lại tín hiệu còn dở bằng `Store.makeupCandidates` (xem PROTOCOL.md). `Store.ack` không cho `received` ghi đè kết quả cụ thể. `/api/state` trả thêm `setup`, `orders` cho từng terminal (giao diện hiện chip bật/tắt, bảng Setup, bảng lệnh chờ).
- **Terminal mới** không nhận tín hiệu cũ.
- Đổi schema: thêm phần tử vào `MIGRATIONS`, không sửa phần tử cũ.
