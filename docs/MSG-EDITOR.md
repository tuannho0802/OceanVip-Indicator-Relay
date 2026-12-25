# Trình soạn tin dạng khối và 10 mẫu tin có sẵn (Beta, 0.2.2)

Soạn mẫu tin Telegram/Zalo của từng nhóm bằng các khối (giống khối của WordPress), xem trước ngay, không phải gõ thẻ HTML như `<i>abc</i>`.
Có ở trang Cài đặt của bản cài (mục Telegram và Zalo, nút **Mẫu tin** của mỗi nhóm) và ở trang Worker (tab Telegram, tab Zalo). Đang là **Beta**.

## Dùng thế nào

1. Bấm **Mẫu tin** ở nhóm. Hàng thẻ trên cùng chọn loại thông báo đang sửa: Vào lệnh (Entry), Bảo vệ 30%, Chạm TP1, TP2, TP3, Stop Loss.
   Thẻ có dấu ● là loại đã có mẫu riêng. Mỗi lúc chỉ hiện một loại, nên nhóm có 6 mẫu vẫn gọn.
2. **Mẫu tin có sẵn (10)**: chọn Tiếng Việt hoặc English, rồi
   - **Dùng cho loại đang mở**: nạp mẫu đó vào loại đang mở (chưa lưu, sửa tiếp rồi bấm Lưu);
   - **Áp cả 6 loại**: hỏi lại một lần rồi lưu ngay cả 6 loại của nhóm.
3. Sửa bằng khối:
   - **Dòng chữ**: một dòng, chia được thành nhiều đoạn (nút "+ Đoạn khác kiểu"), mỗi đoạn có kiểu riêng: **B** đậm, *I* nghiêng, U gạch chân,
     S gạch ngang, **Chép** (kiểu mã: trên Telegram bấm vào là chép, hợp cho giá), **Ẩn** (che chữ, chỉ Telegram).
   - **Dòng giá**: biểu tượng + nhãn + cách nối (`Nhãn: giá`, `Nhãn @ giá`, `Nhãn giá`, `Nhãn ➜ giá`…) + giá. Ô "Giá…" chọn nhanh Entry, SL, TP1–3, TP, R:R…
   - **Đường kẻ** (━━━, ───, ═══…, hoặc tự gõ), **Dòng trống**, **Trích dẫn** (khung trích dẫn của Telegram; Zalo hiện như dòng thường).
   - **HTML nâng cao**: phần của mẫu cũ không dựng lại được thành khối (ví dụ thẻ mở ở dòng này, đóng ở dòng khác, hay `<pre>`). Giữ nguyên như đã viết.
   - "+ Thêm khối…" có sẵn: Tiêu đề lệnh, Dòng giá Entry/SL/TP, Dòng R:R, Hashtag, Giờ và ngày, Link theo dõi, Chữ ký cuối tin.
   - Nút chèn ở trên chèn **giá trị của tín hiệu** (Mã, BUY/SELL, MUA/BÁN, Entry, SL, TP1…, Giờ, Ngày…) và **biểu tượng** vào ô đang gõ.
   - Kéo ⋮⋮ (hoặc ↑ ↓) để đổi chỗ, ⧉ nhân đôi, ✕ xóa. Enter ở một dòng chữ thêm dòng mới; Backspace ở dòng chữ trống xóa dòng đó.
4. Khung **Xem trước** bên phải (dưới, trên điện thoại) cập nhật ngay khi gõ, bằng giá mẫu. Khoảng 0,6 giây sau, máy chủ (bản cài hoặc Worker) dựng lại
   đúng như khi gửi thật và ghi "máy chủ đã kiểm: đúng" cùng số ký tự (Telegram tối đa 4096, Zalo 2000).
5. **Chữ thô (nâng cao)** hiện mẫu dạng chữ có thẻ (thứ thật sự được lưu), cho người quen viết thẻ. Sửa ở đó thì các khối tự dựng lại.
6. Bấm **Lưu** của loại đó như trước. **Về mặc định** bỏ mẫu riêng của loại đó.

Dòng mà mọi giá trị đều trống tự ẩn khi gửi (ví dụ dòng TP1 trong tin cập nhật), như trước đây.

