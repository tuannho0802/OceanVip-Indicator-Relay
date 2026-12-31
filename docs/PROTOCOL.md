# Giao thức

## Alert TradingView (body text, ngăn bằng `|`)
Body là **một dòng text thuần, không phải JSON**. Mẫu thật và quy tắc đọc: [ALERT-FORMAT.md](ALERT-FORMAT.md).
```
OCEAN VIP by Duong | BUY ENTRY | XAUUSD | M3 | Entry: 4094.540 | SL: 4088.700 | TP1 40%: 4099.212 | TP2 80%: 4103.884 | TP3 100%: 4106.220
```
- Vào lệnh: `NAME | BUY|SELL ENTRY | SYMBOL | TF | Entry: x | SL: x | TP1 40%: x | TP2 80%: x | TP3 100%: x`
- Cập nhật: `NAME | <BUY|SELL> | <closeStatus> | SYMBOL | TF | Entry: x | SL: x | TP: x`
- Khuôn lạ: lưu `kind=unknown` kèm lý do, không giao cho EA. SL/TP sai phía so với Entry bị từ chối (cũng thành `unknown`).

## Worker
| Đường | Auth | Chức năng |
|---|---|---|
| `POST /webhook?key=` | WEBHOOK_KEY | Lưu D1, trả `{ok,id}`, đẩy nền. Đường nóng: 1 câu tra khóa + VPS đích + địa chỉ tunnel, 1 `batch` lưu (signals + deliveries + lượt dùng Webhook), đẩy về VPS ngay; Telegram lập lượt song song trong `waitUntil` |
| `GET /api/pull` | Bearer SYNC_KEY | `{now, now_ms, items:[{wid,age,raw}]}` chưa push (≤ 50, trong 1 giờ). `now_ms` để VPS ước lượng lệch giờ |
| `POST /api/ack` | Bearer SYNC_KEY | `{ids:[…], lat?:[{wid,ea,fill}]}` đánh dấu đã nhận (một câu cho cả danh sách); `lat` = số đo EA VPS gửi kèm |
| `POST /api/tunnel` | Bearer SYNC_KEY | `{url}` địa chỉ VPS hoặc `{url:null}` |
| `POST /api/tgpush/claim`, `/api/tgpush/done` | Bearer SYNC_KEY | VPS giữ chỗ trước khi gửi Telegram / báo `message_id` sau khi gửi ([TELEGRAM-PUSH.md](TELEGRAM-PUSH.md)) |
| `GET /`, `/api/recent`, `/api/health` | công khai | Trang/JSON chỉ đọc |

