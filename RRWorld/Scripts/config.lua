-- Intervals and paths. Restart the game after editing.

local appdata = os.getenv("APPDATA") or "."

return {
    live_interval_ms = 1000,
    poll_interval_ms = 100,
    track_interval_seconds = 15,
    grace_seconds = 20,
    verbose = true,
    export_player_money = false,
    bridge_dir = appdata .. "\\RROxBridge",
    skip_world_patterns = { "menu", "entry", "lobby", "title", "startup" },
    max_tracks = 4000,
    max_actors = 2000,
    command_stale_seconds = 120,
    max_line_bytes = 4096,
    inbox_cap_bytes = 1048576,
    events_cap_bytes = 1048576,
    save_slot = "RRLink1",
    teleport_z_offset = 500,
    allow_cheats = false,
    allow_teleport_car = false,
    -- Host only, once per world load, after the grace period: apply the locomotive brake
    -- (SetBrakeValue 1.0). Tenders, freight and cabooses are left alone. Restart the game after changing this.
    auto_brake_locos_on_load = true,
}
