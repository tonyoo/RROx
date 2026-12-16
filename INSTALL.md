# RailLink install and everyday use

RailLink has two parts:

- **RRWorld**: a UE4SS Lua mod inside the game. It writes the live world to `%APPDATA%\RailLink` and runs host commands from the inbox there.
- **RRMap**: a local web map at http://127.0.0.1:4732/. It reads those files. It never starts or stops the game.
- **Hub** (optional, Phase 5): `RRMap\hub.js`, a helper on 127.0.0.1:4733 that watches those files, pushes changes to the map and queues the map's commands. `map.bat` starts it. If it is not running, the map uses the files directly.

Game install on this PC: `E:\SteamLibrary\steamapps\common\Railroads Online`. UE4SS v4.0.0 is already attached. The mods folder is `...\arr\Binaries\Win64\ue4ss\Mods` (called `Mods` below).

## Installer (v0.1.0 and later)

`RailLink-Setup-v<version>.exe` from the GitHub Releases page does the steps below for you: it finds the game through Steam (or lets you browse), installs UE4SS v4.0.0 only when the game has none, copies RRWorld (keeping an existing `config.lua`; the new default goes to `config.lua.default`), adds `RRWorld : 1` to `mods.txt` above the Keybinds block, and installs `RailLink.exe` (the map and hub in one program, no Node.js needed) to `%LOCALAPPDATA%\Programs\RailLink` with Start Menu shortcuts. Its uninstaller removes RRWorld and the program and leaves UE4SS unless you tick the box. How it is built: `release/README.md`.

The manual steps below still work and are what the portable zip needs.

## Install RRWorld (UE4SS already present)

