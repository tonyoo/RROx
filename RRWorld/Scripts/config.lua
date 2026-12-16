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
    -- XZX-46: re-read what each car class accepts (LoadableFreight, capacities) every N exports (about 10 min).
    loadable_refresh_exports = 600,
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
    -- XZX-53: %APPDATA%\RailLink. An older config.lua that still says %APPDATA%\RROxBridge is moved there by main.lua.
    bridge_dir = appdata .. "\\RailLink",
    skip_world_patterns = { "menu", "entry", "lobby", "title", "startup" },
    max_tracks = 4000,
    max_actors = 2000,
    command_stale_seconds = 120,
    -- XZX-36: an auto-stop command carries the route as up to ~600 points, so lines may be up to 16 KB.
    max_line_bytes = 16384,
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
    -- XZX-36 cruise control and auto-stop at a route destination (host only; XZX-39: one session per train, several trains at once). The autopilot
    -- moves only the regulator and the brake, never the reverser, and lets go the moment a player moves a lever.
    allow_autopilot = true,
    autopilot_tick_ms = 200,            -- control step while engaged (nothing runs while no autopilot is engaged)
    autopilot_max_trains = 8,           -- XZX-39: trains on autopilot at once (one session per train)
    autopilot_max_ms = 20,              -- highest target speed accepted (m/s; 20 m/s = 45 mph)
    autopilot_decel_ms2 = 0.15,         -- braking assumed for the stopping curve (m/s^2); lowered for heavy trains,
                                        -- downhill grades, and by what braking actually achieves
    autopilot_min_decel_ms2 = 0.03,
    autopilot_creep_ms = 0.9,           -- speed for the last stretch into the stop zone
    autopilot_stop_tolerance_cm = 300,  -- stop zone around the destination
    autopilot_brake_lead_s = 2,         -- full brake this many seconds of travel early (air brakes take time to bite)
    autopilot_off_route_cm = 1500,      -- farther than this from the route for 5 steps = safe stop
    autopilot_safe_brake = 0.8,         -- brake applied by a safety stop
    autopilot_override_eps = 0.06,      -- a lever moved by more than this = manual override
    autopilot_band_ms = 0.25,           -- speed dead band around the target
    autopilot_reg_up_per_s = 0.12,
    autopilot_reg_down_per_s = 0.35,
    autopilot_brake_up_per_s = 0.15,
    autopilot_brake_release_per_s = 0.5,
    autopilot_slip_cut = 0.6,           -- on wheel slip the regulator drops to this share at once
    autopilot_slip_hold_s = 1.5,
    autopilot_slip_recover_per_s = 0.03,
    autopilot_stuck_s = 20,             -- regulator wide open and not moving this long = safe stop
    autopilot_derail_tilt_deg = 20,     -- loco pitched or rolled more than this = derailed, safe stop
    -- XZX-44 hold boiler pressure with the cutoff (steam locos with a MyBoiler; all have defaults in autopilot.lua,
    -- so an older config.lua works). With the hold on the reverser is kept at autopilot_cutoff_cruise (0.8) in the
    -- driver's direction, goes above it (up to autopilot_cutoff_max) only while the train needs more pull and the
    -- pressure is healthy, and notches back below autopilot_pressure_low to keep the pressure up, never under
    -- autopilot_cutoff_min, never changing sign or going to neutral; stops leave it where it is.
    autopilot_hold_pressure = true,     -- default for every engage (the map's "Hold pressure (cutoff)" switch per train)
    autopilot_cutoff_cruise = 0.8,      -- baseline reverser (cutoff) while the hold is on
    autopilot_cutoff_max = 1.0,         -- most it goes to for extra pull
    autopilot_cutoff_min = 0.2,         -- shortest reverser it will go to (absolute; never below 0.1)
    autopilot_pressure_low = 0.85,      -- under this share of MaxBoilerPressure: notch back
    autopilot_pressure_ok = 0.90,       -- over this share: notch back out toward the baseline
    autopilot_cutoff_down_per_s = 0.05, -- notching back (or easing back to the baseline), at most this much per second
    autopilot_cutoff_up_per_s = 0.03,   -- notching out, at most this much per second
    autopilot_cutoff_write_step = 0.02, -- write the reverser in steps of this size
    -- XZX-45 approach-time switch lining and shared-track priority (all have defaults in dispatch.lua /
    -- autopilot.lua, so an older config.lua works). A train engaged with its route lines each switch on it only
    -- when its front is within max(autopilot_line_ahead_min_m, braking distance + autopilot_line_margin_m); a
    -- switch a car occupies is never thrown. Shared track goes to the train closest to it; the others stop their
    -- front autopilot_hold_short_m before it and drive on when the holder's last car has cleared it.
    autopilot_dispatch = true,          -- shared-track priority on / off (lining as the train approaches is per route)
    autopilot_line_ahead_min_m = 150,   -- line a switch at least this far ahead (500 ft)
    autopilot_line_margin_m = 60,       -- plus this much beyond the braking distance at the current speed
    autopilot_hold_short_m = 15,        -- a held train stops its front this far before the switch / shared track
    autopilot_car_half_m = 7,           -- half a car: from the routed end car's centre to its coupler
    autopilot_switch_clear_m = 10,      -- a car centre within this of a switch (toe to leg ends) occupies it
    autopilot_resume_delay_s = 2,       -- after a hold clears, wait this long before driving on
    autopilot_manual_idle_s = 20,       -- a manual train standing still this long outside shared track loses its claim
    -- XZX-48: slow down for sharp curves (curve.lua; the map sends the curves). Curve speed = sqrt(lat_accel x radius),
    -- never under curve_min_ms, only for curves sharper than curve_radius_max; held until the tail leaves the curve.
    -- (These are the defaults in curve.lua; leaving them out of an older config.lua changes nothing.)
    autopilot_curve_slowdown = true,    -- on / off (also per engage and live from the map)
    autopilot_curve_lat_accel = 1.0,    -- m/s^2 sideways in a curve: 100 m radius -> 22 mph, 50 m -> 16 mph
    autopilot_curve_radius_max = 300,   -- m: gentler curves than this are ignored (300 m -> 39 mph)
    autopilot_curve_min_ms = 2.2352,    -- 5 mph: never slower than this for a curve
    -- XZX-47 water and fire (all have defaults in commands.lua / autofire.lua, so an older config.lua works).
    -- fill_water (the map's "Fill water" button, host only, under 0.5 mph) sets the boiler and tender water to max:
    -- Anthony's one approved cheat. Autofire feeds the firebox from the loco's own tender while RailLink's autopilot
    -- drives it and nobody is in the cab (the game only fires it while a player is aboard); the fuel really leaves
    -- the tender.
    allow_fill_water = true,
    autofire = true,                    -- autopilot locos (lead + MU helpers) with nobody aboard
    autofire_all_unattended = false,    -- also every other steam loco nobody is in (host only)
    autofire_lo = 0.45,                 -- start feeding under this share of MaxFuel in the firebox
    autofire_hi = 0.75,                 -- feed up to this share
    autofire_pressure_low = 0.85,       -- also start (up to autofire_hi) when the pressure is under this share
    autofire_rate_per_s = 0.02,         -- at most this share of MaxFuel per second
    autofire_tender_min = 2,            -- leave at least this much fuel in the tender
    autofire_water = false,             -- also tender water into the boiler (off until checked in the game)
    autofire_water_lo = 0.5,            -- start under this share of MaxWaterAmount
    autofire_water_hi = 0.8,            -- up to this share
    autofire_water_rate_per_s = 0.02,   -- at most this share of MaxWaterAmount per second
    autofire_log_s = 60,                -- summary log line at most this often while feeding
    -- XZX-37 MU sync: in a train with 2+ locos the regulator, brake and reverser move together (in game and from
    -- the map), the reverser with each loco's relative facing, and cruise / auto-stop drive every loco. The map's
    -- "Sync locos (MU)" switch turns it off for one train; mu_sync_default = false makes it opt-in per train;
    -- allow_mu_sync = false turns the feature off entirely.
    allow_mu_sync = true,
    mu_sync_default = true,
    mu_tick_ms = 200,                   -- sync step (nothing runs while no train has 2+ locos)
    mu_sync_eps = 0.03,                 -- a lever moved by more than this since the last step is followed
}
