param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Cmd,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Rest
)

$ErrorActionPreference = "Stop"
# XZX-53: the bridge folder is %APPDATA%\RailLink (was %APPDATA%\RROxBridge). Use whichever has the newest world.json,
# so commands reach the RRWorld that is running (the old one until the game is restarted onto the new build).
$new = Join-Path $env:APPDATA "RailLink"
$old = Join-Path $env:APPDATA "RROxBridge"
$dir = $new
$newWorld = Join-Path $new "world.json"
$oldWorld = Join-Path $old "world.json"
$hasNew = Test-Path $newWorld
$hasOld = Test-Path $oldWorld
if (-not $hasNew -and $hasOld) {
    $dir = $old
} elseif ($hasNew -and $hasOld) {
    if ((Get-Item $oldWorld).LastWriteTimeUtc -gt (Get-Item $newWorld).LastWriteTimeUtc) { $dir = $old }
}
New-Item -ItemType Directory -Force -Path $dir | Out-Null

$last = [int64]0
$seqPath = Join-Path $dir "ipc_seq.json"
if (Test-Path $seqPath) {
    try {
        $seq = Get-Content $seqPath -Raw | ConvertFrom-Json
        foreach ($name in @("last_seen_id", "last_done_id")) {
            $raw = $seq.$name
            if ($null -ne $raw) {
                $n = [int64]$raw
                if ($n -gt $last) { $last = $n }
            }
        }
    } catch {
        $last = [int64]0
    }
}

$inbox = Join-Path $dir "inbox.jsonl"
if (Test-Path $inbox) {
    foreach ($line in [System.IO.File]::ReadAllLines($inbox)) {
        if ($line -match '"id"\s*:\s*(\d+)') {
            $n = [int64]$Matches[1]
            if ($n -gt $last) { $last = $n }
        }
    }
}

function Clean-Id([string]$Value) {
    return ($Value -replace '[^0-9A-Fa-f]', '')
}

$inv = [System.Globalization.CultureInfo]::InvariantCulture
switch ($Cmd) {
    "ping" { $argsJson = "{}" }
    "save" {
        if ($Rest -and $Rest.Count -ge 1) {
            $slot = $Rest[0] -replace '[^A-Za-z0-9_-]', ''
            if ($slot.Length -lt 1) { throw "bad slot" }
            $argsJson = '{"slot":"' + $slot + '"}'
        } else {
            $argsJson = "{}"
        }
    }
    "switch" {
        if (-not $Rest -or $Rest.Count -lt 2) { throw "switch needs an id and a state" }
        $sid = Clean-Id $Rest[0]
        if ($sid.Length -lt 1) { throw "bad switch id" }
        $state = [int]::Parse([string]$Rest[1], $inv)
        $argsJson = '{"id":"' + $sid + '","state":' + $state + '}'
    }
    "engine" {
        if (-not $Rest -or $Rest.Count -lt 3) { throw "engine needs an id, a control, and a value" }
        $sid = Clean-Id $Rest[0]
        if ($sid.Length -lt 1) { throw "bad frame id" }
        $control = $Rest[1]
        if ($control -notmatch '^(regulator|brake|reverser|whistle|handvalve)$') { throw "bad control" }
        $value = [double]::Parse([string]$Rest[2], $inv)
        $argsJson = '{"id":"' + $sid + '","control":"' + $control + '","value":' + $value.ToString($inv) + '}'
        $Cmd = "engine_control"
    }
    "teleport" {
        if (-not $Rest -or $Rest.Count -lt 3) { throw "teleport needs x y z" }
        $x = [double]::Parse([string]$Rest[0], $inv)
        $y = [double]::Parse([string]$Rest[1], $inv)
        $z = [double]::Parse([string]$Rest[2], $inv)
        $argsJson = '{"x":' + $x.ToString($inv) + ',"y":' + $y.ToString($inv) + ',"z":' + $z.ToString($inv) + '}'
    }
    default { throw "unknown command $Cmd" }
}

$id = $last + 1
$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$line = '{"v":1,"id":' + $id + ',"ts":' + $ts + ',"cmd":"' + $Cmd + '","args":' + $argsJson + '}'
if ($line.Length -gt 4096) { throw "line too long" }
[System.IO.File]::AppendAllText($inbox, $line + "`n", (New-Object System.Text.UTF8Encoding $false))
Write-Output "sent id=$id $line"
