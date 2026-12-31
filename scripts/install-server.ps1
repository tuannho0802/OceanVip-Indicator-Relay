# Cài OCEAN Relay Server thành tác vụ chạy lúc khởi động máy (Windows, PowerShell Administrator).
# Cài MỘT LẦN cho người dùng cuối: Server + Gateway + EA. Không cần nhập gì lúc cài: xong mở trang Cài đặt trong trình duyệt
# (http://127.0.0.1:<cổng>/#setup) dán mã kết nối do chủ Worker gửi; sau này vào lại đó để đổi, không cần cài lại.
# -ConnectCode / -Accounts chỉ để cài tự động (không bắt buộc).
# Dùng: .\install-server.ps1 [-ConnectCode ocean1.xxxx] [-Accounts 900001,900002] [-Port 8090] [-InstallDir ...] [-NoGateway] [-SymbolMap XAUUSD=XAUUSDm] [-Tfs M3,M15 (trống = mọi khung)] [-GatewayPort 47860]
# -GatewayPort: cổng cục bộ cho EA (mặc định 47860, không phải 47800 để khỏi đụng Gateway khác cùng VPS). Đổi sau này ở trang Cài đặt.
param(
  [string]$InstallDir = "$env:ProgramFiles\OceanRelay", [int]$Port = 8090,
  [string]$ConnectCode = '', [string]$Accounts = '', [string]$WebhookKey = '',
  [switch]$NoGateway, [string]$SymbolMap = '', [string]$Tfs = '', [int]$GatewayPort = 0
)
$ErrorActionPreference = 'Stop'
# Kiểm quyền theo SID (S-1-5-18 = SYSTEM, S-1-5-32-544 = nhóm Administrators đã nâng quyền), không theo tên tài khoản: đúng cả khi admin
# bị đổi tên và khi chạy bằng SYSTEM; dùng được trên PowerShell 4 (Windows Server 2012 R2).
$me = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ($me.User.Value -eq 'S-1-5-18' -or (New-Object Security.Principal.WindowsPrincipal $me).IsInRole((New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-544')))) { throw 'Hãy chạy PowerShell bằng quyền Administrator (chuột phải > Run as administrator).' }
$src = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path "$src\dist\server.mjs")) { throw "Không thấy $src\dist\server.mjs. Hãy chạy từ gói đã build (npm run pack)." }
$node = if (Test-Path "$src\node.exe") { "$src\node.exe" } else { (Get-Command node -ErrorAction Stop).Source }
$env:NODE_SKIP_PLATFORM_CHECK = '1'
$ver = [version](& $node -p "process.versions.node")
if ($ver -lt [version]'22.13.0') { throw "Cần Node 22.13 trở lên (đang là $ver)." }

. "$PSScriptRoot\port-lib.ps1"
# Dừng bản cũ trước khi ghi đè (nâng cấp tại chỗ). Chỉ dừng Server của OCEAN (nằm trong thư mục cài này), không đụng tiến trình node khác cùng máy.
Stop-ScheduledTask -TaskName 'Ocean Relay Server' -ErrorAction SilentlyContinue
Stop-OceanProcesses $InstallDir 'server.mjs'

New-Item -ItemType Directory -Force $InstallDir, "$env:ProgramData\OceanRelay\logs" | Out-Null
Copy-Retry "$src\dist" $InstallDir -Recurse
Copy-Retry "$src\web" $InstallDir -Recurse
Copy-Retry "$src\scripts\init-env.ps1" $InstallDir
# Kèm scripts/ea/docs vào thư mục cài: gỡ tác vụ, cài Gateway, kiểm tra VPS và lấy EA đều chạy từ đây (cả khi gỡ bằng bộ cài).
foreach ($d in 'scripts', 'ea', 'docs') { if (Test-Path "$src\$d") { Copy-Retry "$src\$d" $InstallDir -Recurse } }
Copy-Retry $node "$InstallDir\node.exe"
# Dữ liệu và log: chỉ SYSTEM + Administrators.
icacls "$env:ProgramData\OceanRelay" /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
# Cổng Gateway: tham số > trang Cài đặt (settings.json) > OCEAN_GW_PORT cũ trong server.env. Chưa ai đặt thì tự dò: 47860 bận (ví dụ AZ Sentinel)
# thì lấy cổng rảnh kế tiếp và ghi vào server.env để Server + Gateway + EA thống nhất.
if (-not $NoGateway -and $GatewayPort -le 0) {
  $known = 0
  try { $sj0 = Get-Content "$env:ProgramData\OceanRelay\settings.json" -Raw -ErrorAction Stop | ConvertFrom-Json; if ($sj0.gatewayPort) { $known = [int]$sj0.gatewayPort } } catch { }
  if ($known -le 0 -and (Test-Path "$InstallDir\server.env")) {
    $l0 = Get-Content "$InstallDir\server.env" | Where-Object { $_ -match '^OCEAN_GW_PORT=\d+' } | Select-Object -First 1
    if ($l0) { $known = [int](($l0 -replace '^OCEAN_GW_PORT=', '').Trim()) }
  }
  if ($known -le 0) {
    $auto = Get-FreeGatewayPort 47860 $InstallDir @($Port)
    if ($auto -ne 47860) { $GatewayPort = $auto; Write-Host "Cổng 47860 đang bị chương trình khác dùng: tự chọn cổng Gateway $auto (đổi được ở trang Cài đặt)." -ForegroundColor Yellow }
  }
}
& "$InstallDir\init-env.ps1" -Dir $InstallDir -Port $Port -ConnectCode $ConnectCode -Accounts $Accounts -WebhookKey $WebhookKey -GatewayPort $GatewayPort

@'
@echo off
rem Trình giám sát: chạy OCEAN Relay Server, nếu thoát (lỗi, cập nhật) thì bật lại sau 5 giây.
set "NODE_SKIP_PLATFORM_CHECK=1"
cd /d "%~dp0"
set "OCEAN_ENV_FILE=%~dp0server.env"
:loop
"%~dp0node.exe" --disable-warning=ExperimentalWarning "%~dp0dist\server.mjs"
ping -n 6 127.0.0.1 >nul
goto loop
'@ | Set-Content -Encoding ASCII "$InstallDir\run-server.cmd"

$name = 'Ocean Relay Server'
Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
$action = New-ScheduledTaskAction -Execute "$InstallDir\run-server.cmd" -WorkingDirectory $InstallDir
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $name -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $name

Write-Host "Đang chờ Server lên..."
$up = $false
for ($i = 0; $i -lt 40 -and -not $up; $i++) {
  try { if ((Invoke-RestMethod -UseBasicParsing -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2).status -eq 'ok') { $up = $true } } catch { }
  if (-not $up) { Start-Sleep -Seconds 1 }
}
if ($up) { Write-Host "OK: http://127.0.0.1:$Port  (giao diện công khai, không đăng nhập)" }
else { Write-Host "CHƯA LÊN sau 40 giây. Xem log: $env:ProgramData\OceanRelay\logs\server.log" }
if ($up) {
  if ($ConnectCode -eq '') { Write-Host "`n>>> VIỆC TIẾP THEO: mở http://127.0.0.1:$Port/#setup trong trình duyệt và dán mã kết nối (có thể đổi lại bất cứ lúc nào)." }
  else { Write-Host "Đã kết nối bằng mã kết nối. Cần đổi tài khoản/mã sau này: http://127.0.0.1:$Port/#setup" }
}
Write-Host "Cấu hình + khóa: $InstallDir\server.env  |  Lệnh xem địa chỉ: `"$InstallDir\node.exe`" `"$InstallDir\dist\server.mjs`" info"

# Gateway cùng máy MT5: dùng đúng khóa EA vừa sinh, người dùng không phải nhập gì thêm.
if (-not $NoGateway) {
  $eaKey = ((Get-Content "$InstallDir\server.env" | Where-Object { $_ -match '^OCEAN_EA_KEY=' }) -replace '^OCEAN_EA_KEY=', '').Trim()
  # Cổng Gateway phải khớp cổng Server sẽ báo cho Gateway: tham số > trang Cài đặt (settings.json) > OCEAN_GW_PORT trong server.env > mặc định.
  $gwPort = $GatewayPort
  if ($gwPort -le 0) {
    try { $sj = Get-Content "$env:ProgramData\OceanRelay\settings.json" -Raw -ErrorAction Stop | ConvertFrom-Json; if ($sj.gatewayPort) { $gwPort = [int]$sj.gatewayPort } } catch { }
  }
  if ($gwPort -le 0) {
    $l = Get-Content "$InstallDir\server.env" | Where-Object { $_ -match '^OCEAN_GW_PORT=\d+' } | Select-Object -First 1
    if ($l) { $gwPort = [int](($l -replace '^OCEAN_GW_PORT=', '').Trim()) }
  }
  & "$src\scripts\install-gateway.ps1" -ServerUrl "http://127.0.0.1:$Port" -EaKey $eaKey -Tfs $Tfs -SymbolMap $SymbolMap -Port $gwPort
}
