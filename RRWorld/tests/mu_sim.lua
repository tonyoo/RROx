-- XZX-37 test rig: a train of cars (some of them locos, any of them turned around) on a straight line, run by the
-- real mu.lua and autopilot.lua. Every car has CoupledCarFront / CoupledCarRear like the game; a car that is
-- "flip"ped has its front coupler toward the back of the train. Each loco has its own regulator, brake, reverser
-- and wheel slip; the train moves as one body (sum of the locos' tractive force along the track).
-- Setters like the game notes: ControlsSetRegulatorValue does NOT stick (SetRegulatorValue does), both brake
-- setters stick, ControlsSetReverserValue does NOT stick (SetReverserValue does).
-- sc = { cars = { {loco = true, flip = false, addr = n, adhesion_n = f}, {}, ... }, train_kg, tractive_n, ... }
return function(scripts_dir, sc)
    local G = 9.81
    local config = dofile(scripts_dir .. "config.lua")
    for k, v in pairs(sc.config or {}) do config[k] = v end
    local util = dofile(scripts_dir .. "util.lua")
    local logs = {}
    util.set_log(function(m) logs[#logs + 1] = m end)
    local acks = {}
    local ipc = { ack = function(boot, id, cmd, ok, msg) acks[#acks + 1] = { id = id, cmd = cmd, ok = ok, msg = msg } end }
    local export = { boot_id = function() return "BOOT" end }
    local mu = dofile(scripts_dir .. "mu.lua")(config, util)
    local ap = dofile(scripts_dir .. "autopilot.lua")(config, util, ipc, export, mu)
    mu.set_autopilot(ap)

    local W = { s = 0, v = sc.v0 or 0, t = 0 }   -- train position (cm along +x) and speed (m/s, + = toward the head)
    local cars, locos = {}, {}
    local mu_writes = 0
    local function part(st, field)
        local o = { IsValid = function() return not st.dead end }
        return setmetatable(o, { __index = function(_, k) if k == field.name then return st[field.key] end end })
    end
    for i, spec in ipairs(sc.cars) do
        local st = { i = i, flip = spec.flip and true or false, loco = spec.loco and true or false, dead = false,
            reg = spec.reg or 0, brake = spec.brake or 0, rev = spec.rev or 0, slip = false, writes = 0,
            adhesion = spec.adhesion_n, addr = spec.addr or (0x1000 + i * 16), pos = -(i - 1) * 1500 }
        local car = {}
        local props = { bIsLoco = st.loco, maxspeedms = 18 }
        if st.loco then
            props.MyRegulator = part(st, { name = "OpenPercentage", key = "reg" })
            props.MyBrake = part(st, { name = "BrakeValue", key = "brake" })
            props.MyReverser = part(st, { name = "ForwardValue", key = "rev" })
        end
        -- XZX-44: optional boiler per loco (spec.boiler = {pmax, p0, gen, use}), same model as autopilot_sim.lua
        if st.loco and spec.boiler then
            st.bspec = spec.boiler
            st.pmax = spec.boiler.pmax or 160
            st.p = spec.boiler.p0 or st.pmax
            local bo = { IsValid = function() return not st.dead end,
                GetFullName = function() return "BP_Boiler_C /Game/Maps/Mainland.Mainland:PersistentLevel.BP_Boiler_C_" .. tostring(st.addr) end }
            props.MyBoiler = setmetatable(bo, { __index = function(_, k)
                if k == "CurrentBoilerPressure" then return st.p end
                if k == "MaxBoilerPressure" then return st.pmax end
            end })
        end
        local function w(key, v, lo) st[key] = math.max(lo, math.min(1, v)); st.writes = st.writes + 1 end
        local methods = {
            IsValid = function() return not st.dead end,
            GetAddress = function() return st.addr end,
            GetFullName = function() return "BP_Car_C /Game/Maps/Mainland.Mainland:PersistentLevel.BP_Car_C_" .. i end,
            K2_GetActorRotation = function() return { Pitch = 0, Roll = 0, Yaw = st.flip and 180 or 0 } end,
            K2_GetActorLocation = function() return { X = W.s + st.pos, Y = 0, Z = 0 } end,
            ControlsSetRegulatorValue = function(self, v) end,
            SetRegulatorValue = function(self, v) w("reg", v, 0) end,
            ControlsSetBrakeValue = function(self, v) w("brake", v, 0) end,
            SetBrakeValue = function(self, v) w("brake", v, 0) end,
            ControlsSetReverserValue = function(self, v) end,
            SetReverserValue = function(self, v) w("rev", v, -1) end,
        }
        setmetatable(car, { __index = function(_, k)
            if methods[k] then return methods[k] end
            if k == "VelocityMetersPerSecond" then return W.v * (st.flip and -1 or 1) end
            if k == "bWheelSlip" then return st.slip end
            if k == "ThrottleInput" then return st.reg end
            if k == "BrakeInput" then return st.brake end
            if k == "ReverserInput" then return st.rev end
            return props[k]
        end })
        st.car, st.props = car, props
        cars[i] = st
        if st.loco then locos[#locos + 1] = st end
    end
    -- couplers: the car ahead (i - 1) is at the front coupler unless the car is flipped
    local function couple(i)
        local a, b = cars[i], cars[i + 1]
        if a.flip then a.props.CoupledCarFront = b.car else a.props.CoupledCarRear = b.car end
        if b.flip then b.props.CoupledCarRear = a.car else b.props.CoupledCarFront = a.car end
    end
    for i = 1, #cars - 1 do couple(i) end

    FindAllOf = function(name)
        if name == "Framecar" then
            local out = {}
            for _, c in ipairs(cars) do if not c.dead then out[#out + 1] = c.car end end
            return out
        end
        return nil
    end

    -- the links export.lua builds (same fields)
    local function graph()
        local links = {}
        for _, c in ipairs(cars) do
            if not c.dead then
                local f = util.link_id(c.car, "CoupledCarFront")
                local r = util.link_id(c.car, "CoupledCarRear")
                if f or r then
                    links[util.id_of(c.car)] = { f = f, r = r, loco = c.loco, obj = c.car,
                        reg = c.props.MyRegulator, rev = c.props.MyReverser, brake = c.props.MyBrake }
                end
            end
        end
        mu.on_graph(links)
    end

    local mass = sc.train_kg or 400000
    local F_max = sc.tractive_n or 90000
    local P_max = sc.power_w or 600000
    local B_max = sc.brake_n or 160000
    local function physics(dt)
        local F = 0
        local bsum, nl = 0, 0
        for _, l in ipairs(locos) do
            l.slip = false
            if not l.dead and not l.detached then
                local orient = l.flip and -1 or 1
                local dirn = (l.rev >= 0 and 1 or -1) * orient          -- +1 = pushes toward the head
                local f = l.reg * math.min(F_max, P_max / math.max(math.abs(W.v), 1)) * math.min(1, math.abs(l.rev) / 0.5)
                if l.pmax then
                    local b = l.bspec
                    l.p = math.max(0, math.min(l.pmax, l.p + ((b.gen or 1.5) - (b.use or 2) * l.reg * math.abs(l.rev) * (0.4 + math.abs(W.v) / 8)) * dt))
                    f = f * l.p / l.pmax
                end
                if l.adhesion and f > l.adhesion then l.slip = true; f = l.adhesion * 0.5 end
                F = F + f * dirn
                bsum = bsum + l.brake; nl = nl + 1
            end
        end
        local brakeF = (nl > 0 and bsum / nl or 0) * B_max
        local roll = mass * 0.002 * G
        local a
        if math.abs(W.v) > 0.01 then
            local sgn = W.v > 0 and 1 or -1
            a = (F - sgn * (brakeF + roll)) / mass
            local nv = W.v + a * dt
            if nv * W.v < 0 then W.v = 0 a = 0 end
        else
            local hold = brakeF + roll
            if math.abs(F) <= hold then a = 0; W.v = 0 else a = (F - hold * (F > 0 and 1 or -1)) / mass end
        end
        W.v = W.v + a * dt
        W.s = W.s + W.v * dt * 100
        W.t = W.t + dt
    end

    local res = { cars = cars, locos = locos, W = W, mu = mu, ap = ap, acks = acks, logs = logs, graph = graph,
        util = util, config = config, trace = {} }
    function res.id(i) return util.id_of(cars[i].car) end
    function res.uncouple(i)   -- between car i and i + 1
        local a, b = cars[i], cars[i + 1]
        if a.props.CoupledCarFront == b.car then a.props.CoupledCarFront = nil end
        if a.props.CoupledCarRear == b.car then a.props.CoupledCarRear = nil end
        if b.props.CoupledCarFront == a.car then b.props.CoupledCarFront = nil end
        if b.props.CoupledCarRear == a.car then b.props.CoupledCarRear = nil end
    end
    function res.writes()
        local n = 0
        for _, l in ipairs(locos) do n = n + l.writes end
        return n
    end
    -- run `secs`: physics every 50 ms, autopilot + MU every 200 ms (like main.lua), coupler graph every 1 s
    function res.run(secs, hook)
        local steps = math.floor(secs / 0.05 + 0.5)
        local next_tick, next_graph = W.t, W.t
        for _ = 1, steps do
            physics(0.05)
            if hook then hook(W.t) end
            if W.t >= next_graph then next_graph = W.t + 1 - 1e-9; graph() end
            if W.t >= next_tick then
                next_tick = W.t + 0.2 - 1e-9
                if ap.active() then ap.tick(0.2) end
                if mu.active() then mu.tick() end
                local s = ap.status()
                local row = { t = W.t, v = math.abs(W.v), s = W.s, active = s.active, phase = s.phase, rem = s.remaining_cm }
                for k, l in ipairs(locos) do row["reg" .. k] = l.reg; row["brake" .. k] = l.brake; row["rev" .. k] = l.rev; row["slip" .. k] = l.slip end
                res.trace[#res.trace + 1] = row
            end
        end
    end
    -- one MU step without physics
    function res.step() mu.tick() end
    return res
end
