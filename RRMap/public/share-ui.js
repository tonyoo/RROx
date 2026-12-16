// Share panel (XZX-29). Only the host on localhost gets the panel; a remote visitor just gets a role badge.
(function () {
    "use strict";
    var bar = document.getElementById("bar");
    if (!bar) return;

    function el(tag, cls, text) {
        var n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }

    function getJson(url) {
        return fetch(url, { cache: "no-store" }).then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (doc) { return { ok: res.ok, status: res.status, doc: doc }; });
        });
    }

    function postJson(url, body) {
        return fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (doc) {
                if (!res.ok) throw new Error(doc.error || ("HTTP " + res.status));
                return doc;
            });
        });
    }

    function copyText(text, input) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return fallbackCopy(text, input); });
        }
        return Promise.resolve(fallbackCopy(text, input));
    }
    function fallbackCopy(text, input) {
        try {
            var t = input || document.createElement("input");
            if (!input) { t.value = text; document.body.appendChild(t); }
            t.select();
            var ok = document.execCommand("copy");
            if (!input) document.body.removeChild(t);
            return ok;
        } catch (e) { return false; }
    }

    function ago(ms) {
        var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
        if (s < 90) return s + " s ago";
        if (s < 5400) return Math.round(s / 60) + " min ago";
        return Math.round(s / 3600) + " h ago";
    }
    function left(ms) {
        var s = Math.max(0, Math.round((ms - Date.now()) / 1000));
        if (s < 5400) return Math.max(1, Math.round(s / 60)) + " min left";
        return Math.round(s / 3600) + " h left";
    }

    getJson("/api/me").then(function (me) {
        if (!me.ok) return;
        if (!me.doc.local) {
            var badge = el("span", "share-badge", me.doc.role === "full" ? "Shared: full control" : "Shared: view only");
            badge.title = me.doc.role === "full" ? "You can run train commands as the host" : "You can look but not send commands";
            var spacer = bar.querySelector(".spacer");
            bar.insertBefore(badge, spacer || null);
            return;
        }
        getJson("/api/share").then(function (r) { if (r.ok) buildPanel(r.doc); });
    });

    function buildPanel(first) {
        var btn = el("button", null, "Share");
        btn.type = "button";
        btn.id = "share-open";
        btn.setAttribute("aria-pressed", "false");
        btn.title = "Make one-time invite links for friends";
        var settingsBtn = document.getElementById("settings-open");
        bar.insertBefore(btn, settingsBtn || null);

        var panel = el("aside");
        panel.id = "share";
        panel.hidden = true;
        var head = el("div", "sheet-head");
        head.appendChild(el("h2", null, "Share the map"));
        var close = el("button", null, "Close");
        close.type = "button";
        head.appendChild(close);
        panel.appendChild(head);
        var body = el("div");
        panel.appendChild(body);
        document.body.appendChild(panel);

        var state = first;
        var created = null;   // {kind, url} shown right after creation
        var error = "";
        var timer = null;

        function render() {
            body.textContent = "";
            body.appendChild(el("p", "share-warn", state.warning));
            body.appendChild(el("p", "share-note", state.forward));
            if (!state.remote) {
                body.appendChild(el("p", "share-off", "Remote access is off."));
                var on = el("button", null, "Turn on remote sharing");
                on.type = "button";
                on.title = "Same as Settings > Share the map";
                on.addEventListener("click", function () {
                    on.disabled = true;
                    postJson("/api/share/settings", { remote: true }).then(function () {
                        var tries = 0;
                        (function wait() {
                            getJson("/api/share").then(function (r) {
                                if (r.ok && r.doc.remote) { state = r.doc; render(); try { document.dispatchEvent(new CustomEvent("raillink-share-changed")); } catch (e) {} return; }
                                if (++tries < 40) setTimeout(wait, 250); else { error = "remote sharing did not come on; see Settings"; render(); }
                            }, function () { if (++tries < 40) setTimeout(wait, 250); });
                        })();
                    }, function (e) { error = e.message; render(); });
                });
                body.appendChild(on);
                body.appendChild(el("p", "share-note", "You can also use Settings > Share the map."));
                return;
            }
            var pub = state.public || {};
            body.appendChild(el("p", "share-note", pub.host
                ? "Links use http://" + pub.host + ":" + pub.port + " (" + (pub.source === "config" ? "from rrmap.json" : "detected public IP") + "). A home IP can change; make new links if it does."
                : "Could not find your public IP. Set \"public_host\" in rrmap.json, or replace <your-public-ip> in the link."));
            var row = el("div", "share-actions");
            var v = el("button", null, "New view link");
            v.type = "button";
            var f = el("button", "danger", "New full link");
            f.type = "button";
            f.title = "Same permissions as you, including train commands";
            row.appendChild(v);
            row.appendChild(f);
            body.appendChild(row);
            v.addEventListener("click", function () { make("view"); });
            f.addEventListener("click", function () { make("full"); });
            if (error) body.appendChild(el("p", "share-err", error));
            if (created) {
                var box = el("div", "share-new");
                box.appendChild(el("div", "share-label", "New " + created.kind + " link (works once):"));
                var input = el("input");
                input.type = "text";
                input.readOnly = true;
                input.value = created.url;
                var cp = el("button", null, "Copy");
                cp.type = "button";
                cp.addEventListener("click", function () {
                    copyText(created.url, input).then(function (ok) { cp.textContent = ok ? "Copied" : "Press Ctrl+C"; });
                });
                box.appendChild(input);
                box.appendChild(cp);
                body.appendChild(box);
            }
            body.appendChild(el("h3", null, "Open links (" + state.invites.length + ")"));
            if (!state.invites.length) body.appendChild(el("p", "share-note", "None."));
            state.invites.forEach(function (i) {
                var r = el("div", "share-row");
                r.appendChild(el("span", "share-kind " + i.kind, i.kind));
                r.appendChild(el("span", "share-grow", left(i.expires)));
                var c = el("button", null, "Copy");
                c.type = "button";
                c.addEventListener("click", function () { copyText(i.url).then(function (ok) { c.textContent = ok ? "Copied" : "Failed"; }); });
                var x = el("button", null, "Revoke");
                x.type = "button";
                x.addEventListener("click", function () { revoke({ type: "invite", id: i.id }); });
                r.appendChild(c);
                r.appendChild(x);
                body.appendChild(r);
            });
            body.appendChild(el("h3", null, "Shared access (" + state.sessions.length + ")"));
            if (!state.sessions.length) body.appendChild(el("p", "share-note", "Nobody has shared access right now."));
            state.sessions.forEach(function (s) {
                var r = el("div", "share-row");
                r.appendChild(el("span", "share-kind " + s.kind, s.kind === "full" ? "full" : "view"));
                var info = el("span", "share-grow", s.ip + ", seen " + ago(s.last_seen));
                info.title = "IP " + s.ip + "\nJoined " + new Date(s.created).toLocaleString() + (s.ua ? "\n" + s.ua : "");
                r.appendChild(info);
                var x = el("button", null, "Revoke");
                x.type = "button";
                x.addEventListener("click", function () { revoke({ type: "session", id: s.id }); });
                r.appendChild(x);
                body.appendChild(r);
            });
            var mem = el("label", "share-remember");
            var cb = el("input");
            cb.type = "checkbox";
            cb.id = "share-remember-ip";
            cb.checked = state.remember_by_ip !== false;
            cb.addEventListener("change", function () {
                error = "";
                postJson("/api/share/remember", { remember_by_ip: cb.checked }).then(refresh, function (e) { error = e.message; refresh(); });
            });
            mem.appendChild(cb);
            mem.appendChild(document.createTextNode(" Remember by IP"));
            body.appendChild(mem);
            body.appendChild(el("p", "share-note", "On: a visitor who used a link gets their access back by reopening the map, even if their browser lost the cookie. Everyone behind the same router or IP (same household, office or mobile network) shares that access, so turn this off if that matters. Off: only the browser that opened the link gets it back."));
            if (state.invites.length || state.sessions.length) {
                var all = el("button", "danger", "Reset all shared access");
                all.id = "share-reset-all";
                all.title = "Ends every shared session and cancels unused links";
                all.type = "button";
                all.addEventListener("click", function () { revoke({ all: true }); });
                body.appendChild(all);
            }
        }

        function refresh() {
            getJson("/api/share").then(function (r) { if (r.ok) { state = r.doc; render(); } });
        }
        function make(kind) {
            error = "";
            postJson("/api/share/invite", { kind: kind }).then(function (doc) {
                created = { kind: doc.kind, url: doc.url };
                refresh();
                render();
            }, function (e) { error = e.message; render(); });
        }
        function revoke(what) {
            error = "";
            if (what.all) created = null;
            postJson("/api/share/revoke", what).then(refresh, function (e) { error = e.message; render(); });
        }
        function setOpen(open) {
            panel.hidden = !open;
            btn.setAttribute("aria-pressed", open ? "true" : "false");
            if (timer) { clearInterval(timer); timer = null; }
            if (open) { refresh(); timer = setInterval(function () { if (!panel.contains(document.activeElement) || document.activeElement.tagName !== "INPUT") refresh(); }, 5000); }
        }
        btn.addEventListener("click", function () { setOpen(panel.hidden); });
        document.addEventListener("raillink-share-changed", function () { created = null; error = ""; refresh(); });
        close.addEventListener("click", function () { setOpen(false); });
        render();
    }
})();
