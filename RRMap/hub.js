// RailLink hub (Phase 5). A localhost sidecar: JSON lines over TCP on 127.0.0.1, token auth.
// It watches the RRWorld bridge folder and pushes world / tracks / events to subscribed clients,
// and is the inbox writer for clients that send commands through it (same lock and id rules as
// the map server and send.bat). The game side is unchanged: RRWorld still only reads and writes files.
//
// Protocol (PLAN.txt 6.5), one JSON object per line, max 64 KB a line:
//   client -> hub  {t:"hello", v:1, client, client_id, pid}
//   hub -> client  {t:"challenge", v:1, hub_id, nonce}
//   client -> hub  {t:"auth", mac}   mac = hex HMAC-SHA256(token, nonce + client_id)
//   hub -> client  {t:"res", id:0, ok:true, msg:"auth ok"}   (a bad mac closes the socket)
//   client -> hub  {t:"req", id, op:"ping"|"state"|"events"|"tail"|"sub"|"unsub"|"cmd", ...}
//   hub -> client  {t:"res", id, ok, msg, ...}   (a cmd answer carries cmd_id, the inbox id)
//   hub -> client  {t:"ev", seq, topic:"world"|"tracks"|"events", data}
// Requests are idempotent on (client_id, id) for 2 minutes. Slow clients are dropped.
// The token lives in <bridge>\hub.token (user-only ACL) and is never logged. hub.json has no secret.

const net = require("net");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const HOST = "127.0.0.1";
const PORT = Number(process.env.RRHUB_PORT || 4733);
// XZX-53: the bridge folder is %APPDATA%\RailLink (or RRMAP_BRIDGE). While the game still runs the old RRWorld it
// writes %APPDATA%\RROxBridge, so world / tracks / events and commands follow the folder with the newest world.json
// (bridgedir.js). hub.json and hub.token are kept in both folders so the map finds the hub whichever is active.
const bridgedir = require("./bridgedir");
const BRIDGE = bridgedir.newDir();
const LOG_DIR = process.env.RRHUB_LOGS || path.join(__dirname, "logs");
const MAX_LINE = 64 * 1024;
const MAX_QUEUE = 1024 * 1024;
const IDEMP_MS = 120000;
const AUTH_MS = 3000;
const bridge = require("./bridge")();

const hubId = crypto.randomBytes(6).toString("hex");
function hubDirs() {
    if (process.env.RRMAP_BRIDGE) return [process.env.RRMAP_BRIDGE];
    const dirs = [bridgedir.newDir()];
    try { if (fs.statSync(bridgedir.oldDir()).isDirectory()) dirs.push(bridgedir.oldDir()); } catch (e) {}
    return dirs;
}
const tokenFile = (d) => path.join(d, "hub.token");
const hubFile = (d) => path.join(d, "hub.json");

const QUIET = process.env.RRHUB_QUIET === "1";

// Every line goes to logs\hub.log; the console gets them too unless RRHUB_QUIET=1 (map.bat sets it
// because the hub shares the map window), in which case only "loud" lines are printed.
function log(msg, loud) {
    const line = new Date().toISOString() + " " + msg;
    if (!QUIET || loud) console.log("hub: " + msg);
    try {
        fs.mkdirSync(LOG_DIR, { recursive: true });
        const file = path.join(LOG_DIR, "hub.log");
        try { if (fs.statSync(file).size > 1048576) fs.renameSync(file, file + ".old"); } catch (e) {}
        fs.appendFileSync(file, line + "\n");
    } catch (e) {}
}

function restrictToken(file) {
    if (process.platform === "win32" && process.env.USERNAME) {
        // User-only ACL: drop inherited entries, grant the current user full control.
        const who = (process.env.USERDOMAIN ? process.env.USERDOMAIN + "\\" : "") + process.env.USERNAME;
        const r = spawnSync("icacls", [file, "/inheritance:r", "/grant:r", who + ":F"], { encoding: "utf8", windowsHide: true });
        log("hub.token acl " + (r.status === 0 ? "set to " + who + " only" : "not changed (icacls exit " + r.status + ")"));
    }
}

function readToken(d) {
    try {
        const t = fs.readFileSync(tokenFile(d), "utf8").trim();
        return /^[0-9a-f]{64}$/.test(t) ? t : "";
    } catch (e) { return ""; }
}

// One token for both folders: the new folder's, else the old folder's (XZX-53 migration keeps it), else a new one.
function loadToken() {
    const dirs = hubDirs();
    let token = "";
    for (const d of dirs) { token = readToken(d); if (token) break; }
    if (!token) {
        token = crypto.randomBytes(32).toString("hex");
        log("hub.token created");
    }
    TOKEN = token;
    syncHubFiles(true);
    return token;
}

