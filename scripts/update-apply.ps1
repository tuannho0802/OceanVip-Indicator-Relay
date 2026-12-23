# Trình cập nhật OCEAN Relay. Server gọi khi đã tải bộ cài mới và kiểm SHA-256 (src/server/updater.ts). Hai chế độ:
#   -Mode Launch -Job <job.json>: chép script này sang <dữ liệu>\updates rồi tạo tác vụ SYSTEM "Ocean Relay Updater" chạy -Mode Apply
#       và thoát ngay. Dùng tác vụ riêng vì bộ cài sẽ dừng tác vụ "Ocean Relay Server" (và mọi tiến trình con của nó).
#   -Mode Apply -Job <job.json>: sao lưu bản đang chạy, chạy bộ cài im lặng, đợi Server mới báo đúng phiên bản.
#       Server mới không lên (hoặc Gateway không chạy) thì cài lại bản cũ từ bản sao lưu bằng chính install-server.ps1 cũ.
# Kết quả ghi vào <dữ liệu>\updates\result.json (Server đọc khi lên), nhật ký ở <dữ liệu>\logs\update.log.
# Không đụng tới server.env, settings.json, ocean.db: bộ cài giữ nguyên chúng như khi nâng cấp tay.
param(
  [ValidateSet('Launch', 'Apply')][string]$Mode = 'Apply',
  [Parameter(Mandatory)][string]$Job
)
$ErrorActionPreference = 'Stop'
$TaskName = 'Ocean Relay Updater'
$env:NODE_SKIP_PLATFORM_CHECK = '1'
# Server đọc stderr của chế độ Launch. Windows PowerShell ghi stderr theo bảng mã OEM của máy (437/850...), chữ Việt thành "?":
# đặt UTF-8 nếu được, và lỗi của chính script còn ghi kèm một dòng chỉ gồm ký tự ASCII (OCEAN-ERROR: "...\uXXXX...") để Server giải lại.
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }
function Write-OceanError([string]$m) {
  $sb = New-Object Text.StringBuilder
  foreach ($c in $m.ToCharArray()) {
    $n = [int]$c
    if ($n -lt 32 -or $n -gt 126 -or $c -eq '"' -or $c -eq '\') { [void]$sb.Append('\u' + $n.ToString('x4')) } else { [void]$sb.Append($c) }
  }
  [Console]::Error.WriteLine('OCEAN-ERROR: "' + $sb.ToString() + '"')
}
# Quyền: so theo SID, không theo tên. Bản 0.1.5 gọi IsInRole với chuỗi "Administrator": đó là tài khoản người dùng tên Administrator, không phải nhóm
# Administrators, chỉ đúng khi đăng nhập bằng đúng tài khoản đó, sai với SYSTEM (Server chạy bằng SYSTEM) và với admin đổi tên.
# S-1-5-18 = SYSTEM, S-1-5-32-544 = nhóm Administrators (đã nâng quyền). Chạy được trên PowerShell 4/.NET 4.5 (Windows Server 2012 R2).
function Test-OceanAdmin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  if ($id.User -and $id.User.Value -eq 'S-1-5-18') { return $true }
  return (New-Object Security.Principal.WindowsPrincipal $id).IsInRole((New-Object Security.Principal.SecurityIdentifier 'S-1-5-32-544'))
}
# Mốc thời gian mili giây (không dùng DateTimeOffset.ToUnixTimeMilliseconds: cần .NET 4.6, 2012 R2 gốc chỉ có 4.5).
function Get-UnixMs { return [long](([DateTime]::UtcNow - (New-Object DateTime 1970, 1, 1, 0, 0, 0, ([DateTimeKind]::Utc))).TotalMilliseconds) }
$upd = $null