1. Close the game.
2. Back up `Mods\mods.txt` (for example copy it to `mods.txt.bak`).
3. Copy the repo folder `RRWorld\Scripts\*.lua` into `Mods\RRWorld\Scripts\`. Create the folders if they are missing. The six files are `main.lua`, `config.lua`, `util.lua`, `ipc.lua`, `export.lua` and `commands.lua`.
4. In `Mods\mods.txt`, make sure there is a line `RRWorld : 1` **above** the `; Built-in keybinds, do not move up!` comment and `Keybinds : 1`. Edit with Notepad and keep it UTF-8. Do not use PowerShell `Set-Content` on it (that writes UTF-16).
5. Start the game. In `Mods\RRWorld\RRWorld.log` you should see `script loaded`, `watchdog: armed every 5000 ms`, `tick armed (startup): LoopInGameThreadWithDelay 100 ms` and `ready: phase 2 commands, game-thread tick`.
6. Load a world, wait out the 20 second grace period, and check that `%APPDATA%\RailLink\world.json` updates about once a second.

Hot reload is off (`EnableHotReloadSystem = 0`), so **any Lua change needs a full game restart**. Settings are in `RRWorld\Scripts\config.lua` (restart after editing). `allow_cheats` and `allow_teleport_car` stay `false`. `auto_brake_locos_on_load` (default true) puts the brake on every locomotive once the world has finished loading (host only; tenders, freight and cabooses are left alone). Set it to `false` to turn that off, then restart the game. `allow_rescue_car` (default **false**) turns on the stuck-car rescue below. `allow_uncouple` (default **true**) turns on the Uncouple front / Uncouple rear buttons; it is independent of the rescue setting. `rescue_uncouple_state` (default false) is the coupler value both the uncouple button and the rescue send to open a coupler and should only be flipped if the first test shows couplers closing instead.

## Turn RRWorld off (without touching RRAutoSave)

- Change only the RRWorld line in `Mods\mods.txt` to `RRWorld : 0` and restart the game. Leave the `RRAutoSave` line and the Keybinds lines exactly as they are.
- Do not delete files from `Mods\RRAutoSave`. To turn RRWorld back on, set `RRWorld : 1` and restart.

## RRAutoSave is currently off

On 6 Dec 2026 (6:25 PM ET) RRAutoSave was turned off at Anthony's request: `Mods\mods.txt` has `RRAutoSave : 0`. The previous file is `Mods\mods.txt.bak-rrautosave`. The mod folder itself was left in place.

- **While it is off the game does not autosave through that mod. Save by hand before you quit or restart.**
- To turn it back on: set `RRAutoSave : 1` in `Mods\mods.txt` (keep it above `RRWorld : 1` and above the Keybinds comment), save as UTF-8, then restart the game. Its log is `Mods\RRAutoSave\RRAutoSave.log`.

## Restart the game every 1-2 hours

Long sessions with UE4SS Lua mods slowly build up memory and hitches, and the 6 Dec exporter stalls happened late in long sessions. Save, quit and restart the game about every 1 to 2 hours. The map can stay open; it shows "Waiting for world.json" until the new session exports, then carries on.

## The map

- **Start or restart:** double-click `RRMap\map.bat`. It first runs `kill_map.bat /nopause` (stops an old map server and hub if they are running), starts the hub in the same window, opens http://127.0.0.1:4732/ and runs `node server.js`. Close the window to stop both. Node.js must be installed.
- **Stop only:** double-click `RRMap\kill_map.bat`. It stops only the node processes that run this folder's `server.js` or `hub.js`, or own `127.0.0.1:4732` / `127.0.0.1:4733`, never other node programs or non-node programs. It prints what it killed (or `no map server running` / `no hub running`) and whether ports 4732 and 4733 are free. It pauses at the end; `kill_map.bat /nopause` does not.
- **After an update:** HTML, CSS or JS changes need only Ctrl+F5 in the browser. A `server.js` change needs `map.bat` again (it restarts the server itself). A Lua change needs a game restart.
- The server binds `127.0.0.1` only unless you turn on remote access (see "Sharing the map"). Writes (`/api/command`, `/api/names`) need a loopback Host/Origin and a JSON body, or a **full** invite session.

### Sharing the map

Invite links let a friend open the map. They are **off by default**: with nothing set, the map listens on 127.0.0.1 only. To turn them on, put `{"remote": true}` in `RRMap\rrmap.json` (next to `RailLink.exe` in the packaged copy) and restart the map; it then listens on all addresses. Click **Share** in the top bar (only you see it, on this PC) to make a **view** link (map and live data only) or a **full** link (same permissions as you, including every train command). Each link works once: opening it swaps it for a browser session. Each link works once, but a visitor who used one keeps their access (view or full) when they close and reopen the browser, without a new link: the browser keeps a cookie, and with **Remember by IP** on (the default, in the Share panel) the same IP address gets it back even if the cookie is gone. Shared access is kept in memory only. It ends when RailLink restarts, when the game restarts, when the game goes back to the menu or loads a world again, or when you revoke someone or press **Reset all shared access** in the Share panel. **Remember by IP caveat:** everyone behind the same router or IP address (same household, office or mobile network) shares that access; turn it off if that matters. The Share panel lists who has access (IP, permission, last seen) with a Revoke button for each.

**Forward TCP 4732 on your router to this PC and allow it in Windows Firewall.** Do not forward 4733 (the hub stays on this PC). The Share panel builds the link with your public IP (detected, or `"public_host"` / `"public_port"` in `rrmap.json`); a home IP can change, so make new links if it does. The connection is plain HTTP.

> **Warning:** a full link can run commands in your game as host until you revoke it in the Share panel, reset shared access, restart RailLink, or the game restarts or reloads the world.

### Top bar and Settings

- **Game map images:** RailLink builds them from your own game files the first time it starts (and again after a game update): about 2 minutes, about 130 MB in `art\game` next to `RailLink.exe` (or `RRMap\art\game` when you run `map.bat` from the repo). The map works meanwhile and the hint line shows the progress; the images appear by themselves when done. If the game is not found in your Steam libraries, put `"game_dir": "D:\\Games\\Railroads Online"` in `rrmap.json` and run `RailLink.exe --rebuild-art`. Nothing from the game is shipped with RailLink, and the game files are only read.
- **RailLink window:** starting `RailLink.exe` (or the RailLink Map shortcut) opens a small RailLink window instead of a console: status (game connected, level, bridge folder, hub, map address, sharing, map images), buttons (Open map, Restart server, Rebuild map images, invite links, open the bridge and logs folders), a live log and basic settings. **Closing that window (or Quit) stops RailLink** - the map, the hub and the bridge - and open map tabs then say "RailLink is off"; the game keeps running. Reloading the window does not stop it. Start `RailLink.exe` again to reopen the window of a running copy. `RailLink.exe --console` runs in a console like before; `--no-gui` runs without the window. The window only answers on this PC (127.0.0.1:4734, with a secret token), never through sharing.
- **Ground** (top bar): Auto (the game's own map image for the level), game map + height lines, game minimap, none, or (manual only) the old RROx backgrounds: Pine Valley and Lake Valley hi-res tiles, the same tiles inverted, the five Pine Valley community maps (topo light / dark / with names, relief sand / grey) and the three Lake Valley satellite maps. These are from the old game version and only line up with the Pine Valley and Lake Valley levels. The images are in `RRMap\public\bg` (about 10.9 MB, in git).
- **Follow** follows the first player; while following it reads **Following <name> ✕** and a click (or Esc, or dragging the map) stops it. Any player, loco or car can be followed from the Lists or its popup. **Teleport** turns on teleport clicks (host only); **+ / -** zoom.
- **Lists:** locos, tenders, caboose and misc, freight cars, players and industries (with water, sand, coal and firewood stops), each with a search box (name, number, type or cargo). **Locate** centres and zooms on the item, flashes a ring and opens its popup; **Follow / Stop following** on locos, cars and players.
- **Coupling bar:** when a car or loco is selected, a strip at the bottom shows its whole train (coupled front/rear), its car and loco count, and its weight in pounds (lb). Click a car to select it. **Uncouple front** / **Uncouple rear** open that end of the selected car (host only; greyed when that end is already open, when you are a client, or when `allow_uncouple` is false). The ends say **uncoupled**, or **link unknown** / **one-way link** when the export is inconsistent. A red underline means that car's brake is on.
- **Layers:** turn industries, fuel/water stops, switches, locos, cars, players and each track type on or off; the choice is saved in this browser. Tracks are coloured by type (plain track, wooden trestle, steel trestle, truss bridge, wall, ballast bank, bumper; legend in the panel). Cars are coloured by type (old RROx colours) and filled by load: outline only = empty, part filled = partly loaded, solid = full (or loaded with an unknown capacity). At closer zoom a cargo icon sits above loaded cars. Untick the colour-by-type box under **Cars** in Layers to get the plain car icons back. The brake tint and red outline still show on top.
- The small badge next to the status text says how the page gets updates: **live · hub** (pushed through the hub), **live · files** (pushed by the map server watching the bridge folder, no hub) or **polling** (no live stream; the page asks every second, as before). All three show the same map; live is just quicker. **Status** opens the status page.
- **Settings** button:
  - **Tracks / Switches / Locomotives** colours; **Reset colors** restores the defaults.
  - **Switch routes:** draws each switch's legs and marks the route it is set to.
  - **Brake tint:** tints cars and locos red in proportion to their brake value.
  - **Icons:** Custom (default), Game, or Dots.

### Clicking things

- Click a switch to see its routes and flip it (host only). If a click lands on several things, a **Choose** list opens.
- Click a loco for its controls (regulator, brake, reverser, whistle, and **Generator** / **Compressor** hand valves 0 to 1 where the loco has them; host only; the valves need the game restarted onto the current RRWorld build, and the result shows under the sliders) and its **Supplies**: sand, boiler water, firebox fuel (coal or firewood), tender water and tender fuel, each as `amount / max (percent)`. A bar turns red under 15%. A dash means the export has no value yet (supplies need the game restarted onto the current RRWorld build). Amounts are in game units.
- Click a car for its brake and freight (cargo icon, name, `amount / max`, empty / partial / full). A tender car also shows its own water and fuel.
- Click an industry for its inputs and outputs: cargo icon, cargo name and `amount / max`. Water towers, water wells, sand houses, coal towers and firewood racks show what they hold the same way. Cargo names and the max need the game restarted onto the current RRWorld build; before that only a few certain ones (water, sand, coal, firewood, crane cargo) are named. Read-only: crane and chute controls are not available.
- **Brakes on load (host only):** when a world finishes loading (after the 20 second grace period), every locomotive gets its brake applied. Other cars are not touched. Turn it off with `auto_brake_locos_on_load = false` in `RRWorld\Scripts\config.lua` and restart the game.
- **Car brakes (host only):** the car popup has one button, **Brake: Off (click to apply)** / **Brake: On (click to release)**. Off sends 0, On sends 100%. The label comes from the latest snapshot (50% or more counts as On), so it changes about a second after the game acts, not when you click; the result ("Done: ..." or "Failed: ...") shows under the button. A car with coupled cars also gets **Release brakes on this train**, which sets 0 on every coupled car. The button is greyed out when you are not the host of a loaded world, or when the game is still on an RRWorld build without car brakes (restart the game onto it). The brake tint on the map follows the next snapshot.
- **Train tonnage:** the car and loco popups, and the coupling bar, show the whole coupled train: car count, loco count, total weight in **pounds** (1 kg = 2.20462 lb, rounded to whole pounds, e.g. `172,400 lb`), plus empty vs cargo when both are known. The figures come from the game: each car's `VehicleTotalMassKg` (the live total, in kilograms) and, when the car has freight, `CurrentFreightMass` (cargo only, also kilograms). Empty is total minus cargo. Fuel and water stay inside the total if the game includes them in that mass. If a car's mass is not readable, the line says so rather than inventing a number. Needs the game restarted onto this RRWorld build; older snapshots have no mass fields.
- **Grade, tractive effort and max grade (XZX-28):** under the train weight, the car and loco popups and the coupling bar show:
  - **Grade:** the slope of the track under the loco in percent (+ = uphill in the direction the loco faces). It is computed on the map from the nearest track piece in `world_tracks.json` (a cubic spline through its start, end and tangents). The tooltip shows two cross-checks exported by RRWorld: the actor pitch and `locopitchangle`.
  - **TE:** the sum of the rated tractive effort of the locos in the train ("max"; tenders are not counted). The rated TE is `TractiveEffort` (exported as `te_spec`, in newtons, converted to lbf; it matches the published figures, e.g. Shay 5,896 lbf). `tractiveeffort_lbf` is 0 in the live game and is only used if `te_spec` is missing, and in brackets the sum of `currenttractiveeffort` ("live", units unconfirmed).
  - **Max grade:** the steepest grade the train can climb with its current load, `max grade % = (sum of loco TE - rolling resistance) / train weight x 100`, all in lbf / lb. The train weight includes tenders and cargo. The result is the smaller of the TE-limited figure and an adhesion-limited figure (adhesion 0.22 x weight on the drivers from `WeightForceOnDriversNewton`, 0.15 when a loco reports slippery track). **Settings > Rolling resistance** (default 0.3% of the train weight) is saved in the browser. If a loco has no readable TE the line says "partial" or "TE missing".
  - **Lead loco and order:** the coupling bar lists the train front to back from the lead loco. The lead loco is the loco in that train that a player was most recently in (from `players[].loco_id` = `ASCharacter.PossessedLocomotive`, or a loco's `current_player`). A player still in a loco wins over one who has left; otherwise the most recent. The map remembers this in the browser. The train is oriented by the lead loco's own facing: the cars beyond its front coupler are on the left, so if the lead loco faces into the train (running tender-first) the cars come first and the loco is last. If no player has been seen in a loco of that train, the engine end goes on the left (if both ends have a loco, the one whose front points outward). With no loco the old order stays. The lead loco's chip has a "lead" marker, and a line says e.g. `lead: #12 (last driven by Player)`. The Uncouple front / rear buttons still act on the selected car's own couplers.
  - The new export fields need the game restarted onto this RRWorld build. Until then the grade still works (map-side), and TE and max grade say "TE missing".
