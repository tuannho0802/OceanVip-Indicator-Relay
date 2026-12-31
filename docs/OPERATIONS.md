# Vận hành

## Nơi xem
- Giao diện: `http://127.0.0.1:8090` (hoặc địa chỉ công khai). Có huy hiệu Worker (thông/lỗi), nguồn tín hiệu (`qua Worker`), kết quả ack từng terminal.
- Log Server: `C:\ProgramData\OceanRelay\logs\server.log` (xoay vòng 5 tệp × 2 MB). Log Gateway: `C:\ProgramData\OceanRelayGateway\logs\gateway.log`. Tab Experts của MT5 cho EA.
- `node dist\server.mjs info [--show-keys]`: in cấu hình/địa chỉ.

## Sự cố thường gặp
| Hiện tượng | Nguyên nhân thường gặp | Cách xử lý |
|---|---|---|
| Huy hiệu Worker đỏ "401" | `OCEAN_SYNC_KEY` ≠ `SYNC_KEY` của Worker | Đặt lại cho trùng |
| Gateway log `OCEAN_EA_KEY không khớp` | Khóa EA hai bên khác nhau | Sửa `gateway.env`, khởi động lại tác vụ |
| EA `HTTP=-1` / err 4060 | Chưa thêm `http://127.0.0.1:<cổng Gateway>` (mặc định 47860) vào Allow WebRequest, hoặc `InpGateway` của EA khác cổng Gateway đang nghe | Thêm địa chỉ đúng vào Allow WebRequest, sửa `InpGateway`, gắn lại EA |
| MT4: EA báo `Gateway loi, HTTP=-1 err=5200` dù Gateway `/v1/status` vẫn `ok:true` | MT4 không nhận địa chỉ có cổng (`http://127.0.0.1:47860`); MT5 thì nhận | Xem mục "MT4 (cổng 80)" bên dưới |
| Trang Cài đặt báo đỏ "Gateway chưa mở được cổng …"; Gateway log `Cổng … đang bị chương trình khác dùng` | Cổng Gateway trùng chương trình khác trên VPS (ví dụ Gateway AZ Sentinel) | Trang Cài đặt › Nâng cao › Cổng Gateway: chọn cổng khác. Gateway không thoát mà giữ cổng cũ và tự chuyển khi lưu |
| MT4/MT5 Experts báo `Gateway loi, HTTP=-1 err=5203` liên tục; `Get-ScheduledTask 'Ocean Relay Gateway'` ở trạng thái Ready; `gateway.log` dừng ở `uncaughtException: Error: aborted` | Bản cài trước 0.2.4: EA đóng kết nối giữa chừng làm Gateway thoát, tác vụ chạy thẳng `node.exe` nên không ai bật lại | Cài 0.2.4 (Gateway không còn thoát vì lỗi này, `run-gateway.cmd` và Server tự bật lại). Tạm thời: `Start-ScheduledTask -TaskName 'Ocean Relay Gateway'` |
| Trang Cài đặt báo "Chưa thấy Gateway báo về" | Tác vụ `Ocean Relay Gateway` chưa chạy, hoặc Gateway là bản cũ (chưa biết đổi cổng) | Chạy lại bộ cài mới nhất; xem `gateway.log` |
| Tín hiệu hiện nhưng không có lệnh, ack `trading_off` | `InpAllowTrading=false` hoặc Algo Trading tắt | Bật có chủ đích |
| Ack `price_dev` / `too_old` | Giá đã chạy quá `InpMaxDevPips` so với Entry / tín hiệu cũ | Chỉnh `InpMaxDevPips`, `InpMaxAgeSec` (cân nhắc rủi ro: nới sai số là chấp nhận khớp xa giá Signal hơn) |
| Experts: `lenh TPn that bai retcode=6 no connection with trade server` | Terminal mất kết nối máy chủ giao dịch đúng lúc vào lệnh | EA 0.3.0 tự thử lại mỗi `InpRetrySec` giây (tối đa `InpRetryMaxSec` giây) cho đủ 3 lệnh nếu giá còn trong `InpMaxDevPips`. Ack `retry:D/N` = đang thử lại; kết thúc `opened:N` / `partial:D/N_<lý do>`. Kiểm tra mạng/VPS nếu lặp lại |
| Ack `no_symbol` | Tên symbol sàn khác TradingView | Đặt `OCEAN_SYMBOL_MAP` ở Gateway |
| Server "cổng đang bị chiếm" | Chương trình khác dùng cổng Server | Đổi `OCEAN_PORT` (cổng Gateway: xem hai dòng trên) |
| Tín hiệu tới trễ hoặc hiện “Quá hạn, không giao cho EA” | Worker → VPS đẩy hụt (tunnel chập chờn, lệch giờ VPS > 300 giây, sai khóa) nên tín hiệu phải chờ Cron quét lại (≤ 1 phút) hoặc kéo bù (`OCEAN_POLL_SEC`) | Trang Worker → thẻ VPS: dòng **Độ trễ 24h** (trung vị/p95 từng chặng) và cảnh báo **Đồng hồ VPS nhanh/chậm hơn Worker** (từ 30 giây); trang VPS: nhãn **Lệch giờ** trên đầu trang và dòng **Độ trễ 24h** trên danh sách tín hiệu. Bấm **Đo độ trễ** (hiện min/TB/max, giờ lệch, xác thực khóa) và xem dòng **Lần đẩy gần nhất** (`bad_time` = lệch giờ, `timeout`/`network` = tunnel). Sửa giờ Windows (`w32tm /resync`) hoặc dùng Named Tunnel + `OCEAN_PUBLIC_URL` |
| Worker đo/đẩy báo HTTP 530, trang Cloudflare báo **Error 1033** khi mở địa chỉ `*.trycloudflare.com` | Quick Tunnel đã chết (cloudflared không còn kết nối tới Cloudflare). Từ v0.1.1 Server chỉ báo địa chỉ cho Worker SAU KHI cloudflared nối tới Cloudflare (không gọi thử địa chỉ vừa cấp, vì DNS của VPS sẽ nhớ "không tồn tại"). Chỉ chạy lại tunnel (tức là đổi địa chỉ) khi cloudflared tự thoát hoặc `/api/health` qua tunnel hỏng HẲN (Cloudflare 530/1033) 3 lần liên tiếp, mỗi lần cách nhau 60 giây; một lần chập chờn hay log `Unregistered` không làm đổi gì. Trong lúc không có địa chỉ, Server kéo bù mỗi 30 giây; báo địa chỉ lên Worker lỗi thì tự thử lại sau 5/10/20/40/60 giây. cloudflared chạy bằng giao thức http2 (TCP 7844, qua được nhiều VPS chặn UDP); lần nào không nối được tới Cloudflare trong 60 giây thì Server bỏ và lần sau thử quic (ép cố định bằng `OCEAN_TUNNEL_PROTOCOL=http2|quic`). Lỗi/cảnh báo của cloudflared được ghi vào `server.log` với tiền tố `cloudflared:` | Trang Cài đặt (`#setup`) và nhãn **Tunnel** ở đầu trang chính hiện đúng trạng thái: đang tạo / thông (kèm độ trễ) / đã rớt (kèm địa chỉ cũ và lý do, số lần chạy lại). Nếu cứ chạy lại liên tục: xem `tunnel:` trong log (cloudflared không chạy được, mạng chặn UDP/TCP 7844) hoặc dùng Named Tunnel + `OCEAN_PUBLIC_URL` |
| Tín hiệu chỉ tới sau vài chục giây | Worker chưa biết địa chỉ VPS (Quick Tunnel mới) → đi đường kéo bù | Bình thường (Quick Tunnel mới báo địa chỉ xong là kéo bù ngay); chỉ giảm `OCEAN_POLL_SEC` nếu thật cần, mỗi lần giảm là tốn thêm request Worker |

