# Phase 6: pipe or socket transport

Date: 6 Dec 2026. Goal from PLAN.txt: a faster game-to-map path than the files, only if it is safe, off by default, with no blocking call on the game thread and the file bridge unchanged.

## What was checked on this install

UE4SS v4.0.0 at `E:\SteamLibrary\steamapps\common\Railroads Online\arr\Binaries\Win64\ue4ss`, RRWorld Lua mod.

| Option | Finding | Verdict |
|---|---|---|
| LuaSocket or another Lua C module (`require "socket"`, `package.loadlib`) | No socket DLL anywhere in the game or `ue4ss` folders. `package.loadlib` exists, but `UE4SS.dll` exports 4511 symbols and none are `lua_*` or `luaL_*`, so a C module has no Lua API to link against. Shipping our own DLL built against a private Lua copy would corrupt the state. | Not possible |
| LuaJIT FFI | UE4SS 4 embeds Lua 5.4, not LuaJIT. There is no `ffi`. | Not possible |
| Named pipe from Lua (`io.open("\\\\.\\pipe\\...", "w")`) | Opening fails when no server is listening, and a write blocks the game thread as soon as the reader stops reading (the pipe buffer is small). There is no non-blocking or timed write in plain Lua. | Unsafe: breaks "no blocking call on the game thread" |
| `io.popen` to a helper process | Starts a process from the game thread, and its pipe write blocks the same way when the helper stalls. One spawn per message is far too slow. | Unsafe |
| C++ UE4SS mod with a localhost WebSocket | Possible in principle, but it is a native DLL inside the game process (a new crash surface on a game that already crashed on 6 Dec), needs a build toolchain and UE4SS headers, and a listener inside the game can trigger a firewall prompt. The gain is under one second. | Not worth the risk now |

## What was built instead

The safe part of the idea, outside the game:

- RRWorld is unchanged. It still writes `world.json` about once a second (every 10 ticks of 100 ms), `world_tracks.json` every 15 s, and appends acks to `events.jsonl`.
- The map server and the hub watch `%APPDATA%\RROxBridge` with `fs.watch` (debounced 15 ms) plus a 1 s safety poll, read the new snapshot as soon as it is renamed into place, and push a notice to the page over Server-Sent Events (`/api/stream`), or to hub clients over the hub socket.
- The page fetches on each notice instead of on a timer, and keeps slow safety polls. If the stream stops, it goes back to the old polling by itself.

The file bridge still works exactly as before, and it is still the only way the game talks to anything. The push is on by itself and needs no setting; with no stream the page simply polls.

## Before and after

| Step | Before (Phase 3-4) | After (Phase 6) |
|---|---|---|
| Game writes a snapshot | about every 1 s | same |
| Server notices it | when the page next asks | about 15-30 ms after the rename (measured 17-28 ms on a test bridge, box and PC) |
| Page fetches it | next 1 s poll (0-1 s wait, 0.5 s on average) | right after the notice |
| Command ack shows | next 0.4 s events poll | right after the ack is appended |
| Requests while idle | 1 world + 2.5 events polls a second | about 0.2 world + 0.25 events polls a second, plus one open stream |

So the page shows each snapshot about half a second sooner on average and up to one second sooner at worst. Snapshot rate itself is set by the game side and did not change. It was not measured against the live game, because the game was closed while this was built; checklist items 34-36 cover it.

## Off switch

Nothing in the game changed, so there is nothing to turn off there. On the map side, a browser without EventSource or a dead stream falls back to polling; `{"ipc": "files"}` in `RRMap\rrmap.json` stops using the hub but keeps the server's own watch-and-push. Going back to the Phase 4 page is restoring `RRMap\bak-phase5`.