## Server
| Đường | Auth | Chức năng |
|---|---|---|
| `POST /webhook?key=` | OCEAN_WEBHOOK_KEY | Webhook trực tiếp (tắt nếu không đặt khóa) |
| `POST /api/ingest` | `x-ocean-ts` + `x-ocean-sig` = HMAC(SYNC_KEY, `ts.body`) | Worker đẩy `{wid,age,raw,wt?}` (`wt` = ms Worker nhận webhook). Trả `{ok,duplicate,now_ms,lat?}`: `now_ms` để Worker ước lượng lệch giờ, `lat` = số đo EA của các tín hiệu trước |
| `POST /api/ping` | như `/api/ingest` | Worker đo độ trễ (nút “Đo độ trễ”): không tạo tín hiệu, trả `{ok,now,now_ms,skew}` để biết VPS lệch giờ |
| `POST /api/gw/ping` | Bearer EA_KEY | Gateway ping, nhận `{now, signals:[…+sig]}` |
| `POST /api/gw/wait` | Bearer EA_KEY | EA hỏi nhanh: Gateway gửi `{v, ms}` (`v` = phiên bản Gateway đang biết, `ms` ≤ 25000). Server trả `{v}` ngay nếu phiên bản khác `v`, không thì giữ yêu cầu tới khi có tín hiệu mới / công tắc tài khoản / input từ xa (hoặc hết `ms`). Phiên bản dạng `<boot>:<n>` (đổi khi Server chạy lại), chỉ so bằng/khác. Không đụng SQLite. Tối đa 32 yêu cầu chờ cùng lúc |
| `POST /api/gw/config` | Bearer EA_KEY | Gateway gửi `{port, error}` (cổng đang nghe thật, lý do nếu chưa mở được cổng); nhận `{now, config:{tfs, symbolMap, gatewayPort}}`. `gatewayPort` null = chưa đặt rõ, Gateway dùng cổng trong `gateway.env`. Gateway gọi mỗi 5 giây |
| `POST /api/signals/purge` | chỉ từ chính VPS (như `/api/setup`) + `x-ocean-setup: 1` + JSON | `{mode:"older",days:1..3650}` xóa tín hiệu đã xong cũ hơn N ngày, `{mode:"all"}` xóa mọi tín hiệu đã xong; luôn giữ tín hiệu còn hạn giao cho EA hoặc EA còn bù lệnh (`max(maxAgeSec, 1800)` + 60 giây, xem WORKFLOW-SPEC.md). Trả `{ok,deleted,kept_fresh,count}` |
| `GET /api/state`, `/api/info`, `/api/health`, tệp tĩnh | công khai | Giao diện. `/api/state` có `latency` (24 giờ, trung vị/p95 từng chặng, cả theo terminal), `lat` trên từng tín hiệu và `clock` (lệch giờ với Worker, mức `ok`/`warn` ≥ 30 giây/`alert` ≥ 120 giây). `/api/info` chỉ kèm `retention` (số tín hiệu đang lưu, số ngày giữ, lần dọn gần nhất) cho người xem từ chính VPS |

## EA ⇄ Gateway (`POST /v1/ping`, text `khóa=giá trị`)
Gửi: `login, server, [tid], bal, eq, mg, fm, ver, [cur], pos=ticket,symbol,side,vol,open,sl,tp,profit;…, [dl=ticket,symbol,side,vol,open,close,openUTC,closeUTC,profit,ea;…], ord=ticket,symbol,type,vol,price,sl,tp,conLaiGiay;…, [cfg=khóa=giá trị;khóa=giá trị;…], acks=id:kết quả,…`. `ord` = lệnh chờ của EA (type: `buylimit|buystop|selllimit|sellstop`; có mặt nhưng rỗng = không có lệnh chờ; vắng = EA đời cũ, Server giữ bản cũ). `cfg` = các input của EA, EA mới gửi mỗi 10 nhịp (vắng = giữ bản đã lưu); Server dùng `InpAllowTrading`, `InpMakeupEnable`, `InpMakeupExpirySec` để quyết định giao bù, các khóa khác chỉ để hiển thị. Khi `cfg` làm đổi phần input Worker thấy được (các khóa trong `REMOTE_PARAMS`) của một tài khoản đã biết, Server báo Worker ngay qua `POST /api/accounts` (gộp 1 giây) thay vì đợi nhịp kéo bù.
Nhận: dòng đầu `OK`, tiếp theo:
- `S|id|side|symbol|tf|entry|sl|tp1|tp2|tp3|ageSec`
- `U|id|side|status|symbol|tf|entry|sl|tp|ageSec`
- `R|0` (chỉ khi có): tài khoản này đang bị TẮT từ xa (Worker); Server không giao tín hiệu nào. Chỉ có 2 trường nên EA cũ bỏ qua (`nf < 3`). EA MT5 0.5.0 / MT4 0.4.0 hiện trạng thái trên biểu đồ.

