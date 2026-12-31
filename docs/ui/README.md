# `ui/` — Giao diện công khai

Tĩnh, không đăng nhập, không build: `index.html` + `app.css` + `app.js` + `setup.js`. Gói phát hành chép sang `web/`.

- Poll `/api/state` và `/api/info` mỗi 2 giây; hiện tín hiệu, R:R theo TP3, kết quả giao từng terminal, huy hiệu Worker.
- **Cột Terminal MT5**: thứ tự cố định theo lần kết nối đầu tiên (`ORDER BY first_seen, tid`), terminal mất kết nối vẫn giữ chỗ (thẻ mờ, "mất Xm"). Mỗi lần poll chỉ dựng lại thẻ có dữ liệu đổi (khóa `key` từ `/api/state`), giữ vị trí cuộn ngang của bảng. Bảng lệnh đang mở và lệnh chờ mặc định **thu gọn** (dòng tóm tắt số lệnh · Buy/Sell · tổng lot · P/L); trạng thái mở/gọn và mục Setup nhớ theo từng terminal trong `localStorage` (`ocean.termui.v1`). Test: `test/ui-terminals.test.ts`.
- Toàn bộ dữ liệu vào DOM qua `textContent` (không `innerHTML`) → body alert lạ không thể chèn HTML.
- Không script nội tuyến để CSP `default-src 'self'` chặt.
- Tự theo giao diện sáng/tối của hệ thống.
- **Trang Cài đặt** (`#setup`, `setup.js`): dán mã kết nối, tài khoản MT5, symbol map, khung giờ, **cổng Gateway** (Nâng cao; địa chỉ cho Allow WebRequest ở bước 3 đổi theo cổng, mục Trạng thái hiện Gateway đang nghe cổng nào hoặc lỗi cổng bị chiếm); bấm Lưu là áp dụng và kiểm tra kết nối Worker ngay. Bước 3 có mục **Dùng MT4?** (lỗi `err=5200`): các lệnh `netsh interface portproxy` chuyển cổng 80 sang cổng Gateway, số cổng cuối lệnh đổi theo cổng Gateway đang dùng, mỗi lệnh có nút Chép (`data-copy`). Từ 0.2.3 mục này có thêm khối tự kiểm (`mt4port.js`, `/api/mt4port`): nút **Kiểm tra kết nối MT4**, **Sửa ngay** (chỉ hiện khi có kế hoạch sửa), **Debug** (đầu ra thô của lệnh, nút Chép), công tắc **Tự sửa** và danh sách việc còn phải làm trong MT4; mục Trạng thái có dòng `MT4: ...` khi máy dùng MT4. Chỉ hiện khi `/api/info` báo `local: true` (xem từ chính VPS); người xem từ xa không thấy nút. Lần đầu (`needsSetup`) tự mở trang này. `setup.js` tự chứa helper, không phụ thuộc `app.js`.
