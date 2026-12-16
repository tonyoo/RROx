// XZX-41 tests for the "Share the map" setting. Starts its own scratch map server on a spare port with a
// temporary RRMAP_ROOT (so a temporary rrmap.json), bridge and data folder. Never touches the live map,
// the live rrmap.json or the game, and never sends a game command.
//   node RRMap/tests/share_settings.test.js
"use strict";
const fs = require("fs");
const os = require("os");
const net = require("net");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");

let passes = 0, fails = 0;
function check(name, ok, extra) {
    if (ok) passes++; else fails++;
    console.log((ok ? "PASS " : "FAIL ") + name + (!ok && extra !== undefined ? "  -> " + extra : ""));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function lanIp() {
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs)) for (const a of ifs[name]) if (a.family === "IPv4" && !a.internal) return a.address;
    return null;
}
function freePort() {
    return new Promise((resolve) => {
        const s = net.createServer();
        s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
}
function rq(host, port, p, o) {
    o = o || {};
    return new Promise((resolve) => {
        const headers = Object.assign({}, o.headers || {});
        if (o.cookie) headers.Cookie = o.cookie;
        const req = http.request({ host, port, path: p, method: o.method || "GET", headers, agent: false }, (res) => {
            let b = "";
            res.setEncoding("utf8");
            res.on("data", (c) => { b += c; });
            res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: b, json: (() => { try { return JSON.parse(b); } catch (e) { return null; } })() }));
        });
        req.on("error", (e) => resolve({ status: 0, error: e.code || e.message, body: "", json: null, headers: {} }));
        if (o.body) req.write(o.body);
        req.end();
    });
}
const J = { "Content-Type": "application/json" };
function listening(port) {
    return new Promise((resolve) => {
        const out = [];
        // ask the OS through a TCP connect on loopback and on the LAN address
        resolve(out);
    });
}

async function startServer(port, root, extraEnv) {
    const bridge = fs.mkdtempSync(path.join(os.tmpdir(), "xzx41-bridge-"));
    const env = Object.assign({}, process.env, {
        RRMAP_PORT: String(port), RRMAP_ROOT: root, RRMAP_BRIDGE: bridge, RRMAP_DATA: path.join(root, "data"),
        RRMAP_IPC: "files", RRMAP_NO_GIT_ART: "1",
    }, extraEnv || {});
    delete env.RRMAP_REMOTE;
    Object.assign(env, extraEnv || {});
    const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env, stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    child.stdout.on("data", (d) => { log += d; });
    child.stderr.on("data", (d) => { log += d; });
    for (let i = 0; i < 60; i++) {
        const r = await rq("127.0.0.1", port, "/api/share/settings");
        if (r.status === 200) break;
        await sleep(100);
    }
    return { child, log: () => log, bridge };
}
async function stopServer(s) {
    s.child.kill();
    await sleep(200);
}
async function settled(port) {
    for (let i = 0; i < 40; i++) {
        const r = await rq("127.0.0.1", port, "/api/share/settings");
        if (r.status === 200 && !r.json.rebinding) return r.json;
        await sleep(150);
    }
    return null;
}
const post = (port, body, host) => rq(host || "127.0.0.1", port, "/api/share/settings", { method: "POST", headers: J, body: JSON.stringify(body) });

