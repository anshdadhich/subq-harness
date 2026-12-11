$ErrorActionPreference = "Stop"
$exe = "release\win-unpacked\SubQ Harness.exe"
$port = 3092

$env:SUBQ_DESKTOP_PORT = "$port"
$env:SUBQ_DESKTOP_CWD = (Get-Location).Path

$start = Get-Date
$proc = Start-Process -FilePath $exe -PassThru
$readyMs = $null
$deadline = $start.AddSeconds(40)
while ((Get-Date) -lt $deadline) {
  try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$port/api/state" -TimeoutSec 1
    if ($response.StatusCode -eq 200) { $readyMs = ((Get-Date) - $start).TotalMilliseconds; break }
  } catch {}
  Start-Sleep -Milliseconds 100
}

Start-Sleep -Seconds 2
$tree = Get-Process -Name "SubQ Harness" -ErrorAction SilentlyContinue
$rss = ($tree | Measure-Object WorkingSet64 -Sum).Sum
$cpu1 = ($tree | Measure-Object CPU -Sum).Sum
Start-Sleep -Seconds 3
$tree = Get-Process -Name "SubQ Harness" -ErrorAction SilentlyContinue
$cpu2 = ($tree | Measure-Object CPU -Sum).Sum

$idleCpu = [Math]::Round((($cpu2 - $cpu1) / 3) * 100, 1)
$size = (Get-ChildItem release\win-unpacked -Recurse -File | Measure-Object Length -Sum).Sum

Write-Output "server ready in ms: $([Math]::Round($readyMs, 0))"
Write-Output "processes: $($tree.Count)"
Write-Output "total rss mb: $([Math]::Round($rss / 1MB, 1))"
Write-Output "idle cpu percent: $idleCpu"
Write-Output "app size mb: $([Math]::Round($size / 1MB, 1))"

$asar = "release\win-unpacked\resources\app.asar"
if (Test-Path $asar) { Write-Output "app.asar mb: $([Math]::Round((Get-Item $asar).Length / 1MB, 1))" }

Get-Process -Name "SubQ Harness" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
