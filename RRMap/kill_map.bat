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
$hubPort = 4733
$marker = ($root + '\server.js').ToLower() -replace '/', '\'
$hubMarker = ($root + '\hub.js').ToLower() -replace '/', '\'

function Normalize-Cmd([string]$cmd) {
    if ([string]::IsNullOrEmpty($cmd)) { return '' }
    return (($cmd.ToLower() -replace '/', '\' -replace '"', '').Trim())
}

function Test-MapCommandLine([string]$cmd, [string]$want) {
    $n = Normalize-Cmd $cmd
    if ($n -eq '') { return $false }
    return $n.Contains($want)
}

function Get-ListenPids([int]$port) {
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

function Stop-RailLinkNode([string]$label, [string]$file, [string]$want, [int]$lport) {
    # Returns 'free', 'busy' (port held by something else or a kill failed), so the caller can decide.
    $targets = @{}
    foreach ($p in $script:nodes) {
        if (Test-MapCommandLine $p.CommandLine $want) {
            $targets[[int]$p.ProcessId] = "node.exe pid $($p.ProcessId) (command line has this folder's $file)"
        }
    }
    $foreign = $false
    foreach ($id in @(Get-ListenPids $lport)) {
        $proc = Get-Proc $id
        $name = if ($proc) { [string]$proc.Name } else { 'unknown' }
        if (Test-IsNode $proc) {
            if ($targets.ContainsKey($id)) {
                $targets[$id] = "node.exe pid $id (this folder's $file, listening on 127.0.0.1:$lport)"
            } else {
                $targets[$id] = "node.exe pid $id (listening on 127.0.0.1:$lport)"
            }
        } else {
            Write-Host ("Port $lport is in use by $name pid $id, not node. Leaving it alone.")
            $foreign = $true
        }
    }
    $failed = $false
    if ($targets.Count -eq 0) {
        Write-Host ("no " + $label + " running")
    } else {
        foreach ($id in @($targets.Keys)) {
            Write-Host ("Stopping " + $label + ": " + $targets[$id])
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
    $still = @(Get-ListenPids $lport)
    if ($still.Count -eq 0) {
        Write-Host "Port $lport is now free."
        if ($failed -or $foreign) { return 'busy' }
        return 'free'
    }
    Write-Host ("Port $lport is still in use by pid " + ($still -join ', ') + ".")
    return 'busy'
}

Write-Host ("Looking for the RailLink map server and hub in " + $root)
Write-Host ""
$script:nodes = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue)

$mapState = Stop-RailLinkNode 'map server' 'server.js' $marker $port
Write-Host ""
$hubState = Stop-RailLinkNode 'hub' 'hub.js' $hubMarker $hubPort
if ($hubState -ne 'free') { Write-Host "The hub port is not free; the map will use the file bridge." }

# Only the map port decides the exit code: without the hub the map still works on files.
if ($mapState -eq 'free') { exit 0 }
exit 1
