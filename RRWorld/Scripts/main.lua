-- RailLink RRWorld. Reads the world and runs host commands from inbox.jsonl.

local TAG = "[RRWorld] "

local script_dir = (function()
    local ok, d = pcall(function()
        local src = debug.getinfo(1, "S").source:gsub("^@", "")
        return src:match("^(.*)[/\\][^/\\]*$")
    end)
    return ok and d or nil
end)()

local function write_file_log(line)
    if not script_dir then return end
    pcall(function()
        local mod_dir = script_dir:match("^(.*)[/\\]Scripts$") or script_dir:match("^(.*)[/\\]scripts$") or script_dir
        local f = io.open(mod_dir .. "\\RRWorld.log", "a")
        if f then
            f:write(os.date("%Y-%m-%d %H:%M:%S ") .. line .. "\n")
            f:close()
        end
    end)
end

local function log(msg)
    msg = tostring(msg)
    pcall(print, TAG .. msg .. "\n")
    write_file_log(msg)
end

local function load_sibling(name)
    local path = script_dir .. "\\" .. name .. ".lua"
    local chunk, err = loadfile(path)
    if not chunk then error(name .. ": " .. tostring(err)) end
    return chunk()
end

log("script loaded (dir=" .. tostring(script_dir) .. ")")

local ok_boot, boot_err = pcall(function()
    local config = load_sibling("config")
    local util = load_sibling("util")
    util.set_log(log)
    local ipc = load_sibling("ipc")(config, util)
    local export = load_sibling("export")(config, util, ipc)
    local commands = load_sibling("commands")(config, util, ipc, export)

    log("bridge dir " .. config.bridge_dir)
    log("commands enabled: " .. tostring(commands.enabled))

    local pending = false
    local until_export = 0
    local export_every = math.max(1, math.floor((config.live_interval_ms or 1000) / (config.poll_interval_ms or 100)))
    local function game_tick()
        pending = false
        local ran = false
        local ok_cmd, err_cmd = pcall(function()
            ran = commands.poll()
        end)
        if not ok_cmd then log("command error: " .. tostring(err_cmd)) end
        until_export = until_export - 1
        if ran or until_export <= 0 then
            until_export = export_every
            local ok, err = pcall(export.tick)
            if not ok then log("tick error: " .. tostring(err)) end
        end
    end
    _G.RRWorld_GameTick = game_tick

    local function loop_body()
        if not pending then
            pending = true
            local ok, err = pcall(ExecuteInGameThread, game_tick)
            if not ok then
                pending = false
                log("queue failed: " .. tostring(err))
            end
        end
        return false
    end
    _G.RRWorld_Loop = loop_body

    local ok_loop, err_loop = pcall(function()
        LoopAsync(config.poll_interval_ms or 100, loop_body)
    end)
    log("timer " .. (ok_loop and "started" or ("FAILED: " .. tostring(err_loop))))

    local ok_hook, err_hook = pcall(function()
        RegisterLoadMapPostHook(function()
            export.on_load_map()
        end)
    end)
    log("load-map hook: " .. (ok_hook and "registered" or ("unavailable: " .. tostring(err_hook))))

    pcall(ExecuteInGameThread, game_tick)
end)

if not ok_boot then
    log("startup FAILED: " .. tostring(boot_err))
else
    log("ready: phase 2 commands")
end
