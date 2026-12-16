// XZX-57 tests: shared access after closing and reopening the browser (cookie, and IP fallback),
// wiped by a RailLink restart, a game restart or a world reload, revoke, reset all, one-time invites.
// Starts its own scratch map server on a spare port with temporary root, bridge and data folders.
// Never touches the live map, the live rrmap.json, the live bridge or the game, and never sends a command.
//   node RRMap/tests/share_sessions.test.js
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
const LAN = "172.30.0.2";
function lanIp() {
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs)) for (const a of ifs[name]) if (a.family === "IPv4" && !a.internal) return a.address;
    return LAN;
}
function freePort() {
    return new Promise((resolve) => {
        const s = net.createServer();
        s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
}
// from: local source address (simulates another visitor); host: address the server is reached on
function rq(host, port, p, o) {
    o = o || {};
    return new Promise((resolve) => {
        const headers = Object.assign({}, o.headers || {});
        if (o.cookie) headers.Cookie = o.cookie;
        const opt = { host, port, path: p, method: o.method || "GET", headers, agent: false };
        if (o.from) opt.localAddress = o.from;
        const req = http.request(opt, (res) => {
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
const FORM = { "Content-Type": "application/x-www-form-urlencoded" };

function worldDoc(o) {
    const d = Object.assign({ proto: 2, boot_id: "boot-A", seq: 1, t: Math.floor(Date.now() / 1000), in_menu: false, grace: false, level: "Level_6" }, o);
    d.t = Math.floor(Date.now() / 1000);
    d.bytes = "0000000000";
    d.complete = true;
    let text = JSON.stringify(d);
    d.bytes = String(Buffer.byteLength(text)).padStart(10, "0");
    text = JSON.stringify(d);
    return text;
}

(async function () {
    const lan = lanIp();
    const other = "127.0.0.2";   // a different visitor (not treated as the host: only 127.0.0.1 is loopback)
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "xzx57-root-"));
    const bridge = fs.mkdtempSync(path.join(os.tmpdir(), "xzx57-bridge-"));
    fs.writeFileSync(path.join(root, "rrmap.json"), JSON.stringify({ ipc: "files", remote: true }, null, 2) + "\n");
    const port = await freePort();
    const world = (o) => fs.writeFileSync(path.join(bridge, "world.json"), worldDoc(o));
    world({});

    let seq = 1;
    async function startServer() {
        const env = Object.assign({}, process.env, {
            RRMAP_PORT: String(port), RRMAP_ROOT: root, RRMAP_BRIDGE: bridge, RRMAP_DATA: path.join(root, "data"),
            RRMAP_IPC: "files", RRMAP_NO_GIT_ART: "1",
        });
        delete env.RRMAP_REMOTE;
        const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env, stdio: ["ignore", "pipe", "pipe"] });
        const s = { child, log: "" };
        child.stdout.on("data", (d) => { s.log += d; });
        child.stderr.on("data", (d) => { s.log += d; });
        for (let i = 0; i < 80; i++) {
            const r = await rq("127.0.0.1", port, "/api/share");
            if (r.status === 200) break;
            await sleep(100);
        }
        return s;
    }
    async function stopServer(s) { s.child.kill(); await sleep(300); }
    const hostPost = (p, body) => rq("127.0.0.1", port, p, { method: "POST", headers: J, body: JSON.stringify(body) });
    async function invite(kind) {
        const r = await hostPost("/api/share/invite", { kind });
        return r.json && r.json.url ? { id: r.json.id, token: r.json.url.split("/invite/")[1] } : null;
    }
    async function redeem(token, from) {
        const r = await rq(lan, port, "/invite/redeem", { method: "POST", headers: FORM, body: "token=" + encodeURIComponent(token), from });
        const sc = (r.headers["set-cookie"] || [])[0] || "";
        return { status: r.status, cookie: sc.split(";")[0], setCookie: sc };
    }
    const me = async (o) => rq(lan, port, "/api/me", o || {});
    const sessions = async () => (await rq("127.0.0.1", port, "/api/share")).json;
    async function settleWorld() { world.last && world.last(); await sleep(2600); }

    let s = await startServer();
    let st = await sessions();
    check("remote sharing on, remember by IP on by default", st && st.remote === true && st.remember_by_ip === true, JSON.stringify(st));

    // ---- redeem ------------------------------------------------------------------------------
    const v1 = await invite("view");
    const f1 = await invite("full");
    check("host made a view and a full link", v1 && f1);
    const rv = await redeem(v1.token);
    check("view link redeemed from the LAN", rv.status === 303 && /^rl_session=/.test(rv.cookie), rv.status + " " + rv.setCookie);
    check("cookie is HttpOnly, SameSite=Lax, with Max-Age (survives closing the browser)", /HttpOnly/.test(rv.setCookie) && /SameSite=Lax/.test(rv.setCookie) && /Max-Age=\d+/.test(rv.setCookie) && !/Secure/.test(rv.setCookie), rv.setCookie);
    let r = await me({ cookie: rv.cookie });
    check("session is view only", r.status === 200 && r.json.role === "view" && r.json.local === false, r.body);
    const rf = await redeem(f1.token, other);
    r = await me({ cookie: rf.cookie, from: other });
    check("full link redeemed by another visitor gives full", rf.status === 303 && r.status === 200 && r.json.role === "full", rf.status + " " + r.body);

    // ---- one-time invite ----------------------------------------------------------------------
    r = await redeem(v1.token, "127.0.0.3");
    check("a used invite cannot be redeemed by a different visitor", r.status === 403 && !r.cookie, r.status);
    r = await redeem(v1.token);
    check("a used invite cannot be redeemed again by the same visitor", r.status === 403, r.status);
    r = await rq(lan, port, "/invite/" + v1.token, { from: other });
    check("used invite landing page says it does not work", r.status === 403);

    // ---- close and reopen: cookie -------------------------------------------------------------
    r = await me({ cookie: rv.cookie });
    check("reopening with the cookie restores view", r.status === 200 && r.json.role === "view", r.body);
    r = await me({ cookie: rf.cookie, from: other });
    check("reopening with the cookie restores full", r.status === 200 && r.json.role === "full", r.body);

    // ---- IP fallback ---------------------------------------------------------------------------
    r = await me({});
    check("no cookie, same IP: restored by IP (remember by IP on)", r.status === 200 && r.json.role === "view", r.status + " " + r.body);
    check("IP restore hands the cookie back", /rl_session=/.test(String((r.headers["set-cookie"] || [])[0] || "")), JSON.stringify(r.headers["set-cookie"]));
    r = await me({ from: other });
    check("no cookie, other visitor IP: restored to that visitor's own full session", r.status === 200 && r.json.role === "full", r.status + " " + r.body);
    r = await me({ from: "127.0.0.3" });
    check("no cookie, unknown IP: invite needed", r.status === 401, r.status);
    r = await me({ cookie: "rl_session=bogus", from: "127.0.0.3" });
    check("bad cookie, unknown IP: invite needed", r.status === 401, r.status);
    st = await sessions();
    check("Share panel lists sessions with IP, permission and last seen", st.sessions.length === 2 && st.sessions.every((x) => x.ip && x.kind && x.last_seen), JSON.stringify(st.sessions));
    check("share log records the redeem and the IP restore with IP", /opened from \S+ with link/.test(s.log) && /restored by IP from/.test(s.log), s.log.slice(-600));

    r = await hostPost("/api/share/remember", { remember_by_ip: false });
    check("host turns remember by IP off", r.status === 200 && r.json.remember_by_ip === false, r.body);
    check("setting saved in rrmap.json", JSON.parse(fs.readFileSync(path.join(root, "rrmap.json"), "utf8")).share_remember_ip === false);
    r = await me({});
    check("remember by IP off: no cookie means invite needed", r.status === 401, r.status);
    r = await me({ cookie: rv.cookie });
    check("remember by IP off: the cookie still restores", r.status === 200 && r.json.role === "view", r.body);
    r = await rq(lan, port, "/api/share/remember", { method: "POST", headers: J, body: JSON.stringify({ remember_by_ip: true }) });
    check("a remote visitor cannot change remember by IP", r.status === 403 || r.status === 401, r.status);
    await hostPost("/api/share/remember", { remember_by_ip: true });

    // ---- localhost unchanged --------------------------------------------------------------------
    r = await rq("127.0.0.1", port, "/api/me");
    check("localhost is still the host", r.status === 200 && r.json.local === true && r.json.role === "full", r.body);

    // ---- revoke one -----------------------------------------------------------------------------
    st = await sessions();
    const fullS = st.sessions.find((x) => x.kind === "full");
    r = await hostPost("/api/share/revoke", { type: "session", id: fullS.id });
    check("host revokes one session", r.status === 200);
    r = await me({ cookie: rf.cookie, from: other });
    check("revoked session: cookie no longer works", r.status === 401, r.status);
    r = await me({ from: other });
    check("revoked session: IP fallback no longer works", r.status === 401, r.status);
    r = await me({ cookie: rv.cookie });
    check("the other session is untouched", r.status === 200 && r.json.role === "view", r.body);

    // ---- game restart / world reload -------------------------------------------------------------
    seq++; world({ seq, in_menu: true, level: "" });
    await sleep(2600);
    r = await me({ cookie: rv.cookie });
    check("game went back to the menu: shared access wiped (cookie)", r.status === 401, r.status);
    r = await me({});
    check("game went back to the menu: shared access wiped (IP)", r.status === 401, r.status);

    const v2 = await invite("view");
    const rv2 = await redeem(v2.token);
    seq++; world({ seq, grace: true });
    await sleep(2600);
    r = await me({ cookie: rv2.cookie });
    check("loading a world from the menu keeps access granted in the menu", r.status === 200, r.status);
    seq++; world({ seq });
    await sleep(2600);
    r = await me({ cookie: rv2.cookie });
    check("world live again: access kept", r.status === 200 && r.json.role === "view", r.status);

    seq++; world({ seq, level: "Level_11" });
    await sleep(2600);
    r = await me({ cookie: rv2.cookie });
    check("level changed: shared access wiped", r.status === 401, r.status);

    const v3 = await invite("full");
    const rv3 = await redeem(v3.token);
    r = await me({ cookie: rv3.cookie });
    check("new session after the wipe works", r.status === 200 && r.json.role === "full", r.body);
    seq++; world({ seq, grace: true, level: "Level_11" });
    await sleep(2600);
    r = await me({ cookie: rv3.cookie });
    check("world loaded again (grace) without a menu snapshot: shared access wiped", r.status === 401, r.status);

    const v4 = await invite("view");
    const rv4 = await redeem(v4.token);
    seq = 1; world({ seq, boot_id: "boot-B", level: "Level_11" });
    await sleep(2600);
    r = await me({ cookie: rv4.cookie });
    check("game restarted (new boot_id): shared access wiped", r.status === 401, r.status);
    r = await me({});
    check("game restarted: IP fallback wiped too", r.status === 401, r.status);
    check("share log records the wipe", /shared access wiped \(game restarted\)/.test(s.log), s.log.slice(-800));

    // ---- reset all ---------------------------------------------------------------------------------
    const v5 = await invite("view");
    const rv5 = await redeem(v5.token);
    const v6 = await invite("full");
    r = await hostPost("/api/share/revoke", { all: true });
    check("Reset all shared access", r.status === 200);
    r = await me({ cookie: rv5.cookie });
    check("after reset all: session gone (cookie)", r.status === 401, r.status);
    r = await me({});
    check("after reset all: session gone (IP)", r.status === 401, r.status);
    r = await redeem(v6.token);
    check("after reset all: unused link cancelled", r.status === 403, r.status);

    // ---- RailLink restart ----------------------------------------------------------------------------
    const v7 = await invite("view");
    const rv7 = await redeem(v7.token);
    r = await me({ cookie: rv7.cookie });
    check("session before restart works", r.status === 200, r.status);
    await stopServer(s);
    s = await startServer();
    r = await me({ cookie: rv7.cookie });
    check("RailLink restarted: cookie no longer works", r.status === 401, r.status);
    r = await me({});
    check("RailLink restarted: IP fallback no longer works", r.status === 401, r.status);
    st = await sessions();
    check("RailLink restarted: no sessions listed", st && st.sessions.length === 0, JSON.stringify(st && st.sessions));
    const leftovers = fs.readdirSync(root).concat(fs.existsSync(path.join(root, "data")) ? fs.readdirSync(path.join(root, "data")) : []).filter((n) => /session/i.test(n));
    check("no session file written to disk", leftovers.length === 0, leftovers.join(","));
    await stopServer(s);

    console.log(passes + " passed, " + fails + " failed");
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
