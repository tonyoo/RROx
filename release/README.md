# Building the RailLink release

`build.sh` makes the three release assets on Linux (Debian/Ubuntu with Node 24, `makensis` 3.x, `osslsigncode`, `zip`, `unzip`, `curl`):

```
cd release
npm ci
ART_SRC=<folder with the RROx bg6 and bg11 tiles> ./build.sh 0.1.0
```

Output in `release/build/out/` (never committed):

| File | What it is |
|---|---|
| `RailLink-Setup-v<ver>.exe` | NSIS installer: RailLink.exe and the map files, the RRWorld mod, and UE4SS v4.0.0 when the game has none. |
| `RailLink-v<ver>-portable.zip` | `RailLink\` (exe, map files, docs, licenses, `portable.txt`) and `RRWorld\Scripts`, with `README-portable.txt`. |
| `SHA256SUMS` | sha256 of both. |

Without `ART_SRC` the tiles are read with `git archive Archived-version` (that branch must exist locally).

## RailLink.exe

- `launcher.js` is the entry point. esbuild bundles it with `RRMap/hub.js`, `RRMap/server.js`, `bridge.js` and `hubclient.js` into one file, `node --experimental-sea-config sea-config.json` turns that into a blob, and `postject` injects it into the official `node.exe` of the same Node version (downloaded from nodejs.org and checked against `SHASUMS256.txt`; its Authenticode signature is removed first because injection breaks it).
- The map files (`public`, `art\bg6`, `art\bg11`) sit next to the exe; the launcher sets `RRMAP_ROOT` to that folder. `RRMap/art/game` (tiles made from the game's own map images) is not shipped.
- Game map images (XZX-52): on start the launcher checks `art\game\maps.json` next to the exe. When it is missing, or its `pak_stamp` (size and mtime of every `arr\Content\Paks\*.pak`, plus the tile format) no longer matches, it starts a second copy of itself (`--build-art-child`, internal) that builds `art\game` from the game's pak with `release/mapart.js` while the map already runs; the page shows the progress and picks the images up when they are done. The game folder comes from `"game_dir"` in `rrmap.json`, `RAILLINK_GAME_DIR`, the installer's `HKCU\Software\RailLink\GameDir`, then the Steam libraries (registry `SteamPath`/`InstallPath` and `libraryfolders.vdf`, like the installer). `RailLink.exe --rebuild-art` builds again (in that window when RailLink is already running). The build writes `art\game.tmp` and swaps it in, so a half build is never served; progress and errors go to `art\game-build.json` and `/api/status` `art.game_build`. About 2 minutes and 130 MB for the four maps.
- `mapart.js` is pure Node (no native addon): the pak index is decrypted with Node's `aes-256-ecb` and the game's AES key (the one the old Python tool used; `RAILLINK_PAK_KEY` overrides it), DXT1/DXT5 are decoded in JS, levels are Lanczos-3 halvings, and tiles are JPEG (quality 85) through the vendored jpeg-js encoder (`release/vendor/jpeg-encoder.js`, BSD, `LICENSES/jpeg-js-LICENSE.txt`). JPEG instead of webp because there is no reliable pure-JS webp encoder; the page reads `ext` from `maps.json`, so the old webp tiles still work. It only reads the pak files.
- Map names and hub logs go to `%LOCALAPPDATA%\RailLink\data` and `\logs`, or next to the exe when `portable.txt` is there.
- One instance, like `kill_map.bat`: a second start opens the browser on the running copy. `--restart` stops the running map server (the pid from its own `/api/status`) and hub (the pid in `hub.json` in `%APPDATA%\RailLink` or the old `%APPDATA%\RROxBridge`, only while the hub port answers) and starts again; `--stop` only stops. Anything else on ports 4732/4733 is left alone. `--no-browser` skips opening the page.
- RailLink window (XZX-54): with no arguments the exe starts a hidden background copy (no console) and opens the control window, `msedge --app=http://127.0.0.1:4734/?t=<token>` (default browser if Edge is missing); a second start reopens the window. `--console` keeps the console (and opens the window), `--no-gui` or `rrmap.json {"gui": false}` is console only like before, `--no-browser` opens nothing. The control server (`release/control.js`) binds 127.0.0.1:4734 only (`RAILLINK_CONTROL_PORT`), needs the per-run token from `control.json` (user folder) on every API call, checks Host/Origin, and is never reachable through sharing. Closing the window or its Quit button stops RailLink like `--stop` (5 s grace so a reload does not; `RAILLINK_CLOSE_GRACE_MS`), prints/logs "RailLink stopped", and map tabs show "RailLink is off" (`public/offline.js`). Logs: `logs\raillink.log` in the user folder. build.sh copies `RRMap/control` to `control\` and checks control.js is bundled. No tray icon (no native code).
- Binds 127.0.0.1 only (same server code). `RRMAP_PORT`, `RRHUB_PORT` and `RRMAP_BRIDGE` work as before.

## Installer (`installer/RailLink.nsi`, `installer/raillink-setup.ps1`)

- Per-user install (no admin): `%LOCALAPPDATA%\Programs\RailLink`, Start Menu folder, optional desktop shortcut, entry in Apps & features.
- Game folder: from `/GAMEDIR=`, the last install, or Steam (`SteamPath` in the registry, then every library in `steamapps\libraryfolders.vdf`), with a Browse page.
- UE4SS v4.0.0 (pinned `UE4SS_v4.0.0.zip`, sha256 checked at build time): installed only when the game has no UE4SS. If UE4SS is there, the component is unticked; ticking it replaces only `dwmapi.dll` and `UE4SS.dll`. `UE4SS-settings.ini`, `mods.txt` and other mods are never overwritten.
- RRWorld: `ue4ss\Mods\RRWorld\Scripts` (or `Win64\Mods` for an old-layout UE4SS). An existing `config.lua` is kept and the new default is written as `config.lua.default`. `mods.txt` gets `RRWorld : 1` above the built-in Keybinds block (or at the end) when RRWorld has no line; nothing else changes, the file stays UTF-8 without BOM, and the first change leaves `mods.txt.bak-raillink`.
- Uninstall: removes the program, shortcuts, `Mods\RRWorld` (a copy of its `config.lua` goes to `%LOCALAPPDATA%\RailLink`) and the RRWorld line in `mods.txt`. UE4SS stays unless the box is ticked, and then only the files the installer put there are removed, and only if this installer installed UE4SS. SaveGames are never touched.
- Silent: `RailLink-Setup.exe /S /GAMEDIR="D:\Games\Railroads Online" [/UE4SS=auto|skip|install] [/NODESKTOP] [/D=<folder>]`; `Uninstall.exe /S [/REMOVEUE4SS=1] _?=<folder>`.