`cur` = tiền tệ tài khoản (USD, USC...), `dl` (`ea` = 1 lệnh của EA theo tín hiệu Indicator, 0 = lệnh tay) = lệnh đã đóng trong khoảng 26 giờ (EA MT5 0.9.0 / MT4 0.8.0, mỗi 15 nhịp và ngay khi vừa đóng lệnh; tối đa 100), Gateway chuyển thành `currency` và `deals` trong `/api/gw/ping`, Server lưu bảng `deals` cho ảnh tổng kết lợi nhuận ([PROFIT-CARD.md](PROFIT-CARD.md)). Vắng = EA đời cũ, Server giữ nguyên dữ liệu đã có.

### Hỏi nhanh (`POST /v1/poll`, EA MT5 0.8.0 / MT4 0.7.0)
Ngoài ping đầy đủ mỗi `InpPingSec` giây (giữ nguyên ở trên), EA mới gửi ping nhẹ mỗi `InpFastPollMs` (mặc định 250 ms, timeout `InpFastTimeoutMs` = 500 ms) với `login, server, [tid], acks`.
- Gateway trả `OK` + `F|0` ngay từ bộ nhớ khi phiên bản Server (biết qua `/api/gw/wait`) không đổi kể từ lần Gateway hỏi Server thay terminal này và ping nhẹ không có ack: không gọi Server, không ghi SQLite.
- Có gì mới (phiên bản đổi, có ack, hoặc lần đầu) thì Gateway gọi `/api/gw/ping` với `{tid, login, server, acks, lite: true}` (không gửi vị thế/lệnh chờ/số dư/setup/`prev`: Server giữ bản đã lưu, không giao `P|`) và trả `OK` + `F|1` + các dòng `S|`/`U|`/`R|0` như `/v1/ping`. EA chỉ đọc dòng khi có `F|1`. Dòng `F|..` có 2 trường nên bộ đọc dòng cũ bỏ qua.
- Câu trả lời có giao tín hiệu thì Gateway không coi là đã phục vụ: lần hỏi sau vẫn hỏi Server (phòng câu trả lời không tới EA vì hết timeout), Server giao lại tới khi có ack, EA lọc trùng theo id.
- Server đời cũ (`/api/gw/wait` trả 404) hoặc mất liên lạc: ping nhẹ hỏi Server tối đa 1 lần/giây/terminal. Gateway đời cũ (không có `/v1/poll`, trả 404): EA tự quay về nhịp `InpPingSec`, 5 phút thử lại. EA đời cũ không gọi `/v1/poll`: chạy như trước.
- `GET /v1/status` thêm `fast: {mode: on|off|unknown, version, cached, forwarded}`.

