// XZX-46: crane spotting, pure logic (no DOM). Anthony runs the crane himself; this only drives the train so the
// next car that takes the crane's cargo stops at the crane. Used by loaders-ui.js (window.RailLoaders) and the
// Node tests. Units: game centimetres and m/s inside; the UI shows feet and mph.
//
// How a spot is found: a crane stands 4-5 m beside its track, so the foot of the perpendicular from the crane to
// the track (route.js snap) is where the car must stand, moved by a per-loader bias that "Calibrate here" learns.
// Each car's distance to that spot along the track comes from one track walk (route.js walkFrom, switches as set
// now) from the car nearest the spot, plus the train's own chain offsets (car centre to car centre, the same
// polyline the autopilot drives). A move is an ordinary auto-stop: the routed-end car is sent the move distance
// ahead along the track, so the route runs past the spot by the chosen car's offset from the routed end, and the
// whole XZX-45 dispatch payload (switches, pieces) goes along: switches are lined as the train approaches and a
// section another train holds makes it hold short. Moves go only the way the reverser points.
(function (root) {
    "use strict";
    var CM_PER_FT = 30.48;
    var SPOT_TOL_CM = 150;        // stop zone; a car within this of the spot counts as spotted
    var SPOT_MPH = 2.7;           // top speed of a spotting move
    var CAP_CM = 3000;            // one move is at most 30 m (about 98 ft)
    var FOOT_MAX_CM = 1500;       // a crane further than 15 m from any track has "no track near this loader"
    var STOPPED_MS = 0.15;        // "stopped" for the Move next car button
    var MIN_REVERSER = 0.1;
    var BIAS_MAX_CM = 1500;

    function Rt() { return root && root.RailRoute ? root.RailRoute : (typeof require === "function" ? require("./route.js") : null); }
    function Ap() { return root && root.RailAutopilot ? root.RailAutopilot : (typeof require === "function" ? require("./autopilot.js") : null); }
    function num(v) { var n = typeof v === "string" && v.trim() === "" ? NaN : Number(v); return v != null && isFinite(n) ? n : null; }
    function up(id) { return id == null ? "" : String(id).toUpperCase(); }
    function d2(a, b) { return Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y)); }
    function hasPos(c) { return !!c && num(c.x) != null && num(c.y) != null; }
    function ft(cm) { return Math.round(Math.abs(cm) / CM_PER_FT).toLocaleString("en-US") + " ft"; }

    // ---- cargo names and colours ----
    var CARGO_COLORS = {
        Log: "#8b5a2b", Lumber: "#d9b26f", Beam: "#c27c3a", CordWood: "#a0522d", FireWood: "#b5651d", Coal: "#3a3a3a",
        IronOre: "#b7410e", RawIron: "#8a8f96", Rail: "#a7b4c2", SteelPipe: "#5c7a99", CrateTools: "#c9a227",
        OilBarrel: "#2f6f6f", CrudeOil: "#1a1a1a", SeedPallet: "#9acd32", StrawBale: "#e8d27a", Grain: "#f0d58c",
        Cattle: "#8b4513", Meat: "#c0392b", Water: "#3fa9f5", DrinkingWater: "#5cc8ff", Sand: "#e0c080",
        GoldOre: "#c9a43a", RefinedGold: "#ffd700", GoldIngot: "#ffcc33"
    };
    var CARGO_LABELS = { CordWood: "Cordwood", FireWood: "Firewood", IronOre: "Iron ore", RawIron: "Raw iron", SteelPipe: "Steel pipes",
        CrateTools: "Tool crates", OilBarrel: "Oil barrels", CrudeOil: "Crude oil", SeedPallet: "Seed pallets", StrawBale: "Straw bales",
        DrinkingWater: "Drinking water", GoldOre: "Gold ore", RefinedGold: "Refined gold", GoldIngot: "Gold ingots", Log: "Logs", Beam: "Beams", Rail: "Rails" };
    var SUPPLY_RE = /watertower|coaltower|woodrick|sandhouse|waterwell_loco/i;
    function cargoLabel(c) { return c == null ? "" : (CARGO_LABELS[c] || String(c)); }
    function cargoColor(c) { return CARGO_COLORS[c] || "#e0e0e0"; }

    // What a car takes when RRWorld does not say (older build): from the class / type name. A guess only.
    var GUESS = [
        [/skeleton/i, ["Log"]],
        [/flatcar_logs/i, ["Log"]],
        [/cordwood/i, ["CordWood"]],
        [/bulkhead/i, ["CordWood", "OilBarrel", "StrawBale"]],
        [/stake/i, ["Lumber", "Beam", "RawIron", "Rail"]],
        [/hopper/i, ["Coal", "IronOre"]],
        [/tank/i, ["CrudeOil"]],
        [/water/i, ["Water"]],
        [/flatcar/i, ["Log", "SteelPipe"]]
    ];
    function guessLoadable(car) {
        var name = String((car && (car["class"] || car.type)) || "");
        for (var i = 0; i < GUESS.length; i++) if (GUESS[i][0].test(name)) return GUESS[i][1].slice();
        return [];
    }
    function isFreightCar(car) { return !!car && !car.loco && !car.is_tender; }
    function loadableOf(car) {
        if (car && Array.isArray(car.loadable) && car.loadable.length) return { list: car.loadable.slice(), guess: false };
        return { list: guessLoadable(car), guess: true };
    }
    // Does this car take this cargo now? A car with a load is locked to that cargo until it is empty.
    function accepts(car, cargo) {
        if (!isFreightCar(car)) return { ok: false, why: "not a freight car" };
        var cur = car.freight_type, amt = num(car.freight_amount);
        if (cur && cur !== "None" && (amt == null || amt > 0)) {
            return cur === cargo ? { ok: true, locked: true } : { ok: false, why: "loaded with " + cargoLabel(cur) };
        }
        var L = loadableOf(car);
        if (L.list.indexOf(cargo) >= 0) return { ok: true, guess: L.guess };
        return { ok: false, guess: L.guess, why: L.list.length ? "takes " + L.list.map(cargoLabel).join(", ") : "takes no cargo we know of" };
    }
    function capOf(car, cargo) {
        var c = car && car.caps && num(car.caps[cargo]);
        if (c != null && c > 0) return c;
        if (car && car.freight_type === cargo && num(car.freight_max) > 0) return num(car.freight_max);
        return null;
    }
    // XZX-59: a car counts as full at or near its capacity (within FULL_FRAC, at least FULL_MIN units), because a
    // crane often stops a hair under the cap. seen = the session's highest load seen for this car (optional): used
    // when the live amount reads lower (older snapshot), so a car once seen full is not picked again.
    var FULL_FRAC = 0.02, FULL_MIN = 0.05;
    function nearCap(amt, cap) { return amt != null && cap != null && cap > 0 && amt >= cap - Math.max(FULL_MIN, cap * FULL_FRAC); }
    // { full: true/false, amount, cap }: full only when both the load and the capacity are known.
    function fullness(car, cargo, seen) {
        var amt = num(car && car.freight_amount), cap = capOf(car, cargo);
        var same = car && (car.freight_type === cargo || !car.freight_type || car.freight_type === "None" || amt === 0);
        var sn = num(seen);
        if (sn != null && (amt == null || sn > amt) && same) amt = sn;
        return { full: !!(same && nearCap(amt, cap)), amount: amt == null ? null : amt, cap: cap };
    }
    function seenOf(o, car) {
        var m = o && o.seen;
        if (!m || !car) return null;
        var v = m[up(car.id)];
        return v == null ? m[car.id] : v;
    }
    function isFull(o, car, cargo) { return fullness(car, cargo, seenOf(o, car)).full; }


    // ---- XZX-64: unload points ------------------------------------------------------------------
    // An industry's input (educt) storages take cargo off cars. RRWorld XZX-64 exports each educt storage's position
    // (x/y/z, yaw) and its FreightReceiver's (rx/ry/rz) when it has one; an older export has neither, and the
    // industry's educts are then shown together at the industry position (approx), where "Calibrate here" can move
    // the spot onto the track. Supply points (water towers, coal tower, wood rick, sand house) are left out, as for
    // loaders. Unload points are loader-shaped ({ key, kind: "unload", x, y, cargos, label, ... }) so the spotting
    // maths (foot, spot, locate, travel order, moves) is shared; only which cars count and the wording differ.
    function isUnload(site) { return !!site && site.kind === "unload"; }
    function siteWord(site) { return isUnload(site) ? "unload point" : "loader"; }
    function unloadersFrom(world) {
        var out = [];
        ((world && world.industries) || []).forEach(function (ind) {
            if (!ind || SUPPLY_RE.test(String(ind.type || ""))) return;
            var name = ind.name || String(ind.type || "Industry").replace(/^BP_/i, "").replace(/_C$/, "");
            var eds = (ind.storages || []).filter(function (st) { return st && st.role === "educt"; });
            if (!eds.length) return;
            var placed = [], loose = [];
            eds.forEach(function (st) {
                var holds = (Array.isArray(st.holds) && st.holds.length ? st.holds : (st.type && st.type !== "None" ? [st.type] : []))
                    .filter(function (c) { return c && c !== "None"; });
                var rx = num(st.rx), ry = num(st.ry), sx = num(st.x), sy = num(st.y);
                var cr = (st.cranes || []).filter(function (c) { return c && hasPos(c); })[0];
                var p = null;
                if (rx != null && ry != null) p = { x: rx, y: ry, z: num(st.rz) || 0, from: "receiver" };
                else if (cr) p = { x: num(cr.x), y: num(cr.y), z: num(cr.z) || 0, from: "crane" };
                else if (sx != null && sy != null) p = { x: sx, y: sy, z: num(st.z) || 0, from: "storage" };
                var row = { st: st, holds: holds, p: p };
                if (p) placed.push(row); else loose.push(row);
            });
            var rows = placed.slice();
            if (loose.length && hasPos(ind)) {
                var holds = [];
                loose.forEach(function (r) { r.holds.forEach(function (c) { if (holds.indexOf(c) < 0) holds.push(c); }); });
                rows.push({ st: loose[0].st, sts: loose.map(function (r) { return r.st; }), holds: holds,
                    p: { x: num(ind.x), y: num(ind.y), z: num(ind.z) || 0, from: "industry" }, approx: true });
            }
            var per = {};
            rows.forEach(function (r) {
                var pk = r.approx ? "approx" : keyOf(r.p);
                // two educt storages exported at the same spot become one unload point taking both cargo lists
                var same = out.filter(function (o) { return o.u && o.ind === ind && o.posKey === pk; })[0];
                if (same) {
                    r.holds.forEach(function (c) { if (same.r.holds.indexOf(c) < 0) same.r.holds.push(c); });
                    if (!same.r.sts) same.r.sts = [same.r.st];
                    (r.sts || [r.st]).forEach(function (st) { if (same.r.sts.indexOf(st) < 0) same.r.sts.push(st); });
                    return;
                }
                per[pk] = (per[pk] || 0) + 1;
                out.push({ u: true, ind: ind, name: name, r: r, posKey: pk });
            });
            var mine = out.filter(function (o) { return o.u && o.ind === ind; });
            mine.forEach(function (o, k) {
                var r = o.r, sts = r.sts || [r.st];
                var amount = 0, max = 0, known = false, unlimited = false;
                sts.forEach(function (st) {
                    if (num(st.amount) != null) { amount += num(st.amount); known = true; }
                    if (num(st.max) != null) max += num(st.max);
                    if (st.unlimited === true) unlimited = true;
                });
                var u = {
                    id: r.st.id != null ? r.st.id : ind.id, key: "u:" + (r.st.id != null && !r.approx ? String(r.st.id) : String(ind.id) + ":" + o.posKey),
                    kind: "unload", cls: "", cargo: r.holds[0] || null, cargos: r.holds.slice(),
                    x: r.p.x, y: r.p.y, z: r.p.z, yaw: num(r.st.yaw), spotFrom: r.p.from, approx: !!r.approx,
                    industryId: ind.id, industryName: name, storageIds: sts.map(function (st) { return st.id; }),
                    stock: { amount: known ? amount : null, max: max || null, unlimited: unlimited, role: "educt" },
                    label: ""
                };
                // the key must survive a game restart (object ids do not): position to the metre, like loaders
                u.key = "u:" + keyOf(r.p) + (r.approx ? ":i" : "");
                out[out.indexOf(o)] = u;
            });
            var us = out.filter(function (u) { return !u.u && u.industryId === ind.id && u.kind === "unload"; });
            us.forEach(function (u, k) {
                u.label = name + " unload point" + (us.length > 1 ? " " + String.fromCharCode(65 + k) : "");
            });
        });
        return out.filter(function (u) { return !u.u; });
    }
    function cargosText(u) {
        var c = (u && u.cargos) || [];
        return c.length ? c.map(cargoLabel).join(", ") : "any cargo";
    }
    function cargoOf(car) {
        var cur = car && car.freight_type, amt = num(car && car.freight_amount);
        if (!cur || cur === "None") return null;
        if (amt != null && amt <= 0) return null;
        return cur;
    }
    // Lowest load seen for this car in the session (unload sessions remember the lowest), or null.
    function seenLowOf(o, car) {
        var m = o && o.seenLow;
        if (!m || !car) return null;
        var v = m[up(car.id)];
        return num(v == null ? m[car.id] : v);
    }
    // { empty, amount, cap }: empty when the car carries nothing, or at most 2% of its capacity (at least 0.05).
    function emptiness(car, seenLow) {
        var amt = num(car && car.freight_amount), cur = cargoOf(car);
        var cap = cur ? capOf(car, cur) : num(car && car.freight_max);
        var sn = num(seenLow);
        if (sn != null && (amt == null || sn < amt)) amt = sn;
        if (sn != null && sn <= 0) return { empty: true, amount: 0, cap: cap };
        if (!cur && (amt == null || amt <= 0)) return { empty: true, amount: amt, cap: cap };
        if (amt != null && amt <= 0) return { empty: true, amount: amt, cap: cap };
        if (amt != null && cap != null && cap > 0 && amt <= Math.max(FULL_MIN, cap * FULL_FRAC)) return { empty: true, amount: amt, cap: cap };
        return { empty: false, amount: amt, cap: cap };
    }
    // Does this car belong to this unload point's run? It carries cargo the point takes (any cargo when the point
    // lists none), or it was seen carrying such cargo in this session and is empty now (so it still counts).
    function unloadMatch(o, site, car) {
        if (!isFreightCar(car)) return false;
        var list = (site && site.cargos) || [];
        var cur = cargoOf(car);
        if (cur) return !list.length || list.indexOf(cur) >= 0;
        var had = o && o.hadCargo;
        var h = had ? (had[up(car.id)] != null ? had[up(car.id)] : had[car.id]) : null;
        if (h == null) return false;
        return !list.length || list.indexOf(h) >= 0;
    }
    function isEmptyCar(o, car) { return emptiness(car, seenLowOf(o, car)).empty; }

    // ---- loaders from world.json ----
    function stockOf(st) {
        if (!st) return null;
        return { amount: num(st.amount), max: num(st.max), unlimited: st.unlimited === true, role: st.role || "" };
    }
    // Every crane of every industry: { id, key, cls, cargo, x, y, z, yaw, working, loadCap, loadCapMax, rayFwd,
    // industryId, industryName, stock: { amount, max, unlimited, role }, label }
    function loadersFrom(world) {
        var out = [];
        ((world && world.industries) || []).forEach(function (ind) {
            if (!ind) return;
            var name = ind.name || String(ind.type || "Industry").replace(/^BP_/i, "").replace(/_C$/, "");
            var seen = {}, per = {};
            var rows = [];
            (ind.storages || []).forEach(function (st) {
                (st && st.cranes || []).forEach(function (cr) {
                    if (!cr || cr.id == null || seen[cr.id] || !hasPos(cr)) return;
                    seen[cr.id] = true;
                    rows.push({ cr: cr, st: st });
                });
            });
            (ind.cranes || []).forEach(function (cr) {
                if (!cr || cr.id == null || seen[cr.id] || !hasPos(cr)) return;
                seen[cr.id] = true;
                rows.push({ cr: cr, st: null });
            });
            // XZX-49: chutes (coal mine, iron ore mine, ...) load cars too. Loco supply points (water towers, coal
            // tower, wood rick, sand house) fill tenders, not cars, so they are left out.
            if (!SUPPLY_RE.test(String(ind.type || ""))) {
                var stById = {};
                (ind.storages || []).forEach(function (st) { if (st && st.id != null) stById[st.id] = st; });
                var chutes = [];
                (ind.storages || []).forEach(function (st) { (st && st.chutes || []).forEach(function (c) { chutes.push({ c: c, st: st }); }); });
                (ind.chutes || []).forEach(function (c) { chutes.push({ c: c, st: null }); });
                chutes.forEach(function (o) {
                    var c = o.c;
                    if (!c || c.id == null || seen[c.id] || !hasPos(c)) return;
                    var st = o.st || (c.storage_id != null ? stById[c.storage_id] : null) || null;
                    if (st && st.role && st.role !== "product") return;
                    seen[c.id] = true;
                    rows.push({ cr: c, st: st, chute: true });
                });
            }
            rows.forEach(function (r) {
                var cargo = r.cr.freight_type && r.cr.freight_type !== "None" ? r.cr.freight_type : (r.st && r.st.type) || null;
                var pk = (r.chute ? "c:" : "k:") + cargo;
                per[pk] = (per[pk] || 0) + 1;
                r.n = per[pk];
                r.pk = pk;
                r.cargo = cargo;
            });
            rows.forEach(function (r) {
                var cr = r.cr;
                var many = per[r.pk] > 1;
                var p = r.chute ? chuteSpot(cr) : { x: num(cr.x), y: num(cr.y), z: num(cr.z) || 0, from: "crane" };
                out.push({
                    id: cr.id, key: keyOf(cr), kind: r.chute ? "chute" : "crane", cls: cr["class"] || "", cargo: r.cargo,
                    x: p.x, y: p.y, z: p.z, yaw: num(cr.yaw), spotFrom: p.from,
                    working: r.chute ? cr.loading === true : cr.working === true,
                    loadCap: num(cr.load_cap), loadCapMax: num(cr.load_cap_max), rayFwd: num(cr.ray_fwd_cm),
                    aimable: r.chute ? cr.aim_yaw === true : false,
                    industryId: ind.id, industryName: name, stock: stockOf(r.st),
                    label: name + " " + cargoLabel(r.cargo).toLowerCase() + (r.chute ? " chute" : " crane") + (many ? " " + String.fromCharCode(64 + r.n) : "")
                });
            });
        });
        return out;
    }
    // XZX-49: where a chute drops its load. A fixed chute: the spout (EndLocationMeshComp) as the export read it.
    // A chute that can swing (bEnableYaw): its base, because the spout is wherever the last player left it; the base
    // projected onto the track is the neutral point (calibrate per chute if the spout lands elsewhere).
    function chuteSpot(c) {
        var sx = num(c.spout_x), sy = num(c.spout_y);
        if (c.aim_yaw !== true && sx != null && sy != null) return { x: sx, y: sy, z: num(c.spout_z) || 0, from: "spout" };
        return { x: num(c.x), y: num(c.y), z: num(c.z) || 0, from: "base" };
    }
    // A key that survives a game restart (object ids do not): the crane position to the metre.
    function keyOf(p) { return Math.round(Number(p.x) / 100) + "," + Math.round(Number(p.y) / 100); }
    // "logs" / "logs or coal" / "the cargo it takes" for unload messages
    function unloadWord(site) {
        var c = (site && site.cargos) || [];
        if (!c.length) return "cargo";
        return c.map(function (x) { return cargoLabel(x).toLowerCase(); }).join(" or ");
    }
    function stockWarning(loader) {
        var s = loader && loader.stock;
        if (!s || s.unlimited || s.amount == null) return "";
        if (isUnload(loader)) {
            if (s.max != null && s.max > 0 && s.amount >= s.max) return loader.industryName + " input storage is full (" + s.amount + " of " + s.max + "); it may not take more.";
            return "";
        }
        if (s.amount <= 0) return "No " + cargoLabel(loader.cargo).toLowerCase() + " in stock at " + loader.industryName + ".";
        return "";
    }

    // ---- geometry ----
    // Foot of the perpendicular from the crane on the nearest track: a snapped spot, or null (no track near).
    function footOf(graph, loader, stateOf) {
        var R = Rt();
        if (!graph || !loader || loader.x == null) return null;
        var s = R.snap(graph, loader.x, loader.y, { maxDist: FOOT_MAX_CM, stateOf: stateOf });
        return s || null;
    }
    // The spot itself: the foot moved along the track by the loader's bias (+ = along the track's +t).
    function spotOf(graph, foot, biasCm, stateOf) {
        var b = num(biasCm) || 0;
        if (!foot || Math.abs(b) < 1) return foot;
        var w = Rt().walkFrom(graph, foot, b > 0 ? 1 : -1, Math.min(Math.abs(b), BIAS_MAX_CM), stateOf);
        return w && w.end ? w.end : foot;
    }
    // Cumulative distance from cars[0] along the train (car centre to car centre).
    function chainOffsets(cars) {
        var off = [0];
        for (var i = 1; i < cars.length; i++) off.push(off[i - 1] + (hasPos(cars[i]) && hasPos(cars[i - 1]) ? d2(cars[i], cars[i - 1]) : 0));
        return off;
    }
    // Unit direction of travel at car k (cars in travel order: cars[0] leads).
    function headingAt(cars, k) {
        var a, b;
        if (k > 0) { a = cars[k - 1]; b = cars[k]; }
        else if (cars.length > 1) { a = cars[0]; b = cars[1]; }
        else return null;
        if (!hasPos(a) || !hasPos(b)) return null;
        var hx = a.x - b.x, hy = a.y - b.y, h = Math.sqrt(hx * hx + hy * hy);
        return h > 1 ? { x: hx / h, y: hy / h } : null;
    }
    function dirAt(graph, spot, h) {
        var tg = Rt().tangentAt(graph, spot);
        return tg.x * h.x + tg.y * h.y >= 0 ? 1 : -1;
    }

    // The train in the order it will move: cars[0] is the end the train moves toward. The reverser moves a loco
    // toward its CoupledCarFront end when positive (XZX-37 assumption; see TEST_CHECKLIST).
    function travelOrder(consistCars, loco) {
        var cars = (consistCars || []).filter(function (c) { return !!c; });
        if (!loco) return { error: "No locomotive in this train." };
        var rev = num(loco.reverser);
        if (rev == null || Math.abs(rev) < MIN_REVERSER) return { error: "The reverser is in neutral. Put it in gear the way the train should move, then press again.", reason: "neutral" };
        var li = -1, i;
        for (i = 0; i < cars.length; i++) if (up(cars[i].id) === up(loco.id)) { li = i; break; }
        if (li < 0) return { error: "The locomotive is not in this train." };
        var idx = function (id) { if (id == null) return -1; for (var k = 0; k < cars.length; k++) if (up(cars[k].id) === up(id)) return k; return -1; };
        var lowIsFront = null, f = idx(loco.coupled_front), r = idx(loco.coupled_rear);
        if (f >= 0) lowIsFront = f < li;
        else if (r >= 0) lowIsFront = r > li;
        else if (cars.length === 1) lowIsFront = true;
        if (lowIsFront == null) return { error: "Could not tell which way the locomotive faces." };
        var towardLow = rev > 0 ? lowIsFront : !lowIsFront;
        return { cars: towardLow ? cars.slice() : cars.slice().reverse(), rev: rev };
    }

    // Distance from each car to the spot along the track, + = the spot is ahead of the car (in cars' order).
    // o: { graph, stateOf, cars (ordered), spot } -> { L: [cm], off, ref } or { error }
    function locate(o) {
        var R = Rt(), cars = o.cars || [], spot = o.spot;
        if (!cars.length) return { error: "Train not in the current snapshot." };
        if (!spot) return { error: "No track near this spot." };
        var off = chainOffsets(cars), ref = -1, best = Infinity, i;
        for (i = 0; i < cars.length; i++) if (hasPos(cars[i])) { var dd = d2(cars[i], spot); if (dd < best) { best = dd; ref = i; } }
        if (ref < 0) return { error: "A car of the train has no position." };
        var h = headingAt(cars, ref);
        if (!h) return { error: "Need at least two cars with positions." };
        var sR = R.snap(o.graph, cars[ref].x, cars[ref].y, { maxDist: 800, stateOf: o.stateOf });
        if (!sR) return { error: "The train is not on the track." };
        var dir = dirAt(o.graph, sR, h);
        var range = off[off.length - 1] + CAP_CM + 3000;
        var Lref = null;
        var fw = R.walkFrom(o.graph, sR, dir, range, o.stateOf, spot);
        if (fw.hit) Lref = fw.length;
        else {
            var bw = R.walkFrom(o.graph, sR, -dir, range, o.stateOf, spot);
            if (bw.hit) Lref = -bw.length;
        }
        if (Lref == null) return { error: "This loader is not on this train's track (or it is more than " + ft(range) + " away). Bring the train onto the loader's track first." };
        var L = off.map(function (ok) { return Lref + ok - off[ref]; });
        return { L: L, off: off, ref: ref };
    }

    function trainIdSet(cars) { var s = {}; (cars || []).forEach(function (c) { if (c) s[up(c.id)] = true; }); return s; }
    // A section another train holds (world.dispatch) that the path uses: its holder id, or null.
    function reservedBy(world, pathIds, mine) {
        var d = world && world.dispatch;
        if (!d || !Array.isArray(d.sections)) return null;
        var want = {};
        (pathIds || []).forEach(function (id) { want[up(id)] = true; });
        for (var i = 0; i < d.sections.length; i++) {
            var s = d.sections[i];
            if (!s || s.holder == null || mine[up(s.holder)]) continue;
            if ((s.pieces || []).some(function (p) { return want[up(p)]; })) return s.holder;
        }
        return null;
    }

    // XZX-59: the car actually under this loader now: the accepting car nearest the spot within the stop zone.
    // Worked out afresh every call from the live positions, so a car that swapped in is the one reported.
    function underIndex(cars, acc, L, tol) {
        var spotted = -1;
        acc.forEach(function (i) { if (Math.abs(L[i]) <= tol && (spotted < 0 || Math.abs(L[i]) < Math.abs(L[spotted]))) spotted = i; });
        return spotted;
    }

    // Which car goes next and how far. o: { world, graph, stateOf, idFor, loader, loco, consist (cars),
    //   cargo, biasCm, mode: "first" | "next", nameOf } -> plan or { error } / { done } / { already }
    function plan(o) {
        var R = Rt();
        var unl = isUnload(o.loader);
        var cargo = o.cargo || (o.loader && o.loader.cargo);
        if (!unl && !cargo) return { error: "This loader has no cargo type." };
        var foot = footOf(o.graph, o.loader, o.stateOf);
        if (!foot) return { error: "No track near this " + siteWord(o.loader) + ".", noTrack: true };
        var to = travelOrder(o.consist, o.loco);
        if (to.error) return { error: to.error };
        var cars = to.cars;
        var spot = spotOf(o.graph, foot, o.biasCm, o.stateOf);
        var loc = locate({ graph: o.graph, stateOf: o.stateOf, cars: cars, spot: spot });
        if (loc.error) return { error: loc.error };
        var L = loc.L, tol = SPOT_TOL_CM;
        var acc = [], cand = [], fullN = 0;
        cars.forEach(function (c, i) {
            if (unl) {
                if (!unloadMatch(o, o.loader, c)) return;
                acc.push(i);
                if (isEmptyCar(o, c)) fullN++; else cand.push(i);
                return;
            }
            var a = accepts(c, cargo);
            if (!a.ok) return;
            acc.push(i);
            if (isFull(o, c, cargo)) fullN++; else cand.push(i);
        });
        var n = acc.length;
        var label = unl ? unloadWord(o.loader) : cargoLabel(cargo).toLowerCase();
        if (!n) return { done: true, reason: "no_match", text: "No matching car: no car in this train " + (unl ? "carries " : "takes ") + label + ".", cars: cars, L: L, n: 0 };
        var spotted = underIndex(cars, acc, L, tol);
        var allFull = function () {
            return { done: true, reason: "all_full", allFull: true, cars: cars, L: L, n: n,
                text: "All " + n + (n === 1 ? " car is" : " cars are") + (unl ? " empty." : " full.") };
        };
        var pick = -1;
        if (!cand.length) return allFull();
        if (o.mode === "first") {
            cand.forEach(function (i) { if (L[i] >= -tol && (pick < 0 || L[i] < L[pick])) pick = i; });
            if (pick >= 0 && Math.abs(L[pick]) <= tol) {
                return { already: true, car: cars[pick], index: pick, k: acc.indexOf(pick) + 1, n: n, cars: cars, L: L,
                    text: "Car " + (acc.indexOf(pick) + 1) + " of " + n + " is already at " + o.loader.label + "." };
            }
        } else {
            // next car ahead of the one under this loader (or, with none there, the nearest one ahead of the spot)
            cand.forEach(function (i) { if (i !== spotted && L[i] > tol && (pick < 0 || L[i] < L[pick])) pick = i; });
        }
        if (pick < 0) {
            var behind = cand.filter(function (i) { return i !== spotted && L[i] < -tol; });
            if (behind.length) return { error: "Wrong direction: the next car that " + (unl ? "carries " : "takes ") + label + " is " + ft(Math.min.apply(null, behind.map(function (i) { return L[i]; }))) +
                " behind the " + siteWord(o.loader) + " (past it). Flip the reverser, then press again.", flip: true, reason: "direction" };
            if (spotted >= 0 && !(unl ? isEmptyCar(o, cars[spotted]) : isFull(o, cars[spotted], cargo))) return { done: true, reason: "last", lastOpen: true, cars: cars, L: L, n: n,
                text: "Car " + (acc.indexOf(spotted) + 1) + " of " + n + " at " + o.loader.label + " is the last car to " + (unl ? "unload" : "load") + " here; no next car that " + (unl ? "carries " : "takes ") + label + " is left." };
            if (!fullN) return { done: true, reason: "no_match", text: "No matching car left for " + label + ".", cars: cars, L: L, n: n };
            return allFull();
        }
        var move = Math.min(L[pick], CAP_CM), capped = L[pick] > CAP_CM;
        // the routed end walks ahead by the move distance, along the switches as set now
        var lead = cars[0], h0 = headingAt(cars, 0);
        var s0 = R.snap(o.graph, lead.x, lead.y, { maxDist: 3000, stateOf: o.stateOf });
        if (!s0 || !h0) return { error: "The train is not on the track." };
        var w = R.walkFrom(o.graph, s0, dirAt(o.graph, s0, h0), move, o.stateOf);
        if (w.deadEnd || w.length < move - 5) return { error: "The track ends " + ft(w.length) + " ahead of the train; there is no room to pull that car up to the " + siteWord(o.loader) + "." };
        var res = R.routeFrom(o.graph, { x: lead.x, y: lead.y, hx: h0.x, hy: h0.y }, w.end, { stateOf: o.stateOf, allowReverse: false, maxSnap: 3000 });
        if (!res || res.error) return { error: "Could not trace the track ahead (" + (res && res.error || "no path") + ")." };
        if (Math.abs(res.length - move) > 300) return { error: "Could not trace a clean path ahead of the train (check the switches ahead)." };
        var holder = reservedBy(o.world, R.trackIds(res), trainIdSet(cars));
        if (holder != null) return { error: "The track ahead is reserved for " + (o.nameOf ? o.nameOf(holder) : holder) + "; wait until it clears, then press again.", reserved: holder };
        var route = { trainId: o.loco.id, flip: false, dest: { x: w.end.x, y: w.end.y, spot: res.dest }, result: res,
            plan: R.switchPlan(res, o.stateOf, o.idFor), profile: R.gradeProfile(o.graph, res, {}), lineAhead: true, spotting: true };
        return { route: route, cars: cars, loco: o.loco, car: cars[pick], index: pick, k: acc.indexOf(pick) + 1, n: n,
            underId: spotted >= 0 ? cars[spotted].id : null,
            moveCm: move, capped: capped, toSpotCm: L[pick], L: L, spot: spot, cargo: cargo };
    }

    // The auto-stop command for a spotting move. o: plan() input plus { dispatch, holdPressure, autopilotActive, speedMs }
    function buildSpot(o) {
        var A = Ap();
        var loco = o.loco;
        if (!loco || !loco.loco) return { error: "No locomotive in this train." };
        var v = num(loco.speed);
        if (v != null && Math.abs(v) >= STOPPED_MS) return { error: "Stop the train first." };
        if (o.autopilotActive) return { error: "The autopilot is driving this train; wait until it stops." };
        var p = plan(o);
        if (p.error || p.done || p.already) return p;
        var built = A.buildAutoStop({ route: p.route, cars: p.cars, loco: loco, targetMs: A.mphToMs(SPOT_MPH), tolCm: SPOT_TOL_CM,
            holdPressure: o.holdPressure, dispatch: !!o.dispatch, lineAhead: true });
        if (built.error) return { error: built.error };
        return { args: built.args, plan: p, stopCm: built.stopCm,
            text: (p.capped ? "Moving " + ft(p.moveCm) + " toward car " : "Spotting car ") + p.k + " of " + p.n + " at " + o.loader.label +
                (p.capped ? " (it is " + ft(p.toSpotCm) + " away; press again after this move)" : " (" + ft(p.moveCm) + ")") };
    }

    // Live status for the panel. o: { graph, stateOf, loader, consist, loco, cargo, biasCm, seen }
    // -> { text, cls, spottedId, k, n, full, allFull } ("Car k of n at <loader>", "Car k is full", "All n cars are full", ...)
    // XZX-59: the car under the loader is worked out from the live positions on every call.
    function status(o) {
        var unl = isUnload(o.loader);
        var cargo = o.cargo || (o.loader && o.loader.cargo);
        var foot = footOf(o.graph, o.loader, o.stateOf);
        if (!foot) return { text: "No track near this " + siteWord(o.loader) + ".", cls: "warn", noTrack: true };
        var to = travelOrder(o.consist, o.loco);
        var cars = to.error ? (o.consist || []).slice() : to.cars;
        var loc = locate({ graph: o.graph, stateOf: o.stateOf, cars: cars, spot: spotOf(o.graph, foot, o.biasCm, o.stateOf) });
        if (loc.error) return { text: loc.error, cls: "warn" };
        var acc = [], open = 0, fullN = 0;
        cars.forEach(function (c, i) {
            if (unl) {
                if (!unloadMatch(o, o.loader, c)) return;
                acc.push(i);
                if (isEmptyCar(o, c)) fullN++; else open++;
                return;
            }
            if (!accepts(c, cargo).ok) return;
            acc.push(i);
            if (isFull(o, c, cargo)) fullN++; else open++;
        });
        var spotted = underIndex(cars, acc, loc.L, SPOT_TOL_CM);
        var n = acc.length, label = unl ? unloadWord(o.loader) : cargoLabel(cargo).toLowerCase();
        if (!n) return { text: "No matching car: no car in this train " + (unl ? "carries " : "takes ") + label + ".", cls: "warn", n: 0, reason: "no_match" };
        if (!open) return { text: "All " + n + " car" + (n === 1 ? " is" : "s are") + (unl ? " empty" : " full"), cls: "done", n: n, fullN: fullN, allFull: true,
            spottedId: spotted >= 0 ? cars[spotted].id : null };
        if (spotted >= 0) {
            var k = acc.indexOf(spotted) + 1;
            if (unl) {
                var e = emptiness(cars[spotted], seenLowOf(o, cars[spotted]));
                var carried = cargoOf(cars[spotted]);
                var amtTxt = e.amount != null ? " (" + (carried ? cargoLabel(carried) + " " : "") + e.amount + (e.cap != null ? " of " + e.cap : "") + ")" : "";
                if (e.empty) return { text: "Car " + k + " is empty" + (e.amount != null && e.cap != null ? " (" + e.amount + " of " + e.cap + ")" : "") +
                        " at " + o.loader.label + ". Press Move next car for the next loaded car.",
                    cls: "ok", spottedId: cars[spotted].id, k: k, n: n, full: true, empty: true, underId: cars[spotted].id };
                return { text: "Car " + k + " of " + n + " at " + o.loader.label + ", loaded" + amtTxt,
                    cls: "ok", spottedId: cars[spotted].id, k: k, n: n, full: false, underId: cars[spotted].id, amount: e.amount };
            }
            var f = fullness(cars[spotted], cargo, seenOf(o, cars[spotted]));
            if (f.full) return { text: "Car " + k + " is full" + (f.amount != null && f.cap != null ? " (" + f.amount + " of " + f.cap + ")" : "") +
                    " at " + o.loader.label + ". Press Move next car for the next car that is not full.",
                cls: "ok", spottedId: cars[spotted].id, k: k, n: n, full: true, underId: cars[spotted].id };
            return { text: "Car " + k + " of " + n + " at " + o.loader.label + (f.amount != null && f.cap != null ? " (" + f.amount + " of " + f.cap + ")" : ""),
                cls: "ok", spottedId: cars[spotted].id, k: k, n: n, full: false, underId: cars[spotted].id, amount: f.amount };
        }
        var near = -1;
        acc.forEach(function (i) { if (near < 0 || Math.abs(loc.L[i]) < Math.abs(loc.L[near])) near = i; });
        return { text: "No car at " + o.loader.label + " (nearest car that " + (unl ? "carries " : "takes ") + label + " is " + ft(loc.L[near]) + " away)", cls: "", n: n };
    }

    // "Calibrate here": the car nearest the loader's foot, stopped where the crane loads it, gives the bias.
    // -> { biasCm, car } or { error }
    function calibrate(o) {
        var R = Rt();
        var foot = footOf(o.graph, o.loader, o.stateOf);
        if (!foot) return { error: "No track near this " + siteWord(o.loader) + "." };
        var best = null, bd = Infinity;
        (o.consist || []).forEach(function (c) { if (isFreightCar(c) && hasPos(c)) { var dd = d2(c, foot); if (dd < bd) { bd = dd; best = c; } } });
        if (!best || bd > BIAS_MAX_CM) return { error: "Stop the car you just " + (isUnload(o.loader) ? "unloaded" : "loaded") + " at the " + siteWord(o.loader) + " first (no car within " + ft(BIAS_MAX_CM) + " of it)." };
        var cs = R.snap(o.graph, best.x, best.y, { maxDist: 800, stateOf: o.stateOf });
        if (!cs) return { error: "That car is not on the track." };
        var fw = R.walkFrom(o.graph, foot, 1, BIAS_MAX_CM, o.stateOf, cs);
        if (fw.hit) return { biasCm: Math.round(fw.length), car: best };
        var bw = R.walkFrom(o.graph, foot, -1, BIAS_MAX_CM, o.stateOf, cs);
        if (bw.hit) return { biasCm: -Math.round(bw.length), car: best };
        return { error: "That car is not on the " + siteWord(o.loader) + "'s track." };
    }

    // ---- per-loader bias, kept in map settings (localStorage), keyed by the loader position ----
    var BIAS_KEY = "raillink-spot-bias";
    function readBiases(store) {
        try { var v = JSON.parse((store || {}).getItem ? store.getItem(BIAS_KEY) || "{}" : "{}"); return v && typeof v === "object" ? v : {}; } catch (e) { return {}; }
    }
    function biasFor(store, loader) { var b = num(readBiases(store)[loader && loader.key]); return b == null ? 0 : b; }
    function saveBias(store, loader, cm) {
        var all = readBiases(store);
        if (cm == null) delete all[loader.key]; else all[loader.key] = Math.round(cm);
        try { store.setItem(BIAS_KEY, JSON.stringify(all)); } catch (e) { /* private mode */ }
        return all;
    }

    var api = {
        CM_PER_FT: CM_PER_FT, SPOT_TOL_CM: SPOT_TOL_CM, SPOT_MPH: SPOT_MPH, CAP_CM: CAP_CM, FOOT_MAX_CM: FOOT_MAX_CM, STOPPED_MS: STOPPED_MS,
        cargoLabel: cargoLabel, cargoColor: cargoColor, guessLoadable: guessLoadable, loadableOf: loadableOf, accepts: accepts, capOf: capOf,
        fullness: fullness, nearCap: nearCap, loadersFrom: loadersFrom, keyOf: keyOf, stockWarning: stockWarning, footOf: footOf, spotOf: spotOf,
        chainOffsets: chainOffsets, headingAt: headingAt, travelOrder: travelOrder, locate: locate, reservedBy: reservedBy,
        plan: plan, buildSpot: buildSpot, status: status, calibrate: calibrate,
        unloadersFrom: unloadersFrom, isUnload: isUnload, cargosText: cargosText, cargoOf: cargoOf, emptiness: emptiness,
        unloadMatch: unloadMatch, isEmptyCar: isEmptyCar, unloadWord: unloadWord,
        BIAS_KEY: BIAS_KEY, readBiases: readBiases, biasFor: biasFor, saveBias: saveBias, fmtFt: ft
    };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    if (root) root.RailLoaders = api;
})(typeof window !== "undefined" ? window : null);
