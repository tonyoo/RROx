# Map art tools

The game map background tiles (`art\\game`) are built on the user's own PC from the user's own game files. Nothing
made from the game's images is in git or in a release.

- `release/mapart.js` (XZX-52) is what runs: `RailLink.exe` builds `art\\game` next to the exe on first start and after
  a game update; a source checkout's `server.js` builds `RRMap\\art\\game` when it is missing. By hand:
  `node release\\mapart.js [<Railroads Online folder>] [<out folder>]`. Output: 512 px JPEG tiles.
- `pakextract.py`, `decode_tex.py`, `make_tiles.py` are the original Python pipeline (2026-12-06, webp tiles), kept for
  reference. They need Python 3.10 and Pillow; see HANDOFF.md "Game map images" for the commands.
- `compare_tiles.py <ref art\\game> <new art\\game> [Map ...]` checks two builds against each other (grid, half,
  cm_per_px, mean pixel difference per tile).

Only ever read the game's pak files. Never commit the raw extracts or any tile.
