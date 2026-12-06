# RailLink

Live map and controls for Railroads Online, built on the UE4SS already attached to the game.

This replaces the old RROx injector. The old Electron app, DLL, and plugins stay on the `Archived-version` branch for reference. New work happens on `prototype`.

## Status

Phase 1 exporter is in `RRWorld`. It writes `%APPDATA%\RROxBridge\world.json` and `world_tracks.json`. It does not send commands. Crane and chute commands stay off. The game copy is `ue4ss\Mods\RRWorld`, enabled next to RRAutoSave. Restart the game to load it. Checks are in `TEST_CHECKLIST.txt`.

## Layout

| Path | What it is |
|---|---|
| `D:\OpenCode\RailLink` | This checkout. Branch `prototype`. |
| `PLAN.txt` | The build plan (6 Dec 2026). |
| `PHASE0.md` | Class inventory and the go / no-go. |
| `RRWorld` | Phase 1 Lua exporter. |
| `schemas/world.example.json` | Shape of `world.json`. |
| `TEST_CHECKLIST.txt` | What to check after a restart. |
| `Archived-version` | Local git branch. Look here. Do not commit to it. |

Game install: `E:\SteamLibrary\steamapps\common\Railroads Online`. UE4SS v4.0.0 and RRAutoSave stay as they are. RRWorld is the only added mod.
