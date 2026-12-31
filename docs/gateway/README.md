# `src/gateway/` — Gateway (cùng máy MT5)

Cầu nối giữa EA (text, MQL5 không cần JSON) và Server (JSON). Chỉ nghe `127.0.0.1`.

| Tệp | Vai trò |
|---|---|
| `gateway.ts` | `Gateway.handlePing(body)`: parse `khóa=giá trị`, gửi ping JSON, kiểm chữ ký từng tín hiệu, lọc khung giờ (`skipped_tf`), ánh xạ symbol, tạo dòng `S|…`/`U|…`. Giữ ack trong bộ nhớ khi mất mạng (tối đa 200). Chuyển tiếp `ord=` (lệnh chờ) và `cfg=` (setup EA) lên Server |
| `gateway.ts` (hỏi nhanh) | `handlePoll(body)` cho `/v1/poll`: trả `OK\nF|0` từ bộ nhớ nếu không có gì mới, không thì hỏi Server (ping nhẹ, `lite: true`) và trả `OK\nF|1` + dòng tín hiệu. `startWatch()`/`waitOnce()`: một yêu cầu chờ dài `/api/gw/wait` cho mọi terminal; Server cũ (404) thì dự phòng 1 lần/giây/terminal |
| `main.ts` | Nạp `gateway.env`, log tệp; bật `startWatch()`; mỗi 5 giây: `syncConfig()` (hỏi Server cổng/khung giờ/symbol, báo cổng đang nghe) rồi `ensureListening()` (mở hoặc đổi cổng) |

## Không tắt, tự chạy lại (0.2.4)
- Một kết nối EA hỏng (EA hết timeout, IP Helper cắt cổng 80) chỉ hỏng yêu cầu đó: hàm xử lý bắt lỗi của `req`/`res`/`clientError`, không ghi vào socket đã đóng, đếm `aborted` trên `/v1/status`. `uncaughtException` chỉ thoát (mã 1) với lỗi lạ; lỗi kết nối (`isBenignNetError`) ghi log rồi chạy tiếp; `unhandledRejection` chỉ ghi log.
- Tác vụ `Ocean Relay Gateway` chạy `run-gateway.cmd`: node thoát thì bật lại sau 5 giây, truyền `OCEAN_GW_RUN` (lần chạy) và `OCEAN_GW_LAST_EXIT` (mã thoát lần trước) để Gateway ghi log và báo trên `/v1/status`.
- Server canh Gateway (`src/server/gw-watchdog.ts`): gọi thử `/v1/status` mỗi 30 giây, tác vụ dừng hẳn thì `Start-ScheduledTask`.

## Cổng cục bộ (đổi được, không cần cài lại)
- Mặc định **47860** (không phải 47800, tránh đụng Gateway khác cùng VPS). `OCEAN_GW_PORT` trong `gateway.env` chỉ là cổng ban đầu.
- Người dùng đổi cổng ở trang Cài đặt của Server; Gateway hỏi Server (`POST /api/gw/config`) và chuyển sang cổng mới: mở cổng mới trước, thành công mới đóng cổng cũ.
- Cổng mới đang bị chiếm: Gateway **không thoát**, giữ cổng cũ (EA không đứt), báo lỗi lên Server để trang Cài đặt hiện, và thử lại ở nhịp sau. Lúc khởi động mà cổng bị chiếm cũng vậy (tiến trình sống, chờ người dùng đổi cổng).
- Server chưa đặt cổng rõ ràng thì không ép: Gateway ở máy khác giữ cổng trong `gateway.env` của nó.
- EA/MT5 không đổi theo được tự động: người dùng thêm địa chỉ mới vào Allow WebRequest và sửa `InpGateway` (trang Cài đặt hướng dẫn).

## Bảo vệ
- Sai chữ ký → bỏ + ack `bad_sig`, ghi log.
- Cổng `/v1/ping`, `/v1/poll`, `/v1/status` từ chối request có `Origin` hoặc `Host` ngoài loopback (403).
- Body tối đa 64 KB.
- Ack tạo ở Gateway (`skipped_tf`, `bad_sig`) đi lên Server ở ping kế tiếp để hiện trên giao diện.
