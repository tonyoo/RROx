// Industry stock & cargo board (XZX-34). Read-only: it only reads the world snapshot that map.js already
// polls (through the small P.board API at the end of map.js) and never sends a command, so it works the
// same for the host and for shared view / full sessions.
//
// The model builders (industryModel, cargoModel) are plain functions with no DOM, so
// RRMap/tests/industries_board.test.js can run them in Node on real or mock world.json data.
"use strict";
(function (root, factory) {
    var api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    else {
        root.RailLinkBoard = api;
        if (typeof document !== "undefined") api.boot(root);
    }
})(typeof self !== "undefined" ? self : this, function () {
    var LB_PER_KG = 2.20462;    // pounds are the only unit shown
    var MOVING_MPS = 0.2;       // same threshold the Lists panel uses for "moving"
    var NEAR_CM = 15000;        // a stopped car this close (150 m) to an industry counts as "at" it
    var LOW_FRAC = 0.25;        // an input below this is "low"
    var FULL_FRAC = 0.95;       // an output at or above this is "full"
    var SAME_SPOT_CM = 300;     // a facility this close to an industry is the same building

    // ---- helpers (the map passes its own; these are the fallbacks used in Node and tests) ----------
    function plain(value) {
        return String(value == null ? "" : value).replace(/<br\s*\/?>/gi, " ").replace(/[\r\n]+/g, " ").replace(/ +/g, " ").trim();
    }
    function words(name) {
        var t = plain(name).replace(/^BP_/i, "").replace(/_C$/, "").replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/ +/g, " ").trim();
        return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
    }
    function helpers(h) {
        h = h || {};
        return {
            labelOf: h.labelOf || plain,
            freightLabel: h.freightLabel || words,
            storageCargo: h.storageCargo || function (s) {
                var holds = ((s && s.holds) || []).filter(function (x) { return x && x !== "None"; });
                if (holds.length > 1) return holds.join("/");
                if (s && s.type && s.type !== "None") return String(s.type);
                return holds[0] || "";
            },
            frameTitle: h.frameTitle || function (f) {
                var base = plain(f.name) || words(f.type) || (f.loco ? "Locomotive" : "Car");
                var n = plain(f.number);
                return n && base.indexOf(n) < 0 ? base + " #" + n : base;
            }
        };
    }
    function cargoText(h, name) {
        return String(name || "").split("/").filter(Boolean).map(h.freightLabel).join(" / ");
    }
    function fmtNum(v) {
        var n = Number(v);
        if (!isFinite(n)) return "\u2014";
        return Math.abs(n) >= 100 ? Math.round(n).toLocaleString("en-US") : String(Math.round(n * 10) / 10);
    }
    function fmtLb(kg) {
        var lb = Math.round(Number(kg) * LB_PER_KG);
        return isFinite(lb) ? lb.toLocaleString("en-US") + " lb" : "";
    }
    function num(v) {
        var n = Number(v);
        return v != null && isFinite(n) ? n : 0;
    }

    // ---- industries --------------------------------------------------------------------------------
    // One line per role + cargo: two storages that hold the same cargo (CattleFarm, Woodrick) add up.
    function storageLines(stores, owner, h) {
        var by = {};
        var order = [];
        stores.forEach(function (s) {
            var role = s.role === "educt" ? "in" : (s.role === "product" ? "out" : "stored");
            var cargo = h.storageCargo(s, owner) || "";
            var key = role + "|" + cargo;
            var line = by[key];
            if (!line) {
                line = by[key] = { role: role, cargo: cargo, label: cargo ? cargoText(h, cargo) : "?", amount: 0, max: 0, unlimited: false, stores: 0 };
                order.push(key);
            }
            line.amount += num(s.amount);
            line.max += num(s.max);
            line.unlimited = line.unlimited || !!s.unlimited;
            line.stores += 1;
        });
        return order.map(function (k) {
            var l = by[k];
            l.frac = !l.unlimited && l.max > 0 ? Math.max(0, Math.min(1, l.amount / l.max)) : null;
            l.level = l.amount <= 0 ? "empty" : (l.frac != null && l.frac >= FULL_FRAC ? "full" : (l.frac != null && l.frac < LOW_FRAC ? "low" : "ok"));
            return l;
        });
    }
    function entryFor(item, stores, kind, h) {
        var lines = storageLines(stores, item, h);
        var inputs = lines.filter(function (l) { return l.role === "in"; });
        var outputs = lines.filter(function (l) { return l.role === "out"; });
        var stored = lines.filter(function (l) { return l.role === "stored"; });
        return {
            id: item.id,
            kind: kind,
            name: h.labelOf(item.name) || words(item.type || item["class"]) || "Industry",
            x: item.x, y: item.y,
            inputs: inputs,
            outputs: outputs,
            stored: stored,
            // needs: an input that is empty or low (unlimited inputs never need anything)
            needs: inputs.filter(function (l) { return !l.unlimited && (l.level === "empty" || l.level === "low"); }).map(function (l) { return l.label; }),
            ready: outputs.filter(function (l) { return l.amount > 0; }).map(function (l) { return l.label; }),
            full: outputs.filter(function (l) { return l.level === "full"; }).map(function (l) { return l.label; })
        };
    }
    // Every industry that reports storage, plus facilities (water, coal, sand, firewood stops) that are
    // not already an industry at the same spot. Industries with no storage (telegraph offices, engine
    // houses) are left out.
    function industryModel(world, h) {
        h = helpers(h);
        var out = [];
        var inds = (world && world.industries) || [];
        var seen = {};
        inds.forEach(function (it) {
            seen[it.id] = true;
            var stores = it.storages || [];
            if (stores.length) out.push(entryFor(it, stores, "industry", h));
        });
        ((world && world.facilities) || []).forEach(function (f) {
            if (seen[f.id] || f.x == null || f.y == null) return;
            if (inds.some(function (i) { return i.x != null && Math.hypot(i.x - f.x, i.y - f.y) < SAME_SPOT_CM; })) return;
            var stores = (f.stores || []).map(function (s) { return Object.assign({ role: "product" }, s); });
            if (stores.length) out.push(entryFor(f, stores, "facility", h));
        });
        out.sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true }) || String(a.id).localeCompare(String(b.id)); });
        return out;
    }
    function industryMatches(e, filter, q) {
        if (filter === "needs" && !e.needs.length) return false;
        if (filter === "ready" && !e.ready.length) return false;
        if (filter === "full" && !e.full.length) return false;
        if (q) {
            var hay = (e.name + " " + e.inputs.concat(e.outputs, e.stored).map(function (l) { return l.label + " " + l.cargo; }).join(" ")).toLowerCase();
            if (hay.indexOf(q) < 0) return false;
        }
        return true;
    }

    // ---- cargo -------------------------------------------------------------------------------------
    function isLoaded(f) {
        if (f.loco || f.is_tender) return false;
        var t = f.freight_type;
        if (t == null || t === "None") return false;
        return num(f.freight_amount) > 0 || num(f.freight_mass_kg) > 0;
    }
    function isMoving(f) {
        return f.speed != null && Math.abs(Number(f.speed)) > MOVING_MPS;
    }
    // Connected cars (coupled_front / coupled_rear), as ids of the component's first frame.
    function consistIds(frames) {
        var parent = {};
        frames.forEach(function (f) { parent[f.id] = f.id; });
        function find(a) {
            while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; }
            return a;
        }
        frames.forEach(function (f) {
            [f.coupled_front, f.coupled_rear].forEach(function (o) {
                if (o && parent[o] !== undefined) {
                    var a = find(f.id), b = find(o);
                    if (a !== b) parent[b] = a;
                }
            });
        });
        var map = {};
        frames.forEach(function (f) { map[f.id] = find(f.id); });
        return map;
    }
    function nearestIndustry(f, spots) {
        var best = null, bestD = NEAR_CM;
        spots.forEach(function (s) {
            if (s.x == null || s.y == null || f.x == null || f.y == null) return;
            var d = Math.hypot(Number(s.x) - Number(f.x), Number(s.y) - Number(f.y));
            if (d < bestD) { bestD = d; best = s; }
        });
        return best;
    }
    function cargoModel(world, h) {
        h = helpers(h);
        var frames = (world && world.frames) || [];
        var comp = consistIds(frames);
        var spots = industryModel(world, h).map(function (e) { return { id: e.id, name: e.name, kind: e.kind, x: e.x, y: e.y }; });
        var members = {};
        frames.forEach(function (f) { (members[comp[f.id]] = members[comp[f.id]] || []).push(f); });
        function trainTitle(cid) {
            var locos = (members[cid] || []).filter(function (f) { return f.loco; });
            if (locos.length) return h.frameTitle(locos[0]) + ((members[cid] || []).length > 1 ? " + " + ((members[cid] || []).length - 1) + " cars" : "");
            var n = (members[cid] || []).length;
            return n > 1 ? "Cut of " + n + " cars" : "Single car";
        }
        function trainLead(cid) {
            var list = members[cid] || [];
            var loco = list.filter(function (f) { return f.loco; })[0];
            return loco || list[0];
        }
        var by = {};
        var empty = { stopped: 0, moving: 0 };
        var emptyCars = 0;
        var loadedCars = 0;
        frames.forEach(function (f) {
            if (f.loco || f.is_tender) return;
            if (!isLoaded(f)) {
                // only freight cars count as empty (coaches, cabooses and tenders report no freight at all)
                if (f.freight_type === "None" || (Object.prototype.hasOwnProperty.call(f, "freight_amount") && f.freight_amount === 0)) {
                    emptyCars += 1;
                    empty[isMoving(f) ? "moving" : "stopped"] += 1;
                }
                return;
            }
            loadedCars += 1;
            var cargo = String(f.freight_type);
            var c = by[cargo];
            if (!c) {
                c = by[cargo] = {
                    cargo: cargo, label: cargoText(h, cargo), cars: 0, amount: 0, max: 0, kg: 0, kgKnown: 0,
                    stopped: { cars: 0, amount: 0, kg: 0, spots: [] },
                    moving: { cars: 0, amount: 0, kg: 0, trains: [] },
                    _spots: {}, _trains: {}
                };
            }
            var amount = num(f.freight_amount);
            var kg = typeof f.freight_mass_kg === "number" && isFinite(f.freight_mass_kg) ? f.freight_mass_kg : 0;
            c.cars += 1;
            c.amount += amount;
            c.max += num(f.freight_max);
            c.kg += kg;
            if (typeof f.freight_mass_kg === "number") c.kgKnown += 1;
            var side = isMoving(f) ? c.moving : c.stopped;
            side.cars += 1;
            side.amount += amount;
            side.kg += kg;
            var cid = comp[f.id];
            if (isMoving(f)) {
                var t = c._trains[cid];
                if (!t) {
                    var lead = trainLead(cid);
                    t = c._trains[cid] = { key: cid, title: trainTitle(cid), cars: 0, amount: 0, kg: 0, jumpId: lead && lead.id, jumpKind: lead && lead.loco ? "engine" : "car" };
                    c.moving.trains.push(t);
                }
                t.cars += 1; t.amount += amount; t.kg += kg;
            } else {
                var near = nearestIndustry(f, spots);
                var key = near ? "i:" + near.id : "c:" + cid;
                var s = c._spots[key];
                if (!s) {
                    s = c._spots[key] = {
                        key: key, industryId: near ? near.id : null, name: near ? near.name : null,
                        title: near ? "At " + near.name : trainTitle(cid) + " (no industry nearby)",
                        cars: 0, amount: 0, kg: 0, jumpId: f.id, jumpKind: "car", _d: Infinity
                    };
                    c.stopped.spots.push(s);
                }
                s.cars += 1; s.amount += amount; s.kg += kg;
            }
        });
        var out = Object.keys(by).map(function (k) {
            var c = by[k];
            delete c._spots; delete c._trains;
            c.stopped.spots.forEach(function (s) { delete s._d; });
            c.stopped.spots.sort(function (a, b) { return b.cars - a.cars || a.title.localeCompare(b.title); });
            c.moving.trains.sort(function (a, b) { return b.cars - a.cars || a.title.localeCompare(b.title); });
            return c;
        });
        out.sort(function (a, b) { return b.cars - a.cars || a.label.localeCompare(b.label); });
        var totals = { loadedCars: loadedCars, emptyCars: emptyCars, empty: empty, kg: 0, stopped: 0, moving: 0 };
        out.forEach(function (c) { totals.kg += c.kg; totals.stopped += c.stopped.cars; totals.moving += c.moving.cars; });
        return { cargos: out, totals: totals };
    }
    function cargoMatches(c, q) {
        if (!q) return true;
        var hay = (c.label + " " + c.cargo + " " + c.stopped.spots.map(function (s) { return s.title; }).join(" ") + " " + c.moving.trains.map(function (t) { return t.title; }).join(" ")).toLowerCase();
        return hay.indexOf(q) >= 0;
    }

    // ---- UI ----------------------------------------------------------------------------------------
    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }
    function btn(text, title, onClick, cls) {
        var b = el("button", cls || null, text);
        b.type = "button";
        if (title) b.title = title;
        b.addEventListener("click", onClick);
        return b;
    }

    function boot(win) {
        var P = win.RailLink && win.RailLink.board;
        var bar = document.getElementById("bar");
        if (!P || !bar) return;
        var LS = "raillink-board";
        var prefs = { open: false, tab: "industries", filter: "all", q: "", collapsed: {} };
        try { Object.assign(prefs, JSON.parse(win.localStorage.getItem(LS) || "{}")); } catch (e) {}
        if (!prefs.collapsed || typeof prefs.collapsed !== "object") prefs.collapsed = {};
        function save() { try { win.localStorage.setItem(LS, JSON.stringify(prefs)); } catch (e) {} }

        var open = el("button", null, "Board");
        open.type = "button";
        open.id = "board-open";
        open.title = "Industry stock and cargo board";
        open.setAttribute("aria-pressed", "false");
        open.setAttribute("aria-controls", "board");
        var after = document.getElementById("lists-open");
        bar.insertBefore(open, after ? after.nextSibling : (document.getElementById("settings-open") || null));

        var panel = el("aside");
        panel.id = "board";
        panel.hidden = true;
        var head = el("div", "sheet-head");
        head.appendChild(el("h2", null, "Industries / Cargo"));
        var closeBtn = btn("Close", null, function () { setOpen(false); });
        head.appendChild(closeBtn);
        panel.appendChild(head);
        var tabs = el("div", "tabs");
        var tabInd = btn("Industries", "Input and output stock of every industry", function () { setTab("industries"); }, "tab");
        var tabCargo = btn("Cargo", "Loaded cars by cargo: stopped and moving", function () { setTab("cargo"); }, "tab");
        tabs.appendChild(tabInd);
        tabs.appendChild(tabCargo);
        panel.appendChild(tabs);
        var search = el("input");
        search.type = "search";
        search.id = "board-search";
        search.placeholder = "Search name or cargo";
        search.autocomplete = "off";
        search.value = prefs.q || "";
        panel.appendChild(search);
        var chips = el("div", "board-chips");
        panel.appendChild(chips);
        var summary = el("div", "board-summary");
        panel.appendChild(summary);
        var body = el("div");
        body.id = "board-body";
        panel.appendChild(body);
        document.body.appendChild(panel);

        var FILTERS = [
            ["all", "All", "Every industry that stores anything"],
            ["needs", "Needs input", "An input is empty or under 25%"],
            ["ready", "Has output", "Something is waiting to be hauled away"],
            ["full", "Output full", "An output is at 95% or more"]
        ];
        function paintChips() {
            chips.textContent = "";
            if (prefs.tab !== "industries") return;
            FILTERS.forEach(function (f) {
                var c = btn(f[1], f[2], function () { prefs.filter = f[0]; save(); paintChips(); lastSig = ""; update(true); }, "chip");
                c.setAttribute("aria-pressed", prefs.filter === f[0] ? "true" : "false");
                chips.appendChild(c);
            });
        }
        function paintTabs() {
            tabInd.setAttribute("aria-pressed", prefs.tab === "industries" ? "true" : "false");
            tabCargo.setAttribute("aria-pressed", prefs.tab === "cargo" ? "true" : "false");
            search.placeholder = prefs.tab === "industries" ? "Search industry or cargo" : "Search cargo or place";
        }
        function setTab(tab) {
            prefs.tab = tab;
            save();
            paintTabs();
            paintChips();
            lastSig = "";
            body.scrollTop = 0;
            update(true);
        }
        function closeOthers() {
            ["lists-close", "settings-close"].forEach(function (id) {
                var host = document.getElementById(id === "lists-close" ? "lists" : "settings");
                var b = document.getElementById(id);
                if (host && !host.hidden && b) b.click();
            });
        }
        function setOpen(on) {
            prefs.open = !!on;
            save();
            panel.hidden = !on;
            open.setAttribute("aria-pressed", on ? "true" : "false");
            if (on) { closeOthers(); lastSig = ""; update(true); }
        }
        open.addEventListener("click", function () { setOpen(panel.hidden); });
        // The Lists and Settings sheets sit in the same corner; opening one closes the board.
        ["lists-open", "settings-open"].forEach(function (id) {
            var b = document.getElementById(id);
            if (b) b.addEventListener("click", function () { if (!panel.hidden) setOpen(false); });
        });
        search.addEventListener("input", function () { prefs.q = search.value; save(); lastSig = ""; update(true); });

        function jump(kind, id, fallback) {
            var item = null;
            if (kind === "car" || kind === "engine") item = P.frameById(id);
            else {
                var w = P.world();
                [(w && w.industries) || [], (w && w.facilities) || []].forEach(function (list) {
                    list.forEach(function (it) { if (!item && it.id === id) item = it; });
                });
            }
            item = item || fallback;
            if (item) P.flyTo(kind, item);
        }

        function bar1(line) {
            var wrap = el("div", "board-line " + line.role + " lvl-" + line.level);
            wrap.appendChild(el("span", "board-cargo", line.label));
            var track = el("span", "board-bar");
            var fill = el("i");
            fill.style.width = (line.frac == null ? (line.amount > 0 ? 100 : 0) : Math.round(line.frac * 100)) + "%";
            track.appendChild(fill);
            wrap.appendChild(track);
            var count = line.unlimited ? fmtNum(line.amount) + " (unlimited)" : fmtNum(line.amount) + (line.max > 0 ? " / " + fmtNum(line.max) : "");
            wrap.appendChild(el("span", "board-count", count));
            return wrap;
        }
        function renderIndustries(frag, model, q) {
            var shown = model.filter(function (e) { return industryMatches(e, prefs.filter, q); });
            summary.textContent = shown.length + " of " + model.length + " industries" +
                (model.length ? " \u00b7 " + model.filter(function (e) { return e.needs.length; }).length + " need input" : "");
            if (!shown.length) frag.appendChild(el("p", "board-empty", model.length ? "Nothing matches." : "No industry data in the snapshot yet."));
            shown.forEach(function (e) {
                var card = el("div", "board-card");
                var hd = el("div", "board-card-head");
                var name = el("strong", null, e.name);
                hd.appendChild(name);
                var tags = el("span", "board-tags");
                if (e.needs.length) { var n = el("span", "tag need", "needs " + e.needs.join(", ")); n.title = "Inputs that are empty or low"; tags.appendChild(n); }
                if (e.full.length) { var fu = el("span", "tag full", "full " + e.full.join(", ")); fu.title = "Outputs at 95% or more"; tags.appendChild(fu); }
                hd.appendChild(tags);
                hd.appendChild(btn("Jump", "Pan the map to " + e.name, function () { jump(e.kind, e.id); }));
                card.appendChild(hd);
                if (e.inputs.length) { card.appendChild(el("div", "board-sub", "Input")); e.inputs.forEach(function (l) { card.appendChild(bar1(l)); }); }
                if (e.outputs.length) { card.appendChild(el("div", "board-sub", "Output")); e.outputs.forEach(function (l) { card.appendChild(bar1(l)); }); }
                if (e.stored.length) { card.appendChild(el("div", "board-sub", "Stored")); e.stored.forEach(function (l) { card.appendChild(bar1(l)); }); }
                frag.appendChild(card);
            });
        }
        function renderCargo(frag, model, q) {
            var t = model.totals;
            var shown = model.cargos.filter(function (c) { return cargoMatches(c, q); });
            summary.textContent = t.loadedCars + " loaded cars \u00b7 " + t.stopped + " stopped, " + t.moving + " moving" +
                (t.kg ? " \u00b7 " + fmtLb(t.kg) : "") + " \u00b7 " + t.emptyCars + " empty";
            if (!shown.length) frag.appendChild(el("p", "board-empty", model.cargos.length ? "Nothing matches." : "No loaded cars in the snapshot."));
            shown.forEach(function (c) {
                var open1 = !prefs.collapsed[c.cargo];
                var card = el("div", "board-card");
                var hd = el("div", "board-card-head");
                var tw = el("button", "board-fold", (open1 ? "\u25be " : "\u25b8 ") + c.label);
                tw.type = "button";
                tw.title = open1 ? "Collapse" : "Expand";
                tw.addEventListener("click", function () { prefs.collapsed[c.cargo] = open1; save(); lastSig = ""; update(true); });
                hd.appendChild(tw);
                var meta = c.cars + (c.cars === 1 ? " car" : " cars") + " \u00b7 " + fmtNum(c.amount) + (c.max ? " / " + fmtNum(c.max) : "") + (c.kgKnown ? " \u00b7 " + fmtLb(c.kg) : "");
                hd.appendChild(el("span", "board-meta", meta));
                card.appendChild(hd);
                if (open1) {
                    card.appendChild(el("div", "board-sub", "Stopped: " + c.stopped.cars + (c.stopped.cars === 1 ? " car" : " cars") + (c.stopped.cars && c.kgKnown ? " \u00b7 " + fmtLb(c.stopped.kg) : "")));
                    c.stopped.spots.forEach(function (s) {
                        var row = el("div", "board-row");
                        row.appendChild(el("span", "board-grow", s.title));
                        row.appendChild(el("span", "board-count", s.cars + " \u00b7 " + fmtNum(s.amount) + (s.kg ? " \u00b7 " + fmtLb(s.kg) : "")));
                        row.appendChild(btn("Jump", "Pan the map to the first of these cars", function () { jump(s.jumpKind, s.jumpId); }));
                        card.appendChild(row);
                    });
                    card.appendChild(el("div", "board-sub", "Moving: " + c.moving.cars + (c.moving.cars === 1 ? " car" : " cars") + (c.moving.cars && c.kgKnown ? " \u00b7 " + fmtLb(c.moving.kg) : "")));
                    c.moving.trains.forEach(function (tr) {
                        var row = el("div", "board-row");
                        row.appendChild(el("span", "board-grow", tr.title));
                        row.appendChild(el("span", "board-count", tr.cars + " \u00b7 " + fmtNum(tr.amount) + (tr.kg ? " \u00b7 " + fmtLb(tr.kg) : "")));
                        row.appendChild(btn("Jump", "Pan the map to this train", function () { jump(tr.jumpKind, tr.jumpId); }));
                        card.appendChild(row);
                    });
                }
                frag.appendChild(card);
            });
        }

        // The page signature decides whether to rebuild: rebuilding keeps the scroll offset, the search box
        // is never touched (it is outside the body), and nothing is rebuilt when the numbers did not move.
        var lastSig = "";
        var lastSeq = null;
        function update(force) {
            if (panel.hidden) return;
            var w = P.world();
            if (!w) { summary.textContent = "Waiting for world data\u2026"; return; }
            var hh = { labelOf: P.labelOf, freightLabel: P.freightLabel, storageCargo: P.storageCargo, frameTitle: P.frameTitle };
            var q = (search.value || "").trim().toLowerCase();
            var model = prefs.tab === "industries" ? industryModel(w, hh) : cargoModel(w, hh);
            var sig = prefs.tab + "|" + prefs.filter + "|" + q + "|" + JSON.stringify(model, function (k, v) { return k === "x" || k === "y" ? undefined : v; });
            if (!force && sig === lastSig) return;
            lastSig = sig;
            var keep = body.scrollTop;
            var frag = document.createDocumentFragment();
            if (prefs.tab === "industries") renderIndustries(frag, model, q); else renderCargo(frag, model, q);
            body.textContent = "";
            body.appendChild(frag);
            body.scrollTop = keep;
        }
        paintTabs();
        paintChips();
        setInterval(function () {
            if (panel.hidden) return;
            var w = P.world();
            var seq = w && w.seq;
            if (seq != null && seq === lastSeq && lastSig) return;
            lastSeq = seq;
            try { update(false); } catch (e) {}
        }, 700);
        if (prefs.open) setOpen(true);
    }

    return {
        industryModel: industryModel,
        industryMatches: industryMatches,
        cargoModel: cargoModel,
        cargoMatches: cargoMatches,
        storageLines: storageLines,
        isLoaded: isLoaded,
        isMoving: isMoving,
        fmtLb: fmtLb,
        LB_PER_KG: LB_PER_KG,
        NEAR_CM: NEAR_CM,
        boot: boot
    };
});
