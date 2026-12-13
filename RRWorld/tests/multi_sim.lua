-- XZX-39 test rig: several separate trains, each its own body on its own straight line (train k runs along +x at
-- y = k * 100000 cm), all run by the real mu.lua and autopilot.lua. Cars and locos work like mu_sim.lua (couplers,
-- flipped cars, per-loco regulator / brake / reverser, the same setter quirks); each train has its own speed and
-- position, so cruise, auto-stop, overrides and derails on one train never move another.
-- sc = { trains = { { cars = { {loco = true, flip = false}, {}, ... }, train_kg, tractive_n, v0 }, ... }, config = {} }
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

    local trains, all = {}, {}
    local clock = { t = 0 }
    local function part(st, field)
        local o = { IsValid = function() return not st.dead end }
        return setmetatable(o, { __index = function(_, k) if k == field.name then return st[field.key] end end })
    end
    local addr = 0x1000
    for k, tspec in ipairs(sc.trains) do
        local T = { k = k, s = 0, v = tspec.v0 or 0, y = k * 100000, cars = {}, locos = {},
            mass = tspec.train_kg or 300000, F_max = tspec.tractive_n or 90000, P_max = tspec.power_w or 600000,
            B_max = tspec.brake_n or 160000 }
        for i, spec in ipairs(tspec.cars) do
            addr = addr + 16
            local st = { i = i, flip = spec.flip and true or false, loco = spec.loco and true or false, dead = false,
                reg = spec.reg or 0, brake = spec.brake or 0, rev = spec.rev or 0, slip = false, writes = 0,
                pitch = 0, roll = 0, addr = addr, pos = -(i - 1) * 1500, train = T }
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
                GetFullName = function() return "BP_Car_C /Game/Maps/Mainland.Mainland:PersistentLevel.BP_Car_C_" .. st.addr end,
                K2_GetActorRotation = function() return { Pitch = st.pitch, Roll = st.roll, Yaw = st.flip and 180 or 0 } end,
                K2_GetActorLocation = function() return { X = T.s + st.pos, Y = T.y, Z = 0 } end,
                ControlsSetRegulatorValue = function(self, v) end,
                SetRegulatorValue = function(self, v) w("reg", v, 0) end,
                ControlsSetBrakeValue = function(self, v) w("brake", v, 0) end,
                SetBrakeValue = function(self, v) w("brake", v, 0) end,
                ControlsSetReverserValue = function(self, v) end,
                SetReverserValue = function(self, v) w("rev", v, -1) end,
            }
            setmetatable(car, { __index = function(_, key)
                if methods[key] then return methods[key] end
                if key == "VelocityMetersPerSecond" then return T.v * (st.flip and -1 or 1) end
                if key == "bWheelSlip" then return st.slip end
                if key == "ThrottleInput" then return st.reg end
                if key == "BrakeInput" then return st.brake end
                if key == "ReverserInput" then return st.rev end
                return props[key]
            end })
            st.car, st.props = car, props
            T.cars[i] = st
            all[#all + 1] = st
            if st.loco then T.locos[#T.locos + 1] = st end
        end
        for i = 1, #T.cars - 1 do
            local a, b = T.cars[i], T.cars[i + 1]
            if a.flip then a.props.CoupledCarFront = b.car else a.props.CoupledCarRear = b.car end
            if b.flip then b.props.CoupledCarRear = a.car else b.props.CoupledCarFront = a.car end
        end
        trains[k] = T
    end

    FindAllOf = function(name)
        if name == "Framecar" then
            local out = {}
            for _, c in ipairs(all) do if not c.dead then out[#out + 1] = c.car end end
            return out
        end
        return nil
    end

    local function graph()
        local links = {}
        for _, c in ipairs(all) do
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

    local function physics(T, dt)
        local F, bsum, nl = 0, 0, 0
        for _, l in ipairs(T.locos) do
            l.slip = false
            if not l.dead then
                local orient = l.flip and -1 or 1
                local dirn = (l.rev >= 0 and 1 or -1) * orient
                local f = l.reg * math.min(T.F_max, T.P_max / math.max(math.abs(T.v), 1)) * math.min(1, math.abs(l.rev) / 0.5)
                if l.pmax then
                    local b = l.bspec
                    l.p = math.max(0, math.min(l.pmax, l.p + ((b.gen or 1.5) - (b.use or 2) * l.reg * math.abs(l.rev) * (0.4 + math.abs(T.v) / 8)) * dt))
                    f = f * l.p / l.pmax
                end
                F = F + f * dirn
                bsum = bsum + l.brake; nl = nl + 1
            end
        end
        local brakeF = (nl > 0 and bsum / nl or 0) * T.B_max
        local roll = T.mass * 0.002 * G
        local a
        if math.abs(T.v) > 0.01 then
            local sgn = T.v > 0 and 1 or -1
            a = (F - sgn * (brakeF + roll)) / T.mass
            local nv = T.v + a * dt
            if nv * T.v < 0 then T.v = 0 a = 0 end
        else
            local hold = brakeF + roll
            if math.abs(F) <= hold then a = 0; T.v = 0 else a = (F - hold * (F > 0 and 1 or -1)) / T.mass end
        end
        T.v = T.v + a * dt
        T.s = T.s + T.v * dt * 100
    end

    local res = { trains = trains, mu = mu, ap = ap, acks = acks, logs = logs, graph = graph, util = util,
        config = config, clock = clock, ticks = 0 }
    function res.car(k, i) return trains[k].cars[i] end
    function res.id(k, i) return util.id_of(trains[k].cars[i].car) end
    function res.route(k, length_m)   -- straight route points ahead of train k's head
        local T = trains[k]
        local pts = {}
        local x0 = T.s - 20000
        for j = 0, 20 do pts[#pts + 1] = { x0 + j * (length_m * 100 + 20000) / 20, T.y, 0 } end
        return pts, 20000 + length_m * 100
    end
    -- physics every 50 ms, autopilot + MU every 200 ms (like main.lua), coupler graph every 1 s
    function res.run(secs, hook)
        local steps = math.floor(secs / 0.05 + 0.5)
        local next_tick, next_graph = clock.t, clock.t
        for _ = 1, steps do
            for _, T in ipairs(trains) do physics(T, 0.05) end
            clock.t = clock.t + 0.05
            if hook then hook(clock.t) end
            if clock.t >= next_graph then next_graph = clock.t + 1 - 1e-9; graph() end
            if clock.t >= next_tick then
                next_tick = clock.t + 0.2 - 1e-9
                if ap.active() then ap.tick(0.2); res.ticks = res.ticks + 1 end
                if mu.active() then mu.tick() end
            end
        end
    end
    function res.step() mu.tick() end
    return res
end
