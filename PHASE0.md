# Phase 0 inventory

Source: UE4SS dump taken 6 Dec 2026, 11:59–12:00, in Aurora Falls, plus the F9 report at 12:01:36. Headers used: `phase0/raw/arr.hpp` and `arr_enums.hpp` (gitignored copies). Compared with `Archived-version` `plugins/world/src/controller/structs/beta-UE5/arr/SCharacter.ts`.

Lua type bindings were not generated. The C++ headers are enough for this gate.

The F9 report found `ARRGameModeBase:SaveGame` and `AutoSaveGame` on `BP_arrGameMode_C` in `World /Game/Levels/AuroraFalls.AuroraFalls`. RRAutoSave's pawn check printed nil. The dump still has one `BP_Player_Conductor_C`.

## Live world (actor instances whose name starts with the class)

| Kind | Count | Notes |
|---|---|---|
| `BP_SplineTrack_*` | 641 | Real track system. Includes trestles, straight sections, bridges. |
| Spline switches | 38 | 19 left, 10 right, 7 three-way right, plus 2 no-ballast. |
| `ADEPRECATED_SWITCH` | 0 | Old switch actor is not in this world. |
| Rolling stock | 26 | `shay_C` 1, `porter042_C` 1, plantation cars 19, `skeletoncar_C` 4. |
| Industries | 24 | Named `BP_industry_*`, including mines, farms, depot, water. |
| Cranes | 24 | Named `BP_crane_*`. |
| Player | 1 | `BP_Player_Conductor_C`. Also one player controller and one player state. |

## Command inventory

| Command | 2023 name | On this build | v1 |
|---|---|---|---|
| ping | none | Local ack only. | yes |
| save | `ARRGameModeBase:SaveGame` | Confirmed. `AutoSaveGame()` still exists. Do not call it. | yes |
| switch | `ServerSwitchUp` / `ServerSwitchDown` / `ServerSetSplineTrackSwitch` | Those three are gone. Use `ASCharacter:ServerIncreaseSplineTrackSwitchState(ASplineTrack*)`. `ASplineTrack:SetSwitchStateDirectly(int32)` and `IncreaseSwitchState()` also exist. `SwitchState` and `MaxSwitchState` are on `ASplineTrack`. `ADEPRECATED_SWITCH:SwitchUp/Down` still exist in the class list and are unused in this world. | yes, new names |
| engine_control | `ServerSetRaycastRegulator`, `Reverser`, `Bake`, `Whistle`, `Handvalve` | All five raycast RPCs are gone. `AFramecar` still has `MyRegulator`, `MyReverser`, `Mywhistle`, `ThrottleInput`, `BrakeInput`, `ReverserInput`, `VelocityMetersPerSecond`, `FrameName`, `FrameNumber`, `FrameType`, `maxspeedms`. Setters on the car: `ControlsSetRegulatorValue`, `ControlsSetBrakeValue`, `ControlsSetReverserValue`, `ControlsSetWhistleValue`, plus `SetRegulatorValue`, `SetBrakeValue`, `SetReverserValue`. Whistle also has `ASCharacter:ServerSetFramecarWhistle(AFramecar*, float)`. Handvalve as one RPC is gone. Compressor and generator have `ControlsSetCompressorValue`, `ControlsSetGeneratorValue`, `SetHandvalveCompressor`, `SetHandvalveGenerator`. These car setters are not marked server in the header. A host call still has to be proven in Phase 2. | yes for regulator, brake, reverser, whistle. Handvalve only as compressor/generator. |
| crane | `ServerUseCrane` | Missing. `ACrane` has `StartCrane`, `StopCrane`, `ToggleCrane`, and `CraneUserPlayer`. | no |
| chute | `ServerUseChute` | Missing. `AChute` has yaw/pitch, `StopChute`, and a hand valve. No use RPC. `ServerToggleFreightLoading(AActor*)` exists and is not a substitute yet. | no |
| teleport | `K2_SetActorLocation` | Present on `AActor` as `K2_SetActorLocation(FVector, bool, FHitResult&, bool)`. Host RPCs also exist: `ASCharacter:ServerSetNewPlayerLocation(ASCharacter*, FVector)` and `AARRPlayerController:ServerSetPawnLocation(FVector)`. Target the conductor, not the nil pawn from the F9 check. | yes |
| teleport_car | none in the v1 default | `ServerRerailFramecarToNewLocation` exists. Leave off. | no |
| cheat_money / cheat_xp | `ChangePlayerMoney` / `ChangePlayerXP` | Still on `ASCharacter`, plus `ServerChangePlayerMoney` and `ServerChangePlayerXP`. Leave off. | no |

## Export shape

Frames: one entry per `AFramecar` subclass. Read `FrameType`, `FrameName`, `FrameNumber`, actor location and yaw, `VelocityMetersPerSecond`, `maxspeedms`, `ThrottleInput` or `GetCurrentRegulatorSetting`, `BrakeInput` or `GetCurrentBrakeSetting`, `ReverserInput` or `GetCurrentReverserSetting`, whistle via `GetCurrentWhistleSetting`. `bIsLoco` separates engines from cars.

Players: `BP_Player_Conductor_C` / `ASCharacter`. Location from the actor. `PlayerMoney` and `PlayerXp` exist. Do not export them until asked.

Switches: `ASplineTrack` where `bIsSwitch` is set, or the `BP_SplineTrack_*switch*` classes. Fields: id, actor location, `SwitchState`, `MaxSwitchState`, `splineTrackType`.

Tracks, slower file: each `ASplineTrack` with `splineTrackType` (`None`, `Ballast`, `Bridge`, `Bumper`, `Crossing`, `Switch`, `Track`, `Tunnel`), `StartLocation`, `endlocation`, `StartTangent`, `EndTangent`, and links `StartSpline1`, `EndSpline1`, `EndSpline2`, `EndSpline3`. That is enough to draw the 641 pieces. Sampling `SplineComp` can wait.

Industries and facilities: `AIndustry.IndustryName` plus actor location. Storage amounts can wait. Water towers and sand houses are industries in this dump (`BP_industry_watertower_*`, `BP_industry_SandHouse_foundation_C`). Cranes export as position and `TypeOfFreight` only.

## Go / no-go

Engine control: go. v1 sets regulator, brake, reverser, and whistle on `AFramecar` from the host. The first live test is one regulator change on the Shay or the Porter. If `ControlsSetRegulatorValue` does not move the engine, try `SetRegulatorValue` and then `ServerSetFramecarWhistle` as the known server call. Do not call the 2023 raycast functions.

Track drawing: go. Draw `ASplineTrack` from the replicated start, end, and tangents. Switches are spline tracks, not `ADEPRECATED_SWITCH`.

Crane and chute commands: no-go for v1. Show them on the map. Do not send a command for them.

No mod files until this go/no-go is accepted.
