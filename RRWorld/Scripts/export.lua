local SPLINE_TYPES = {
    [0] = "None",
    [1] = "Ballast",
    [2] = "Bridge",
    [3] = "Bumper",
    [4] = "Crossing",
    [5] = "Switch",
    [6] = "Track",
    [7] = "Tunnel",
}

local FREIGHT_NAMES = {
    [0] = "None",
    [1] = "Lumber",
    [2] = "Log",
    [3] = "FireWood",
    [4] = "CordWood",
    [5] = "Coal",
    [6] = "CrudeOil",
    [7] = "OilBarrel",
    [8] = "IronOre",
    [9] = "RawIron",
    [10] = "Rail",
    [11] = "Beam",
    [12] = "Water",
    [13] = "Sand",
    [14] = "SteelPipe",
    [15] = "CrateTools",
    [16] = "SeedPallet",
    [17] = "StrawBale",
    [18] = "Grain",
    [19] = "Cattle",
    [20] = "Meat",
    [21] = "DrinkingWater",
    [22] = "GoldOre",
    [23] = "RefinedGold",
    [24] = "GoldIngot",
}

local GM_CLASSES = { "arrGameModeBase", "ARRGameModeBase", "arrGameMode", "ARRGameMode" }
local FRAME_CLASSES = { "Framecar", "AFramecar" }
local PLAYER_CLASSES = { "SCharacter", "ASCharacter" }
local TRACK_CLASSES = { "SplineTrack", "ASplineTrack" }
local INDUSTRY_CLASSES = { "Industry", "AIndustry" }
local TURNTABLE_CLASSES = { "Turntable", "ATurntable" }
local CRANE_CLASSES = { "Crane", "ACrane" }
local WATER_CLASSES = { "WaterTower", "AWaterTower" }
local SAND_CLASSES = { "SandHouse", "ASandHouse" }

local STORAGE_SLOTS = {
    { "educt", "mystorageeducts1" },
    { "educt", "mystorageeducts2" },
    { "educt", "mystorageeducts3" },
    { "educt", "mystorageeducts4" },
    { "product", "mystorageproducts1" },
    { "product", "mystorageproducts2" },
    { "product", "mystorageproducts3" },
    { "product", "mystorageproducts4" },
}

local CRANE_SLOTS = { "Mycrane1", "Mycrane2", "Mycrane3" }

-- AFreight keeps one capacity per cargo (MaxFreight<Name>); maxfreight is the generic fallback.
local FREIGHT_MAX_FIELDS = {
    Log = "MaxFreightLogs", SteelPipe = "MaxFreightSteelPipes", CrudeOil = "MaxFreightCrudeOil",
    IronOre = "MaxFreightIronOre", Coal = "MaxFreightCoal", CrateTools = "MaxFreightCrateTool",
    Rail = "MaxFreightRail", RawIron = "MaxFreightRawIron", Lumber = "MaxFreightLumber",
    CordWood = "MaxFreightCordwood", OilBarrel = "MaxFreightOilBarrel", SeedPallet = "MaxFreightSeedPallets",
    StrawBale = "MaxFreightStrawBale", Grain = "MaxFreightGrain", Water = "MaxFreightWater",
    Cattle = "MaxFreightCattle", Meat = "MaxFreightMeat", GoldOre = "MaxFreightGoldOre",
    RefinedGold = "MaxFreightRefinedGold", GoldIngot = "MaxFreightGoldIngots",
}
local HOLDS_CAP = 16