// Keeps hub.token (same secret) and hub.json in every bridge folder that exists or is the new one.
let hubPortWritten = 0;
let syncedDirs = "";
function syncHubFiles(force) {
    const dirs = hubDirs();
    for (const d of dirs) {
        try {
            fs.mkdirSync(d, { recursive: true });
            if (TOKEN && readToken(d) !== TOKEN) {
                fs.writeFileSync(tokenFile(d), TOKEN, { encoding: "utf8", mode: 0o600 });
                restrictToken(tokenFile(d));
            }
            if (hubPortWritten && (force || syncedDirs !== dirs.join("|") || !fs.existsSync(hubFile(d)))) writeHubFileTo(d, hubPortWritten);
        } catch (e) { log("hub files in " + d + ": " + e.message); }
    }
    syncedDirs = dirs.join("|");
}

function writeHubFileTo(d, port) {
    const doc = { proto: 1, port: port, pid: process.pid, hub_id: hubId, started: Math.floor(Date.now() / 1000) };
    const tmp = hubFile(d) + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(doc) + "\n", "utf8");
    fs.renameSync(tmp, hubFile(d));
}

function writeHubFile(port) {
    hubPortWritten = port;
    for (const d of hubDirs()) {
        try { fs.mkdirSync(d, { recursive: true }); writeHubFileTo(d, port); } catch (e) { log("hub.json in " + d + ": " + e.message); }
    }
}

function removeHubFile() {
    for (const d of hubDirs()) {
        try {
            const doc = JSON.parse(fs.readFileSync(hubFile(d), "utf8"));
            if (doc && doc.pid === process.pid) fs.unlinkSync(hubFile(d));
        } catch (e) {}
    }
}

function isLoopback(addr) {
    const a = String(addr || "");
    return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}

let TOKEN = "";
loadToken();
const clients = new Set();
let evSeq = 0;
let lastWorld = null;
let lastTracks = null;
const eventRing = [];

function fitWorld(d) {
    // Keep pushes under the line cap; a huge world goes as a notice and clients read world.json.
    const full = { world: d };
    const text = JSON.stringify(full);
    if (Buffer.byteLength(text) < MAX_LINE - 512) return full;
    return { world: null, big: true, seq: d.seq, t: d.t, boot_id: d.boot_id };
}

function sendLine(c, obj) {
    if (c.sock.destroyed) return;
    const text = JSON.stringify(obj);
    if (Buffer.byteLength(text) > MAX_LINE) return;
    if (c.sock.writableLength > MAX_QUEUE) {
        log("client " + c.label + " dropped: too slow");
        c.sock.destroy();
        return;
    }
    c.sock.write(text + "\n");
}

function push(topic, data) {
    evSeq += 1;
    clients.forEach(function (c) {
        if (c.authed && c.subs.has(topic)) sendLine(c, { t: "ev", seq: evSeq, topic: topic, data: data });
    });
}

const watcher = new bridge.BridgeWatcher({ pollMs: 1000 });
watcher.on("world", function (d) { lastWorld = d; push("world", fitWorld(d)); });
watcher.on("tracks", function (t) { lastTracks = t; push("tracks", t); });
watcher.on("events", function (rows) {
    rows.forEach(function (r) { eventRing.push(r); });
    while (eventRing.length > 200) eventRing.shift();
    push("events", { rows: rows });
});
watcher.on("warn", function (e) { log("watch warning: " + (e && e.message)); });

function handleReq(c, msg) {
    const id = msg.id;
    const key = c.clientId + "|" + id;
    const now = Date.now();
    const seen = c.idem.get(key);
    if (seen && now - seen.at < IDEMP_MS) { sendLine(c, seen.res); return; }
    let res;
    try {
        const op = String(msg.op || "");
        if (op === "ping") res = { ok: true, msg: "pong", hub_id: hubId };
        else if (op === "state") {
            const fit = lastWorld ? fitWorld(lastWorld) : { world: null };
            res = Object.assign({ ok: true, tracks: lastTracks, watch: watcher.status() }, fit);
        } else if (op === "events" || op === "tail") {
            const after = Number(msg.after || 0);
            let rows = eventRing.filter(function (r) { return Number(r.seq) > after; });
            if (op === "tail") rows = eventRing.slice(-Math.max(1, Math.min(200, Number(msg.n) || 50)));
            if (!eventRing.length) rows = bridge.readEvents(after);
            res = { ok: true, rows: rows.slice(-200) };
        } else if (op === "sub" || op === "unsub") {
            (Array.isArray(msg.topics) ? msg.topics : []).forEach(function (t) {
                if (t !== "world" && t !== "tracks" && t !== "events") return;
                if (op === "sub") c.subs.add(t); else c.subs.delete(t);
            });
            res = { ok: true, topics: Array.from(c.subs) };
        } else if (op === "cmd") {
            const built = bridge.buildCommand({ cmd: msg.cmd, args: msg.args || {} });
            const sent = bridge.appendCommand(built);
            log("cmd " + built.cmd + " id=" + sent.id + " from " + c.label);
            res = { ok: true, msg: "queued", cmd_id: sent.id, ts: sent.ts, cmd: sent.cmd };
        } else {
            res = { ok: false, msg: "unknown op" };
        }
    } catch (e) {
        res = { ok: false, msg: (e && e.message) || "failed" };
    }
    res = Object.assign({ t: "res", id: id }, res);
    c.idem.set(key, { at: now, res: res });
    if (c.idem.size > 500) {
        c.idem.forEach(function (v, k) { if (now - v.at > IDEMP_MS) c.idem.delete(k); });
    }
    sendLine(c, res);
}