### Nến cho ảnh chart (C| / bars=), EA MT5 0.10.0 / MT4 0.9.0
Server cần nến OHLC gần nhất để vẽ ảnh chart cho mỗi tín hiệu Entry: hỏi EA của một terminal đang kết nối qua Gateway.
- Server → Gateway: phản hồi `/api/gw/ping` có thể kèm `bars_req: [{id, symbol, tf, n}]` (`id` nguyên > 0, `symbol` tên TradingView như `XAUUSD`, `tf` như tín hiệu: `M3`, `M15`, `H1`, `H4`, `D1`, `15`, `240`, `1D`…, `n` 1..300). Gateway bỏ mục sai dạng, tối đa 4 mục mỗi lần.
- Gateway → EA: mỗi mục một dòng `C|id|SYMBOL|TF|N` (symbol ánh xạ `symbolMap` như dòng `S|`, TF viết hoa), trên cả `/v1/ping` và `/v1/poll` (sau `F|1`). **Chỉ gửi cho terminal mà ping đầy đủ gần nhất có `cap=bars`** (EA MT5 0.10.0 / MT4 0.9.0 trở lên; Gateway nhớ theo terminal vì `/v1/poll` không mang). Không dựa vào `ver`: MT4 0.9.0 (mới) trùng số với MT5 0.9.0 (cũ). EA cũ đọc dòng 5 trường có id ở trường 2 như tín hiệu và ack nhầm `id:received`, nên không bao giờ được nhận `C|`. Gateway báo thêm `bars_cap: true|false` trong payload ping đầy đủ để Server biết terminal nào trả được nến. Từ 0.2.0 EA báo `cap=bars,mt4` (MT4 0.11.0) hoặc `cap=bars,mt5` (MT5 0.12.0); Gateway chuyển danh sách đã lọc (chữ thường, a-z 0-9 _, tối đa 8 mục) trong `ea_caps` để bảng "Terminal lấy nến" hiện MT4/MT5. `cap` có `bars` ở bất kỳ vị trí nào vẫn tính là `bars_cap`. Phản hồi có dòng `C|` không được tính là "đã phục vụ" (như khi giao tín hiệu): mất phản hồi thì lần hỏi sau Gateway hỏi Server lại.
- EA → Gateway: trả ở yêu cầu KẾ TIẾP (hỏi nhanh `/v1/poll` nếu đang bật, không thì ping đầy đủ), khóa `bars=`:
  - `bars=<id>|<tfPhút>|<t>,<o>,<h>,<l>,<c>;<t>,<o>,<h>,<l>,<c>;…` nến cũ trước, có cả nến đang chạy ở cuối; `t` = giờ mở nến UTC (giây, giờ sàn trừ độ lệch sàn − UTC làm tròn 30 phút ở EA MT5 0.11.0 / MT4 0.10.0, 15 phút ở EA cũ); giá theo số lẻ của symbol.
  - `tfPhút` = khung EA thật sự dùng: khung có trên nền tảng thì dùng đúng khung với N nến (MT5: M1..M6, M10, M12, M15, M20, M30, H1, H2, H3, H4, H6, H8, H12, D1, W1; MT4: M1, M5, M15, M30, H1, H4, D1, W1); khung khác (ví dụ M3 trên MT4) dùng khung lớn nhất chia hết với N × (khung muốn / khung dùng) nến, tối đa 1000. Server tự gộp.
  - Lỗi: `bars=<id>|err|<mã>` với mã `no_symbol`, `no_data` (lịch sử chưa tải xong), `bad_tf`.
  - EA MT5 0.11.0 / MT4 0.10.0 thêm dòng cuối `@,<off>,<giờ sàn>,<TimeGMT>,<tick cuối>,<1|0>` sau các nến (đo cùng lúc dựng câu trả lời; `off` = lệch giờ sàn − UTC
    EA đã trừ, làm tròn 30 phút; `tick cuối` = giờ sàn của tick cuối của symbol; `1` = lịch sử đã đồng bộ). Có 6 trường nên Gateway cũ bỏ qua như dòng nến hỏng.
    Gateway mới chuyển lên Server thành `meta: {off, bnow, gmt, tick, sync}`. Lịch sử chưa đồng bộ thì EA chờ tối đa 4 giây rồi trả (kèm `@` báo `0`).
  - EA giữ tối đa một câu trả lời chờ gửi (yêu cầu mới nhất thắng); yêu cầu mang nó lỗi thì gửi lại ở lần sau, tối đa 30 giây. Gửi được (HTTP 200) thì EA nhớ id, `C|` cùng id đến lại bị bỏ qua: muốn hỏi lại thì Server dùng id mới.
- Gateway → Server: `bars` trong `/api/gw/ping`: `{id, tf_min, items: [[t,o,h,l,c], …], meta?}` hoặc `{id, error}`. Gateway kiểm chặt: tối đa 1000 nến (giữ phần mới nhất), mọi số hữu hạn, `t` nguyên > 0 và tăng dần, `h ≥ max(o,c)`, `l ≤ min(o,c)` (dòng sai bị bỏ; không còn dòng nào thì thành `{id, error:"no_data"}`), mã lỗi `[a-z_]{1,24}`. Ping nhẹ có `bars` hợp lệ luôn được chuyển lên Server (`lite: true` + `bars`). Server lỗi/mất liên lạc thì Gateway trả lỗi cho EA và giữ `bars` để gửi lại ở yêu cầu kế tiếp của terminal đó, tối đa 30 giây. Server có thể nhận cùng `id` hai lần: lọc trùng theo `id`.
- Gateway nhận thân tối đa 256 KB (trước 64 KB) để vừa 1000 nến cùng vị thế/lịch sử lệnh.

