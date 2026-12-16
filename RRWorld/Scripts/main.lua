-- RailLink RRWorld. Reads the world and runs host commands from inbox.jsonl.
--
-- Tick design (2026-12-06 fix for "Ref was not function" then a silent exporter):
-- All mod Lua runs on the game thread. The pulse is LoopInGameThreadWithDelay, a
-- UE4SS v4 delayed action that keeps ONE registry ref for its whole life and is
-- re-armed by UE4SS itself on the game thread, even if a pulse throws.
-- The old design ran a LoopAsync body on UE4SS's async thread every 100 ms and
-- called ExecuteInGameThread from there. That runs Lua on two OS threads against
-- one lua_State (the async state and the hook state are lua_newthread children of
-- the same mod state, so they share the registry and the GC). UE4SS v4.0.0 only
-- guards the ref side; the game thread unrefs and GCs without that lock. When a
-- registry slot got corrupted, UE4SS dropped our queued pulse with "Ref was not
-- function", and our own `pending` latch then blocked every later pulse forever.
-- LoopAsync is used only as a last-resort fallback when the delayed-action API is
-- missing, and then without a latch that can stick.

local TAG = "[RRWorld] "

local script_dir = (function()
    local ok, d = pcall(function()
        local src = debug.getinfo(1, "S").source:gsub("^@", "")
        return src:match("^(.*)[/\\][^/\\]*$")
    end)
    return ok and d or nil
end)()

local function write_file_log(line)
    if not script_dir then return end
    pcall(function()
        local mod_dir = script_dir:match("^(.*)[/\\]Scripts$") or script_dir:match("^(.*)[/\\]scripts$") or script_dir
        local f = io.open(mod_dir .. "\\RRWorld.log", "a")
        if f then
            f:write(os.date("%Y-%m-%d %H:%M:%S ") .. line .. "\n")
            f:close()
        end
    end)
end

local function log(msg)
    msg = tostring(msg)
    pcall(print, TAG .. msg .. "\n")
    write_file_log(msg)
end

local function load_sibling(name)
    local path = script_dir .. "\\" .. name .. ".lua"
    local chunk, err = loadfile(path)
    if not chunk then error(name .. ": " .. tostring(err)) end
    return chunk()
end

log("script loaded (dir=" .. tostring(script_dir) .. ")")