function onLine(c, line) {
    let msg;
    try { msg = JSON.parse(line); } catch (e) { sendLine(c, { t: "res", id: null, ok: false, msg: "bad json" }); return; }
    if (!msg || typeof msg !== "object") return;
    if (!c.authed) {
        if (msg.t === "hello" && !c.nonce) {
            c.clientId = String(msg.client_id || "").slice(0, 80);
            c.label = String(msg.client || "client").replace(/[^\w.-]/g, "").slice(0, 32) + "/" + c.clientId.replace(/[^\w.-]/g, "").slice(0, 24);
            if (!c.clientId) { c.sock.destroy(); return; }
            c.nonce = crypto.randomBytes(16).toString("hex");
            sendLine(c, { t: "challenge", v: 1, hub_id: hubId, nonce: c.nonce });
            return;
        }
        if (msg.t === "auth" && c.nonce) {
            const want = crypto.createHmac("sha256", TOKEN).update(c.nonce + c.clientId).digest();
            let got = null;
            try { got = Buffer.from(String(msg.mac || ""), "hex"); } catch (e) {}
            if (got && got.length === want.length && crypto.timingSafeEqual(got, want)) {
                c.authed = true;
                clearTimeout(c.authTimer);
                log("client " + c.label + " authenticated");
                sendLine(c, { t: "res", id: 0, ok: true, msg: "auth ok", hub_id: hubId });
            } else {
                log("client " + c.label + " rejected: bad token");
                sendLine(c, { t: "res", id: 0, ok: false, msg: "auth failed" });
                c.sock.end();
                setTimeout(function () { c.sock.destroy(); }, 200);
            }
            return;
        }
        c.sock.destroy();
        return;
    }
    if (msg.t === "ping") { sendLine(c, { t: "pong" }); return; }
    if (msg.t === "req") handleReq(c, msg);
}

const server = net.createServer(function (sock) {
    if (!isLoopback(sock.remoteAddress)) { sock.destroy(); return; }
    const c = { sock: sock, buf: "", authed: false, nonce: null, clientId: "", label: "client", subs: new Set(), idem: new Map() };
    c.authTimer = setTimeout(function () { if (!c.authed) sock.destroy(); }, AUTH_MS);
    clients.add(c);
    sock.setEncoding("utf8");
    sock.setNoDelay(true);
    sock.on("data", function (chunk) {
        c.buf += chunk;
        if (c.buf.length > MAX_LINE && c.buf.indexOf("\n") < 0) { log("client " + c.label + " dropped: line too long"); sock.destroy(); return; }
        let i;
        while ((i = c.buf.indexOf("\n")) >= 0) {
            const line = c.buf.slice(0, i).replace(/\r$/, "");
            c.buf = c.buf.slice(i + 1);
            if (line.length > MAX_LINE) { sock.destroy(); return; }
            if (line) onLine(c, line);
        }
    });
    sock.on("error", function () {});
    sock.on("close", function () {
        clearTimeout(c.authTimer);
        clients.delete(c);
        if (c.authed) log("client " + c.label + " left");
    });
});

server.on("error", function (e) {
    log("hub not started: " + e.message + (e.code === "EADDRINUSE" ? " (another hub may be running; the map works either way)" : ""), true);
    process.exit(1);
});

server.listen(PORT, HOST, function () {
    writeHubFile(PORT);
    watcher.start();
    const hubSync = setInterval(() => syncHubFiles(false), 2000); // XZX-53: hub.json / hub.token in both bridge folders
    if (hubSync.unref) hubSync.unref();
    log("RailLink hub on " + HOST + ":" + PORT + " hub_id " + hubId + " bridge " + bridgedir.current() + " watch " + (watcher.watching ? "on" : "off (" + watcher.watchError + ")"), true);
});

function shutdown() {
    removeHubFile();
    process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("exit", removeHubFile);
