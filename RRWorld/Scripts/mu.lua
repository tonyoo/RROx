-- XZX-37: multi-unit (MU) sync. When a train has two or more locomotives, their regulator, brake and reverser
-- move together: whichever loco a player (in game or on the map) moves becomes the source, and the others follow.
-- The reverser follows with the relative facing sign, so a loco coupled the other way round (back-to-back,
-- tender-to-tender, a pusher turned around) gets the opposite reverser and every loco pulls the same way.
--
-- Cost: the consists are rebuilt from the coupler links export.lua already reads on every export (no FindAllOf,
-- no extra reads). With no train of 2+ locos there is nothing to tick (main.lua only calls tick() while active()).
-- Otherwise tick() runs every mu_tick_ms (200 ms) and reads 3 levers on each loco of those trains only.
--
-- Facing: walking the coupler chain from a reference loco, each car is entered through one of its couplers and
-- left through the other. Entered through the rear (left through the front) = travelling along that car's
-- forward (+1); entered through the front = against it (-1). The reference loco's own sign is +1 when the walk
-- leaves through its front, -1 through its rear. relative facing = sign(reference) * sign(loco). This is the
-- topology of the couplers, so it is exact on any curve (a U-turn cannot fool it like the world yaw would).
--
-- Setters: the same verified ones as engine_control (commands.lua CONTROL_METHODS), tried in order with a
-- readback; the one that sticks is remembered per loco. What a write leaves on a loco is recorded as that
-- loco's "last" value, so the next tick never mistakes a synced write for a player's move (no feedback loop).
local METHODS = {
    reg = { "ControlsSetRegulatorValue", "SetRegulatorValue" },
    brake = { "ControlsSetBrakeValue", "SetBrakeValue" },
    rev = { "ControlsSetReverserValue", "SetReverserValue" },
}
local LEVERS = { "reg", "brake", "rev" }
local LABEL = { reg = "regulator", brake = "brake", rev = "reverser" }
local CONTROL_TO_LEVER = { regulator = "reg", brake = "brake", reverser = "rev" }

