$ErrorActionPreference = "SilentlyContinue"

function Get-FolderMB([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) { return $null }
  $sum = (Get-ChildItem -LiteralPath $path -Recurse -File | Measure-Object Length -Sum).Sum
  if ($null -eq $sum) { $sum = 0 }
  return [math]::Round($sum / 1MB, 1)
}

Write-Output "== Disk C: =="
$drive = Get-PSDrive C
Write-Output ("Used {0:N1} GB  Free {1:N1} GB" -f ($drive.Used / 1GB), ($drive.Free / 1GB))

Write-Output ""
Write-Output "== Downloads folders (MB, largest first) =="
Get-ChildItem -LiteralPath "C:\Users\ansh\Downloads" -Directory |
  ForEach-Object { [pscustomobject]@{ MB = (Get-FolderMB $_.FullName); Folder = $_.Name } } |
  Sort-Object MB -Descending |
  Format-Table -AutoSize | Out-String -Width 200

Write-Output "== Project subfolders (MB, largest first) =="
Get-ChildItem -LiteralPath "C:\Users\ansh\Downloads\New folder (6)" -Directory |
  ForEach-Object { [pscustomobject]@{ MB = (Get-FolderMB $_.FullName); Folder = $_.Name } } |
  Sort-Object MB -Descending |
  Format-Table -AutoSize | Out-String -Width 200

Write-Output "== Home dotfolders worth checking (MB) =="
foreach ($name in @(".subq", ".cache", ".npm", ".claude", ".agents", "AppData")) {
  $path = Join-Path $env:USERPROFILE $name
  if ($name -eq "AppData") {
    $target = Join-Path $path "Local"
    $mb = Get-FolderMB $target
    Write-Output ("{0,-12} {1,10} MB" -f "AppData\Local", $mb)
  } else {
    $mb = Get-FolderMB $path
    if ($null -ne $mb) { Write-Output ("{0,-12} {1,10} MB" -f $name, $mb) }
  }
}

Write-Output ""
Write-Output "== ~/.subq by project (MB, largest first) =="
Get-ChildItem -LiteralPath (Join-Path $env:USERPROFILE ".subq\sessions") -Directory |
  ForEach-Object {
    $count = (Get-ChildItem -LiteralPath $_.FullName -Directory).Count
    [pscustomobject]@{ MB = (Get-FolderMB $_.FullName); Sessions = $count; Project = $_.Name }
  } |
  Sort-Object MB -Descending |
  Format-Table -AutoSize | Out-String -Width 200

Write-Output "== ~/.subq other stores =="
foreach ($name in @("blobs", "spills", "sessions")) {
  $path = Join-Path $env:USERPROFILE ".subq\$name"
  $mb = Get-FolderMB $path
  if ($null -ne $mb) { Write-Output ("{0,-10} {1,10} MB" -f $name, $mb) }
}

Write-Output ""
Write-Output "== 15 largest sessions across all projects =="
Get-ChildItem -LiteralPath (Join-Path $env:USERPROFILE ".subq\sessions") -Directory |
  ForEach-Object {
    $project = $_.Name
    Get-ChildItem -LiteralPath $_.FullName -Directory | ForEach-Object {
      $mb = Get-FolderMB $_.FullName
      [pscustomobject]@{ MB = $mb; Project = $project; Session = $_.Name }
    }
  } |
  Sort-Object MB -Descending |
  Select-Object -First 15 |
  Format-Table -AutoSize | Out-String -Width 200
