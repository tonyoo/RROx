# RailLink handoff

Written 2026-12-06 for the next Grok session. Read this before editing. Anthony (GitHub tonyoo) owns the work. The project is RailLink. The GitHub repo is still tonyoo/RROx.

## Read first

- Checkout: `D:\OpenCode\RailLink`, branch `prototype`, remote `https://github.com/tonyoo/RROx.git`.
- `prototype` tip that is pushed: `afcd386` (Phase 6). Later commits (car brakes) are local until Anthony asks for a push; check `git status -sb`.
- `Archived-version` is the old Electron app and DLL injector, frozen at `1ce911bf4f81d6ff8ca8c53ed2997cd2592b014c`. Look with `git show` or `git grep`. Do not check it out for new work. Do not commit to it. Do not force-push.
- Plan: `PLAN.txt`. Phase 0 inventory: `PHASE0.md`. Checks: `TEST_CHECKLIST.txt`.
- Git identity: user.name `tonyoo`, email `the.madmans@gmail.com`. `gh` is HTTPS with scopes gist, read:org, repo. Commit only when Anthony asks.

## Do not

- Do not launch the game. Do not run `run.bat`. It copies Lua and then opens Steam app 1696810.
- Do not run `send.bat` or POST `/api/command` unless Anthony asks. A command writes the live inbox.
- Do not delete `%APPDATA%\RROxBridge\inbox.jsonl`. Actor ids in it are dead after the next load, but the id counter must keep climbing.
- Do not call `AutoSaveGame`. Do not call the 2023 raycast RPCs (`ServerSetRaycast*`, `ServerSwitchUp`, `ServerSwitchDown`, `ServerSetSplineTrackSwitch`). One exception, approved by Anthony for the stuck-car rescue only (XZX-24): `ASCharacter::ServerSetRaycastCoupler`, to open couplers before a rescue.
- Do not enable cheats or `teleport_car`. `config.allow_cheats` and `allow_teleport_car` stay false. The flags do not turn those commands on. The rescue (`rescue_car`, XZX-24) is the one approved exception to the car-move/respawn ban: it is its own command, gated by `config.allow_rescue_car` (default false) and `features.rescue_car`; `teleport_car` itself stays blocked.
- Crane and chute are show-only. `ServerUseCrane` and `ServerUseChute` are missing.
- Do not edit RRAutoSave, other mods, UE4SS-settings, or game files outside the RRWorld mod folder and the existing `mods.txt` line.
- Do not reorder the Keybinds comment in `mods.txt`. The lines are `RRAutoSave : 0` (turned off 2026-12-06 18:25 at Anthony's request, previous file `mods.txt.bak-rrautosave`; set it back to 1 to re-enable), then `RRWorld : 1`, both above the Keybinds comment.
- Do not put a `string.gsub` callback back into the JSON escaper. That killed the tick on 2026-12-06 12:39:38 (`ipc.lua` `attempt to index a nil value (local 'c')`). Walk bytes.
- Do not pass an extra argument to `pcall(export.tick)`. The extra module becomes `now` and the tick arithmetic-fails every pulse.
- Do not go back to `LoopAsync` + `ExecuteInGameThread` for the pulse. That ran mod Lua on the UE4SS async thread at the same time as the game thread (same lua_State, shared registry and GC). In v4.0.0 that corrupts a registry ref ("Ref was not function"), UE4SS drops the queued pulse, and the old `pending` latch then stopped the exporter for good (13:14:03 on 6 Dec). The pulse is now `LoopInGameThreadWithDelay` (one ref for life, game thread only) plus a 5 s game-thread watchdog. A new closure per pulse was never the cause; the function is still pinned in `_G.RRWorld_GameTick`.
- Do not commit `RRMap/art/` or `RRMap/extract/`. Both are gitignored. `art/` holds the old Pine Valley and Lake Valley tiles (about 25 MB each) and `art/game/` (game map tiles, about 49 MB). `extract/` holds the raw pak extracts and full-size PNGs (about 650 MB).
- Hot reload is off (`EnableHotReloadSystem = 0`). A Lua change needs a full game restart, which Anthony does.
- PowerShell is 5.1. Do not chain with `&&`. Do not use `Set-Content` on `mods.txt` or JSON. It writes UTF-16. Inbox lines are UTF-8 with no BOM.

## Game

- Install: `E:\SteamLibrary\steamapps\common\Railroads Online`. Steam app 1696810. `arr.exe`. Shipping exe `arr\Binaries\Win64\arr-Win64-Shipping.exe`. UE 5.3.2 Kinetic. UE4SS v4.0.0.
- Live mod: `E:\SteamLibrary\steamapps\common\Railroads Online\arr\Binaries\Win64\ue4ss\Mods\RRWorld`.
- Logs: `...\ue4ss\UE4SS.log` and `...\Mods\RRWorld\RRWorld.log`. RRAutoSave log is beside its own mod. Crashes land in `%LOCALAPPDATA%\arr\Saved\Crashes`.
- Saves: `%LOCALAPPDATA%\arr\Saved\SaveGames`. Backup from before the Phase 2 save test: `%LOCALAPPDATA%\arr\Saved\SaveGames_backup_20261206_123351` (47 files).
- Player in the snapshots is PsyDuck, class `BP_Player_Conductor_C`. Aurora Falls world path: `/Game/Levels/AuroraFalls.AuroraFalls`. Game mode `BP_arrGameMode_C` / `ARRGameModeBase`.
- `GetPlayerPawn` can be nil inside the world. Export does not rely on it alone.
- Switches are spline tracks (`bIsSwitch`, class names containing `switch`). `ADEPRECATED_SWITCH` had 0 instances in the 6 Dec dump.
- Actor ids are `GetAddress` formatted `%X` (uppercase hex, no `0x`). They change every game load. Always take ids from the current `world.json`.

## What is committed

| Commit | What |
|---|---|
| `634351d` | RailLink skeleton. Old injector removed from `prototype`. |
| `56dbeb8` | Phase 0 inventory. |
| `39d072f` | Phase 1 exporter. |
| `c986c59` | Phase 2 host commands, `run.bat`, `send.bat`, `send.ps1`. |
| `6d79196` | JSON writer crash fix. Pushed. |
| `a650d58` | `.gitignore`: `bak-*/` anywhere, `RRMap/data/`, `RRMap/art/`, `RRMap/extract/`. |
| `f6af1eb` | Exporter watchdog fix (`main.lua`, game-thread tick). |
| `fb63b0f` | Export supplies, tender levels and couplings (`export.lua`). |
| `3449dfb` | Phase 3 map (`RRMap`) with icons, switch routes, chooser, brake tint, supplies, map-side names; this file; Phase 3 checklist. |
| `bea3cbd` | `rename_frame` host command and the map's in-game rename option; `/api/command` loopback/JSON guard. |
| `2c1818b` | `kill_map.bat`; `map.bat` calls it first. |
| `bf49b8d` | Phase 4 docs: `INSTALL.md`, README, checklist 20–28, this file. |
| `3b4ba9f` | Phase 5: localhost hub (`RRMap/hub.js`, `bridge.js`, `hubclient.js`), the status page, `server.js` hub mode with file fallback, `map.bat` / `kill_map.bat` start and stop the hub, checklist 29–33. |
| `afcd386` | Phase 6: `PHASE6.md` (transport research and decision), the map page driven by `/api/stream` push with polling fallback and the transport badge, checklist 34–36. No Lua change. Pushed. |
| `62fd95a` | `set_car_brake` host command (`commands.lua`, `features.car_brake` in `export.lua`), allow-list in `bridge.js`, the car popup's Brake On/Off button, checklist 37–42. Lua change: needs a game restart. |
| `3120ab0` | Diamond crossings hidden from the switch UI (drawn as ordinary track). |
| `97c978f` | XZX-22 items 1-3: lists with search and Locate, follow any player or car, coupling bar. Map only. |
| `1d9cfa3` | XZX-22 items 4-6: track colours by spline type with legend and bumpers, cars by type and load with cargo icons (`RRMap/public/icons/products`, old RROx art), layer toggles. Map only. |
| `6ab5e7a` | XZX-22 item 7: old RROx community backgrounds in `RRMap/public/bg` (bg1-5, bg8-10, 10.9 MB) and the inverted hi-res tile choices; `server.js` serves `.jpg`. |
| `06d30a4` | XZX-23 items 8-10: storage cargo/max, facility stores, `freight_max`, generator/compressor valves (`export.lua`, `commands.lua`, `bridge.js`, `map.js`). Lua change: needs a game restart. |
| `f252b1d` | XZX-25: `auto_brake_locos_on_load` (config, default true). After grace, host only, once per world load (`export.load_token`, incremented on LoadMap and when the game mode name changes): `SetBrakeValue(1.0)` on each `bIsLoco` frame, pcall/readback, one events.jsonl ack per loco plus a summary. Retries 50 ticks if no cars yet. Tenders/freight/caboose untouched. Lua change: needs a game restart. |

Everything in this table is pushed to `origin/prototype`. Standing rule from Anthony: push `prototype` right after every commit (plain `git push origin prototype`, never force, never touch `Archived-version`). The working tree should be clean except the ignored folders (`bak-*`, `RRMap/data`, `RRMap/art`, `RRMap/extract`).

The game copy of the Lua was hash-matched to `6d79196` after the 12:51 restart. Map files are not part of the game mod. Refreshing the browser is enough for HTML, CSS, and JS. Restart `RRMap\map.bat` only when `server.js` changed and a server is already bound to port 4732.

## Bridge

Directory: `%APPDATA%\RROxBridge`, which on this PC is `C:\Users\thema\AppData\Roaming\RROxBridge`.

| File | Role |
|---|---|
| `world.json` | Live snapshot, about once a second after grace. |
| `world_tracks.json` | Splines, about every 15 seconds. |
| `inbox.jsonl` | Commands, one JSON object per line, max 4 KB, must end with a newline. |
| `events.jsonl` | Acks. Append-only. Rotates past 1 MB to `events.prev.jsonl`. |
| `ipc_seq.json` | `last_seen_id`, `last_done_id`, `event_seq`. |
| `inbox.lock` | Exclusive lock. Steal it only if the mtime is older than 5 seconds. |

Protocol v2. UTF-8 JSON. A reader must see `complete: true` and a 10-digit `bytes` string equal to the file's byte length (`Buffer.length` or Lua `#text`, not JS `string.length`). The writer uses the placeholder `BYtesPLACE`, then patches the length. Windows `os.rename` does not replace, so the writer deletes the destination first. A torn or short file is ignored. The map keeps the last good world on a torn read, and shows "Waiting for world.json" when the file is missing or `t` is more than 8 seconds old.

Menu snapshots: `in_menu: true`, empty actor lists. Grace: 20 seconds after load, `grace: true`, empty lists, no `FindAllOf`. Caps: 2000 actors, 4000 tracks.

Inbox line:

```json
{"v":1,"id":N,"ts":unix,"cmd":"switch","args":{}}
```

Next id is one past the max of `last_seen_id`, `last_done_id`, and every id already in `inbox.jsonl`. The mod accepts an id greater than `last_done_id`. It skips an id already done, and it skips a `ts` older than 120 seconds or more than 30 seconds in the future, without an ack. A partial trailing line without a newline is ignored. Rotate the inbox past 1 MB only after every remaining id is already `<= last_done_id`.

Ack in `events.jsonl`: `seq`, `boot_id`, `t`, `type: "ack"`, `id`, `cmd`, `ok`, `msg`. Match on `boot_id` plus `id` plus `cmd`. An ack means the command was attempted, not that the player landed on the exact point.

`send.bat` verbs: `ping`; `save [slot]`; `switch <id> <state>`; `engine <id> regulator|brake|reverser|whistle|handvalve <value>`; `teleport <x> <y> <z>`. `send.ps1` parses numbers with InvariantCulture.

On the 13:12 boot, `ipc.last_done_id` was 13. Do not reuse ids 1–13. Read `ipc_seq.json` before choosing the next id. The log line `inbox bad line` at 13:12:11 was a bad line already in the file, not a new command from the map.

## Commands

Host only. NetMode client (3) acks "not host". If `GetNetMode` fails, treat the process as host. The map disables clicks when `host` is false, or `in_menu`, or `grace`.

| Command | How | Live result on 6 Dec |
|---|---|---|
| `ping` | Ack `pong` even with no game mode. | Not re-acked in the successful batch. |
| `save` | `ARRGameModeBase:SaveGame`. Default slot `RRLink1` so RRAuto1–3 are not rotated. Slot characters are `%w_%-`, max 64. Try a plain string, then `FString`. | Not confirmed. No save button on the map. |
| `switch` | `ASCharacter:ServerIncreaseSplineTrackSwitchState`, then `ASplineTrack:SetSwitchStateDirectly`. State is an integer 0–6. State 0 is valid. A plain track (`bIsSwitch` false and `MaxSwitchState == 0`) returns "not a switch". | One switch went to state 0 and the next `world.json` matched. |
| `engine_control` | `control` is regulator, brake, reverser, whistle, handvalve (compressor) or generator (valves: `SetHandvalve*` first, see Map gaps). Try `ControlsSet*Value`, then the plain `Set*`. If the call returns and the readback is more than 0.05 off, try the next setter. Whistle can fall back to `ServerSetFramecarWhistle`. | Porter regulator 0.5 stuck via `SetRegulatorValue`. `ControlsSetRegulatorValue` did not stick. The ack names the setter. |
| `teleport` | `ServerSetNewPlayerLocation` with a Lua table `{X,Y,Z}`, then the vector alone. `FVector` is only a fallback if it is a function. Z is plus `teleport_z_offset` 500. Also accepts `{to:"frame"\|"industry", id}`. Do not call `K2_SetActorLocation`. Coordinate 0 is valid. | Ack said "teleport called, z offset 500". The conductor moved and did not land on the typed point. |
| `rename_frame` | `{id, name?, number?}`. Strips control characters, max 40 characters each, at least one field. Builds `FText(value)` and calls `AFramecar:SetName` / `SetNumber`, then reads `FrameName` / `FrameNumber` back (mismatch is `ok: false`). Chosen over `AFrame::ServerSetName` because `AFrame` is a legacy class with no live instances; `AFramecar.FrameName` is what the save writes as `customFrameName`, and the class has `OnRep_UpdateLocoCustomization`. Client replication not yet confirmed in a multiplayer session. `features.rename` is true in builds that have it. | Not run yet (needs a game restart onto `commands.lua` 0E3BA1459F1A). Lua mock passed. |
| `set_car_brake` | `{id, value, scope?}`. Host only. `value` clamped to 0..1 (bad or missing value acks "bad value"). Calls `AFramecar:SetBrakeValue(value)` on that car, the same setter the loco brake slider ended up using on 6 Dec (`ControlsSetBrakeValue` is the fallback), then reads `MyBrake.BrakeValue` (or `BrakeInput`) back; more than 0.05 off is `ok: false`. The ack also says how many of the other coupled cars (walked through `CoupledCarFront` / `CoupledCarRear`, max 120, cycle-safe) changed by themselves: "0 of 2" means per-car, "2 of 2" means the game spreads it over the train. `scope: "train"` sets the value on every car in the chain, one call each. No raycast RPC, no `ServerToggleTrainBrake` / `ServerSetTrainBrake` (a bool and a player, no analog value). `features.car_brake` is true in builds that have it. | Not run yet (needs a game restart onto `commands.lua` 2398048F925A). Lua mock passed. |
| `rescue_car` | `{id, mode, save_first?}`, mode `rerail_nearest` (default), `rerail_first` or `respawn`. Host only, and only with `config.allow_rescue_car = true`. One at a time. Acks when its job ends (up to a few seconds later). See Stuck-car rescue. | Not run live yet. |
| crane, chute, cheat_money, cheat_xp, teleport_car | Always "not available". | |
| anything else | `ok: false`, "unknown command". | |

Map server and hub allow-list is only `ping`, `switch`, `engine_control`, `teleport`, `rename_frame`, and `set_car_brake` (`ping` added in Phase 5 for the status page's "Ping the game"). Anything else is HTTP 400 "command not available". Ids are stripped to hex and uppercased. The mod also uppercases before compare.

Engine readback fields: regulator `MyRegulator.OpenPercentage` or `ThrottleInput`; brake `MyBrake.BrakeValue` or `BrakeInput`; reverser `MyReverser.ForwardValue` or `DirectionValue` or `ReverserInput`; whistle `Mywhistle.WhistleOpenFactor`; handvalve `Myhandvalvecompressor.OpenPercentage`. If the call works and the value stays, `ok` is false ("called X, value stayed N"). If there is no readback, `ok` is true ("called X, no readback").

FindAllOf class names without the A prefix first. Skip `Default__`, `SKEL_`, and `REINST_`. Do not walk a TArray with `ForEach` or index past `Num`.

Lua JSON is hand-rolled in `RRWorld\Scripts`. Ordered objects use `util.omap`. Arrays use `util.arr`. A plain unknown table encodes as null. Assigning JSON null removes the key. Unicode `\uXXXX` in the decoder advances 6 characters past the backslash on purpose.

## Map

`D:\OpenCode\RailLink\RRMap`. Node built-ins only. No `package.json`. No Leaflet. No CDN.

- `map.bat` runs `kill_map.bat /nopause`, then opens `http://127.0.0.1:4732/` and runs `server.js`. It does not start the game. Do not start a second server on 4732.
- Bind is `127.0.0.1` only. `RRMAP_PORT` overrides 4732. `RRMAP_BRIDGE` overrides the bridge. Tests must use a temp bridge, never the live inbox.
- Polls: world 1 s, tracks 5 s (replace only when `seq` changes), events 400 ms. The page remembers a pending command for 4 seconds and matches the ack on id plus `boot_id`.
- Clicks, when teleport is off, hit in this order: switch (14 px), loco frames (14 px), players (14 px), industries (12 px), facilities (12 px). Turntables are drawn and are not clickable.
- Switch button sends `(state + 1) % (max_state + 1)`.
- Car brake (car popup, not locos): one button, Off sends 0, On sends 1; label from the snapshot (`brake >= 0.5` is On), disabled while a command is in flight, `canCommand()` is false, or `features.car_brake` is not true. `refreshSelection` repaints the button even while it has focus (the rest of the panel is left alone while focused). A car with `coupled_front` or `coupled_rear` also gets "Release brakes on this train" (`scope: "train"`, value 0).
- Loco sliders: regulator 0–1, brake 0–1, reverser -1–1, whistle 0–1, step 0.05, send on release. Handvalve is not a slider. The panel is not rebuilt while focus is inside it, so a poll does not wipe a slider drag.
- Teleport mode sends the click's world X and Y and the first player's current Z. The game then adds 500. The hint says that. There is no save button.
- Industry and facility popups say crane and chute controls are not available. They do not write the inbox.
- Names may contain a literal `<br>` or newlines. `labelOf` collapses those before `textContent`. Do not build the panel with `innerHTML`.
- Settings, top bar, stores track, switch, and locomotive colors in `localStorage` key `raillink-colors`. Freight cars stay gray. Reset restores cream `#e8dcbe`, amber `#e2a84a`, and orange `#d85a30`.
- Ground menu, `localStorage` key `raillink-ground`: `auto` (game map), `height` (game map + height lines), `mini` (game minimap), `none`, `bg6`, `bg11` (old RROx tiles, manual only). Auto picks the game map by level name (`AuroraFalls`, `MesaPlains`, `PineValley`, `LakeValley`, matched in `projection.js` `gameMap`). Never default a level to the old bg6/bg11 tiles.
- Projection matches the old map: `lat = Y / 111300`, `lng = -X / 111300`, then web mercator. Game +X is screen left. Game +Y is screen up. Player nose: UE yaw 0 faces +X, screen `dx = -cos(yaw)`, `dy = -sin(yaw)`. Code is `RRMap\public\projection.js`.
- Track curves are cubic hermite from start, end, and tangents. A tangent longer than 8 times the chord falls back to a straight line. Each stroke is guarded so an unknown type cannot kill the draw.
- Pan was checked numerically: dragging right increases game X, dragging down increases game Y. Zoom keeps the point under the cursor.
- Art extract, only if `art/bg6/10` or `art/bg11/10` is missing: `git archive Archived-version` of `plugins/map/src/renderer/images/bg6` or `bg11`, then `tar --strip-components=5` into `RRMap\art`. bg6 is webp. bg11 is png.
- Game map images (2026-12-06): the game's own map textures, read from `pakchunk0-Windows.pak` (v11, encrypted index, AES key `0x8440A60F42668617AFADC3C4EE2A2580CB61AF2FB4F634A36E3C8EF806DE32AB`, entries plain). `RRMap\extract\tools\pakextract.py` copies the uasset/uexp, `decode_tex.py` decodes inline mip 0 (DXT1, Mesa Maxi/Height DXT5) to `extract\png` (all 6144x6144), `make_tiles.py` writes `art\game\<Map>\<maxi|mini|height>\<L>\<tx>_<ty>.webp` plus `art\game\maps.json`. Rerun all three after a game patch, from `RRMap\extract`: `python tools\pakextract.py --out=raw "E:\SteamLibrary\steamapps\common\Railroads Online\arr\Content\Paks\pakchunk0-Windows.pak" UI/map/minimap/minimapFirstData/LargeMaps/ Blueprint/DA_MM_`, then `python tools\decode_tex.py raw\arr\Content\UI\map\minimap\minimapFirstData\LargeMaps png`, then `python tools\make_tiles.py png ..\art\game`. Python 3.10 with Pillow 9.5 (webp) is already on the PC. Read-only on the game install.
- Game map alignment: image covers +/- OrthographicWidth/2 around world 0,0 (from `DA_MM_<Map>`: Aurora and Mesa 612100 cm, Pine and Lake 408100 cm). In the raw texture +X is right and +Y is down; tiles are rotated 180 so tile (tx,ty) level L has its top-left at X = half - tx*512*cm_per_px, Y = half - ty*512*cm_per_px. Checked on Aurora Falls against live tracks and industries (tracks hug the lake shores) and against railroad.studio's topo (water IoU 0.87; the other 7 rotations/flips score 0.09 or less). Pine and Lake match railroad.studio's topo (river, lake). Mesa uses the same convention but has no outside reference. Evidence composites are on the bot box in `/workspace/rr-maps/calib/`.
- Marker icons (2026-12-06): Settings > Icons = custom / game / dots, `localStorage` key `raillink-icons` (default custom). Custom icons are `RRMap\public\icons\<name>.png` (64 px) and `<name>_32.png`, cut out of two Grok image sheets (chroma key + connected components; the sheets and the cutout script `cut_icons.py` are on the bot box in `/workspace/rr-maps/icons/custom/` and `/workspace/rr-maps/tools/`). Game icons are 128 px copies under `public\icons\game\` (from `extract\icons`). `map.js` `markerKey()` maps a building name/type/class to an icon key; types with no custom icon borrow one (gold smelter -> smelter, stamp mill and dredge -> gold mine, freight depot -> boxcar, railway agency -> telegraph, water well -> water tower). Facilities that sit within 3 m of an industry are skipped as duplicates. Locos and cars turn with `yaw` (mirrored, never upside down) and the loco keeps the Settings colour as a ring; switches get a small dot in the Settings switch colour (always filled; the route is drawn by the switch legs below); the player arrow rotates with the same nose maths. Size is 14-28 px by zoom. Any icon that has not loaded draws the old circle. `server.js` already serves `public\` so no restart is needed, only a page refresh. Backups of the pre-icon files are in `RRMap\bak-icons\`.
- Switch orientation (2026-12-06): no Lua change. `world.json` switches have only x/y/z, class, state, max_state, so `map.js` joins each switch to its spline in `world_tracks.json` (same id; `start` = the points/toe end, `end` = where the legs leave, `connections` start1/end1/end2/end3). Facing = start -> end. SwitchState indexes the end splines: state 0 = end1, 1 = end2, 2 = end3. Measured against the connected splines (all 38 switches on the Aurora Falls snapshot, handedness matched the class every time): right switch end1 = through, end2 = right branch; left switch end1 = LEFT branch, end2 = through (so state 0 on a left switch is the diverging route); 3-way end1 = left, end2 = through, end3 = right. Map draws the set leg bright green with an arrowhead pointing away from the toe, the other legs dim grey, L/R letters at the branch tips from zoom 10, and a minimum glyph size so it reads zoomed out. The switch panel shows type, points-face compass heading, branch side, what the current state is, and what each state does. Settings > Switch routes toggles it (`localStorage` raillink-switchlegs). The state meaning is inferred (11 of 11 half-connected switches agree), not read from the game; flip a lever in game and watch one switch to confirm. Backups in `RRMap\bak-switch\`. Browser refresh only.
- Overlapping switch clicks (2026-12-06): hit-testing uses the whole drawn glyph (nudged toe icon plus every leg polyline, 8 px or half-icon tolerance), so a click on a branch selects that switch. A click that hits more than one switch, or a switch plus a loco or car, opens a Choose popup listing each hit (type, heading and current route for switches). Hovering a row highlights that switch on the map; picking one opens its normal panel. A single hit still opens the panel directly. At zoom 11 and closer, coincident toe icons (world distance under 80 cm) slide a short way along each switch's facing so both stands are visible; the legs stay on the true toe. Aurora Falls has two such back-to-back pairs. Backups in `RRMap\bak-switch2\`. Browser refresh only.
- Brake tint (2026-12-06): no Lua change. `export.lua` already exports `frames[].brake` for cars and locos (`AFramecar.MyBrake.BrakeValue`, falling back to `BrakeInput`), a float 0..1 (live snapshot: 0, 1, and ramp values like 0.00168). It is the brake lever/valve value, not a separate handbrake reading. `map.js` tints each car and loco icon toward red in proportion to that value (custom and game icons recoloured over their own pixels only, dots mixed toward red; under 1% draws untinted); a missing value counts as 0. Settings has a Brake tint checkbox (`raillink-braketint` in localStorage, on by default). The car and loco popup shows a live "Brake" percentage and the Choose popup rows end with "Brake: NN%". (Note: this bullet was rewritten from notes on 2026-12-06 after the original text was lost in a bad edit of this file; the behaviour is as described.)
- Supplies and names (2026-12-06): Lua change, needs a game restart (installed copy matches `RRWorld\Scripts`, backups in `RRWorld\bak-supplies`). `export_frame` now also exports `is_tender`, `fuel_type` (1 coal, 2 wood), `sand {amount,max}` (`Mysander.SandAmount/MaxSandAmount`), `tender {fuel,fuel_max,water,water_max}` (`MyTender.CurrentFuelAmount/MaxFuelAmount/CurrentWaterAmount/MaxWaterAmount`), `coupled_front` / `coupled_rear` (frame ids from `CoupledCarFront/Rear`), and `boiler.water_max / fuel_max / pressure_max`; every read is pcall-wrapped. Before the restart the file has only boiler water and fuel with no max, so the popup shows plain numbers and dashes. The loco popup shows Sand, Boiler water, Firebox fuel and the tender water and fuel as bars with `cur / max (pct)`, red under 15%; a tender comes from a coupled tender frame, else one parked within 15 m, else the loco's own tender; a tank engine (no tender, new export) hides the tender rows; amounts are in game units. Names: the pencil in the car and loco popup saves to `RRMap\data\names.json` through `GET/POST /api/names` (needs a `map.bat` restart; before it the pencil is disabled with a hint). Key is `n:level|type|number|game name` when that is unique among frames, else `id:level|frameId` (frame ids change every game start, so those names last one session only). 40 chars max, control chars stripped, atomic UTF-8 no BOM write, loopback Host/Origin and JSON content type required. Custom name shows in the popup title, chooser rows and canvas hover tooltip, with the game name in small text; "Use game name" clears it. Renaming in-game is not implemented: `AFrame.ServerSetName/ServerSetNumber` and `AFramecar.SetName/SetNumber` exist in the dump but were not tried.
- In-game rename (2026-12-06): the rename editor has "Also rename in game (host only)" and a "Number in game" field. Save stores the map name first, then posts `rename_frame` through `/api/command`; the ack (8 s timeout) shows in the name block as "In game: ..." or "Game rename failed: ...". The box is disabled unless `canCommand()` and `features.rename === true`. After an ok ack, the next snapshot that shows the new game name/number drops the old key's override (or moves it to the new key if it differs); any override equal to the game name is dropped. "Use game name" never blanks the in-game name. `/api/command` now needs a loopback Host/Origin and `Content-Type: application/json` (`send.bat` writes the inbox directly and is unaffected). Backups `RRWorld\bak-rename`, `RRMap\bak-rename`.
- kill_map.bat (2026-12-06): stops only the node process whose command line has this folder's `server.js`, plus the node process owning the `127.0.0.1:4732` LISTEN socket (command lines can be blank from a limited token, so the socket is the reliable match). `Stop-Process`, then `Win32_Process.Terminate` if access is denied. Non-node owners are reported, not killed. Prints what it killed or `no map server running` and whether 4732 is free; pauses unless `/nopause`. Original `map.bat` in `RRMap\bak-killmap`. Restarting the server from an agent shell: clear `RRMAP_PORT`/`RRMAP_BRIDGE` first (a leftover `RRMAP_PORT=4796` once started it on the wrong port).
- Tiles: levels 0-3 are 6144, 3072, 1536 and 768 px. The page draws level 3 first, then the finest level where one image pixel is at most 1.25 screen pixels. `server.js` serves `/game/maps.json` and the tiles.
- Closing the page does not touch the game. The server only reads snapshots and appends an inbox line when a click sends an allowed command.

Phase 3 checklist items 13–19 are written and not signed off by Anthony after the ground-image fix and the Settings menu. There is no browser tool in this environment. Verify the server with HTTP against a temp bridge. Do not claim the canvas was clicked.

Flicker fix (2026-12-06, client only, no server.js change): the page used to set `world = null` and `tracks = null` on any missing or stale poll, and the 5 s tracks poll then redrew the track for one second before the next world poll wiped it again, so the track blinked. Now map.js keeps the last good world and tracks on any missing, torn, stale or failed poll, shows an overlay (#stale) only after 5 s of bad polls or at once when the server says stale, disables commands while not live, keeps the last live markers through menu and grace snapshots of the same level, keys tracks on oot_id:seq (seq restarts every boot), ignores an empty track list for the same level, drops tracks when the level changes, guards each draw stage separately, and has one in-flight request per poll. Refresh the page; no map.bat restart. Backups are in RRMap\bak-flicker\. If the overlay says the game stopped exporting, the exporter is dead: UE4SS.log showed Lua::Registry::get_function_ref Ref was not function at 13:14:03 right after seq 103, and only a game restart brings it back.

## Hub (Phase 5)

- Files: `RRMap\hub.js` (the sidecar), `RRMap\bridge.js` (shared file-bridge code: snapshot reader, inbox lock and id rules, command allow-list, folder watcher), `RRMap\hubclient.js` (used by `server.js`), `RRMap\public\hub.html` + `hub.css` + `hubpage.js` (the status page at `/hub.html`). Node built-ins only.
- Protocol is PLAN.txt 6.5: JSON lines on 127.0.0.1:4733 (`RRHUB_PORT`), max 64 KB a line. `hello` -> `challenge {nonce}` -> `auth {mac}` with mac = hex HMAC-SHA256(token, nonce + client_id); a bad mac gets "auth failed" and the socket is closed; anything else before auth closes it. Requests `ping`, `state`, `events`, `tail`, `sub`, `unsub`, `cmd`; a cmd answer carries `cmd_id` (the inbox id). Pushes `ev {seq, topic: world|tracks|events, data}`; a world over the line cap is sent as `{big: true, seq}` and clients read `world.json`. Idempotent on (client_id, id) for 2 minutes. A client with more than 1 MB queued is dropped. Non-loopback peers are refused.
- `%APPDATA%\RROxBridge\hub.json` `{proto, port, pid, hub_id, started}`, no secret, written after listen. `hub.token` is 64 hex chars, created once, `icacls /inheritance:r /grant:r <user>:F`. The token is never logged, never in `/api/status`, never on a command line. On Windows a killed hub leaves `hub.json` behind; that is harmless (connect is refused, the map uses files, the next hub overwrites it).
- `server.js` ipc mode: `RRMAP_IPC` or `RRMap\rrmap.json` `{"ipc": "auto"|"files"|"hub"}`, default `auto` (PLAN said `files` for the first release; `auto` was chosen because the fallback is automatic and tested, and `files` stays the panic switch). While the hub is connected, `/api/world` serves the hub's last pushed world (if under 3 s old) and `/api/command` goes through the hub with a 2.5 s timeout; a timeout is HTTP 503 "the hub did not confirm the command", never a silent re-send through the files. The client pings every 2 s and drops the hub after 5 s of silence (tested: 5.3 s for a frozen hub, 0.25 s for a killed one), then reconnects every 3 s. `send.bat` still writes the inbox directly under the same lock.
- `/api/status` now also has `transport` (active, ipc, hub state, watch, last snapshot), `exporter` (state, seq, age, host, commands seen/done) and `rrworld_log` (path, last watchdog line, last 15 lines of `RRWorld.log`; path from `RRMAP_RRWORLD_LOG` or `rrmap.json` `rrworld_log`). All `/api/stream` requests need a loopback Host.
- `map.bat` sets `RRHUB_QUIET=1` and runs `start "" /b node hub.js` so the hub shares the map window. `kill_map.bat` stops node running this folder's `server.js` or `hub.js`, or owning 4732 / 4733; only the map port decides its exit code. Hub log: `RRMap\logs\hub.log` (rotates at 1 MB, gitignored). `RRMap/rrmap.json` is gitignored too.
- Tests (box, temp bridge, ports 47322/47333; also on the PC): files push, hub connect, hub world push, command via hub, inbox line written, bad Host refused, bad token rejected, unauthenticated request closed, idempotent repeat writes one line, kill hub -> files, frozen hub -> files, restart hub -> hub again, ipc files ignores a running hub, a 79 KB world served from the file. Backups: `RRMap\bak-phase5\`.

## Transport (Phase 6)

- Result: there is **no safe in-process socket or pipe for RRWorld** on this UE4SS v4.0.0 install, so RRWorld stays on files and the push happens outside the game: the map server and the hub watch `%APPDATA%\RROxBridge` (`fs.watch` plus a 1 s safety poll) and push to the page over SSE (`/api/stream`). Details and the before/after are in `PHASE6.md`.
- Why: no socket DLL ships with the game or UE4SS; `UE4SS.dll` exports 4511 symbols and none are `lua_*` / `luaL_*`, so a LuaSocket-style C module cannot link; UE4SS 4 Lua is 5.4 (no LuaJIT FFI); a Lua `io.open` write to a named pipe blocks the game thread when the reader stalls; `io.popen` spawns a process on the game thread and also blocks on a full pipe. Any of those breaks the "no blocking call on the game thread" rule. A C++ UE4SS mod could do it but means a native DLL in the game process, a new crash surface, for well under 1 s gain.
- The page: `map.js` opens `EventSource("/api/stream")`; `world` / `tracks` / `events` notices trigger the same fetches as before (one in flight, a second notice during a fetch queues one re-fetch). While the stream is healthy (a `status` notice every 2 s), the 1 s world poll runs every 5 s and the 0.4 s events poll every 4 s as a safety net; after 5 s without a notice the page polls at the old rates. The single synchronous `draw()` and the keep-last-good rules are unchanged. Badge `#transport`: "live · hub", "live · files", "polling".
- Off switch: none needed for the game (nothing changed there). For the page, a browser without `EventSource` or a dead stream simply polls. `{"ipc": "files"}` in `RRMap\rrmap.json` drops the hub but keeps the server's own watch-and-push.

## Car brakes

- Dump facts (`phase0/raw/arr.hpp`, `UE4SS_ObjectDump.txt`): `AFramecar` has `MyBrake` / `MyBrake2` / `MyBrake3` (`AAirBrake`, property `BrakeValue`, `OnRep_UpdateState`, no server function of its own), `BrakeInput`, `PrevBrakeValue`, and the functions `SetBrakeValue(float)`, `ControlsSetBrakeValue(float)`, `SetBrakesTrain(float)`, `SyncFramecarBrakes(float)`, `SyncBrakeWithDelay(float, float)`, `ApplyControlBrake`, `ApplyBrakesTrain`. `ASCharacter` has `ServerToggleTrainBrake(char)` and `ServerSetTrainBrake(frame, bool)`. There is no handbrake property on cars; `MyBrake` is the brake wheel/lever value the export already reads.
- Chosen: `SetBrakeValue` per car, because it is the call the loco brake command already proved on 6 Dec (every `engine_control` brake ack says "called SetBrakeValue"), it takes an analog value, and it needs no player. `SetBrakesTrain` / `SyncFramecarBrakes` are the train-wide ones and are not used, so one car is one car unless the game itself spreads it.
- Per-car or per-train is not proven yet. The 6 Dec snapshots show neighbouring cars with different brake values at rest (1, 0, 0, 0, ...), which fits per car. The first live `set_car_brake` ack settles it ("N of M coupled cars also changed"); note the answer here.
- Replication to clients is not confirmed (no multiplayer test). `BrakeValue` on `AAirBrake` has an `OnRep`, so a host-side change should replicate.
- Backups: `RRMap\bak-carbrake` (bridge.js, map.js, map.css, docs) and `RRWorld\bak-carbrake` (commands.lua, export.lua). Installed Lua matches the repo (hash-checked) while the game was running; hot reload is off, so it only takes effect after a game restart.

## Map gaps (XZX-22 / XZX-23, 2026-12-06)

- Lists (`#lists`): tabs Locos / Tenders / Caboose & misc / Freight / Players / Industries (industries plus de-duplicated facilities); tab in `localStorage` `raillink-listtab`. Groups come from `frameGroup` (loco flag, tender flag or type, caboose/waycar/coach/plow types, freight). Locate = centre, zoom to at least 12.5, 3.2 s flash ring, open the popup. Lists, coupling bar and layers rebuild at 1 Hz only when their signature changes and never while a pointer is down on them (`uiHold`), so clicks are not eaten.
- Follow: `followTarget {kind: player|frame, id}` (id null = first player). The top button shows "Following <name> ✕"; Esc, drag or the button stop it. A followed target gets a dashed cyan ring.
- Coupling bar (`#consist`): walks `coupled_front` / `coupled_rear` from the selection; end states uncoupled, link unknown (id not in the snapshot), one-way link (the neighbour does not point back), loop. Front of the selected car is on the left.
- Track types: `world_tracks.json` `class` + `type` (ESplineTrackType). `trestle_wood_*` wooden trestle, `trestle_steel_*` steel trestle, `bridge_truss*` truss bridge, `wall_*` wall, type Ballast = ballast bank (bed only), type Bumper = bumper (stop bar at the unconnected end), Tunnel dashed. Aurora Falls counts: 185 wooden trestle, 27 truss, 13 steel trestle, 8 wall, 5 ballast, 1 bumper.
- Cars: RROx default colours per type (`CAR_COLORS`, from the old `settings.ts`), tenders dark grey. Fill = `freight_amount / freight_max`; without `freight_max` a loaded car is drawn full and the popup says "loaded". Cargo icons are the RROx product PNGs (black line art) on a light badge.
- Layers: `localStorage` `raillink-layers` `{layers, tracks, open}` and `raillink-carstyle`. Facilities layer = industries whose marker is a water tower, water well, sand house, coal tower or firewood rack, plus the facilities list.
- Backgrounds: bg1-5 (Pine Valley community maps) and bg8-10 (Lake Valley satellite) are 2000 px JPGs from `origin/Archived-version:plugins/map/src/renderer/images/`, drawn over world X/Y +/-200000 cm (the old RROx bounds, same as the bg6/bg11 tiles). Total 10,871,322 bytes, under the 20 MB limit, so they are committed (same blobs as Archived-version). "Inverted" = the bg6/bg11 tiles through canvas `filter: invert(1)` (the old RROx options 7 and 12). Only meaningful on Pine Valley / Lake Valley.
- Cargo names: `AStorage.storagetype` is an FString the game leaves empty. `export_storage` now also sends `holds` (`HoldableFreightTypes`, a `TArray<EFreightType>` read with `GetArrayNum` and 1-based indexing up to Num, capped at 16, every access pcall-wrapped) and `max` (`MaxItemsNum`); `type` falls back to the first holdable type. The map falls back further to the crane's freight type, then to a short table of certain cases (water tower/well water, sand house sand, coal tower coal, woodrick firewood, coal mine and iron ore mine outputs, oilfield crude, sawmill input logs).
- Stops: `facilities[].stores [{type, amount, max}]` from the actor's own `Storage` (`AWaterTower` / `ASandHouse`) or its product storages. `facility_kind` now skips the coal mine and adds woodrick/firewood as `firewood`. The popup uses `stores`, else the industry with the same id.
- `frames[].freight_max`: `AFreight.MaxFreight<Type>` for the current type (Logs, SteelPipes, CrudeOil, IronOre, Coal, CrateTool, Rail, RawIron, Lumber, Cordwood, OilBarrel, SeedPallets, StrawBale, Grain, Water, Cattle, Meat, GoldOre, RefinedGold, GoldIngots), else `maxfreight`, else null. `frames[].generator_valve` = `Myhandvalvegenerator.OpenPercentage`.
- Valves: `engine_control` control `generator` (new) and `handvalve` (compressor). Methods `SetHandvalveGenerator` then `ControlsSetGeneratorValue`, and `SetHandvalveCompressor` then `ControlsSetCompressorValue`, value clamped 0..1, readback from the valve's `OpenPercentage`; a loco without the valve acks "this loco has no generator valve" without calling anything. Host only through `run()`. `generator` is in `bridge.js` `CONTROLS` (the hub uses the same list). Not used: `ServerSetRaycastHandvalve` (raycast RPC). `features.valves` / `features.cargo` mark the build; without `valves` the sliders are greyed with "restart the game".
- Not proven live: the game was not running when this was installed, so `holds`, `max`, `stores`, `freight_max` and the valve setters are tested only against mocks (`lupa` mock of the UE4SS objects, and a fake exporter driving the real map in headless Chrome). On the old build the Shay, Porter and Mosca exported `handvalve` null, so they may have no compressor valve at all. Checklist 50-54.
- Backups: `RRMap\bak-lists`, `bak-layers`, `bak-bg`, `bak-partb`; `RRWorld\bak-gap` (repo copies) and `RRWorld\bak-gap\installed` (the game's copies before install).

## Auto-brake locos on load (XZX-25, 2026-12-06)

- Config: `RRWorld\Scripts\config.lua` `auto_brake_locos_on_load = true`. An explicit `false` turns it off; a missing key still means on. Restart the game after editing. Host only (`is_host`); a client logs one skip line and does not touch brakes.
- Load detection: `export.lua` increments `state.load_token` in `on_load_map` (`RegisterLoadMapPostHook`) and when the game mode name changes in `tick` (a different world or save). Both also restart the 20 s grace period, same as before. `commands.poll` (every 100 ms) runs `maybe_auto_brake` after reading the inbox. It waits until `export.is_live()` (grace is over). It keys the work on `load_token`, so it does not re-fire every tick, and it does fire again after a later load. It does not use `boot_id` (that is per script start, not per world).
- If `FindAllOf("Framecar")` is empty it retries for 50 ticks (~5 s) and then writes one failed event "no cars after 50 ticks, skipped". Preview models are skipped. A locomotive is `bIsLoco` (not a type-name guess), so tenders, freight and cabooses are left alone.
- Setter: the existing `set_one_brake` path, `SetBrakeValue(1.0)` then `ControlsSetBrakeValue`, pcall and `MyBrake.BrakeValue` readback. Each loco gets an `ipc.ack` (`cmd` `auto_brake_locos`, `id` 0, `type` ack) so it shows in events.jsonl; a summary line follows. Applying also makes `poll()` return true so the same tick exports a snapshot with the new brake values. The live inbox is not written.
- Not proven live: mock-tested only (`lua/test_auto_brake.py`). Checklist 55-58.
- Backup: `RRWorld\bak-autobrake` (repo and installed copies).

## Stuck-car rescue (XZX-24, 2026-12-06)

- Approved by Anthony with two exceptions, for this feature only: the car-move/respawn ban is lifted for `rescue_car`, and `ASCharacter::ServerSetRaycastCoupler(car, front, State)` may be called to open couplers. Cheats, `teleport_car`, `AutoSaveGame`, `K2_SetActorLocation` and every other raycast RPC stay banned.
- Gate: `config.allow_rescue_car` (default false) in `commands.lua`; `features.rescue_car` in world.json mirrors it so the map can grey the button. Host only via `run()`. `bridge.js` allow-lists `rescue_car` with mode in {rerail_nearest, rerail_first, respawn} and `save_first` boolean (hub uses the same list).
- Uncouple (all modes): for each end that reports `CoupledCarFront` / `CoupledCarRear`, one `player:ServerSetRaycastCoupler(car, front, config.rescue_uncouple_state)` (default false = open, a guess: `SpawnFrameCar` and the save use true for a normal closed coupler). Never called twice on one end. If the link is still reported the step says so and the rescue continues (the move should separate them). If the RPC throws, nothing moves.
- Target: live tracks (`StartLocation`, `endlocation`, `StartTangent`, `EndTangent`, the same cubic the map draws), plain track only (spline type Track, Ballast, Bridge or Tunnel; not switches, crossings, bumpers, turntables or the coaling tower; at least 1 m long). A point is "occupied" when another car's centre is within 9 m; candidates are tried along the piece (u 0.1-0.9). Yaw = track tangent, turned 180 when that is nearer the car's own heading. Z = track z (live data: car z == rail z).
  - `rerail_nearest`: closest sampled point on any plain track.
  - `rerail_first`: middle of the plain track whose object name has the highest numeric suffix (the design's "first track"; it may be the newest piece rather than the first one laid; checklist 62 asks Anthony to confirm).
- Rerail: `ServerSetSimcarRerailInProgress(car, true)`, `ServerRerailFramecarToNewLocation(car, {X,Y,Z}, {Pitch=0,Yaw,Roll=0})`, then readback every ~300 ms for up to ~2 s; ok when within 3 m; `ServerSetSimcarRerailInProgress(car, false)` always follows (also on errors).
- Respawn: preflight (FrameType known, `SpawnFrameCar` and `ServerUnregisterAndDestroyCar` exist, a target found). Writes a `rescue_car_snapshot` event with type, name, number, paint, smokestack, headlight, freight, fuel, water, tender and sand, then `player:ServerUnregisterAndDestroyCar(car)`, waits until the car is gone (else stops: "nothing spawned"), then `gm:SpawnFrameCar` with all 33 parameters (couplers true, headlights off, markers 0, regulator 0, brake 1, reverser and valves kept). The new car is the new frame of the same type within 20 m of the target (or the return value if the game returns one). `AddFrameCarToList` is called only when `arrGameStateBase.FrameCarArray` is readable and lacks the new car (never blindly, to avoid duplicates in the save). Name, number and paint are re-applied with `SetName` / `SetNumber` / `SetPaintType` if the spawn ignored them. The new car has a new id.
- Save first (optional): the existing `save` path, `ARRGameModeBase:SaveGame("RRLink1")` (never `AutoSaveGame`); if it fails the rescue stops before changing anything. Not confirmed live (the `save` command was never confirmed either).
- Ack: one `rescue_car` ack per command, written when the job ends (the map waits 15 s), with every step joined by "; ". Jobs run in `commands.poll`, one at a time; a second rescue acks "another rescue is still running". 20 s hard timeout.
- Risks: nothing here has run in the real game. The coupler State meaning is a guess. The rerail RPC may need the car to be "derailed" or may move the whole train. Respawn can lose the car if the spawn fails after the delete (preflight lowers that chance; the snapshot event records what was there; the backup save is the real safety net), can leave the save with a stale list entry, and loses anything not passed to `SpawnFrameCar` (custom lights, wear, exact couplers). Locos are allowed; respawning one resets its fire state to what was read.
- Tests: `lua/test_rescue.py` (lupa mock of the game objects: every mode, failures, gating, client, second rescue), `gap/scenarios.js rescue` (headless popup: off, on, respawn confirm, client). Checklist 59-64.
- Backups: `RRWorld\bak-rescue` (repo + installed + docs), `RRMap\bak-rescue`.

## Lua layout

`RRWorld\Scripts\`: `config.lua`, `util.lua`, `ipc.lua`, `export.lua`, `commands.lua`, `main.lua`. Loaded from `Scripts\main.lua`. The live tick is 100 ms. World export is every 10 polls, or immediately after a command. Tracks every 15 s. Log line for a good boot: `ready: phase 2 commands`.

`run.bat` copies `RRWorld\Scripts\*.lua` into the game mod folder and then starts the game. Run the copy step by hand if he asks for an install without a launch. Do not run the bat.

## Where the work stopped

Latest (6 Dec 2026, evening): XZX-25 (auto-brake locos on load) is pushed as `f252b1d`. XZX-22 and XZX-23 were already pushed (`97c978f`, `1d9cfa3`, `6ab5e7a`, `06d30a4`). The new Lua is installed in the game folder (hash-matched) but needs Anthony to restart the game; checklist 43-49 need only Ctrl+F5, 50-54 need the restart. Older notes below.

Phase 0, 1, and 2 source are committed and the 12:51 boot proved switch, regulator, and a teleport near-miss. Phase 3 map exists on disk and is uncommitted. Anthony has used the page. He rejected the Lake Valley image on Aurora Falls, and that default is fixed. He then asked for the Settings color menu, and that is in `RRMap\public`.

A later boot at 13:12 loaded Aurora Falls and exported through seq 103 at 13:14:03. The log then went quiet while `arr` was still running. Do not treat that as the current boot. Read `world.json` `boot_id`, `seq`, and `t` before believing any id or any "the exporter is dead" note.

Phase 4 docs are done (2026-12-06): `INSTALL.md` (install, turning RRWorld off without touching RRAutoSave, RRAutoSave off and how to re-enable it, restart every 1–2 hours, map.bat / kill_map.bat, Settings, supplies, names and in-game rename, troubleshooting), README status, and `TEST_CHECKLIST.txt` items 20–28. Items 20–28 are not signed off; 22, 24 and 25 need the game restarted onto the current Lua. Phase 5 (localhost hub) is done (2026-12-06, see "Hub (Phase 5)"); checklist items 29–33 are not signed off. Car brakes are built and installed (2026-12-06 evening) but not yet run in the game; checklist 37–42 are open. Phase 6 is done as push from the map server and hub (`PHASE6.md`; no in-game socket, no Lua change); checklist items 34–36 are not signed off. All planned phases are now built. Multiplayer web sharing and gamepad stay out.

## If something breaks

- Exporter fix log lines (game restart needed after install): `watchdog: armed every 5000 ms`, `tick armed (startup): LoopInGameThreadWithDelay 100 ms`, `ready: phase 2 commands, game-thread tick`. `watchdog: no tick for N s ..., re-arming #k` means it recovered by itself. Old Lua is in `RRWorld\bak-watchdog` and in the game mod's `bak-watchdog`.

- Tick silent and `world.json` frozen: read the end of `UE4SS.log` for `LUA_ERRRUN`. The 12:39 failure was the gsub escaper. The fix is the byte loop in `ipc.lua`, commit `6d79196`.
- Commands ack "not found": the id is from an older boot. Read the current snapshot.
- A line sits in the inbox with no ack: it is older than 120 seconds, the id was already done, or the tick is dead.
- Map says "Waiting for world.json" while the file exists: `t` is more than 8 seconds behind, or `complete` / `bytes` do not match the file length.
- Map shows the wrong ground: Ground is set to an old bg6/bg11 option. Set it to Auto. If Auto shows nothing, check `/game/maps.json` loads and `art\game` exists; restart `map.bat` after a `server.js` change.
- Port 4732 already in use: an old `node server.js` is still running. Run `RRMap\kill_map.bat` (or just `map.bat`, which calls it).
- Hub trouble: put `{"ipc": "files"}` in `RRMap\rrmap.json` and rerun `map.bat`; the map is then exactly the file-only map. Read `RRMap\logs\hub.log`.