return function(config, util)
    local M = {}
    local consists = {}      -- list of { key, locos = { rec, ... }, dirty }
    local by_loco = {}       -- loco id -> consist
    local overrides = {}     -- consist key (sorted loco ids) -> true / false set from the map
    local ap = nil           -- autopilot module (set by main.lua)

    local function cfg(name, default)
        local v = config[name]
        if v == nil then return default end
        return v
    end

    -- ---- levers --------------------------------------------------------------------------------------
    local function read_lever(rec, which)
        if which == "reg" then
            if rec.reg_part and util.alive(rec.reg_part) then
                local v = util.read_number(rec.reg_part, "OpenPercentage")
                if v ~= nil then return v end
            end
            return util.read_number(rec.car, "ThrottleInput")
        elseif which == "brake" then
            if rec.brake_part and util.alive(rec.brake_part) then
                local v = util.read_number(rec.brake_part, "BrakeValue")
                if v ~= nil then return v end
            end
            return util.read_number(rec.car, "BrakeInput")
        end
        if rec.rev_part and util.alive(rec.rev_part) then
            local v = util.read_number(rec.rev_part, "ForwardValue") or util.read_number(rec.rev_part, "DirectionValue")
            if v ~= nil then return v end
        end
        return util.read_number(rec.car, "ReverserInput")
    end
    M.read_lever = read_lever

    -- ok, readback. The remembered method first, then the rest, until the readback is at the value.
    local function set_lever(rec, which, value)
        rec.methods = rec.methods or {}
        local order = {}
        if rec.methods[which] then order[1] = rec.methods[which] end
        for _, m in ipairs(METHODS[which]) do
            if m ~= rec.methods[which] then order[#order + 1] = m end
        end
        local car = rec.car
        for _, m in ipairs(order) do
            local ok = pcall(function() car[m](car, value) end)
            if ok then
                local got = read_lever(rec, which)
                if got == nil then
                    rec.methods[which] = m
                    return true, value
                end
                if math.abs(got - value) <= 0.02 then
                    rec.methods[which] = m
                    return true, got
                end
            end
        end
        return false, read_lever(rec, which)
    end
    M.set_lever = set_lever

    -- ---- consists from the coupler graph ------------------------------------------------------------
    local function enabled(c)
        if cfg("allow_mu_sync", true) ~= true then return false end
        local o = overrides[c.key]
        if o ~= nil then return o end
        return cfg("mu_sync_default", true) ~= false
    end
    M.enabled = enabled

    -- links: id -> { f = front id, r = rear id, loco = bool, obj, reg, rev, brake } (export.lua, one export)
    -- Returns the locos of the chain through `start`, in chain order (front end of `start` first), each
    -- { id, rel } with rel relative to `start`, and marks every visited car in `seen`.
    local function chain(links, start, seen)
        local fronts, rears = {}, {}
        seen[start] = true
        for _, port in ipairs({ "f", "r" }) do
            local out = port == "f" and fronts or rears
            local travel0 = port == "f" and 1 or -1
            local prev, cur = start, links[start][port]
            local guard = 0
            while cur and not seen[cur] and guard < 2000 do
                guard = guard + 1
                local L = links[cur]
                if not L then break end
                local entry
                if L.f == prev and L.r ~= prev then entry = "f"
                elseif L.r == prev and L.f ~= prev then entry = "r"
                else break end   -- a one-way or doubled link: the chain is not trustworthy past here
                seen[cur] = true
                if L.loco then
                    local sign = entry == "r" and 1 or -1
                    out[#out + 1] = { id = cur, rel = travel0 * sign }
                end
                prev, cur = cur, (entry == "f" and L.r or L.f)
            end
        end
        local list = {}
        for i = #fronts, 1, -1 do list[#list + 1] = fronts[i] end
        list[#list + 1] = { id = start, rel = 1 }
        for i = 1, #rears do list[#list + 1] = rears[i] end
        return list
    end
    M._chain = chain

    function M.on_graph(links)
        local loco_ids = {}
        for id, L in pairs(links) do
            if L.loco then loco_ids[#loco_ids + 1] = id end
        end
        local old_recs = {}
        for _, c in ipairs(consists) do
            for _, rec in ipairs(c.locos) do old_recs[rec.id] = { rec = rec, key = c.key, dirty = c.dirty } end
        end
        local new, new_by = {}, {}
        if #loco_ids >= 2 then
            table.sort(loco_ids)
            local seen = {}
            for _, id in ipairs(loco_ids) do
                if not seen[id] then
                    local list = chain(links, id, seen)
                    if #list >= 2 then
                        local first_rel = list[1].rel
                        local ids = {}
                        local c = { locos = {} }
                        for n, m in ipairs(list) do
                            local L = links[m.id]
                            local old = old_recs[m.id]
                            local rec = old and old.rec or {}
                            rec.id, rec.car = m.id, L.obj
                            rec.reg_part, rec.brake_part, rec.rev_part = L.reg, L.brake, L.rev
                            rec.rel = m.rel * first_rel   -- relative to the first loco in the chain
                            rec.n = n
                            if not old then rec.last = nil end
                            c.locos[n] = rec
                            ids[n] = m.id
                            if old and old.dirty then c.dirty = true end
                        end
                        table.sort(ids)
                        c.key = table.concat(ids, ",")
                        new[#new + 1] = c
                        for _, rec in ipairs(c.locos) do new_by[rec.id] = c end
                    end
                end
            end
        end
        -- log what changed (coupled / uncoupled)
        for id, o in pairs(old_recs) do
            if not new_by[id] then util.log("MU: loco " .. id .. " no longer in a multi-loco train, sync stopped") end
        end
        for _, c in ipairs(new) do
            local known = false
            for _, rec in ipairs(c.locos) do if old_recs[rec.id] and old_recs[rec.id].key == c.key then known = true end end
            if not known then
                local parts = {}
                for _, rec in ipairs(c.locos) do parts[#parts + 1] = rec.id .. (rec.rel < 0 and " (reversed)" or "") end
                util.log(string.format("MU: %d locos coupled: %s, sync %s", #c.locos, table.concat(parts, ", "),
                    enabled(c) and "on" or "off"))
            end
        end
        consists, by_loco = new, new_by
    end

    function M.active() return #consists > 0 end
    function M.consist_of(id) return id and by_loco[tostring(id):upper()] or nil end

    local function driven(c)
        if not (ap and ap.drives) then return false end
        for _, rec in ipairs(c.locos) do
            if ap.drives(rec.id) then return true end
        end
        return false
    end

    -- drop locos whose actor is gone; drop the consist below 2 locos
    local function prune(c)
        for i = #c.locos, 1, -1 do
            if not util.alive(c.locos[i].car) then
                util.log("MU: loco " .. tostring(c.locos[i].id) .. " is gone, sync stopped")
                by_loco[c.locos[i].id] = nil
                table.remove(c.locos, i)
            end
        end
        if #c.locos < 2 then
            for _, rec in ipairs(c.locos) do by_loco[rec.id] = nil end
            for i = #consists, 1, -1 do if consists[i] == c then table.remove(consists, i) end end
            return false
        end
        return true
    end

    -- Mirror one lever from `src` (value v) to every other loco of the consist. Returns the count written.
    local function mirror(c, src, which, v)
        local wrote = 0
        for _, t in ipairs(c.locos) do
            if t ~= src then
                local want = v
                if which == "rev" then want = v * src.rel * t.rel end
                local cur = read_lever(t, which)
                t.last = t.last or {}
                if cur == nil or math.abs(cur - want) > 0.01 then
                    local ok, got = set_lever(t, which, want)
                    if ok then
                        wrote = wrote + 1
                    elseif not t.warned then
                        t.warned = true
                        util.log(string.format("MU: %s setter did not stick on loco %s (wanted %.2f, reads %s)",
                            LABEL[which], tostring(t.id), want, tostring(got)))
                    end
                    t.last[which] = got ~= nil and got or cur
                else
                    t.last[which] = cur
                end
            end
        end
        src.last = src.last or {}
        src.last[which] = v
        return wrote
    end

    local function baseline(c)
        for _, rec in ipairs(c.locos) do
            rec.last = { reg = read_lever(rec, "reg"), brake = read_lever(rec, "brake"), rev = read_lever(rec, "rev") }
        end
        c.dirty = false
    end

    function M.tick()
        if #consists == 0 then return end
        local eps = cfg("mu_sync_eps", 0.03)
        for ci = #consists, 1, -1 do
            local c = consists[ci]
            if not enabled(c) or driven(c) then
                c.dirty = true          -- re-read everything when sync resumes, so nothing jumps
            elseif prune(c) then
                local fresh = c.dirty
                for _, rec in ipairs(c.locos) do if not rec.last then fresh = true end end
                if fresh then
                    baseline(c)
                else
                    local cur = {}
                    for i, rec in ipairs(c.locos) do
                        cur[i] = { reg = read_lever(rec, "reg"), brake = read_lever(rec, "brake"), rev = read_lever(rec, "rev") }
                    end
                    for _, which in ipairs(LEVERS) do
                        -- the loco whose lever moved most since last time is the source
                        local src, best = nil, eps
                        for i, rec in ipairs(c.locos) do
                            local v, l = cur[i][which], rec.last[which]
                            if v ~= nil and l ~= nil and math.abs(v - l) > best then src, best = i, math.abs(v - l) end
                        end
                        if src then
                            local n = mirror(c, c.locos[src], which, cur[src][which])
                            if cfg("verbose", false) then
                                util.log(string.format("MU: %s %.2f from loco %s -> %d loco(s)", LABEL[which],
                                    cur[src][which], tostring(c.locos[src].id), n))
                            end
                        else
                            -- small drift below eps: keep the record where it is (a slow drag still adds up past eps)
                        end
                    end
                end
            end
        end
    end

    -- engine_control from the map set `control` on loco `id`: follow on the rest of the train right away.
    -- Returns a short note for the ack ("" when nothing was synced).
    function M.after_control(id, control, value)
        local which = CONTROL_TO_LEVER[tostring(control or "")]
        if not which then return "", 0 end
        local c = M.consist_of(id)
        if not c or not enabled(c) or driven(c) then return "", 0 end
        if not prune(c) then return "", 0 end
        local src = nil
        for _, rec in ipairs(c.locos) do if rec.id == tostring(id):upper() then src = rec end end
        if not src then return "", 0 end
        if c.dirty then baseline(c) end
        local v = read_lever(src, which)
        if v == nil then v = tonumber(value) end
        if v == nil then return "", 0 end
        for _, rec in ipairs(c.locos) do
            if not rec.last then rec.last = { reg = read_lever(rec, "reg"), brake = read_lever(rec, "brake"), rev = read_lever(rec, "rev") } end
        end
        local n = mirror(c, src, which, v)
        return string.format("; MU: %d other loco(s) synced", #c.locos - 1), n
    end

    -- ---- autopilot -------------------------------------------------------------------------------------
    -- The other locos of `id`'s train while MU sync is on for it, with `rel` relative to `id`.
    function M.helpers_for(id)
        local c = M.consist_of(id)
        if not c or not enabled(c) then return {} end
        local me = nil
        for _, rec in ipairs(c.locos) do if rec.id == tostring(id):upper() then me = rec end end
        if not me then return {} end
        local out = {}
        for _, rec in ipairs(c.locos) do
            if rec ~= me and util.alive(rec.car) then
                out[#out + 1] = { id = rec.id, car = rec.car, rel = rec.rel * me.rel, n = rec.n,
                    reg_part = rec.reg_part, brake_part = rec.brake_part, rev_part = rec.rev_part, methods = rec.methods }
            end
        end
        return out
    end
    -- still in the same synced train (from the last export's coupler links)?
    function M.linked(a, b)
        local c = M.consist_of(a)
        return c ~= nil and c == M.consist_of(b) and enabled(c)
    end

    -- ---- map toggle (host only, commands.lua checks) --------------------------------------------------
    function M.command(args)
        if cfg("allow_mu_sync", true) ~= true then return false, "MU sync is turned off (allow_mu_sync)" end
        local c = M.consist_of(args.id)
        if not c then return false, "this loco is not in a train with another loco" end
        local on = args.enabled
        if type(on) ~= "boolean" then return false, "enabled must be true or false" end
        overrides[c.key] = on
        c.dirty = true
        local msg = string.format("MU sync %s for %d locos", on and "on" or "off", #c.locos)
        util.log("MU: " .. msg .. " (" .. c.key .. ")")
        return true, msg
    end

    -- ---- export -----------------------------------------------------------------------------------------
    function M.status_omap()
        local list = {}
        for _, c in ipairs(consists) do
            local locos = {}
            for _, rec in ipairs(c.locos) do
                locos[#locos + 1] = util.omap({ { "id", rec.id }, { "facing", rec.rel } })
            end
            list[#list + 1] = util.omap({
                { "enabled", enabled(c) },
                { "driven", driven(c) },
                { "count", #c.locos },
                { "locos", util.arr(locos) },
            })
        end
        return util.omap({
            { "allowed", cfg("allow_mu_sync", true) == true },
            { "default", cfg("mu_sync_default", true) ~= false },
            { "consists", util.arr(list) },
        })
    end

    function M.set_autopilot(a) ap = a end

    function M.reset()
        consists, by_loco, overrides = {}, {}, {}
    end

    return M
end
