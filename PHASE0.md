# Phase 0 — live dump and diff

Gate for everything else. No RRWorld code and no copy into the game `Mods` folder until this inventory is filled from a real dump.

## What you do in the game

1. Start Railroads Online from Steam and load a world. Aurora Falls unless you want a different map checked first.
2. Press `O` to open the UE4SS console. Open the Dumpers tab.
3. Leave "load all assets" off. That option can crash the game and this PC has 16 GB of RAM.
4. Run these three dumps, in a loaded world:
   - Object dump (`Ctrl+J`, or the object-dump button). Writes `UE4SS_ObjectDump.txt`.
   - C++ headers (`Ctrl+H`, or Dump CXX headers).
   - Generate Lua types.
5. Press `F9` so RRAutoSave writes its report.
6. Say when that is done. The dumps land under `arr\Binaries\Win64\` or `arr\Binaries\Win64\ue4ss\`. They get copied into `phase0\raw\` here. That folder stays untracked.

## Inventory

Filled in after the dump. Each row is confirmed, renamed, missing, or new. The 2023 names to compare are on `Archived-version` under `plugins/world/src/controller/structs/beta-UE5`.

| Planned command | 2023 name to check | On this build | Notes |
|---|---|---|---|
| ping | none (local only) | | |
| save | `ARRGameModeBase:SaveGame` | confirmed earlier by RRAutoSave | Do not call `AutoSaveGame` unless this dump shows it is safe |
| switch | `SCharacter:ServerSetSplineTrackSwitch`, `ServerSwitchUp`, `ServerSwitchDown` | | |
| engine_control | `ServerSetRaycastRegulator`, `Reverser`, `Brake`, `Whistle`, `Handvalve` | | |
| crane | `SCharacter:ServerUseCrane` | | |
| chute | `SCharacter:ServerUseChute` | | |
| teleport | `Actor:K2_SetActorLocation` | | |
| frames export | `arr.Framecar` | | |
| tracks export | `SplineTrack` / Kinetic spline types | | |

Go / no-go for v1 engine control:

Go / no-go for v1 track drawing:
