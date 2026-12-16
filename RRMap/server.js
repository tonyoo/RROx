// Local map for RailLink. Reads the bridge files and appends inbox lines.
// Binds 127.0.0.1 only unless remote access is turned on (XZX-29: rrmap.json {"remote": true} or RRMAP_REMOTE=1),
// and then only people holding a one-time invite link (view or full) get in. Does not launch the game.
// Phase 5: when the localhost hub (hub.js) is running and ipc is "auto" or "hub", world pushes,
// and commands go through it; otherwise (or the moment it stops answering) the file bridge is used.
// Phase 6: the bridge folder is watched (fs.watch + 1 s poll) and changes are pushed to the page
// over Server-Sent Events (/api/stream), so the page no longer has to poll on a timer.

const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const PORT = Number(process.env.RRMAP_PORT || 4732);
// RRMAP_ROOT is set by the packaged RailLink.exe (release/launcher.js) to the folder next to the exe.
const ROOT = process.env.RRMAP_ROOT || __dirname;
const PUBLIC = path.join(ROOT, "public");
const ART_ROOT = path.join(ROOT, "art");
// XZX-53: %APPDATA%\RailLink, or %APPDATA%\RROxBridge while the old RRWorld still writes there (bridgedir.js).
const bridgedir = require("./bridgedir");
const bridgeDir = bridgedir.current;
const REPO = path.resolve(ROOT, "..");
const bridge = require("./bridge")();
const { readSnapshot, readEvents, buildCommand, appendCommand } = bridge;
const { HubClient } = require("./hubclient");
const { createShare, invitePage, noAccessPage, httpError, isLoopbackAddr } = require("./share");

// ipc mode: "auto" (hub if it is running, files otherwise), "files" (never use the hub; the panic
// switch), or "hub" (prefer the hub; still falls back to files when it is down so the map keeps working).
// Set with RRMAP_IPC or RRMap\rrmap.json {"ipc": "files"}.
function readSettings() {
    try {
        const doc = JSON.parse(fs.readFileSync(path.join(ROOT, "rrmap.json"), "utf8").replace(/^\uFEFF/, ""));
        return doc && typeof doc === "object" ? doc : {};
    } catch (e) {
        return {};
    }
}
const SETTINGS = readSettings();
// Remote access is opt-in. Off: bind 127.0.0.1 and nothing else can connect. On: bind 0.0.0.0 and every
// non-localhost request needs a session from an invite link.
const REMOTE = process.env.RRMAP_REMOTE === "1" || SETTINGS.remote === true;
const HOST = REMOTE ? "0.0.0.0" : "127.0.0.1";
const share = createShare({
    remote: REMOTE,
    port: PORT,
    publicHost: process.env.RRMAP_PUBLIC_HOST || SETTINGS.public_host,
    publicPort: process.env.RRMAP_PUBLIC_PORT || SETTINGS.public_port,
    linkTtlHours: SETTINGS.invite_ttl_hours,
    rememberIp: SETTINGS.share_remember_ip !== false,   // XZX-57: default on
    log: function (m) { console.log("share: " + m); },
});
const IPC = (function () {
    const v = String(process.env.RRMAP_IPC || SETTINGS.ipc || "auto").toLowerCase();
    return v === "files" || v === "hub" ? v : "auto";
})();
const RRWORLD_LOG = process.env.RRMAP_RRWORLD_LOG || SETTINGS.rrworld_log ||
    "E:\\SteamLibrary\\steamapps\\common\\Railroads Online\\arr\\Binaries\\Win64\\ue4ss\\Mods\\RRWorld\\RRWorld.log";

const STALE_SECONDS = 8;
const TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".json": "application/json; charset=utf-8",
};
const GAME_ART = path.join(ART_ROOT, "game");

// Custom frame names, saved by the map: RRMap\data\names.json (UTF-8, no BOM, written atomically).
const DATA_DIR = process.env.RRMAP_DATA || path.join(ROOT, "data");
const NAMES_FILE = path.join(DATA_DIR, "names.json");
const NAME_MAX = 40;
const NAMES_MAX_ENTRIES = 5000;

function stripControls(value) {
    return String(value == null ? "" : value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "");
}

function loadNames() {
    try {
        const text = fs.readFileSync(NAMES_FILE, "utf8").replace(/^\uFEFF/, "");
        const doc = JSON.parse(text);
        if (doc && doc.names && typeof doc.names === "object" && !Array.isArray(doc.names)) return doc.names;
    } catch (e) {}
    return {};
}

function writeNames(names) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = NAMES_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, names: names }, null, 2) + "\n", { encoding: "utf8" });
    fs.renameSync(tmp, NAMES_FILE);
}

// Only this page may write: loopback Host, a loopback Origin if one is sent, and a JSON content type
// (a cross-site form or text/plain post cannot satisfy that without a preflight this server never answers).
function checkLocalWrite(req) {
    const host = String(req.headers.host || "");
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) throw new Error("bad host");
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(String(origin))) throw new Error("bad origin");
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) throw new Error("content-type must be application/json");
}

// Writes from the host page (localhost) keep the loopback checks above. A remote writer needs a "full" session,
// a same-origin Origin if one is sent, and a JSON content type (the cookie is also SameSite=Strict).
function checkWrite(req, auth) {
    if (auth.local) return checkLocalWrite(req);
    if (auth.kind !== "full") throw httpError(403, "this link is view only");
    const origin = req.headers.origin;
    if (origin && String(origin).toLowerCase() !== "http://" + String(req.headers.host || "").toLowerCase()) throw httpError(403, "bad origin");
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) throw new Error("content-type must be application/json");
}

function applyNameEdit(body) {
    const key = stripControls(body && body.key).trim();
    if (!key || key.length > 200) throw new Error("bad key");
    const name = stripControls(body && body.name).trim();
    if (Array.from(name).length > NAME_MAX) throw new Error("name too long (max " + NAME_MAX + ")");
    const names = loadNames();
    if (!name) {
        delete names[key];
    } else {
        if (!names[key] && Object.keys(names).length >= NAMES_MAX_ENTRIES) throw new Error("too many names");
        names[key] = {
            name: name,
            game: stripControls(body && body.game).trim().slice(0, 80),
            type: stripControls(body && body.type).trim().slice(0, 60),
            updated: new Date().toISOString(),
        };
    }
    writeNames(names);
    return names;
}

function inside(root, target) {
    const base = path.resolve(root);
    const full = path.resolve(target);
    return full === base || full.startsWith(base + path.sep);
}

function ensureSet(name) {
    if (fs.existsSync(path.join(ART_ROOT, name, "10"))) return;
    if (process.env.RRMAP_NO_GIT_ART === "1") return; // packaged build: the tiles ship with the program or not at all
    fs.mkdirSync(ART_ROOT, { recursive: true });
    const tar = path.join(process.env.TEMP || ".", "raillink-" + name + ".tar");
    const archived = spawnSync("git", ["-C", REPO, "archive", "Archived-version", "plugins/map/src/renderer/images/" + name, "-o", tar], { encoding: "utf8" });
    if (archived.status !== 0) {
        console.log(name + " was not extracted. Tracks still draw. " + (archived.stderr || "").trim());
        return;
    }
    const unpacked = spawnSync("tar", ["-xf", tar, "-C", ART_ROOT, "--strip-components=5"], { encoding: "utf8" });
    try { fs.unlinkSync(tar); } catch (e) {}
    if (unpacked.status !== 0) console.log(name + " unpack failed. " + (unpacked.stderr || "").trim());
}

function ensureArt() {
    ensureSet("bg11");
    ensureSet("bg6");
    ensureGameArt();
}

// XZX-52: game map tiles. Packaged RailLink.exe builds them itself (release/launcher.js). A source checkout builds
// RRMap\art\game in the background with node ../release/mapart.js, but only when maps.json is missing (tiles made by
// the old Python tools are kept). RRMAP_NO_GAME_ART=1 turns this off. Reads the game's pak files only.
function ensureGameArt() {
    if (process.env.RRMAP_NO_GIT_ART === "1" || process.env.RRMAP_NO_GAME_ART === "1") return;
    if (fs.existsSync(path.join(GAME_ART, "maps.json"))) return;
    const tool = path.join(REPO, "release", "mapart.js");
    if (!fs.existsSync(tool)) return;
    const st = readArtBuild();
    if (st && st.state === "building" && st.pid && pidAlive(st.pid)) return;
    console.log("Game map tiles are missing from " + GAME_ART + ". Building them from your game files in the background (about 2 minutes). The map works meanwhile.");
    try {
        const { spawn } = require("child_process");
        const child = spawn(process.execPath, [tool, "", GAME_ART], { stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
        child.on("error", function (e) { console.log("Game map tiles not built: " + e.message); });
    } catch (e) {
        console.log("Game map tiles not built: " + e.message);
    }
}

function pidAlive(pid) {
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

// Progress of a tile build (mapart.js writes art\game-build.json), trimmed for /api/status.
function readArtBuild() {
    try {
        const doc = JSON.parse(fs.readFileSync(GAME_ART + "-build.json", "utf8"));
        const out = { state: String(doc.state || ""), done: Number(doc.done) || 0, total: Number(doc.total) || 0, map: doc.map || null, pid: Number(doc.pid) || 0 };
        if (out.state === "building" && out.pid && !pidAlive(out.pid)) out.state = "stopped";
        if (doc.error) out.error = String(doc.error).slice(0, 200);
        if (doc.seconds) out.seconds = doc.seconds;
        return out;
    } catch (e) {
        return null;
    }
}









function send(res, code, body, type) {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
    res.writeHead(code, {
        "Content-Type": type || "application/json; charset=utf-8",
        "Content-Length": buf.length,
        "Cache-Control": "no-store",
    });
    res.end(buf);
}
// XZX-41: like sendJson, but asks the client to close the connection (used before a listener rebind).
function sendJsonClose(res, code, obj) {
    const buf = Buffer.from(JSON.stringify(obj));
    res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Content-Length": buf.length, "Cache-Control": "no-store", "Connection": "close" });
    res.end(buf);
}

function sendJson(res, code, obj) {
    send(res, code, JSON.stringify(obj));
}

function readBody(req, limit) {
    limit = limit || 8192;
    return new Promise(function (resolve, reject) {
        const chunks = [];
        let size = 0;
        req.on("data", function (chunk) {
            size += chunk.length;
            if (size > limit) {
                reject(new Error("body too large"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", function () { resolve(Buffer.concat(chunks).toString("utf8")); });
        req.on("error", reject);
    });
}

function publicFile(urlPath) {
    const name = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
    if (name.includes("..")) return null;
    const full = path.join(PUBLIC, name);
    if (!inside(PUBLIC, full) || !fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
    return full;
}

// Game map tiles built by release/mapart.js (jpg; XZX-52) or the old RRMap/tools/mapart/make_tiles.py (webp):
// /game/maps.json and /game/<Map>/<maxi|mini|height>/<level>/<tx>_<ty>.<jpg|webp|png>. Any map key from maps.json:
// letters, digits and _ only (starts with a letter), so no path can leave art\game.
function gameArtFile(urlPath) {
    let full = null;
    if (urlPath === "/game/maps.json") full = path.join(GAME_ART, "maps.json");
    const m = urlPath.match(/^\/game\/([A-Za-z][A-Za-z0-9_]{0,63})\/(maxi|mini|height)\/(\d)\/(\d{1,3})_(\d{1,3})\.(jpg|webp|png)$/);
    if (m) full = path.join(GAME_ART, m[1], m[2], m[3], m[4] + "_" + m[5] + "." + m[6]);
    if (!full || !inside(GAME_ART, full) || !fs.existsSync(full)) return null;
    return full;
}

function artFile(urlPath) {
    const m = urlPath.match(/^\/(bg6|bg11)\/(\d+)\/(\d+)\/(\d+)\.(png|webp)$/);
    if (!m) return null;
    if ((m[1] === "bg6" && m[5] !== "webp") || (m[1] === "bg11" && m[5] !== "png")) return null;
    const full = path.join(ART_ROOT, m[1], m[2], m[3], m[4] + "." + m[5]);
    if (!inside(ART_ROOT, full) || !fs.existsSync(full)) return null;
    return full;
}

ensureArt();

// ---- push: watcher (files) or hub, fanned out to the page over SSE ----
const sseClients = new Set();
const SSE_MAX = 32;
let pushSeq = 0;
let hubWorld = null;      // last world pushed by the hub (only used while the hub is connected)
let hubWorldAt = 0;
let lastWorldSeen = null; // {seq, t, boot_id, via, at}

function ssePush(event, data) {
    pushSeq += 1;
    const text = "id: " + pushSeq + "\nevent: " + event + "\ndata: " + JSON.stringify(data) + "\n\n";
    sseClients.forEach(function (res) {
        if (res.writableLength > 262144) { res.destroy(); sseClients.delete(res); return; }
        res.write(text);
    });
}

function hubActive() {
    return IPC !== "files" && hub && hub.state === "connected";
}

function activeTransport() {
    return hubActive() ? "hub" : "files";
}

function noteWorld(d, via) {
    lastWorldSeen = { seq: d.seq, t: d.t, boot_id: d.boot_id, via: via, at: Date.now() };
    observeWorld(d, false);   // XZX-57
    ssePush("world", { seq: d.seq, t: d.t, via: via });
}

// ---- XZX-57: shared access ends when the game restarts or the world is reloaded --------------------
// Read from world.json (files bridge or hub):
//   - boot_id changes: the exporter makes a new random boot_id every time the game (UE4SS / RRWorld) starts.
//   - the game goes back to the menu (in_menu) after a world was loaded in this game run.
//   - a world starts loading (grace) after a world was loaded: a save / world was loaded again.
//   - the level changes from one loaded world to another.
// A stale bridge (game closed) does not wipe by itself; the next fresh snapshot shows the new boot_id.
// RailLink restarting wipes everything anyway, because sessions live only in memory.
const worldSeen = { boot: null, level: null, loaded: false, menuSinceLoad: false };
function observeWorld(d, stale) {
    if (!d || typeof d !== "object" || stale) return;
    const boot = d.boot_id ? String(d.boot_id) : null;
    const level = d.level ? String(d.level) : "";
    const menu = !!d.in_menu;
    const grace = !!d.grace;
    let reason = null;
    if (boot && worldSeen.boot && boot !== worldSeen.boot) reason = "game restarted";
    else if (!menu && !grace && level && worldSeen.loaded && worldSeen.level && level !== worldSeen.level && boot === worldSeen.boot) reason = "level changed to " + level;
    else if ((menu || grace) && worldSeen.loaded) reason = menu ? "game went back to the menu" : "world loaded again";
    if (reason) share.wipeSessions(reason);
    if (boot && boot !== worldSeen.boot) {
        worldSeen.boot = boot;
        worldSeen.loaded = false;
        worldSeen.level = null;
        worldSeen.menuSinceLoad = false;
    }
    if (menu || grace) {
        worldSeen.loaded = false;   // the next live snapshot starts a new loaded world
        if (menu) worldSeen.menuSinceLoad = true;
    } else if (!grace && level) {
        worldSeen.loaded = true;
        worldSeen.level = level;
        worldSeen.menuSinceLoad = false;
    }
}
// Files bridge: also look at world.json directly every 2 s, so a menu or load snapshot that the watcher
// skipped (torn read, several writes between polls) is still seen. Stale snapshots are ignored.
function pollWorldForShare() {
    try {
        const snap = readSnapshot("world.json");
        if (!snap || snap.missing || snap.torn || snap.error || !snap.data) return;
        const t = Number(snap.data.t);
        if (Number.isFinite(t) && Math.floor(Date.now() / 1000) - t > STALE_SECONDS) return;
        observeWorld(snap.data, false);
    } catch (e) {}
}
setInterval(pollWorldForShare, 2000).unref();

const watcher = new bridge.BridgeWatcher({ pollMs: 1000 });
watcher.on("world", function (d) { if (!hubActive()) noteWorld(d, "files"); });
watcher.on("tracks", function (t) { if (!hubActive()) ssePush("tracks", { seq: t.seq, via: "files" }); });
watcher.on("events", function (rows) { if (!hubActive()) ssePush("events", { count: rows.length, via: "files" }); });
watcher.on("warn", function () {});
watcher.start();

const hub = IPC === "files" ? null : new HubClient(bridgeDir, { client: "rrmap" });
if (hub) {
    hub.on("ev", function (topic, data) {
        if (topic === "world") {
            if (data.world) { hubWorld = data.world; hubWorldAt = Date.now(); noteWorld(data.world, "hub"); }
            else { hubWorld = null; ssePush("world", { seq: data.seq, t: data.t, via: "hub" }); }
        } else if (topic === "tracks") ssePush("tracks", { seq: data.seq, via: "hub" });
        else if (topic === "events") ssePush("events", { count: (data.rows || []).length, via: "hub" });
    });
    hub.on("up", function () { console.log("Hub connected; transport hub"); ssePush("status", statusLite()); });
    hub.on("down", function (why) { hubWorld = null; console.log("Hub lost (" + why + "); transport files"); ssePush("status", statusLite()); });
    hub.start();
}

function statusLite() {
    return { transport: activeTransport(), ipc: IPC, push: "sse", watching: watcher.watching };
}

setInterval(function () { ssePush("status", statusLite()); }, 2000);

function tailFile(file, maxBytes) {
    let fd;
    try {
        const st = fs.statSync(file);
        const len = Math.min(st.size, maxBytes);
        const buf = Buffer.alloc(len);
        fd = fs.openSync(file, "r");
        fs.readSync(fd, buf, 0, len, st.size - len);
        return { text: buf.toString("utf8"), mtime: st.mtimeMs };
    } catch (e) {
        return null;
    } finally {
        if (fd !== undefined) try { fs.closeSync(fd); } catch (e) {}
    }
}

function rrworldLog() {
    const tail = tailFile(RRWORLD_LOG, 16384);
    if (!tail) return { found: false, path: RRWORLD_LOG };
    const lines = tail.text.split(/\r?\n/).filter(Boolean).slice(1).map(stripControls);
    let watchdog = null;
    for (let i = lines.length - 1; i >= 0; i--) {
        if (/watchdog/i.test(lines[i])) { watchdog = lines[i]; break; }
    }
    return {
        found: true,
        path: RRWORLD_LOG,
        age_s: Math.round((Date.now() - tail.mtime) / 1000),
        watchdog: watchdog,
        tail: lines.slice(-15),
    };
}

function exporterStatus() {
    const snap = readSnapshot("world.json");
    if (snap.missing) return { state: "no world.json yet" };
    if (!snap.data) return { state: "snapshot being written" };
    const d = snap.data;
    const age = Math.floor(Date.now() / 1000) - Number(d.t);
    let state = "live";
    if (d.in_menu) state = "in menu";
    else if (d.grace) state = "loading";
    if (Number.isFinite(age) && age > STALE_SECONDS) state = "stale (game closed or exporter stopped)";
    const ipc = d.ipc && typeof d.ipc === "object" ? d.ipc : {};
    return {
        state: state,
        seq: d.seq,
        age_s: Number.isFinite(age) ? age : null,
        boot_id: d.boot_id,
        level: d.level || null,
        host: d.host === undefined ? null : !!d.host,
        frames: Array.isArray(d.frames) ? d.frames.length : null,
        last_seen_id: ipc.last_seen_id === undefined ? null : ipc.last_seen_id,
        last_done_id: ipc.last_done_id === undefined ? null : ipc.last_done_id,
        players: Array.isArray(d.players) ? d.players.length : null,
    };
}

function hostOk(req) {
    return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(String(req.headers.host || ""));
}

// ---- XZX-41: Share the map setting (localhost only) ------------------------------------------
// GET /api/share/settings reads it, POST updates it. The change is saved in rrmap.json (ROOT) and applied
// live by rebinding the listener between 127.0.0.1 and 0.0.0.0. The hub (127.0.0.1:4733) is not touched.
// The rebind runs after the POST response has been sent and its connection closed (server.close waits for
// open connections), so the POST answers {rebinding: true} and the page polls GET until rebinding is false.
const SETTINGS_FILE = path.join(ROOT, "rrmap.json");
const ENV_REMOTE = process.env.RRMAP_REMOTE === "1";

const sockets = new Set();
let boundHost = HOST;
let boundPort = null;
let rebinding = false;
let pendingRebind = null;     // {host, keep, done: [resolve]}
let lastRebind = null;        // {ok, error, host, at}

function readSettingsDoc() {
    let raw;
    try { raw = fs.readFileSync(SETTINGS_FILE, "utf8"); } catch (e) {
        if (e.code === "ENOENT") return {};
        throw httpError(500, "cannot read rrmap.json: " + e.message);
    }
    const text = raw.replace(/^\uFEFF/, "");
    if (!text.trim()) return {};
    let doc;
    try { doc = JSON.parse(text); } catch (e) { throw httpError(409, "rrmap.json is not valid JSON; fix it by hand first"); }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw httpError(409, "rrmap.json is not a JSON object; fix it by hand first");
    return doc;
}

function writeSettingsDoc(doc) {
    const tmp = SETTINGS_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8" });   // UTF-8, no BOM
    fs.renameSync(tmp, SETTINGS_FILE);
}

function settingsView() {
    let doc = {}, fileError = null;
    try { doc = readSettingsDoc(); } catch (e) { fileError = e.message; }
    const pub = share.getPublic();
    return {
        remote: share.remote,
        file_remote: doc.remote === true,
        public_host: typeof doc.public_host === "string" ? doc.public_host : "",
        public_port: doc.public_port == null ? null : doc.public_port,
        effective_public_host: pub.host,
        port: PORT,
        bound: boundHost,
        bound_port: boundPort,
        rebinding: rebinding || !!pendingRebind,
        last_rebind: lastRebind,
        env_remote: ENV_REMOTE,
        env_public_host: !!process.env.RRMAP_PUBLIC_HOST,
        env_public_port: !!process.env.RRMAP_PUBLIC_PORT,
        file: SETTINGS_FILE,
        file_error: fileError,
        forward: "Forward TCP " + PORT + " and allow it in Windows Firewall. Shared access ends when RailLink restarts, or when the game restarts or the world is reloaded.",
    };
}

function cleanHost(v) {
    const h = String(v == null ? "" : v).trim();
    if (!h) return "";
    if (h.length > 253 || !/^[A-Za-z0-9.\-:\[\]]+$/.test(h) || !/[A-Za-z0-9]/.test(h)) throw httpError(400, "public IP / hostname may only contain letters, digits, dots, dashes and colons");
    return h;
}
function cleanPort(v) {
    if (v == null || String(v).trim() === "") return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw httpError(400, "port must be a whole number from 1 to 65535");
    return n;
}

function closeServer() {
    return new Promise(function (resolve) { server.close(function () { resolve(); }); });
}
function listenOn(host) {
    return new Promise(function (resolve, reject) {
        const onErr = function (e) { server.removeListener("listening", onOk); reject(e); };
        const onOk = function () { server.removeListener("error", onErr); resolve(); };
        server.once("error", onErr);
        server.once("listening", onOk);
        server.listen(PORT, host);
    });
}
function dropSockets(keep) {
    sockets.forEach(function (sock) {
        if (sock === keep) return;
        try { sock.destroy(); } catch (e) {}
        sockets.delete(sock);
    });
}

// Moves the listener to host. Every other connection is closed (localhost pages reconnect by themselves).
async function rebind(host, keep) {
    const old = boundHost;
    rebinding = true;
    try {
        if (server.listening) {
            const closed = closeServer();
            dropSockets(keep);
            await closed;
        }
        await listenOn(host);
        boundHost = host;
        lastRebind = { ok: true, error: null, host: host, at: Date.now() };
        console.log("share: listening on " + host + ":" + PORT);
    } catch (e) {
        let back = "";
        try { if (!server.listening) { await listenOn(old); boundHost = old; back = "; listening on " + old + " again"; } } catch (e2) { back = "; could not listen again (" + e2.message + ")"; }
        lastRebind = { ok: false, error: "could not listen on " + host + ":" + PORT + " (" + e.message + ")" + back + "; restart the map", host: boundHost, at: Date.now() };
        console.log("share: " + lastRebind.error);
    }
    rebinding = false;
}

async function runPendingRebind() {
    const p = pendingRebind;
    if (!p) return;
    pendingRebind = null;
    await rebind(p.host, null);
    // Remote only counts as on when the listener really accepts outside connections.
    if (p.wantRemote && lastRebind && lastRebind.ok) share.setRemote(true);
    if (!p.wantRemote) share.setRemote(false);
    p.done.forEach(function (r) { r(); });
}

// Called when a socket closes: the settings POST connection closing starts the waiting rebind.
function socketClosed(sock) {
    sockets.delete(sock);
    if (pendingRebind && pendingRebind.keep === sock) runPendingRebind();
}

async function applyShareSettings(body, keepSock) {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw httpError(400, "bad settings");
    if (rebinding || pendingRebind) throw httpError(409, "a change is still being applied; try again in a moment");
    const doc = readSettingsDoc();   // throws if the file is broken, so nothing is overwritten
    if (body.remote !== undefined && typeof body.remote !== "boolean") throw httpError(400, "remote must be true or false");
    if (body.remote !== undefined) doc.remote = body.remote;
    if (body.public_host !== undefined) {
        const h = cleanHost(body.public_host);
        if (h) doc.public_host = h; else delete doc.public_host;
    }
    if (body.public_port !== undefined) {
        const n = cleanPort(body.public_port);
        if (n) doc.public_port = n; else delete doc.public_port;
    }
    writeSettingsDoc(doc);
    share.setPublic(process.env.RRMAP_PUBLIC_HOST || doc.public_host || "", process.env.RRMAP_PUBLIC_PORT || doc.public_port || 0);
    const wantRemote = ENV_REMOTE || doc.remote === true;
    let revoked = false;
    if (!wantRemote) {
        // Off: nobody remote stays connected, even if the rebind fails.
        share.revokeAll();
        share.setRemote(false);
        revoked = true;
        dropRemoteSockets(keepSock);
    }
    const wantHost = wantRemote ? "0.0.0.0" : "127.0.0.1";
    let rebindPlanned = false;
    if (boundHost !== wantHost) {
        pendingRebind = { host: wantHost, keep: keepSock, wantRemote: wantRemote, done: [] };
        rebindPlanned = true;
        // Safety net: if the connection never reports closed, rebind anyway.
        setTimeout(function () { if (pendingRebind && pendingRebind.keep === keepSock) runPendingRebind(); }, 1500);
    }
    const view = settingsView();
    view.rebinding = rebindPlanned;
    view.revoked = revoked;
    view.env_override = ENV_REMOTE && body.remote === false;
    return view;
}

function dropRemoteSockets(keep) {
    sockets.forEach(function (sock) {
        if (sock === keep || isLoopbackAddr(sock.remoteAddress)) return;
        try { sock.destroy(); } catch (e) {}
        sockets.delete(sock);
    });
}

const server = http.createServer(async function (req, res) {
    try {
        const url = new URL(req.url, "http://127.0.0.1");
        const auth = share.authorize(req);
        // XZX-57: restored by IP: give the browser the session cookie back.
        if (auth.setCookie) res.setHeader("Set-Cookie", share.cookieHeader(auth.setCookie));
        // Invite landing page: a GET only shows a button (link previews must not burn the token); the POST redeems.
        if (req.method === "GET" && url.pathname.indexOf("/invite/") === 0) {
            const tok = url.pathname.slice(8);
            const valid = /^[A-Za-z0-9_-]{20,64}$/.test(tok) ? share.peekInvite(tok) : null;
            send(res, valid ? 200 : 403, invitePage(tok, valid), "text/html; charset=utf-8");
            return;
        }
        if (req.method === "POST" && url.pathname === "/invite/redeem") {
            const text = await readBody(req);
            const got = share.redeem(new URLSearchParams(text).get("token") || "", share.peerIp(req), req.headers["user-agent"]);
            if (got && got.secret) {
                res.writeHead(303, { "Location": "/", "Set-Cookie": share.cookieHeader(got.secret), "Cache-Control": "no-store" });
                res.end();
                return;
            }
            send(res, got && got.limited ? 429 : 403, invitePage("", null), "text/html; charset=utf-8");
            return;
        }
        if (url.pathname === "/api/share/settings") {
            if (!share.isLocal(req)) throw httpError(403, "host only");
            if (req.method === "GET") {
                sendJson(res, 200, settingsView());
                return;
            }
            if (req.method === "POST") {
                checkLocalWrite(req);
                let body;
                try { body = JSON.parse((await readBody(req)) || "{}"); } catch (e) { throw new Error("bad json"); }
                const out = await applyShareSettings(body, req.socket);
                if (out.rebinding) sendJsonClose(res, 200, out); else sendJson(res, 200, out);
                return;
            }
            sendJson(res, 405, { error: "method not allowed" });
            return;
        }
        if (!auth.kind) {
            if (/text\/html/.test(String(req.headers.accept || ""))) send(res, 401, noAccessPage(), "text/html; charset=utf-8");
            else sendJson(res, 401, { error: "invite needed" });
            return;
        }
        if (req.method === "GET" && url.pathname === "/api/me") {
            sendJson(res, 200, { role: auth.kind, local: auth.local, remote: share.remote });
            return;
        }
        if (url.pathname === "/api/share" || url.pathname.indexOf("/api/share/") === 0) {
            if (!auth.local) throw httpError(403, "host only");
            if (req.method === "GET" && url.pathname === "/api/share") {
                sendJson(res, 200, await share.state());
                return;
            }
            if (req.method === "POST" && url.pathname === "/api/share/remember") {
                // XZX-57: host setting "Remember by IP" (saved in rrmap.json as share_remember_ip).
                checkLocalWrite(req);
                let body;
                try { body = JSON.parse((await readBody(req)) || "{}"); } catch (e) { throw new Error("bad json"); }
                if (!body || typeof body.remember_by_ip !== "boolean") throw httpError(400, "remember_by_ip must be true or false");
                const doc = readSettingsDoc();
                doc.share_remember_ip = body.remember_by_ip;
                writeSettingsDoc(doc);
                share.setRememberIp(body.remember_by_ip);
                sendJson(res, 200, { ok: true, remember_by_ip: share.rememberIp });
                return;
            }
            if (req.method === "POST" && (url.pathname === "/api/share/invite" || url.pathname === "/api/share/revoke")) {
                checkLocalWrite(req);
                let body;
                try { body = JSON.parse((await readBody(req)) || "{}"); } catch (e) { throw new Error("bad json"); }
                if (url.pathname === "/api/share/invite") {
                    const inv = share.createInvite(body && body.kind);
                    sendJson(res, 200, { id: inv.id, kind: inv.kind, expires: inv.expires, url: share.linkUrl(await share.publicBase(), inv) });
                    return;
                }
                if (body && body.all === true) share.revokeAll();
                else if (body && body.type === "invite") share.revokeInvite(String(body.id));
                else if (body && body.type === "session") share.revokeSession(String(body.id));
                else throw new Error("bad revoke");
                sendJson(res, 200, { ok: true });
                return;
            }
            sendJson(res, 404, { error: "not found" });
            return;
        }
        if (req.method === "GET" && url.pathname === "/api/status") {
            const status = {
                bridge: bridgeDir(),
                bridge_folder: bridgedir.choose().which,
                art: {
                    bg6: fs.existsSync(path.join(ART_ROOT, "bg6", "10")),
                    bg11: fs.existsSync(path.join(ART_ROOT, "bg11", "10")),
                    game: fs.existsSync(path.join(GAME_ART, "maps.json")),
                    packaged: process.env.RRMAP_NO_GIT_ART === "1",
                    game_build: readArtBuild(),
                },
                host: HOST,
                port: PORT,
                transport: {
                    active: activeTransport(),
                    ipc: IPC,
                    push: "sse",
                    sse_clients: sseClients.size,
                    watch: watcher.status(),
                    hub: hub ? hub.status() : { state: "disabled (ipc files)" },
                    last_world: lastWorldSeen ? Object.assign({}, lastWorldSeen, { ms_ago: Date.now() - lastWorldSeen.at }) : null,
                },
                exporter: exporterStatus(),
                rrworld_log: rrworldLog(),
                server_pid: process.pid,
            };
            if (!auth.local) {
                // Remote viewers get no file paths, log text or process ids.
                status.bridge = "";
                status.server_pid = null;
                status.rrworld_log = { found: false, path: "" };
            }
            sendJson(res, 200, status);
            return;
        }
        if (req.method === "GET" && url.pathname === "/api/stream") {
            if (sseClients.size >= SSE_MAX) { sendJson(res, 503, { error: "too many streams" }); return; }
            res.writeHead(200, {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-store",
                "Connection": "keep-alive",
                "X-Content-Type-Options": "nosniff",
            });
            res.write("retry: 2000\n\n");
            res.write("event: status\ndata: " + JSON.stringify(statusLite()) + "\n\n");
            sseClients.add(res);
            share.attachStream(auth, res);
            req.on("close", function () { sseClients.delete(res); });
            return;
        }
        if (req.method === "GET" && (url.pathname === "/api/world" || url.pathname === "/api/tracks")) {
            const name = url.pathname === "/api/world" ? "world.json" : "world_tracks.json";
            let snap;
            if (name === "world.json" && hubActive() && hubWorld && Date.now() - hubWorldAt < 3000) snap = { data: hubWorld };
            else snap = readSnapshot(name);
            if (snap.missing) {
                sendJson(res, 200, { waiting: true, reason: "missing" });
                return;
            }
            if (snap.torn || snap.error) {
                sendJson(res, 200, { waiting: true, reason: "torn" });
                return;
            }
            if (name === "world.json") {
                const stamp = Number(snap.data.t);
                const age = Math.floor(Date.now() / 1000) - stamp;
                if (Number.isFinite(stamp) && age > STALE_SECONDS) {
                    sendJson(res, 200, { waiting: true, reason: "stale" });
                    return;
                }
            }
            sendJson(res, 200, snap.data);
            return;
        }
        if (req.method === "GET" && url.pathname === "/api/events") {
            const after = Number(url.searchParams.get("after") || 0);
            sendJson(res, 200, { events: readEvents(Number.isFinite(after) ? after : 0) });
            return;
        }
        if (req.method === "GET" && url.pathname === "/api/names") {
            sendJson(res, 200, { names: loadNames(), max: NAME_MAX });
            return;
        }
        if (req.method === "POST" && url.pathname === "/api/names") {
            checkWrite(req, auth);
            const text = await readBody(req);
            let body;
            try { body = JSON.parse(text || "{}"); } catch (e) { throw new Error("bad json"); }
            sendJson(res, 200, { ok: true, names: applyNameEdit(body), max: NAME_MAX });
            return;
        }
        if (req.method === "POST" && url.pathname === "/api/command") {
            checkWrite(req, auth);
            const text = await readBody(req, 20480);   // XZX-36: auto-stop carries its route
            let body;
            try { body = JSON.parse(text || "{}"); } catch (e) { throw new Error("bad json"); }
            const built = buildCommand(body);
            if (!auth.local) console.log("share: command " + built.cmd + " from session " + auth.session.id + " (" + share.peerIp(req) + ")");
            if (hubActive()) {
                let r;
                try {
                    r = await hub.request({ op: "cmd", cmd: built.cmd, args: built.args }, 2500);
                } catch (e) {
                    // Do not silently re-send through the files: the hub may already have queued it.
                    sendJson(res, 503, { error: "the hub did not confirm the command (" + e.message + "); check the events list before sending it again" });
                    return;
                }
                if (!r.ok) throw new Error(r.msg || "hub refused the command");
                sendJson(res, 200, { id: r.cmd_id, ts: r.ts, cmd: r.cmd, via: "hub" });
                return;
            }
            const sent = appendCommand(built);
            sent.via = "files";
            sendJson(res, 200, sent);
            return;
        }
        if (req.method === "GET") {
            const art = gameArtFile(url.pathname) || artFile(url.pathname);
            if (art) {
                send(res, 200, fs.readFileSync(art), TYPES[path.extname(art)] || "application/octet-stream");
                return;
            }
            const file = publicFile(url.pathname);
            if (file) {
                const ext = path.extname(file);
                send(res, 200, fs.readFileSync(file), TYPES[ext] || "application/octet-stream");
                return;
            }
        }
        sendJson(res, 404, { error: "not found" });
    } catch (e) {
        sendJson(res, e.status || 400, { error: e.message || "failed" });
    }
});

server.on("connection", function (sock) {
    sockets.add(sock);
    sock.on("close", function () { socketClosed(sock); });
});
server.on("error", function (e) { console.log("map server error: " + e.message); });
server.listen(PORT, HOST, function () {
    boundPort = server.address() && server.address().port;
    console.log("RailLink map at http://" + (REMOTE ? "127.0.0.1" : HOST) + ":" + PORT + "/");
    if (REMOTE) {
        console.log("REMOTE ACCESS IS ON (listening on " + HOST + ":" + PORT + "). Only people with an invite link get in; shared access ends when this restarts or the game restarts / reloads the world.");
        console.log("A full link can run host commands in your game until it is revoked or the map restarts.");
    }
    console.log("Bridge " + bridgeDir() + (process.env.RRMAP_BRIDGE ? "" : " (XZX-53: %APPDATA%\\RailLink, falls back to %APPDATA%\\RROxBridge while the old RRWorld writes there)"));
    console.log("IPC " + IPC + (IPC === "files" ? " (hub disabled)" : " (hub used when running, files otherwise)") + "; push SSE; watch " + (watcher.watching ? "on" : "off"));
});
