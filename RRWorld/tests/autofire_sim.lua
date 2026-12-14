-- XZX-47 test rig: steam locos with a boiler (firebox fuel, pressure, water) and a tender (its own MyTender or a
-- separate coupled tender frame), run by the real autofire.lua (and commands.lua for fill_water). Objects are
-- proxies like the UE4SS ones: properties read through __index, raw writes through __newindex (a property can be
-- made read-only to model a write that does not stick), UFunctions called with a colon.
-- sc = { config = {}, locos = { {fuel, fmax, tf, tfmax, w, wmax, tw, twmax, p, pmax, burn, separate_tender,
--        player, remove = "ok"|"none", add = "ok"|"none", change = "adds"|"sets"|"none", setwater = "ok"|"none",
--        ro = {CurrentFuel = true, ...}, tro = {...}, v = m/s} }, netmode = 0|3 }
return function(scripts_dir, sc)
    local config = dofile(scripts_dir .. "config.lua")
    for k, v in pairs(sc.config or {}) do config[k] = v end
    local util = dofile(scripts_dir .. "util.lua")
    local logs = {}
    util.set_log(function(m) logs[#logs + 1] = m end)
    local acks = {}
    local inbox = {}
    local ipc = {
        ack = function(boot, id, cmd, ok, msg) acks[#acks + 1] = { id = id, cmd = cmd, ok = ok, msg = msg } end,
        poll_inbox = function(fn) local q = inbox; inbox = {}; for _, o in ipairs(q) do fn(o) end end,
    }
    local export = { boot_id = function() return "BOOT" end }
    local af = dofile(scripts_dir .. "autofire.lua")(config, util, ipc, export)
    local calls = { remove = 0, add = 0, change = 0, setwater = 0 }
    local next_addr = 0x1000

    local function proxy(name, data, methods, ro)
        next_addr = next_addr + 16
        local addr = next_addr
        local base = {
            IsValid = function() return not data.dead end,
            GetFullName = function() return name .. " /Game/Maps/X.X:PersistentLevel." .. name end,
            GetAddress = function() return addr end,
        }
        return setmetatable({}, {
            __index = function(_, k)
                if base[k] then return base[k] end
                if methods[k] then return methods[k] end
                return data[k]
            end,
            __newindex = function(_, k, v) if not (ro and ro[k]) then data[k] = v end end,
        })
    end

    local locos, units = {}, {}
    for i, s in ipairs(sc.locos) do
        local B = { CurrentFuel = s.fuel or 30, MaxFuel = s.fmax or 70, CurrentBoilerPressure = s.p or 150,
            MaxBoilerPressure = s.pmax or 150, CurrentWaterAmount = s.w or 4000, MaxWaterAmount = s.wmax or 5000,
            bHasUnlimitedSteam = s.unlimited or false }
        local boiler = proxy("BP_boiler_" .. i, B, {
            ChangeWater = function(_, a)
                calls.change = calls.change + 1
                local mode = s.change or "adds"
                if mode == "adds" then B.CurrentWaterAmount = math.min(B.MaxWaterAmount, B.CurrentWaterAmount + a)
                elseif mode == "sets" then B.CurrentWaterAmount = math.min(B.MaxWaterAmount, a) end
            end,
        }, s.ro)
        local T = { CurrentFuelAmount = s.tf or 500, MaxFuelAmount = s.tfmax or 1000,
            CurrentWaterAmount = s.tw or 2000, MaxWaterAmount = s.twmax or 3000 }
        local tender = proxy("BP_tender_" .. i, T, {
            RemoveFuel = function(_, a)
                calls.remove = calls.remove + 1
                if (s.remove or "ok") == "ok" then T.CurrentFuelAmount = math.max(0, T.CurrentFuelAmount - a) end
            end,
            AddFuel = function(_, a)
                calls.add = calls.add + 1
                if (s.add or "ok") == "ok" then T.CurrentFuelAmount = math.min(T.MaxFuelAmount, T.CurrentFuelAmount + a) end
            end,
            SetAmountWater = function(_, a)
                calls.setwater = calls.setwater + 1
                if (s.setwater or "ok") == "ok" then T.CurrentWaterAmount = math.min(T.MaxWaterAmount, a) end
            end,
            ChangeWater = function(_, a)
                calls.change = calls.change + 1
                local mode = s.tchange or "adds"
                if mode == "adds" then T.CurrentWaterAmount = math.min(T.MaxWaterAmount, T.CurrentWaterAmount + a)
                elseif mode == "sets" then T.CurrentWaterAmount = math.min(T.MaxWaterAmount, a) end
            end,
        }, s.tro)
        local C = { bIsLoco = true, CurrentPlayer = s.player or "", MyBoiler = (not s.no_boiler) and boiler or nil,
            VelocityMetersPerSecond = s.v or 0, bIsPreviewModel = false }
        local car = proxy("BP_loco_" .. i, C, {})
        local tcar, TC = nil, nil
        if s.no_tender then
            -- nothing
        elseif s.separate_tender then
            TC = { bIsTender = true, MyTender = tender, CoupledCarFront = car, bIsLoco = false }
            tcar = proxy("BP_tendercar_" .. i, TC, {})
            C.CoupledCarRear = tcar
        else
            C.MyTender = tender
        end
        locos[i] = { car = car, C = C, B = B, T = T, TC = TC, tcar = tcar, s = s, id = util.id_of(car) }
        if not s.not_unit then units[#units + 1] = { id = locos[i].id, car = car } end
    end
    af.set_units(function() return units end)

    local gm = setmetatable({}, { __index = function(_, k)
        if k == "IsValid" then return function() return true end end
        if k == "GetFullName" then return function() return "BP_arrGameMode_C /Game/Maps/X.X:PersistentLevel.GM" end end
        if k == "GetWorld" then return function() return { GetNetMode = function() return sc.netmode or 0 end } end end
    end })
    FindAllOf = function(name)
        if name == "Framecar" then
            local out = {}
            for _, L in ipairs(locos) do out[#out + 1] = L.car; if L.tcar then out[#out + 1] = L.tcar end end
            return out
        end
        if name == "arrGameModeBase" then return { gm } end
        return nil
    end

    local res = { af = af, locos = locos, units = units, acks = acks, logs = logs, calls = calls, t = 0, util = util, config = config }
    -- one second: the boiler burns (burn per s; more with the regulator open), then autofire ticks
    function res.step(n)
        for _ = 1, (n or 1) do
            res.t = res.t + 1
            for _, L in ipairs(locos) do
                local B = L.B
                B.CurrentFuel = math.max(0, B.CurrentFuel - (L.s.burn or 0.1))
                if B.CurrentFuel > 0 then B.CurrentBoilerPressure = math.min(B.MaxBoilerPressure, B.CurrentBoilerPressure + 1)
                else B.CurrentBoilerPressure = math.max(0, B.CurrentBoilerPressure - 2) end
                B.CurrentWaterAmount = math.max(0, B.CurrentWaterAmount - (L.s.wburn or 0))
            end
            for _ = 1, 10 do af.tick(0.1) end
        end
    end
    function res.commands()
        if not res.cmd then res.cmd = dofile(scripts_dir .. "commands.lua")(config, util, ipc, export, nil, nil) end
        return res.cmd
    end
    function res.send(cmd, args)
        inbox[#inbox + 1] = { id = #acks + 100, cmd = cmd, args = args }
        res.commands().poll()
        return acks[#acks]
    end
    return res
end
