@echo off
setlocal EnableExtensions
cd /d "%~dp0"
set "MAPROOT=%~dp0"
set "MAPBAT=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=Get-Content -LiteralPath $env:MAPBAT; $i=0; while($i -lt $t.Count -and $t[$i] -ne '___KILLMAP_PS1___'){$i++}; if($i -ge $t.Count){ Write-Host 'kill_map.bat is missing its script.'; exit 1 }; $s=($t[($i+1)..($t.Count-1)] -join [Environment]::NewLine); Invoke-Expression $s"
set "KILLEXIT=%ERRORLEVEL%"
if /I not "%~1"=="/nopause" (
    echo.
    pause
)
exit /b %KILLEXIT%
___KILLMAP_PS1___
$ErrorActionPreference = 'Continue'
$root = [string]$env:MAPROOT
if (-not $root) { $root = Split-Path -Parent $env:MAPBAT }
$root = $root.TrimEnd('\')
$port = 4732
$marker = ($root + '\server.js').ToLower() -replace '/', '\'

function Normalize-Cmd([string]$cmd) {
    if ([string]::IsNullOrEmpty($cmd)) { return '' }
    return (($cmd.ToLower() -replace '/', '\' -replace '"', '').Trim())
}

function Test-MapCommandLine([string]$cmd) {
    $n = Normalize-Cmd $cmd
    if ($n -eq '') { return $false }
    return $n.Contains($marker)
}

function Get-ListenPids {
    $ids = @()
    try {
        $rows = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $port -State Listen -ErrorAction Stop)
        foreach ($r in $rows) {
            if ($r.OwningProcess) { $ids += [int]$r.OwningProcess }
        }
    } catch {
        $rx = '^\s*TCP\s+127\.0\.0\.1:' + $port + '\s+\S+\s+LISTENING\s+(\d+)\s*$'
        foreach ($line in (& netstat -ano -p TCP 2>$null)) {
            if ($line -match $rx) { $ids += [int]$Matches[1] }
        }
    }
    return @($ids | Select-Object -Unique)
}

function Get-Proc([int]$id) {
    return Get-CimInstance Win32_Process -Filter ("ProcessId=" + $id) -ErrorAction SilentlyContinue
}

function Test-IsNode($proc) {
    if (-not $proc) { return $false }
    $n = [string]$proc.Name
    return ($n -eq 'node.exe' -or $n -eq 'node')
}

Write-Host ("Looking for the RailLink map server in " + $root)
Write-Host ""

$targets = @{}

$nodes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue)
foreach ($p in $nodes) {
    if (Test-MapCommandLine $p.CommandLine) {
        $targets[[int]$p.ProcessId] = "node.exe pid $($p.ProcessId) (command line has this folder's server.js)"
    }
}

$listen = @(Get-ListenPids)
$foreign = $false
foreach ($id in $listen) {
    $proc = Get-Proc $id
    $name = if ($proc) { [string]$proc.Name } else { 'unknown' }
    if (Test-IsNode $proc) {
        if ($targets.ContainsKey($id)) {
            $targets[$id] = "node.exe pid $id (this folder's server.js, listening on 127.0.0.1:$port)"
        } else {
            $targets[$id] = "node.exe pid $id (listening on 127.0.0.1:$port)"
        }
    } else {
        Write-Host ("Port $port is in use by $name pid $id, not node. Leaving it alone.")
        $foreign = $true
    }
}

$failed = $false
if ($targets.Count -eq 0) {
    Write-Host 'no map server running'
} else {
    foreach ($id in @($targets.Keys)) {
        Write-Host ("Stopping " + $targets[$id])
        $killed = $false
        try {
            Stop-Process -Id $id -Force -ErrorAction Stop
            $killed = $true
        } catch {
            $proc = Get-Proc $id
            if ($proc) {
                try {
                    $r = Invoke-CimMethod -InputObject $proc -MethodName Terminate -ErrorAction Stop
                    if ($r.ReturnValue -eq 0) { $killed = $true }
                    else { Write-Host ("Failed to kill pid " + $id + " (Terminate returned " + $r.ReturnValue + ")") }
                } catch {
                    Write-Host ("Failed to kill pid " + $id + ": " + $_.Exception.Message)
                }
            } else {
                $killed = $true
            }
        }
        if ($killed) {
            Write-Host ("Killed pid " + $id)
        } else {
            $failed = $true
        }
    }
    Start-Sleep -Milliseconds 400
    $until = (Get-Date).AddSeconds(5)
    while ((Get-Date) -lt $until) {
        $left = @()
        foreach ($id in @($targets.Keys)) {
            if (Get-Process -Id $id -ErrorAction SilentlyContinue) { $left += $id }
        }
        if ($left.Count -eq 0) { break }
        Start-Sleep -Milliseconds 200
    }
}

$still = @(Get-ListenPids)
if ($still.Count -eq 0) {
    Write-Host "Port $port is now free."
    if ($failed -or $foreign) { exit 1 }
    exit 0
} else {
    Write-Host ("Port $port is still in use by pid " + ($still -join ', ') + ".")
    exit 1
}
