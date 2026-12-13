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
const BRIDGE = process.env.RRMAP_BRIDGE || path.join(process.env.APPDATA || ".", "RROxBridge");
const REPO = path.resolve(ROOT, "..");
const bridge = require("./bridge")(BRIDGE);
const { readSnapshot, readEvents, buildCommand, appendCommand } = bridge;
const { HubClient } = require("./hubclient");
const { createShare, invitePage, noAccessPage, httpError } = require("./share");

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

// Game map tiles built by RRMap\extract\tools\make_tiles.py: /game/maps.json and
// /game/<Map>/<maxi|mini|height>/<level>/<tx>_<ty>.webp
function gameArtFile(urlPath) {
    let full = null;
    if (urlPath === "/game/maps.json") full = path.join(GAME_ART, "maps.json");
    const m = urlPath.match(/^\/game\/(AuroraFalls|MesaPlains|PineValley|LakeValley)\/(maxi|mini|height)\/(\d)\/(\d+)_(\d+)\.webp$/);
    if (m) full = path.join(GAME_ART, m[1], m[2], m[3], m[4] + "_" + m[5] + ".webp");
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
    ssePush("world", { seq: d.seq, t: d.t, via: via });
}

const watcher = new bridge.BridgeWatcher({ pollMs: 1000 });
watcher.on("world", function (d) { if (!hubActive()) noteWorld(d, "files"); });
watcher.on("tracks", function (t) { if (!hubActive()) ssePush("tracks", { seq: t.seq, via: "files" }); });
watcher.on("events", function (rows) { if (!hubActive()) ssePush("events", { count: rows.length, via: "files" }); });
watcher.on("warn", function () {});
watcher.start();

const hub = IPC === "files" ? null : new HubClient(BRIDGE, { client: "rrmap" });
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

const server = http.createServer(async function (req, res) {
    try {
        const url = new URL(req.url, "http://127.0.0.1");
        const auth = share.authorize(req);
        // Invite landing page: a GET only shows a button (link previews must not burn the token); the POST redeems.
        if (req.method === "GET" && url.pathname.indexOf("/invite/") === 0) {
            const tok = url.pathname.slice(8);
            const valid = /^[A-Za-z0-9_-]{20,64}$/.test(tok) ? share.peekInvite(tok) : null;
            send(res, valid ? 200 : 403, invitePage(tok, valid), "text/html; charset=utf-8");
            return;
        }
        if (req.method === "POST" && url.pathname === "/invite/redeem") {
            const text = await readBody(req);
            const got = share.redeem(new URLSearchParams(text).get("token") || "", share.peerIp(req));
            if (got && got.secret) {
                res.writeHead(303, { "Location": "/", "Set-Cookie": share.cookieHeader(got.secret), "Cache-Control": "no-store" });
                res.end();
                return;
            }
            send(res, got && got.limited ? 429 : 403, invitePage("", null), "text/html; charset=utf-8");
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
                bridge: BRIDGE,
                art: {
                    bg6: fs.existsSync(path.join(ART_ROOT, "bg6", "10")),
                    bg11: fs.existsSync(path.join(ART_ROOT, "bg11", "10")),
                    game: fs.existsSync(path.join(GAME_ART, "maps.json")),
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

server.listen(PORT, HOST, function () {
    console.log("RailLink map at http://" + (REMOTE ? "127.0.0.1" : HOST) + ":" + PORT + "/");
    if (REMOTE) {
        console.log("REMOTE ACCESS IS ON (listening on " + HOST + ":" + PORT + "). Only people with an invite link get in; links die when this restarts.");
        console.log("A full link can run host commands in your game until it is revoked or the map restarts.");
    }
    console.log("Bridge " + BRIDGE);
    console.log("IPC " + IPC + (IPC === "files" ? " (hub disabled)" : " (hub used when running, files otherwise)") + "; push SSE; watch " + (watcher.watching ? "on" : "off"));
});
