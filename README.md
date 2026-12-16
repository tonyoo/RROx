# RailLink

RailLink is a live map and remote control for **Railroads Online**. It is a rebuild of [RROx](https://github.com/tom-90/RROx) on top of [UE4SS](https://github.com/UE4SS-RE/RE-UE4SS): instead of injecting its own DLL, it runs as a small UE4SS Lua mod inside the game and shows everything in your web browser.

It is an unofficial fan project and is not affiliated with the developers of Railroads Online.

## What it does

**Live map**
- Your world drawn live in the browser: track (coloured by type: plain track, trestles, bridges, walls, ballast, bumpers), switches, locomotives, cars, players and industries.
- The old RROx backgrounds and tiles for Pine Valley and Lake Valley. A developer checkout can also show the game's own map image for each level (Aurora Falls, Mesa Plains, Pine Valley, Lake Valley); those tiles are made from the game's files, so the installer and portable zip do not include them and other levels show a plain background.
- Layers to show or hide each kind of thing; cars coloured by type and filled by how loaded they are, with cargo icons up close.

**Lists and follow**
- Lists of locos, tenders, freight cars, players and industries with search. **Locate** jumps to an item and opens it; **Follow** keeps a player, loco or car centred.
- A coupling bar that shows the whole train of the selected car or loco.

**Locomotives, switches and supplies**
- Loco controls: regulator, brake, reverser and whistle, plus the generator and compressor hand valves where a loco has them.
- Flip switches from the map and see which way each one is set.
- Supplies at a glance: sand, boiler water, firebox fuel, tender water and fuel, cargo amounts, and what each industry, water tower, sand house, coal tower and firewood rack holds.

**Cars and trains**
- Car brakes: apply or release a car's brake, or release the brakes on a whole train.
- **Brakes on load:** every locomotive gets its brake applied once a world has loaded (can be turned off).
- **Uncouple** the front or rear of a car from the map.
- **Train tonnage:** car count, loco count and total weight of a coupled train in pounds (lb), split into empty and cargo weight when the game reports both.
- **Stuck-car rescue** (off by default): uncouple a car, then put it back on the nearest track, on the first track, or delete and respawn it.
- **Grade, tractive effort and max grade:** the slope under the loco, the engines' tractive effort (max and live) and the steepest grade the train can climb with its current load.
- **Lead loco first:** the coupling bar lists the train from the loco a player was most recently in, oriented by that loco's facing (if it faces into the train, the cars come first and the loco last).

**Names and more**
- Give cars and locos your own names on the map, or rename them in the game.
- Teleport to a spot on the map.
- A status page that shows the connection to the game and recent events.

## How it works

RailLink has two parts:

1. **RRWorld**, a UE4SS Lua mod that runs inside the game. It writes a snapshot of the world about once a second and carries out the commands you send from the map.
2. **The RailLink map program** (`RailLink.exe`), a small local web server. It reads those snapshots and serves the map at **http://127.0.0.1:4732/**. By default it only listens on your own PC (127.0.0.1). You can optionally turn on one-time invite links for friends (see [Sharing the map](#sharing-the-map)).

The map never starts or stops the game.

## Requirements

- Windows 10 or 11.
- Railroads Online (Steam).
- UE4SS v4.0.0. The installer adds it if your game does not have UE4SS yet.
- A web browser.
- To use the controls you must be the **host** of the world. Clients can view the map.

## Install

Download **RailLink-Setup** from the [Releases](https://github.com/tonyoo/RROx/releases) page and run it. It finds your Railroads Online folder through Steam (or lets you browse to it), then installs:

- the RailLink map program, with Start Menu and desktop shortcuts and an uninstaller;
- the RRWorld mod, and the `RRWorld : 1` line in `mods.txt`;
- UE4SS v4.0.0, only if the game does not have it yet. An existing UE4SS, its settings and your other mods are left alone.

A portable zip is also on the Releases page. Manual install steps, settings and troubleshooting are in [INSTALL.md](INSTALL.md).

The installer and `RailLink.exe` are not code-signed, so Windows SmartScreen may warn the first time you run them ("More info", then "Run anyway").

## Using it

1. Start Railroads Online and load a world as host.
2. Start **RailLink Map** from the Start Menu or desktop. Your browser opens the map. After about 20 seconds the world appears.
3. Click a loco, car, switch or industry to see it and use its controls. Use **Lists**, **Follow**, **Layers** and **Settings** in the top bar.
4. Close the RailLink window, or use **Stop RailLink Map**, to stop it.

Settings for the mod are in `ue4ss\Mods\RRWorld\Scripts\config.lua` in the game folder. Restart the game after changing them.

## Sharing the map

Invite links let a friend open the map. They are **off by default**: with nothing set, the map listens on 127.0.0.1 only. To turn them on, put `{"remote": true}` in `RRMap\rrmap.json` (next to `RailLink.exe` in the packaged copy) and restart the map; it then listens on all addresses. Click **Share** in the top bar (only you see it, on this PC) to make a **view** link (map and live data only) or a **full** link (same permissions as you, including every train command). Each link works once: opening it swaps it for a browser session. Each link works once, but a visitor who used one keeps their access (view or full) when they close and reopen the browser, without a new link: the browser keeps a cookie, and with **Remember by IP** on (the default, in the Share panel) the same IP address gets it back even if the cookie is gone. Shared access is kept in memory only. It ends when RailLink restarts, when the game restarts, when the game goes back to the menu or loads a world again, or when you revoke someone or press **Reset all shared access** in the Share panel. **Remember by IP caveat:** everyone behind the same router or IP address (same household, office or mobile network) shares that access; turn it off if that matters. The Share panel lists who has access (IP, permission, last seen) with a Revoke button for each.

**Forward TCP 4732 on your router to this PC and allow it in Windows Firewall.** Do not forward 4733 (the hub stays on this PC). The Share panel builds the link with your public IP (detected, or `"public_host"` / `"public_port"` in `rrmap.json`); a home IP can change, so make new links if it does. The connection is plain HTTP.

> **Warning:** a full link can run commands in your game as host until you revoke it in the Share panel, reset shared access, restart RailLink, or the game restarts or reloads the world.

## Safety notes

- Controls only work for the host, and every command runs in the game on the host's machine.
- **Back up your saves** (`%LOCALAPPDATA%\arr\Saved\SaveGames`) before you install, and before you try the stuck-car rescue.
- The stuck-car rescue is **off by default**. Turn it on with `allow_rescue_car = true` in `config.lua`. Its "delete and respawn" mode deletes the car first; if the respawn fails, the car is gone until you load a backup. Try it on a spare car first.
- Not yet verified in a live game: in-game rename, car brakes, the generator and compressor valves, brakes on load, uncouple, train tonnage and the stuck-car rescue. They pass automated tests but may not behave as described until they have been checked in the game. See [TEST_CHECKLIST.txt](TEST_CHECKLIST.txt).
- Restart the game every one to two hours in long sessions; UE4SS Lua mods slowly build up memory use.

## Credits and licenses

- [RROx](https://github.com/tom-90/RROx) by tom-90 and contributors, the original Railroads Online companion that RailLink rebuilds. This repository is a fork of RROx, which is licensed under GPL-3.0. The map tiles, backgrounds and icons RailLink uses come from RROx. The original RROx app stays on the `Archived-version` branch.
- [UE4SS](https://github.com/UE4SS-RE/RE-UE4SS) (RE-UE4SS), MIT license. The installer bundles the unmodified v4.0.0 release.
- `RailLink.exe` is built with [Node.js](https://nodejs.org) (MIT) as a single executable.
- RailLink itself is licensed under GPL-3.0, the same as RROx; see [LICENSE](LICENSE).
- License texts ship in the `LICENSES` folder of the installed program and the portable zip.

## More

- [INSTALL.md](INSTALL.md): manual install, every setting, turning things on and off, troubleshooting.
- [TEST_CHECKLIST.txt](TEST_CHECKLIST.txt): what to check after an update.
- [HANDOFF.md](HANDOFF.md): developer notes (how the mod and map work inside, commands, history).
- [release/README.md](release/README.md): how the installer and `RailLink.exe` are built.
