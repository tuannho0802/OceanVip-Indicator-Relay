# Gỡ tác vụ OCEAN Relay (giữ nguyên dữ liệu trong C:\ProgramData\OceanRelay).
foreach ($n in 'Ocean Relay Server', 'Ocean Relay Gateway', 'Ocean Relay Updater') {
  Stop-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $n -Confirm:$false -ErrorAction SilentlyContinue
}
# Vòng giám sát (run-server.cmd, run-gateway.cmd) tắt trước, không thì nó bật node.exe lại sau 5 giây.
Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" | Where-Object { $_.CommandLine -match 'OceanRelay[^\\]*\\run-(server|gateway)\.cmd' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -match 'OceanRelayGateway|OceanRelay.*server\.mjs' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
$cf = Join-Path $(if ($env:ProgramData) { $env:ProgramData } else { 'C:\ProgramData' }) 'OceanRelay\cloudflared.exe'
Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" | Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -ieq $cf) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Write-Host 'Đã gỡ tác vụ. Xóa thư mục cài tay nếu không cần nữa.'
