-- XZX-48: slow down for sharp curves (pure logic; no UE calls). Used by autopilot.lua.
-- The map works out the curves (RRMap/public/curve.js: the heading of the track pieces over a 20 m window, so the
-- known joint mismatches do not count) and sends them as rows { a_cm, b_cm, r_cm }: distance along the polyline the
-- autopilot follows, and the smallest radius in that stretch. A train engaged with its route gets them with the
-- engage (they work with the map closed); a cruise with no route gets the track ~1.5 km both ways around the loco
-- from an open map page ("curve_ahead", refreshed as the train moves).
-- Speed for a curve: v = sqrt(autopilot_curve_lat_accel x R) (1.0 m/s^2), never under autopilot_curve_min_ms
-- (5 mph), only for R < autopilot_curve_radius_max (300 m). The train is held to it from when its front reaches the
-- curve until its tail has left it, and brakes for it beforehand on the autopilot's braking estimate so the front
-- is at the curve speed at the curve. It only lowers the target speed; stops, holds, overrides work as before.
-- Cost: per engaged train with curves, a scan of the rows near the train each tick (no UE calls; the cruise-ahead
-- profile adds one position read per tick).
return function(config)
    local C = {}
    local MAX_ROWS = 400
    local function cfg(name, default)
        local v = config[name]
        if v == nil then return default end
        return v
    end
    local function num(v, default, lo, hi)
        v = tonumber(v)
        if v == nil or v ~= v then return default end
        if lo and v < lo then v = lo end
        if hi and v > hi then v = hi end
        return v
    end

    -- the numbers in force (config overrides, defaults here)
    function C.params()
        return {
            on = cfg("autopilot_curve_slowdown", true) ~= false,
            alat = num(cfg("autopilot_curve_lat_accel", 1.0), 1.0, 0.1, 10),
            rmax = num(cfg("autopilot_curve_radius_max", 300), 300, 0, 100000) * 100,
            vmin = num(cfg("autopilot_curve_min_ms", 2.2352), 2.2352, 0.5, 30),
            lead = num(cfg("autopilot_curve_lead_s", 3), 3, 0, 20),
            margin = num(cfg("autopilot_curve_margin_m", 15), 15, 0, 500) * 100,
            brake = num(cfg("autopilot_curve_brake_factor", 0.8), 0.8, 0.1, 1),
        }
    end

    -- speed (m/s) for a radius (cm), or nil when the curve is gentle enough to ignore
    function C.speed_for(r_cm, p)
        p = p or C.params()
        if not r_cm or r_cm >= p.rmax then return nil end
        return math.max(p.vmin, math.sqrt(p.alat * r_cm / 100))
    end

    -- rows { {a_cm, b_cm, r_cm}, ... } -> list of limited stretches { a, b, r, v } sorted by a (gentle ones dropped).
    -- nil -> empty list. Returns nil, why on malformed input.
    function C.parse(rows, p)
        p = p or C.params()
        local out = {}
        if rows == nil then return out end
        if type(rows) ~= "table" then return nil, "bad curve rows" end
        if #rows > MAX_ROWS then return nil, "too many curve rows" end
        for i = 1, #rows do
            local e = rows[i]
            if type(e) ~= "table" then return nil, "bad curve row " .. i end
            local a, b, r = tonumber(e[1]), tonumber(e[2]), tonumber(e[3])
            if not a or not b or not r or b < a or r <= 0 then return nil, "bad curve row " .. i end
            local v = C.speed_for(r, p)
            if v then out[#out + 1] = { a = a, b = b, r = r, v = v } end
        end
        table.sort(out, function(x, y) return x.a < y.a end)
        return out
    end

    -- The speed cap (m/s) for a train whose extent on the polyline is [lo, hi] (cm), moving toward higher along
    -- (dir 1) or lower (dir -1), at speed v (m/s), braking at decel (m/s^2).
    -- -> cap or nil, state ("limit" = in a curve, "slowing" = braking for one ahead), the curve's own speed
    function C.cap(segs, lo, hi, dir, v, decel, p)
        if not segs or #segs == 0 or not dir then return nil end
        p = p or C.params()
        local a = math.max(0.02, (decel or 0.15) * p.brake)
        local look = (v * v / (2 * a) + v * p.lead) * 100 + p.margin + 20000
        local best, state, seg_v = nil, nil, nil
        for i = 1, #segs do
            local s = segs[i]
            local c, st = nil, nil
            if s.b >= lo and s.a <= hi then
                c, st = s.v, "limit"
            else
                local dist
                if dir > 0 and s.a > hi then dist = s.a - hi
                elseif dir < 0 and s.b < lo then dist = lo - s.b end
                if dist and dist <= look then
                    local d_m = math.max(0, dist - v * p.lead * 100 - p.margin) / 100
                    c, st = math.sqrt(s.v * s.v + 2 * a * d_m), "slowing"
                end
            end
            if c and (best == nil or c < best) then best, state, seg_v = c, st, s.v end
            if dir > 0 and s.a > hi + look then break end
        end
        return best, state, seg_v
    end

    return C
end
