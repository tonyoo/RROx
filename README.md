# RailLink

Live map and controls for Railroads Online, built on the UE4SS already attached to the game.

This replaces the old RROx injector. The old Electron app, DLL, and plugins stay on the `Archived-version` branch for reference. New work happens on `prototype`.

## Status

Phase 0. No mod is installed in the game yet. The next step is a live class dump from a loaded world, then a diff against the 2023 structs on `Archived-version`.

## Layout

| Path | What it is |
|---|---|
| `D:\OpenCode\RailLink` | This checkout. Branch `prototype`. |
| `PLAN.txt` | The build plan (6 Dec 2026). |
| `PHASE0.md` | Dump steps and the class inventory. |
| `Archived-version` | Local git branch. Look here. Do not commit to it. |

Game install, left alone until a dump exists: `E:\SteamLibrary\steamapps\common\Railroads Online`. UE4SS v4.0.0 and RRAutoSave stay as they are.