## 10 mẫu có sẵn

Mỗi mẫu có bản tiếng Việt và tiếng Anh, đủ 6 loại (60 mẫu mỗi thứ tiếng). Bố cục lấy theo kiểu tin phổ biến của các kênh tín hiệu Forex/vàng
trên Telegram, và kiểu chữ trơn mà các phần mềm chép lệnh Telegram → MT4/MT5 đọc được (chúng đọc từ khóa BUY/SELL, Entry, SL, TP1… theo dòng).

| Mã | Tên | Đặc điểm |
|---|---|---|
| classic | Cổ điển / Classic | Giống định dạng mặc định: tiêu đề đậm, mỗi giá một dòng, giá bấm là chép |
| vip | VIP Gold | Tiêu đề 🔥 TÊN SIGNAL 🔥, đường kẻ ━━━, biểu tượng 📍 🛑 🎯 ⚖️ |
| minimal | Tối giản / Minimal | Hai dòng: `BÁN XAUUSD @ giá` và `SL … | TP … / … / …` |
| copier | Chép lệnh (chữ trơn) / Copier friendly | Không biểu tượng, không kiểu chữ; tin cập nhật `XAUUSD TP1 HIT`, `XAUUSD SL TO ENTRY` |
| box | Khung thẻ / Card box | Đóng khung ┏━┓ ┃ ┗━┛ |
| emoji | Nhiều biểu tượng / Emoji rich | Mỗi dòng một biểu tượng, có giờ và ngày |
| quote | Khối trích dẫn / Quote block | Giá nằm trong khung trích dẫn của Telegram |
| hashtag | Hashtag | Dòng `#XAUUSD #SELL #M3` để tìm lại tin trong nhóm |
| risk | Kèm nhắc quản lý vốn / With risk note | Dòng ⚠️ rủi ro 1–2% mỗi lệnh; tin cập nhật có lời nhắc ngắn |
| arrow | Mũi tên gọn / Compact arrows | Dòng ➜ ngắn, hợp màn hình nhỏ |

Mẫu nằm ở `src/shared/msg-presets.ts`, máy chủ gửi kèm trong `fmt_meta.presets` của `GET /api/tg` và `GET /api/zl` (bản cài và Worker).
Test kiểm mọi mẫu: qua kiểm tra mẫu (`cleanTemplate`), chỉ dùng chỗ trống có thật, nhận đúng loại, không sót chỗ trống, không có dòng `TP:` rỗng,
vừa giới hạn của Telegram lẫn Zalo.

## Cách lưu (không đổi)

Mẫu vẫn lưu đúng dạng cũ: một chuỗi HTML đơn giản của Telegram + chỗ trống `{…}` cho mỗi loại (`tpl` của nhóm, `tg_chats.tpl_json`,
nhóm Zalo `tpl`). Các khối được **dựng ra từ chuỗi đó** và **ghép lại thành chuỗi đó** ngay trên trình duyệt (`ui/blocks.js`):

- không thêm cột, không migration D1 (số 0023/0024 để dành cho msg-editor không dùng), đồng bộ VPS ⇄ Worker và đường gửi không đổi;
- bản cài/Worker cũ vẫn đọc được mẫu soạn bằng khối, mẫu cũ gõ tay vẫn mở được bằng khối (phần lạ thành khối HTML nâng cao, giữ nguyên);
- chữ gõ vào khối luôn được thoát `&`, `<`, `>`: gõ `<b>` thì tin hiện đúng chữ `<b>`, không thành chữ đậm;
- ghép lại luôn hiện giống hệt mẫu gốc (test so từng ký tự với 126 mẫu có sẵn/mặc định, và thử ngẫu nhiên 1500 mẫu ghép từ nhiều mảnh).

Tệp: `ui/blocks.js`, `ui/blocks.css` (bản cài), `worker/src/ui-blocks.ts` (bản chép y nguyên cho Worker, test kiểm hai bản giống nhau),
`src/shared/msg-presets.ts`, `tgSampleVars()` trong `src/shared/tg-format.ts` (giá mẫu cho xem trước ngay), test `test/msg-editor.test.ts`.
