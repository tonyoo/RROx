// XZX-54: the RailLink control window's server (bundled into RailLink.exe with release/launcher.js).
// A second small HTTP server on 127.0.0.1 only (RAILLINK_CONTROL_PORT, default 4734), separate from the map server, so
// remote sharing (which can bind the map's 4732 to 0.0.0.0) never reaches it. Every API call needs:
//   - a loopback peer address and a loopback Host header for this port (no DNS rebinding),
//   - no foreign Origin,
//   - the per-run token: X-RailLink-Token header (fetch), or ?t= on the two endpoints a browser cannot add headers to
//     (the EventSource /control/api/live and the sendBeacon /control/api/bye, which carries it in its text body),
//   - application/json on POSTs (except the beacon, which is text/plain with the token inside).
// The page itself (control.html/.css/.js) holds no secret; it gets the token from the ?t= the launcher opens it with.
//
// Closing the control window stops RailLink (Anthony, Dec 15): the page keeps an EventSource open on /control/api/live.
// When the last such connection closes (window closed, Edge killed) and none comes back within the grace period
// (default 5 s, so a reload or Ctrl+F5 reconnects in time), actions.quit("control window closed") runs. pagehide also
// sends a beacon to /control/api/bye, which only marks that window as going (same grace). Nothing quits until a
// control window has connected at least once ("armed"), so a window that never opened cannot stop RailLink.
// Map tabs never count: they do not talk to this server.
// Node built-ins only.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function isLoopbackAddr(a) {
    return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}

function httpError(status, msg) { const e = new Error(msg); e.status = status; return e; }