## Terminal nào đang chết, lỗi gì (0.2.4)
Trang Cài đặt → mục **Terminal** (hoặc trang Worker → tab **Terminal**): mỗi terminal một thẻ ghi đang nối hay mất kết nối từ bao giờ, bản EA, số lần rớt 24 giờ và lỗi đang gặp kèm cách sửa. EA không gửi được lỗi `Gateway loi ... err=5203` lên (đường tới Gateway đã đứt) nên bảng suy ra nguyên nhân: Gateway tắt, đường cổng 80 của MT4 hỏng, mọi terminal cùng mất, hay chỉ riêng terminal đó (MT tắt/treo, EA gỡ khỏi chart, Algo Trading tắt, thiếu Allow WebRequest). Terminal không dùng nữa: đợi mất kết nối ≥ 60 giây rồi bấm **Xóa terminal** (đang nối thì không xóa được); bản cài cũng tự gỡ terminal im lặng quá 7 ngày (đổi ở cùng mục, 0 = tắt). EA nối lại thì terminal tự hiện lại. Code: `src/server/term-health.ts`, `src/shared/term-health.ts`, `worker/src/terms.ts`.

## MT4 (cổng 80)
**Từ 0.2.3: tự kiểm và tự sửa.** Trang Cài đặt (`#setup`, bước 3, mục **Dùng MT4?**) có nút **Kiểm tra kết nối MT4**, **Sửa ngay** và **Debug**, cùng công tắc **Tự sửa khi đường cổng 80 hỏng** (mặc định bật). Code: `src/server/mt4-port.ts`, route `/api/mt4port` (chỉ từ chính VPS).
- Kiểm tra gọi thử `http://127.0.0.1/v1/status` (đúng đường MT4 dùng) và `http://127.0.0.1:<cổng Gateway>/v1/status`, đọc `netsh interface portproxy show v4tov4`, `netstat -ano -p TCP` (chỉ dòng cổng 80/Gateway) và dịch vụ IP Helper (`Win32_Service iphlpsvc`, cùng tên chương trình/dịch vụ của PID giữ cổng 80). Đọc được Windows mọi ngôn ngữ (không dựa vào chữ "LISTENING").
- Phân biệt: Gateway tắt (`gateway_down` → `Start-ScheduledTask 'Ocean Relay Gateway'`), Gateway không mở được cổng (`gateway_port_error` → đổi cổng ở Nâng cao), IP Helper dừng/Disabled (`svc_stopped`/`svc_disabled` → `sc.exe config iphlpsvc start= auto`, `Start-Service iphlpsvc`), chưa có rule (`rule_missing` → add), rule trỏ cổng cũ (`rule_wrong_target` → delete + add), cổng 80 bị chương trình khác giữ (`port_busy`, nêu tên, ví dụ PID 4 = HTTP.sys/IIS; KHÔNG tự sửa), rule có mà không thông (`rule_dead` → delete, `Restart-Service iphlpsvc -Force`, add, restart lần nữa: đúng cách đã sửa tay ngày 2026-12-31 trên Windows Server 2012 R2).
- Sửa ngay: Server chẩn đoán lại rồi chạy đúng kế hoạch của lỗi vừa thấy; giao diện không gửi lệnh nào. Mỗi bước và đầu ra ghi vào `server.log` (`MT4 cổng 80: ...`). Xong kiểm lại và báo thông/chưa.
- Tự sửa: chỉ khi máy dùng MT4 (đã thấy terminal MT4 hoặc từng có rule cổng 80). Cứ 2 phút gọi thử cổng 80 (không chạy lệnh Windows nào khi thông); hỏng thì chẩn đoán, tự sửa các lỗi chắc chắn của đường chuyển cổng, tối đa 15 phút một lần, hỏng 3 lần liền thì ngừng tới khi bấm Kiểm tra/Sửa. Rule mất mà 7 ngày không thấy MT4 thì chỉ báo, không tự thêm lại (có thể bạn tự gỡ).
- Debug: hiện đầu ra thô của mọi lệnh để chép. Gói chẩn đoán (`/api/diag`) có thêm phần `live.mt4_port`.
- Việc vẫn phải làm tay trong MT4: Allow WebRequest `http://127.0.0.1` và `InpGateway=http://127.0.0.1`.

