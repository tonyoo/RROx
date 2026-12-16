// XZX-54: the RailLink control window page. Talks only to the control server on 127.0.0.1 (release/control.js).
// The token comes from ?t= (the launcher opens the window with it), is kept in sessionStorage (survives a reload),
// and is removed from the address bar. The open EventSource on /control/api/live is what tells RailLink this
// window is open: when it closes for good (window closed), RailLink stops after a short grace; a reload reconnects in time.
(function () {
    "use strict";
    var qs = new URLSearchParams(location.search);
    var token = qs.get("t") || sessionStorage.getItem("raillink-token") || "";
    if (qs.get("t")) { sessionStorage.setItem("raillink-token", token); history.replaceState(null, "", "/"); }
    var winId = sessionStorage.getItem("raillink-win");
    if (!winId) { winId = "w" + Math.random().toString(36).slice(2, 12); sessionStorage.setItem("raillink-win", winId); }
    var $ = function (id) { return document.getElementById(id); };
    var isOff = false;      // RailLink said it is going off (Quit / window closed): final
    var offByFail = false;  // nothing answers for about 10 s (e.g. RailLink.exe --stop); cleared when it answers again
    var FT = 3.28084;

    function api(name, body) {
        var o = { method: body ? "POST" : "GET", headers: { "X-RailLink-Token": token }, cache: "no-store" };
        if (body) { o.headers["Content-Type"] = "application/json"; o.body = JSON.stringify(body); }
        return fetch("/control/api/" + name, o).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || ("HTTP " + r.status)); return j; });
        });
    }
    function say(text, cls) { var m = $("msg"); m.textContent = text || ""; m.className = cls || "muted"; }
    function set(id, text, cls) { var e = $(id); e.textContent = text; e.className = cls || ""; }
    function showOff() {
        isOff = true;
        $("off").hidden = false;
        set("state", "off", "pill bad");
        document.title = "RailLink (off)";
    }
    function ago(s) {
        if (s == null) return "";
        if (s < 60) return s + " s ago";
        if (s < 3600) return Math.round(s / 60) + " min ago";
        return Math.round(s / 3600) + " h ago";
    }

    // Theme (XZX-55 theme.js): this window keeps its own choice (another origin than the map), same default and keys.
    var themeSel = $("theme");
    if (window.RRTheme) {
        themeSel.value = window.RRTheme.readMode();
        themeSel.addEventListener("change", function () { window.RRTheme.setMode(themeSel.value); });
        window.RRTheme.onChange(function (s) { themeSel.value = s.mode; });
    } else themeSel.parentNode.hidden = true;

    if (!token) { say("No token: open this window from RailLink.exe (start it again).", "bad"); }

    var failures = 0;
    function refresh() {
        if (isOff) return;
        api("status").then(function (st) {
            failures = 0;
            if (offByFail) { offByFail = false; $("off").hidden = true; document.title = "RailLink"; }
            $("ver").textContent = "v" + st.version + (st.mode === "background" ? "" : " (console)");
            var ex = st.exporter || {};
            var live = ex.state === "live";
            set("s-game", ex.state ? (ex.state + (ex.age_s != null ? ", world.json " + ago(ex.age_s) : "")) : "no data yet (start the game with RRWorld)", live ? "ok" : (ex.state ? "warn" : "muted"));
            set("s-level", ex.level || "-", "");
            set("s-bridge", (st.bridge && st.bridge.dir || "-") + (st.bridge && st.bridge.which === "old" ? " (old RROxBridge, until the game restarts)" : ""), "");
            var hub = st.hub || {};
            set("s-hub", (hub.state || "unknown") + (st.transport ? " (using " + st.transport + ")" : ""), /connected/.test(hub.state || "") ? "ok" : "warn");
            set("s-map", st.map && st.map.up ? st.map.url + " (port " + st.map.port + ", bound " + (st.map.bound || "?") + ")" : "not answering", st.map && st.map.up ? "ok" : "bad");
            var sh = st.map && st.map.remote;
            set("s-share", sh ? "ON: people with a one-time invite link can open the map" + (st.map.lan && st.map.lan.length ? " (" + st.map.lan.join(", ") + ")" : "") : "off (this PC only)", sh ? "warn" : "");
            var a = st.art || {};
            var txt = a.text || "-";
            set("s-art", txt, a.state === "ready" ? "ok" : (a.state === "building" ? "warn" : (a.state ? "bad" : "")));
            $("b-art").disabled = a.state === "building";
            $("b-inv-view").disabled = $("b-inv-full").disabled = !sh;
            var ok = st.map && st.map.up;
            set("state", ok ? (live ? "running, game connected" : "running") : "map down", ok ? (live ? "pill ok" : "pill warn") : "pill bad");
        }).catch(function (e) {
            failures++;
            set("state", "not answering", "pill bad");
            if (failures >= 5 && !offByFail) { offByFail = true; $("off").hidden = false; set("state", "off", "pill bad"); document.title = "RailLink (off)"; }
            if (/token/.test(e.message)) say("The token is not valid any more: close this window and start RailLink.exe again.", "bad");
        });
    }

    // Live connection: log lines, "off" notice, and the signal that this window is open.
    var log = $("log");
    function addLines(lines) {
        var atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 20;
        var frag = document.createDocumentFragment();
        lines.forEach(function (l) {
            var d = new Date(l.t);
            frag.appendChild(document.createTextNode(d.toTimeString().slice(0, 8) + "  " + l.text + "\n"));
        });
        log.appendChild(frag);
        while (log.childNodes.length > 1500) log.removeChild(log.firstChild);
        if (atBottom) log.scrollTop = log.scrollHeight;
    }
    var es = null;
    var lastOpen = 0;
    function connect() {
        if (!token || isOff) return;
        es = new EventSource("/control/api/live?t=" + encodeURIComponent(token) + "&w=" + encodeURIComponent(winId));
        es.addEventListener("logs", function (ev) { log.textContent = ""; addLines(JSON.parse(ev.data)); });
        es.addEventListener("log", function (ev) { addLines([JSON.parse(ev.data)]); });
        es.addEventListener("off", function () { showOff(); try { es.close(); } catch (e) {} });
        es.onopen = function () { lastOpen = Date.now(); };
    }
    connect();
    window.addEventListener("pagehide", function () {
        try { navigator.sendBeacon("/control/api/bye", new Blob([JSON.stringify({ t: token, w: winId })], { type: "text/plain" })); } catch (e) {}
    });

    function act(btn, name, body, okText) {
        $(btn).addEventListener("click", function () {
            say("...");
            api(name, body).then(function (r) { say(r.msg || okText || "done", "ok"); refresh(); }).catch(function (e) { say(e.message, "bad"); });
        });
    }
    act("b-map", "open-map", {}, "map opened in your browser");
    act("b-art", "rebuild-art", {});
    act("b-bridge", "open-folder", { which: "bridge" });
    act("b-logs", "open-folder", { which: "logs" });
    $("b-restart").addEventListener("click", function () {
        say("restarting the map server and the hub (a few seconds)...");
        api("restart", {}).catch(function () {});
        setTimeout(refresh, 4000);
    });
    function invite(kind) {
        api("invite", { kind: kind }).then(function (r) {
            $("invite").hidden = false;
            $("invite-url").value = r.url;
            $("invite-note").textContent = (kind === "full" ? "Full control: can run commands in your game. " : "View only. ") + "Works once; expires " + new Date(r.expires).toLocaleString() + ". Access ends when RailLink stops, or when the game restarts or reloads the world.";
            say("");
        }).catch(function (e) { say(e.message, "bad"); });
    }
    $("b-inv-view").addEventListener("click", function () { invite("view"); });
    $("b-inv-full").addEventListener("click", function () { if (confirm("A full link lets that person drive trains and throw switches in your game until it is revoked or RailLink stops. Create it?")) invite("full"); });
    $("invite-copy").addEventListener("click", function () {
        var v = $("invite-url").value;
        (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject()).then(function () { say("link copied", "ok"); }).catch(function () { $("invite-url").select(); document.execCommand("copy"); say("link copied", "ok"); });
    });
    $("quit").addEventListener("click", function () {
        if (!confirm("Quit RailLink? This stops the map server, the hub and the bridge to the game. Map tabs will show \"RailLink is off\". The game keeps running.")) return;
        api("quit", {}).then(function () { showOff(); try { es.close(); } catch (e) {} setTimeout(function () { window.close(); }, 3000); }).catch(function (e) { say(e.message, "bad"); });
    });

    function loadSettings() {
        api("settings").then(function (s) {
            $("set-remote").checked = !!s.remote;
            $("set-openmap").checked = s.open_map !== false;
            $("set-game").value = s.game_dir || "";
            $("set-game").placeholder = s.found_game ? "found through Steam: " + s.found_game : "not found: paste the Railroads Online folder";
        }).catch(function () {});
    }
    $("set-save").addEventListener("click", function () {
        $("set-msg").textContent = "saving...";
        api("settings", { remote: $("set-remote").checked, open_map: $("set-openmap").checked, game_dir: $("set-game").value.trim() }).then(function (r) {
            $("set-msg").textContent = r.msg || "saved";
            $("set-msg").className = r.warn ? "warn" : "ok";
            loadSettings(); setTimeout(refresh, 1500);
        }).catch(function (e) { $("set-msg").textContent = e.message; $("set-msg").className = "bad"; });
    });

    api("log").then(function (r) { if (r.file) $("log-file").textContent = r.file; }).catch(function () {});
    loadSettings();
    refresh();
    setInterval(refresh, 2000);
})();
