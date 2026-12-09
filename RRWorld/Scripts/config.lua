-- Intervals and paths. Restart the game after editing.

local appdata = os.getenv("APPDATA") or "."

return {
    live_interval_ms = 1000,
    poll_interval_ms = 100,
    track_interval_seconds = 15,
    -- XZX-32 (long trains). Cars are read every export; the rest of the world is read less often.
    -- Industries, facilities, turntables and players are re-read this often (seconds).
    industry_interval_seconds = 3,
    -- The car list (FindAllOf) is refreshed every this many exports; in between, cars that were destroyed are dropped.
    frame_list_refresh_ticks = 3,
    -- A plain car's name, number, type and component handles are re-read every this many exports (locos always every export).
    frame_static_ticks = 8,
    -- Tracks read per export during the 15 s track pass (the first pass after a load reads them all at once).
    track_chunk = 300,
    -- The export may use at most this share of the game thread (0.15 = 15%). A slow export (a big world)
    -- spaces itself out up to export_max_interval_ms instead of hitching the game every live_interval_ms.
    -- Set to 0 to keep the fixed live_interval_ms.
    export_max_duty = 0.15,
    export_max_interval_ms = 5000,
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
    -- Stuck-car rescue from the map (host only): uncouple, then rerail or delete-and-respawn one car.
    -- Off by default. Back up %LOCALAPPDATA%\arr\Saved\SaveGames before turning it on. Restart the game after changing.
    allow_rescue_car = false,
    -- The State value sent to ServerSetRaycastCoupler to open a coupler. Shared by the uncouple button
    -- and the stuck-car rescue so they stay in step. false is the best guess (spawned cars use true for
    -- a closed coupler); flip it only if the first test shows couplers closing instead.
    rescue_uncouple_state = false,
    -- Host-only Uncouple front / Uncouple rear buttons. Independent of allow_rescue_car. Restart after changing.
    allow_uncouple = true,
}
