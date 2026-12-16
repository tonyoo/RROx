-- XZX-60 test rig: a mock world for commands.lua teleport. Players (conductors), spline tracks, industries and
-- cars with positions; a mock KismetSystemLibrary whose LineTraceSingle hits a ground function (or nothing, or
-- errors), writing the hit into the OutHit table like UE4SS does. Commands go in through a fake inbox.
-- sc = { players = { {x,y,z, local_=true, ctrl_local=true} }, tracks = { {ax,ay,az, bx,by,bz} },
--        industries = {...}, frames = {...}, ground = function(x, y) -> z or nil, trace = "ok"|"none"|"error"|"missing",
--        config = {} }
return function(scripts_dir, sc)
    local config = dofile(scripts_dir .. "config.lua")
    for k, v in pairs(sc.config or {}) do config[k] = v end
    local util = dofile(scripts_dir .. "util.lua")
    local logs, acks = {}, {}
    util.set_log(function(m) logs[#logs + 1] = m end)
    local ipc = {
        ack = function(boot, id, cmd, ok, msg) acks[#acks + 1] = { id = id, cmd = cmd, ok = ok, msg = msg } end,
        poll_inbox = function(fn) end,
    }
    local export = { boot_id = function() return "BOOT" end }
    local res = { logs = logs, acks = acks, moves = {}, traces = 0 }

    local addr = 0x1000
    local function mk(cls, st, methods, props)
        addr = addr + 16
        st.addr = addr
        local m = methods or {}
        m.IsValid = function() return not st.dead end
        m.GetAddress = function() return st.addr end
        m.GetFullName = function() return cls .. " /Game/Maps/M.M:PersistentLevel." .. cls .. "_" .. st.addr end
        m.GetClass = function() return { GetFName = function() return { ToString = function() return cls end } end } end
        m.K2_GetActorLocation = function() return { X = st.x, Y = st.y, Z = st.z } end
        return setmetatable({}, { __index = function(_, k)
            if m[k] then return m[k] end
            if props and props[k] ~= nil then return props[k] end
            return st[k]
        end })
    end

    local world = { GetNetMode = function() return 2 end }
    local gm = mk("ARRGameModeBase_C", {}, { GetWorld = function() return world end })
    local players, tracks, industries, frames = {}, {}, {}, {}
    for i, p in ipairs(sc.players or { { 0, 0, 1000 } }) do
        local st = { x = p[1], y = p[2], z = p[3], i = i }
        local pc = mk("ARRPlayerController_C", {}, { IsLocalPlayerController = function() return p.ctrl_local == true end })
        st.PlayerController = pc
        local obj
        obj = mk("BP_Player_Conductor_C", st, {
            IsLocallyControlled = function() return p.local_ == true end,
            ServerSetNewPlayerLocation = function(self, a, b)
                local v = b
                if v == nil then v = a end
                if sc.move_fails then error("move refused") end
                st.x, st.y, st.z = v.X, v.Y, v.Z
                res.moves[#res.moves + 1] = { player = i, x = v.X, y = v.Y, z = v.Z }
            end,
        })
        st.obj = obj
        players[i] = obj
        res["p" .. i] = st
    end
    for _, t in ipairs(sc.tracks or {}) do
        tracks[#tracks + 1] = mk("BP_SplineTrack_914_C", {}, {}, {
            StartLocation = { X = t[1], Y = t[2], Z = t[3] }, endlocation = { X = t[4], Y = t[5], Z = t[6] },
            StartTangent = { X = t[4] - t[1], Y = t[5] - t[2], Z = t[6] - t[3] },
            EndTangent = { X = t[4] - t[1], Y = t[5] - t[2], Z = t[6] - t[3] },
            splineTrackType = 6, bIsSwitch = false,
        })
    end
    for _, t in ipairs(sc.industries or {}) do industries[#industries + 1] = mk("BP_industry_C", { x = t[1], y = t[2], z = t[3] }) end
    for _, t in ipairs(sc.frames or {}) do frames[#frames + 1] = mk("BP_Car_C", { x = t[1], y = t[2], z = t[3] }) end

    FindAllOf = function(name)
        local map = { arrGameModeBase = { gm }, Framecar = frames, SCharacter = players, SplineTrack = tracks, Industry = industries }
        local list = map[name]
        if not list then return nil end
        local out = {}
        for i, o in ipairs(list) do out[i] = o end
        return out
    end

    local ksl = mk("KismetSystemLibrary", {}, {
        LineTraceSingle = function(self, ctx, s, e, channel, complex, ignore, draw, hit)
            res.traces = res.traces + 1
            if sc.trace == "error" then error("LineTraceSingle not callable") end
            if sc.trace == "none" or not sc.ground then return false end
            local g = sc.ground(s.X, s.Y)
            if g == nil then return false end
            if g > s.Z or g < e.Z then return false end
            hit.ImpactPoint = { X = s.X, Y = s.Y, Z = g }
            hit.Location = { X = s.X, Y = s.Y, Z = g }
            return true
        end,
    })
    if sc.trace ~= "missing" then
        StaticFindObject = function(name)
            if name == "/Script/Engine.Default__KismetSystemLibrary" then return ksl end
            return nil
        end
    else
        StaticFindObject = function() return nil end
    end

    local commands = dofile(scripts_dir .. "commands.lua")(config, util, ipc, export, nil, nil)
    local seq = 0
    function res.send(cmd, args)
        seq = seq + 1
        local id = seq
        ipc.poll_inbox = function(fn) fn({ cmd = cmd, id = id, args = args }) end
        commands.poll()
        ipc.poll_inbox = function(fn) end
        return acks[#acks]
    end
    function res.tick(n)
        for _ = 1, n or 1 do commands.poll() end
    end
    return res
end
