// XZX-46: crane spotting UI (XZX-49: chutes too). The maths is in loaders.js (window.RailLoaders); this file draws the loader layer,
// fills the loader popup ("Spot <cargo>") and the train's "Crane spotting" box ("Move next car"), and sends the
// moves as ordinary auto-stop commands (so XZX-45 approach lining and hold-short apply). Anthony runs the crane.
// host: { ctx, worldToScreen, getWorld, getTracks, frameById, consistOf, frameTitle, sendCommand, canCommand,
//         features, setHint, redraw, layerOn, trainFor(loader) -> { loco, why }, autopilotRole, onScreen }
(function () {
    "use strict";
    var LD = window.RailLoaders, R = window.RailRoute, A = window.RailAutopilot;
    var SESSION_KEY = "raillink-spot-session";

    function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }
    function button(parent, text, onClick, opts) {
        opts = opts || {};
        var b = el("button", opts.cls || null, text);
        b.type = "button";
        if (opts.title) b.title = opts.title;
        b.disabled = !!opts.disabled;
        b.addEventListener("click", function () { if (!b.disabled) onClick(); });
        parent.appendChild(b);
        return b;
    }
    function up(id) { return id == null ? "" : String(id).toUpperCase(); }

    function create(host) {
        if (!LD || !R || !A) return null;
        var graphCache = { src: null, graph: null };
        var footCache = { graph: null, map: {} };
        var widgets = [];      // live status rows { status, move, train, loaderKey }
        // XZX-59: one spotting session per loader, keyed by the loader position key: { loaderKey, loaderId, trainId, cargo,
        // seen: { CARID: highest load seen while spotting } }. Before, one global session meant starting crane B
        // replaced crane A's, and the train panel / map rings followed only the last crane used.
        var sessions = {};
        try {
            var rawS = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
            if (rawS && rawS.loaderKey) sessions[rawS.loaderKey] = rawS;            // old single-session format
            else if (rawS && typeof rawS === "object") sessions = rawS;
        } catch (e) { sessions = {}; }
        Object.keys(sessions).forEach(function (k) { if (!sessions[k] || typeof sessions[k] !== "object") delete sessions[k]; else if (!sessions[k].seen) sessions[k].seen = {}; });
        var busy = false;
        var notes = {};        // loader key -> last result of Spot / Move next car, shown in that loader's box

        function store() { try { return window.localStorage; } catch (e) { return null; } }
        function saveSession() { try { localStorage.setItem(SESSION_KEY, JSON.stringify(sessions)); } catch (e) { /* private mode */ } }
        function sessionFor(l) { return l ? sessions[l.key] || null : null; }
        function startSession(l, tr) {
            var old = sessions[l.key];
            sessions[l.key] = { loaderKey: l.key, loaderId: l.id, trainId: tr.loco.id, cargo: l.cargo, seen: (old && old.seen) || {} };
            saveSession();
        }
        function sessionList() { return Object.keys(sessions).map(function (k) { return sessions[k]; }); }
        function note(l, text, cls) { notes[l.key] = text ? { text: text, cls: cls || "" } : null; }
        // Remember the highest load seen on each car of the session's train (a stale lower reading does not undo it).
        function observe(l, tr) {
            var ss = sessionFor(l);
            if (!ss || !tr) return;
            var unlS = LD.isUnload(l);
            if (unlS) { if (!ss.seenLow) ss.seenLow = {}; if (!ss.hadCargo) ss.hadCargo = {}; }
            tr.cars.forEach(function (c) {
                if (!c || c.loco || c.is_tender) return;
                var amt = Number(c.freight_amount);
                if (c.freight_amount == null || !isFinite(amt)) return;
                var k = up(c.id);
                if (unlS) {
                    // XZX-64: lowest load seen, and the cargo the car was seen carrying (an emptied car keeps its place)
                    if (ss.seenLow[k] == null || amt < ss.seenLow[k]) ss.seenLow[k] = amt;
                    var cur = LD.cargoOf(c);
                    if (cur) ss.hadCargo[k] = cur;
                    return;
                }
                if (ss.seen[k] == null || amt > ss.seen[k]) ss.seen[k] = amt;
            });
        }
        function world() { return host.getWorld() || null; }
        function graph() {
            var t = host.getTracks();
            if (!t || !t.tracks) return null;
            if (graphCache.src !== t) graphCache = { src: t, graph: R.buildGraph(t) };
            return graphCache.graph;
        }
        function switches() {
            var w = world(), states = {}, ids = {};
            ((w && w.switches) || []).forEach(function (s) {
                var key = String(s.spline_id != null ? s.spline_id : s.id);
                states[key] = s.state == null ? null : Number(s.state);
                ids[key] = s.id;
            });
            return {
                stateOf: function (id) { return Object.prototype.hasOwnProperty.call(states, id) ? states[id] : null; },
                idFor: function (id) { return ids[id] != null ? ids[id] : id; }
            };
        }
        // XZX-64: unload points share the spotting code; their keys start with "u:".
        function loaders() { return LD.loadersFrom(world()); }
        function unloaders() { return LD.unloadersFrom(world()); }
        function sites() { return loaders().concat(unloaders()); }
        function loaderByKey(key) { return sites().filter(function (l) { return l.key === key; })[0] || null; }
        // XZX-59: the live loader for a box; the object id picks the right one if two loaders share a position key.
        function loaderFor(l) {
            var list = sites();
            return list.filter(function (x) { return x.key === l.key && String(x.id) === String(l.id); })[0] ||
                list.filter(function (x) { return x.key === l.key; })[0] || l;
        }
        function foot(l) {
            var g = graph();
            if (!g) return null;
            if (footCache.graph !== g) footCache = { graph: g, map: {} };
            if (!(l.key in footCache.map)) footCache.map[l.key] = LD.footOf(g, l, switches().stateOf);
            return footCache.map[l.key];
        }
        function trainOf(frameId) {
            var f = frameId != null ? host.frameById(frameId) : null;
            if (!f) return null;
            var c = host.consistOf(f);
            var cars = (c && c.cars) || [f];
            var loco = A.pickLoco(cars, c && c.lead);
            return loco ? { loco: loco, cars: cars } : null;
        }
        function autopilotActive(cars) {
            var e = A.entryFor(world(), cars.map(function (c) { return c.id; }));
            return !!(e && e.active);
        }
        function whyNot() {
            var role = host.autopilotRole ? host.autopilotRole() : { local: true, role: "full" };
            if (!A.canControl(role)) return "View-only link: spotting needs a full-control link.";
            if (!host.canCommand()) return "Spotting works while you host a loaded world.";
            var f = host.features();
            if (f.autopilot !== true) return "Spotting needs the autopilot (RRWorld XZX-36 or newer; restart the game to load it).";
            if (f.engines === false) return "Engine commands are turned off in this RRWorld build.";
            return "";
        }
        function input(l, tr, mode) {
            var sw = switches();
            return { world: world(), graph: graph(), stateOf: sw.stateOf, idFor: sw.idFor, loader: l, loco: tr.loco, consist: tr.cars,
                cargo: l.cargo, biasCm: LD.biasFor(store(), l), mode: mode, seen: (sessionFor(l) || {}).seen, seenLow: (sessionFor(l) || {}).seenLow, hadCargo: (sessionFor(l) || {}).hadCargo, nameOf: function (id) { var f = host.frameById(id); return f ? host.frameTitle(f) : String(id); },
                dispatch: !!(host.features().dispatch === true && window.RailDispatch), holdPressure: A.isSteam(tr.loco) ? true : undefined,
                autopilotActive: autopilotActive(tr.cars) };
        }

        // Live train for a loader's box: re-read every press, so a panel left open never uses an old snapshot.
        function liveTrain(tr) {
            if (!tr || !tr.loco) return null;
            return trainOf(tr.loco.id) || tr;
        }
        function move(l, tr0, mode, done) {
            l = loaderFor(l);
            var tr = liveTrain(tr0);
            var label = mode === "next" ? "Move next car" : (LD.isUnload(l) ? "Spot loaded car" : "Spot " + LD.cargoLabel(l.cargo).toLowerCase());
            function say(text, cls) { note(l, label + ": " + text, cls); host.setHint("Spotting: " + text); refresh(); host.redraw(); }
            if (!tr) { say("the train is not in the current snapshot.", "warn"); return; }
            var why = whyNot();
            if (why) { say(why, "warn"); return; }
            if (busy) { say("waiting for the game to answer the last move.", "warn"); return; }
            if (!graph()) { say("waiting for track data.", "warn"); return; }
            var b = LD.buildSpot(input(l, tr, mode));
            if (b.error || b.done || b.already) {
                var t = b.error || b.text;
                say(t, b.error ? "warn" : "done");
                if (!b.error && b.text) startSession(l, tr);
                return;
            }
            busy = true;
            note(l, b.text + " \u2026", "");
            var settled = false;
            var guard = setTimeout(function () { if (!settled) { settled = true; busy = false; say("no answer from the game.", "warn"); } }, 8000);
            var sent;
            try {
                sent = host.sendCommand("autopilot", b.args, {
                    timeoutMs: 6000,
                    onAck: function (ev) {
                        if (settled) return;
                        settled = true; clearTimeout(guard);
                        busy = false;
                        var res = ev ? (ev.ok ? "ok" : "refused by the game" + (ev.msg ? " \u2014 " + ev.msg : "")) : "no answer from the game";
                        note(l, b.text + ": " + res, ev && ev.ok ? "" : "warn");
                        host.setHint(b.text + ": " + res);
                        if (ev && ev.ok) startSession(l, tr);
                        if (done) done(ev);
                        refresh(); host.redraw();
                    }
                });
            } catch (e) { sent = null; }
            if (sent && typeof sent.then === "function") sent.then(null, function (e) {
                if (settled) return;
                settled = true; clearTimeout(guard); busy = false;
                say("could not send the move (" + (e && e.message || e) + ").", "warn");
            });
            refresh();
        }

        function statusFor(l, tr) {
            if (!graph()) return { text: "Waiting for track data.", cls: "" };
            var sw = switches();
            observe(l, tr);
            return LD.status({ graph: graph(), stateOf: sw.stateOf, loader: l, loco: tr.loco, consist: tr.cars, cargo: l.cargo, biasCm: LD.biasFor(store(), l),
                seen: (sessionFor(l) || {}).seen, seenLow: (sessionFor(l) || {}).seenLow, hadCargo: (sessionFor(l) || {}).hadCargo });
        }
        // Why "Move next car" is off right now ("" = usable)
        function moveWhy(tr) {
            var w = whyNot();
            if (w) return w;
            if (busy) return "Waiting for the game to answer.";
            var v = Number(tr.loco.speed);
            if (isFinite(v) && Math.abs(v) >= LD.STOPPED_MS) return "Stop the train first.";
            if (autopilotActive(tr.cars)) return "The autopilot is moving the train.";
            return "";
        }

        // ---- the spotting box (loader popup and the train's own panel) ----
        function spotBox(parent, l, tr, opts) {
            opts = opts || {};
            var box = el("div", "autopilot spotting");
            var unl = LD.isUnload(l);
            var noun = unl ? "unload point" : (l.kind === "chute" ? "chute" : "crane");
            box.appendChild(el("div", "ap-title", unl ? "Unload spotting" : (l.kind === "chute" ? "Chute spotting" : "Crane spotting")));
            if (unl) box.className += " unloading";
            var line = el("div", "spot-status", "");
            line.setAttribute("role", "status");
            box.appendChild(line);
            var res = el("div", "spot-result", "");
            res.setAttribute("role", "status");
            box.appendChild(res);
            var acts = el("div", "actions");
            var mv = button(acts, "Move next car", function () { move(l, tr, "next"); }, { cls: "primary",
                title: unl ? "After you unload the car at the unload point: pulls the train so the next car carrying " + LD.unloadWord(l) + " stops there (skips cars carrying other cargo or already empty)."
                    : "After you load the car at the " + noun + ": pulls the train so the next car that takes " + LD.cargoLabel(l.cargo).toLowerCase() + " stops at the " + noun + " (skips cars that take other cargo or are full)." });
            mv.id = "spot-next";
            button(acts, "Calibrate here", function () {
                var sw = switches();
                var c = LD.calibrate({ graph: graph(), stateOf: sw.stateOf, loader: l, consist: tr.cars });
                if (c.error) { host.setHint("Calibrate: " + c.error); return; }
                LD.saveBias(store(), l, c.biasCm);
                host.setHint("Calibrated " + l.label + ": cars stop " + LD.fmtFt(c.biasCm) + (c.biasCm >= 0 ? " along" : " back along") + " the track from the " + noun + " (" + (host.frameTitle(c.car) || c.car.id) + ").");
                refresh(); host.redraw();
            }, { title: "Stop a car where the " + noun + (unl ? " unloads" : " loads") + " it well (by hand), then press this: later moves stop every car at that spot. Saved in this browser." });
            button(acts, "Stop spotting", function () { delete sessions[l.key]; delete notes[l.key]; saveSession(); refresh(); host.redraw(); if (opts.onStop) opts.onStop(); });
            box.appendChild(acts);
            var bias = LD.biasFor(store(), l);
            var note = el("p", "route-note", "Spot offset " + (bias ? (bias > 0 ? "+" : "-") + LD.fmtFt(bias) + " (calibrated)" : "0 ft (" + (unl ? (l.approx ? "industry centre, older RRWorld export; calibrate" : "beside the unload point") : l.kind === "chute" ? (l.spotFrom === "spout" ? "under the spout" : "beside the chute base") : "crane foot") + "; use Calibrate here after a good " + (unl ? "unload" : "load") + ")") +
                ". Moves go the way the reverser points, at up to " + LD.SPOT_MPH + " mph, at most " + LD.fmtFt(LD.CAP_CM) + " each; switches are lined as the train approaches.");
            box.appendChild(note);
            parent.appendChild(box);
            var wdg = { line: line, res: res, move: mv, l: l, trainId: tr.loco.id, box: box, title: mv.title };
            widgets.push(wdg);
            paint(wdg);
            return box;
        }
        function paint(w) {
            var l = loaderFor(w.l);
            var tr = trainOf(w.trainId);
            if (!tr) { w.line.textContent = "Train not in the current snapshot."; w.move.disabled = true; return; }
            var st = statusFor(l, tr);
            var txt = st.text + (LD.stockWarning(l) ? " \u2014 " + LD.stockWarning(l) : "");
            if (w.line.textContent !== txt) w.line.textContent = txt;
            w.line.className = "spot-status " + (st.cls || "") + (LD.stockWarning(l) ? " stock0" : "");
            // XZX-59: only disabled while the train cannot be commanded at all; a planning refusal (wrong direction,
            // reverser neutral, no matching car, too far) leaves the button live so the press shows the reason here.
            var why = moveWhy(tr) || (st.noTrack ? "No track near this " + (LD.isUnload(l) ? "unload point" : "loader") + "." : "");
            w.move.disabled = !!why;
            w.move.title = why || w.title;
            if (w.res) {
                var nt = notes[l.key];
                var rt = nt ? nt.text : (why && !busy ? why : "");
                if (w.res.textContent !== rt) w.res.textContent = rt;
                w.res.className = "spot-result" + (nt && nt.cls ? " " + nt.cls : why ? " warn" : "");
            }
        }
        function refresh() {
            widgets = widgets.filter(function (w) { return w.line.isConnected !== false; });
            widgets.forEach(paint);
        }
        setInterval(refresh, 1000);

        // ---- loader popup ----
        function addLoaderPanel(panel, item, addRow) {
            var l = loaderByKey(item.key) || item;
            var s = l.stock;
            var unl = LD.isUnload(l);
            var noun = unl ? "unload point" : (l.kind === "chute" ? "chute" : "crane");
            if (unl) {
                addRow(panel, "Takes", LD.cargosText(l));
                addRow(panel, "Industry", l.industryName);
                if (s) addRow(panel, "Input storage", s.unlimited ? "unlimited" : (s.amount != null ? s.amount : "?") + (s.max != null ? " / " + s.max : ""));
                addRow(panel, "Position", l.approx ? "industry centre (this RRWorld export has no unload point positions; restart the game on the new RRWorld, or use Calibrate here)"
                    : l.spotFrom === "receiver" ? "freight receiver" : l.spotFrom === "crane" ? "unloading crane" : "input storage");
            } else {
            addRow(panel, "Cargo", LD.cargoLabel(l.cargo));
            addRow(panel, "Industry", l.industryName);
            if (s) addRow(panel, "Stock", s.unlimited ? "unlimited" : (s.amount != null ? s.amount : "?") + (s.max != null ? " / " + s.max : ""));
            if (l.kind === "chute") {
                addRow(panel, "Chute", l.working ? "loading" : "idle");
                addRow(panel, "Spot point", l.spotFrom === "spout" ? "under the spout" : "beside the chute base (it swings; calibrate if needed)");
            } else addRow(panel, "Crane", l.working ? "working" : "idle");
            }
            var f = foot(l);
            addRow(panel, "Track", f ? "beside the " + noun + " (" + LD.fmtFt(f.dist) + " away)" : "none within " + LD.fmtFt(LD.FOOT_MAX_CM));
            var warn = LD.stockWarning(l);
            if (warn) panel.appendChild(el("p", "route-note missing spot-stock0", warn));
            if (!f) { panel.appendChild(el("p", "route-note missing", "No track near this " + (unl ? "unload point" : "loader") + ".")); return; }
            var pick = host.trainFor ? host.trainFor(l, f) : null;
            var tr = pick && pick.frameId != null ? trainOf(pick.frameId) : null;
            if (!tr) {
                panel.appendChild(el("p", "route-note", "Select or follow a train (or bring one near this " + noun + ") to spot its cars here."));
                return;
            }
            addRow(panel, "Train", host.frameTitle(tr.loco) + (pick.why ? " (" + pick.why + ")" : ""));
            var why = whyNot();
            var acts = el("div", "actions");
            var sb = button(acts, unl ? "Spot loaded car" : "Spot " + LD.cargoLabel(l.cargo).toLowerCase(), function () {
                move(l, tr, "first", function (ev) { if (ev && ev.ok && host.reopen) host.reopen(); });
            }, { cls: "primary", disabled: !!why, title: why || (unl ? "Pulls the train so the nearest car carrying " + LD.unloadWord(l) + " stops at the unload point. Set the reverser first."
                : "Pulls the train so the nearest car that takes this cargo stops at the " + noun + ". Set the reverser first.") });
            sb.id = "spot-first";
            panel.appendChild(acts);
            if (why) panel.appendChild(el("p", "route-note", why));
            var mine = sessionFor(l);
            if (mine && up(mine.trainId) && trainOf(mine.trainId)) spotBox(panel, l, trainOf(mine.trainId));
            else spotBox(panel, l, tr);
        }
        // ---- the train's own panel: one spotting box per loader that has a session with this train ----
        function addTrainPanel(panel, frame) {
            if (!frame) return;
            var tr = trainOf(frame.id);
            if (!tr) return;
            sessionList().forEach(function (ss) {
                if (!tr.cars.some(function (c) { return up(c.id) === up(ss.trainId); })) return;
                var l = loaderByKey(ss.loaderKey);
                if (!l) return;
                spotBox(panel, l, trainOf(ss.trainId) || tr);
            });
        }

        // ---- drawing: loader markers by cargo, the spot tick, and a ring on the spotted car ----
        function draw() {
            var ctx = host.ctx, list = (host.layerOn && !host.layerOn("loaders")) ? [] : loaders();
            list.forEach(function (l) {
                var p = host.worldToScreen(l.x, l.y);
                if (host.onScreen && !host.onScreen(p, 30)) return;
                var f = foot(l);
                if (f) {
                    var q = host.worldToScreen(f.x, f.y);
                    ctx.strokeStyle = "rgba(255,255,255,0.45)";
                    ctx.lineWidth = 1;
                    ctx.setLineDash([3, 3]);
                    ctx.beginPath(); ctx.moveTo(p.sx, p.sy); ctx.lineTo(q.sx, q.sy); ctx.stroke();
                    ctx.setLineDash([]);
                }
                ctx.fillStyle = LD.cargoColor(l.cargo);
                ctx.strokeStyle = LD.stockWarning(l) ? "#ff6b6b" : "#101410";
                ctx.lineWidth = 2;
                ctx.beginPath();
                if (l.kind === "chute") {   // XZX-49: chutes are squares, cranes diamonds
                    ctx.rect(p.sx - 5, p.sy - 5, 10, 10);
                } else {
                    ctx.moveTo(p.sx, p.sy - 6); ctx.lineTo(p.sx + 6, p.sy); ctx.lineTo(p.sx, p.sy + 6); ctx.lineTo(p.sx - 6, p.sy); ctx.closePath();
                }
                ctx.fill(); ctx.stroke();
            });
            drawUnloaders();
            sessionList().forEach(function (ss) {
                var l = loaderByKey(ss.loaderKey), tr = l ? trainOf(ss.trainId) : null;
                if (!l || !tr) return;
                if (LD.isUnload(l) && host.layerOn && !host.layerOn("unloaders")) return;
                if (!LD.isUnload(l) && host.layerOn && !host.layerOn("loaders")) return;
                var st = statusFor(l, tr);
                var g = graph(), f = foot(l);
                if (g && f) {
                    var sp = LD.spotOf(g, f, LD.biasFor(store(), l), switches().stateOf);
                    var q = host.worldToScreen(sp.x, sp.y);
                    ctx.strokeStyle = "#ffd24a"; ctx.lineWidth = 3;
                    ctx.beginPath(); ctx.arc(q.sx, q.sy, 4, 0, Math.PI * 2); ctx.stroke();
                }
                if (st.spottedId) {
                    var car = host.frameById(st.spottedId);
                    if (car && car.x != null) {
                        var c = host.worldToScreen(car.x, car.y);
                        ctx.strokeStyle = st.full ? "#8fe3a5" : "#ffd24a";
                        ctx.lineWidth = 3;
                        ctx.beginPath(); ctx.arc(c.sx, c.sy, 13, 0, Math.PI * 2); ctx.stroke();
                    }
                }
            });
        }
        // XZX-64: unload points: a downward triangle (cargo goes down into the industry) in the cargo colour with a
        // light ring, distinct from crane diamonds and chute squares. Own layer "unloaders".
        function drawUnloaders() {
            if (host.layerOn && !host.layerOn("unloaders")) return;
            var ctx = host.ctx;
            unloaders().forEach(function (u) {
                var p = host.worldToScreen(u.x, u.y);
                if (host.onScreen && !host.onScreen(p, 30)) return;
                var f = foot(u);
                if (f) {
                    var q = host.worldToScreen(f.x, f.y);
                    ctx.strokeStyle = "rgba(255,255,255,0.45)";
                    ctx.lineWidth = 1;
                    ctx.setLineDash([3, 3]);
                    ctx.beginPath(); ctx.moveTo(p.sx, p.sy); ctx.lineTo(q.sx, q.sy); ctx.stroke();
                    ctx.setLineDash([]);
                }
                ctx.beginPath(); ctx.arc(p.sx, p.sy, 9, 0, Math.PI * 2);
                ctx.strokeStyle = u.approx ? "rgba(255,255,255,0.55)" : "#f4f1e8"; ctx.lineWidth = 1.5;
                if (u.approx) ctx.setLineDash([2, 2]);
                ctx.stroke(); ctx.setLineDash([]);
                ctx.beginPath();
                ctx.moveTo(p.sx - 6, p.sy - 4); ctx.lineTo(p.sx + 6, p.sy - 4); ctx.lineTo(p.sx, p.sy + 6); ctx.closePath();
                var fill = LD.cargoColor(u.cargo);
                // very dark cargo colours (coal, crude oil) get a lighter shade so the triangle reads on the dark map
                var m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(fill);
                if (m) {
                    var rgb = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
                    if (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] < 70) fill = "#" + rgb.map(function (v) { return ("0" + Math.round(v + (255 - v) * 0.45).toString(16)).slice(-2); }).join("");
                }
                ctx.fillStyle = fill;
                ctx.strokeStyle = LD.stockWarning(u) ? "#ff6b6b" : "#101410";
                ctx.lineWidth = 1.5;
                ctx.fill(); ctx.stroke();
            });
        }
        // nearest loader marker to a screen point (px), or null
        function hit(sx, sy, radius) {
            if (host.layerOn && !host.layerOn("loaders")) return null;
            var best = null, bd = radius;
            loaders().forEach(function (l) {
                var p = host.worldToScreen(l.x, l.y);
                var d = Math.hypot(p.sx - sx, p.sy - sy);
                if (d < bd) { bd = d; best = l; }
            });
            return best;
        }

        // nearest unload point marker to a screen point (px), or null
        function hitUnload(sx, sy, radius) {
            if (host.layerOn && !host.layerOn("unloaders")) return null;
            var best = null, bd = radius;
            unloaders().forEach(function (u) {
                var p = host.worldToScreen(u.x, u.y);
                var d = Math.hypot(p.sx - sx, p.sy - sy);
                if (d < bd) { bd = d; best = u; }
            });
            return best;
        }

        return { draw: draw, hit: hit, hitUnload: hitUnload, addLoaderPanel: addLoaderPanel, addTrainPanel: addTrainPanel, refresh: refresh,
            loaders: loaders, unloaders: unloaders, session: function () { return sessionList()[0] || null; }, sessions: function () { return sessions; } };
    }

    window.RailLoadersUI = { create: create };
})();