function sameToken(a, b) {
    const x = Buffer.from(String(a || ""), "utf8"), y = Buffer.from(String(b || ""), "utf8");
    return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function newToken() { return crypto.randomBytes(24).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }

// Throws an httpError when the request may not use this server. needToken: "header" | "query" | "body:<text>" | null.
function checkRequest(req, opts) {
    if (!isLoopbackAddr(req.socket && req.socket.remoteAddress)) throw httpError(403, "loopback only");
    const host = String(req.headers.host || "").toLowerCase();
    if (host !== "127.0.0.1:" + opts.port && host !== "localhost:" + opts.port) throw httpError(403, "bad host");
    const origin = req.headers.origin;
    if (origin && origin !== "null" && String(origin).toLowerCase() !== "http://" + host) throw httpError(403, "bad origin");
    if (!opts.needToken) return;
    let got = "";
    if (opts.needToken === "header") got = req.headers["x-raillink-token"];
    else if (opts.needToken === "query") got = opts.url.searchParams.get("t");
    else if (opts.needToken === "body") got = opts.bodyToken;
    if (!sameToken(got, opts.token)) throw httpError(401, "token needed");
}

// Lines for the live log view: a ring buffer with ids, optional file (rotated at 2 MB to .1).
function createLogBuffer(max, file) {
    const lines = [];
    let id = 0;
    const subs = new Set();
    function push(text) {
        const s = String(text);
        for (const part of s.split(/\r?\n/)) {
            if (part === "" && s !== "") continue;
            id += 1;
            const line = { id: id, t: Date.now(), text: part.slice(0, 4000) };
            lines.push(line);
            if (lines.length > max) lines.shift();
            subs.forEach(function (f) { try { f(line); } catch (e) {} });
            if (file) {
                try {
                    try { if (fs.statSync(file).size > 2 * 1024 * 1024) fs.renameSync(file, file + ".1"); } catch (e) {}
                    fs.appendFileSync(file, new Date(line.t).toISOString() + " " + line.text + "\n", "utf8");
                } catch (e) {}
            }
        }
    }
    return {
        push: push,
        since: function (after) { return lines.filter(function (l) { return l.id > after; }); },
        tail: function (n) { return lines.slice(-n); },
        subscribe: function (f) { subs.add(f); return function () { subs.delete(f); }; },
        file: file || null,
    };
}

// /theme.js is the map's own theme script (XZX-55, opts.themeFile), so the window uses the same Light / Dark / Auto.
const PAGE_FILES = { "/theme.js": ["theme.js", "text/javascript; charset=utf-8"], "/": ["control.html", "text/html; charset=utf-8"], "/control.css": ["control.css", "text/css; charset=utf-8"], "/control.js": ["control.js", "text/javascript; charset=utf-8"] };

function readBody(req, limit) {
    return new Promise(function (resolve, reject) {
        let body = "";
        req.setEncoding("utf8");
        req.on("data", function (c) { body += c; if (body.length > (limit || 8192)) { reject(httpError(413, "too large")); req.destroy(); } });
        req.on("end", function () { resolve(body); });
        req.on("error", reject);
    });
}

function createControl(opts) {
    const port = opts.port;
    const token = opts.token;
    const actions = opts.actions;
    const logs = opts.logs;
    const graceMs = opts.graceMs == null ? 5000 : opts.graceMs;
    const log = opts.log || function () {};
    const windows = new Map();   // window id -> { conns: Set<res>, goneAt: ms | 0 }
    const liveConns = new Set();
    let armed = false;
    let quitting = false;

    function sendJson(res, status, obj, extra) {
        const body = JSON.stringify(obj);
        res.writeHead(status, Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }, extra || {}));
        res.end(body);
    }
    function sse(res, event, data) { try { res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"); } catch (e) {} }

    function openWindows() {
        let n = 0;
        windows.forEach(function (w) { if (w.conns.size > 0 && !w.goneAt) n++; });
        return n;
    }

    // Runs every 250 ms: drops windows whose grace ran out; quits when armed and none is left.
    const sweep = setInterval(function () {
        if (!armed || quitting) return;
        const now = Date.now();
        windows.forEach(function (w, id) {
            if (w.conns.size === 0 && !w.goneAt) w.goneAt = now;
            if (w.goneAt && now - w.goneAt >= graceMs) windows.delete(id);
        });
        if (windows.size === 0) {
            quitting = true;
            log("the control window was closed; stopping RailLink");
            Promise.resolve().then(function () { return actions.quit("control window closed"); }).catch(function () {});
        }
    }, 250);
    if (sweep.unref) sweep.unref();

    function windowFor(id) {
        const key = /^[A-Za-z0-9_-]{4,64}$/.test(String(id || "")) ? String(id) : "w";
        let w = windows.get(key);
        if (!w) { w = { conns: new Set(), goneAt: 0 }; windows.set(key, w); }
        return w;
    }

    function tellAll(event, data) { liveConns.forEach(function (res) { sse(res, event, data); }); }
    if (logs) logs.subscribe(function (line) { tellAll("log", line); });

    async function handle(req, res) {
        const url = new URL(req.url, "http://127.0.0.1");
        const p = url.pathname;
        if (req.method === "GET" && PAGE_FILES[p]) {
            checkRequest(req, { port: port });
            const f = PAGE_FILES[p];
            const file = p === "/theme.js" ? opts.themeFile : path.join(opts.pageDir, f[0]);
            if (!file || !fs.existsSync(file)) { sendJson(res, 404, { error: "not found" }); return; }
            const buf = fs.readFileSync(file);
            res.writeHead(200, { "Content-Type": f[1], "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'" });
            res.end(buf);
            return;
        }
        if (p.indexOf("/control/api/") !== 0) { sendJson(res, 404, { error: "not found" }); return; }
        const name = p.slice("/control/api/".length);
        if (name === "live" && req.method === "GET") {
            checkRequest(req, { port: port, token: token, needToken: "query", url: url });
            const w = windowFor(url.searchParams.get("w"));
            res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "Connection": "keep-alive", "X-Content-Type-Options": "nosniff" });
            res.write("retry: 1000\n\n");
            w.conns.add(res);
            w.goneAt = 0;
            liveConns.add(res);
            if (!armed) { armed = true; log("control window connected; closing it stops RailLink"); }
            sse(res, "logs", logs ? logs.tail(500) : []);
            const ping = setInterval(function () { try { res.write(": ping\n\n"); } catch (e) {} }, 15000);
            req.on("close", function () {
                clearInterval(ping);
                w.conns.delete(res);
                liveConns.delete(res);
                if (w.conns.size === 0) w.goneAt = Date.now();
            });
            return;
        }
        if (name === "bye" && req.method === "POST") {
            // navigator.sendBeacon: text/plain {"t": token, "w": id}. Only marks the window as going; the grace still applies.
            const text = await readBody(req, 1024);
            let doc = {};
            try { doc = JSON.parse(text || "{}"); } catch (e) {}
            checkRequest(req, { port: port, token: token, needToken: "body", bodyToken: doc && doc.t });
            const w = windows.get(String(doc.w || ""));
            if (w && !w.goneAt) w.goneAt = Date.now();
            res.writeHead(204, { "Cache-Control": "no-store" });
            res.end();
            return;
        }
        checkRequest(req, { port: port, token: token, needToken: "header" });
        let body = {};
        if (req.method === "POST") {
            if (!/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) throw httpError(415, "content-type must be application/json");
            try { body = JSON.parse((await readBody(req)) || "{}") || {}; } catch (e) { throw httpError(400, "bad json"); }
        }
        if (req.method === "GET" && name === "status") {
            const st = await actions.status();
            st.control = { port: port, windows: openWindows(), armed: armed, grace_ms: graceMs };
            sendJson(res, 200, st);
            return;
        }
        if (req.method === "GET" && name === "log") {
            const after = Number(url.searchParams.get("after") || 0);
            sendJson(res, 200, { lines: logs ? logs.since(Number.isFinite(after) ? after : 0) : [], file: logs ? logs.file : null });
            return;
        }
        if (req.method === "GET" && name === "settings") { sendJson(res, 200, await actions.getSettings()); return; }
        if (req.method === "POST" && name === "settings") { sendJson(res, 200, await actions.saveSettings(body)); return; }
        if (req.method === "POST" && name === "invite") { sendJson(res, 200, await actions.invite(body.kind === "full" ? "full" : "view")); return; }
        if (req.method === "POST" && name === "open-map") { sendJson(res, 200, await actions.openMap()); return; }
        if (req.method === "POST" && name === "open-folder") {
            const which = String(body.which || "");
            if (["bridge", "logs", "app"].indexOf(which) < 0) throw httpError(400, "which must be bridge, logs or app");
            sendJson(res, 200, await actions.openFolder(which));
            return;
        }
        if (req.method === "POST" && name === "rebuild-art") { sendJson(res, 200, await actions.rebuildArt()); return; }
        if (req.method === "POST" && name === "restart") {
            sendJson(res, 200, { ok: true, msg: "restarting" });
            setTimeout(function () { actions.restart(); }, 200);
            return;
        }
        if (req.method === "POST" && (name === "quit" || name === "stop")) {
            quitting = true;
            tellAll("off", { reason: "Quit pressed" });
            sendJson(res, 200, { ok: true, msg: "stopping" });
            setTimeout(function () { actions.quit("Quit pressed in the control window"); }, 200);
            return;
        }
        sendJson(res, 404, { error: "not found" });
    }

    const server = http.createServer(function (req, res) {
        handle(req, res).catch(function (e) {
            if (!res.headersSent) sendJson(res, e.status || 400, { error: e.message || "failed" });
            else try { res.end(); } catch (x) {}
        });
    });

    function listen(tries) {
        return new Promise(function (resolve, reject) {
            let left = tries == null ? 40 : tries;
            function attempt() {
                server.once("error", function (e) {
                    if (e.code === "EADDRINUSE" && --left > 0) setTimeout(attempt, 250);
                    else reject(e);
                });
                server.listen(port, "127.0.0.1", function () { resolve(server.address().port); });
            }
            attempt();
        });
    }

    return {
        server: server,
        listen: listen,
        url: function () { return "http://127.0.0.1:" + port + "/?t=" + token; },
        openWindows: openWindows,
        isArmed: function () { return armed; },
        // Tells open control pages RailLink is going off (they show "RailLink is off").
        announceOff: function (reason) { quitting = true; tellAll("off", { reason: reason }); },
        close: function () { clearInterval(sweep); liveConns.forEach(function (r) { try { r.end(); } catch (e) {} }); try { server.close(); } catch (e) {} },
    };
}

module.exports = { createControl, createLogBuffer, checkRequest, newToken, isLoopbackAddr, sameToken };
