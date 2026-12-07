-- Host commands from inbox.jsonl. Every attempt gets an ack.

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

return function(config, util, ipc, export)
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

    local function do_switch(args)
        local track = find_id(TRACK_CLASSES, args.id)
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

    local function do_teleport(args)
        local x, y, z
        if args.to ~= nil then
            local names = nil
            if args.to == "frame" then names = FRAME_CLASSES
            elseif args.to == "industry" then names = INDUSTRY_CLASSES
            else return false, "bad teleport target" end
            local obj = find_id(names, args.id)
            if not obj then return false, "target not found" end
            x, y, z = util.actor_pos(obj)
            if x == nil then return false, "target has no location" end
        else
            x = tonumber(args.x)
            y = tonumber(args.y)
            z = tonumber(args.z)
            if x == nil or y == nil or z == nil then return false, "bad coordinates" end
        end
        local offset = config.teleport_z_offset or 500
        z = z + offset
        local player = first_of(PLAYER_CLASSES)
        if not player then return false, "no conductor" end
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
        if not ok then return false, tostring(err) end
        return true, string.format("teleport called, z offset %.0f", offset)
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

    local function run(cmd, args, gm)
        if BLOCKED[cmd] then return false, "not available" end
        if cmd == "ping" then
            if gm and not is_host(gm) then return false, "not host" end
            return true, "pong"
        end
        if not gm then return false, "not in world" end
        if not is_host(gm) then return false, "not host" end
        if cmd == "save" then return do_save(gm, args) end
        if cmd == "switch" then return do_switch(args) end
        if cmd == "engine_control" then return do_engine(args) end
        if cmd == "teleport" then return do_teleport(args) end
        if cmd == "rename_frame" then return do_rename(args) end
        if cmd == "set_car_brake" then return do_car_brake(args) end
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

    function M.poll()
        local ran = false
        ipc.poll_inbox(function(obj)
            ran = true
            local cmd = tostring(obj.cmd or "")
            local id = tonumber(obj.id) or 0
            local args = type(obj.args) == "table" and obj.args or {}
            local gm = game_mode()
            local ok_run, success, msg = pcall(run, cmd, args, gm)
            if not ok_run then
                msg = success
                success = false
            end
            ipc.ack(export.boot_id(), id, cmd, success and true or false, msg)
            util.log(string.format("cmd %s id=%s ok=%s %s", cmd, tostring(id), tostring(success and true or false), tostring(msg or "")))
        end)
        if maybe_auto_brake() then ran = true end
        return ran
    end

    M.enabled = true
    return M
end
