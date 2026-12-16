// XZX-54 tests for the RailLink control window server (release/control.js) and the launcher wiring.
//   node RRMap/tests/control.test.js
// Part 1 drives createControl with stub actions. Part 2 starts release/launcher.js (dev mode, --console --no-browser)
// on spare ports with a temporary bridge, APPDATA and LOCALAPPDATA, so it never touches the live map, the live
// bridge folder, rrmap.json or the game, and never sends a game command.
"use strict";
const fs = require("fs");
const os = require("os");
const net = require("net");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const control = require("../../release/control.js");

let passes = 0, fails = 0;
function check(name, ok, extra) {
    if (ok) passes++; else fails++;
    console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + JSON.stringify(extra) : ""));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function freePort() {
    return new Promise((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}
function lanIp() {
    const ifs = os.networkInterfaces();
    for (const n of Object.keys(ifs)) for (const a of ifs[n]) if (a.family === "IPv4" && !a.internal) return a.address;
    return null;
}
function rq(host, port, p, o) {
    o = o || {};
    return new Promise((resolve) => {
        const headers = Object.assign({}, o.headers || {});
        const req = http.request({ host, port, path: p, method: o.method || "GET", headers, agent: false, timeout: 4000 }, (res) => {
            let b = "";
            res.setEncoding("utf8");
            res.on("data", (c) => { b += c; });
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: b, json: (() => { try { return JSON.parse(b); } catch (e) { return null; } })() }));
        });
        req.on("timeout", () => req.destroy());
        req.on("error", (e) => resolve({ status: 0, error: e.code || e.message, body: "", json: null, headers: {} }));
        if (o.body) req.write(o.body);
        req.end();
    });
}
// An EventSource stand-in: keeps the GET open and collects events. close() ends the connection like a closed window.
function live(port, token, w) {
    return new Promise((resolve) => {
        const events = [];
        const req = http.request({ host: "127.0.0.1", port, path: "/control/api/live?t=" + encodeURIComponent(token) + "&w=" + w, agent: false }, (res) => {
            let buf = "";
            res.setEncoding("utf8");
            res.on("data", (c) => {
                buf += c;
                let i;
                while ((i = buf.indexOf("\n\n")) >= 0) {
                    const block = buf.slice(0, i); buf = buf.slice(i + 2);
                    const ev = /^event: (.*)$/m.exec(block), data = /^data: (.*)$/m.exec(block);
                    if (ev) events.push({ event: ev[1], data: data ? JSON.parse(data[1]) : null });
                }
            });
            resolve({ status: res.statusCode, events, close: () => { req.destroy(); } });
        });
        req.on("error", () => resolve({ status: 0, events, close: () => {} }));
        req.end();
    });
}
function portFree(port) {
    return new Promise((resolve) => {
        const s = net.connect({ host: "127.0.0.1", port });
        s.on("connect", () => { s.destroy(); resolve(false); });
        s.on("error", () => resolve(true));
    });
}