Làm bằng tay (bản cũ, hoặc khi muốn tự chạy lệnh):
MT4 báo `err=5200` (địa chỉ URL không hợp lệ) khi `InpGateway` có cổng. Cho Windows chuyển cổng 80 sang cổng Gateway rồi dùng địa chỉ không cổng trong MT4. Làm trên VPS, PowerShell hoặc CMD chạy bằng Administrator (đổi `47860` nếu Gateway dùng cổng khác):
```
netstat -ano | findstr "127.0.0.1:80 "
netsh interface portproxy add v4tov4 listenaddress=127.0.0.1 listenport=80 connectaddress=127.0.0.1 connectport=47860
netsh interface portproxy show all
```
- Lệnh 1 không in gì = cổng 80 còn trống. Có kết quả = chương trình khác (IIS, nginx...) đang giữ, cần giải phóng trước.
- Lệnh 3 phải có dòng `127.0.0.1  80  127.0.0.1  47860`. Mở `http://127.0.0.1/v1/status` (không cổng) phải ra `{"ok":true,...}`.
- MT4 › Tools › Options › Expert Advisors › Allow WebRequest: thêm `http://127.0.0.1` (không cổng, không dấu `/` cuối).
- Input EA: `InpGateway=http://127.0.0.1`, bấm OK hoặc gắn lại EA. Experts hết báo lỗi, trang Cài đặt báo terminal online.
- Rule được giữ sau khi khởi động lại VPS (cần dịch vụ IP Helper). Gỡ: `netsh interface portproxy delete v4tov4 listenaddress=127.0.0.1 listenport=80`.
- Nếu đổi cổng Gateway thì chạy lại lệnh add với cổng mới. Trang Cài đặt (`#setup`, bước 3, mục "Dùng MT4?") có sẵn các lệnh này kèm nút Chép.

