# Lọc tín hiệu trùng giá giữa các indicator (0.2.3)

Hai indicator (hoặc một indicator chạy ở hai khung, hai chart) có thể bắn tín hiệu vào lệnh trùng nhau. Nếu giao cả hai, EA mở hai bộ lệnh
cho cùng một cơ hội và nhóm Telegram/Zalo nhận hai tin giống nhau. Từ 0.2.3, **tín hiệu đến sau bị hủy**.

## Luật

Tín hiệu vào lệnh mới bị hủy khi có một tín hiệu vào lệnh **đã được giữ**:

- cùng symbol (symbol trần, `OANDA:XAUUSD` = `XAUUSD`) và cùng hướng (BUY/SELL);
- Entry lệch không quá **Entry lệch tối đa** (giá, mặc định `0` = phải bằng nhau; `4094.54` và `4094.540` là một giá);
- nhận cách nhau không quá **Xét trong (phút)** (mặc định 15 phút).

Không xét tên indicator, khung giờ, SL hay TP. Tín hiệu bị hủy chỉ so với tín hiệu được giữ, nên một chuỗi tín hiệu cùng giá cách nhau 10 phút
không bị hủy dây chuyền: tín hiệu thứ ba cách tín hiệu được giữ 20 phút thì được giữ.

Tin cập nhật (TP/SL/30%) của tín hiệu bị hủy cũng bị hủy: cùng symbol, khung, hướng và Entry với tín hiệu đã hủy (tin không có Entry: chỉ hủy khi
cùng symbol/khung/hướng không có tín hiệu vào lệnh nào được giữ). Tin cập nhật của tín hiệu được giữ vẫn đi như cũ.

Chống trùng cũ (TradingView gửi lại **cùng** alert, khóa `entry|symbol|tf|side|entry` trong `OCEAN_DEDUPE_SEC`) vẫn chạy trước và không đổi.

## Tín hiệu bị hủy thì sao

| Phần | Kết quả |
|---|---|
| EA (MT4/MT5) | Không nhận. EA không đổi gì, không cần biên dịch lại |
| Telegram / Zalo | Không gửi, cả từ VPS lẫn Worker dự phòng. Lượt giao ghi `skipped`, lý do `dup_signal` |
| Ảnh chart | Không dựng |
| Danh sách Tín hiệu trên VPS | Vẫn hiện để xem lại, nhãn **TRÙNG**, ghi chú `trùng #<số tín hiệu được giữ>: …` (lệch bao nhiêu, cách bao nhiêu giây, khung của tín hiệu được giữ) |
| Server SQLite | Dòng `signals.kind = 'dup'` (không có migration mới) |

## Cài đặt

Ba khóa trong `settings.json` của VPS, sửa ở trang Cài đặt › Nâng cao của VPS hoặc tab **Cài đặt VPS** của Worker (đồng bộ hai chiều, mỗi khóa
một mốc sửa như các cài đặt chung khác):

| Khóa | Mặc định | Ý nghĩa |
|---|---|---|
| `dedupOn` | `true` | Bật lọc trùng giá |
| `dedupTol` | `0` | Entry lệch tối đa (giá, 0 – 100000). Ví dụ XAUUSD `0.5` |
| `dedupMin` | `15` | Thời gian xét trùng (phút, 1 – 1440) |

Ô trống / `null` = về mặc định.

## Ai quyết định

- **Bản cài trên VPS** quyết cho EA và cho tin VPS tự gửi: so với các tín hiệu `kind = 'entry'` nó đã lưu, nhận trong ±`dedupMin` phút quanh giờ
  nhận (giờ Worker khi đến từ Worker). Hai phía để tín hiệu kéo bù muộn mà theo giờ lại đến trước cũng không thành lệnh thứ hai khi lệnh kia đã giao.
- **Worker** quyết cho lượt giao Telegram/Zalo của nó (đường dự phòng khi VPS sập): lúc lập lượt giao, so với các tín hiệu đã giao cho cùng VPS
  có số nhỏ hơn trong `dedupMin` phút (cài đặt lấy từ bản đồng bộ của VPS). Tín hiệu "đã giữ" = chưa có lượt giao nào của VPS đó bị bỏ vì
  `dup_signal`, nên Worker không cần bảng D1 mới.
- Hai bên báo nhau: VPS hủy thì báo Worker qua `POST /api/tgpush/done` `{wid, chat, ok:false, error:'dup_signal'}` (Worker chưa lập lượt thì ghi
  sẵn lượt `skipped`); Worker hủy thì trả `{grant:false, state:'skipped', reason:'dup_signal'}` khi VPS xin giữ chỗ. Vì vậy không bên nào gửi tin
  mà bên kia đã hủy.

Giới hạn: khi hai bên thấy khác nhau (cài đặt chưa đồng bộ kịp, hoặc tín hiệu đến trước bị hụt đường đẩy và về VPS sau tín hiệu đến sau) thì có
thể EA vào lệnh một tín hiệu mà nhóm không nhận tin của nó. Không bao giờ thành hai lệnh trên EA hay hai tin trong nhóm.