return function(config, util, ipc)
    local state = {
        boot_id = "",
        seq = 0,
        track_seq = 0,
        world_loaded_at = os.time(),
        last_gm_addr = nil,
        last_gm_name = "",
        matched = {},
        last_log_at = 0,
        last_track_count = -1,
        snapshot_mode = "",
        capped = {},
        load_token = 0,   -- increments on LoadMap and when the game mode name changes (a new world or save)
    }

    local function new_boot()
        local s = {}
        for i = 1, 16 do
            s[i] = string.format("%x", math.random(0, 15))
        end
        state.boot_id = table.concat(s) .. "-" .. tostring(os.time())
        state.seq = 0
        state.track_seq = 0
    end
    new_boot()

    local function world_of(gm)
        local ok, n = pcall(function() return gm:GetWorld():GetFullName() end)
        return ok and tostring(n) or ""
    end

    local function level_of(world)
        return world:match("([^/%\\]+)%.%1") or ""
    end

    local function is_menu_name(name)
        local lower = name:lower()
        for _, p in ipairs(config.skip_world_patterns) do
            if lower:find(p:lower(), 1, true) then return true end
        end
        return false
    end

    local function find_game_mode()
        for _, cls in ipairs(GM_CLASSES) do
            local list = util.find_all(cls)
            if #list > 0 then return list[1], cls end
        end
        return nil, nil
    end

    local function looks_like_host(gm)
        local ok, mode = pcall(function() return gm:GetWorld():GetNetMode() end)
        if not ok or mode == nil then return true end
        local n = tonumber(mode)
        if n ~= nil then return n ~= 3 end
        local s = tostring(mode):lower()
        if s:find("client", 1, true) and not s:find("listen", 1, true) then return false end
        return true
    end

    local function freight_name(v)
        if type(v) == "number" then return FREIGHT_NAMES[v] or tostring(v) end
        if type(v) == "string" and v ~= "" then return v end
        return nil
    end

    -- An enum element read out of a TArray: a number, or a wrapper with get(). Never throws.
    local function enum_value(v)
        if type(v) == "number" or type(v) == "string" then return v end
        if v == nil then return nil end
        local ok, n = pcall(function() return v:get() end)
        if ok and type(n) == "number" then return n end
        return nil
    end

    -- Names from a TArray<EFreightType> property (AStorage.HoldableFreightTypes). Read-only, every access pcall'd.
    local function freight_list(obj, prop)
        local out = util.arr({})
        local list = util.read(obj, prop)
        if list == nil then return out end
        local ok, n = pcall(function() return list:GetArrayNum() end)
        if not ok or type(n) ~= "number" then return out end
        if n > HOLDS_CAP then n = HOLDS_CAP end
        for i = 1, n do
            local ok2, v = pcall(function() return list[i] end)
            local name = ok2 and freight_name(enum_value(v)) or nil
            if name and name ~= "None" then out[#out + 1] = name end
        end
        return out
    end

    local function freight_max(freight, ftype)
        if not freight then return nil end
        local field = ftype and FREIGHT_MAX_FIELDS[ftype] or nil
        local v = field and util.read_number(freight, field) or nil
        if v and v > 0 then return v end
        v = util.read_number(freight, "maxfreight")
        if v and v > 0 then return v end
        return nil
    end

    local function spline_type_name(v)
        if type(v) == "number" then return SPLINE_TYPES[v] or tostring(v) end
        if type(v) == "string" and v ~= "" then return v end
        return nil
    end

    local function xyz(obj, prop)
        local x, y, z = util.prop_xyz(obj, prop)
        if x == nil then return nil end
        return util.omap({ { "x", x }, { "y", y }, { "z", z } })
    end

    local function pos_fields(obj)
        local x, y, z = util.actor_pos(obj)
        return x, y, z, util.actor_yaw(obj)
    end

    local function note_match(kind, name, count)
        local prev = state.matched[kind]
        if prev == name then return end
        state.matched[kind] = name
        if name then
            util.log(string.format("found %s via %s (%d)", kind, name, count))
        end
    end

    local function export_player(obj)
        local id = util.id_of(obj)
        if not id then return nil end
        local x, y, z, yaw = pos_fields(obj)
        local row = {
            { "id", id },
            { "name", util.read_text(obj, "PlayerName") },
            { "class", util.class_name(obj) },
            { "x", x }, { "y", y }, { "z", z },
            { "yaw", yaw },
        }
        -- XZX-28: the loco this player is driving/riding (ASCharacter.PossessedLocomotive), read-only.
        local pl = util.child(obj, "PossessedLocomotive")
        if pl then row[#row + 1] = { "loco_id", util.id_of(pl) } end
        if config.export_player_money then
            row[#row + 1] = { "money", util.read_number(obj, "PlayerMoney") }
            row[#row + 1] = { "xp", util.read_number(obj, "PlayerXp") }
        end
        return util.omap(row)
    end

    -- Id of another actor referenced by a property (coupled cars), or nil. Every read is pcall-wrapped in util.
    local function frame_link(obj, prop)
        local other = util.child(obj, prop)
        if not other then return nil end
        return util.id_of(other)
    end

    -- XZX-28: read-only physics properties (no RPCs). Missing properties are left out.
    local function add_kv(row, key, value)
        if value ~= nil then row.kvs[#row.kvs + 1] = { key, value } end
    end

    local function add_optional(row, obj)
        add_kv(row, "pitch", util.actor_pitch(obj))
        add_kv(row, "loco_pitch_angle", util.read_number(obj, "locopitchangle"))
        if util.read_bool(obj, "bIsLoco") then
            add_kv(row, "te_lbf", util.read_number(obj, "tractiveeffort_lbf"))
            add_kv(row, "te_current", util.read_number(obj, "currenttractiveeffort"))
            add_kv(row, "te_spec", util.read_number(obj, "TractiveEffort"))
            add_kv(row, "drivers_force_n", util.read_number(obj, "WeightForceOnDriversNewton"))
            add_kv(row, "wheel_slip", util.read_bool_opt(obj, "bWheelSlip"))
            add_kv(row, "slippery", util.read_bool_opt(obj, "bSlipperyTrack"))
            local who = util.read_text(obj, "CurrentPlayer")
            if who ~= "" then add_kv(row, "current_player", who) end
        end
    end

    local function export_frame(obj)
        if util.read_bool(obj, "bIsPreviewModel") then return nil end
        local id = util.id_of(obj)
        if not id then return nil end
        local x, y, z, yaw = pos_fields(obj)
        local reg = util.child(obj, "MyRegulator")
        local rev = util.child(obj, "MyReverser")
        local brake = util.child(obj, "MyBrake")
        local whistle = util.child(obj, "Mywhistle")
        local valve = util.child(obj, "Myhandvalvecompressor")
        local gen_valve = util.child(obj, "Myhandvalvegenerator")
        local boiler = util.child(obj, "MyBoiler")
        local comp = util.child(obj, "Mycompressor")
        local tender = util.child(obj, "MyTender")
        local sander = util.child(obj, "Mysander")
        local freight = util.child(obj, "FreightChild")
        local regulator = reg and util.read_number(reg, "OpenPercentage") or util.read_number(obj, "ThrottleInput")
        local reverser = nil
        if rev then
            reverser = util.read_number(rev, "ForwardValue") or util.read_number(rev, "DirectionValue")
        end
        if reverser == nil then reverser = util.read_number(obj, "ReverserInput") end
        local brake_v = brake and util.read_number(brake, "BrakeValue") or util.read_number(obj, "BrakeInput")
        local ftype = freight and freight_name(util.read_enum(freight, "CurrentTypeOfFreight")) or nil
        local row = util.omap({
            { "id", id },
            { "name", util.read_text(obj, "FrameName") },
            { "number", util.read_text(obj, "FrameNumber") },
            { "type", util.read_text(obj, "FrameType") },
            { "class", util.class_name(obj) },
            { "loco", util.read_bool(obj, "bIsLoco") },
            { "x", x }, { "y", y }, { "z", z },
            { "yaw", yaw },
            { "speed", util.read_number(obj, "VelocityMetersPerSecond") },
            { "max_speed", util.read_number(obj, "maxspeedms") },
            { "regulator", regulator },
            { "reverser", reverser },
            { "brake", brake_v },
            { "whistle", whistle and util.read_number(whistle, "WhistleOpenFactor") or nil },
            { "handvalve", valve and util.read_number(valve, "OpenPercentage") or nil },
            { "generator_valve", gen_valve and util.read_number(gen_valve, "OpenPercentage") or nil },
            { "boiler", boiler and util.omap({
                { "pressure", util.read_number(boiler, "CurrentBoilerPressure") },
                { "water", util.read_number(boiler, "CurrentWaterAmount") },
                { "fuel", util.read_number(boiler, "CurrentFuel") },
                { "fire", util.read_number(boiler, "CurrentFireTemperature") },
                { "water_max", util.read_number(boiler, "MaxWaterAmount") },
                { "fuel_max", util.read_number(boiler, "MaxFuel") },
                { "pressure_max", util.read_number(boiler, "MaxBoilerPressure") },
            }) or nil },
            { "compressor", comp and util.omap({
                { "pressure", util.read_number(comp, "CurrentAirPressure") },
            }) or nil },
            { "freight_type", ftype },
            { "freight_amount", freight and util.read_number(freight, "CurrentFreight") or nil },
            { "freight_max", freight_max(freight, ftype) },
            -- Live mass from the dumped AFramecar / AFreight headers (units are kilograms).
            -- VehicleTotalMassKg is the current physics total; CurrentFreightMass is the cargo only.
            { "mass_kg", util.read_number(obj, "VehicleTotalMassKg") },
            { "freight_mass_kg", freight and util.read_number(freight, "CurrentFreightMass") or nil },
            { "is_tender", util.read_bool(obj, "bIsTender") },
            { "fuel_type", util.read_enum(obj, "FrameFuelType") },
            { "sand", sander and util.omap({
                { "amount", util.read_number(sander, "SandAmount") },
                { "max", util.read_number(sander, "MaxSandAmount") },
            }) or nil },
            { "tender", tender and util.omap({
                { "fuel", util.read_number(tender, "CurrentFuelAmount") },
                { "fuel_max", util.read_number(tender, "MaxFuelAmount") },
                { "water", util.read_number(tender, "CurrentWaterAmount") },
                { "water_max", util.read_number(tender, "MaxWaterAmount") },
            }) or nil },
            { "coupled_front", frame_link(obj, "CoupledCarFront") },
            { "coupled_rear", frame_link(obj, "CoupledCarRear") },
        })
        add_optional(row, obj)
        return row
    end

    local function is_switch(obj)
        if util.read_bool(obj, "bIsSwitch") then return true end
        local kind = spline_type_name(util.read_enum(obj, "splineTrackType"))
        if kind == "Switch" then return true end
        return util.class_name(obj):lower():find("switch", 1, true) ~= nil
    end

    local function export_switch(obj)
        local id = util.id_of(obj)
        if not id then return nil end
        local x, y, z = pos_fields(obj)
        return util.omap({
            { "id", id },
            { "spline_id", id },
            { "class", util.class_name(obj) },
            { "x", x }, { "y", y }, { "z", z },
            { "state", util.read_number(obj, "SwitchState") },
            { "max_state", util.read_number(obj, "MaxSwitchState") },
        })
    end

    local function export_crane(obj)
        local id = util.id_of(obj)
        if not id then return nil end
        local x, y, z = pos_fields(obj)
        return util.omap({
            { "id", id },
            { "class", util.class_name(obj) },
            { "freight_type", freight_name(util.read_enum(obj, "TypeOfFreight")) },
            { "x", x }, { "y", y }, { "z", z },
        })
    end

    local function export_storage(role, obj, seen_cranes)
        local id = util.id_of(obj)
        if not id then return nil end
        local cranes = util.arr({})
        for _, slot in ipairs(CRANE_SLOTS) do
            local crane = util.child(obj, slot)
            if crane then
                local cid = util.id_of(crane)
                if cid then seen_cranes[cid] = true end
                local row = export_crane(crane)
                if row then cranes[#cranes + 1] = row end
            end
        end
        -- storagetype is an FString the game leaves empty; HoldableFreightTypes says what the storage takes.
        local holds = freight_list(obj, "HoldableFreightTypes")
        local stype = util.read_text(obj, "storagetype")
        if stype == "" and #holds > 0 then stype = holds[1] end
        return util.omap({
            { "role", role },
            { "id", id },
            { "type", stype },
            { "holds", holds },
            { "amount", util.read_number(obj, "CurrentItemsNum") },
            { "max", util.read_number(obj, "MaxItemsNum") },
            { "unlimited", util.read_bool(obj, "bUnlimitedStorage") },
            { "cranes", cranes },
        })
    end

    local function export_industry(obj, seen_cranes)
        if util.read_bool(obj, "bIsPlacementPreview") then return nil end
        local id = util.id_of(obj)
        if not id then return nil end
        local x, y, z = pos_fields(obj)
        local storages = util.arr({})
        local cranes = util.arr({})
        for _, slot in ipairs(STORAGE_SLOTS) do
            local storage = util.child(obj, slot[2])
            if storage then
                local row = export_storage(slot[1], storage, seen_cranes)
                if row then storages[#storages + 1] = row end
            end
        end
        for i = 1, #storages do
            local kvs = storages[i].kvs
            for k = 1, #kvs do
                if kvs[k][1] == "cranes" then
                    local list = kvs[k][2]
                    for c = 1, #list do
                        cranes[#cranes + 1] = list[c]
                    end
                end
            end
        end
        return util.omap({
            { "id", id },
            { "type", util.class_name(obj) },
            { "name", util.read_text(obj, "IndustryName") },
            { "x", x }, { "y", y }, { "z", z },
            { "storages", storages },
            { "cranes", cranes },
        })
    end

    local function facility_kind(obj)
        local cls = util.class_name(obj):lower()
        if cls:find("sand", 1, true) then return "sand" end
        if cls:find("water", 1, true) then return "water" end
        if cls:find("coalmine", 1, true) then return nil end
        if cls:find("coal", 1, true) then return "coal" end
        if cls:find("woodrick", 1, true) or cls:find("firewood", 1, true) then return "firewood" end
        return nil
    end

    -- What a facility holds, read-only: its own AStorage (water towers, sand houses) or its product storages.
    local function store_row(st)
        local holds = freight_list(st, "HoldableFreightTypes")
        local stype = util.read_text(st, "storagetype")
        if stype == "" and #holds > 0 then stype = holds[1] end
        return util.omap({
            { "type", stype },
            { "amount", util.read_number(st, "CurrentItemsNum") },
            { "max", util.read_number(st, "MaxItemsNum") },
        })
    end

    local function facility_stores(obj)
        local out = util.arr({})
        local own = util.child(obj, "Storage")
        if own then
            out[#out + 1] = store_row(own)
            return out
        end
        for _, slot in ipairs(STORAGE_SLOTS) do
            if slot[1] == "product" then
                local st = util.child(obj, slot[2])
                if st then out[#out + 1] = store_row(st) end
            end
        end
        return out
    end

    local function export_facility(obj, kind)
        local id = util.id_of(obj)
        if not id then return nil end
        local x, y, z, yaw = pos_fields(obj)
        local ok, stores = pcall(function() return facility_stores(obj) end)
        if not ok then stores = util.arr({}) end
        return util.omap({
            { "id", id },
            { "kind", kind },
            { "class", util.class_name(obj) },
            { "name", util.read_text(obj, "IndustryName") },
            { "x", x }, { "y", y }, { "z", z },
            { "yaw", yaw },
            { "stores", stores },
        })
    end

    local function export_turntable(obj)
        local id = util.id_of(obj)
        if not id then return nil end
        local x, y, z, yaw = pos_fields(obj)
        local child = util.child(obj, "ChildSplineTrack")
        return util.omap({
            { "id", id },
            { "class", util.class_name(obj) },
            { "x", x }, { "y", y }, { "z", z },
            { "yaw", yaw },
            { "relative_yaw", util.read_number(obj, "TurntableRelativeYaw") },
            { "spline_id", child and util.id_of(child) or nil },
        })
    end

    local function link_id(obj, prop)
        local other = util.child(obj, prop)
        if not other then return nil end
        return util.id_of(other)
    end

    local function export_track(obj)
        local id = util.id_of(obj)
        if not id then return nil end
        local x, y, z = pos_fields(obj)
        local points = util.arr({})
        local start_pt = xyz(obj, "StartLocation")
        local end_pt = xyz(obj, "endlocation")
        if start_pt then points[#points + 1] = start_pt end
        if end_pt then points[#points + 1] = end_pt end
        if #points == 0 and x ~= nil then
            points[1] = util.omap({ { "x", x }, { "y", y }, { "z", z } })
        end
        return util.omap({
            { "id", id },
            { "type", spline_type_name(util.read_enum(obj, "splineTrackType")) },
            { "class", util.class_name(obj) },
            { "switch", is_switch(obj) },
            { "state", util.read_number(obj, "SwitchState") },
            { "max_state", util.read_number(obj, "MaxSwitchState") },
            { "x", x }, { "y", y }, { "z", z },
            { "start", start_pt },
            { "end", end_pt },
            { "start_tangent", xyz(obj, "StartTangent") },
            { "end_tangent", xyz(obj, "EndTangent") },
            { "points", points },
            { "connections", util.omap({
                { "start1", link_id(obj, "StartSpline1") },
                { "end1", link_id(obj, "EndSpline1") },
                { "end2", link_id(obj, "EndSpline2") },
                { "end3", link_id(obj, "EndSpline3") },
            }) },
        })
    end

    local function features()
        return util.omap({
            { "switches", true },
            { "engines", true },
            { "cranes", false },
            { "chutes", false },
            { "teleport", true },
            { "save", true },
            { "rename", true },
            { "car_brake", true },
            { "valves", true },
            { "cargo", true },
            { "teleport_car", config.allow_teleport_car and true or false },
            { "rescue_car", config.allow_rescue_car == true },
            { "uncouple", config.allow_uncouple ~= false },
        })
    end

    local function ipc_block()
        local seen, done, ev = 0, 0, 0
        if ipc.ids then
            seen, done, ev = ipc.ids()
        end
        return util.omap({
            { "proto", 2 },
            { "boot_id", state.boot_id },
            { "last_seen_id", seen or 0 },
            { "last_done_id", done or 0 },
            { "event_seq", ev or 0 },
        })
    end

    local function shell(gm, in_menu, grace, world)
        state.seq = state.seq + 1
        return util.omap({
            { "proto", 2 },
            { "boot_id", state.boot_id },
            { "seq", state.seq },
            { "t", os.time() },
            { "in_menu", in_menu },
            { "grace", grace },
            { "world", world or "" },
            { "level", level_of(world or "") },
            { "host", gm and looks_like_host(gm) or false },
            { "features", features() },
            { "players", util.arr({}) },
            { "frames", util.arr({}) },
            { "switches", util.arr({}) },
            { "industries", util.arr({}) },
            { "facilities", util.arr({}) },
            { "turntables", util.arr({}) },
            { "ipc", ipc_block() },
        })
    end

    local function write_named(filename, root)
        local ok, err = ipc.write_snapshot(filename, root)
        if not ok then
            util.log("write " .. filename .. " failed: " .. tostring(err))
        end
        return ok
    end

    local function write_tracks(world, tracks, truncated)
        state.track_seq = state.track_seq + 1
        local root = util.omap({
            { "proto", 2 },
            { "boot_id", state.boot_id },
            { "seq", state.track_seq },
            { "t", os.time() },
            { "world", world or "" },
            { "level", level_of(world or "") },
            { "truncated", truncated and true or false },
            { "tracks", tracks },
        })
        if write_named("world_tracks.json", root) and #tracks ~= state.last_track_count then
            state.last_track_count = #tracks
            util.log(string.format("tracks seq=%d count=%d", state.track_seq, #tracks))
        end
    end

    local function empty_tracks(world)
        write_tracks(world, util.arr({}), false)
    end

    local function set_mode(mode, world)
        if state.snapshot_mode == mode then return end
        state.snapshot_mode = mode
        if mode ~= "live" then
            empty_tracks(world)
        end
    end

    local M = {}

    local function mark_new_load(reason)
        state.load_token = state.load_token + 1
        state.world_loaded_at = os.time()
        util.log("new load #" .. tostring(state.load_token) .. " (" .. reason .. ") -> grace period restarted")
    end

    function M.on_load_map()
        state.last_gm_addr = nil
        state.last_gm_name = ""
        state.snapshot_mode = ""
        mark_new_load("LoadMap")
    end

    function M.tick(now)
        now = now or os.time()
        local gm = find_game_mode()
        if not gm then
            set_mode("menu", "")
            write_named("world.json", shell(nil, true, false, ""))
            return
        end

        local addr = nil
        pcall(function() addr = gm:GetAddress() end)
        local gm_name = util.safe_name(gm)
        if addr ~= state.last_gm_addr or gm_name ~= state.last_gm_name then
            local new_world = gm_name ~= state.last_gm_name
            state.last_gm_addr = addr
            state.last_gm_name = gm_name
            if new_world then
                mark_new_load("game mode " .. gm_name)
            end
        end

        local world = world_of(gm)
        if is_menu_name(world) then
            set_mode("menu", world)
            write_named("world.json", shell(gm, true, false, world))
            return
        end

        local waited = now - state.world_loaded_at
        if waited < config.grace_seconds then
            set_mode("grace", world)
            write_named("world.json", shell(gm, false, true, world))
            return
        end

        set_mode("live", world)

        local frames, frame_cls = util.find_first(FRAME_CLASSES)
        local players, player_cls = util.find_first(PLAYER_CLASSES)
        local tracks, track_cls = util.find_first(TRACK_CLASSES)
        local industries, industry_cls = util.find_first(INDUSTRY_CLASSES)
        local turntables, turn_cls = util.find_first(TURNTABLE_CLASSES)
        local cranes = util.find_first(CRANE_CLASSES)
        local waters = util.find_first(WATER_CLASSES)
        local sands = util.find_first(SAND_CLASSES)

        note_match("frames", frame_cls, #frames)
        note_match("players", player_cls, #players)
        note_match("tracks", track_cls, #tracks)
        note_match("industries", industry_cls, #industries)
        note_match("turntables", turn_cls, #turntables)

        local frame_rows, frame_full = util.each(frames, export_frame, config.max_actors)
        local player_rows = util.each(players, export_player, config.max_actors)
        local switches = util.arr({})
        for i = 1, math.min(#tracks, config.max_tracks) do
            if is_switch(tracks[i]) then
                local ok, row = pcall(export_switch, tracks[i])
                if ok and row then switches[#switches + 1] = row end
            end
        end

        local seen_cranes = {}
        local industry_rows = util.each(industries, function(obj)
            return export_industry(obj, seen_cranes)
        end, config.max_actors)

        local facilities = util.arr({})
        local seen_facilities = {}
        local function push_facility(row)
            if not row then return end
            local id = nil
            for i = 1, #row.kvs do
                if row.kvs[i][1] == "id" then id = row.kvs[i][2] end
            end
            if id and seen_facilities[id] then return end
            if id then seen_facilities[id] = true end
            facilities[#facilities + 1] = row
        end
        local function add_facilities(list, forced_kind, skip_industry)
            for i = 1, math.min(#list, config.max_actors) do
                local obj = list[i]
                local kind = forced_kind or facility_kind(obj)
                local cls = util.class_name(obj):lower()
                if kind and not (skip_industry and cls:find("industry", 1, true)) then
                    local ok, row = pcall(export_facility, obj, kind)
                    if ok then push_facility(row) end
                end
            end
        end
        add_facilities(industries, nil, false)
        add_facilities(waters, "water", true)
        add_facilities(sands, "sand", true)
        for i = 1, #cranes do
            local obj = cranes[i]
            local id = util.id_of(obj)
            if id and not seen_cranes[id] then
                local x, y, z = util.actor_pos(obj)
                push_facility(util.omap({
                    { "id", id },
                    { "kind", "crane" },
                    { "class", util.class_name(obj) },
                    { "name", "" },
                    { "x", x }, { "y", y }, { "z", z },
                    { "yaw", nil },
                }))
            end
        end

        local turn_rows = util.each(turntables, export_turntable, config.max_actors)
        local root = shell(gm, false, false, world)
        for i = 1, #root.kvs do
            local key = root.kvs[i][1]
            if key == "players" then root.kvs[i][2] = player_rows end
            if key == "frames" then root.kvs[i][2] = frame_rows end
            if key == "switches" then root.kvs[i][2] = switches end
            if key == "industries" then root.kvs[i][2] = industry_rows end
            if key == "facilities" then root.kvs[i][2] = facilities end
            if key == "turntables" then root.kvs[i][2] = turn_rows end
        end
        write_named("world.json", root)

        if frame_full > config.max_actors and not state.capped.frames then
            state.capped.frames = true
            util.log("frame export capped at " .. tostring(config.max_actors))
        end

        if state.track_seq == 0 or (now - (state.last_track_at or 0)) >= config.track_interval_seconds then
            local track_rows, track_full = util.each(tracks, export_track, config.max_tracks)
            write_tracks(world, track_rows, track_full > config.max_tracks)
            state.last_track_at = now
            if track_full > config.max_tracks and not state.capped.tracks then
                state.capped.tracks = true
                util.log("track export capped at " .. tostring(config.max_tracks))
            end
        end

        if config.verbose and (now - state.last_log_at) >= 30 then
            state.last_log_at = now
            util.log(string.format(
                "world seq=%d frames=%d players=%d switches=%d industries=%d facilities=%d",
                state.seq, #frame_rows, #player_rows, #switches, #industry_rows, #facilities
            ))
        end
    end

    function M.boot_id()
        return state.boot_id
    end

    function M.load_token()
        return state.load_token
    end

    function M.is_live()
        return state.snapshot_mode == "live"
    end

    return M
end