try {
  if (-not (Test-OceanAdmin)) { throw "Trình cập nhật phải chạy bằng SYSTEM hoặc quyền Administrator (đang là $([Security.Principal.WindowsIdentity]::GetCurrent().Name))." }

  # Đọc và kiểm job.json: phải nằm trong <dữ liệu>\updates của chính nó, bộ cài cũng phải nằm trong đó (thư mục chỉ SYSTEM + Administrators ghi được).
  $jobPath = (Resolve-Path -LiteralPath $Job).Path
  $j = Get-Content -Raw -Encoding UTF8 -LiteralPath $jobPath | ConvertFrom-Json
  foreach ($k in 'version', 'from', 'setup', 'sha256', 'installDir', 'dataDir', 'port') { if (-not $j.$k) { throw "job.json thiếu $k" } }
  if ($j.version -notmatch '^\d+\.\d+\.\d+$' -or $j.from -notmatch '^\d+\.\d+\.\d+$') { throw 'job.json: phiên bản không hợp lệ' }
  if ($j.sha256 -notmatch '^[0-9a-f]{64}$') { throw 'job.json: SHA-256 không hợp lệ' }
  $updDir = [IO.Path]::GetFullPath((Join-Path $j.dataDir 'updates'))
  if ([IO.Path]::GetDirectoryName($jobPath) -ine $updDir) { throw "job.json phải nằm trong $updDir" }
  $upd = $updDir
  $setup = [IO.Path]::GetFullPath($j.setup)
  if ([IO.Path]::GetDirectoryName($setup) -ine $upd -or $setup -notmatch '\\OceanRelay-Setup-[0-9.]+\.exe$') { throw "Bộ cài phải nằm trong $upd" }
  $inst = [IO.Path]::GetFullPath($j.installDir)
  if (-not (Test-Path -LiteralPath (Join-Path $inst 'run-server.cmd'))) { throw "Không thấy bản cài ở $inst" }
  $port = [int]$j.port
  $gwDir = if ($j.gatewayDir) { [IO.Path]::GetFullPath($j.gatewayDir) } else { '' }

  if ($Mode -eq 'Launch') {
    $self = Join-Path $upd 'update-apply.ps1'
    if ($PSCommandPath -ine $self) { Copy-Item -LiteralPath $PSCommandPath -Destination $self -Force }
    $argList = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$self`" -Mode Apply -Job `"$jobPath`""
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argList -WorkingDirectory $upd
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 40) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $TaskName -Action $action -Principal $principal -Settings $settings -Description 'OCEAN Relay: cài bản mới đã kiểm SHA-256 (Server tự tạo khi cập nhật)' -Force | Out-Null
    Start-ScheduledTask -TaskName $TaskName
    exit 0
  }
} catch {
  $msg = $_.Exception.Message
  Write-OceanError $msg
  # Chế độ Apply chạy trong tác vụ, không ai đọc stderr: ghi luôn result.json để Server báo lỗi ngay thay vì chờ 20 phút.
  if ($Mode -eq 'Apply' -and $upd) {
    try {
      $o = [ordered]@{ from = [string]$j.from; to = [string]$j.version; at = (Get-UnixMs); result = 'failed'; message = "Lỗi trình cập nhật: $msg" }
      $o | ConvertTo-Json | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $upd 'result.json')
    } catch { }
  }
  exit 1
}

