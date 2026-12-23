# Mẫu tin Telegram theo loại thông báo, và tin Entry làm mốc

Mỗi nhóm/kênh Telegram có **6 mẫu tin riêng**, một mẫu cho mỗi loại thông báo của indicator. Loại thông báo được nhận ra bằng **từ khóa** (sửa được).
Cấu hình ở cả hai nơi: trang Cài đặt của bản cài trên VPS (mục 4 · Telegram) và tab Telegram của trang Worker; hai bên tự đồng bộ như bot/nhóm
(xem [TELEGRAM.md](TELEGRAM.md)). Đường gửi (VPS chính, Worker dự phòng, chống trùng, trả lời tin cũ) giữ nguyên như [TELEGRAM-PUSH.md](TELEGRAM-PUSH.md).

Mã: `src/shared/tg-format.ts` (nhận diện, làm sạch, dựng tin, xem trước, dùng chung cho VPS và Worker).
Test: `test/tg-templates.test.ts`, `test/tg-anchor.test.ts`, `test/tg-templates-ui.test.ts`.

## 1. Sáu loại thông báo

| Loại | Khóa | Ví dụ alert (khuôn của [ALERT-FORMAT.md](ALERT-FORMAT.md)) | Từ khóa mặc định |
|---|---|---|---|
| Vào lệnh (Entry) | `entry` | `… \| SELL ENTRY \| XAUUSD \| M3 \| Entry: … \| SL: … \| TP1 40%: … \| TP2 80%: … \| TP3 100%: …` | `BUY ENTRY`, `SELL ENTRY`, `Vào lệnh` |
| Bảo vệ 30% (gần TP1) | `protect` | `… \| SELL \| TP 30% PROTECTED \| XAUUSD \| M3 \| Entry: … \| SL: …` (mẫu thật) | `TP 30% PROTECTED`, `30% PROTECTED`, `PROTECTED`, `Bảo vệ 30` |
| Chạm TP1 | `tp1` | `… \| SELL \| TP1 40% \| XAUUSD \| M3 \| Entry: …` (mẫu thật) | `TP1 40%`, `TP1 HIT`, `HIT TP1`, `Chạm TP1` |
| Chạm TP2 | `tp2` | `… \| SELL \| TP2 80% \| …` (suy theo nhãn tin vào lệnh) | `TP2 80%`, `TP2 HIT`, `HIT TP2`, `Chạm TP2` |
| Chạm TP3 | `tp3` | `… \| SELL \| TP3 100% \| …` (suy theo nhãn tin vào lệnh) | `TP3 100%`, `TP3 HIT`, `HIT TP3`, `Chạm TP3` |
| Chạm Stop Loss | `sl` | `… \| SELL \| SL HIT \| …` (chưa có mẫu thật) | `SL HIT`, `HIT SL`, `STOP LOSS`, `STOPLOSS`, `Chạm SL`, `Cắt lỗ` |

"Mẫu thật" = chữ trạng thái thấy trong ảnh nhóm ngày 23/12/2026. Chữ thật của TP2, TP3 và Stop Loss chưa thấy: khi có, thêm vào ô từ khóa
(không cần cập nhật phần mềm) và vào bảng này.

## 2. Nhận diện bằng từ khóa

- Một bộ từ khóa cho **cả VPS** (mọi nhóm của VPS đó dùng chung), lưu trong `TgDoc.fmt` (`{updated, keywords, tz}`).
- So khớp trên alert đã:
  1. chuẩn Unicode NFC; 2. **bỏ tên indicator** (trường đầu) và **các trường giá** dạng `Nhãn: số` (`Entry: 3603.680`, `SL: …`, `TP1 40%: …`);
  3. **gập**: bỏ dấu (kể cả đ/Đ), viết hoa, gộp khoảng trắng.
  Từ khóa cũng được gập như vậy, nên `chạm tp1`, `CHAM TP1`, `Chạm TP1` gõ dạng dấu tách rời (NFD) đều như nhau.