Kết quả ack của EA: `received`, `opened:N`, `trading_off`, `too_old`, `price_dev`, `bad_levels`, `bad_stops`, `no_symbol`, `max_lots`, `failed:<retcode>`. EA 0.3.0 thêm: `retry:D/N` (đang thử lại: D chân đã mở / N chân cần mở), `partial:D/N_<lý do>` (kết thúc thiếu chân; lý do là một mã ở trên hoặc `fill_dev`, `retry_timeout`, `no_connection`, `no_quote`), và các mã kết thúc khi không mở được chân nào (`no_connection`, `retry_timeout`, `fill_dev`...). Ack cùng id gửi lại thì **ghi đè** kết quả cũ ở Server (`retry:1/3` → `opened:3`). Gateway tách ack ở dấu `:` đầu tiên nên phần sau (`opened:3`, `failed:10031`) giữ nguyên. Gateway tự sinh `skipped_tf`, `bad_sig`. Server ghi `remote_off` cho tín hiệu bị chặn vì tài khoản đang TẮT từ xa, và `skipped_symbol` cho tín hiệu có symbol không nằm trong bộ lọc symbol của tài khoản. Từ 0.2.3 Server cũng ghi `skipped_tf` cho tín hiệu có khung không nằm trong bộ lọc khung của tài khoản (cùng mã Gateway dùng cho ô khung chung). EA MT5 0.8.0 / MT4 0.7.0 thêm (quản lý vốn, xem [ea/RISK.md](ea/RISK.md)): `daily_stop` (lỗ trong ngày chạm giới hạn), `risk_lot_small` (lot theo % rủi ro nhỏ hơn lot tối thiểu), `risk_calc` (không tính được lot theo rủi ro); cả ba là kết quả cuối, không giao lại. `cfg=` có thêm khóa trạng thái `DailyLoss`, `DailyLimit`, `DailyStop` (Server chỉ chuyển `DailyStop` lên Worker).

### Lọc symbol theo tài khoản MT
- Mặc định **ALL** (nhận mọi symbol). Danh sách `XAUUSD,USDJPY` = chỉ giao 2 symbol này cho EA của tài khoản đó; symbol khác (EURUSD) được Server ghi `skipped_symbol` (hiện trên giao diện, không giao lại, kể cả bù lệnh) và không bao giờ tới Gateway/EA. Áp cho cả tín hiệu vào lệnh lẫn tín hiệu cập nhật (SL/TP hit).
- So khớp không phân biệt hoa/thường, bỏ khoảng trắng và tiền tố sàn (`OANDA:XAUUSD` = `XAUUSD`). Tín hiệu được nhận nếu symbol **gốc TradingView** hoặc **tên sau ánh xạ** `symbolMap` (`XAUUSD=GOLD` → gõ `GOLD` cũng được) nằm trong danh sách.
- Hai nơi đặt: trang Cài đặt trên VPS (`settings.json` → `symbolFilter`, mỗi dòng `SỐ_TÀI_KHOẢN: A,B`, dòng `*` cho mọi tài khoản không có dòng riêng) và Worker (tab Bật/tắt EA → Tuỳ chỉnh input → ô "Chỉ nhận tín hiệu của các symbol").
- Thứ tự ưu tiên: **Worker** (nếu Worker đã đặt cho tài khoản, kể cả đặt `ALL`) > dòng riêng của bản cài > dòng `*` của bản cài > ALL. Worker "Bỏ đặt" = quay về bản cài.
- Đồng bộ: đi chung kênh input EA từ xa. `PUT /api/ea/:server/accounts/:login/params` nhận thêm `symbols` (`"XAUUSD,USDJPY"` | mảng | `"ALL"` | `null` = bỏ đặt); đổi thật thì `rev + 1`, đẩy `POST /api/params` với `{login, rev, at, values, symbols?}` (vắng `symbols` = Worker không đặt), hụt thì kéo bù trong `/api/pull.params`. Server lưu ở cột `params.symbols` (schema v6). Server báo lại bộ lọc của bản cài trong `POST /api/accounts` (`vps_symbols`, chỉ để Worker hiển thị; D1 `account_params.vps_symbols`, migration `0007_symbol_filter.sql`).
- `/api/state` thêm `terminals[].symbols = {list, source}` (`list` `[]` = ALL; `source` `worker` | `vps` | `all`).