# ---------------- Mode Apply ----------------
$logDir = Join-Path $j.dataDir 'logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir 'update.log'
function Log([string]$m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m" | Add-Content -Encoding UTF8 -LiteralPath $log }
function Write-Result([string]$result, [string]$msg) {
  $o = [ordered]@{ from = $j.from; to = $j.version; at = (Get-UnixMs); result = $result; message = $msg }
  $tmp = Join-Path $upd 'result.json.tmp'
  $o | ConvertTo-Json | Set-Content -Encoding UTF8 -LiteralPath $tmp
  Move-Item -LiteralPath $tmp (Join-Path $upd 'result.json') -Force
  Log "KẾT QUẢ $($j.from) -> $($j.version): $result $msg"
}
function Get-Health {
  try { return Invoke-RestMethod -UseBasicParsing -Uri "http://127.0.0.1:$port/api/health" -TimeoutSec 3 } catch { return $null }
}
# Đợi Server trả đúng phiên bản (và Gateway đang chạy nếu máy có Gateway). Trả '' nếu ổn, không thì lý do.
function Wait-Healthy([string]$want, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  $seen = ''
  while ((Get-Date) -lt $deadline) {
    $h = Get-Health
    if ($h -and $h.status -eq 'ok') {
      $seen = [string]$h.version
      if ($seen -eq $want) {
        if (-not $gwDir -or -not (Test-Path -LiteralPath (Join-Path $gwDir 'gateway.mjs'))) { return '' }
        $t = Get-ScheduledTask -TaskName 'Ocean Relay Gateway' -ErrorAction SilentlyContinue
        if (-not $t -or $t.State -eq 'Running') { return '' }
      }
    }
    Start-Sleep -Seconds 2
  }
  if ($seen -and $seen -ne $want) { return "Server đang chạy bản $seen thay vì $want" }
  if ($seen -eq $want) { return 'Gateway không chạy sau khi cài' }
  return "Server không trả lời /api/health sau $seconds giây"
}

# Hỏng: cài lại bản cũ từ bản sao lưu bằng chính install-server.ps1 của bản cũ (dừng tiến trình, chép, đăng ký tác vụ, Gateway, EA).
function Invoke-Rollback([string]$why) {
  Log "Cập nhật hỏng: $why. Khôi phục bản $($j.from)…"
  $rbArgs = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', "`"$(Join-Path $bk 'scripts\install-server.ps1')`"", '-InstallDir', "`"$inst`"", '-Port', "$port")
  if (-not $hadGateway) { $rbArgs += '-NoGateway' }
  $rbLog = Join-Path $logDir 'update-rollback.log'
  $rb = Start-Process -FilePath 'powershell.exe' -ArgumentList $rbArgs -PassThru -RedirectStandardOutput $rbLog -RedirectStandardError "$rbLog.err"
  if (-not $rb.WaitForExit(15 * 60 * 1000)) { try { $rb.Kill() } catch { } }
  $back = Wait-Healthy $j.from 120
  if (-not $back) { Write-Result 'rolled_back' "$why. Đã quay lại bản $($j.from)."; exit 1 }
  Write-Result 'rollback_failed' "$why. Khôi phục bản $($j.from) cũng lỗi ($back): chạy lại bộ cài bản $($j.from) bằng tay, xem $rbLog."
  exit 2
}

$setupStarted = $false
$bk = Join-Path $upd 'backup'
$hadGateway = $false
# Chỉ một trình cập nhật chạy một lúc.
$lockFile = Join-Path $upd 'apply.lock'
try { $lock = [IO.File]::Open($lockFile, 'OpenOrCreate', 'ReadWrite', 'None') } catch { Log 'Trình cập nhật khác đang chạy, bỏ qua.'; exit 0 }

try {
  Log "Bắt đầu cập nhật $($j.from) -> $($j.version) (bộ cài $setup)"
  # 1. Kiểm lại SHA-256 ngay trước khi chạy (tệp có thể bị thay sau khi Server kiểm).
  $got = (Get-FileHash -Algorithm SHA256 -LiteralPath $setup).Hash.ToLower()
  if ($got -ne $j.sha256) { Write-Result 'failed' "SHA-256 bộ cài không khớp ($($got.Substring(0, 12))…), không cài."; exit 1 }

  # 2. Sao lưu bản đang chạy theo đúng bố cục gói phát hành (dist, web, scripts, ea, docs, node.exe) để cài lại được bằng install-server.ps1 cũ.
  if (Test-Path -LiteralPath $bk) { Remove-Item -LiteralPath $bk -Recurse -Force }
  New-Item -ItemType Directory -Force $bk | Out-Null
  foreach ($d in 'dist', 'web', 'scripts', 'ea', 'docs') { if (Test-Path -LiteralPath (Join-Path $inst $d)) { Copy-Item -LiteralPath (Join-Path $inst $d) -Destination (Join-Path $bk $d) -Recurse -Force } }
  Copy-Item -LiteralPath (Join-Path $inst 'node.exe') -Destination (Join-Path $bk 'node.exe') -Force
  if (-not (Test-Path -LiteralPath (Join-Path $bk 'scripts\install-server.ps1')) -or -not (Test-Path -LiteralPath (Join-Path $bk 'dist\server.mjs'))) {
    Write-Result 'failed' 'Không sao lưu được bản đang chạy, không cài để tránh mất đường lùi.'; exit 1
  }
  $hadGateway = $gwDir -and (Test-Path -LiteralPath (Join-Path $gwDir 'gateway.mjs'))
  Log "Đã sao lưu bản $($j.from) vào $bk"

  # 3. Chạy bộ cài im lặng. Bộ cài tự dừng Server/Gateway, chép đè, đăng ký lại tác vụ, giữ cổng, khóa và cài đặt.
  $setupLog = Join-Path $logDir 'update-setup.log'
  $setupStarted = $true
  $p = Start-Process -FilePath $setup -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCANCEL', '/SP-', "/LOG=`"$setupLog`"") -PassThru
  $null = $p.Handle # PowerShell 5: phải giữ handle thì ExitCode mới đọc được sau WaitForExit
  if (-not $p.WaitForExit(20 * 60 * 1000)) { try { $p.Kill() } catch { }; $why = 'Bộ cài chạy quá 20 phút' }
  else {
    Log "Bộ cài thoát mã $($p.ExitCode)"
    $why = if ($p.ExitCode -ne 0) { "Bộ cài thoát mã $($p.ExitCode)" } else { Wait-Healthy $j.version 180 }
  }

  if (-not $why) {
    Write-Result 'ok' ''
    Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue
    exit 0
  }

  Invoke-Rollback $why
} catch {
  $err = "Lỗi trình cập nhật: $($_.Exception.Message)"
  # Bộ cài đã chạy (có thể đã dừng Server) thì phải khôi phục; chưa chạy thì Server cũ vẫn đang chạy nguyên vẹn.
  if ($setupStarted) { try { Invoke-Rollback $err } catch { try { Write-Result 'rollback_failed' "$err. Khôi phục cũng lỗi: $($_.Exception.Message)" } catch { } } }
  else { try { Write-Result 'failed' $err } catch { } }
  exit 3
} finally {
  if ($lock) { $lock.Dispose() }
}
