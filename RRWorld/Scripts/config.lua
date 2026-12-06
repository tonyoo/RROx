-- Intervals and paths. Restart the game after editing.

local appdata = os.getenv("APPDATA") or "."

return {
    live_interval_ms = 1000,
    track_interval_seconds = 15,
    grace_seconds = 20,
    verbose = true,
    export_player_money = false,
    bridge_dir = appdata .. "\\RROxBridge",
    skip_world_patterns = { "menu", "entry", "lobby", "title", "startup" },
    max_tracks = 4000,
    max_actors = 2000,
}
