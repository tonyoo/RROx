-- XZX-45: approach-time switch lining and shared-track priority for trains on cruise / auto-stop (host only).
--
-- Pure logic: autopilot.lua owns the trains (sessions and watched manual routes), works out where each one is on
-- its own route polyline, and calls D.tick(trains, io) every autopilot tick (200 ms). Nothing here touches the game
-- except through io: io.read_state(id) (SwitchState of a switch on a route, one property read on the cached switch
-- object), io.set_state(id, state) (the same verified setter as the "switch" command in commands.lua, host only),
-- io.occupied(sw) (any car within the switch footprint, from the car positions the export already reads) and
-- io.log(msg). No FindAllOf, no RPC other than the switch setter.
--
-- Positions are cm along each train's own route polyline. For a train: head = centre of the car at the routed end,
-- front = head + car_half (the coupler that leads), back = head - train_cm - car_half (the far end of the last car).
--
-- 1. Approach-time lining (line_ahead): a switch on the route is lined only when the front comes within
--    max(autopilot_line_ahead_min_m, braking distance at the current speed + autopilot_line_margin_m) of it, in route
--    order (a later switch waits for an earlier one). A switch any car occupies is never thrown, nor one inside a
--    section another train holds; then the train holds short of it (front stops autopilot_hold_short_m before it)
--    and it is tried again every tick (a failed throw every 2 s). With line_ahead off nothing is thrown, but a
--    switch lined against the route inside the window still holds the train short (the misalignment guard).
--    XZX-50: every pass over a switch is its own entry (a loop can come back through the same switch). A later
--    pass on another leg is never lined (nor pre-lined inside the window) until the train's back is
--    autopilot_switch_clear_m past the earlier pass; the front holds short of it meanwhile. A later pass on the same
--    leg needs nothing (never re-thrown). A loop too short for the train to ever clear it is refused at engage.
-- 2. Shared-route priority: pieces (track and switch spline ids) on the remaining route of 2+ trains are contested;
--    runs of contested pieces that follow each other on some route form a section. Each section has one holder:
--    the train already holding any of its pieces keeps it (no flip-flop) until its back has cleared each piece
--    (pieces behind a train's back drop out of its route) or it stops being a participant (disengaged / gone).
--    Otherwise a train inside the section gets it, else the train whose front is closest to its own entry of the
--    section; ties (within 1 m) go to whichever engaged first. Every other autopilot train on the section holds
--    short of its own entry. Manual trains (watched routes from the map) take part with their real position but
--    are never held; a manual train standing still outside the section for autopilot_manual_idle_s loses its claim.
return function(config, util)
    local D = {}
    local owner = {}        -- piece id -> train key that holds it
    local last_sections = {}
    local last_trains = {}
    local function cfg(name, default)
        local v = config[name]
        if v == nil then return default end
        return v
    end
    local function U(id) return id ~= nil and tostring(id):upper() or "" end

    function D.enabled() return cfg("autopilot_dispatch", true) ~= false end

    -- Route data from an engage / watch command. Returns disp, or nil (no switches / pieces sent), or nil, why.
    --   switches: { {id, state, a_cm, b_cm, {x1, y1, x2, y2, ...}}, ... }  (footprint: toe then each leg end)
    --   pieces:   { {id, a_cm, b_cm}, ... }
    function D.parse(args)
        local sw, pc = args.switches, args.pieces
        if sw == nil and pc == nil then return nil end
        if sw ~= nil and type(sw) ~= "table" then return nil, "bad switches" end
        if pc ~= nil and type(pc) ~= "table" then return nil, "bad pieces" end
        local d = {
            switches = {}, pieces = {}, head_off = tonumber(args.head_cm) or 0, train = math.max(0, tonumber(args.train_cm) or 0),
            line_ahead = args.line_ahead ~= false, sig = args.sig ~= nil and tostring(args.sig) or nil,
            head_car = args.head_car ~= nil and U(args.head_car) or nil,
        }
        local seen = {}
        for i, e in ipairs(sw or {}) do
            if type(e) ~= "table" then return nil, "bad switch " .. i end
            local id, st, a, b = e[1], tonumber(e[2]), tonumber(e[3]), tonumber(e[4])
            if id == nil or st == nil or a == nil then return nil, "bad switch " .. i end
            local fp = {}
            if type(e[5]) == "table" then
                for k = 1, #e[5] - 1, 2 do
                    local x, y = tonumber(e[5][k]), tonumber(e[5][k + 1])
                    if x and y then fp[#fp + 1] = { x, y } end
                end
            end
            -- XZX-50: one entry per pass over a switch (a loop can use the same switch again), keyed by id + start
            local k = U(id)
            local okey = k .. "@" .. tostring(math.floor(a + 0.5))
            if not seen[okey] then
                seen[okey] = true
                d.switches[#d.switches + 1] = { id = k, state = math.floor(st + 0.5), a = a, b = math.max(a, b or (a + 2000)), fp = fp,
                    status = "pending", n = #d.switches + 1 }
            end
        end
        local pseen = {}
        for i, e in ipairs(pc or {}) do
            if type(e) ~= "table" then return nil, "bad piece " .. i end
            local id, a, b = e[1], tonumber(e[2]), tonumber(e[3])
            if id == nil or a == nil or b == nil then return nil, "bad piece " .. i end
            local k = U(id)
            if pseen[k] then
                local p = pseen[k]
                if a < p.a then p.a = a end
                if b > p.b then p.b = b end
            else
                local p = { id = k, a = math.min(a, b), b = math.max(a, b) }
                pseen[k] = p
                d.pieces[#d.pieces + 1] = p
            end
        end
        -- every switch on the route is also a piece of it (so a conflicting switch is a shared piece)
        -- (a switch used twice spans from its first pass to its last: held by the train until it has cleared both)
        for _, s in ipairs(d.switches) do
            local p = pseen[s.id]
            if not p then
                p = { id = s.id, a = s.a, b = s.b }
                pseen[s.id] = p
                d.pieces[#d.pieces + 1] = p
            else
                if s.a < p.a then p.a = s.a end
                if s.b > p.b then p.b = s.b end
            end
        end
        table.sort(d.switches, function(x, y) return x.a < y.a end)
        for i, s in ipairs(d.switches) do s.n = i end
        -- XZX-50: a later pass over the same switch (a loop that comes back through it). s.prev = the pass before it;
        -- s.gap = track from the far end of the previous pass to the start of this one; s.need = what the whole train
        -- needs there to clear the switch (tail autopilot_switch_clear_m past it) while its front holds
        -- autopilot_hold_short_m short of the second pass: train_cm + 2 x car_half + switch_clear + hold_short.
        -- On another leg with gap < need the train could never get through: d.loop_err (engage refuses it).
        local car_half = cfg("autopilot_car_half_m", 7) * 100
        local clear = cfg("autopilot_switch_clear_m", 10) * 100
        local hold_short = cfg("autopilot_hold_short_m", 15) * 100
        local last = {}
        for _, s in ipairs(d.switches) do
            local p = last[s.id]
            if p then
                s.prev, s.occ = p, (p.occ or 1) + 1
                s.gap = s.a - p.b
                s.need = d.train + 2 * car_half + clear + hold_short
                if p.state ~= s.state and s.gap < s.need and not d.loop_err then
                    d.loop_err = string.format("it comes back through switch %d (%s) on the other leg after only %.0f ft of track, but the %.0f ft train " ..
                        "needs %.0f ft there (its length + %.0f ft clearance + %.0f ft hold-short) to clear the switch before it can be thrown again; " ..
                        "it could never get through. Use a shorter train or another route",
                        p.n, s.id, math.max(0, s.gap) / 30.48, (d.train + 2 * car_half) / 30.48, s.need / 30.48, clear / 30.48, hold_short / 30.48)
                end
            else
                s.occ = 1
            end
            last[s.id] = s
        end
        table.sort(d.pieces, function(x, y) return x.a < y.a end)
        return d
    end

    local function hold_at(t, pos, why, who)
        if t.manual then return end
        if t.hold == nil or pos < t.hold then
            t.hold, t.hold_why, t.hold_for = pos, why, who
        end
    end

    -- trains: { key, seq, head, v (m/s), decel (m/s^2), disp, manual, idle_s, label }
    -- io: { read_state(id) -> number|nil, set_state(id, state) -> ok, msg, occupied(sw) -> bool, why, log(msg), now }
    function D.tick(trains, io)
        local hold_short = cfg("autopilot_hold_short_m", 15) * 100
        local car_half = cfg("autopilot_car_half_m", 7) * 100
        local by = {}
        for _, t in ipairs(trains) do
            by[t.key] = t
            t.hold, t.hold_why, t.hold_for = nil, nil, nil
            t.front = t.head + car_half
            t.back = t.head - t.disp.train - car_half
            t.rem, t.order = {}, {}
            for _, p in ipairs(t.disp.pieces) do
                if p.b > t.back then
                    t.rem[p.id] = p
                    t.order[#t.order + 1] = p
                end
            end
        end
        -- release: holder gone, or its back has cleared the piece
        for pid, k in pairs(owner) do
            local t = by[k]
            if not t or not t.rem[pid] then owner[pid] = nil end
        end
        local sections = {}
        if D.enabled() then
            -- contested pieces and sections (union-find over pieces that follow each other on a route)
            local users = {}
            for _, t in ipairs(trains) do
                for _, p in ipairs(t.order) do
                    local u = users[p.id]
                    if not u then u = {}; users[p.id] = u end
                    u[#u + 1] = t
                end
            end
            local parent = {}
            local function find(x)
                while parent[x] ~= x do parent[x] = parent[parent[x]]; x = parent[x] end
                return x
            end
            local function union(a, b)
                local ra, rb = find(a), find(b)
                if ra ~= rb then if ra < rb then parent[rb] = ra else parent[ra] = rb end end
            end
            for pid, u in pairs(users) do if #u >= 2 then parent[pid] = pid end end
            for _, t in ipairs(trains) do
                local prev = nil
                for _, p in ipairs(t.order) do
                    if parent[p.id] then
                        if prev then union(prev, p.id) end
                        prev = p.id
                    else
                        prev = nil
                    end
                end
            end
            local groups, gorder = {}, {}
            for pid in pairs(parent) do
                local r = find(pid)
                if not groups[r] then groups[r] = {}; gorder[#gorder + 1] = r end
                groups[r][#groups[r] + 1] = pid
            end
            table.sort(gorder)
            for _, r in ipairs(gorder) do
                local pieces = groups[r]
                table.sort(pieces)
                local inset = {}
                for _, pid in ipairs(pieces) do inset[pid] = true end
                -- members with their own entry / exit of the section
                local members, mset = {}, {}
                for _, pid in ipairs(pieces) do
                    for _, t in ipairs(users[pid]) do
                        if not mset[t.key] then
                            mset[t.key] = { t = t, entry = math.huge, exit = -math.huge }
                            members[#members + 1] = mset[t.key]
                        end
                        local m, p = mset[t.key], t.rem[pid]
                        if p.a < m.entry then m.entry = p.a end
                        if p.b > m.exit then m.exit = p.b end
                    end
                end
                for _, m in ipairs(members) do
                    m.inside = m.t.front >= m.entry and m.t.back <= m.exit
                    m.dist = m.entry - m.t.front
                end
                table.sort(members, function(x, y) return x.t.seq < y.t.seq end)
                local idle = cfg("autopilot_manual_idle_s", 20)
                local function claim_ok(m)
                    -- a manual train standing still for a while, or a train whose autopilot just ended (parked),
                    -- claims shared track only while it is on it
                    return m.inside or not (m.t.manual and (m.t.parked or (m.t.idle_s or 0) >= idle))
                end
                -- the current holder keeps it
                local holder = nil
                for _, pid in ipairs(pieces) do
                    local k = owner[pid]
                    if k and mset[k] and claim_ok(mset[k]) then
                        local m = mset[k]
                        if not holder or (m.inside and not holder.inside) or (m.inside == holder.inside and m.dist < holder.dist) then holder = m end
                    end
                end
                if not holder and io.pending then
                    -- a watched train's position is not known yet (until the next export): nobody gets new shared
                    -- track this tick; the autopilot trains on it hold short (fail safe)
                elseif not holder then
                    -- inside first (a manual train inside first of all: it cannot be held), then closest, ties by engage order
                    for _, m in ipairs(members) do
                        if m.inside and (not holder or (m.t.manual and not holder.t.manual)) then holder = m end
                    end
                    if not holder then
                        for _, m in ipairs(members) do
                            if claim_ok(m) and (not holder or m.dist < holder.dist - 100) then holder = m end
                        end
                    end
                    if holder then
                        io.log(string.format("dispatch: %s gets the shared track (%d piece%s, %s)", holder.t.label or holder.t.key,
                            #pieces, #pieces == 1 and "" or "s", holder.inside and "already on it" or string.format("%.0f ft from it", math.max(0, holder.dist) / 30.48)))
                    end
                end
                local sec = { id = pieces[1], pieces = pieces, waiting = {}, unheld = {} }
                if holder then
                    for _, pid in ipairs(pieces) do owner[pid] = holder.t.key end
                    sec.holder, sec.holder_manual = holder.t.key, holder.t.manual == true
                end
                for _, m in ipairs(members) do
                    if m ~= holder then
                        if m.t.manual then
                            sec.unheld[#sec.unheld + 1] = m.t.key
                        else
                            sec.waiting[#sec.waiting + 1] = m.t.key
                            local who = holder and holder.t.key or nil
                            local why
                            if not holder and io.pending then why = "shared track: waiting for the position of a train not on autopilot"
                            elseif not holder then why = "shared track: no train can be given it (stopped manual trains)"
                            elseif m.inside then why = "on shared track another train holds: stopped where it is"
                            else why = "holding short for " .. tostring(holder.t.label or who) end
                            -- inside already: stop where it is (fail safe)
                            local pos = m.inside and (m.t.head - 1) or (m.entry - hold_short - car_half)
                            hold_at(m.t, pos, why, who)
                            m.t.wait_entry = m.entry
                        end
                    end
                end
                sections[#sections + 1] = sec
            end
        end
        last_sections = sections

        -- approach-time lining (autopilot trains only)
        local min_m = cfg("autopilot_line_ahead_min_m", 150) * 100
        local margin = cfg("autopilot_line_margin_m", 60) * 100
        local retry = cfg("autopilot_line_retry_s", 2)
        local clear = cfg("autopilot_switch_clear_m", 10) * 100
        for _, t in ipairs(trains) do
            if not t.manual then
                local v = math.abs(t.v or 0)
                local a = math.max(0.03, t.decel or 0.15)
                local window = math.max(min_m, (v * v / (2 * a)) * 100 + margin)
                t.window = window
                local blocked = false
                for _, sw in ipairs(t.disp.switches) do
                    sw.why = nil
                    if t.back > sw.b then
                        sw.status = "passed"
                    elseif t.front >= sw.a then
                        -- the train is on it: never thrown (occupied by this train)
                        local st = io.read_state(sw.id)
                        sw.status = (st ~= nil and math.abs(st - sw.state) < 0.01) and "lined" or "on it"
                    elseif sw.prev and sw.prev.state ~= sw.state and t.back <= sw.prev.b + clear then
                        -- XZX-50: the route comes back through a switch the train has not cleared yet (or not even
                        -- reached: its earlier pass comes first), on the other leg. Not lined (nor pre-lined) until
                        -- the tail is autopilot_switch_clear_m past the earlier pass; the front holds short of it.
                        -- Same leg: nothing to throw, the normal branches below just see it lined.
                        local togo = sw.prev.b + clear - t.back
                        blocked = true
                        if sw.a - t.front <= window then
                            sw.status = "holding"
                            sw.why = string.format("the train is still on it from its pass as switch %d (comes back on the other leg), %.0f ft to clear",
                                sw.prev.n, togo / 30.48)
                            hold_at(t, sw.a - hold_short - car_half, "holding short of switch " .. sw.n .. ": " .. sw.why, nil)
                        else
                            sw.status = "pending"
                            sw.why = string.format("waits for the train to clear switch %d first", sw.prev.n)
                        end
                    elseif blocked or sw.a - t.front > window then
                        local st = (sw.a - t.front <= window * 2) and io.read_state(sw.id) or nil
                        sw.status = (st ~= nil and math.abs(st - sw.state) < 0.01) and "lined" or "pending"
                    else
                        local st = io.read_state(sw.id)
                        if st ~= nil and math.abs(st - sw.state) < 0.01 then
                            sw.status = "lined"
                        else
                            local k = owner[sw.id]
                            local why
                            if k and k ~= t.key then why = "reserved by " .. tostring((by[k] and by[k].label) or k)
                            elseif st == nil then why = "switch state unknown"
                            elseif not t.disp.line_ahead or not D.enabled() then why = "lined against the route"
                            else
                                local occ, occ_why = io.occupied(sw)
                                if occ then why = "occupied" .. (occ_why and (" (" .. occ_why .. ")") or "")
                                elseif sw.next_try and io.now < sw.next_try then why = sw.last_err or "set failed"
                                else
                                    local ok, msg = io.set_state(sw.id, sw.state)
                                    if ok then
                                        sw.status = "lined"
                                        sw.thrown = (sw.thrown or 0) + 1
                                        io.log(string.format("dispatch: lined switch %d (%s) to state %d for %s, %.0f ft ahead: %s", sw.n, sw.id, sw.state,
                                            t.label or t.key, (sw.a - t.front) / 30.48, tostring(msg or "ok")))
                                        if io.event then io.event(true, string.format("lined switch %s to state %d for loco %s (%.0f ft ahead)", sw.id, sw.state, t.key, (sw.a - t.front) / 30.48)) end
                                    else
                                        sw.next_try = io.now + retry
                                        sw.last_err = "set failed: " .. tostring(msg)
                                        why = sw.last_err
                                        io.log(string.format("dispatch: could not line switch %s for %s: %s", sw.id, t.label or t.key, tostring(msg)))
                                    end
                                end
                            end
                            if why then
                                sw.status, sw.why = "holding", why
                                blocked = true
                                hold_at(t, sw.a - hold_short - car_half, "holding short of switch " .. sw.n .. ": " .. why, k ~= t.key and k or nil)
                            end
                        end
                    end
                end
            end
        end
        last_trains = trains
    end

    -- Drop every claim (world load) or one train's claims (disengage releases at once).
    function D.release(key)
        if key == nil then owner = {}; last_sections = {}; last_trains = {}; return end
        for pid, k in pairs(owner) do if k == key then owner[pid] = nil end end
    end
    function D.owner_of(pid) return owner[U(pid)] end
    function D.sections() return last_sections end

    -- world.json "dispatch" block
    function D.omap(extra)
        local secs = {}
        for _, s in ipairs(last_sections) do
            local ps = {}
            for _, pid in ipairs(s.pieces) do ps[#ps + 1] = pid end
            secs[#secs + 1] = util.omap({ { "id", s.id }, { "pieces", util.arr(ps) }, { "holder", s.holder },
                { "holder_manual", s.holder_manual == true }, { "waiting", util.arr(s.waiting) }, { "unheld", util.arr(s.unheld) } })
        end
        local trs = {}
        for _, t in ipairs(last_trains) do
            local sws = {}
            if not t.manual then
                for _, sw in ipairs(t.disp.switches) do
                    sws[#sws + 1] = util.omap({ { "id", sw.id }, { "state", sw.state }, { "status", sw.status }, { "why", sw.why }, { "occ", sw.occ or 1 },
                        { "ahead_cm", math.floor(sw.a - (t.front or 0) + 0.5) } })
                end
            end
            trs[#trs + 1] = util.omap({ { "id", t.key }, { "manual", t.manual == true }, { "line_ahead", t.disp.line_ahead == true },
                { "sig", t.disp.sig }, { "hold_for", t.hold_for }, { "hold_reason", t.hold_why },
                { "hold_cm", t.hold and math.floor(t.hold - t.head + 0.5) or nil },
                { "window_cm", t.window and math.floor(t.window + 0.5) or nil }, { "switches", util.arr(sws) } })
        end
        local kv = { { "enabled", D.enabled() }, { "sections", util.arr(secs) }, { "trains", util.arr(trs) } }
        for _, e in ipairs(extra or {}) do kv[#kv + 1] = e end
        return util.omap(kv)
    end
    return D
end
