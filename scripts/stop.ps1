param(
  [switch]$Silent
)

$ErrorActionPreference = 'SilentlyContinue'

$Port = if ($env:PORT -and ($env:PORT -match '^\d+$')) { [int]$env:PORT } else { 3456 }
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$DataDir = Join-Path $ProjectRoot 'data'
$PidFile = Join-Path $DataDir 'server.pid'

function Show-Notice([string]$Message, [int]$Icon = 64, [int]$TimeoutSeconds = 3) {
  if ($Silent) { return }
  $ws = New-Object -ComObject WScript.Shell
  [void]$ws.Popup($Message, $TimeoutSeconds, '天才证明器', $Icon)
}

$targetPids = New-Object System.Collections.Generic.HashSet[int]

# 1. Check recorded PID file
if (Test-Path $PidFile) {
  $rawPid = (Get-Content -Path $PidFile -Raw).Trim()
  if ($rawPid -match '^\d+$') {
    $pidNum = [int]$rawPid
    $p = Get-Process -Id $pidNum -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -eq 'node') {
      [void]$targetPids.Add($pidNum)
    }
  }
}

# 2. Check node.exe listening on the configured port (handles manual npm start too)
$conns = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $conns) {
  $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
}
foreach ($c in $conns) {
  $pidNum = [int]$c.OwningProcess
  if ($pidNum -gt 0) {
    $p = Get-Process -Id $pidNum -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -eq 'node') {
      $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $pidNum" -ErrorAction SilentlyContinue
      if (-not $cim -or ($cim.CommandLine -match 'server\.js')) {
        [void]$targetPids.Add($pidNum)
      }
    }
  }
}

$stoppedPids = @()
foreach ($pidNum in $targetPids) {
  try {
    Stop-Process -Id $pidNum -Force -ErrorAction Stop
    $stoppedPids += $pidNum
  } catch {
    # Process may have already exited
  }
}

if (Test-Path $PidFile) {
  Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
}

if ($stoppedPids.Count -gt 0) {
  Show-Notice ("天才证明器后台服务已停止（PID: " + ($stoppedPids -join ', ') + "）。") 64 3
} else {
  Show-Notice '天才证明器后台服务当前未在运行。' 64 3
}
exit 0