## Dọn log/tín hiệu trên Worker
Admin vào trang quản lý → tab **Tín hiệu → Dọn dẹp tín hiệu**: chọn thời gian Worker tự giữ lại (7 ngày / 1 tháng / 3 tháng / tùy chọn / không tự xóa) hoặc xóa ngay (giữ N ngày gần nhất, theo khoảng ngày, xóa hết). Chi tiết: [worker/README.md](worker/README.md). Dòng "Lần dọn gần nhất" ở đó cho biết cron đã chạy chưa; nếu luôn là "Chưa chạy lần nào" sau hơn một ngày, kiểm tra Cloudflare Dashboard → Workers & Pages → `ocean-relay` → Settings → Triggers có cron `0 20 * * *` (cần chạy lại workflow Deploy Worker).

## Tự cập nhật bộ cài
- Server hỏi GitHub Releases mỗi 6 giờ (mặc định; trang Cài đặt › **Cập nhật phần mềm** đổi được 1/3/6/12/24/168 giờ hoặc Tắt, có nút **Kiểm tra ngay** và **Cập nhật ngay**). Chỉ nhận tag `server-vX.Y.Z` đã phát hành (không nháp, không thử nghiệm).
- Có bản mới: tải `OceanRelay-Setup.exe` về `C:\ProgramData\OceanRelay\updates`, chỉ từ `github.com/<kho>/releases/download/...` qua HTTPS, so SHA-256 với `SHA256SUMS.txt` (và digest GitHub). Sai là bỏ.
- Chờ lúc rảnh (không có tín hiệu nào trong 60 giây, chờ tối đa 30 phút rồi để lần sau), rồi giao cho tác vụ SYSTEM **Ocean Relay Updater** (`scripts\update-apply.ps1`): sao lưu bản đang chạy vào `updates\backup`, chạy bộ cài `/VERYSILENT`, đợi `/api/health` báo đúng phiên bản mới và Gateway chạy. Không được thì cài lại bản cũ từ bản sao lưu, và Server không tự cài lại bản đó nữa (bấm Cập nhật ngay nếu muốn thử lại).
- Giữ nguyên `server.env`, `settings.json`, `ocean.db`, mã kết nối, cổng. Server và Gateway tắt khoảng 1-2 phút; tín hiệu trong lúc đó được kéo bù từ Worker khi Server lên lại (còn trong `OCEAN_MAX_AGE_SEC`).
- Nhật ký: `logs\update.log` (từng bước), `logs\update-setup.log` (bộ cài), `logs\update-rollback.log` (khi phải khôi phục).
- Máy đang chạy bản chưa có tính năng này phải cài bản mới bằng tay **một lần**; từ đó trở đi tự cập nhật.

