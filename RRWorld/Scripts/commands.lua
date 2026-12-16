-- Host commands from inbox.jsonl. Every attempt gets an ack (rescue_car acks when its job ends).

local GM_CLASSES = { "arrGameModeBase", "ARRGameModeBase", "arrGameMode", "ARRGameMode" }
local PLAYER_CLASSES = { "SCharacter", "ASCharacter" }
local TRACK_CLASSES = { "SplineTrack", "ASplineTrack" }
local FRAME_CLASSES = { "Framecar", "AFramecar" }
local INDUSTRY_CLASSES = { "Industry", "AIndustry" }

local BLOCKED = {
    crane = true,
    chute = true,
    teleport_car = true,
    cheat_money = true,
    cheat_xp = true,
}

return function(config, util, ipc, export, autopilot, mu)
    local function game_mode()
        for _, cls in ipairs(GM_CLASSES) do
            local list = util.find_all(cls)
            if #list > 0 then return list[1] end
        end
        return nil
    end

    local function is_host(gm)
        if not gm then return true end
        local ok, mode = pcall(function() return gm:GetWorld():GetNetMode() end)
        if not ok or mode == nil then return true end
        local n = tonumber(mode)
        if n ~= nil then return n ~= 3 end
        local s = tostring(mode):lower()
        if s:find("client", 1, true) and not s:find("listen", 1, true) then return false end
        return true
    end

    local function first_of(names)
        local list = util.find_first(names)
        return list[1]
    end

    local function find_id(names, id)
        if id == nil then return nil end
        local want = tostring(id):upper()
        local list = util.find_first(names)
        for i = 1, #list do
            local hid = util.id_of(list[i])
            if hid and hid:upper() == want then return list[i] end
        end
        return nil
    end

    local function near(a, b)
        if type(a) ~= "number" or type(b) ~= "number" then return false end
        return math.abs(a - b) <= 0.05
    end

    local function same_state(v, target)
        if type(v) ~= "number" or type(target) ~= "number" then return false end
        return math.abs(v - target) < 0.01
    end

    local function location_table(x, y, z)
        return { X = x + 0.0, Y = y + 0.0, Z = z + 0.0 }
    end

    local function read_control(car, control)
        if control == "regulator" then
            local part = util.child(car, "MyRegulator")
            return part and util.read_number(part, "OpenPercentage") or util.read_number(car, "ThrottleInput")
        end
        if control == "brake" then
            local part = util.child(car, "MyBrake")
            return part and util.read_number(part, "BrakeValue") or util.read_number(car, "BrakeInput")
        end
        if control == "reverser" then
            local part = util.child(car, "MyReverser")
            if part then
                return util.read_number(part, "ForwardValue") or util.read_number(part, "DirectionValue")
            end
            return util.read_number(car, "ReverserInput")
        end
        if control == "whistle" then
            local part = util.child(car, "Mywhistle")
            return part and util.read_number(part, "WhistleOpenFactor") or nil
        end
        if control == "handvalve" then
            local part = util.child(car, "Myhandvalvecompressor")
            return part and util.read_number(part, "OpenPercentage") or nil
        end
        if control == "generator" then
            local part = util.child(car, "Myhandvalvegenerator")
            return part and util.read_number(part, "OpenPercentage") or nil
        end
        return nil
    end

    -- Hand valves the loco must actually have before a setter is called.
    local VALVE_PARTS = { handvalve = "Myhandvalvecompressor", generator = "Myhandvalvegenerator" }
    local VALVE_LABELS = { handvalve = "compressor", generator = "generator" }

    local CONTROL_METHODS = {
        regulator = { "ControlsSetRegulatorValue", "SetRegulatorValue" },
        brake = { "ControlsSetBrakeValue", "SetBrakeValue" },
        reverser = { "ControlsSetReverserValue", "SetReverserValue" },
        whistle = { "ControlsSetWhistleValue", "SetWhistleValue" },
        handvalve = { "SetHandvalveCompressor", "ControlsSetCompressorValue" },
        generator = { "SetHandvalveGenerator", "ControlsSetGeneratorValue" },
    }

    local function do_save(gm, args)
        local slot = args.slot or config.save_slot or "RRLink1"
        if type(slot) ~= "string" or not slot:match("^[%w_%-]+$") or #slot > 64 then
            return false, "bad slot"
        end
        local ok, err = pcall(function() gm:SaveGame(slot) end)
        if not ok then
            ok, err = pcall(function() gm:SaveGame(FString(slot)) end)
        end
        if not ok then return false, tostring(err) end
        return true, "saved " .. slot
    end

    local function do_switch(args, known)
        -- XZX-45: the autopilot's just-in-time lining passes the switch object the export already holds
        local track = known or find_id(TRACK_CLASSES, args.id)
        if not track then return false, "switch not found" end
        local raw_switch = util.read(track, "bIsSwitch")
        local max_state = util.read_number(track, "MaxSwitchState")
        local known_plain = (raw_switch == false or raw_switch == 0) and max_state == 0
        if known_plain then return false, "not a switch" end
        local player = first_of(PLAYER_CLASSES)
        if not player then return false, "no conductor" end
        local target = tonumber(args.state)
        if target ~= nil then target = math.floor(target) end
        if target ~= nil and type(max_state) == "number" and (target < 0 or target > max_state) then
            return false, "state out of range"
        end
        local function state_now()
            return util.read_number(track, "SwitchState")
        end
        local function bump()
            return pcall(function() player:ServerIncreaseSplineTrackSwitchState(track) end)
        end
        if target == nil then
            local ok, err = bump()
            if not ok then return false, tostring(err) end
            return true, "state " .. tostring(state_now())
        end
        local limit = 6
        if type(max_state) == "number" and max_state >= 0 and max_state + 1 < limit then
            limit = max_state + 1
        end
        local last_err = nil
        local guard = 0
        while guard < limit and not same_state(state_now(), target) do
            local ok, err = bump()
            guard = guard + 1
            if not ok then
                last_err = err
                break
            end
        end
        if not same_state(state_now(), target) then
            local ok, err = pcall(function() track:SetSwitchStateDirectly(target) end)
            if not ok then last_err = err end
        end
        local now_state = state_now()
        if not same_state(now_state, target) then
            local extra = last_err and (" " .. tostring(last_err)) or ""
            return false, "state stayed " .. tostring(now_state) .. extra
        end
        return true, "state " .. tostring(now_state)
    end

    local function do_engine(args)
        local methods = CONTROL_METHODS[tostring(args.control or "")]
        if not methods then return false, "bad control" end
        local value = tonumber(args.value)
        if value == nil then return false, "bad value" end
        local car = find_id(FRAME_CLASSES, args.id)
        if not car then return false, "frame not found" end
        local part_name = VALVE_PARTS[args.control]
        if part_name then
            if not util.child(car, part_name) then return false, "this loco has no " .. VALVE_LABELS[args.control] .. " valve" end
            if value < 0 then value = 0 end
            if value > 1 then value = 1 end
        end
        local used = nil
        local last_err = nil
        local function attempt(label, fn)
            local ok, err = pcall(fn)
            if not ok then
                last_err = err
                return false
            end
            used = label
            local got = read_control(car, args.control)
            if got == nil or near(got, value) then return true end
            return false
        end
        for _, method in ipairs(methods) do
            if attempt(method, function() car[method](car, value) end) then
                local got = read_control(car, args.control)
                if got == nil then return true, "called " .. method .. ", no readback" end
                return true, "called " .. method .. ", value " .. tostring(got)
            end
        end
        if args.control == "whistle" then
            local player = first_of(PLAYER_CLASSES)
            if player and attempt("ServerSetFramecarWhistle", function()
                player:ServerSetFramecarWhistle(car, value)
            end) then
                local got = read_control(car, args.control)
                if got == nil then return true, "called ServerSetFramecarWhistle, no readback" end
                return true, "called ServerSetFramecarWhistle, value " .. tostring(got)
            end
        end
        if used then
            local got = read_control(car, args.control)
            return false, "called " .. used .. ", value stayed " .. tostring(got)
        end
        return false, tostring(last_err or "no setter")
    end

    -- XZX-60: teleport onto the ground. Before, the map sent the click's X/Y with the FIRST player's current Z and
    -- the game added teleport_z_offset (500 cm = 16 ft), so a click on ground more than ~16 ft above that player put
    -- the conductor inside or under the terrain. Now the mod finds the ground at the target itself:
    --   1. a downward line trace (KismetSystemLibrary:LineTraceSingle, Visibility, from 50000 cm down; the same
    --      call the old RROx "Read Height" used), tried before the move and again on later ticks after it;
    --   2. the track, industry, facility, turntable, car and player positions around the target (mod side);
    --   3. args.ground_z, the map's own estimate from world_tracks.json and world.json (optional).
    -- The conductor is put teleport_z_offset above the ground found, never below (known ground + margin). If the
    -- trace finds nothing before the move (terrain far away may have no collision loaded yet), he is put
    -- teleport_drop_margin above the highest known ground nearby so he falls onto it, and the follow-up checks
    -- lift him if he still ends up under the ground. The conductor moved is the local (host) player.
    -- Never K2_SetActorLocation. Config keys (defaults here, config.lua untouched): teleport_ground_check (true),
    -- teleport_drop_margin (1500 cm = 49 ft), teleport_followup_seconds (6).
    local TURNTABLE_CLASSES = { "Turntable", "ATurntable" }
    local FACILITY_CLASSES = { "WaterTower", "AWaterTower", "SandHouse", "ASandHouse" }
    local tp_follow = nil

    local function tp_num(key, default)
        local v = tonumber(config[key])
        if v == nil then return default end
        return v
    end

    local function ft(cm)
        return string.format("%.0f ft", cm / 30.48)
    end

    local function addr_of(obj)
        local ok, a = pcall(function() return obj:GetAddress() end)
        if ok and a ~= nil then return tostring(a) end
        return nil
    end

    local function call_true(obj, method)
        local ok, v = pcall(function() return obj[method](obj) end)
        return ok and v == true
    end

    -- The local (host) conductor: the character that is locally controlled, else the one whose PlayerController is
    -- the local controller, else the character the local controller possesses. Falls back to the first character.
    local function local_conductor()
        local list = util.find_first(PLAYER_CLASSES)
        if #list == 0 then return nil, "none" end
        if #list == 1 then return list[1], "only player" end
        for i = 1, #list do
            if call_true(list[i], "IsLocallyControlled") then return list[i], "locally controlled" end
        end
        for i = 1, #list do
            local pc = util.child(list[i], "PlayerController")
            if pc and call_true(pc, "IsLocalPlayerController") then return list[i], "local controller" end
        end
        local pcs = util.find_all("PlayerController")
        for _, pc in ipairs(pcs) do
            if call_true(pc, "IsLocalPlayerController") then
                local pawn = util.child(pc, "Pawn")
                local pa = pawn and addr_of(pawn) or nil
                if pa then
                    for i = 1, #list do
                        if addr_of(list[i]) == pa then return list[i], "local controller pawn" end
                    end
                end
            end
        end
        return list[1], "first player"
    end

    local ksl_cache = nil
    local function kismet_system()
        if ksl_cache ~= nil then return ksl_cache or nil end
        local obj = nil
        if type(StaticFindObject) == "function" then
            local ok, o = pcall(StaticFindObject, "/Script/Engine.Default__KismetSystemLibrary")
            if ok and util.is_real(o) then obj = o end
        end
        ksl_cache = obj or false
        return obj
    end

    local function comp(v, key)
        if v == nil then return nil end
        local ok, n = pcall(function() return v[key] end)
        if ok and type(n) == "number" then return n end
        local ok2, g = pcall(function() return v:get() end)
        if ok2 and g ~= nil then
            local ok3, n2 = pcall(function() return g[key] end)
            if ok3 and type(n2) == "number" then return n2 end
        end
        return nil
    end

    -- One downward trace. Returns hit z, or nil plus why.
    local function trace_once(world_ctx, x, y, z_top, z_bottom, channel, complex, ignore)
        local ksl = kismet_system()
        if not ksl then return nil, "no KismetSystemLibrary" end
        local hit = {}
        local colour = { R = 0.0, G = 0.0, B = 0.0, A = 0.0 }
        local ok, was_hit, ret_hit = pcall(function()
            return ksl:LineTraceSingle(world_ctx, location_table(x, y, z_top), location_table(x, y, z_bottom),
                channel, complex, ignore, 0, hit, true, colour, colour, 0.0)
        end)
        if not ok then return nil, "trace error: " .. tostring(was_hit) end
        if was_hit ~= true then return nil, "no hit" end
        local z = nil
        local ok_ip, ip = pcall(function() return hit.ImpactPoint end)
        if ok_ip then z = comp(ip, "Z") end
        if z == nil then
            local ok_l, loc = pcall(function() return hit.Location end)
            if ok_l then z = comp(loc, "Z") end
        end
        -- some UE4SS builds may hand the out struct back as a return value instead
        if z == nil and type(ret_hit) ~= "boolean" and ret_hit ~= nil then
            local ok_r, ip2 = pcall(function() return ret_hit.ImpactPoint end)
            if ok_r then z = comp(ip2, "Z") end
        end
        if z == nil then return nil, "hit without a readable point" end
        return z, nil
    end

    -- Ground trace at x/y: Visibility first, then Camera; simple then complex collision.
    local function ground_trace(world_ctx, player, x, y, floor_z)
        if not world_ctx then return nil, "no world" end
        local top = 50000.0
        local bottom = math.min(-20000.0, (floor_z or 0) - 20000.0)
        local ignore = {}
        if player then ignore[1] = player end
        local why = nil
        for _, complex in ipairs({ false, true }) do
            for _, channel in ipairs({ 0, 1 }) do
                local z, w = trace_once(world_ctx, x, y, top, bottom, channel, complex, ignore)
                if z ~= nil then return z, nil end
                why = w
                if w and w:find("trace error", 1, true) and channel == 0 and not complex then
                    -- the call itself failed: retrying other channels will not help
                    return nil, why
                end
            end
        end
        return nil, why
    end

    local function tp_vec3(obj, prop)
        local x, y, z = util.prop_xyz(obj, prop)
        if x == nil then return nil end
        return { x = x, y = y or 0, z = z or 0 }
    end

    local function spline_point(a, b, ta, tb, u)
        if not ta or not tb then
            return a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, a.z + (b.z - a.z) * u
        end
        local o = 1 - u
        local function h(p0, m0, p1, m1)
            return o * o * o * p0 + 3 * o * o * u * (p0 + m0 / 3) + 3 * o * u * u * (p1 - m1 / 3) + u * u * u * p1
        end
        return h(a.x, ta.x, b.x, tb.x), h(a.y, ta.y, b.y, tb.y), h(a.z, ta.z, b.z, tb.z)
    end

    -- Known ground near x/y from the world's own objects.
    -- Returns { near_z, near_d, near_kind, local_max, local_n, wide_max, wide_n }.
    local NEAR_CM = 3000     -- 98 ft: known points this close count as the ground at the target
    local LOCAL_CM = 15000   -- 492 ft: highest known ground around the target
    local WIDE_CM = 60000    -- 1969 ft
    local function known_ground(x, y, player)
        local g = { local_n = 0, wide_n = 0 }
        local function add(px, py, pz, kind)
            if px == nil or py == nil or pz == nil then return end
            local d = math.sqrt((px - x) ^ 2 + (py - y) ^ 2)
            if not g.near_d or d < g.near_d then g.near_d, g.near_z, g.near_kind = d, pz, kind end
            if d <= LOCAL_CM then
                g.local_n = g.local_n + 1
                if not g.local_max or pz > g.local_max then g.local_max = pz end
            end
            if d <= WIDE_CM then
                g.wide_n = g.wide_n + 1
                if not g.wide_max or pz > g.wide_max then g.wide_max = pz end
            end
        end
        local tracks = util.find_first(TRACK_CLASSES)
        for i = 1, math.min(#tracks, config.max_tracks or 4000) do
            local t = tracks[i]
            local a, b = tp_vec3(t, "StartLocation"), tp_vec3(t, "endlocation")
            if a and b then
                local ta, tb = tp_vec3(t, "StartTangent"), tp_vec3(t, "EndTangent")
                local n = math.max(2, math.min(40, math.ceil(math.sqrt((b.x - a.x) ^ 2 + (b.y - a.y) ^ 2) / 500) + 1))
                for s = 0, n do
                    local px, py, pz = spline_point(a, b, ta, tb, s / n)
                    add(px, py, pz, "track")
                end
            else
                local px, py, pz = util.actor_pos(t)
                add(px, py, pz, "track")
            end
        end
        local groups = {
            { INDUSTRY_CLASSES, "industry" }, { FACILITY_CLASSES, "facility" }, { TURNTABLE_CLASSES, "turntable" },
            { FRAME_CLASSES, "car" }, { PLAYER_CLASSES, "player" },
        }
        for _, grp in ipairs(groups) do
            local list = util.find_first(grp[1])
            for i = 1, math.min(#list, config.max_actors or 2000) do
                if not (player and addr_of(list[i]) == addr_of(player)) then
                    local px, py, pz = util.actor_pos(list[i])
                    add(px, py, pz, grp[2])
                end
            end
        end
        return g
    end

    local function move_player(player, x, y, z)
        local vec = location_table(x, y, z)
        local ok, err = pcall(function() player:ServerSetNewPlayerLocation(player, vec) end)
        if not ok then
            ok, err = pcall(function() player:ServerSetNewPlayerLocation(vec) end)
        end
        if not ok and type(FVector) == "function" then
            local ok_vec, built = pcall(FVector, x, y, z)
            if ok_vec and built ~= nil then
                ok, err = pcall(function() player:ServerSetNewPlayerLocation(player, built) end)
                if not ok then
                    ok, err = pcall(function() player:ServerSetNewPlayerLocation(built) end)
                end
            end
        end
        return ok, err
    end

    local function do_teleport(args)
        local x, y, z
        local target_z = nil
        if args.to ~= nil then
            local names = nil
            if args.to == "frame" then names = FRAME_CLASSES
            elseif args.to == "industry" then names = INDUSTRY_CLASSES
            else return false, "bad teleport target" end
            local obj = find_id(names, args.id)
            if not obj then return false, "target not found" end
            x, y, z = util.actor_pos(obj)
            if x == nil then return false, "target has no location" end
            target_z = z
        else
            x = tonumber(args.x)
            y = tonumber(args.y)
            z = tonumber(args.z)
            if x == nil or y == nil or z == nil then return false, "bad coordinates" end
        end
        local offset = config.teleport_z_offset or 500
        local player, who = local_conductor()
        if not player then return false, "no conductor" end
        tp_follow = nil

        if config.teleport_ground_check == false then
            local ok, err = move_player(player, x, y, z + offset)
            if not ok then return false, tostring(err) end
            return true, string.format("teleport called, z offset %.0f", offset)
        end

        local margin = tp_num("teleport_drop_margin", 1500)
        local ok_g, g = pcall(known_ground, x, y, player)
        if not ok_g or type(g) ~= "table" then g = { local_n = 0, wide_n = 0 } end
        local map_z = tonumber(args.ground_z)
        local px, py, pz = util.actor_pos(player)

        -- best estimate of the ground at the target, from what is known
        local est, est_src, confident = nil, nil, false
        if target_z ~= nil then
            est, est_src, confident = target_z, "target", true
        end
        if g.near_z and g.near_d <= NEAR_CM then
            if est == nil or g.near_z > est then est, est_src = g.near_z, "nearest " .. tostring(g.near_kind) end
            confident = true
        end
        if map_z ~= nil and (est == nil or map_z > est) then
            est, est_src = map_z, "map estimate"
            confident = true
        end
        if est == nil and g.near_z then est, est_src = g.near_z, "nearest " .. tostring(g.near_kind) end
        if est == nil and pz ~= nil then est, est_src = pz, "conductor height" end
        if est == nil then est, est_src = z, "sent height" end

        local world_ctx = nil
        do
            local gm = game_mode()
            if gm then
                local okw, w = pcall(function() return gm:GetWorld() end)
                if okw and w ~= nil then world_ctx = w end
            end
            if not world_ctx then world_ctx = player end
        end
        local floor_z = math.min(est, pz or est)
        local hit, why = ground_trace(world_ctx, player, x, y, floor_z)

        local ground, src, drop = nil, nil, false
        if hit ~= nil then
            ground, src = hit, "ground trace"
            -- a trace that lands far below everything known is suspect (hit something under the terrain)
            if confident and hit < est - 3000 then ground, src = est, est_src .. " (trace " .. ft(est - hit) .. " lower)" end
        elseif confident then
            ground, src = est, est_src
        else
            -- nothing reliable at the target: start above the highest known ground around it and fall
            local top = est
            if g.local_max and g.local_max > top then top = g.local_max end
            if not g.local_max and g.wide_max and g.wide_max > top then top = g.wide_max end
            if map_z and map_z > top then top = map_z end
            ground, src, drop = top, "highest known ground nearby", true
        end
        -- never below the known ground at the target
        if confident and ground < est then ground, src = est, est_src end

        local place = ground + (drop and math.max(offset, margin) or offset)
        local ok, err = move_player(player, x, y, place)
        if not ok then return false, tostring(err) end

        tp_follow = {
            player = player, x = x, y = y, place = place, ground = ground, hit = hit ~= nil,
            offset = offset, margin = margin, floor_z = floor_z, world = world_ctx,
            ticks = 0, checks = 0, fixes = 0,
            until_ticks = math.max(10, math.floor(tp_num("teleport_followup_seconds", 6) * 10)),
        }
        local msg = string.format("teleport called, %s above %s (%s)", ft(place - ground), ft(ground), src)
        if drop then msg = msg .. ", dropping onto the ground" end
        if hit == nil and why then msg = msg .. "; trace: " .. tostring(why) end
        if who ~= "only player" then msg = msg .. "; " .. who end
        return true, msg
    end

    -- Follow-up after a teleport, every ~0.5 s for teleport_followup_seconds: trace again (collision at the target
    -- may load once the conductor is there) and lift him if he is under the ground found.
    local function teleport_followup()
        local f = tp_follow
        if not f then return false end
        f.ticks = f.ticks + 1
        if f.ticks > f.until_ticks then tp_follow = nil; return false end
        if f.ticks % 5 ~= 0 then return false end
        if not util.is_real(f.player) then tp_follow = nil; return false end
        local px, py, pz = util.actor_pos(f.player)
        if px == nil then return false end
        if (px - f.x) ^ 2 + (py - f.y) ^ 2 > 3000 ^ 2 then tp_follow = nil; return false end   -- walked away
        f.checks = f.checks + 1
        local hit = ground_trace(f.world, f.player, f.x, f.y, f.floor_z)
        local ground = f.ground
        if hit ~= nil then
            ground = hit
            f.hit = true
        elseif not f.hit then
            ground = f.ground
        end
        -- under the ground: lift to just above it
        if pz < ground - 20 then
            if f.fixes >= 3 then tp_follow = nil; return false end
            f.fixes = f.fixes + 1
            local place = ground + f.offset
            local ok = move_player(f.player, f.x, f.y, place)
            util.log(string.format("teleport follow-up: conductor %s under the ground (%s), lifted to %s above it%s",
                ft(ground - pz), ft(ground), ft(f.offset), ok and "" or " (move failed)"))
            f.place = place
            return true
        end
        -- placed high without a trace, and a trace now finds ground well below him: fine, he falls onto it
        return false
    end

    -- rename_frame: host only (run() checks is_host first). Sets the frame's in-game name and/or number
    -- through AFramecar:SetName / SetNumber, the setters on the class the world actually spawns (the
    -- legacy AFrame class with ServerSetName has no live instances). FrameName / FrameNumber are what
    -- the save writes back as customFrameName / CustomFrameNumber.
    local RENAME_MAX = 40

    -- Returns cleaned text, or nil when the arg was not given, or nil plus an error.
    local function clean_label(v)
        if v == nil then return nil end
        if type(v) ~= "string" and type(v) ~= "number" then return nil, "is not text" end
        local s = (tostring(v):gsub("%c", ""))
        s = s:match("^%s*(.-)%s*$") or ""
        local n = #s
        if utf8 and utf8.len then n = utf8.len(s) end
        if n == nil then return nil, "is not valid UTF-8" end
        if n > RENAME_MAX then return nil, "is too long (max " .. RENAME_MAX .. ")" end
        return s
    end

    local function do_rename(args)
        local name, err_name = clean_label(args.name)
        if err_name then return false, "name " .. err_name end
        local number, err_number = clean_label(args.number)
        if err_number then return false, "number " .. err_number end
        if name == nil and number == nil then return false, "nothing to rename" end
        if type(FText) ~= "function" then return false, "FText unavailable in this UE4SS" end
        local car = find_id(FRAME_CLASSES, args.id)
        if not car then return false, "frame not found" end
        local done = {}
        local function apply(label, field, setter, value)
            local before = util.read_text(car, field)
            local ok_text, text = pcall(FText, value)
            if not ok_text or text == nil then return false, label .. ": FText failed " .. tostring(text) end
            local ok, err = pcall(function() car[setter](car, text) end)
            if not ok then return false, label .. ": " .. setter .. " failed " .. tostring(err) end
            local after = util.read_text(car, field)
            if after ~= value then
                return false, label .. ": called " .. setter .. ", " .. field .. " stayed '" .. tostring(after) .. "'"
            end
            done[#done + 1] = label .. " '" .. tostring(before) .. "' -> '" .. value .. "'"
            return true
        end
        if name ~= nil then
            local ok, msg = apply("name", "FrameName", "SetName", name)
            if not ok then return false, msg end
        end
        if number ~= nil then
            local ok, msg = apply("number", "FrameNumber", "SetNumber", number)
            if not ok then
                if #done > 0 then msg = table.concat(done, "; ") .. "; " .. msg end
                return false, msg
            end
        end
        return true, "renamed " .. table.concat(done, "; ")
    end

    -- set_car_brake: host only (run() checks is_host first). Sets one car's brake (value 0..1) through the
    -- same AFramecar:SetBrakeValue the loco brake slider uses (ControlsSetBrakeValue as the fallback), a
    -- property the host replicates to clients (MyBrake.BrakeValue has OnRep_UpdateState). It does not use
    -- the 2023 raycast RPCs, ServerToggleTrainBrake or AutoSaveGame. scope "train" applies the value to
    -- every car on the coupled chain (one call per car, no train-wide setter). The ack reports the readback
    -- and how many OTHER coupled cars changed on their own, which tells per-car from per-train behaviour.
    local BRAKE_SETTERS = { "SetBrakeValue", "ControlsSetBrakeValue" }
    local CHAIN_MAX = 120

    -- The car plus every car reachable through CoupledCarFront / CoupledCarRear, nearest first, capped.
    local function coupled_chain(car)
        local list = { car }
        local seen = {}
        local own = util.id_of(car)
        if own then seen[own] = true end
        local frontier = { car }
        local guard = 0
        while #frontier > 0 and #list < CHAIN_MAX and guard < CHAIN_MAX * 2 do
            guard = guard + 1
            local cur = table.remove(frontier, 1)
            for _, prop in ipairs({ "CoupledCarFront", "CoupledCarRear" }) do
                local other = util.child(cur, prop)
                local oid = other and util.id_of(other)
                if oid and not seen[oid] and #list < CHAIN_MAX then
                    seen[oid] = true
                    list[#list + 1] = other
                    frontier[#frontier + 1] = other
                end
            end
        end
        return list
    end

    local function set_one_brake(car, value)
        local last_err = nil
        local used = nil
        for _, method in ipairs(BRAKE_SETTERS) do
            local ok, err = pcall(function() car[method](car, value) end)
            if ok then
                used = method
                local got = read_control(car, "brake")
                if got == nil or near(got, value) then return true, method, got end
            elseif last_err == nil then
                last_err = method .. ": " .. tostring(err)
            end
        end
        if used then return false, used, read_control(car, "brake") end
        return false, nil, nil, tostring(last_err or "no setter")
    end

    local function fmt(v)
        if type(v) ~= "number" then return "?" end
        return string.format("%.2f", v)
    end

    local function do_car_brake(args)
        local value = tonumber(args.value)
        if value == nil or value ~= value then return false, "bad value" end
        if value < 0 then value = 0 elseif value > 1 then value = 1 end
        local car = find_id(FRAME_CLASSES, args.id)
        if not car then return false, "frame not found" end
        local train = tostring(args.scope or "car") == "train"
        local chain = coupled_chain(car)
        local before = {}
        for i = 1, #chain do before[i] = read_control(chain[i], "brake") end
        local targets = train and chain or { car }
        local done, failed = 0, 0
        local first_msg = nil
        local method_used = nil
        for i = 1, #targets do
            local ok, method, got, err = set_one_brake(targets[i], value)
            if ok then
                done = done + 1
                method_used = method_used or method
            else
                failed = failed + 1
                if not first_msg then
                    if method then
                        first_msg = "called " .. method .. ", brake stayed " .. fmt(got)
                    else
                        first_msg = tostring(err or "no setter")
                    end
                end
            end
        end
        if failed > 0 then
            if train then
                return false, string.format("train brake %s: %d of %d cars set, %s", fmt(value), done, #targets, first_msg or "failed")
            end
            return false, first_msg or "failed"
        end
        local got = read_control(car, "brake")
        if train then
            return true, string.format("train brake %s: %d car%s set via %s", fmt(value), done, done == 1 and "" or "s", tostring(method_used))
        end
        local followed, others = 0, 0
        for i = 2, #chain do
            others = others + 1
            local after = read_control(chain[i], "brake")
            if type(after) == "number" and type(before[i]) == "number" and math.abs(after - before[i]) > 0.05 then
                followed = followed + 1
            end
        end
        local note = ""
        if others > 0 then
            note = string.format("; %d of %d coupled cars also changed", followed, others)
        end
        local read = got == nil and "no readback" or ("readback " .. fmt(got))
        return true, string.format("car brake %s via %s, %s%s", fmt(value), tostring(method_used), read, note)
    end

    -- ---- rescue_car (XZX-24) ------------------------------------------------------------------
    -- Host only, and only when config.allow_rescue_car is true (default false). One rescue at a time.
    -- Every mode first opens both couplers with ASCharacter:ServerSetRaycastCoupler (the only raycast
    -- RPC allowed, for this feature only). Then:
    --   rerail_nearest: ServerSetSimcarRerailInProgress(car, true), ServerRerailFramecarToNewLocation to the
    --                   nearest free point on plain track, then ServerSetSimcarRerailInProgress(car, false).
    --   rerail_first:   the same, onto the middle of the plain track with the highest name suffix.
    --   respawn:        ServerUnregisterAndDestroyCar, then ARRGameModeBase:SpawnFrameCar with the car's type,
    --                   name, number, paint, smokestack, headlight, supplies and freight, brake on, onto the
    --                   nearest free track point; AddFrameCarToList only when the game state list is readable
    --                   and the new car is missing from it.
    -- Never K2_SetActorLocation, never AutoSaveGame. Steps that need the game to settle run on later ticks;
    -- the command's single ack is written when the job ends, with every step in the message.
    local RESCUE_MODES = { rerail_nearest = true, rerail_first = true, respawn = true }
    local RAIL_TYPES = { [1] = true, [2] = true, [6] = true, [7] = true, Ballast = true, Bridge = true, Track = true, Tunnel = true }
    local OCCUPIED_CM = 900          -- another car's centre this close to a target point makes it "occupied"
    local RERAIL_OK_CM = 300         -- readback distance that counts as "on the target"
    local RERAIL_WAIT_TICKS = 3      -- first readback after ~300 ms
    local RERAIL_MAX_TICKS = 20      -- give up waiting for the position after ~2 s
    local RESPAWN_MAX_TICKS = 30
    local GS_CLASSES = { "arrGameStateBase", "ARRGameStateBase", "arrGameState", "ARRGameState" }
    local DEFER = {}
    local job = nil

    local atan2 = math.atan2 or math.atan

    local function vec3(obj, prop)
        local x, y, z = util.prop_xyz(obj, prop)
        if x == nil then return nil end
        return { x = x, y = y or 0, z = z or 0 }
    end

    local function make_text(s)
        if type(FText) == "function" then
            local ok, t = pcall(FText, s)
            if ok and t ~= nil then return t end
        end
        return s
    end

    local function obj_name(obj)
        local ok, s = pcall(function() return obj:GetFName():ToString() end)
        if ok and s ~= nil then return tostring(s) end
        local full = util.safe_name(obj)
        return full:match("([^%.:]+)$") or full
    end

    local function name_suffix(obj)
        local n = obj_name(obj)
        return tonumber(n:match("_(%d+)$") or n:match("(%d+)$")) or -1, n
    end

    local function rail_track(obj)
        local raw_switch = util.read(obj, "bIsSwitch")
        if raw_switch == true or raw_switch == 1 then return nil end
        local t = util.read_enum(obj, "splineTrackType")
        if t ~= nil and not RAIL_TYPES[t] then return nil end
        local cls = util.class_name(obj):lower()
        if cls:find("switch", 1, true) or cls:find("turntable", 1, true) or cls:find("bumper", 1, true)
            or cls:find("coaling", 1, true) or cls:find("cross", 1, true) then return nil end
        local a = vec3(obj, "StartLocation")
        local b = vec3(obj, "endlocation")
        if not a or not b then return nil end
        local chord = math.sqrt((b.x - a.x) ^ 2 + (b.y - a.y) ^ 2)
        if chord < 100 then return nil end
        local ta = vec3(obj, "StartTangent")
        local tb = vec3(obj, "EndTangent")
        if ta and tb then
            local tl = math.sqrt(ta.x ^ 2 + ta.y ^ 2) + math.sqrt(tb.x ^ 2 + tb.y ^ 2)
            if tl > chord * 8 then ta, tb = nil, nil end
        else
            ta, tb = nil, nil
        end
        return { obj = obj, a = a, b = b, ta = ta, tb = tb, chord = chord }
    end

    -- Point and direction on a track: the same cubic (tangent / 3 handles) the map draws.
    local function track_at(t, u)
        local a, b = t.a, t.b
        if not t.ta then
            return a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, a.z + (b.z - a.z) * u, b.x - a.x, b.y - a.y
        end
        local c1x, c1y, c1z = a.x + t.ta.x / 3, a.y + t.ta.y / 3, a.z + t.ta.z / 3
        local c2x, c2y, c2z = b.x - t.tb.x / 3, b.y - t.tb.y / 3, b.z - t.tb.z / 3
        local o = 1 - u
        local x = o * o * o * a.x + 3 * o * o * u * c1x + 3 * o * u * u * c2x + u * u * u * b.x
        local y = o * o * o * a.y + 3 * o * o * u * c1y + 3 * o * u * u * c2y + u * u * u * b.y
        local z = o * o * o * a.z + 3 * o * o * u * c1z + 3 * o * u * u * c2z + u * u * u * b.z
        local dx = 3 * o * o * (c1x - a.x) + 6 * o * u * (c2x - c1x) + 3 * u * u * (b.x - c2x)
        local dy = 3 * o * o * (c1y - a.y) + 6 * o * u * (c2y - c1y) + 3 * u * u * (b.y - c2y)
        return x, y, z, dx, dy
    end

    local function norm_deg(d)
        d = d % 360
        if d > 180 then d = d - 360 end
        return d
    end

    -- Track yaw, flipped by 180 when that is closer to the car's own heading.
    local function pick_yaw(dx, dy, car_yaw)
        local yaw = math.deg(atan2(dy, dx))
        if type(car_yaw) == "number" and math.abs(norm_deg(car_yaw - yaw)) > 90 then yaw = yaw + 180 end
        return norm_deg(yaw)
    end

    local function others_positions(car)
        local own = util.id_of(car)
        local out = {}
        local list = util.find_first(FRAME_CLASSES)
        for i = 1, math.min(#list, config.max_actors or 2000) do
            if util.id_of(list[i]) ~= own then
                local x, y = util.actor_pos(list[i])
                if x ~= nil then out[#out + 1] = { x, y } end
            end
        end
        return out
    end

    local function occupied(x, y, others)
        for i = 1, #others do
            if math.abs(others[i][1] - x) < OCCUPIED_CM and math.abs(others[i][2] - y) < OCCUPIED_CM
                and (others[i][1] - x) ^ 2 + (others[i][2] - y) ^ 2 < OCCUPIED_CM * OCCUPIED_CM then
                return true
            end
        end
        return false
    end

    -- Returns { x, y, z, yaw, track, dist } or nil, why.
    local function find_target(mode, car)
        local cx, cy = util.actor_pos(car)
        if cx == nil then return nil, "car has no location" end
        local car_yaw = util.actor_yaw(car)
        local tracks = util.find_first(TRACK_CLASSES)
        local rails = {}
        for i = 1, math.min(#tracks, config.max_tracks or 4000) do
            local ok, r = pcall(rail_track, tracks[i])
            if ok and r then rails[#rails + 1] = r end
        end
        if #rails == 0 then return nil, "no plain track found" end
        local others = others_positions(car)
        local cands = {}
        if mode == "rerail_first" then
            for i = 1, #rails do
                rails[i].suffix, rails[i].name = name_suffix(rails[i].obj)
                cands[#cands + 1] = { r = rails[i], u = 0.5, key = -rails[i].suffix }
            end
        else
            for i = 1, #rails do
                local r = rails[i]
                local mx, my = (r.a.x + r.b.x) / 2, (r.a.y + r.b.y) / 2
                local reach = math.sqrt((mx - cx) ^ 2 + (my - cy) ^ 2) - r.chord
                local best_u, best_d = nil, nil
                if reach < 2000000 then
                    for s = 2, 18 do
                        local u = s / 20
                        local x, y = track_at(r, u)
                        local d = (x - cx) ^ 2 + (y - cy) ^ 2
                        if not best_d or d < best_d then best_u, best_d = u, d end
                    end
                end
                if best_u then cands[#cands + 1] = { r = r, u = best_u, key = best_d } end
            end
        end
        table.sort(cands, function(p, q) return p.key < q.key end)
        local tried = 0
        for i = 1, #cands do
            local c = cands[i]
            for _, du in ipairs({ 0, 0.15, -0.15, 0.3, -0.3 }) do
                local u = c.u + du
                if u >= 0.1 and u <= 0.9 then
                    tried = tried + 1
                    local x, y, z, dx, dy = track_at(c.r, u)
                    if not occupied(x, y, others) then
                        return {
                            x = x, y = y, z = z,
                            yaw = pick_yaw(dx, dy, car_yaw),
                            track = c.r.name or obj_name(c.r.obj),
                            dist = math.sqrt((x - cx) ^ 2 + (y - cy) ^ 2),
                        }
                    end
                end
            end
            if tried > 400 then break end
        end
        return nil, "every candidate track point is occupied"
    end

    local function rot_table(yaw)
        return { Pitch = 0.0, Yaw = yaw + 0.0, Roll = 0.0 }
    end

    -- Opens one coupler. State comes from config.rescue_uncouple_state (shared by uncouple_car and
    -- rescue_car; default false = open; flip it if the first live test shows the opposite). Never
    -- called twice on one end. ServerSetRaycastCoupler is authorized for these two commands only.
    local function uncouple_end(player, car, front)
        local prop = front and "CoupledCarFront" or "CoupledCarRear"
        local label = front and "front" or "rear"
        local state = config.rescue_uncouple_state == true
        if not util.child(car, prop) then
            return true, label .. " already uncoupled"
        end
        local ok, err = pcall(function() player:ServerSetRaycastCoupler(car, front, state) end)
        if not ok then
            return false, label .. " coupler: " .. tostring(err)
        end
        if util.child(car, prop) then
            return true, label .. " coupler set " .. tostring(state) .. ", link still reported"
        end
        return true, label .. " uncoupled"
    end

    -- Opens both couplers (rescue). Same messages as before: only ends that had a link are listed.
    local function uncouple(player, car)
        local notes = {}
        for _, front in ipairs({ true, false }) do
            local prop = front and "CoupledCarFront" or "CoupledCarRear"
            if util.child(car, prop) then
                local ok, msg = uncouple_end(player, car, front)
                if not ok then return false, msg end
                notes[#notes + 1] = msg
            end
        end
        if #notes == 0 then notes[1] = "already uncoupled" end
        return true, table.concat(notes, ", ")
    end

    -- Standalone uncouple button (host only). Not gated on allow_rescue_car.
    local function do_uncouple(args)
        if config.allow_uncouple == false then
            return false, "uncouple is off: set allow_uncouple = true in RRWorld\\Scripts\\config.lua and restart the game"
        end
        local which = args and args["end"]
        if which ~= "front" and which ~= "rear" then
            return false, "bad end (use front or rear)"
        end
        local car = find_id(FRAME_CLASSES, args and args.id)
        if not car then return false, "frame not found" end
        local player = first_of(PLAYER_CLASSES)
        if not player then return false, "no conductor" end
        return uncouple_end(player, car, which == "front")
    end

    local function dist2d(car, t)
        local x, y = util.actor_pos(car)
        if x == nil then return nil end
        return math.sqrt((x - t.x) ^ 2 + (y - t.y) ^ 2)
    end

    local function snapshot_for_spawn(car)
        local s = {}
        s.type = util.read_text(car, "FrameType")
        s.name = util.read_text(car, "FrameName")
        s.number = util.read_text(car, "FrameNumber")
        s.smoke = math.floor(util.read_number(car, "SmokeStackType") or 0)
        s.head = math.floor(util.read_number(car, "HeadLightType") or 0)
        s.paint = math.floor(util.read_number(car, "PaintType") or 0)
        local boiler = util.child(car, "MyBoiler")
        s.fuel = boiler and util.read_number(boiler, "CurrentFuel") or 0
        s.fire = boiler and util.read_number(boiler, "CurrentFireTemperature") or 0
        s.wtemp = boiler and util.read_number(boiler, "CurrentWaterTemperature") or 0
        s.water = boiler and util.read_number(boiler, "CurrentWaterAmount") or 0
        s.pressure = boiler and util.read_number(boiler, "CurrentBoilerPressure") or 0
        local tender = util.child(car, "MyTender")
        s.tfuel = tender and util.read_number(tender, "CurrentFuelAmount") or 0
        s.twater = tender and util.read_number(tender, "CurrentWaterAmount") or 0
        local comp = util.child(car, "Mycompressor")
        s.air = comp and util.read_number(comp, "CurrentAirPressure") or 0
        local freight = util.child(car, "FreightChild")
        local ft = freight and util.read_enum(freight, "CurrentTypeOfFreight") or 0
        s.ftype = type(ft) == "number" and math.floor(ft) or 0
        s.famount = math.floor(freight and util.read_number(freight, "CurrentFreight") or 0)
        s.reg = 0.0
        s.brake = 1.0
        s.rev = read_control(car, "reverser") or 0
        s.gen = read_control(car, "generator") or 0
        s.compv = read_control(car, "handvalve") or 0
        local sander = util.child(car, "Mysander")
        s.sand = sander and util.read_number(sander, "SandAmount") or 0
        return s
    end

    local function frame_ids()
        local ids = {}
        local list = util.find_first(FRAME_CLASSES)
        for i = 1, #list do
            local id = util.id_of(list[i])
            if id then ids[id] = true end
        end
        return ids
    end

    -- true / false when the game state's FrameCarArray could be read, nil when it could not.
    local function in_car_list(car)
        local gs = first_of(GS_CLASSES)
        if not gs then return nil, nil end
        local arr = util.read(gs, "FrameCarArray")
        if arr == nil then return nil, gs end
        local ok, n = pcall(function() return arr:GetArrayNum() end)
        if not ok or type(n) ~= "number" then return nil, gs end
        local want = util.id_of(car)
        for i = 1, n do
            local ok2, item = pcall(function() return arr[i] end)
            if ok2 and item ~= nil and util.id_of(item) == want then return true, gs end
        end
        return false, gs
    end

    local function finish(success, steps, msg)
        if msg then steps[#steps + 1] = msg end
        return { done = true, ok = success, msg = table.concat(steps, "; ") }
    end

    local function start_rerail(player, car, mode, target, steps)
        local label = util.id_of(car)
        local in_progress = false
        local ok, err = pcall(function() player:ServerSetSimcarRerailInProgress(car, true) end)
        if not ok then return finish(false, steps, "ServerSetSimcarRerailInProgress true: " .. tostring(err)) end
        in_progress = true
        local loc = location_table(target.x, target.y, target.z)
        local rot = rot_table(target.yaw)
        ok, err = pcall(function() player:ServerRerailFramecarToNewLocation(car, loc, rot) end)
        if not ok then
            pcall(function() player:ServerSetSimcarRerailInProgress(car, false) end)
            return finish(false, steps, "ServerRerailFramecarToNewLocation: " .. tostring(err) .. " (rerail flag cleared)")
        end
        steps[#steps + 1] = string.format("rerail called to %s at %.0f,%.0f,%.0f yaw %.0f (%.0f m away)",
            tostring(target.track), target.x, target.y, target.z, target.yaw, (target.dist or 0) / 100)
        local waited = 0
        local function settle()
            waited = waited + RERAIL_WAIT_TICKS
            local d = util.is_real(car) and dist2d(car, target) or nil
            if (d == nil or d > RERAIL_OK_CM) and waited < RERAIL_MAX_TICKS then
                return { wait = RERAIL_WAIT_TICKS, next = settle }
            end
            local ok2, err2 = pcall(function() player:ServerSetSimcarRerailInProgress(car, false) end)
            in_progress = false
            local flag = ok2 and "rerail flag cleared" or ("ServerSetSimcarRerailInProgress false: " .. tostring(err2))
            if d == nil then return finish(false, steps, "car " .. tostring(label) .. " has no position after rerail; " .. flag) end
            if d > RERAIL_OK_CM then
                return finish(false, steps, string.format("car is still %.1f m from the target; %s", d / 100, flag))
            end
            return finish(ok2, steps, string.format("readback %.1f m from target; %s", d / 100, flag))
        end
        return { wait = RERAIL_WAIT_TICKS, next = settle, cleanup = function()
            if in_progress then pcall(function() player:ServerSetSimcarRerailInProgress(car, false) end) end
        end }
    end

    local function start_respawn(gm, player, car, target, steps)
        local s = snapshot_for_spawn(car)
        if s.type == "" then return finish(false, steps, "car has no FrameType; nothing deleted") end
        local has_spawn = pcall(function() local f = gm.SpawnFrameCar; if f == nil then error("missing") end end)
        local has_destroy = pcall(function() local f = player.ServerUnregisterAndDestroyCar; if f == nil then error("missing") end end)
        if not has_spawn then return finish(false, steps, "SpawnFrameCar not found on the game mode; nothing deleted") end
        if not has_destroy then return finish(false, steps, "ServerUnregisterAndDestroyCar not found; nothing deleted") end
        local old_id = util.id_of(car)
        local before = frame_ids()
        ipc.ack(export.boot_id(), 0, "rescue_car_snapshot", true, string.format(
            "%s type=%s name=%s number=%s paint=%d smoke=%d head=%d freight=%d x%d fuel=%.1f water=%.1f tender=%.1f/%.1f sand=%.1f",
            tostring(old_id), s.type, s.name, s.number, s.paint, s.smoke, s.head, s.ftype, s.famount,
            s.fuel or 0, s.water or 0, s.tfuel or 0, s.twater or 0, s.sand or 0))
        local ok, err = pcall(function() player:ServerUnregisterAndDestroyCar(car) end)
        if not ok then return finish(false, steps, "ServerUnregisterAndDestroyCar: " .. tostring(err) .. "; car kept") end
        steps[#steps + 1] = "ServerUnregisterAndDestroyCar called on " .. tostring(old_id)
        local waited = 0
        local spawned_at = nil
        local function find_new()
            local list = util.find_first(FRAME_CLASSES)
            local best, best_d = nil, nil
            for i = 1, #list do
                local id = util.id_of(list[i])
                if id and not before[id] and util.read_text(list[i], "FrameType") == s.type then
                    local d = dist2d(list[i], target)
                    if d and d < 2000 and (not best_d or d < best_d) then best, best_d = list[i], d end
                end
            end
            return best, best_d
        end
        local function after_spawn()
            waited = waited + 1
            local newcar, d = find_new()
            if not newcar then
                if waited < RESPAWN_MAX_TICKS then return { wait = 2, next = after_spawn } end
                return finish(false, steps, "SpawnFrameCar returned but no new " .. s.type .. " appeared near the target. The old car is gone: load your backup save if it is missing")
            end
            local nid = util.id_of(newcar)
            steps[#steps + 1] = string.format("new car %s at %.1f m from target", tostring(nid), (d or 0) / 100)
            local listed, gs = in_car_list(newcar)
            if listed == false then
                local okl = pcall(function() gm:AddFrameCarToList(newcar) end)
                local again = in_car_list(newcar)
                if again ~= true and gs then pcall(function() gs:AddFrameCarToList(newcar) end); again = in_car_list(newcar) end
                steps[#steps + 1] = "AddFrameCarToList " .. ((again == true) and "done" or ("not confirmed" .. (okl and "" or " (call failed)")))
            elseif listed == true then
                steps[#steps + 1] = "already in FrameCarArray"
            else
                steps[#steps + 1] = "car list not readable, AddFrameCarToList skipped (avoids a duplicate)"
            end
            -- names and paint again through the setters, in case the spawn ignored them
            if s.name ~= "" and util.read_text(newcar, "FrameName") ~= s.name then pcall(function() newcar:SetName(make_text(s.name)) end) end
            if s.number ~= "" and util.read_text(newcar, "FrameNumber") ~= s.number then pcall(function() newcar:SetNumber(make_text(s.number)) end) end
            if (util.read_number(newcar, "PaintType") or s.paint) ~= s.paint then pcall(function() newcar:SetPaintType(s.paint) end) end
            local nm, nn = util.read_text(newcar, "FrameName"), util.read_text(newcar, "FrameNumber")
            steps[#steps + 1] = string.format("name '%s' number '%s' paint %s", nm, nn, tostring(util.read_number(newcar, "PaintType")))
            return finish(true, steps, "respawned as " .. tostring(nid) .. " (new id; brake on)")
        end
        local function do_spawn()
            local loc = location_table(target.x, target.y, target.z)
            local rot = rot_table(target.yaw)
            local okc, ret = pcall(function()
                return gm:SpawnFrameCar(s.type, loc, rot, make_text(s.number), make_text(s.name), s.smoke, s.head, s.paint,
                    s.fuel, s.fire, s.wtemp, s.water, s.pressure, false, false, true, true,
                    s.tfuel, s.twater, s.air, 0, 0, 0, 0, 0, s.ftype, s.famount,
                    s.reg, s.brake, s.rev, s.gen, s.compv, s.sand)
            end)
            if not okc then
                return finish(false, steps, "SpawnFrameCar failed: " .. tostring(ret) .. ". The old car is deleted: load your backup save")
            end
            spawned_at = waited
            steps[#steps + 1] = string.format("SpawnFrameCar %s at %.0f,%.0f,%.0f yaw %.0f", s.type, target.x, target.y, target.z, target.yaw)
            if util.is_real(ret) and util.read_text(ret, "FrameType") == s.type then
                local rid = util.id_of(ret)
                if rid then before[rid] = nil end
            end
            return { wait = 2, next = after_spawn }
        end
        local function wait_gone()
            waited = waited + 1
            if util.is_real(car) then
                local still = false
                local list = util.find_first(FRAME_CLASSES)
                for i = 1, #list do if util.id_of(list[i]) == old_id then still = true break end end
                if still then
                    if waited < 10 then return { wait = 2, next = wait_gone } end
                    return finish(false, steps, "old car still exists after destroy; nothing spawned")
                end
            end
            steps[#steps + 1] = "old car gone"
            return do_spawn()
        end
        return { wait = 2, next = wait_gone }
    end

    local function do_rescue(args, gm, id)
        if config.allow_rescue_car ~= true then
            return false, "rescue is off: set allow_rescue_car = true in RRWorld\\Scripts\\config.lua and restart the game"
        end
        if job then return false, "another rescue is still running" end
        local mode = tostring(args.mode or "rerail_nearest")
        if not RESCUE_MODES[mode] then return false, "bad rescue mode" end
        local car = find_id(FRAME_CLASSES, args.id)
        if not car then return false, "frame not found" end
        local player = first_of(PLAYER_CLASSES)
        if not player then return false, "no conductor" end
        local steps = { "mode " .. mode }
        if args.save_first == true then
            local oks, msgs = do_save(gm, { slot = config.save_slot or "RRLink1" })
            if not oks then return false, "save failed (" .. tostring(msgs) .. "); nothing changed" end
            steps[#steps + 1] = tostring(msgs)
        end
        local target, why = find_target(mode, car)
        if not target then return false, "mode " .. mode .. ": " .. tostring(why) .. "; nothing changed" end
        local oku, umsg = uncouple(player, car)
        if not oku then return false, "uncouple failed: " .. tostring(umsg) .. "; nothing moved" end
        steps[#steps + 1] = umsg
        local r
        if mode == "respawn" then
            r = start_respawn(gm, player, car, target, steps)
        else
            r = start_rerail(player, car, mode, target, steps)
        end
        if r.done then return r.ok, r.msg end
        job = { id = id, wait = r.wait, next = r.next, cleanup = r.cleanup, ticks = 0 }
        util.log("rescue_car id=" .. tostring(id) .. " started: " .. table.concat(steps, "; "))
        return true, DEFER
    end

    local function run_job()
        if not job then return false end
        job.ticks = job.ticks + 1
        job.wait = job.wait - 1
        if job.wait > 0 and job.ticks < 200 then return false end
        local ok, r = pcall(job.next)
        if not ok then r = { done = true, ok = false, msg = "rescue step error: " .. tostring(r) } end
        if job.ticks >= 200 and not r.done then r = { done = true, ok = false, msg = "rescue timed out" } end
        if r.done then
            if not r.ok and job.cleanup then pcall(job.cleanup) end
            local id = job.id
            job = nil
            if export.invalidate_frames then export.invalidate_frames() end
            ipc.ack(export.boot_id(), id, "rescue_car", r.ok and true or false, r.msg)
            util.log(string.format("cmd rescue_car id=%s ok=%s %s", tostring(id), tostring(r.ok and true or false), tostring(r.msg or "")))
            return true
        end
        job.wait = r.wait or 1
        job.next = r.next
        if r.cleanup then job.cleanup = r.cleanup end
        return false
    end

    -- XZX-47: fill_water (host only: run() checks is_host first). Anthony's one approved cheat (14 Dec 2026): set a
    -- loco's boiler water (ABoiler.CurrentWaterAmount) and its tender's water (ATender.CurrentWaterAmount) to their
    -- MaxWaterAmount. Refused while the car moves at 0.5 mph or more. Boiler: ABoiler:ChangeWater(max - now), read
    -- back: at max = it adds; at (max - now) = it sets, so ChangeWater(max); otherwise a raw property write. Tender:
    -- ATender:SetAmountWater(max), then the same ChangeWater test, then a raw write. Every step is read back.
    local FILL_MAX_MS = 0.2235      -- 0.5 mph in m/s
    local function wtol(v) return math.max(0.5, math.abs(v) * 1e-4) end
    local function fill_water_of(obj, tender)
        local before, max = util.read_number(obj, "CurrentWaterAmount"), util.read_number(obj, "MaxWaterAmount")
        if before == nil or not max or max <= 0 then return nil end
        local res = { before = before, max = max, after = before }
        local function at_max()
            local v = util.read_number(obj, "CurrentWaterAmount")
            res.after = v
            return v ~= nil and math.abs(v - max) <= wtol(max)
        end
        if max - before <= wtol(max) then res.how, res.ok = "already full", true return res end
        if tender then
            pcall(function() obj:SetAmountWater(max) end)
            if at_max() then res.how, res.ok = "SetAmountWater", true return res end
        end
        local cur = util.read_number(obj, "CurrentWaterAmount") or before
        local need = max - cur
        if pcall(function() obj:ChangeWater(need) end) then
            local v = util.read_number(obj, "CurrentWaterAmount")
            if v and math.abs(v - max) <= wtol(max) then res.after, res.how, res.ok = v, "ChangeWater adds", true return res end
            if v and math.abs(v - need) <= wtol(max) and math.abs(v - cur) > wtol(max) then
                pcall(function() obj:ChangeWater(max) end)
                if at_max() then res.how, res.ok = "ChangeWater sets", true return res end
            end
        end
        pcall(function() obj.CurrentWaterAmount = max end)
        if at_max() then res.how, res.ok = "raw write", true return res end
        -- nothing reached max: never leave it lower than it was
        local v = util.read_number(obj, "CurrentWaterAmount")
        if v and v < before then pcall(function() obj.CurrentWaterAmount = before end) at_max() end
        res.how, res.ok = "failed", false
        return res
    end
    local function water_tender_of(car)
        local t = util.child(car, "MyTender")
        if t and (util.read_number(t, "MaxWaterAmount") or 0) > 0 then return t end
        for _, p in ipairs({ "CoupledCarFront", "CoupledCarRear" }) do
            local o = util.child(car, p)
            if o and util.read_bool(o, "bIsTender") then
                local t2 = util.child(o, "MyTender")
                if t2 and (util.read_number(t2, "MaxWaterAmount") or 0) > 0 then return t2 end
            end
        end
        return nil
    end
    local function wfmt(v)
        if type(v) ~= "number" then return "?" end
        local s = string.format("%.0f", v)
        local out, n = "", #s
        for i = 1, n do
            out = out .. s:sub(i, i)
            local left = n - i
            if left > 0 and left % 3 == 0 and s:sub(1, i) ~= "-" then out = out .. "," end
        end
        return out
    end
    local function do_fill_water(args)
        if config.allow_fill_water == false then
            return false, "fill water is off: set allow_fill_water = true in RRWorld\\Scripts\\config.lua and restart the game"
        end
        local car = find_id(FRAME_CLASSES, args and args.id)
        if not car then return false, "not found" end
        local v = util.read_number(car, "VelocityMetersPerSecond")
        if v and math.abs(v) >= FILL_MAX_MS then
            return false, string.format("moving (%.1f mph): stop the loco first (under 0.5 mph)", math.abs(v) * 2.23694)
        end
        local boiler = util.child(car, "MyBoiler")
        if boiler and (util.read_number(boiler, "MaxWaterAmount") or 0) <= 0 then boiler = nil end
        local tender = water_tender_of(car)
        if not boiler and not tender then return false, "no boiler or tender water on this car" end
        local parts, all_ok = {}, true
        for _, it in ipairs({ { "boiler", boiler, false }, { "tender", tender, true } }) do
            if it[2] then
                local r = fill_water_of(it[2], it[3])
                if not r then
                    parts[#parts + 1] = it[1] .. " water unreadable"
                    all_ok = false
                else
                    parts[#parts + 1] = string.format("%s %s -> %s of %s (%s)", it[1], wfmt(r.before), wfmt(r.after), wfmt(r.max), r.how)
                    if not r.ok then all_ok = false end
                end
            end
        end
        local msg = (all_ok and "filled " or "fill incomplete: ") .. table.concat(parts, "; ")
        util.log("fill_water " .. tostring(args.id) .. ": " .. msg)
        return all_ok, msg
    end

    local function run(cmd, args, gm, id)
        if BLOCKED[cmd] then return false, "not available" end
        if cmd == "ping" then
            if gm and not is_host(gm) then return false, "not host" end
            return true, "pong"
        end
        if not gm then return false, "not in world" end
        if not is_host(gm) then return false, "not host" end
        if cmd == "save" then return do_save(gm, args) end
        if cmd == "switch" then return do_switch(args) end
        if cmd == "engine_control" then
            local ok, msg = do_engine(args)
            -- XZX-37: the rest of an MU-synced train follows the regulator / brake / reverser right away
            if ok and mu then
                local ok_mu, note = pcall(mu.after_control, args.id, args.control, args.value)
                if ok_mu and note and note ~= "" then msg = msg .. note end
            end
            return ok, msg
        end
        if cmd == "teleport" then return do_teleport(args) end
        if cmd == "rename_frame" then return do_rename(args) end
        if cmd == "set_car_brake" then return do_car_brake(args) end
        if cmd == "rescue_car" then return do_rescue(args, gm, id) end
        if cmd == "uncouple_car" then return do_uncouple(args) end
        if cmd == "fill_water" then return do_fill_water(args) end   -- XZX-47
        -- XZX-37: MU sync on / off for one multi-loco train (host only)
        if cmd == "mu_sync" then
            if not mu then return false, "MU sync not loaded" end
            return mu.command(args)
        end
        -- XZX-36: cruise control / auto-stop (host only, like engine_control)
        if cmd == "autopilot" then
            if not autopilot then return false, "autopilot not loaded" end
            return autopilot.command(args)
        end
        return false, "unknown command"
    end

    -- Once per world load (export.load_token), after the grace period, host only: put the
    -- brakes on every locomotive (SetBrakeValue 1.0) and leave tenders, freight and cabooses
    -- alone. Retries for a few seconds if no cars have spawned yet. Never writes the inbox.
    local AUTO_BRAKE_EMPTY_TRIES = 50
    local auto_brake = { applied_token = nil, seen_token = nil, empty_tries = 0 }

    local function frame_label(car)
        local name = util.read_text(car, "FrameName")
        local typ = util.read_text(car, "FrameType")
        local id = util.id_of(car) or "?"
        if name ~= "" and typ ~= "" then return name .. " (" .. typ .. ", " .. id .. ")" end
        if name ~= "" then return name .. " (" .. id .. ")" end
        if typ ~= "" then return typ .. " " .. id end
        return id
    end

    -- Returns true when brakes were applied this tick, so poll() can trigger an immediate export.
    local function maybe_auto_brake()
        if not export or not export.load_token or not export.is_live then return false end
        local token = export.load_token()
        if auto_brake.seen_token ~= token then
            auto_brake.seen_token = token
            auto_brake.empty_tries = 0
        end
        if auto_brake.applied_token == token then return false end
        if not export.is_live() then return false end
        if config.auto_brake_locos_on_load == false then
            auto_brake.applied_token = token
            util.log("auto-brake locos on load: off")
            return false
        end
        local gm = game_mode()
        if gm and not is_host(gm) then
            auto_brake.applied_token = token
            util.log("auto-brake locos on load: skipped (not host)")
            return false
        end
        local frames = util.find_first(FRAME_CLASSES)
        if #frames == 0 then
            auto_brake.empty_tries = auto_brake.empty_tries + 1
            if auto_brake.empty_tries < AUTO_BRAKE_EMPTY_TRIES then
                if auto_brake.empty_tries == 1 or auto_brake.empty_tries % 10 == 0 then
                    util.log("auto-brake locos on load: waiting for cars (" .. auto_brake.empty_tries .. ")")
                end
                return false
            end
            auto_brake.applied_token = token
            local msg = "no cars after " .. tostring(AUTO_BRAKE_EMPTY_TRIES) .. " ticks, skipped"
            util.log("auto-brake locos on load: " .. msg)
            ipc.ack(export.boot_id(), 0, "auto_brake_locos", false, msg)
            return false
        end
        local done, failed, skipped = 0, 0, 0
        for i = 1, #frames do
            local car = frames[i]
            if util.read_bool(car, "bIsPreviewModel") then
                skipped = skipped + 1
            elseif util.read_bool(car, "bIsLoco") then
                local ok, method, got, err = set_one_brake(car, 1.0)
                local label = frame_label(car)
                local msg
                if ok then
                    done = done + 1
                    msg = "loco " .. label .. ": brake 1.00 via " .. tostring(method) .. ", readback " .. fmt(got)
                else
                    failed = failed + 1
                    if method then
                        msg = "loco " .. label .. ": called " .. method .. ", brake stayed " .. fmt(got)
                    else
                        msg = "loco " .. label .. ": " .. tostring(err or "no setter")
                    end
                end
                util.log("auto-brake locos on load: " .. msg)
                ipc.ack(export.boot_id(), 0, "auto_brake_locos", ok and true or false, msg)
            end
        end
        auto_brake.applied_token = token
        local summary = string.format("applied to %d of %d locos (%d other cars left alone)", done, done + failed, #frames - done - failed - skipped)
        if failed > 0 then summary = summary .. ", " .. failed .. " failed" end
        util.log("auto-brake locos on load: " .. summary)
        ipc.ack(export.boot_id(), 0, "auto_brake_locos", failed == 0, summary)
        return done > 0 or failed > 0
    end

    local M = {}

    -- XZX-45: the autopilot lines switches on a route as the train approaches them with this same setter
    -- (ServerIncreaseSplineTrackSwitchState steps, then SetSwitchStateDirectly, checked by readback). Host only:
    -- on a client it does nothing and says so.
    if autopilot and autopilot.set_switcher then
        autopilot.set_switcher(function(id, state)
            local gm = game_mode()
            if gm and not is_host(gm) then return false, "not host (switches are lined by the host only)" end
            local obj = export and export.switch_obj and export.switch_obj(id) or nil
            return do_switch({ id = id, state = state }, obj)
        end)
    end

    function M.poll()
        local ran = false
        ipc.poll_inbox(function(obj)
            ran = true
            local cmd = tostring(obj.cmd or "")
            local id = tonumber(obj.id) or 0
            local args = type(obj.args) == "table" and obj.args or {}
            local gm = game_mode()
            local ok_run, success, msg = pcall(run, cmd, args, gm, id)
            if not ok_run then
                msg = success
                success = false
            end
            -- XZX-32: names and respawned cars change what the export caches for plain cars
            if (cmd == "rename_frame" or cmd == "rescue_car") and export.invalidate_frames then
                export.invalidate_frames()
            end
            if msg ~= DEFER then
                ipc.ack(export.boot_id(), id, cmd, success and true or false, msg)
                util.log(string.format("cmd %s id=%s ok=%s %s", cmd, tostring(id), tostring(success and true or false), tostring(msg or "")))
            end
        end)
        if run_job() then ran = true end
        -- XZX-60: check a recent teleport landed on the ground, not under it
        if tp_follow then
            local ok_tp, err_tp = pcall(teleport_followup)
            if not ok_tp then
                tp_follow = nil
                util.log("teleport follow-up error: " .. tostring(err_tp))
            end
        end
        if maybe_auto_brake() then ran = true end
        return ran
    end

    M.enabled = true
    return M
end
