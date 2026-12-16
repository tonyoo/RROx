// "Share the map" setting (XZX-41). Adds a section to the Settings panel, only for the host on localhost
// (never for shared view / full sessions). Talks to the localhost-only /api/share/settings endpoint.
(function () {
    "use strict";
    var settings = document.getElementById("settings");
    if (!settings) return;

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
    function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

    getJson("/api/me").then(function (me) {
        if (!me.ok || !me.doc.local) return;
        getJson("/api/share/settings").then(function (r) { if (r.ok) build(r.doc); });
    });

    function build(first) {
        var box = el("div");
        box.id = "share-settings";
        box.appendChild(el("h3", null, "Share the map"));

        var row = el("label", "color share-toggle");
        row.appendChild(el("span", null, "Share the map (remote access)"));
        var toggle = el("input");
        toggle.type = "checkbox";
        toggle.id = "share-remote";
        row.appendChild(toggle);
        box.appendChild(row);

        var hostRow = el("label", "color share-field");
        hostRow.appendChild(el("span", null, "Public IP / hostname"));
        var host = el("input");
        host.type = "text";
        host.id = "share-public-host";
        host.placeholder = "auto-detect";
        host.autocomplete = "off";
        hostRow.appendChild(host);
        box.appendChild(hostRow);

        var portRow = el("label", "color share-field");
        portRow.appendChild(el("span", null, "Port"));
        var port = el("input");
        port.type = "number";
        port.id = "share-public-port";
        port.min = "1";
        port.max = "65535";
        portRow.appendChild(port);
        box.appendChild(portRow);

        var save = el("button", null, "Save address");
        save.type = "button";
        save.id = "share-save-address";
        var saveRow = el("div", "actions");
        saveRow.appendChild(save);
        box.appendChild(saveRow);

        var note = el("p", "share-note");
        box.appendChild(note);
        var status = el("p", "share-status");
        status.id = "share-settings-status";
        box.appendChild(status);
        var envNote = el("p", "share-warn");
        envNote.hidden = true;
        box.appendChild(envNote);
        settings.appendChild(box);

        var state = first;
        var busy = false;

        function fill(doc) {
            state = doc;
            toggle.checked = !!doc.remote;
            toggle.disabled = busy || !!doc.env_remote;
            if (document.activeElement !== host) host.value = doc.public_host || "";
            if (document.activeElement !== port) port.value = doc.public_port == null ? "" : String(doc.public_port);
            port.placeholder = String(doc.port);
            note.textContent = doc.forward || ("Forward TCP " + doc.port + " and allow it in Windows Firewall. Shared access ends when RailLink restarts, or when the game restarts or the world is reloaded.");
            envNote.hidden = !doc.env_remote;
            if (doc.env_remote) envNote.textContent = "The RRMAP_REMOTE environment variable forces remote access on, so this switch cannot turn it off.";
            if (doc.file_error) status.textContent = doc.file_error;
        }

        function say(text, bad) {
            status.textContent = text;
            status.className = "share-status" + (bad ? " bad" : "");
        }

        function describe(doc) {
            if (doc.last_rebind && doc.last_rebind.ok === false) return doc.last_rebind.error;
            return doc.remote
                ? "Remote sharing ON \u2014 listening on " + doc.bound + ":" + doc.port
                : "Remote sharing OFF \u2014 localhost only";
        }

        // Tell the Share panel to reload its state.
        function announce() {
            try { document.dispatchEvent(new CustomEvent("raillink-share-changed")); } catch (e) {}
        }

        function waitSettled() {
            var tries = 0;
            function step() {
                return getJson("/api/share/settings").then(function (r) {
                    if (r.ok && !r.doc.rebinding) return r.doc;
                    if (++tries > 40) throw new Error("the map did not finish switching; restart the map");
                    return sleep(250).then(step);
                }, function () {
                    // The listener is briefly closed while it rebinds.
                    if (++tries > 40) throw new Error("the map did not answer after switching; restart the map");
                    return sleep(250).then(step);
                });
            }
            return sleep(200).then(step);
        }

        function apply(body) {
            if (busy) return;
            busy = true;
            toggle.disabled = true;
            say("Applying\u2026");
            postJson("/api/share/settings", body).then(function (doc) {
                return doc.rebinding ? waitSettled() : doc;
            }).then(function (doc) {
                busy = false;
                fill(doc);
                var bad = doc.last_rebind && doc.last_rebind.ok === false;
                say(doc.env_override ? "Saved, but RRMAP_REMOTE keeps remote access on." : describe(doc), !!bad && !doc.env_override);
                announce();
            }, function (e) {
                busy = false;
                getJson("/api/share/settings").then(function (r) { if (r.ok) fill(r.doc); else toggle.disabled = false; });
                say(e.message, true);
            });
        }

        toggle.addEventListener("change", function () { apply({ remote: toggle.checked }); });
        save.addEventListener("click", function () {
            apply({ public_host: host.value.trim(), public_port: port.value.trim() });
        });
        // Refresh when Settings is opened, and when the Share panel changes something.
        var openBtn = document.getElementById("settings-open");
        if (openBtn) openBtn.addEventListener("click", function () {
            if (!busy) getJson("/api/share/settings").then(function (r) { if (r.ok) fill(r.doc); });
        });
        document.addEventListener("raillink-share-changed", function () {
            if (!busy) getJson("/api/share/settings").then(function (r) { if (r.ok) fill(r.doc); });
        });
        fill(first);
    }
})();
