// XZX-36: cruise control and auto-stop controls on the map.
//   Loco panel: target speed (mph), Engage cruise, Disengage, live status badge.
//   Route panel: "Auto-stop at destination" (off while switches are lined against the route), status badge.
// Only the local browser and full-control links get the buttons; view-only links see the badge.
// The game side (RRWorld autopilot.lua) does the driving; this file only sends "autopilot" commands and shows
// world.autopilot. Pure logic lives in autopilot.js (window.RailAutopilot).
(function () {
    "use strict";
    var A = window.RailAutopilot;
    var KEY = "raillink.autopilot.mph";

    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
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

    // host: { getWorld, frameById, consistOf, sendCommand, canCommand, features, setHint, routeState }
    function create(host) {
        if (!A) return null;
        var role = { local: true, role: "full", known: false };
        var lastMsg = "";
        var badges = [];     // { node, id }

        fetch("/api/me", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (doc) {
            if (doc) role = { local: !!doc.local, role: doc.role || (doc.local ? "full" : "view"), known: true };
        }).catch(function () {});

        function storedMph() {
            var v = Number(window.localStorage && localStorage.getItem(KEY));
            return isFinite(v) && v >= 2 && v <= 45 ? v : 15;
        }
        function storeMph(v) {
            try { localStorage.setItem(KEY, String(v)); } catch (e) { /* private mode */ }
        }
        function status() {
            var w = host.getWorld();
            return w && w.autopilot ? w.autopilot : null;
        }
        function nowSec() {
            var w = host.getWorld();
            return w && w.t ? Number(w.t) : Math.floor(Date.now() / 1000);
        }
        // Why the buttons are off ("" = usable).
        function whyNot() {
            if (!A.canControl(role)) return "View-only link: the autopilot needs a full-control link.";
            if (!host.canCommand()) return "The autopilot works while you host a loaded world.";
            var f = host.features();
            if (f.autopilot !== true) return "The autopilot needs the XZX-36 RRWorld build (restart the game to load it).";
            if (f.engines === false) return "Engine commands are turned off in this RRWorld build.";
            return "";
        }

        function badge(parent, id) {
            var b = el("div", "ap-badge off", "");
            b.setAttribute("role", "status");
            parent.appendChild(b);
            var entry = { node: b, id: id, dis: null, why: "" };
            badges.push(entry);
            paint(entry);
            return entry;
        }
        function paint(entry) {
            var node = entry.node;
            var st = A.statusFor(status(), entry.id, nowSec());
            // the Disengage button follows the live status (the panel is not rebuilt while it has focus)
            if (entry.dis) entry.dis.disabled = !!entry.why || !st.active;
            var text = st.text + (!st.active && lastMsg ? lastMsg : "");
            if (node.textContent !== text) node.textContent = text;
            var cls = "ap-badge " + st.cls;
            if (node.className !== cls) node.className = cls;
        }
        function refresh() {
            badges = badges.filter(function (b) { return document.body.contains(b.node); });
            badges.forEach(paint);
        }
        setInterval(refresh, 500);

        function send(args, label, done) {
            host.sendCommand("autopilot", args, {
                timeoutMs: 6000,
                onAck: function (ev) {
                    lastMsg = ev ? (ev.ok ? "" : " (" + (ev.msg || "refused") + ")") : "";
                    host.setHint(label + ": " + (ev ? (ev.ok ? "ok" : "refused") + (ev.msg ? " \u2014 " + ev.msg : "") : "no answer from the game"));
                    if (done) done(ev);
                    refresh();
                }
            });
        }
        function disengage(id) {
            send({ action: "disengage", id: id }, "Autopilot disengage");
        }

        // ---- loco panel ----
        function addEnginePanel(parent, item) {
            if (!item || !item.id) return;
            var box = el("div", "autopilot");
            box.appendChild(el("div", "ap-title", "Cruise control"));
            var entry = badge(box, item.id);
            parent.appendChild(box);
            if (!A.canControl(role)) return;   // view-only: status only
            var why = whyNot();
            var row = el("div", "ap-row");
            var lab = el("label", "ap-speed");
            lab.appendChild(el("span", null, "Target"));
            var input = el("input");
            input.type = "number";
            input.min = "2"; input.max = "45"; input.step = "1";
            input.value = String(storedMph());
            input.setAttribute("aria-label", "Target speed in mph");
            input.addEventListener("change", function () {
                var v = Math.max(2, Math.min(45, Math.round(Number(input.value) || storedMph())));
                input.value = String(v);
                storeMph(v);
            });
            lab.appendChild(input);
            lab.appendChild(el("span", null, "mph"));
            row.appendChild(lab);
            box.appendChild(row);
            var acts = el("div", "actions");
            var st = A.statusFor(status(), item.id, nowSec());
            button(acts, "Engage cruise", function () {
                var mph = Math.max(2, Math.min(45, Number(input.value) || storedMph()));
                storeMph(mph);
                var b = A.buildCruise(item.id, A.mphToMs(mph));
                if (b.error) { host.setHint("Cruise: " + b.error); return; }
                send(b.args, "Cruise " + mph + " mph");
            }, { cls: "primary", disabled: !!why || !item.loco,
                title: why || "Holds this speed with the regulator and brake. Set the reverser first; moving any lever yourself hands control back." });
            entry.dis = button(acts, "Disengage", function () { disengage(item.id); },
                { disabled: !!why || !st.active, title: why || "Closes the regulator and hands control back" });
            entry.why = why;
            box.appendChild(acts);
            if (why) box.appendChild(el("p", "note small", why));
        }

        // ---- route panel ----
        function routeExtras(panel, ctx) {
            var route = ctx && ctx.route;
            if (!route || !route.result || route.result.error) return;
            var box = el("div", "autopilot route-ap");
            box.appendChild(el("div", "ap-title", "Auto-stop"));
            var ti = ctx.trainInfo || null;
            var cars = ti && ti.consist ? ti.consist.cars.slice() : [];
            if (route.flip) cars.reverse();
            var loco = A.pickLoco(cars, ti && ti.consist ? ti.consist.lead : null);
            badge(box, loco ? loco.id : null);
            panel.appendChild(box);
            var warn = A.misalignedWarning(route.plan);
            if (warn) box.appendChild(el("p", "route-note missing ap-warn", warn));
            if (!A.canControl(role)) return;
            var why = whyNot();
            var mph = storedMph();
            var acts = el("div", "actions");
            var st = A.statusFor(status(), loco ? loco.id : null, nowSec());
            var blocked = why || warn || (!loco ? "No locomotive in this train." : "") ||
                (route.result.reversed ? "The route starts by backing up; use Flip direction." : "");
            var b1 = button(acts, "Auto-stop at destination (" + mph + " mph)", function () {
                var built = A.buildAutoStop({ route: route, cars: cars, loco: loco, targetMs: A.mphToMs(storedMph()) });
                if (built.error) { host.setHint("Auto-stop: " + built.error); return; }
                send(built.args, "Auto-stop (" + A.fmtFeet(built.stopCm) + ")");
            }, { cls: "primary", disabled: !!blocked,
                title: blocked || "Drives to the destination at up to the cruise target speed and stops there. Set the reverser first; moving any lever yourself hands control back." });
            b1.id = "route-autostop";
            if (st.active) button(acts, "Disengage", function () { disengage(loco.id); });
            box.appendChild(acts);
            if (blocked && !warn) box.appendChild(el("p", "route-note", blocked));
            box.appendChild(el("p", "route-note", "Top speed is the cruise target from the loco panel. Line the switches, set the reverser, then engage."));
        }

        // Ids of the train a frame belongs to: the frame itself plus every car coupled to it.
        function trainIds(id) {
            var ids = [];
            if (id == null || id === "") return ids;
            ids.push(id);
            var f = host.frameById ? host.frameById(id) : null;
            var c = f && host.consistOf ? host.consistOf(f) : null;
            ((c && c.cars) || []).forEach(function (car) { if (car && car.id != null) ids.push(car.id); });
            return ids;
        }

        // Clearing the route while auto-stop drives offers to disengage it, but only when the cleared route is the
        // auto-stop train's own route. Clearing (or replacing) another train's route leaves the auto-stop alone.
        function onRouteClear(cleared) {
            var ap = status();
            if (!ap || !ap.active || ap.mode !== "auto_stop") return;
            if (!cleared || cleared.trainId == null) return;
            if (!A.routeIsAutoStopTrain(ap, trainIds(cleared.trainId), trainIds(ap.id))) return;
            if (!A.canControl(role) || !host.canCommand()) return;
            var ok = typeof window.confirm === "function" ? window.confirm("Auto-stop is driving to this route's destination. Disengage it too? (Cancel keeps it driving.)") : true;
            if (ok) disengage(ap.id);
        }

        return { addEnginePanel: addEnginePanel, routeExtras: routeExtras, onRouteClear: onRouteClear, refresh: refresh,
            role: function () { return role; } };
    }

    window.RailAutopilotUI = { create: create };
})();