### Lọc khung thời gian theo tài khoản MT (0.2.3)
- Mặc định **ALL** (nhận mọi khung có trong tín hiệu). Danh sách `M3` hoặc `M3,M15` = chỉ giao các khung này cho EA của tài khoản đó; khung khác được Server ghi `skipped_tf` (hiện trên giao diện, không giao lại, kể cả bù lệnh). Áp cho cả tín hiệu vào lệnh lẫn cập nhật.
- So khớp theo tên chuẩn hóa (`src/shared/tfs.ts` `normTf`): không phân biệt hoa/thường; `3` = `M3`, `60` = `H1`, `240` = `H4`, `D`/`1D`/`1440` = `D1`, `W` = `W1`, `1M` = `MN1`, `4H` = `H4`. Danh sách nhận `M1`..`M999`, `H1`..`H99`, `D1`..`D9`, `W1`..`W9`, `MN1`; tối đa 30 khung.
- Hai nơi đặt và thứ tự ưu tiên giống hệt lọc symbol: **Worker** > dòng riêng của bản cài (`settings.json` → `tfFilter`) > dòng `*` của bản cài > ALL.
- Đồng bộ: `PUT /api/ea/:server/accounts/:login/params` nhận thêm `tfs` (`"M3,M15"` | mảng | `"ALL"` | `null` = bỏ đặt), cùng `rev` với input và `symbols`; `POST /api/params` / `/api/pull.params` mang `tfs?` (vắng = Worker không đặt; VPS đời cũ bỏ qua khóa này). Server lưu ở cột `params.tfs` (schema v8), báo lại bộ lọc của bản cài trong `POST /api/accounts` (`vps_tfs`; D1 `account_params.tfs`/`vps_tfs`, migration `0027_tf_filter.sql`).
- `/api/state` thêm `terminals[].tfs = {list, source}`.
- Quan hệ với khung chung `tfs` (Gateway lọc cho cả VPS): tín hiệu phải qua cả hai. Từ 0.2.3 Server luôn gửi `config.tfs` là mảng (chưa đặt = `[]` = mọi khung), nên `OCEAN_TFS` trong `gateway.env` chỉ còn dùng khi Gateway chưa liên lạc được Server.

- `P|rev=N;InpX=giá trị;...` (chỉ khi có): bộ input ghi đè từ xa (Worker). Chỉ có 2 trường nên EA cũ bỏ qua. EA báo `prev=<rev đang áp>` trong ping; Server chỉ gửi khi rev của Server > `prev`. Khóa nằm ngoài `REMOTE_PARAMS` (`src/shared/params.ts`) không bao giờ đi qua đường này. EA MT5 0.6.0 / MT4 0.5.0.

EA MT5 0.4.0 / MT4 0.3.0 (bù lệnh) thêm: `pending:P`, `opened:D+pending:P`; `partial:(D+P)/N_<lý do>` đếm cả chân đã đặt chờ; lý do thêm `makeup_expired`. Ack `received` **không ghi đè** kết quả cụ thể đã có, chỉ làm mới giờ ack.