- Khớp theo cụm, không dính chữ/số hai bên khi đầu/cuối từ khóa là chữ hoặc số: `TP1` không khớp `TP10`, `SL` không khớp `SLOW`.
- Bước 2 làm tin cập nhật (có `Entry: …`) không bị nhận là Entry, và tin vào lệnh (có `TP1 40%: …`) không bị nhận là TP1.
- Khớp nhiều loại thì ưu tiên **SL > TP3 > TP2 > TP1 > 30% > Entry** (tin đóng lệnh / giai đoạn sau thường nhắc lại nhãn giai đoạn trước).
- Không khớp loại nào → tin vẫn gửi, theo **định dạng mặc định** (như trước khi có tính năng này). Không bao giờ mất tin vì từ khóa.
- Giới hạn: tối đa 12 từ khóa mỗi loại, mỗi từ khóa 60 ký tự; trùng nhau (kể cả khác dấu) bị gộp. Ô trống = loại đó không bao giờ khớp.
  `keywords.<loại> = null` khi sửa = về từ khóa mặc định của loại đó; `{reset: true}` = về mặc định hết.

## 3. Mẫu tin của nhóm

- Lưu trong `TgChatDoc.tpl`: `{entry?, protect?, tp1?, tp2?, tp3?, sl?}`, chỉ các loại đã sửa. Loại vắng = định dạng mặc định.
  Nhóm chưa sửa mẫu nào gửi **y hệt trước đây** (test kiểm từng ký tự).
- Viết bằng HTML của Telegram, chỉ các thẻ không thuộc tính: `<b> <strong> <i> <em> <u> <ins> <s> <strike> <del> <code> <pre> <tg-spoiler> <blockquote>`.
  Phải đóng mở đủ cặp, không lồng thẻ trong `<code>`/`<pre>`. `<`, `>`, `&` lẻ được tự thoát thành chữ. Thẻ khác (`<a>`, `<script>`…) → lỗi, không lưu.
  Kiểm khi lưu ở cả VPS lẫn Worker, và kiểm lại khi nhận bản đồng bộ (mẫu hỏng bị bỏ = về mặc định), nên Telegram không bao giờ từ chối tin vì mẫu.
- Tối đa 1500 ký tự mỗi mẫu (đếm theo ký tự, tiếng Việt và biểu tượng tính 1).
- Chỗ trống `{tên}` (giá trị luôn được thoát `&`, `<`, `>`):

| Chỗ trống | Giá trị |
|---|---|
| `{icon}` | 🟢/🔴 (Entry BUY/SELL), 🛡️ (30%), 🎯 (TP), 🛑 (SL) |
| `{side}` `{side_vn}` | BUY/SELL · MUA/BÁN |
| `{symbol}` `{tf}` (`{timeframe}`) | XAUUSD · M3 |
| `{entry}` `{sl}` | giữ nguyên số chữ số thập phân của indicator |
| `{tp1}` `{tp2}` `{tp3}` `{rr}` | chỉ có trong tin vào lệnh (R:R theo TP3, dạng gọn: 2, 1.5, 1.71; tin mặc định ghi `R:R 1:2`) |
| `{tp}` `{status}` | giá TP và chữ trạng thái trong tin cập nhật |
| `{kind}` | tên loại, ví dụ "Chạm TP1" |
| `{indicator}` | tên thương hiệu ở ô **Tên cuối tin** (mục từ khóa, chung cho cả VPS, mặc định `OCEAN VIP`; để trống = rỗng) |
| `{indicator_raw}` | tên gốc indicator gửi trong alert, ví dụ `OCEAN VIP by Duong` |
| `{time}` `{date}` | giờ/ngày nhận tín hiệu theo múi giờ của VPS (`fmt.tz`, phút; mặc định UTC+7) |

