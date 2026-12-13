// Route panel (XZX-35): switch-path lining (CTC style) and the grade profile of the path.
// The maths lives in route.js (window.RailRoute); this file is the browser UI. map.js creates it with
// RailRouteUI.create(host) and calls drawPath / drawMarks / click / addTrainButton; everything else stays here.
(function () {
    "use strict";
    var R = window.RailRoute;
    var SVGNS = "http://www.w3.org/2000/svg";
    var BAND_COLOR = { gentle: "#5fe07a", moderate: "#f0b43c", steep: "#ff5a4a" };
    var ROUTE_COLOR = "#3fc1ff";
    var EXCEED_COLOR = "#ff3b6b";
    var LEG_NAMES = {
        right: ["Through", "Diverging right"],
        left: ["Diverging left", "Through"],
        threeway: ["Left", "Through", "Right"]
    };

    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }
    function svg(tag, attrs) {
        var n = document.createElementNS(SVGNS, tag);
        Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
        return n;
    }
    function fmtPct(v) {
        if (v == null || !isFinite(v)) return "";
        var s = (Math.round(v * 10) / 10).toFixed(1);
        if (parseFloat(s) === 0) s = "0.0";
        return (parseFloat(s) > 0 ? "+" : "") + s + "%";
    }
    function switchKind(cls) {
        var c = String(cls || "").toLowerCase();
        if (/3way|threeway/.test(c)) return "threeway";
        if (/left/.test(c)) return "left";
        return "right";
    }
    function legName(cls, state) {
        var names = LEG_NAMES[switchKind(cls)];
        return state == null ? "unknown" : (names[state] || ("state " + state));
    }

    function create(host) {
        if (!R) return null;
        var bar = document.getElementById("bar");
        var graphCache = { src: null, graph: null };
        var mode = null;          // null | "train" | "dest"
        var route = null;         // { trainId, flip, dest: { x, y, label }, result, plan, profile, at }
        var role = { local: true, role: "full" };
        var lining = null;        // { done, total, msg } while switch commands are running
        var lastWorld = null;
        var hoverIdx = -1;

        fetch("/api/me", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (doc) {
            if (doc) role = { local: !!doc.local, role: doc.role || (doc.local ? "full" : "view") };
            render();
        }).catch(function () {});

        // ---- top bar button + panel ----
        var btn = el("button", null, "Route");
        btn.type = "button";
        btn.id = "route-open";
        btn.setAttribute("aria-pressed", "false");
        btn.title = "Trace a route for a train, line its switches and see the grade profile";
        var spacer = bar && bar.querySelector(".spacer");
        if (bar) {
            var after = document.getElementById("teleport");
            if (after && after.parentNode === bar) bar.insertBefore(btn, after.nextSibling);
            else bar.insertBefore(btn, spacer ? spacer.nextSibling : null);
        }
        var panel = el("aside", null);
        panel.id = "route-panel";
        panel.hidden = true;
        document.body.appendChild(panel);

        btn.addEventListener("click", function () {
            if (mode || route) { clear(); return; }
            var sel = host.getSelection && host.getSelection();
            if (sel && (sel.kind === "engine" || sel.kind === "car")) startFor(sel.id);
            else setMode("train");
        });
        document.addEventListener("keydown", function (ev) {
            if (ev.key === "Escape" && mode) { if (route && route.result) setMode(null); else clear(); }
        });

        function setMode(m) {
            mode = m;
            document.body.classList.toggle("route-picking", !!m);
            if (m === "train") host.setHint("Route: click a locomotive or car to route from (Esc cancels).");
            if (m === "dest") host.setHint("Route: click a track, switch or industry to route to (Esc cancels).");
            render();
            host.redraw();
        }
        function clear() {
            var had = route;
            route = null;
            lining = null;
            hoverIdx = -1;
            setMode(null);
            host.setHint("Route cleared.");
            if (had && host.onRouteClear) host.onRouteClear(had);   // XZX-36: offer to stop an auto-stop
        }
        function startFor(frameId) {
            route = { trainId: frameId, flip: false, dest: null, result: null };
            setMode("dest");
        }

        function graph() {
            var t = host.getTracks();
            if (!t || !t.tracks) return null;
            if (graphCache.src !== t) graphCache = { src: t, graph: R.buildGraph(t) };
            return graphCache.graph;
        }
        function switchIndex() {
            var w = host.getWorld();
            var states = {}, ids = {};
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
        function trainInfo() {
            if (!route) return null;
            var f = host.frameById(route.trainId);
            if (!f) return null;
            var c = host.consistOf(f);
            var cars = c.cars.slice();
            if (route.flip) cars.reverse();
            var front = cars[0], next = cars[1];
            var hx = 0, hy = 0;
            if (front && next && front.x != null && next.x != null) { hx = front.x - next.x; hy = front.y - next.y; }
            else if (front && front.yaw != null && isFinite(Number(front.yaw))) {
                var a = Number(front.yaw) * Math.PI / 180;
                hx = Math.cos(a) * (route.flip ? -1 : 1); hy = Math.sin(a) * (route.flip ? -1 : 1);
            }
            var tr = host.summarizeTraction ? host.summarizeTraction(c.cars) : null;
            var maxGrade = tr && tr.maxGrade != null && isFinite(tr.maxGrade) ? Math.max(0, tr.maxGrade) : null;
            return { consist: c, front: front, hx: hx, hy: hy, maxGrade: maxGrade, traction: tr, cars: c.cars.length };
        }

        // Recompute the path (train position changes) and the lining plan (switch states change).
        function compute(force) {
            if (!route || !route.dest) return;
            var g = graph();
            if (!g) { route.result = { error: "waiting for track data" }; return; }
            var ti = trainInfo();
            if (!ti || !ti.front || ti.front.x == null) { route.result = { error: "train not in the current snapshot" }; return; }
            var moved = !route.at || Math.hypot(ti.front.x - route.at.x, ti.front.y - route.at.y) > 500;
            var sw = switchIndex();
            if (force || moved || !route.result || route.graph !== g) {
                var dest = route.dest.spot && route.graph === g ? route.dest.spot : { x: route.dest.x, y: route.dest.y };
                var res = R.routeFrom(g, { x: ti.front.x, y: ti.front.y, hx: ti.hx, hy: ti.hy }, dest,
                    { stateOf: sw.stateOf, allowReverse: true, maxSnap: 3000, maxDestSnap: route.dest.snapCm || 20000 });
                route.result = res;
                route.graph = g;
                route.at = { x: ti.front.x, y: ti.front.y };
                if (!res.error && res.dest) route.dest.spot = res.dest;
                route.profile = res.error ? null : R.gradeProfile(g, res, { trainMax: ti.maxGrade });
            } else if (route.profile) {
                route.profile.exceed = R.exceedRanges(route.profile.points, ti.maxGrade);
            }
            route.train = ti;
            route.plan = route.result && !route.result.error ? R.switchPlan(route.result, sw.stateOf, sw.idFor) : null;
        }

        function tick() {
            var w = host.getWorld();
            if (w === lastWorld) return;
            lastWorld = w;
            if (!route || !route.dest) return;
            compute(false);
            // XZX-36: do not rebuild the panel under a field being typed in
            var a = document.activeElement;
            if (!(a && a.tagName === "INPUT" && panel.contains(a))) render();
            host.redraw();
        }
        setInterval(tick, 500);

        // ---- map clicks while picking ----
        function click(sx, sy) {
            if (!mode) return false;
            var hit = host.hitAt(sx, sy);
            var hits = hit ? (hit.many || [hit]) : [];
            if (mode === "train") {
                var fr = hits.filter(function (h) { return h.kind === "engine" || h.kind === "car"; })[0];
                if (!fr) { host.setHint("Route: click a locomotive or car first (Esc cancels)."); return true; }
                startFor(fr.item.id);
                return true;
            }
            var spot = host.screenToWorld(sx, sy);
            var edge = host.screenToWorld(sx + 25, sy);
            var snapCm = Math.max(300, Math.hypot(edge.x - spot.x, edge.y - spot.y));
            var label = "Track";
            var target = hits.filter(function (h) { return h.kind === "industry" || h.kind === "facility" || h.kind === "switch"; })[0];
            if (target && target.item && target.item.x != null) {
                spot = { x: target.item.x, y: target.item.y };
                label = host.hitLabel ? host.hitLabel(target) : (target.kind === "switch" ? "Switch" : "Industry");
                snapCm = target.kind === "switch" ? 500 : 20000;
            }
            setDest(spot, label, snapCm);
            return true;
        }
        // Destination at a world spot (snapped to the nearest track within snapCm).
        function setDest(spot, label, snapCm) {
            if (!route) return false;
            var g = graph();
            if (!g) { host.setHint("Route: waiting for track data."); return false; }
            var sw = switchIndex();
            var ds = R.snap(g, spot.x, spot.y, { maxDist: snapCm, stateOf: sw.stateOf });
            if (!ds) { host.setHint("Route: no track there. Click on or near a track."); return false; }
            route.dest = { x: spot.x, y: spot.y, label: label, spot: ds, snapCm: snapCm };
            route.graph = g;
            route.result = null;
            lining = null;
            compute(true);
            mode = null;
            document.body.classList.remove("route-picking");
            var r = route.result;
            host.setHint(r && !r.error ? "Route: " + R.fmtDist(r.length) + ", " + (route.plan ? route.plan.misaligned.length : 0) + " switch(es) lined against it." : "Route: " + (r ? r.error : "failed") + ".");
            render();
            host.redraw();
            return true;
        }

        // ---- lining ----
        function lineWhy() {
            if (!role.local && role.role !== "full") return "View-only link: switch lining needs a full-control link.";
            if (!host.canCommand()) return "Switch commands work while you host a loaded world.";
            if (host.features().switches === false) return "Switch commands are turned off in this RRWorld build.";
            return "";
        }
        function lineSwitches() {
            if (!route || !route.plan || lining) return;
            var cmds = route.plan.commands.slice();
            if (!cmds.length) return;
            var why = lineWhy();
            if (why) { host.setHint(why); return; }
            lining = { done: 0, total: cmds.length, msg: "Lining " + cmds.length + " switch" + (cmds.length === 1 ? "" : "es") + "\u2026", failed: false };
            render();
            var next = function () {
                if (!lining) return;
                if (!cmds.length) { lining.msg = "Lined " + lining.done + " of " + lining.total + "."; lining.finished = true; render(); return; }
                var c = cmds.shift();
                Promise.resolve(host.sendCommand(c.cmd, c.args, {
                    onAck: function (ev) {
                        if (!lining) return;
                        if (ev && ev.ok) { lining.done++; lining.msg = "Lined " + lining.done + " of " + lining.total + "\u2026"; render(); next(); }
                        else {
                            lining.failed = true; lining.finished = true;
                            lining.msg = "Stopped at " + (lining.done + 1) + " of " + lining.total + ": " + (ev ? (ev.msg || "failed") : "no reply from the game");
                            render();
                        }
                    }
                })).then(function (res) {
                    if (res == null && lining && !lining.finished && !lining.failed && lining.done < lining.total) {
                        // refused before it was sent; onAck already reported it
                    }
                }).catch(function (e) {
                    if (!lining) return;
                    lining.failed = true; lining.finished = true; lining.msg = "Stopped: " + (e && e.message ? e.message : "request failed");
                    render();
                });
            };
            next();
        }

        // ---- panel ----
        function row(parent, name, value, cls) {
            var r = el("div", "row" + (cls ? " " + cls : ""));
            r.appendChild(el("span", null, name));
            var v = el("span", null, value);
            r.appendChild(v);
            parent.appendChild(r);
            return r;
        }
        function button(parent, text, onClick, opts) {
            var b = el("button", opts && opts.cls, text);
            b.type = "button";
            if (opts && opts.disabled) b.disabled = true;
            if (opts && opts.title) b.title = opts.title;
            b.addEventListener("click", onClick);
            parent.appendChild(b);
            return b;
        }

        function render() {
            btn.setAttribute("aria-pressed", mode || route ? "true" : "false");
            if (!route) { panel.hidden = true; panel.textContent = ""; return; }
            panel.hidden = false;
            panel.textContent = "";
            var head = el("div", "route-head");
            head.appendChild(el("h2", null, "Route"));
            button(head, "Close", clear, { title: "Clear the route" });
            panel.appendChild(head);
            var ti = route.train || trainInfo();
            var f = host.frameById(route.trainId);
            row(panel, "From", f ? host.frameTitle(f) + (ti && ti.cars > 1 ? " (train of " + ti.cars + ")" : "") : "train not found");
            if (!route.dest) {
                panel.appendChild(el("p", "route-note", mode === "dest" ? "Click a track, switch or industry on the map to route there." : "Pick a destination."));
                var a0 = el("div", "actions");
                button(a0, "Pick destination", function () { setMode("dest"); });
                button(a0, "Clear route", clear);
                panel.appendChild(a0);
                return;
            }
            row(panel, "To", route.dest.label);
            var r = route.result;
            if (!r || r.error) {
                panel.appendChild(el("p", "route-note missing", "No route: " + (r ? r.error : "not computed") + "."));
                var a1 = el("div", "actions");
                button(a1, "New destination", function () { setMode("dest"); });
                button(a1, "Flip direction", function () { route.flip = !route.flip; compute(true); render(); host.redraw(); });
                button(a1, "Clear route", clear);
                panel.appendChild(a1);
                return;
            }
            var startEnd = route.flip ? "rear end" : "front";
            row(panel, "Start", "train " + startEnd + (r.reversed ? ", backing up (no route ahead)" : ", heading out"));
            row(panel, "Length", R.fmtDist(r.length));
            var p = route.profile;
            if (p && p.points.length) {
                row(panel, "Elevation", "+" + R.fmtFt(p.rise) + " / \u2212" + R.fmtFt(p.fall) + " (net " + (p.net >= 0 ? "+" : "\u2212") + R.fmtFt(Math.abs(p.net)) + ")");
            }
            // switches
            var plan = route.plan;
            var swBox = el("div", "route-switches");
            var nMis = plan ? plan.misaligned.length : 0;
            var title = el("div", "route-sw-title" + (nMis ? " bad" : " good"),
                plan ? plan.switches.length + " switch" + (plan.switches.length === 1 ? "" : "es") + " on route \u00b7 " + plan.aligned + " lined \u00b7 " + nMis + " against" : "");
            swBox.appendChild(title);
            if (plan && plan.conflicts.length) swBox.appendChild(el("div", "route-note missing", "Route uses a switch twice in different directions; line it as you go."));
            if (plan && plan.switches.length) {
                var ul = el("ol", "route-sw-list");
                plan.switches.forEach(function (s) {
                    var cls = (route.result.switches.filter(function (x) { return x.id === s.id; })[0] || {}).cls;
                    var li = el("li", s.aligned ? "ok" : (s.unknown ? "unknown" : "bad"));
                    li.textContent = legName(cls, s.required) + (s.facing ? " (facing)" : " (trailing)") +
                        (s.aligned ? " \u2713" : " \u2190 now " + legName(cls, s.current));
                    li.title = "Switch " + s.id + ": needs state " + s.required + ", now " + (s.current == null ? "unknown" : s.current);
                    li.addEventListener("click", function () { host.centerOn(s.x, s.y); });
                    ul.appendChild(li);
                });
                swBox.appendChild(ul);
            }
            panel.appendChild(swBox);
            var acts = el("div", "actions");
            var why = lineWhy();
            var viewOnly = !role.local && role.role !== "full";
            if (!viewOnly) {
                var lb = button(acts, nMis ? "Line " + nMis + " switch" + (nMis === 1 ? "" : "es") : "All switches lined", lineSwitches,
                    { cls: "primary", disabled: !nMis || !!why || (lining && !lining.finished), title: why || "Sends one switch command per misaligned switch, in route order, waiting for each ack" });
                lb.id = "route-line";
            }
            button(acts, "Flip direction", function () { route.flip = !route.flip; lining = null; compute(true); render(); host.redraw(); },
                { title: "Route from the other end of the train" });
            button(acts, "New destination", function () { setMode("dest"); });
            button(acts, "Clear route", clear);
            panel.appendChild(acts);
            if (viewOnly) panel.appendChild(el("p", "route-note", "View-only link: you can trace routes but not line switches."));
            else if (why && nMis) panel.appendChild(el("p", "route-note", why));
            if (lining) panel.appendChild(el("p", "route-note" + (lining.failed ? " missing" : ""), lining.msg));
            if (host.routeExtras) host.routeExtras(panel, { route: route, trainInfo: ti, role: role });   // XZX-36 auto-stop
            // grade
            if (p && p.points.length > 1) {
                var g = el("div", "route-grade");
                var mg = ti && ti.maxGrade;
                g.appendChild(el("div", null, "Max uphill " + fmtPct(p.maxUp) + " \u00b7 max downhill " + fmtPct(p.maxDown)));
                if (mg != null) {
                    var ex = p.exceed || [];
                    var line = ex.length
                        ? "Exceeds train max grade " + mg.toFixed(1) + "% on " + ex.length + " stretch" + (ex.length === 1 ? "" : "es") + " (peak " + fmtPct(Math.max.apply(null, ex.map(function (e) { return e.peak; }))) + ")"
                        : "Within train max grade " + mg.toFixed(1) + "%";
                    g.appendChild(el("div", ex.length ? "route-exceed" : "route-within", line));
                } else {
                    g.appendChild(el("div", "route-note", "Train max grade unknown (needs a loco with TE in the train)."));
                }
                g.appendChild(chart(p, mg));
                var legend = el("div", "route-legend");
                [["gentle", "< " + R.GRADE_GENTLE + "%"], ["moderate", R.GRADE_GENTLE + "\u2013" + R.GRADE_MODERATE + "%"], ["steep", "> " + R.GRADE_MODERATE + "%"]].forEach(function (b) {
                    var s = el("span", null, b[1]);
                    var i = el("i");
                    i.style.background = BAND_COLOR[b[0]];
                    s.insertBefore(i, s.firstChild);
                    legend.appendChild(s);
                });
                if (mg != null) { var s2 = el("span", null, "over train max"); var i2 = el("i"); i2.style.background = EXCEED_COLOR; s2.insertBefore(i2, s2.firstChild); legend.appendChild(s2); }
                g.appendChild(legend);
                panel.appendChild(g);
            }
        }

        // Elevation strip (ft, coloured by grade band) over a grade strip (%) with the train max as a dashed line.
        function chart(p, maxGrade) {
            var W = 300, H1 = 84, H2 = 46, PADL = 34, PADR = 6, GAP = 6;
            var H = H1 + GAP + H2 + 14;
            var root = svg("svg", { viewBox: "0 0 " + W + " " + H, width: "100%", "class": "route-chart", role: "img" });
            var pts = p.points, L = p.length || 1;
            var buckets = Math.min(pts.length, 240);
            var sampled = [];
            for (var b = 0; b < buckets; b++) {
                var i0 = Math.floor(b * pts.length / buckets), i1 = Math.max(i0 + 1, Math.floor((b + 1) * pts.length / buckets));
                var pk = pts[i0], zs = 0, n = 0;
                for (var i = i0; i < i1 && i < pts.length; i++) { zs += pts[i].z; n++; if (Math.abs(pts[i].grade) > Math.abs(pk.grade)) pk = pts[i]; }
                sampled.push({ d: pts[Math.min(i1, pts.length) - 1].d, z: zs / n, grade: pk.grade, idx: i0 });
            }
            var minZ = p.minZ, maxZ = p.maxZ;
            if (maxZ - minZ < 300) { var mid = (maxZ + minZ) / 2; minZ = mid - 150; maxZ = mid + 150; }
            var X = function (d) { return PADL + (W - PADL - PADR) * d / L; };
            var Y = function (z) { return 4 + (H1 - 8) * (1 - (z - minZ) / (maxZ - minZ)); };
            // exceed bands
            (p.exceed || []).forEach(function (e) {
                root.appendChild(svg("rect", { x: X(e.from), y: 0, width: Math.max(1.5, X(e.to) - X(e.from)), height: H1 + GAP + H2, fill: EXCEED_COLOR, "fill-opacity": "0.18" }));
            });
            // elevation area
            var area = "M" + X(0) + "," + H1;
            sampled.forEach(function (s) { area += " L" + X(s.d).toFixed(1) + "," + Y(s.z).toFixed(1); });
            area += " L" + X(L) + "," + H1 + " Z";
            root.appendChild(svg("path", { d: area, fill: "#3a463c", "fill-opacity": "0.55" }));
            for (var k = 1; k < sampled.length; k++) {
                var a = sampled[k - 1], c = sampled[k];
                var over = maxGrade != null && c.grade > maxGrade;
                root.appendChild(svg("line", { x1: X(a.d).toFixed(1), y1: Y(a.z).toFixed(1), x2: X(c.d).toFixed(1), y2: Y(c.z).toFixed(1),
                    stroke: over ? EXCEED_COLOR : BAND_COLOR[R.gradeBand(c.grade)], "stroke-width": "2.2", "stroke-linecap": "round" }));
            }
            var tz = function (z, y) {
                var t = svg("text", { x: PADL - 3, y: y, "text-anchor": "end", "class": "axis" });
                t.textContent = R.fmtFt(z);
                root.appendChild(t);
            };
            tz(maxZ, 10); tz(minZ, H1 - 2);
            // grade strip
            var top2 = H1 + GAP;
            var gMax = Math.max(2, Math.ceil(Math.max(Math.abs(p.maxUp), Math.abs(p.maxDown), maxGrade || 0)));
            var GY = function (g) { return top2 + H2 / 2 - (H2 / 2 - 2) * Math.max(-1, Math.min(1, g / gMax)); };
            root.appendChild(svg("line", { x1: PADL, x2: W - PADR, y1: GY(0), y2: GY(0), stroke: "#6b756c", "stroke-width": "1" }));
            var bw = Math.max(1, (W - PADL - PADR) / sampled.length);
            sampled.forEach(function (s) {
                var y0 = GY(0), y1 = GY(s.grade);
                var over = maxGrade != null && s.grade > maxGrade;
                root.appendChild(svg("rect", { x: (X(s.d) - bw).toFixed(1), y: Math.min(y0, y1).toFixed(1), width: bw.toFixed(2), height: Math.max(0.6, Math.abs(y1 - y0)).toFixed(1),
                    fill: over ? EXCEED_COLOR : BAND_COLOR[R.gradeBand(s.grade)] }));
            });
            if (maxGrade != null) {
                root.appendChild(svg("line", { x1: PADL, x2: W - PADR, y1: GY(maxGrade), y2: GY(maxGrade), stroke: EXCEED_COLOR, "stroke-width": "1.2", "stroke-dasharray": "4 3" }));
                var tm = svg("text", { x: W - PADR, y: GY(maxGrade) - 2, "text-anchor": "end", "class": "axis exceed" });
                tm.textContent = "train max " + maxGrade.toFixed(1) + "%";
                root.appendChild(tm);
            }
            var tg = svg("text", { x: PADL - 3, y: GY(gMax) + 8, "text-anchor": "end", "class": "axis" }); tg.textContent = "+" + gMax + "%"; root.appendChild(tg);
            var tg2 = svg("text", { x: PADL - 3, y: GY(-gMax), "text-anchor": "end", "class": "axis" }); tg2.textContent = "\u2212" + gMax + "%"; root.appendChild(tg2);
            var td = svg("text", { x: PADL, y: H - 2, "class": "axis" }); td.textContent = "0"; root.appendChild(td);
            var td2 = svg("text", { x: W - PADR, y: H - 2, "text-anchor": "end", "class": "axis" }); td2.textContent = R.fmtDist(L); root.appendChild(td2);
            // hover readout
            var cursor = svg("line", { x1: 0, x2: 0, y1: 0, y2: H1 + GAP + H2, stroke: "#fff4b0", "stroke-width": "1", visibility: "hidden" });
            root.appendChild(cursor);
            var readout = svg("text", { x: (PADL + W) / 2, y: H - 2, "text-anchor": "middle", "class": "axis readout" });
            root.appendChild(readout);
            root.addEventListener("pointermove", function (ev) {
                var rect = root.getBoundingClientRect();
                var vx = (ev.clientX - rect.left) * W / Math.max(1, rect.width);
                var d = Math.max(0, Math.min(L, (vx - PADL) / (W - PADL - PADR) * L));
                var lo = 0, hi = pts.length - 1;
                while (hi - lo > 1) { var m = (lo + hi) >> 1; if (pts[m].d < d) lo = m; else hi = m; }
                var q = pts[hi];
                hoverIdx = hi;
                cursor.setAttribute("x1", X(q.d)); cursor.setAttribute("x2", X(q.d)); cursor.setAttribute("visibility", "visible");
                readout.textContent = R.fmtDist(q.d) + " \u00b7 " + R.fmtFt(q.z) + " \u00b7 " + fmtPct(q.grade);
                host.redraw();
            });
            root.addEventListener("pointerleave", function () { hoverIdx = -1; cursor.setAttribute("visibility", "hidden"); readout.textContent = ""; host.redraw(); });
            return root;
        }

        // ---- canvas drawing (screen space via host.worldToScreen, so it follows the map's rotation) ----
        function strokePts(ctx, pts, i0, i1) {
            ctx.beginPath();
            for (var i = i0; i <= i1; i++) {
                var s = host.worldToScreen(pts[i].x, pts[i].y);
                if (i === i0) ctx.moveTo(s.sx, s.sy); else ctx.lineTo(s.sx, s.sy);
            }
            ctx.stroke();
        }
        function drawPath() {
            if (!route || !route.profile || !route.result || route.result.error) return;
            var ctx = host.ctx, pts = route.profile.points;
            if (pts.length < 2) return;
            ctx.save();
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            ctx.strokeStyle = "rgba(8,14,20,0.85)";
            ctx.lineWidth = 9;
            strokePts(ctx, pts, 0, pts.length - 1);
            ctx.strokeStyle = ROUTE_COLOR;
            ctx.lineWidth = 4.5;
            strokePts(ctx, pts, 0, pts.length - 1);
            (route.profile.exceed || []).forEach(function (e) {
                ctx.strokeStyle = EXCEED_COLOR;
                ctx.lineWidth = 5;
                strokePts(ctx, pts, Math.max(0, e.i0 - 1), e.i1);
            });
            // direction chevrons every ~90 px
            var acc = 0, prev = host.worldToScreen(pts[0].x, pts[0].y);
            ctx.fillStyle = "#e9f8ff";
            for (var i = 1; i < pts.length; i++) {
                var s = host.worldToScreen(pts[i].x, pts[i].y);
                var dx = s.sx - prev.sx, dy = s.sy - prev.sy, dl = Math.hypot(dx, dy);
                acc += dl;
                if (acc > 90 && dl > 0.01) {
                    acc = 0;
                    var ux = dx / dl, uy = dy / dl;
                    ctx.beginPath();
                    ctx.moveTo(s.sx + ux * 5, s.sy + uy * 5);
                    ctx.lineTo(s.sx - ux * 3 - uy * 3.5, s.sy - uy * 3 + ux * 3.5);
                    ctx.lineTo(s.sx - ux * 3 + uy * 3.5, s.sy - uy * 3 - ux * 3.5);
                    ctx.closePath();
                    ctx.fill();
                }
                prev = s;
            }
            ctx.restore();
        }
        function drawMarks() {
            if (!route) return;
            var ctx = host.ctx;
            ctx.save();
            var r = route.result;
            if (r && !r.error && route.profile && route.profile.points.length) {
                var pts = route.profile.points;
                var a = host.worldToScreen(pts[0].x, pts[0].y), z = host.worldToScreen(pts[pts.length - 1].x, pts[pts.length - 1].y);
                ctx.lineWidth = 2;
                ctx.strokeStyle = "#0b1410";
                ctx.fillStyle = "#5fe07a";
                ctx.beginPath(); ctx.arc(a.sx, a.sy, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                // destination flag
                ctx.fillStyle = ROUTE_COLOR;
                ctx.beginPath();
                ctx.moveTo(z.sx, z.sy); ctx.lineTo(z.sx, z.sy - 22); ctx.lineTo(z.sx + 13, z.sy - 17); ctx.lineTo(z.sx, z.sy - 12);
                ctx.closePath(); ctx.fill(); ctx.stroke();
                ctx.beginPath(); ctx.arc(z.sx, z.sy, 3.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                // switches: green = lined for the route, red = lined against, amber = unknown; number = order on the route
                (route.plan ? route.plan.switches : []).forEach(function (s) {
                    var p = host.worldToScreen(s.x, s.y);
                    var col = s.aligned ? "#5fe07a" : (s.unknown ? "#f0b43c" : "#ff4a4a");
                    ctx.beginPath(); ctx.arc(p.sx, p.sy, s.aligned ? 6 : 9, 0, Math.PI * 2);
                    ctx.fillStyle = col; ctx.fill();
                    ctx.lineWidth = 2; ctx.strokeStyle = "#0b1410"; ctx.stroke();
                    if (!s.aligned) {
                        ctx.font = "bold 10px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
                        ctx.fillStyle = "#1a0b0b"; ctx.fillText(String(s.order), p.sx, p.sy + 0.5);
                    }
                });
                if (hoverIdx >= 0 && hoverIdx < pts.length) {
                    var h = host.worldToScreen(pts[hoverIdx].x, pts[hoverIdx].y);
                    ctx.beginPath(); ctx.arc(h.sx, h.sy, 7, 0, Math.PI * 2);
                    ctx.strokeStyle = "#fff4b0"; ctx.lineWidth = 3; ctx.stroke();
                }
            } else if (route.dest) {
                var d = host.worldToScreen(route.dest.x, route.dest.y);
                ctx.strokeStyle = EXCEED_COLOR; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.arc(d.sx, d.sy, 8, 0, Math.PI * 2); ctx.stroke();
            }
            ctx.restore();
        }

        // "Route from this train" button for the engine / car panels.
        function addTrainButton(parent, item) {
            if (!item || !item.id) return;
            var box = el("div", "actions route-actions");
            button(box, route && route.trainId === item.id ? "Route: pick new destination" : "Route from this train", function () {
                if (route && route.trainId === item.id) setMode("dest");
                else startFor(item.id);
                render();
            }, { title: "Trace a route from this train's front to a spot you click, line its switches and see the grade profile" });
            parent.appendChild(box);
        }

        return {
            click: click,
            picking: function () { return !!mode; },
            drawPath: drawPath,
            drawMarks: drawMarks,
            addTrainButton: addTrainButton,
            clear: clear,
            // Programmatic use (and tests): route a train to a world spot.
            routeTo: function (frameId, x, y, label, snapCm) { startFor(frameId); return setDest({ x: x, y: y }, label || "Track", snapCm || 20000); },
            state: function () { return { mode: mode, route: route, lining: lining }; }
        };
    }

    window.RailRouteUI = { create: create };
})();