### Giao lại để bù lệnh (Server → Gateway → EA)
Terminal khai bật bù lệnh (`InpAllowTrading=1` và `InpMakeupEnable=1`, cửa sổ N = `InpMakeupExpirySec`, tối đa 1800) thì ngoài tín hiệu mới, `/api/gw/ping` còn giao lại tín hiệu **vào lệnh** (`S|`, không bao giờ `U|`) mới hơn con trỏ của terminal và tuổi ≤ N: (1) chưa có bản ghi giao nhận và đã quá `maxAgeSec` (terminal không phản hồi lúc tín hiệu đến); (2) ack còn dở vì lỗi tạm thời (`retry:D/N`, `partial:…_<lỗi tạm thời>`, `failed:<mã tạm thời>`, `no_connection`, `retry_timeout`, `no_quote`), ack cuối cách ≥ 15 giây. Tuổi trong dòng `S|` là tuổi thật nên EA tự quyết bù. Tối đa 10 tín hiệu mỗi ping (tín hiệu mới ưu tiên). Danh sách mã tạm thời: `src/shared/makeup.ts`.

## Bật/tắt tài khoản MT từ xa (Worker ⇄ Server)
- Worker → Server: `POST /api/switch` (cùng chữ ký `x-ocean-ts` / `x-ocean-sig` như `/api/ingest`), thân `{login, enabled, rev, at}`. Chỉ nhận khi `rev` mới hơn bản đang có. Tài khoản ngoài `OCEAN_ACCOUNTS` → 403 `account_not_allowed`.
- Worker → Server (kéo bù): `GET /api/pull` kèm `switches: [{login, enabled, rev, at}]` cho các công tắc VPS chưa xác nhận.
- Server → Worker: `POST /api/accounts` (khóa riêng của VPS) thân `{accounts: [{login, broker, enabled, rev}]}`; Worker ghi `applied_rev = rev`. Tối đa 20 tài khoản mỗi VPS.
- Quản lý (đã đăng nhập): `GET /api/ea` (đã lọc theo quyền), `PUT /api/ea/<server>/accounts/<login>` `{enabled}`, Admin: `PUT|DELETE /api/ea/<server>/access/<userId>` (`{logins: [...]}`).

## Chữ ký tín hiệu
`sig = hex(HMAC-SHA256(EA_KEY, [tid,id,kind,side,symbol,tf,entry,sl,tp1,tp2,tp3,tp,status].join('|')))`, số null = chuỗi rỗng. Cài đặt: `src/shared/hmac.ts` (`signalCanon`, `signSignal`).

## Độ trễ từng chặng
| Chặng | Đo ở đâu | Đồng hồ |
|---|---|---|
| Worker nhận → VPS nhận | Worker: `deliveries.at_ms − signals.recv_ms` (đẩy trả 2xx hoặc `/api/ack` sau kéo bù, `deliveries.via`) | Worker |
| Worker nhận → VPS nhận (≈) | VPS: giờ nhận − `wt` − lệch giờ ước lượng | hai máy (đã trừ lệch) |
| VPS nhận → EA nhận | VPS: lúc Server giao tín hiệu trong phản hồi ping của terminal | VPS |
| VPS nhận → EA báo vào lệnh | VPS: lúc Server nhận ack `opened:*`/`partial:*` đầu tiên (ack đi kèm nhịp ping kế tiếp nên gồm cả chu kỳ ping) | VPS |

VPS báo hai chặng sau về Worker (`deliveries.ea_ms`, `fill_ms`) kèm phản hồi của lần đẩy kế tiếp hoặc thân `/api/ack`: không tốn request Worker nào. Lệch giờ: Worker ước lượng ở mỗi lần đẩy thành công (lưu trong chẩn đoán `push:<id>`), VPS ở mỗi lần kéo bù; cảnh báo từ 30 giây, đỏ từ 120 giây, trước ngưỡng từ chối chữ ký 300 giây.