- Dòng có chỗ trống mà **mọi** chỗ trống đều rỗng thì bỏ cả dòng (ví dụ `TP1: {tp1}` trong tin cập nhật). Bỏ dòng làm lệch cặp thẻ thì giữ mọi dòng.
- Chỗ trống không có trong bảng giữ nguyên chữ (giao diện cảnh báo khi xem trước).
- Tin gửi trễ hơn 2 phút vẫn có dòng "⏱ Gửi trễ …" ở cuối.
- Tin dựng từ mẫu dài hơn 4000 ký tự (sau khi bỏ thẻ; Telegram giới hạn 4096) → gửi định dạng mặc định.
- "Về mặc định" = xóa mẫu của loại đó. Ô soạn mở sẵn **mẫu mặc định** (cho ra đúng định dạng mặc định, chỉ khác biểu tượng 🛡️ của tin 30%) để sửa tiếp.
- **Xem trước**: dựng tin với alert mẫu của loại đó (hoặc alert dán vào), hiện như Telegram (đậm, nghiêng, mã…), số ký tự, loại nhận ra được
  và cảnh báo. Không gửi gì tới Telegram. Giao diện dựng bằng `textContent` (không `innerHTML`).

## 4. Tin Entry làm mốc (công tắc "Cần tin Entry làm mốc", mặc định bật)

Vấn đề (ảnh nhóm 23/12/2026): nhóm nhận "TP 30% PROTECTED" và "TP1 40%" của một lệnh SELL XAUUSD M3 mà không có tin Entry trước đó
(tin Entry tới trước lúc thêm nhóm/bot). Luật mới, theo từng nhóm:

1. Tin **cập nhật** (30%, TP1–3, SL, mọi `kind=update`) chỉ gửi khi nhóm đã có `message_id` của **tin Entry cùng lệnh** trong bản đồ trả lời
   (`tg_messages`, khóa `SYMBOL|TF|hướng|Entry`, thiếu Entry thì `SYMBOL|TF|hướng`), như cách tìm tin để trả lời.
2. Tin Entry của cùng lệnh **còn đang chờ gửi** (Telegram bắt chờ 429, lỗi mạng, chờ giữ chỗ): tin cập nhật **đợi** (xem lại mỗi 5 giây), kể cả quá
   90 giây giữ thứ tự. Giới hạn: tin Entry tự hết hạn sau 6 giờ, khi đó tin cập nhật bị bỏ.
3. Không có tin Entry nào / tin Entry đã hỏng hẳn (`failed`, `expired`, `skipped`): **bỏ** tin cập nhật, ghi `state='skipped'`, `error='no_entry'`
   (trạng thái Telegram của tín hiệu trên VPS) và một dòng log "bỏ tin cập nhật … chưa có tin Entry của lệnh này làm mốc".
4. Có mốc thì tin cập nhật gửi đi, trả lời tin Entry nếu bật "Trả lời tin cũ" (tắt thì gửi riêng, vẫn cần mốc).
5. Tắt công tắc → cách cũ: tin cập nhật luôn gửi, có tin Entry thì trả lời.

Hai đường dùng chung luật:
- **Worker** quyết cho mọi tín hiệu đi qua Worker: lúc nhận alert, mỗi lượt giao ghi `tg_deliveries.anchor` = công tắc của nhóm (1 với tin cập nhật).
  `POST /api/tgpush/claim` trả `wait` (Entry còn chờ) hoặc `{grant:false, state:'skipped', reason:'no_entry'}`; đường dự phòng (`fastFailover`, Cron)
  xét y như vậy trước khi gửi. VPS được giữ chỗ thì không xét lại.
- **VPS** tự quyết khi chạy một mình (webhook trực tiếp, không Worker) hoặc nhóm chỉ có ở VPS (`unknown`): đọc `tg_outbox`/`tg_messages` của nó;
  bỏ thì báo Worker `{ok:false, error:'no_entry'}` (Worker ghi `skipped`).
- **Nhóm đổi chat ID** (lên siêu nhóm, nút Kiểm tra tự cập nhật, hoặc Telegram trả `migrate_to_chat_id` lúc gửi): mốc được tìm trên **mọi chat ID
  nhóm đó từng dùng** (các lượt giao cùng `grp`, và `sent_chat` ở VPS), nên tin Entry gửi ở chat cũ vẫn là mốc của lệnh đang chạy.

Dòng `tg_deliveries` tạo trước khi nâng cấp có `anchor = 0` (giữ cách cũ) để không bỏ nhầm tin đang chờ lúc nâng cấp.

## 5. Tiếng Việt và phông chữ