async function unit() {
    const port = await freePort();
    const token = control.newToken();
    const calls = [];
    const logs = control.createLogBuffer(50, null);
    const ctl = control.createControl({
        port, token, pageDir: path.join(__dirname, "..", "control"), logs, graceMs: 400,
        actions: {
            status: async () => ({ version: "t", map: { up: true } }),
            getSettings: async () => ({ remote: false }),
            saveSettings: async (b) => { calls.push(["save", b]); return { ok: true, msg: "saved" }; },
            invite: async (k) => { calls.push(["invite", k]); return { url: "http://x/invite/abc", kind: k }; },
            openMap: async () => { calls.push(["openMap"]); return { ok: true }; },
            openFolder: async (w) => { calls.push(["folder", w]); return { ok: true }; },
            rebuildArt: async () => { calls.push(["art"]); return { ok: true }; },
            restart: () => calls.push(["restart"]),
            quit: (why) => calls.push(["quit", why]),
        },
    });
    await ctl.listen();
    const H = { "X-RailLink-Token": token };
    const J = Object.assign({ "Content-Type": "application/json" }, H);
    const page = await rq("127.0.0.1", port, "/");
    check("page served on loopback", page.status === 200 && /RailLink is off/.test(page.body) && /Quit RailLink \(stops the map and the bridge\)/.test(page.body));
    check("page loads control.js with a real script tag", /<script src="\/control\.js"><\/script>/.test(page.body));
    check("page has a CSP and no-store", /default-src 'self'/.test(page.headers["content-security-policy"] || "") && page.headers["cache-control"] === "no-store");
    check("control.js and control.css served", (await rq("127.0.0.1", port, "/control.js")).status === 200 && (await rq("127.0.0.1", port, "/control.css")).status === 200);
    check("other files 404", (await rq("127.0.0.1", port, "/../launcher.js")).status === 404 && (await rq("127.0.0.1", port, "/control.html")).status === 404);
    check("status without token 401", (await rq("127.0.0.1", port, "/control/api/status")).status === 401);
    check("status with a wrong token 401", (await rq("127.0.0.1", port, "/control/api/status", { headers: { "X-RailLink-Token": token.slice(0, -1) + "x" } })).status === 401);
    check("token in the query is not enough for normal calls", (await rq("127.0.0.1", port, "/control/api/status?t=" + token)).status === 401);
    const st = await rq("127.0.0.1", port, "/control/api/status", { headers: H });
    check("status with the token", st.status === 200 && st.json.version === "t" && st.json.control.armed === false, st.json);
    check("foreign Host refused (DNS rebinding)", (await rq("127.0.0.1", port, "/control/api/status", { headers: Object.assign({ Host: "evil.example:" + port }, H) })).status === 403);
    check("foreign Host refused for the page too", (await rq("127.0.0.1", port, "/", { headers: { Host: "evil.example" } })).status === 403);
    check("Host with another port refused", (await rq("127.0.0.1", port, "/control/api/status", { headers: Object.assign({ Host: "127.0.0.1:4732" }, H) })).status === 403);
    check("localhost Host accepted", (await rq("127.0.0.1", port, "/control/api/status", { headers: Object.assign({ Host: "localhost:" + port }, H) })).status === 200);
    check("foreign Origin refused", (await rq("127.0.0.1", port, "/control/api/quit", { method: "POST", body: "{}", headers: Object.assign({ Origin: "http://evil.example" }, J) })).status === 403);
    check("POST needs application/json", (await rq("127.0.0.1", port, "/control/api/open-map", { method: "POST", body: "{}", headers: Object.assign({ "Content-Type": "text/plain" }, H) })).status === 415);
    check("quit without token refused and not run", (await rq("127.0.0.1", port, "/control/api/quit", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } })).status === 401 && !calls.some((c) => c[0] === "quit"));
    check("open-folder only bridge/logs/app", (await rq("127.0.0.1", port, "/control/api/open-folder", { method: "POST", body: JSON.stringify({ which: "C:\\Windows" }), headers: J })).status === 400);
    await rq("127.0.0.1", port, "/control/api/open-folder", { method: "POST", body: JSON.stringify({ which: "logs" }), headers: J });
    await rq("127.0.0.1", port, "/control/api/invite", { method: "POST", body: JSON.stringify({ kind: "full" }), headers: J });
    await rq("127.0.0.1", port, "/control/api/invite", { method: "POST", body: JSON.stringify({ kind: "admin" }), headers: J });
    await rq("127.0.0.1", port, "/control/api/rebuild-art", { method: "POST", body: "{}", headers: J });
    await rq("127.0.0.1", port, "/control/api/settings", { method: "POST", body: JSON.stringify({ remote: true }), headers: J });
    check("actions reach the launcher", JSON.stringify(calls) === JSON.stringify([["folder", "logs"], ["invite", "full"], ["invite", "view"], ["art"], ["save", { remote: true }]]), calls);
    // The live connection and closing.
    check("live without token 401", (await live(port, "nope", "w1")).status === 401);
    await sleep(700);
    check("nothing quits before a window ever connected", !calls.some((c) => c[0] === "quit"));
    logs.push("before window");
    const a = await live(port, token, "wA");
    await sleep(100);
    check("live connects and gets the log backlog", a.status === 200 && a.events[0] && a.events[0].event === "logs" && a.events[0].data.some((l) => l.text === "before window"), a.events);
    logs.push("hello log");
    await sleep(100);
    check("new log lines are pushed", a.events.some((e) => e.event === "log" && e.data.text === "hello log"));
    check("status counts the open window", (await rq("127.0.0.1", port, "/control/api/status", { headers: H })).json.control.windows === 1);
    // Reload: the connection drops and comes back within the grace.
    a.close();
    await sleep(150);
    const a2 = await live(port, token, "wA");
    await sleep(700);
    check("reload (reconnect within the grace) does not quit", !calls.some((c) => c[0] === "quit"));
    // Beacon without and with token.
    check("bye without token 401", (await rq("127.0.0.1", port, "/control/api/bye", { method: "POST", body: JSON.stringify({ w: "wA" }), headers: { "Content-Type": "text/plain" } })).status === 401);
    const b = await live(port, token, "wB");   // a second window
    a2.close();
    await sleep(700);
    check("one of two windows closed: still running", !calls.some((c) => c[0] === "quit"));
    check("bye with token 204", (await rq("127.0.0.1", port, "/control/api/bye", { method: "POST", body: JSON.stringify({ t: token, w: "wB" }), headers: { "Content-Type": "text/plain" } })).status === 204);
    b.close();
    await sleep(800);
    const q = calls.filter((c) => c[0] === "quit");
    check("last window closed: quit after the grace, once", q.length === 1 && q[0][1] === "control window closed", calls);
    ctl.close();

    // Quit button tells open windows "off".
    const port2 = await freePort();
    const calls2 = [];
    const ctl2 = control.createControl({ port: port2, token, pageDir: path.join(__dirname, "..", "control"), graceMs: 300,
        actions: { status: async () => ({}), quit: (w) => calls2.push(w), restart: () => calls2.push("restart") } });
    await ctl2.listen();
    const w = await live(port2, token, "wQ");
    const r = await rq("127.0.0.1", port2, "/control/api/quit", { method: "POST", body: "{}", headers: Object.assign({ "Content-Type": "application/json" }, { "X-RailLink-Token": token }) });
    await sleep(400);
    check("Quit: 200, windows told off, quit runs", r.status === 200 && w.events.some((e) => e.event === "off") && calls2.length === 1 && /Quit pressed/.test(calls2[0]), [r.status, w.events, calls2]);
    w.close();
    await sleep(500);
    check("no second quit when the window then closes", calls2.length === 1, calls2);
    ctl2.close();
    check("checkRequest refuses a LAN peer", (() => { try { control.checkRequest({ socket: { remoteAddress: "192.168.1.5" }, headers: { host: "127.0.0.1:1" } }, { port: 1 }); return false; } catch (e) { return e.status === 403; } })());
}

