# RailLink

Live map and controls for Railroads Online, built on the UE4SS already attached to the game.

This replaces the old RROx injector. The old Electron app, DLL, and plugins stay on the `Archived-version` branch for reference. New work happens on `prototype`.

## Status

Phase 3 map is `RRMap`. Run `RRMap\map.bat`. It serves http://127.0.0.1:4732/ and reads `%APPDATA%\RROxBridge`. A snapshot older than 8 seconds shows "Waiting for world.json". The ground image follows the level: Pine Valley uses the old bg6 tiles, Lake Valley uses bg11. Aurora Falls has no image in that pack, so Auto draws the live tracks on a plain background. The Ground menu can still force Pine Valley or Lake Valley. Switch, locomotive, and teleport clicks append inbox lines. Crane and chute popups do not send commands. Closing the page leaves the game alone. Checks are in `TEST_CHECKLIST.txt`.

## Layout

| Path | What it is |
|---|---|
| `D:\OpenCode\RailLink` | This checkout. Branch `prototype`. |
| `HANDOFF.md` | Notes for the next session. Read this before editing. |
| `PLAN.txt` | The build plan (6 Dec 2026). |
| `PHASE0.md` | Class inventory and the go / no-go. |
| `RRWorld` | World exporter and host commands. |
| `RRMap` | Local map. `map.bat` serves it on 127.0.0.1:4732. |
| `schemas/world.example.json` | Shape of `world.json`. |
| `TEST_CHECKLIST.txt` | What to check after a restart. |
| `Archived-version` | Local git branch. Look here. Do not commit to it. |

Game install: `E:\SteamLibrary\steamapps\common\Railroads Online`. UE4SS v4.0.0 and RRAutoSave stay as they are. RRWorld is the only added mod.