### Lỗi "Cần quyền Administrator/SYSTEM" khi cập nhật từ 0.1.5 (sửa ở 0.1.6)
Bản 0.1.5 trở về trước kiểm quyền bằng tên tài khoản `Administrator` thay vì nhóm Administrators. Server và trình cập nhật chạy bằng SYSTEM nên luôn bị từ chối (trên mọi Windows, không riêng Windows Server 2012 R2), và PowerShell in lỗi theo bảng mã OEM nên chữ Việt thành `?` (`C?n quy?n Administrator/SYSTEM`). Từ 0.1.6: kiểm theo SID (SYSTEM `S-1-5-18`, nhóm Administrators `S-1-5-32-544`), lỗi ghi kèm dòng ASCII để trang Cài đặt hiện đúng chữ, bỏ hàm cần .NET 4.6 (`ToUnixTimeMilliseconds`, 2012 R2 gốc chỉ có .NET 4.5).

Máy đang chạy 0.1.5 không tự lên 0.1.6 được (trình cập nhật nằm trong bản 0.1.5), nên làm tay **đúng một lần**, không cần tải repo hay gỡ bản cũ. Dữ liệu, mã kết nối, cổng, khóa EA giữ nguyên. Mở PowerShell bằng quyền Administrator (chuột phải > Run as administrator), dán từng dòng:

Cách A, dùng tệp Server đã tải và kiểm SHA-256 sẵn (trước đó bấm **Kiểm tra ngay** rồi **Cập nhật ngay** ở trang Cài đặt; báo lại lỗi trên là đúng, tệp vẫn đã nằm trong `updates`):
```powershell
$u = "$env:ProgramData\OceanRelay\updates"
$job = Get-Content "$u\job.json" -Raw -Encoding UTF8 | ConvertFrom-Json
"Ban se cai: $($job.version)   tep: $($job.setup)"
$got = (Get-FileHash -LiteralPath $job.setup -Algorithm SHA256).Hash.ToLower()
if ($got -eq $job.sha256) { Start-Process -FilePath $job.setup -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', "/LOG=`"$u\manual-setup.log`"" -Wait; 'DA CAI XONG' } else { 'SHA-256 KHONG KHOP: KHONG CAI' }
(Invoke-RestMethod -UseBasicParsing "http://127.0.0.1:$($job.port)/api/health").version
```
Dòng 2 lỗi "Cannot find path ... job.json" nghĩa là Server chưa tải bản mới: dùng cách B.

Cách B, tải thẳng từ GitHub Releases (đổi `0.1.6` nếu bản mới hơn; cổng 8090 là mặc định):
```powershell
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072
$ProgressPreference = 'SilentlyContinue'
$v = '0.1.6'
$d = "$env:ProgramData\OceanRelay\updates\manual"
New-Item -ItemType Directory -Force $d | Out-Null
$base = "https://github.com/tuannho0802/OceanVip-Indicator-Relay/releases/download/server-v$v"
Invoke-WebRequest -UseBasicParsing "$base/OceanRelay-Setup.exe" -OutFile "$d\OceanRelay-Setup.exe"
Invoke-WebRequest -UseBasicParsing "$base/SHA256SUMS.txt" -OutFile "$d\SHA256SUMS.txt"
$want = ((Get-Content "$d\SHA256SUMS.txt" | Where-Object { $_ -match 'OceanRelay-Setup\.exe' }) -split '\s+')[0]
$got = (Get-FileHash -LiteralPath "$d\OceanRelay-Setup.exe" -Algorithm SHA256).Hash.ToLower()
if ($want -and $got -eq $want.ToLower()) { Start-Process -FilePath "$d\OceanRelay-Setup.exe" -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', "/LOG=`"$d\setup.log`"" -Wait; 'DA CAI XONG' } else { 'SHA-256 KHONG KHOP: KHONG CAI' }
(Invoke-RestMethod -UseBasicParsing http://127.0.0.1:8090/api/health).version
```
Dòng `Invoke-WebRequest` báo "Could not create SSL/TLS secure channel": tải `OceanRelay-Setup.exe` và `SHA256SUMS.txt` bằng trình duyệt vào thư mục ở dòng 4 rồi chạy tiếp từ dòng 9.

Dòng cuối in `0.1.6` là xong. Bộ cài chạy khoảng 1-2 phút, Server và Gateway tắt trong lúc đó; tín hiệu được kéo bù từ Worker. Log bộ cài: `manual-setup.log` (cách A) hoặc `setup.log` (cách B). Từ 0.1.6 trở đi tự cập nhật như bình thường.

## Gỡ
`scripts\uninstall.ps1` gỡ tác vụ (cả Ocean Relay Updater), giữ dữ liệu.
