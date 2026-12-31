# Chẩn đoán và tìm lỗi (bản 0.1.8)

Khi có sự cố (tín hiệu không tới EA, Telegram/Zalo không gửi, ảnh chart lỗi, cập nhật hỏng), lấy **hai tệp chẩn đoán** rồi gửi cho người hỗ trợ.
Cả hai tệp **không chứa khóa** (EA key, webhook key, sync key, token bot, mã kết nối): khóa chỉ ghi "có/không" và độ dài, mọi chuỗi lỗi đều đã che.

## 1. Bản cài trên VPS

- Trang Cài đặt (`http://127.0.0.1:8090/#setup`) → mục **Chẩn đoán**:
  - tóm tắt: tín hiệu mới nhất, alert không đọc được (kèm lý do), Telegram/Zalo 24 giờ (đã gửi / lỗi / bỏ qua), tin đang chờ, terminal đang kết nối, số lỗi/cảnh báo gần đây;
  - **Tải gói chẩn đoán** → tệp `ocean-diag-<máy>-<giờ>.json`;
  - **Bật log chi tiết 30 phút**: ghi cả mức debug vào `server.log`, hết giờ tự tắt. Bật lên, làm lại thao tác bị lỗi, rồi tải gói chẩn đoán.
- Server không mở được giao diện: mở PowerShell rồi chạy
  ```
  & "C:\Program Files\OceanRelay\scripts\check-vps.ps1" -Diag
  ```
  Tệp được lưu ra Desktop. Server không trả lời thì script tự đọc thẳng dữ liệu (`node dist\server.mjs diag`) và lưu vào `C:\ProgramData\OceanRelay\logs`.
- MT4 báo `Gateway loi` / `err=5200`: trang Cài đặt → bước 3 → **Dùng MT4?** → **Kiểm tra kết nối MT4** (chẩn đoán chuyển cổng 80), **Sửa ngay**, **Debug** (đầu ra thô netsh/netstat/IP Helper). API: `GET /api/mt4port`, `POST /api/mt4port/check`, `POST /api/mt4port/fix`, `PATCH /api/mt4port {"autoFix":true|false}` (kèm `x-ocean-setup: 1`). Chi tiết: [OPERATIONS.md](OPERATIONS.md), mục "MT4 (cổng 80)".
- API (chỉ từ chính VPS, qua tunnel bị 403): `GET /api/diag`, `GET /api/diag?download=1`, `POST /api/diag/debug {"minutes":0..240}` (kèm `x-ocean-setup: 1`).
- Lỗi nội bộ trả `{"error":"internal","ref":"ab12cd"}`: tìm `[ref ab12cd]` trong `server.log` (có stack).

Gói chẩn đoán gồm: phiên bản, Node, Windows, múi giờ, bộ nhớ; cấu hình (đã che khóa); tình trạng DB (`quick_check`); tín hiệu 24 giờ theo loại và nguồn,
10 alert khuôn lạ gần nhất kèm lý do; terminal; hàng đợi Telegram/Zalo và ảnh chart theo trạng thái, 10 lượt lỗi gần nhất; Worker, tunnel, Gateway,
lệch giờ, độ trễ; chuyển cổng 80 cho MT4 (`live.mt4_port`: kết luận và đầu ra lệnh lần kiểm gần nhất); đẩy Telegram, cập nhật, cảnh báo sức khỏe; 80 dòng cảnh báo/lỗi gần nhất. Bản ngoại tuyến (`diag`) thêm đuôi các tệp `*.log`.

## 2. Worker (Cloudflare)

- Admin: tab **Hướng dẫn** → **Tải chẩn đoán Worker (.json)** (`GET /api/diag?download=1`, chỉ Admin).
- Gồm: tín hiệu 24 giờ, từng VPS (lần liên lạc cuối, có tunnel không, số tín hiệu VPS chưa nhận), lần đẩy gần nhất tới từng VPS,
  Telegram/Zalo 24 giờ theo trạng thái và ai gửi (VPS hay Worker), 10 lượt lỗi, **kết quả từng bước Cron** (lần chạy gần nhất), **20 lỗi 500 gần nhất** kèm mã ref.
- Lỗi 500 trả `ref`; cùng `ref` nằm trong log JSON `{"ev":"error","ref":...}` ở Observability và trong tệp chẩn đoán.
- Cron mỗi phút chạy từng bước riêng (`flush`, `plan_missed`, `telegram`, `health`): một bước lỗi không làm các bước sau bỏ chạy; bước lỗi ghi `{"ev":"cron_error"}`.
