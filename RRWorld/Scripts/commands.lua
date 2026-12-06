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
        return nil
    end

    local CONTROL_METHODS = {
        regulator = { "ControlsSetRegulatorValue", "SetRegulatorValue" },
        brake = { "ControlsSetBrakeValue", "SetBrakeValue" },
        reverser = { "ControlsSetReverserValue", "SetReverserValue" },
        whistle = { "ControlsSetWhistleValue", "SetWhistleValue" },
        handvalve = { "ControlsSetCompressorValue", "SetHandvalveCompressor" },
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
        return false, "unknown command"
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
        return ran
    end

    M.enabled = true
    return M
end
