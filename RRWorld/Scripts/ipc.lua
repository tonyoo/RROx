local MARK = "BYtesPLACE"

local function replace_last(s, mark, repl)
    local last = nil
    local start = 1
    while true do
        local p = s:find(mark, start, true)
        if not p then break end
        last = p
        start = p + 1
    end
    if not last then return nil end
    return s:sub(1, last - 1) .. repl .. s:sub(last + #mark)
end

return function(config, util)
    local M = {}
    local dir_ready = false

    local function escape(s)
        return (s:gsub('[%z\1-\31\\"]', function(c)
            if c == '"' then return '\\"' end
            if c == '\\' then return '\\\\' end
            if c == '\b' then return '\\b' end
            if c == '\f' then return '\\f' end
            if c == '\n' then return '\\n' end
            if c == '\r' then return '\\r' end
            if c == '\t' then return '\\t' end
            return string.format("\\u%04x", c:byte())
        end))
    end

    local function encode(v)
        local tv = type(v)
        if v == nil then return "null" end
        if tv == "boolean" then return v and "true" or "false" end
        if tv == "number" then
            if v ~= v or v == math.huge or v == -math.huge then return "null" end
            if v % 1 == 0 and math.abs(v) < 1e15 then
                return string.format("%.0f", v)
            end
            return string.format("%.6g", v)
        end
        if tv == "string" then
            return '"' .. escape(v) .. '"'
        end
        if tv ~= "table" then return "null" end
        if util.is_array(v) then
            local parts = {}
            for i = 1, #v do
                parts[i] = encode(v[i])
            end
            return "[" .. table.concat(parts, ",") .. "]"
        end
        if util.is_omap(v) then
            local parts = {}
            local kvs = v.kvs
            for i = 1, #kvs do
                parts[i] = encode(kvs[i][1]) .. ":" .. encode(kvs[i][2])
            end
            return "{" .. table.concat(parts, ",") .. "}"
        end
        return "null"
    end

    function M.encode(v)
        return encode(v)
    end

    local function ensure_dir()
        if dir_ready then return true end
        local probe_path = config.bridge_dir .. "\\world.json.tmp"
        local probe = io.open(probe_path, "a")
        if not probe then
            pcall(function()
                os.execute('cmd /c mkdir "' .. config.bridge_dir .. '"')
            end)
            probe = io.open(probe_path, "a")
        end
        if not probe then return false end
        probe:close()
        dir_ready = true
        return true
    end

    local function atomic_write(path, text)
        local tmp = path .. ".tmp"
        local f, err = io.open(tmp, "wb")
        if not f then return false, "open " .. tostring(err) end
        local okw, werr = f:write(text)
        f:flush()
        f:close()
        if not okw then return false, "write " .. tostring(werr) end
        os.remove(path)
        local ok, rerr = os.rename(tmp, path)
        if ok then return true end
        return false, "rename " .. tostring(rerr)
    end

    function M.write_snapshot(filename, root)
        if not ensure_dir() then
            return false, "bridge dir missing: " .. config.bridge_dir
        end
        root.kvs[#root.kvs + 1] = { "bytes", MARK }
        root.kvs[#root.kvs + 1] = { "complete", true }
        local text = encode(root)
        local final = replace_last(text, MARK, string.format("%010d", #text))
        if not final or #final ~= #text then
            return false, "bytes field was not sealed"
        end
        return atomic_write(config.bridge_dir .. "\\" .. filename, final)
    end

    return M
end