- **Uncouple (host only, on by default):** the car and loco popups, and the coupling bar, have **Uncouple front** and **Uncouple rear**. Each button is enabled only when that end of the selected car is coupled. The result ("Done: front uncoupled" or "Failed: ...") shows under the buttons and in `events.jsonl`. Turn it off with `allow_uncouple = false` in `RRWorld\Scripts\config.lua` and the game copy, then restart the game. There is no button to couple cars back together. The same `rescue_uncouple_state` flag as the rescue is used; if a test shows couplers closing instead of opening, flip it (that also changes the rescue).
- **Rescue a stuck car (host only, off by default):** the car and loco popups have **Rescue car…**. Greyed out with a note until you set `allow_rescue_car = true` in `RRWorld\Scripts\config.lua` and the game copy (`Mods\RRWorld\Scripts\config.lua`) and restart the game. **Back up `%LOCALAPPDATA%\arr\Saved\SaveGames` first.** Pick a mode: **Put it back on the nearest track** (default, safest: only this car moves onto the closest free plain track), **Put it on the first track** (the plain track piece with the highest number, possibly far away) or **Delete and respawn it (risky)** (deletes the car and spawns a copy with the same type, name, number, paint, supplies and freight, brake on, with a new id; if the spawn fails the car is gone until you load a backup). Both couplers are opened first. Optional: **Save the game to slot RRLink1 first** (the game's normal save, never an autosave; the rescue stops if that save fails). Then confirm. The result ("Done: ..." or "Failed: ...", with every step) shows under the button and in `events.jsonl`. Try it on a spare flatcar first.
- With Teleport on, a click moves you to that spot (host only). The game adds 500 to the height.

### Names

- Click the pencil next to **Name** in a car or loco popup, type up to 40 characters and press Save. "Use game name" removes your map name.
- Map names are saved on this PC in `RRMap\data\names.json` and show in the popup title, the Choose list and the hover tooltip, with the game name in small text. They are keyed by level, type, number and game name when that is unique, otherwise by the frame id, which only lasts until the game restarts.
- **Also rename in game (host only):** tick it before Save to also change the name (and optionally the number) in the game. The map sends `rename_frame`; the popup then shows "In game: ..." or "Game rename failed: ...". When the game name changes, the map drops its own override. The box is greyed out when you are not hosting a loaded world, or when the game is still on an RRWorld build without rename (restart the game).

### Status page and hub

- Click **Status** in the map's top bar, or open http://127.0.0.1:4732/hub.html. It shows: which connection is active (hub or files), the hub's port and pid, whether the folder watch is on, the game exporter (live / in menu / loading / stale, seq, snapshot age, host or client, commands seen and done), the last watchdog line and the end of `RRWorld.log`, the last 50 events, and tools (Ping the game, open the map, raw status JSON).
- **Ping the game** queues a `ping` command; with the game running and you hosting, an ack `pong` shows in Events.
- The hub only listens on 127.0.0.1:4733 and only answers clients that prove they can read `%APPDATA%\RailLink\hub.token` (a random secret, readable only by your Windows user; it is never printed or logged). `hub.json` beside it says which port and pid the hub uses and holds no secret. Its log is `RRMap\logs\hub.log`.
- **Panic switch:** create `RRMap\rrmap.json` containing `{"ipc": "files"}` and run `map.bat` again. The map then ignores the hub and works on the files alone, exactly as before Phase 5. Delete the file (or set `"auto"`) to use the hub again. If the hub stops or hangs, the map falls back to the files by itself within about 5 seconds and goes back to the hub when it returns.
- The game side does not change: RRWorld still only reads and writes files. The hub never touches the game.

## Troubleshooting

- **Map stuck on "Waiting for world.json":** the game is not exporting. Check that the game is in a world (not the menu) and that the grace period is over. Then read the end of `Mods\RRWorld\RRWorld.log`:
  - `world seq=...` lines about every 30 s mean it is exporting; refresh the page.
  - `watchdog: no tick for N s ..., re-arming #k` means the tick stalled and the watchdog restarted it.
  - `tick error`, `command error` or `startup FAILED` lines, or no new lines at all, mean restart the game. Also look for `LUA_ERRRUN` in `ue4ss\UE4SS.log`.
- **"Port 4732 already in use" or the page is old:** run `kill_map.bat`, then `map.bat`.
- **A command never answers:** you are not the host, the id is from an older game session (ids change every load), or the exporter is stalled (see above).
- **No supplies, no rename box, valve sliders greyed out or industry cargo shown as "?":** restart the game so the current `export.lua` and `commands.lua` are loaded.
- **Pencil greyed out:** the map server is older than the page; run `map.bat` again.
- **Status page says "Hub: off" with a note:** the hub is not running or `hub.token` could not be read. The map still works on the files. Run `map.bat` again to start the hub, and read `RRMap\logs\hub.log`.
- **A command says "the hub did not confirm the command":** the hub stopped answering while the command was in flight. Look at Events before sending it again (it may already be queued). The map switches to the files within a few seconds.
- **Logs:** `Mods\RRWorld\RRWorld.log`, `ue4ss\UE4SS.log`, `Mods\RRAutoSave\RRAutoSave.log`, `RRMap\logs\hub.log`, crashes in `%LOCALAPPDATA%\arr\Saved\Crashes`. Bridge files: `%APPDATA%\RailLink` (until XZX-53: `%APPDATA%\RROxBridge`) (`world.json`, `world_tracks.json`, `inbox.jsonl`, `events.jsonl`, `hub.json`, `hub.token`). Do not delete `inbox.jsonl`.

## Bridge folder renamed to RailLink (XZX-53)

The files RRWorld and the map share now live in `%APPDATA%\RailLink` (before: `%APPDATA%\RROxBridge`).
Nothing to do by hand: after the update, until you restart the game, the old RRWorld still writes `%APPDATA%\RROxBridge`,
and the map keeps using that folder while its `world.json` is the newest. When you restart the game, the new RRWorld
writes `%APPDATA%\RailLink` and copies `ipc_seq.json`, `inbox.jsonl`, `hub.token` and `events.jsonl` over from the old
folder the first time (so command ids keep climbing). The old folder is left as it was. Once the game has been
restarted and `%APPDATA%\RailLink\world.json` updates, `%APPDATA%\RROxBridge` can be deleted (with the game and
RailLink closed). A `config.lua` that still says `bridge_dir = appdata .. "\\RROxBridge"` is fine: RRWorld uses
`%APPDATA%\RailLink` anyway. Any other `bridge_dir` is used as written.