local ok_boot, boot_err = pcall(function()
    local config = load_sibling("config")
    local util = load_sibling("util")
    util.set_log(log)

    -- XZX-53: the bridge folder is %APPDATA%\RailLink (was %APPDATA%\RROxBridge). A config.lua kept from an older
    -- install still names %APPDATA%\RROxBridge; that old default moves to the new folder here (config.lua is not
    -- edited). Any other bridge_dir is left as it is. The first start on the new folder copies the files worth
    -- keeping from the old one (ipc_seq.json so command ids keep climbing, inbox.jsonl, hub.token, events).
    -- The old folder is never changed or deleted.
    do
        local d = tostring(config.bridge_dir or "")
        local trimmed = d:gsub("[\\/]+$", "")
        local leaf = trimmed:match("([^\\/]+)$")
        if leaf and leaf:lower() == "rroxbridge" then
            local old_dir = trimmed
            local new_dir = trimmed:sub(1, #trimmed - #leaf) .. "RailLink"
            config.bridge_dir = new_dir
            local function exists(p)
                local f = io.open(p, "rb")
                if f then f:close() return true end
                return false
            end
            local function copy_file(src, dst)
                local f = io.open(src, "rb")
                if not f then return false end
                local data = f:read("*a") or ""
                f:close()
                local tmp = dst .. ".migrating"
                local o = io.open(tmp, "wb")
                if not o then return false end
                o:write(data)
                o:close()
                os.remove(dst)
                return os.rename(tmp, dst) and true or false
            end
            if not exists(new_dir .. "\\ipc_seq.json") and exists(old_dir .. "\\ipc_seq.json") then
                pcall(function() os.execute('cmd /c mkdir "' .. new_dir .. '"') end)
                local copied = {}
                for _, name in ipairs({ "ipc_seq.json", "inbox.jsonl", "hub.token", "events.jsonl", "events.prev.jsonl" }) do
                    if not exists(new_dir .. "\\" .. name) and exists(old_dir .. "\\" .. name) then
                        if copy_file(old_dir .. "\\" .. name, new_dir .. "\\" .. name) then copied[#copied + 1] = name end
                    end
                end
                log("bridge folder moved to " .. new_dir .. " (copied from " .. old_dir .. ": " .. (#copied > 0 and table.concat(copied, ", ") or "nothing") .. ")")
            else
                log("bridge folder " .. new_dir .. " (config.lua still names " .. old_dir .. ")")
            end
        end
    end

    local ipc = load_sibling("ipc")(config, util)
    local export = load_sibling("export")(config, util, ipc)
    -- XZX-37: MU sync for trains with 2+ locos. Costs nothing while no such train exists. Optional: a missing
    -- mu.lua only turns the feature off.
    local mu = nil
    local ok_mu, mu_or_err = pcall(function() return load_sibling("mu")(config, util) end)
    if ok_mu then mu = mu_or_err else log("MU sync unavailable: " .. tostring(mu_or_err)) end
    if mu and export.set_mu then export.set_mu(mu) end
    -- XZX-36: cruise control / auto-stop. Costs nothing until a loco is engaged.
    -- XZX-45: approach-time switch lining and shared-track priority. Optional: a missing dispatch.lua only turns
    -- the feature off (the autopilot drives as before).
    local dispatch = nil
    local ok_d, d_or_err = pcall(function() return load_sibling("dispatch")(config, util) end)
    if ok_d then dispatch = d_or_err else log("dispatch unavailable: " .. tostring(d_or_err)) end
    -- XZX-48: slow down for sharp curves. Optional: a missing curve.lua only turns the feature off.
    local curve = nil
    local ok_c, c_or_err = pcall(function() return load_sibling("curve")(config) end)
    if ok_c then curve = c_or_err else log("curve slowdown unavailable: " .. tostring(c_or_err)) end
    if export.set_curve then export.set_curve(curve) end
    local autopilot = load_sibling("autopilot")(config, util, ipc, export, mu, dispatch, curve)
    if export.set_autopilot then export.set_autopilot(autopilot) end
    if mu then mu.set_autopilot(autopilot) end
    -- XZX-47: autofire (firebox fed from the tender while the autopilot drives and nobody is aboard). Optional: a
    -- missing autofire.lua only turns the feature off.
    local autofire = nil
    local ok_af, af_or_err = pcall(function() return load_sibling("autofire")(config, util, ipc, export) end)
    if ok_af then autofire = af_or_err else log("autofire unavailable: " .. tostring(af_or_err)) end
    if autofire then
        if autopilot.set_autofire then autopilot.set_autofire(autofire) end
        if autopilot.fire_units then autofire.set_units(autopilot.fire_units) end
    end
    if export.set_autofire then export.set_autofire(autofire) end
    local commands = load_sibling("commands")(config, util, ipc, export, autopilot, mu)

    log("bridge dir " .. config.bridge_dir)
    log("commands enabled: " .. tostring(commands.enabled))

    local poll_ms = math.max(50, math.floor(config.poll_interval_ms or 100))
    local export_every = math.max(1, math.floor((config.live_interval_ms or 1000) / poll_ms))
    local watchdog_ms = 5000
    local stall_seconds = math.max(10, math.floor(config.watchdog_stall_seconds or 10))

    local until_export = 0
    local ema_dt = 0
    local last_tick = os.time()     -- wall clock of the last pulse that ran
    local last_watch = os.time()
    local ticks = 0
    local rearms = 0
    local loop_handle = nil
    local loop_kind = "none"
    local ap_every = math.max(1, math.floor(math.max(100, config.autopilot_tick_ms or 200) / poll_ms + 0.5))
    local ap_last = nil
    local ap_count = 0
    local mu_every = math.max(1, math.floor(math.max(100, config.mu_tick_ms or 200) / poll_ms + 0.5))
    local mu_count = 0

    local function game_tick()
        last_tick = os.time()
        ticks = ticks + 1
        local ran = false
        local ok_cmd, err_cmd = pcall(function()
            ran = commands.poll()
        end)
        if not ok_cmd then log("command error: " .. tostring(err_cmd)) end
        -- XZX-36: autopilot step every autopilot_tick_ms, only while a loco is engaged
        -- (pulses are counted; os.clock only refines dt, clamped, in case a hitch delayed the pulses)
        if autopilot.active() then
            ap_count = ap_count + 1
            local now_c = os.clock()
            if not ap_last then ap_last = now_c end
            if ap_count >= ap_every then
                local nominal = ap_count * poll_ms / 1000
                local dt = now_c - ap_last
                if dt < nominal * 0.5 or dt > 1 then dt = math.min(1, math.max(nominal * 0.5, dt)) end
                ap_count = 0
                ap_last = now_c
                local ok_ap, ended = pcall(autopilot.tick, dt)
                if not ok_ap then log("autopilot error: " .. tostring(ended)) end
                if ok_ap and ended then ran = true end
            end
        else
            ap_last = nil
            ap_count = 0
        end
        -- XZX-47: autofire works about once a second (nothing to do while no train is on autopilot and
        -- autofire_all_unattended is off)
        if autofire then
            local ok_af_t, err_af_t = pcall(autofire.tick, poll_ms / 1000)
            if not ok_af_t then log("autofire error: " .. tostring(err_af_t)) end
        end
        -- XZX-37: MU sync step every mu_tick_ms, only while a train with 2+ locos exists
        if mu and mu.active() then
            mu_count = mu_count + 1
            if mu_count >= mu_every then
                mu_count = 0
                local ok_mu_t, err_mu_t = pcall(mu.tick)
                if not ok_mu_t then log("MU error: " .. tostring(err_mu_t)) end
            end
        else
            mu_count = 0
        end
        until_export = until_export - 1
        if ran or until_export <= 0 then
            until_export = export_every
            local t0 = os.clock()
            local ok, err = pcall(export.tick)
            if not ok then log("tick error: " .. tostring(err)) end
            -- XZX-32: keep the exporter's share of the game thread under export_max_duty. A smoothed export
            -- cost of 150 ms at 15% duty means the next export waits ~1 s; a heavy world (huge trains) backs
            -- off on its own up to export_max_interval_ms instead of hitching the game every second.
            local dt = os.clock() - t0
            ema_dt = ema_dt == 0 and dt or (ema_dt * 0.7 + dt * 0.3)
            local duty = tonumber(config.export_max_duty) or 0.15
            if duty > 0 and duty < 1 then
                local wanted = math.ceil((ema_dt / duty) / (poll_ms / 1000))
                local cap = math.max(export_every, math.floor((config.export_max_interval_ms or 5000) / poll_ms))
                until_export = math.min(cap, math.max(export_every, wanted))
            end
        end
    end
    -- Pinned so the function can never be collected while UE4SS holds a ref to it.
    _G.RRWorld_GameTick = game_tick

    local has_delayed = type(LoopInGameThreadWithDelay) == "function"

    -- Fallback only. Never latches: a queued pulse that UE4SS drops is retried
    -- after one second instead of blocking the loop forever.
    local queued_at = nil
    local function async_body()
        local now = os.time()
        if queued_at and now - queued_at < 2 then return false end
        queued_at = now
        local ok, err = pcall(ExecuteInGameThread, function()
            queued_at = nil
            game_tick()
        end)
        if not ok then
            queued_at = nil
            log("queue failed: " .. tostring(err))
        end
        return false
    end
    _G.RRWorld_Loop = async_body

    local function arm(reason)
        if has_delayed then
            if loop_handle and type(CancelDelayedAction) == "function" then
                pcall(CancelDelayedAction, loop_handle)
            end
            local ok, handle = pcall(LoopInGameThreadWithDelay, poll_ms, game_tick)
            if ok then
                loop_handle = handle
                loop_kind = "game-thread loop"
                log("tick armed (" .. reason .. "): LoopInGameThreadWithDelay " .. poll_ms .. " ms, handle " .. tostring(handle))
                return true
            end
            log("tick arm FAILED (" .. reason .. "): " .. tostring(handle))
            return false
        end
        if loop_kind == "async fallback" then
            queued_at = nil   -- the LoopAsync is still alive; just clear a stuck queue
            log("tick re-armed (" .. reason .. "): cleared async queue")
            return true
        end
        local ok, err = pcall(LoopAsync, poll_ms, async_body)
        if ok then
            loop_kind = "async fallback"
            log("tick armed (" .. reason .. "): LoopAsync fallback " .. poll_ms .. " ms (no delayed-action API)")
            return true
        end
        log("tick arm FAILED (" .. reason .. "): " .. tostring(err))
        return false
    end

    local function loop_alive()
        if not (has_delayed and loop_handle) then return true end
        local fn = IsValidDelayedActionHandle or IsDelayedActionActive
        if type(fn) ~= "function" then return true end
        local ok, alive = pcall(fn, loop_handle)
        if not ok then return true end
        return alive ~= false
    end

    -- Runs on the game thread too. If the watchdog itself was late, the game was
    -- hitching (map load, save), so it only resets its clocks.
    local function check_stall(source)
        local now = os.time()
        local late = now - last_watch
        last_watch = now
        if source == "watchdog" and late * 1000 > watchdog_ms * 2 + 1000 then
            last_tick = now
            return
        end
        local quiet = now - last_tick
        if quiet >= stall_seconds or not loop_alive() then
            rearms = rearms + 1
            log("watchdog: no tick for " .. quiet .. " s (" .. source .. "), re-arming #" .. rearms)
            last_tick = now
            arm("watchdog")
        end
    end

    local function watchdog()
        local ok, err = pcall(check_stall, "watchdog")
        if not ok then log("watchdog error: " .. tostring(err)) end
    end
    _G.RRWorld_Watchdog = watchdog

    local ok_hook, err_hook = pcall(function()
        RegisterLoadMapPostHook(function()
            export.on_load_map()
            pcall(autopilot.reset, "world loaded")
            if autofire then pcall(autofire.reset) end
            if mu then pcall(mu.reset) end
            -- A load is a natural hitch: start the stall clock fresh, then check.
            last_tick = os.time()
            local ok, err = pcall(check_stall, "load-map")
            if not ok then log("watchdog error: " .. tostring(err)) end
        end)
    end)
    log("load-map hook: " .. (ok_hook and "registered" or ("unavailable: " .. tostring(err_hook))))

    if has_delayed then
        local ok_wd, wd = pcall(LoopInGameThreadWithDelay, watchdog_ms, watchdog)
        log("watchdog: " .. (ok_wd and ("armed every " .. watchdog_ms .. " ms, stall after " .. stall_seconds .. " s, handle " .. tostring(wd)) or ("FAILED: " .. tostring(wd))))
    else
        log("watchdog: off (no delayed-action API); the async fallback cannot latch")
    end

    -- Arm the pulse from the game thread, after this script has finished, so no
    -- pulse can run while this (non-game) thread is still inside the mod's Lua.
    -- If this one-shot is ever lost, the watchdog arms the pulse after the stall time.
    local armed_later = false
    if has_delayed and type(ExecuteInGameThreadWithDelay) == "function" then
        armed_later = pcall(ExecuteInGameThreadWithDelay, 500, function()
            last_tick = os.time()
            arm("startup")
        end)
    end
    if armed_later then
        log("timer started (game-thread loop arms in 500 ms)")
    elseif arm("startup") then
        log("timer started (" .. loop_kind .. ")")
    else
        error("no tick could be armed")
    end
end)

if not ok_boot then
    log("startup FAILED: " .. tostring(boot_err))
else
    log("ready: phase 2 commands, game-thread tick")
end
