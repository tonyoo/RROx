-- XZX-47: autofire. While RailLink's autopilot drives a steam loco (the lead and every MU helper) and nobody is in
-- its cab, keep the firebox fed from the loco's own tender, the way the game feeds it while a player is aboard.
-- Fair: the fuel really leaves the tender (ATender:RemoveFuel, read back; a raw CurrentFuelAmount write if that
-- does not move) and only the amount that left goes into the firebox (a clamped raw write of ABoiler.CurrentFuel,
-- read back; given back to the tender if the firebox write does not stick). No player RPC, no raycast RPC.
-- Evidence (UE4SS CXXHeaderDump arr.hpp): ABoiler CurrentFuel / MaxFuel / CurrentBoilerPressure /
-- MaxBoilerPressure / CurrentWaterAmount / MaxWaterAmount; ATender CurrentFuelAmount / MaxFuelAmount /
-- CurrentWaterAmount / MaxWaterAmount, UFunctions RemoveFuel(amount) / AddFuel(amount); AFramecar CurrentPlayer
-- (the driver's name; empty = nobody aboard), MyBoiler, MyTender, bIsTender, CoupledCarFront / CoupledCarRear.
-- About once a second: feed when the firebox is under autofire_lo of MaxFuel (or the pressure is under
-- autofire_pressure_low and the firebox under autofire_hi), until autofire_hi, at most autofire_rate_per_s x MaxFuel
-- per second; never below autofire_tender_min left in the tender. Optional autofire_water: tender water into the
-- boiler under autofire_water_lo, up to autofire_water_hi. Optional autofire_all_unattended: every steam loco
-- nobody is in, not only autopilot ones (host only). Reads: a handful of floats per driven steam loco per second.
local FRAME_CLASSES = { "Framecar", "AFramecar" }
local GM_CLASSES = { "arrGameModeBase", "ARRGameModeBase", "arrGameMode", "ARRGameMode" }
local RANK = { ["setter failed"] = 6, ["tender fuel low"] = 5, ["firing from tender"] = 4, ["player aboard"] = 3,
    ok = 2, ["no tender"] = 1, ["no boiler"] = 0, off = 0 }

return function(config, util, ipc, export)
    local M = {}
    local units_fn = nil     -- function() -> { {id, car}, ... } (autopilot: lead + helpers of every session)
    local locos = {}         -- key -> per-loco state
    local acc, clock = 0, 0
    local scan = { at = nil, list = {} }   -- autofire_all_unattended: steam locos (refreshed every 30 s)
    local host = { at = nil, v = true }

    local function cfg(name, default)
        local v = config[name]
        if v == nil then return default end
        return v
    end
    local function key(id) return id ~= nil and tostring(id):upper() or "" end
    local function num(o, n) return util.read_number(o, n) end
    local function tol(v) return math.max(0.01, math.abs(v) * 1e-5) end
    -- raw property write, then readback. Returns stuck, readback.
    local function write(obj, name, v)
        if not pcall(function() obj[name] = v end) then return false, num(obj, name) end
        local got = num(obj, name)
        return got ~= nil and math.abs(got - v) <= tol(v), got
    end
    local function fmt(v) return v and string.format("%.1f", v) or "?" end

    -- The loco's boiler (steam only) and its max values. nil when the loco has no fuel-burning boiler.
    function M.boiler_of(car)
        local b = util.child(car, "MyBoiler")
        if not b then return nil end
        if util.read_bool_opt(b, "bHasUnlimitedSteam") == true then return nil end
        local fmax = num(b, "MaxFuel")
        if not fmax or fmax <= 0 then return nil end
        return b, fmax, num(b, "MaxBoilerPressure"), num(b, "MaxWaterAmount")
    end
    -- The tender: the loco's own MyTender (tank engines, Shay) when it has a fuel space, else a coupled frame with
    -- bIsTender and a MyTender (mosca_tender ...). Returns tender actor, the frame it sits on.
    function M.tender_of(car)
        local t = util.child(car, "MyTender")
        if t and (num(t, "MaxFuelAmount") or 0) > 0 then return t, car end
        for _, p in ipairs({ "CoupledCarFront", "CoupledCarRear" }) do
            local o = util.child(car, p)
            if o and util.read_bool(o, "bIsTender") then
                local t2 = util.child(o, "MyTender")
                if t2 and (num(t2, "MaxFuelAmount") or 0) > 0 then return t2, o end
            end
        end
        return nil, nil
    end

    function M.set_units(fn) units_fn = fn end

    local function label(L) return tostring(L.id) end
    local function note(L, ok, msg, ack)
        util.log("autofire: " .. msg)
        if ack then pcall(ipc.ack, export.boot_id(), 0, "autofire", ok, msg) end
    end
    local function set_state(L, st)
        if L.state == st then return end
        local prev = L.state
        L.state = st
        if st == "firing from tender" or st == "tender fuel low" or (st == "ok" and prev == "firing from tender") then
            local msg = string.format("loco %s %s (firebox %s of %s, tender fuel %s)", label(L),
                st == "ok" and "firebox topped up" or st, fmt(L.fuel), fmt(L.fmax), fmt(L.tf))
            note(L, st ~= "tender fuel low", msg, st ~= "ok")
        elseif st == "player aboard" or st == "no tender" then
            note(L, true, "loco " .. label(L) .. " " .. st .. (st == "player aboard" and " (the game fires it)" or ", nothing to fire from"), false)
        end
    end
    local function fail(L, why)
        L.dead = true
        L.feeding, L.wfeeding = false, false
        L.state = "setter failed"
        note(L, false, "loco " .. label(L) .. " stopped: " .. why, true)
    end

    -- fuel: tender -> firebox, amt at most. Returns the amount that went into the firebox.
    local function move_fuel(L, amt, fuel, tf)
        local t, b = L.tender, L.boiler
        local how = "RemoveFuel"
        pcall(function() t:RemoveFuel(amt) end)
        local tf2 = num(t, "CurrentFuelAmount")
        local removed = tf2 and (tf - tf2) or 0
        if removed <= 1e-4 then
            how = "raw"
            local _, got = write(t, "CurrentFuelAmount", tf - amt)
            removed = got and (tf - got) or 0
            if removed <= 1e-4 then fail(L, "the tender fuel did not go down (RemoveFuel and a raw write)") return 0 end
        end
        local new = math.min(L.fmax, fuel + removed)
        local stuck = write(b, "CurrentFuel", new)
        local back = removed - (new - fuel)
        if not stuck then back = removed end
        if back > 1e-4 then
            -- give back what could not go into the firebox
            local before = num(t, "CurrentFuelAmount") or (tf - removed)
            pcall(function() t:AddFuel(back) end)
            local after = num(t, "CurrentFuelAmount")
            if not after or after - before < back - tol(back) then write(t, "CurrentFuelAmount", before + back) end
        end
        if not stuck then fail(L, "the firebox fuel write did not stick (fuel given back to the tender)") return 0 end
        L.how = how
        return new - fuel
    end

    -- water: tender -> boiler (raw writes both, read back, refund on failure). Returns the amount moved.
    local function move_water(L, amt, w, tw)
        local t, b = L.tender, L.boiler
        local ok_t, got = write(t, "CurrentWaterAmount", tw - amt)
        local removed = got and (tw - got) or 0
        if not ok_t and removed <= 1e-4 then fail(L, "the tender water write did not stick") return 0 end
        local new = math.min(L.wmax, w + removed)
        local stuck = write(b, "CurrentWaterAmount", new)
        if not stuck then
            write(t, "CurrentWaterAmount", tw)
            fail(L, "the boiler water write did not stick (water given back to the tender)")
            return 0
        end
        if removed > new - w + 1e-4 then write(t, "CurrentWaterAmount", tw - (new - w)) end
        return new - w
    end

    local function check(L, e)
        if not util.alive(L.car) then L.state = "gone" return end
        if util.read_text(L.car, "CurrentPlayer") ~= "" then
            L.feeding, L.wfeeding = false, false
            set_state(L, "player aboard")
            return
        end
        if L.dead then return end
        if not L.boiler or not util.alive(L.boiler) then
            L.boiler, L.fmax, L.pmax, L.wmax = M.boiler_of(L.car)
            if not L.boiler then L.state = "no boiler" return end
        end
        if (not L.tender or not util.alive(L.tender)) and (L.next_tender == nil or clock >= L.next_tender) then
            L.tender, L.tender_car = M.tender_of(L.car)
            L.next_tender = clock + 30
        end
        if not L.tender or not util.alive(L.tender) then L.tender = nil set_state(L, "no tender") return end
        local b, t = L.boiler, L.tender
        local fuel, tf = num(b, "CurrentFuel"), num(t, "CurrentFuelAmount")
        if fuel == nil or tf == nil then L.state = "unreadable" return end
        L.fuel, L.tf = fuel, tf
        local frac = fuel / L.fmax
        local p = num(b, "CurrentBoilerPressure")
        local pfrac = (p and L.pmax and L.pmax > 0) and p / L.pmax or nil
        local lo, hi = cfg("autofire_lo", 0.45), cfg("autofire_hi", 0.75)
        local tmin = cfg("autofire_tender_min", 2)
        if not L.feeding then
            if frac < lo or (pfrac and pfrac < cfg("autofire_pressure_low", 0.85) and frac < hi) then L.feeding = true end
        elseif frac >= hi - 1e-6 then
            L.feeding = false
        end
        if L.feeding then
            if tf <= tmin then
                set_state(L, "tender fuel low")
            else
                local amt = math.min(cfg("autofire_rate_per_s", 0.02) * L.fmax * e, hi * L.fmax - fuel, tf - tmin)
                if amt > 1e-4 then
                    local got = move_fuel(L, amt, fuel, tf)
                    if L.dead then return end
                    L.moved = (L.moved or 0) + got
                    L.fuel = fuel + got
                    L.tf = num(t, "CurrentFuelAmount") or tf
                    if L.fuel >= hi * L.fmax - 1e-6 then L.feeding = false end
                end
                set_state(L, "firing from tender")
            end
        else
            set_state(L, tf <= tmin and "tender fuel low" or "ok")
        end
        -- optional water (default off)
        if cfg("autofire_water", false) == true and L.wmax and L.wmax > 0 then
            local w, tw = num(b, "CurrentWaterAmount"), num(t, "CurrentWaterAmount")
            if w and tw then
                local wlo, whi = cfg("autofire_water_lo", 0.5), cfg("autofire_water_hi", 0.8)
                if not L.wfeeding then
                    if w / L.wmax < wlo then L.wfeeding = true end
                elseif w / L.wmax >= whi - 1e-6 then
                    L.wfeeding = false
                end
                if L.wfeeding then
                    local twmin = cfg("autofire_tender_water_min", 10)
                    local amt = math.min(cfg("autofire_water_rate_per_s", 0.02) * L.wmax * e, whi * L.wmax - w, tw - twmin)
                    if amt > 1e-4 then
                        L.moved_w = (L.moved_w or 0) + move_water(L, amt, w, tw)
                        if L.dead then return end
                    end
                    L.wstate = tw - twmin <= 1e-4 and "tender water low" or "feeding water"
                else
                    L.wstate = nil
                end
            end
        end
        -- throttled summary while feeding
        if (L.moved or 0) > 0 or (L.moved_w or 0) > 0 then
            if L.last_sum == nil then L.last_sum = clock end
            if clock - L.last_sum >= cfg("autofire_log_s", 60) then
                note(L, true, string.format("loco %s moved %s fuel%s tender -> firebox in %d s via %s (firebox %s of %s, tender fuel %s)",
                    label(L), fmt(L.moved), (L.moved_w or 0) > 0 and (" and " .. fmt(L.moved_w) .. " water") or "",
                    math.floor(clock - L.last_sum + 0.5), tostring(L.how or "-"), fmt(L.fuel), fmt(L.fmax), fmt(L.tf)), false)
                L.moved, L.moved_w, L.last_sum = 0, 0, clock
            end
        end
    end

    local function is_host()
        if host.at and clock - host.at < 30 then return host.v end
        host.at = clock
        local gm = util.find_first(GM_CLASSES)[1]
        if not gm then host.v = false return false end   -- the game mode exists only on the server
        local ok, mode = pcall(function() return gm:GetWorld():GetNetMode() end)
        local n = ok and tonumber(mode) or nil
        host.v = not (n == 3)
        return host.v
    end
    local function steam_locos()
        if scan.at and clock - scan.at < 30 then return scan.list end
        scan.at = clock
        local out = {}
        for _, car in ipairs(util.find_first(FRAME_CLASSES)) do
            if util.read_bool(car, "bIsLoco") and util.read_bool(car, "bIsPreviewModel") ~= true and M.boiler_of(car) then
                local id = util.id_of(car)
                if id then out[#out + 1] = { id = id, car = car } end
            end
        end
        scan.list = out
        return out
    end

    -- dt seconds since the last call (main.lua calls it every poll). Works about once per autofire_interval_s.
    function M.tick(dt)
        acc = acc + (tonumber(dt) or 0)
        local every = cfg("autofire_interval_s", 1)
        if acc < every - 1e-6 then return end
        local e = math.min(acc, 2)
        acc = 0
        clock = clock + e
        if cfg("autofire", true) == false then
            for _, L in pairs(locos) do L.state = "off" end
            return
        end
        local seen, list = {}, {}
        if units_fn then
            local ok, u = pcall(units_fn)
            if ok and type(u) == "table" then for _, x in ipairs(u) do list[#list + 1] = x end end
        end
        if cfg("autofire_all_unattended", false) == true and is_host() then
            for _, x in ipairs(steam_locos()) do list[#list + 1] = x end
        end
        for _, x in ipairs(list) do
            local k = key(x.id)
            if k ~= "" and not seen[k] then
                seen[k] = true
                local L = locos[k]
                if not L or L.car ~= x.car then
                    L = { id = x.id, car = x.car }      -- refs are looked up on the first check (= at engage)
                    locos[k] = L
                end
                local ok, err = pcall(check, L, e)
                if not ok then fail(L, "error: " .. tostring(err)) end
            end
        end
        for k in pairs(locos) do if not seen[k] then locos[k] = nil end end   -- session over: next engage starts fresh
    end

    -- Status of one loco (nil when autofire does not look after it)
    function M.status(id)
        local L = locos[key(id)]
        if not L then return nil end
        return {
            state = L.state, wstate = L.wstate,
            firebox_pct = (L.fuel and L.fmax and L.fmax > 0) and math.floor(L.fuel / L.fmax * 100 + 0.5) or nil,
            tender_fuel = L.tf and math.floor(L.tf * 10 + 0.5) / 10 or nil,
        }
    end
    -- The worst of several locos (a train): the state that needs attention most, the lowest firebox.
    function M.worst(ids)
        local best = nil
        for _, id in ipairs(ids) do
            local s = M.status(id)
            if s and s.state then
                if not best or (RANK[s.state] or 0) > (RANK[best.state] or 0)
                    or ((RANK[s.state] or 0) == (RANK[best.state] or 0) and (s.firebox_pct or 999) < (best.firebox_pct or 999)) then
                    best = s
                end
            end
        end
        return best
    end
    function M.reset() locos, scan.at, host.at, acc = {}, nil, nil, 0 end
    M._locos = function() return locos end
    return M
end
