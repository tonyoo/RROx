# RailLink

Live map and controls for Railroads Online, built on the UE4SS already attached to the game.

This replaces the old RROx injector. The old Electron app, DLL, and plugins stay on the `Archived-version` branch for reference. New work happens on `prototype`.

## Status

Phase 4 (docs and hardening), Phase 5 (localhost hub and status page) and Phase 6 (live push to the page; see `PHASE6.md`) are done. **Install, everyday use, turning RRWorld or RRAutoSave on and off, the map settings, renaming and troubleshooting are in `INSTALL.md`.** Restart the game every 1-2 hours, and save by hand while RRAutoSave is off.

The map is `RRMap`. Run `RRMap\map.bat`. It serves http://127.0.0.1:4732/ and reads `%APPDATA%\RROxBridge`. A snapshot older than 8 seconds shows "Waiting for world.json". Ground Auto draws the game's own map image for the loaded level (Aurora Falls, Mesa Plains, Pine Valley, Lake Valley). The old Pine Valley and Lake Valley tiles are manual Ground options. Switch, locomotive, car brake (On/Off button), teleport and in-game rename clicks append inbox lines (host only). `map.bat` also starts the hub (`RRMap\hub.js`, 127.0.0.1:4733); the map uses it when it runs and the files when it does not. **Status** in the top bar (or `/hub.html`) shows the connection, the exporter, the RRWorld log, events and tools. `RRMap\kill_map.bat` stops the map server and the hub; `map.bat` calls it first, so running `map.bat` again restarts both. Crane and chute popups do not send commands. Closing the page leaves the game alone. Checks are in `TEST_CHECKLIST.txt`.

## Layout

| Path | What it is |
|---|---|
| `D:\OpenCode\RailLink` | This checkout. Branch `prototype`. |
| `INSTALL.md` | Install, use, on/off switches, troubleshooting. |
| `HANDOFF.md` | Notes for the next session. Read this before editing. |
| `PLAN.txt` | The build plan (6 Dec 2026). |
| `PHASE0.md` | Class inventory and the go / no-go. |
| `PHASE6.md` | Why there is no in-game socket, and how updates are pushed instead. |
| `RRWorld` | World exporter and host commands. |
| `RRMap` | Local map and hub. `map.bat` serves the map on 127.0.0.1:4732 and starts the hub on 4733; `kill_map.bat` stops both. |
| `schemas/world.example.json` | Shape of `world.json`. |
| `TEST_CHECKLIST.txt` | What to check after a restart. |
| `Archived-version` | Local git branch. Look here. Do not commit to it. |

Game install: `E:\SteamLibrary\steamapps\common\Railroads Online`. UE4SS v4.0.0 stays as it is. RRWorld is the only added mod. RRAutoSave is turned off in `mods.txt` (`RRAutoSave : 0`) since 6 Dec 2026; `INSTALL.md` says how to turn it back on.
