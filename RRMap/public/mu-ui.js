// XZX-37: the "MU sync" box on the loco panel (and the route panel when the routed train has 2+ locos).
// Shows "MU synced (N locos)", which helpers follow (and which run inverted), and a "Sync locos (MU)" switch for
// the local browser / full-control links. View-only links see the status only. Logic in mu.js (window.RailMU).
(function () {
    "use strict";
    var U = window.RailMU;

    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }

    // host: { getWorld, frameById, frameTitle, sendCommand, canCommand, features, setHint }
    function create(host) {
        if (!U) return null;
        var role = { local: true, role: "full", known: false };
        var boxes = [];      // { box, id, badge, note, btn, why }
        var pending = {};    // id -> enabled value sent, until world.mu shows it

        fetch("/api/me", { cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (doc) {
            if (doc) role = { local: !!doc.local, role: doc.role || (doc.local ? "full" : "view"), known: true };
        }).catch(function () {});

        function labelOf(id) {
            var f = host.frameById ? host.frameById(id) : null;
            return f && host.frameTitle ? host.frameTitle(f) : "";
        }
        function consist(id) { return U.consistFor(host.getWorld(), id); }

        function paint(e) {
            var c = consist(e.id);
            var st = U.statusFor(c);
            e.box.style.display = st.show ? "" : "none";
            if (!st.show) return;
            var title = "MU sync (" + c.count + " locos)";
            if (e.title.textContent !== title) e.title.textContent = title;
            if (e.badge.textContent !== st.text) e.badge.textContent = st.text;
            var cls = "ap-badge " + st.cls;
            if (e.badge.className !== cls) e.badge.className = cls;
            var note = U.noteFor(c, labelOf);
            if (e.note.textContent !== note) e.note.textContent = note;
            if (e.btn) {
                var why = U.whyNot(role, host.canCommand(), host.features());
                var label = "Sync locos (MU): " + (c.enabled ? "ON" : "OFF");
                if (e.btn.textContent !== label) e.btn.textContent = label;
                e.btn.setAttribute("aria-pressed", c.enabled ? "true" : "false");
                e.btn.className = c.enabled ? "primary mu-toggle" : "mu-toggle";
                e.btn.disabled = !!why || c.driven || pending[e.id] !== undefined;
                e.btn.title = why || (c.driven ? "The autopilot is driving this train; disengage it first." :
                    (c.enabled ? "Turn off to drive these locos one by one (yard work)." : "Turn on to move every loco's levers together."));
                if (e.why.textContent !== why) e.why.textContent = why;
            }
        }
        function refresh() {
            boxes = boxes.filter(function (b) { return document.body.contains(b.box); });
            var w = host.getWorld();
            boxes.forEach(function (e) {
                var c = consist(e.id);
                if (pending[e.id] !== undefined && (!c || c.enabled === pending[e.id] || Date.now() > e.pendingUntil)) delete pending[e.id];
                paint(e);
            });
            return w;
        }
        setInterval(refresh, 500);

        function toggle(e) {
            var c = consist(e.id);
            if (!c) return;
            var want = !c.enabled;
            var built = U.buildToggle(e.id, want);
            if (built.error) { host.setHint("MU sync: " + built.error); return; }
            pending[e.id] = want;
            e.pendingUntil = Date.now() + 6000;
            paint(e);
            host.sendCommand(built.cmd, built.args, {
                timeoutMs: 6000,
                onAck: function (ev) {
                    host.setHint("MU sync " + (want ? "on" : "off") + ": " +
                        (ev ? (ev.ok ? "ok" : "refused") + (ev.msg ? " \u2014 " + ev.msg : "") : "no answer from the game"));
                    if (!ev || !ev.ok) delete pending[e.id];
                    paint(e);
                }
            });
        }

        // Adds the box for loco `id` (hidden while the loco is not in a multi-loco train).
        function addBox(parent, id, cls) {
            if (id == null) return null;
            var box = el("div", "autopilot mu-sync" + (cls ? " " + cls : ""));
            var e = { box: box, id: id, title: el("div", "ap-title", "MU sync"), badge: el("div", "ap-badge off", ""),
                note: el("p", "note small mu-note", ""), btn: null, why: el("p", "note small", "") };
            e.badge.setAttribute("role", "status");
            box.appendChild(e.title);
            box.appendChild(e.badge);
            box.appendChild(e.note);
            if (U.whyNot(role, true, { mu_sync: true }).indexOf("View-only") !== 0) {
                var acts = el("div", "actions");
                var b = el("button", "mu-toggle", "Sync locos (MU)");
                b.type = "button";
                b.addEventListener("click", function () { toggle(e); });
                acts.appendChild(b);
                box.appendChild(acts);
                box.appendChild(e.why);
                e.btn = b;
            }
            parent.appendChild(box);
            boxes.push(e);
            paint(e);
            return e;
        }

        function addEnginePanel(parent, item) {
            if (!item || !item.id) return;
            addBox(parent, item.id);
        }
        // Route panel: the box for the first loco of the routed train that is in a multi-loco train.
        function routeExtras(panel, ctx) {
            var ti = ctx && ctx.trainInfo;
            var cars = ti && ti.consist ? ti.consist.cars : [];
            for (var i = 0; i < cars.length; i++) {
                if (cars[i] && cars[i].loco && consist(cars[i].id)) { addBox(panel, cars[i].id, "route-mu"); return; }
            }
        }

        return { addEnginePanel: addEnginePanel, routeExtras: routeExtras, refresh: refresh, role: function () { return role; } };
    }

    window.RailMUUI = { create: create };
})();