async function integration() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xzx54-"));
    const [mapPort, hubPort, ctlPort] = [await freePort(), await freePort(), await freePort()];
    const env = Object.assign({}, process.env, {
        APPDATA: path.join(tmp, "appdata"), LOCALAPPDATA: path.join(tmp, "local"), RRMAP_BRIDGE: path.join(tmp, "bridge"),
        RRMAP_PORT: String(mapPort), RRHUB_PORT: String(hubPort), RAILLINK_CONTROL_PORT: String(ctlPort),
        RAILLINK_CLOSE_GRACE_MS: "1500", RRMAP_IPC: "files", RAILLINK_GAME_DIR: path.join(tmp, "nogame"), RAILLINK_NO_WINDOW: "1",
    });
    fs.mkdirSync(env.RRMAP_BRIDGE, { recursive: true });
    function start() {
        const child = spawn(process.execPath, [path.join(__dirname, "..", "..", "release", "launcher.js"), "--console", "--no-browser"], { env, stdio: ["ignore", "pipe", "pipe"] });
        child.out = "";
        child.stdout.on("data", (c) => { child.out += c; });
        child.stderr.on("data", (c) => { child.out += c; });
        child.exited = new Promise((r) => child.on("exit", (code) => r(code)));
        return child;
    }
    const ctlFile = path.join(env.LOCALAPPDATA, "RailLink", "control.json");
    async function waitUp(child) {
        for (let i = 0; i < 60; i++) { await sleep(200); if (fs.existsSync(ctlFile) && !(await portFree(mapPort))) return true; }
        console.log(child.out);
        return false;
    }
    let child = start();
    check("launcher starts with the control server", await waitUp(child));
    const doc = JSON.parse(fs.readFileSync(ctlFile, "utf8"));
    check("control.json has port, token and pid", doc.port === ctlPort && /^[A-Za-z0-9_-]{20,64}$/.test(doc.token) && doc.pid === child.pid, doc);
    const H = { "X-RailLink-Token": doc.token };
    const st = await rq("127.0.0.1", ctlPort, "/control/api/status", { headers: H });
    check("status: map up, bridge, art, mode console", st.status === 200 && st.json.map.up === true && st.json.map.port === mapPort && st.json.bridge.dir === env.RRMAP_BRIDGE && st.json.mode === "console" && !!st.json.art.state, st.json);
    check("status without the token 401", (await rq("127.0.0.1", ctlPort, "/control/api/status")).status === 401);
    check("map port does not serve the control API", (await rq("127.0.0.1", mapPort, "/control/api/status", { headers: H })).status === 404);
    check("map port does not serve the control page", !/Quit RailLink/.test((await rq("127.0.0.1", mapPort, "/control.html")).body) && !/Quit RailLink/.test((await rq("127.0.0.1", mapPort, "/control/control.html")).body));
    const ip = lanIp();
    if (ip) check("control port not reachable on the LAN address " + ip, (await rq(ip, ctlPort, "/", {})).status === 0);
    else console.log("SKIP LAN check (no LAN address)");
    const lg = await rq("127.0.0.1", ctlPort, "/control/api/log?after=0", { headers: H });
    check("log has the startup lines and a log file", lg.json && lg.json.lines.some((l) => /control window at/.test(l.text)) && fs.existsSync(lg.json.file), lg.json && lg.json.file);
    check("map page loads offline.js", /offline\.js/.test((await rq("127.0.0.1", mapPort, "/")).body));
    // Window opens, reloads, then closes.
    const w = await live(ctlPort, doc.token, "win1");
    await sleep(300);
    w.close();
    await sleep(300);
    const w2 = await live(ctlPort, doc.token, "win1");
    await sleep(2200);
    check("reload of the control window keeps RailLink running", !(await portFree(mapPort)) && child.exitCode === null);
    w2.close();
    const code = await Promise.race([child.exited, sleep(8000).then(() => "timeout")]);
    check("closing the control window stops RailLink (exit 0)", code === 0, code);
    check("console says RailLink stopped", /RailLink stopped/.test(child.out) && /stopping: control window closed/.test(child.out), child.out.slice(-400));
    check("ports free after the window closed", (await portFree(mapPort)) && (await portFree(hubPort)) && (await portFree(ctlPort)));
    check("control.json removed", !fs.existsSync(ctlFile));
    // Restart from the window: a new background copy with the same token takes over; the window reconnects.
    child = start();
    check("starts again", await waitUp(child));
    const docR = JSON.parse(fs.readFileSync(ctlFile, "utf8"));
    const wr = await live(ctlPort, docR.token, "win2");
    const rs = await rq("127.0.0.1", ctlPort, "/control/api/restart", { method: "POST", body: "{}", headers: { "Content-Type": "application/json", "X-RailLink-Token": docR.token } });
    const codeR = await Promise.race([child.exited, sleep(10000).then(() => "timeout")]);
    let docN = null;
    for (let i = 0; i < 50; i++) {
        await sleep(200);
        try { docN = JSON.parse(fs.readFileSync(ctlFile, "utf8")); } catch (e) { docN = null; }
        if (docN && docN.pid !== docR.pid && !(await portFree(mapPort))) break;
    }
    check("Restart: old process ends, a new one runs with the same token", rs.status === 200 && codeR !== "timeout" && docN && docN.pid !== docR.pid && docN.token === docR.token, [rs.status, codeR, docN]);
    wr.close();
    const wr2 = await live(ctlPort, docR.token, "win2");
    await sleep(500);
    const stR = await rq("127.0.0.1", ctlPort, "/control/api/status", { headers: { "X-RailLink-Token": docR.token } });
    check("the window reconnects to the restarted RailLink (mode background)", wr2.status === 200 && stR.json && stR.json.pid === docN.pid && stR.json.mode === "background" && stR.json.control.armed === true, stR.json);
    wr2.close();
    let gone = false;
    for (let i = 0; i < 40; i++) { await sleep(250); if ((await portFree(mapPort)) && (await portFree(hubPort)) && (await portFree(ctlPort))) { gone = true; break; } }
    let alive = true; try { process.kill(docN.pid, 0); } catch (e) { alive = false; }
    check("closing the window stops the restarted RailLink too (process gone, ports free)", gone && !alive);
    const logText = fs.readFileSync(path.join(env.LOCALAPPDATA, "RailLink", "logs", "raillink.log"), "utf8");
    check("background run logs to raillink.log including RailLink stopped", /RailLink stopped/.test(logText.slice(-2000)));
    // Quit button path.
    child = start();
    check("starts a third time", await waitUp(child));
    const doc2 = JSON.parse(fs.readFileSync(ctlFile, "utf8"));
    check("a new token each start", doc2.token !== doc.token);
    check("the old token is refused", (await rq("127.0.0.1", ctlPort, "/control/api/status", { headers: H })).status === 401);
    const q = await rq("127.0.0.1", ctlPort, "/control/api/quit", { method: "POST", body: "{}", headers: { "Content-Type": "application/json", "X-RailLink-Token": doc2.token } });
    const code2 = await Promise.race([child.exited, sleep(8000).then(() => "timeout")]);
    check("Quit stops RailLink", q.status === 200 && code2 === 0 && /RailLink stopped/.test(child.out), [q.status, code2]);
    check("ports free after Quit", (await portFree(mapPort)) && (await portFree(hubPort)) && (await portFree(ctlPort)));
    // --no-gui still starts the control server but no window: nothing quits on its own.
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
}

(async () => {
    await unit();
    await integration();
    console.log(passes + " passed, " + fails + " failed");
    process.exit(fails ? 1 : 0);
})();