- Mọi chữ người dùng nhập (tên nhóm/bot, mẫu, từ khóa) được chuẩn **NFC** ở trình duyệt trước khi gửi và ở Server/Worker khi lưu; giá trị và mẫu được
  chuẩn NFC lần nữa lúc dựng tin. Chữ gõ dạng dấu tách rời (NFD, hay gặp khi dán từ macOS hoặc một số bộ gõ) hiện thành chữ dựng sẵn, không vỡ dấu.
- UTF-8 suốt đường: trang có `<meta charset="utf-8">`, mọi phản hồi `charset=utf-8`, thân yêu cầu đọc bằng `Buffer.concat(...).toString('utf8')`
  (không cắt đôi ký tự nhiều byte), SQLite/D1 lưu TEXT UTF-8, gọi Telegram `content-type: application/json; charset=utf-8`.
- Thoát HTML chỉ thay `&`, `<`, `>` (không chạm byte của chữ Việt). Cắt độ dài theo ký tự (`[...s]`), không cắt đôi biểu tượng.
- Trang Cài đặt và trang Worker ưu tiên **Segoe UI** trước `system-ui`: trên Windows đặt ngôn ngữ hiển thị Trung/Nhật/Hàn, `system-ui` trỏ tới phông
  không đủ dấu tiếng Việt nên dấu bị lệch/lẫn phông. Ô soạn mẫu dùng **Consolas** (có đủ dấu tiếng Việt). Tin trên Telegram hiện bằng phông của
  ứng dụng Telegram, không phụ thuộc VPS.

## 6. API

Bản cài (chỉ từ chính VPS, như phần còn lại của `/api/tg`):
```
GET    /api/tg                    → … + fmt (từ khóa đang dùng) + fmt_meta (tên loại, mẫu/từ khóa mặc định, chỗ trống)
                                     mỗi chat thêm need_entry, tpl
POST   /api/tg/chats              {…, need_entry?}
PATCH  /api/tg/chats/:id          {…, need_entry?, tpl?: {<loại>: "mẫu" | null} | null}
PATCH  /api/tg/format             {keywords?: {<loại>: [..] | "a, b" | null}, tz?: phút} | {reset: true}
POST   /api/tg/preview            {kind?, template?, sample?, keywords?, tz?} → {ok, kind, matched, used, runs, length, warn}
```
Worker (đăng nhập; Admin hoặc chủ VPS): cùng các đường dưới dạng `/api/tg/:server/...`. Thân yêu cầu tới 64 KB (mẫu tiếng Việt dài).

## 7. Lưu trữ

- Worker D1, `worker/migrations/0015_tg_templates.sql`: `tg_chats.tpl_json`, `tg_chats.need_entry`, `tg_state.fmt_json`, `tg_deliveries.anchor`.
- Bản cài SQLite, `meta.tg_schema` = 2: `tg_chats.tpl_json`, `tg_chats.need_entry`; từ khóa ở `meta.tg_fmt`.
- `tpl_json` NULL = chưa từng đặt (bản cũ); `'{}'` = không có mẫu riêng. Khi gộp hai bản, bản ghi thắng mà không có `tpl` (đến từ phiên bản cũ) giữ
  mẫu của bên kia; bản đồng bộ không có `fmt` (Worker/VPS cũ) không xóa từ khóa đang có. Nên cập nhật Worker và bản cài cùng lúc.

## Tên cuối tin (bản 0.1.6)

Dòng chữ nghiêng cuối mỗi tin trước đây là nguyên tên indicator gửi trong alert (`OCEAN VIP by Duong`): chữ này do indicator trên TradingView
đặt ở trường đầu của alert, hệ thống chỉ chép lại. Từ bản 0.1.6 dòng này là **Tên cuối tin** (ô ngay dưới "Giờ của {time}" ở mục từ khóa,
cả bản cài lẫn Worker, đồng bộ hai bên): mặc định `OCEAN VIP`, sửa được (ví dụ `OCEAN GOLD`), để trống = không ghi dòng tên.
Chỗ trống `{indicator}` của mẫu riêng cũng lấy tên này. "Về từ khóa mặc định" không đổi tên. Không cần sửa indicator hay alert trên TradingView.
