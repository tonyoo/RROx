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
        if type(s) ~= "string" then s = tostring(s or "") end
        -- Fast path (XZX-32): almost every key and value has nothing to escape. Returning it as is gives the
        -- same output as the byte loop below and skips one table slot and one string per byte.
        if not s:find('[%c"\\]') then return s end
        local parts = {}
        for i = 1, #s do
            local b = s:byte(i)
            if b == 34 then
                parts[#parts + 1] = '\\"'
            elseif b == 92 then
                parts[#parts + 1] = "\\\\"
            elseif b == 8 then
                parts[#parts + 1] = "\\b"
            elseif b == 12 then
                parts[#parts + 1] = "\\f"
            elseif b == 10 then
                parts[#parts + 1] = "\\n"
            elseif b == 13 then
                parts[#parts + 1] = "\\r"
            elseif b == 9 then
                parts[#parts + 1] = "\\t"
            elseif b < 32 then
                parts[#parts + 1] = string.format("\\u%04x", b)
            else
                parts[#parts + 1] = s:sub(i, i)
            end
        end
        return table.concat(parts)
    end

    -- Field names repeat on every row of every snapshot; remember their encoded form.
    local key_json = {}
    local key_count = 0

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
                local k = kvs[i][1]
                local kj = key_json[k]
                if kj == nil then
                    kj = encode(k)
                    if type(k) == "string" and #k <= 64 and key_count < 4000 then
                        key_json[k] = kj
                        key_count = key_count + 1
                    end
                end
                parts[i] = kj .. ":" .. encode(kvs[i][2])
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

    local seq = {
        last_seen_id = 0,
        last_done_id = 0,
        event_seq = 0,
    }
    local inbox_checked_at = 0
    local inbox_size = -1

    local function path_of(name)
        return config.bridge_dir .. "\\" .. name
    end

    function M.decode(s)
        local i = 1
        local n = #s

        local function peek()
            return s:sub(i, i)
        end

        local function skip()
            while i <= n do
                local c = s:sub(i, i)
                if c ~= " " and c ~= "\t" and c ~= "\r" and c ~= "\n" then return end
                i = i + 1
            end
        end

        local function parse_string()
            i = i + 1
            local parts = {}
            while i <= n do
                local c = s:sub(i, i)
                if c == '"' then
                    i = i + 1
                    return table.concat(parts)
                end
                if c == "\\" then
                    local e = s:sub(i + 1, i + 1)
                    if e == '"' or e == "\\" or e == "/" then
                        parts[#parts + 1] = e
                    elseif e == "b" then
                        parts[#parts + 1] = "\b"
                    elseif e == "f" then
                        parts[#parts + 1] = "\f"
                    elseif e == "n" then
                        parts[#parts + 1] = "\n"
                    elseif e == "r" then
                        parts[#parts + 1] = "\r"
                    elseif e == "t" then
                        parts[#parts + 1] = "\t"
                    elseif e == "u" then
                        local code = tonumber(s:sub(i + 2, i + 5), 16)
                        if not code then error("bad unicode escape") end
                        if utf8 and utf8.char then
                            parts[#parts + 1] = utf8.char(code)
                        elseif code < 128 then
                            parts[#parts + 1] = string.char(code)
                        else
                            parts[#parts + 1] = "?"
                        end
                        i = i + 4
                    else
                        error("bad escape")
                    end
                    i = i + 2
                else
                    parts[#parts + 1] = c
                    i = i + 1
                end
            end
            error("unterminated string")
        end

        local function parse()
            skip()
            local c = peek()
            if c == '"' then return parse_string() end
            if c == "{" then
                i = i + 1
                local obj = {}
                skip()
                if peek() == "}" then
                    i = i + 1
                    return obj
                end
                while true do
                    skip()
                    if peek() ~= '"' then error("expected key") end
                    local key = parse_string()
                    skip()
                    if peek() ~= ":" then error("expected colon") end
                    i = i + 1
                    obj[key] = parse()
                    skip()
                    local delim = peek()
                    if delim == "," then
                        i = i + 1
                    elseif delim == "}" then
                        i = i + 1
                        return obj
                    else
                        error("expected , or }")
                    end
                end
            end
            if c == "[" then
                i = i + 1
                local arr = {}
                skip()
                if peek() == "]" then
                    i = i + 1
                    return arr
                end
                while true do
                    arr[#arr + 1] = parse()
                    skip()
                    local delim = peek()
                    if delim == "," then
                        i = i + 1
                    elseif delim == "]" then
                        i = i + 1
                        return arr
                    else
                        error("expected , or ]")
                    end
                end
            end
            if s:sub(i, i + 3) == "true" then
                i = i + 4
                return true
            end
            if s:sub(i, i + 4) == "false" then
                i = i + 5
                return false
            end
            if s:sub(i, i + 3) == "null" then
                i = i + 4
                return nil
            end
            if c == "-" or (c >= "0" and c <= "9") then
                local start_at = i
                if c == "-" then i = i + 1 end
                while i <= n and s:sub(i, i):match("%d") do i = i + 1 end
                if s:sub(i, i) == "." then
                    i = i + 1
                    while i <= n and s:sub(i, i):match("%d") do i = i + 1 end
                end
                local exp = s:sub(i, i)
                if exp == "e" or exp == "E" then
                    i = i + 1
                    local sign = s:sub(i, i)
                    if sign == "+" or sign == "-" then i = i + 1 end
                    while i <= n and s:sub(i, i):match("%d") do i = i + 1 end
                end
                local num = tonumber(s:sub(start_at, i - 1))
                if not num then error("bad number") end
                return num
            end
            error("bad json at " .. tostring(i))
        end

        local value = parse()
        skip()
        if i <= n then error("trailing json") end
        return value
    end

    local function save_seq()
        if not ensure_dir() then return end
        local body = encode(util.omap({
            { "last_seen_id", seq.last_seen_id },
            { "last_done_id", seq.last_done_id },
            { "event_seq", seq.event_seq },
        }))
        atomic_write(path_of("ipc_seq.json"), body)
    end

    local function load_seq()
        local f = io.open(path_of("ipc_seq.json"), "rb")
        if not f then return end
        local text = f:read("*a") or ""
        f:close()
        local ok, obj = pcall(M.decode, text)
        if not ok or type(obj) ~= "table" then return end
        seq.last_seen_id = tonumber(obj.last_seen_id) or 0
        seq.last_done_id = tonumber(obj.last_done_id) or 0
        seq.event_seq = tonumber(obj.event_seq) or 0
    end

    function M.ids()
        return seq.last_seen_id, seq.last_done_id, seq.event_seq
    end

    function M.ack(boot_id, id, cmd, ok, msg)
        if not ensure_dir() then return end
        seq.event_seq = seq.event_seq + 1
        msg = tostring(msg or ""):gsub("[\r\n]", " "):sub(1, 300)
        local line = encode(util.omap({
            { "seq", seq.event_seq },
            { "boot_id", boot_id or "" },
            { "t", os.time() },
            { "type", "ack" },
            { "id", id or 0 },
            { "cmd", tostring(cmd or "") },
            { "ok", ok and true or false },
            { "msg", msg },
        }))
        local events_path = path_of("events.jsonl")
        local f = io.open(events_path, "ab")
        if not f then return end
        f:write(line .. "\n")
        f:close()
        save_seq()
        local size_f = io.open(events_path, "rb")
        if not size_f then return end
        local size = size_f:seek("end") or 0
        size_f:close()
        local cap = config.events_cap_bytes or 1048576
        if size > cap then
            os.remove(path_of("events.prev.jsonl"))
            os.rename(events_path, path_of("events.prev.jsonl"))
        end
    end

    local function file_size(file_path)
        local f = io.open(file_path, "rb")
        if not f then return nil end
        local size = f:seek("end")
        f:close()
        return size or 0
    end

    function M.poll_inbox(on_line)
        local inbox_path = path_of("inbox.jsonl")
        local size = file_size(inbox_path)
        if size == nil then return false end
        local now = os.time()
        local full = (now - inbox_checked_at) >= 1
        if not full and size == inbox_size then return false end
        inbox_size = size
        if full then inbox_checked_at = now end

        local f = io.open(inbox_path, "rb")
        if not f then return false end
        local text = f:read("*a") or ""
        f:close()

        local ran = false
        local pending_ids = false
        -- XZX-36: at least 16 KB (an auto-stop line carries its route), also with a config.lua kept from an older install
        local max_line = math.max(tonumber(config.max_line_bytes) or 0, 16384)
        local stale_s = config.command_stale_seconds or 120
        local start_at = 1
        while start_at <= #text do
            local nl = text:find("\n", start_at, true)
            if not nl then break end
            local line = text:sub(start_at, nl - 1):gsub("\r", "")
            start_at = nl + 1
            if line ~= "" then
                if #line > max_line then
                    util.log("inbox line too long (" .. tostring(#line) .. ")")
                else
                    -- XZX-36: a line that is already done is skipped without decoding it (the inbox is re-read
                    -- every second, and an auto-stop line carries a route of several KB)
                    local quick = tonumber(line:match('^{"v":%d+,"id":(%d+),'))
                    local ok, obj
                    if quick and quick <= seq.last_done_id then
                        ok, obj = true, { id = quick }
                    else
                        ok, obj = pcall(M.decode, line)
                    end
                    local id = ok and type(obj) == "table" and tonumber(obj.id) or nil
                    if not id then
                        util.log("inbox bad line")
                    elseif id <= seq.last_done_id then
                        if id > seq.last_seen_id then seq.last_seen_id = id end
                    else
                        if id > seq.last_seen_id then seq.last_seen_id = id end
                        local ts = tonumber(obj.ts) or 0
                        local age = now - ts
                        if age > stale_s or age < -30 then
                            seq.last_done_id = id
                            util.log("inbox skip stale id=" .. tostring(id))
                            save_seq()
                        else
                            ran = true
                            local call_ok, call_err = pcall(on_line, obj)
                            if not call_ok then
                                util.log("inbox handler failed id=" .. tostring(id) .. " " .. tostring(call_err))
                            end
                            if id > seq.last_done_id then seq.last_done_id = id end
                            save_seq()
                        end
                    end
                end
            end
        end

        local cap = config.inbox_cap_bytes or 1048576
        if size > cap then
            local keep = false
            start_at = 1
            while start_at <= #text do
                local nl = text:find("\n", start_at, true)
                if not nl then break end
                local line = text:sub(start_at, nl - 1)
                start_at = nl + 1
                local quick = tonumber(line:match('^{"v":%d+,"id":(%d+),'))
                local ok, obj
                if quick then ok, obj = true, { id = quick } else ok, obj = pcall(M.decode, line) end
                local id = ok and type(obj) == "table" and tonumber(obj.id) or nil
                if id and id > seq.last_done_id then
                    keep = true
                    break
                end
            end
            if not keep then
                local cleared = io.open(inbox_path, "wb")
                if cleared then
                    cleared:close()
                    inbox_size = 0
                    util.log("inbox truncated")
                end
            else
                pending_ids = true
            end
        end
        return ran, pending_ids
    end

    load_seq()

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
