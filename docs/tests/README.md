# `test/` — Kiểm thử (Vitest)

| Tệp | Phạm vi |
|---|---|
| `parse.test.ts` | Parser alert |
| `e2e.test.ts` | Webhook, Gateway+EA, ack, hết hạn, giao diện công khai che tài khoản |
| `retention.test.ts` | Server v0.1.1: xóa tín hiệu đã xong (older/all, giữ tín hiệu còn hạn, xóa kèm giao nhận), cron theo giờ + dọn bù + đổi số ngày lúc chạy, cài đặt `retentionDays`, `POST /api/signals/purge` (chỉ từ VPS), Gateway giữ nguyên ack `opened:3`/`failed:10031` |
| `ui-logs.test.ts` | Nút xóa log trên trang tín hiệu (jsdom): hiện số liệu, xóa tất cả/cũ hơn N ngày, Hủy xác nhận, ẩn khi xem từ xa, ô số ngày ở trang Cài đặt |
| `worker-retention.test.ts` | Dọn tín hiệu: cron theo 7/30/90/tùy chọn ngày, xóa thủ công (giữ N ngày, khoảng ngày, hết), quyền Admin/User, bảo vệ tín hiệu chờ giao, giao diện tab Tín hiệu |
| `worker.test.ts` | Worker thật (D1 giả trên `node:sqlite`) ↔ Server: push, kéo bù, trùng, ingest ký, WorkerSync |
| `security.test.ts` | Chữ ký tín hiệu (sửa/phát lại/Server giả), chống dò khóa, tệp tĩnh, cấu hình, migration |
| `ui.test.ts` | Giao diện bằng jsdom, thử XSS |
| `setup.test.ts` | Trang Cài đặt phía Server: kiểm tra dữ liệu nhập, `settings.json`, API chỉ cho máy cục bộ (qua tunnel/Host/Origin lạ → 403), áp dụng ngay, kết nối Worker thật bằng mã, Gateway nhận cấu hình sống |
| `ui-setup.test.ts` | Trang Cài đặt trên giao diện (jsdom): tự mở lần đầu, dán mã + Lưu, báo lỗi mã sai, ẩn với người xem từ xa; ô Cổng Gateway (mặc định 47860, đổi, báo lỗi), mục Trạng thái Gateway |
| `gateway-crash.test.ts` | 0.2.4: EA đóng kết nối giữa chừng (socket thật, tiến trình Gateway thật) không làm Gateway thoát; vòng giám sát `run-gateway.cmd`; Server canh Gateway tự bật lại tác vụ; chẩn đoán MT4 gọi tên Gateway không chạy; log có BOM |
| `gateway-port.test.ts` | Cổng Gateway: mặc định khác 47800, kiểm tra dữ liệu, Gateway thật đổi cổng qua socket khi người dùng lưu, cổng bị chiếm (giữ cổng cũ, báo lỗi, tự hết lỗi), bỏ cổng đã đặt, không trùng cổng Server |
| `tunnel.test.ts` | Quick Tunnel/cloudflared |
| `audit-workflow.test.ts` | Rà lỗi vòng 2 (xem `docs/WORKFLOW-SPEC.md`): chống trùng khi kéo bù muộn, dọn không xóa tín hiệu đang bù lệnh, Gateway gộp ack khi ping chồng, Telegram không gửi trùng sau khi nhóm lên siêu nhóm, symbol có tiền tố sàn (`OANDA:XAUUSD`) đọc thành symbol trần, đồng hồ VPS lệch, cửa sổ/cách ly kéo bù, nâng cấp SQLite từ mọi phiên bản cũ |
| `r2-integration.test.ts` | Kiểm chéo đợt 2: Cron lập lượt Telegram còn sót khi `waitUntil` lỗi (không gửi trùng với VPS), giữ chỗ qua bí danh khi nhóm lên siêu nhóm và lượt chưa kịp lập |
| `helpers.ts` | `baseCfg`, khóa mẫu, `fakeD1` |

Chạy: `npm test`, kiểm kiểu: `npm run typecheck`. `ci.yml` chạy `typecheck` + `npm test` + build thử trên mọi push/PR; `[deploy]` và `[release-server]` chạy lại các bước này trước khi phát hành. `parse.test.ts` có nhóm `alert mẫu thật của indicator`.
