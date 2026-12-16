// RailLink status page (Phase 5 hub view). Reads /api/status and /api/events; refreshes on the
// /api/stream push and on a 2 s timer. textContent only.
(function () {
    "use strict";
    var lastEvent = 0;
    var events = [];

    function el(id) { return document.getElementById(id); }

    function fill(dl, rows) {
        while (dl.firstChild) dl.removeChild(dl.firstChild);
        rows.forEach(function (r) {
            var dt = document.createElement("dt");
            dt.textContent = r[0];
            var dd = document.createElement("dd");
            dd.textContent = r[1] == null || r[1] === "" ? "-" : String(r[1]);
            if (r[2]) dd.className = r[2];
            dl.appendChild(dt);
            dl.appendChild(dd);
        });
    }

    function ago(ms) {
        if (ms == null) return "-";
        var s = Math.round(ms / 1000);
        return s < 1 ? "just now" : s + " s ago";
    }

    function render(st) {
        var t = st.transport || {};
        var hub = t.hub || {};
        var w = t.watch || {};
        var active = t.active === "hub" ? "Hub (push + commands through the hub)" : "Files (map server watches the bridge folder)";
        fill(el("transport-list"), [
            ["Active", active, "good"],
            ["ipc setting", t.ipc],
            ["Hub", hub.state === "connected" ? "connected on 127.0.0.1:" + hub.port + " (pid " + hub.hub_pid + ", " + hub.connected_for_s + " s)" : hub.state, hub.state === "connected" ? "good" : ""],
            ["Hub note", hub.last_error],
            ["Folder watch", w.watching ? "on (plus a " + w.poll_ms + " ms safety poll)" : "off, polling only" + (w.watch_error ? " (" + w.watch_error + ")" : ""), w.watching ? "good" : "bad"],
            ["Page push", "SSE, " + (t.sse_clients || 0) + " page(s) listening"],
            ["Last snapshot", t.last_world ? "seq " + t.last_world.seq + " via " + t.last_world.via + ", " + ago(t.last_world.ms_ago) : "none yet"],
            ["Bridge", st.bridge],
            ["Map server", "127.0.0.1:" + st.port + " (pid " + st.server_pid + ")"],
        ]);
        var x = st.exporter || {};
        var live = x.state === "live";
        fill(el("exporter-list"), [
            ["State", x.state, live ? "good" : "bad"],
            ["Level", x.level],
            ["Seq", x.seq],
            ["Snapshot age", x.age_s == null ? "-" : x.age_s + " s"],
            ["Role", x.host == null ? "-" : (x.host ? "host" : "client (host-only tools are off)")],
            ["Frames / players", (x.frames == null ? "-" : x.frames) + " / " + (x.players == null ? "-" : x.players)],
            ["Commands seen / done", (x.last_seen_id == null ? "-" : x.last_seen_id) + " / " + (x.last_done_id == null ? "-" : x.last_done_id)],
            ["Boot", x.boot_id],
        ]);
        var lg = st.rrworld_log || {};
        el("log-meta").textContent = lg.found ? lg.path + " (written " + lg.age_s + " s ago)" : "Log not found: " + (lg.path || "?");
        el("watchdog").textContent = lg.watchdog ? "Last watchdog line: " + lg.watchdog : "No watchdog line in the log tail.";
        el("log-tail").textContent = (lg.tail || []).join("\n");
        el("headline").textContent = (live ? "Game live" : "Game " + (x.state || "unknown")) + " · " + (t.active === "hub" ? "via hub" : "via files");
    }

    function renderEvents() {
        var ol = el("events");
        while (ol.firstChild) ol.removeChild(ol.firstChild);
        events.slice(-50).reverse().forEach(function (e) {
            var li = document.createElement("li");
            var when = e.t ? new Date(e.t * 1000).toLocaleTimeString() : "";
            var parts = [when, e.kind || e.type || "event"];
            if (e.id != null) parts.push("#" + e.id);
            if (e.cmd) parts.push(String(e.cmd));
            if (e.ok === true) parts.push("ok");
            if (e.ok === false) parts.push("failed");
            if (e.msg) parts.push(String(e.msg));
            li.textContent = parts.join(" · ");
            if (e.ok === false) li.className = "bad";
            ol.appendChild(li);
        });
    }

    function refresh() {
        fetch("/api/status", { cache: "no-store" }).then(function (r) { return r.json(); }).then(render).catch(function () {
            el("headline").textContent = "Map server not answering";
        });
    }

    function refreshEvents() {
        fetch("/api/events?after=" + lastEvent, { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (d) {
            var rows = (d && d.events) || [];
            rows.forEach(function (e) {
                var s = Number(e.seq) || 0;
                if (s < lastEvent) { events = []; }
                if (s > lastEvent) lastEvent = s;
                events.push(e);
            });
            if (events.length > 200) events = events.slice(-200);
            if (rows.length) renderEvents();
        }).catch(function () {});
    }

    el("ping").addEventListener("click", function () {
        el("tool-result").textContent = "Sending ping...";
        fetch("/api/command", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cmd: "ping", args: {} }) })
            .then(function (r) { return r.json(); })
            .then(function (d) {
                el("tool-result").textContent = d.error ? "Ping not sent: " + d.error : "Ping queued as #" + d.id + " via " + (d.via || "files") + ". The game answers in Events when it is running and you are the host.";
            })
            .catch(function () { el("tool-result").textContent = "Ping not sent: map server not answering."; });
    });

    if (typeof EventSource !== "undefined") {
        var es = new EventSource("/api/stream");
        es.addEventListener("events", refreshEvents);
        es.addEventListener("status", refresh);
    }
    refresh();
    refreshEvents();
    setInterval(refresh, 2000);
    setInterval(refreshEvents, 2000);
})();

// XZX-55: theme picker (shared with the map through localStorage "raillink-theme").
(function () {
    var T = window.RRTheme, sel = document.getElementById("theme");
    if (!T || !sel) return;
    function sync() { sel.value = T.state.mode; }
    sel.addEventListener("change", function () { T.setMode(sel.value); });
    T.onChange(sync);
    sync();
})();
