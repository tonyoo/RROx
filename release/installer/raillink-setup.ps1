# Helper for the RailLink installer (PowerShell 5.1). Called by RailLink.nsi; never starts the game,
# never touches SaveGames. Prints one result line for the installer to read.
#   -Action Detect                        game root folder ("...\Railroads Online") from Steam, or nothing
#   -Action UE4SSInfo  -Win64 <dir>       "none", "present <version>" or "legacy <version>"
#   -Action MergeMods  -ModsDir <dir>     add "RRWorld : 1" to mods.txt if RRWorld has no line yet
#   -Action UnmergeMods -ModsDir <dir>    remove the RRWorld line from mods.txt (no other line changes)
#   -Action CleanMods  -ModsDir <dir>     after removing RRWorld's own UE4SS: delete mods.txt if no mod folders are left
#   -Action WriteSettings -AppDir <dir> -ModsDir <dir>   write rrmap.json (rrworld_log path), keeping other keys
param(
    [Parameter(Mandatory = $true)][string]$Action,
    [string]$Win64 = '',
    [string]$ModsDir = '',
    [string]$AppDir = ''
)
$ErrorActionPreference = 'Stop'
$Utf8NoBom = New-Object System.Text.UTF8Encoding $false

function Get-SteamLibraries {
    $roots = @()
    foreach ($key in @('HKCU:\Software\Valve\Steam', 'HKLM:\SOFTWARE\WOW6432Node\Valve\Steam', 'HKLM:\SOFTWARE\Valve\Steam')) {
        try {
            $item = Get-ItemProperty -Path $key -ErrorAction Stop
            foreach ($name in @('SteamPath', 'InstallPath')) {
                $v = $item.$name
                if ($v) { $roots += ([string]$v).Replace('/', '\') }
            }
        } catch { }
    }
    $libs = @()
    foreach ($root in ($roots | Select-Object -Unique)) {
        $libs += $root
        $vdf = Join-Path $root 'steamapps\libraryfolders.vdf'
        if (Test-Path -LiteralPath $vdf) {
            foreach ($line in [System.IO.File]::ReadAllLines($vdf)) {
                if ($line -match '^\s*"path"\s+"(.+)"\s*$') {
                    $libs += $Matches[1].Replace('\\', '\')
                }
            }
        }
    }
    return @($libs | Where-Object { $_ } | Select-Object -Unique)
}

function Find-Game {
    foreach ($lib in Get-SteamLibraries) {
        $game = Join-Path $lib 'steamapps\common\Railroads Online'
        if (Test-Path -LiteralPath (Join-Path $game 'arr\Binaries\Win64\arr-Win64-Shipping.exe')) { return $game }
    }
    return ''
}

function Get-UE4SSInfo([string]$dir) {
    $proxy = Join-Path $dir 'dwmapi.dll'
    $newDll = Join-Path $dir 'ue4ss\UE4SS.dll'
    $oldDll = Join-Path $dir 'UE4SS.dll'
    $kind = 'none'
    $dll = ''
    if (Test-Path -LiteralPath $newDll) { $kind = 'present'; $dll = $newDll }
    elseif (Test-Path -LiteralPath $oldDll) { $kind = 'legacy'; $dll = $oldDll }
    elseif (Test-Path -LiteralPath $proxy) { $kind = 'present' }
    if ($kind -eq 'none') { return 'none' }
    $ver = 'unknown version'
    $log = Join-Path (Split-Path -Parent $(if ($dll) { $dll } else { $newDll })) 'UE4SS.log'
    if (Test-Path -LiteralPath $log) {
        foreach ($line in (Get-Content -LiteralPath $log -TotalCount 5)) {
            if ($line -match 'UE4SS - (v[0-9][^ ]*)') { $ver = $Matches[1]; break }
        }
    }
    if ($ver -eq 'unknown version' -and $dll) {
        $pv = (Get-Item -LiteralPath $dll).VersionInfo.ProductVersion
        if ($pv) { $ver = 'build ' + $pv.Trim() }
    }
    return ($kind + ' ' + $ver)
}

# mods.txt is handled as a list of raw lines that keep their own line endings, so lines RailLink
# does not add or remove stay byte for byte as they were (mixed CRLF/LF files included).
function Read-Raw([string]$file) {
    $text = $Utf8NoBom.GetString([System.IO.File]::ReadAllBytes($file))
    if ($text.Length -gt 0 -and $text[0] -eq [char]0xFEFF) { $text = $text.Substring(1) }
    $lines = New-Object System.Collections.ArrayList
    foreach ($m in [regex]::Matches($text, '[^\n]*\n|[^\n]+$')) { [void]$lines.Add($m.Value) }
    $nl = "`n"
    if ($text.Contains("`r`n")) { $nl = "`r`n" }
    return @{ Lines = $lines; Nl = $nl }
}

function Body([string]$raw) { return $raw.TrimEnd("`r", "`n") }

function Ending([string]$raw, [string]$fallback) {
    if ($raw.EndsWith("`r`n")) { return "`r`n" }
    if ($raw.EndsWith("`n")) { return "`n" }
    return $fallback
}

function Write-Raw([string]$file, $lines) {
    $tmp = $file + '.raillink-tmp'
    [System.IO.File]::WriteAllText($tmp, ($lines -join ''), $Utf8NoBom)
    Move-Item -LiteralPath $tmp -Destination $file -Force
}

switch ($Action) {
    'Detect' {
        Write-Output (Find-Game)
    }
    'UE4SSInfo' {
        Write-Output (Get-UE4SSInfo $Win64)
    }
    'MergeMods' {
        $file = Join-Path $ModsDir 'mods.txt'
        if (-not (Test-Path -LiteralPath $file)) {
            # No mods.txt: UE4SS v4 also loads a mod folder that has enabled.txt.
            $en = Join-Path $ModsDir 'RRWorld\enabled.txt'
            [System.IO.File]::WriteAllText($en, '', $Utf8NoBom)
            Write-Output 'no mods.txt; wrote RRWorld\enabled.txt'
            break
        }
        $doc = Read-Raw $file
        $lines = $doc.Lines
        foreach ($l in $lines) {
            if ((Body $l) -match '^\s*RRWorld\s*:') {
                Write-Output ('mods.txt already has "' + (Body $l).Trim() + '"; left as is')
                return
            }
        }
        $backup = $file + '.bak-raillink'
        if (-not (Test-Path -LiteralPath $backup)) { Copy-Item -LiteralPath $file -Destination $backup }
        # Insert above the built-in Keybinds block (UE4SS says it must stay last); otherwise append.
        $at = -1
        for ($i = 0; $i -lt $lines.Count; $i++) {
            $t = Body $lines[$i]
            if ($t -match '^\s*;\s*Built-in keybinds' -or $t -match '^\s*Keybinds\s*:') { $at = $i; break }
        }
        if ($at -ge 0) {
            # go up past the blank lines that separate the block, and add the line right after the last mod line
            $k = $at
            while ($k -gt 0 -and (Body $lines[$k - 1]).Trim() -eq '') { $k-- }
            if ($k -lt $at) {
                $nl = $doc.Nl
                if ($k -gt 0) { $nl = Ending $lines[$k - 1] $doc.Nl }
                $lines.Insert($k, 'RRWorld : 1' + $nl)
            } else {
                $nl = $doc.Nl
                if ($at -gt 0) { $nl = Ending $lines[$at - 1] $doc.Nl }
                $lines.Insert($at, 'RRWorld : 1' + $nl)
            }
            Write-Output 'added "RRWorld : 1" above the Keybinds block'
        } else {
            $nl = $doc.Nl
            if ($lines.Count -gt 0) {
                $last = $lines[$lines.Count - 1]
                $nl = Ending $last $doc.Nl
                if (-not $last.EndsWith("`n")) { $lines[$lines.Count - 1] = $last + $nl }
            }
            [void]$lines.Add('RRWorld : 1' + $nl)
            Write-Output 'appended "RRWorld : 1"'
        }
        Write-Raw $file $lines
    }
    'UnmergeMods' {
        $file = Join-Path $ModsDir 'mods.txt'
        if (-not (Test-Path -LiteralPath $file)) { Write-Output 'no mods.txt'; break }
        $doc = Read-Raw $file
        $lines = $doc.Lines
        $out = New-Object System.Collections.ArrayList
        $removed = 0
        for ($i = 0; $i -lt $lines.Count; $i++) {
            if ((Body $lines[$i]) -match '^\s*RRWorld\s*:') {
                $removed++
                continue
            }
            [void]$out.Add($lines[$i])
        }
        if ($removed -gt 0) { Write-Raw $file $out }
        Write-Output ('removed ' + $removed + ' RRWorld line(s)')
    }
    'CleanMods' {
        # Only after UE4SS installed by RailLink was removed: mods.txt came with that UE4SS. Drop it
        # (and the installer's backup) only when no mod folders are left, so the Mods folder can go.
        if (-not (Test-Path -LiteralPath $ModsDir)) { Write-Output 'no Mods folder'; break }
        $dirs = @(Get-ChildItem -LiteralPath $ModsDir -Directory -Force)
        if ($dirs.Count -gt 0) { Write-Output ('Mods still has ' + $dirs.Count + ' folder(s); mods.txt kept'); break }
        foreach ($n in @('mods.txt', 'mods.txt.bak-raillink')) {
            $f = Join-Path $ModsDir $n
            if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f -Force }
        }
        Write-Output 'removed mods.txt (no mods left)'
    }
    'WriteSettings' {
        $file = Join-Path $AppDir 'rrmap.json'
        $doc = @{}
        if (Test-Path -LiteralPath $file) {
            try {
                $old = [System.IO.File]::ReadAllText($file).TrimStart([char]0xFEFF) | ConvertFrom-Json
                foreach ($p in $old.PSObject.Properties) { $doc[$p.Name] = $p.Value }
            } catch { }
        }
        if ($ModsDir) { $doc['rrworld_log'] = (Join-Path $ModsDir 'RRWorld\RRWorld.log') }
        [System.IO.File]::WriteAllText($file, ((New-Object PSObject -Property $doc) | ConvertTo-Json), $Utf8NoBom)
        Write-Output ('wrote ' + $file)
    }
    default { throw ('unknown action ' + $Action) }
}
