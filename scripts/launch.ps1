param(
  [switch]$NoBrowser,
  [switch]$Silent
)

$ErrorActionPreference = 'Stop'

$Port = if ($env:PORT -and ($env:PORT -match '^\d+$')) { [int]$env:PORT } else { 3456 }
$Url = "http://127.0.0.1:$Port"
$HealthUrl = "$Url/api/pool"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$DataDir = Join-Path $ProjectRoot 'data'
$PidFile = Join-Path $DataDir 'server.pid'
$StdoutLog = Join-Path $ProjectRoot 'server.log'
$StderrLog = Join-Path $ProjectRoot 'server.err.log'

function Show-Notice([string]$Message, [int]$Icon = 64, [int]$TimeoutSeconds = 0) {
  if ($Silent) { return }
  $ws = New-Object -ComObject WScript.Shell
  [void]$ws.Popup($Message, $TimeoutSeconds, '天才证明器', $Icon)
}

function Test-ServerReady {
  try {
    $req = [System.Net.HttpWebRequest]::Create($HealthUrl)
    $req.Method = 'GET'
    $req.Proxy = $null
    $req.KeepAlive = $false
    $req.Timeout = 1500
    $req.ReadWriteTimeout = 1500
    $resp = $req.GetResponse()
    $ok = ([int]$resp.StatusCode -eq 200)
    $resp.Close()
    return $ok
  } catch {
    return $false
  }
}

function Test-PortInUse {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    $connected = $iar.AsyncWaitHandle.WaitOne(300, $false)
    if ($connected) {
      $client.EndConnect($iar)
      $client.Close()
      return $true
    }
    $client.Close()
    return $false
  } catch {
    return $false
  }
}

function Resolve-NodePath {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source)) {
    return $cmd.Source
  }
  $candidates = @(
    'C:\Program Files\nodejs\node.exe',
    'C:\Program Files (x86)\nodejs\node.exe',
    (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
  )
  foreach ($path in $candidates) {
    if ($path -and (Test-Path $path)) {
      return $path
    }
  }
  return $null
}

# 1. If already running, open browser directly
if (Test-ServerReady) {
  if (-not $NoBrowser) {
    Start-Process $Url
  }
  exit 0
}

# 2. Check if port is occupied by another service
if (Test-PortInUse) {
  Show-Notice "端口 $Port 已被其他程序占用，无法启动天才证明器。`n请先关闭占用端口的程序，或设置环境变量 PORT 后重试。" 48 0
  exit 1
}

# 3. Locate Node.js
$NodeExe = Resolve-NodePath
if (-not $NodeExe) {
  Show-Notice "未检测到 Node.js（需要 Node.js >= 18）。`n请先安装 Node.js 后再启动天才证明器。" 16 0
  exit 1
}

# 4. Start Node.js server silently in the background
if (-not (Test-Path $DataDir)) {
  New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
}

$proc = Start-Process -FilePath $NodeExe `
  -ArgumentList 'server.js' `
  -WorkingDirectory $ProjectRoot `
  -WindowStyle Hidden `
  -RedirectStandardOutput $StdoutLog `
  -RedirectStandardError $StderrLog `
  -PassThru

Set-Content -Path $PidFile -Value $proc.Id -Encoding Ascii

# 5. Wait until server responds on HTTP
$ready = $false
for ($i = 0; $i -lt 50; $i++) {
  if ($proc.HasExited) {
    break
  }
  if (Test-ServerReady) {
    $ready = $true
    break
  }
  Start-Sleep -Milliseconds 200
}

if (-not $ready) {
  $errDetail = ''
  if (Test-Path $StderrLog) {
    $errDetail = (Get-Content -Path $StderrLog -Tail 8 -ErrorAction SilentlyContinue) -join "`n"
  }
  if (-not $errDetail -and (Test-Path $StdoutLog)) {
    $errDetail = (Get-Content -Path $StdoutLog -Tail 8 -ErrorAction SilentlyContinue) -join "`n"
  }
  $msg = "天才证明器服务启动失败或超时。`n请查看日志文件：$StderrLog"
  if ($errDetail) {
    $msg += "`n`n错误摘要：`n$errDetail"
  }
  Show-Notice $msg 16 0
  exit 1
}

if (-not $NoBrowser) {
  Start-Process $Url
}
exit 0