(async function () {
    const lan = lanIp();
    console.log("LAN address: " + lan);

    // ---- A. default, persistence, validation -------------------------------------------------
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "xzx41-root-"));
    const file = path.join(root, "rrmap.json");
    fs.writeFileSync(file, JSON.stringify({ ipc: "files", invite_ttl_hours: 5 }, null, 2) + "\n");
    const port = await freePort();
    let s = await startServer(port, root);

    let r = await rq("127.0.0.1", port, "/api/share/settings");
    check("GET settings from localhost works", r.status === 200 && r.json && r.json.remote === false, r.status + " " + r.body);
    check("default is remote off, bound to 127.0.0.1", r.json.remote === false && r.json.bound === "127.0.0.1");
    check("status line names the port", /Forward TCP \d+ and allow it in Windows Firewall\. Shared access ends when RailLink restarts, or when the game restarts or the world is reloaded\./.test(r.json.forward));
    if (lan) {
        r = await rq(lan, port, "/api/world");
        check("default: LAN address cannot connect", r.status === 0, r.status);
        r = await rq("127.0.0.1", port, "/api/share/settings", { headers: { Host: "evil.example" } });
        check("loopback peer with a foreign Host header gets 403 on GET settings", r.status === 403, r.status);
    }

    r = await post(port, { remote: true });
    check("POST remote true from localhost is accepted", r.status === 200 && r.json.rebinding === true, r.status + " " + r.body);
    let st = await settled(port);
    check("after switching on: remote true and bound 0.0.0.0", st && st.remote === true && st.bound === "0.0.0.0", JSON.stringify(st));
    let doc = JSON.parse(fs.readFileSync(file, "utf8"));
    check("rrmap.json saved remote true", doc.remote === true);
    check("other keys in rrmap.json kept", doc.ipc === "files" && doc.invite_ttl_hours === 5, JSON.stringify(doc));
    const bytes = fs.readFileSync(file);
    check("rrmap.json written without BOM", !(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf));
    check("no leftover temp file", !fs.existsSync(file + ".tmp"));
    if (lan) {
        r = await rq(lan, port, "/api/world");
        check("remote on: LAN request reaches the server and needs an invite (401)", r.status === 401, r.status);
        r = await rq(lan, port, "/api/share/settings");
        check("remote on: LAN GET settings is 403", r.status === 403, r.status);
        r = await rq(lan, port, "/api/share/settings", { method: "POST", headers: J, body: '{"remote":false}' });
        check("remote on: LAN POST settings is 403", r.status === 403, r.status);
    }
    r = await rq("127.0.0.1", port, "/api/share/settings", { method: "POST", headers: { "Content-Type": "text/plain" }, body: '{"remote":false}' });
    check("POST settings needs JSON content type", r.status === 400, r.status);
    r = await rq("127.0.0.1", port, "/api/share/settings", { method: "POST", headers: Object.assign({ Origin: "http://evil.example" }, J), body: '{"remote":false}' });
    check("POST settings rejects a foreign Origin", r.status === 400, r.status);

    // public host / port
    r = await post(port, { public_host: "my.example.net", public_port: 4732 });
    st = await settled(port);
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
    check("public host and port saved", doc.public_host === "my.example.net" && doc.public_port === 4732 && st.public_host === "my.example.net", JSON.stringify(doc));
    check("saving the address does not rebind", r.json.rebinding === false && st.remote === true);
    r = await rq("127.0.0.1", port, "/api/share");
    check("invite links use the configured public host", r.json.public && r.json.public.host === "my.example.net" && r.json.public.port === 4732, JSON.stringify(r.json.public));
    r = await post(port, { public_host: "bad host/../x" });
    check("bad public host rejected", r.status === 400, r.status);
    r = await post(port, { public_port: 70000 });
    check("bad public port rejected", r.status === 400, r.status);
    r = await post(port, { remote: "yes" });
    check("non-boolean remote rejected", r.status === 400, r.status);
    r = await post(port, { public_host: "", public_port: "" });
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
    check("blank host / port clears them", doc.public_host === undefined && doc.public_port === undefined && doc.remote === true, JSON.stringify(doc));

    // ---- B. invite flow, then switch off --------------------------------------------------------
    let cookie = null, unusedTok = null;
    if (lan) {
        r = await rq("127.0.0.1", port, "/api/share/invite", { method: "POST", headers: J, body: '{"kind":"full"}' });
        const tok = r.json.url.split("/invite/")[1];
        r = await rq(lan, port, "/invite/redeem", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "token=" + tok });
        cookie = r.headers["set-cookie"] ? String(r.headers["set-cookie"][0]).split(";")[0] : null;
        check("remote invite flow works while on", r.status === 303 && !!cookie, r.status);
        r = await rq(lan, port, "/api/world", { cookie });
        check("remote session can read the world", r.status === 200, r.status);
        r = await rq(lan, port, "/api/share/settings", { cookie });
        check("remote full session still gets 403 on settings", r.status === 403, r.status);
        r = await rq("127.0.0.1", port, "/api/share/invite", { method: "POST", headers: J, body: '{"kind":"view"}' });
        unusedTok = r.json.url.split("/invite/")[1];
    }
    // remote SSE stream
    let sseClosed = null;
    let sseReq = null;
    if (lan) {
        sseClosed = new Promise((resolve) => {
            sseReq = http.request({ host: lan, port, path: "/api/stream", headers: { Cookie: cookie }, agent: false }, (res) => {
                res.on("data", () => {});
                res.on("close", () => resolve("closed"));
                res.on("end", () => resolve("closed"));
                res.on("error", () => resolve("closed"));
            });
            sseReq.on("error", () => resolve("closed"));
            sseReq.end();
        });
        await sleep(400);
    }

    r = await post(port, { remote: false });
    check("POST remote false accepted", r.status === 200, r.status + " " + r.body);
    st = await settled(port);
    check("after switching off: remote false and bound 127.0.0.1", st && st.remote === false && st.bound === "127.0.0.1", JSON.stringify(st));
    doc = JSON.parse(fs.readFileSync(file, "utf8"));
    check("rrmap.json saved remote false, other keys kept", doc.remote === false && doc.ipc === "files" && doc.invite_ttl_hours === 5, JSON.stringify(doc));
    r = await rq("127.0.0.1", port, "/api/share");
    check("switching off revoked all links and sessions", r.json.invites.length === 0 && r.json.sessions.length === 0, JSON.stringify({ i: r.json.invites.length, s: r.json.sessions.length }));
    if (lan) {
        const closed = await Promise.race([sseClosed, sleep(3000).then(() => "still open")]);
        check("switching off closed the remote live stream", closed === "closed", closed);
        r = await rq(lan, port, "/api/world", { cookie });
        check("LAN cannot connect after switching off", r.status === 0, r.status);
    }
    r = await rq("127.0.0.1", port, "/api/world");
    check("localhost still served after switching off", r.status === 200, r.status);
    await stopServer(s);

    // ---- C. restart honours the saved value ---------------------------------------------------
    fs.writeFileSync(file, JSON.stringify({ remote: true, ipc: "files" }) + "\n");
    s = await startServer(port, root);
    st = (await rq("127.0.0.1", port, "/api/share/settings")).json;
    check("restart with saved remote true listens on 0.0.0.0", st.remote === true && st.bound === "0.0.0.0", JSON.stringify(st));
    await stopServer(s);
    fs.writeFileSync(file, JSON.stringify({ remote: false }) + "\n");
    s = await startServer(port, root);
    st = (await rq("127.0.0.1", port, "/api/share/settings")).json;
    check("restart with saved remote false listens on 127.0.0.1", st.remote === false && st.bound === "127.0.0.1");
    // broken file is not overwritten
    fs.writeFileSync(file, "{ broken");
    r = await post(port, { remote: true });
    check("broken rrmap.json is refused, not overwritten", r.status === 409 && fs.readFileSync(file, "utf8") === "{ broken", r.status);
    await stopServer(s);

    // ---- D. RRMAP_REMOTE env override ------------------------------------------------------------
    const root2 = fs.mkdtempSync(path.join(os.tmpdir(), "xzx41-root2-"));
    const port2 = await freePort();
    s = await startServer(port2, root2, { RRMAP_REMOTE: "1" });
    st = (await rq("127.0.0.1", port2, "/api/share/settings")).json;
    check("env RRMAP_REMOTE=1: reported and remote on", st.env_remote === true && st.remote === true, JSON.stringify(st));
    r = await post(port2, { remote: false });
    check("env override: turning off reports env_override", r.status === 200 && r.json.env_override === true, r.body);
    st = await settled(port2);
    check("env override: remote stays on", st.remote === true && st.bound === "0.0.0.0", JSON.stringify(st));
    check("no rrmap.json existed: created", fs.existsSync(path.join(root2, "rrmap.json")));
    await stopServer(s);

    console.log("\n" + passes + " passed, " + fails + " failed");
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log("ERR", e); process.exit(2); });
