// Local map for RailLink. Reads the bridge files and appends inbox lines.
// Binds 127.0.0.1 only. Does not launch the game.

const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const HOST = "127.0.0.1";
const PORT = Number(process.env.RRMAP_PORT || 4732);
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const ART_ROOT = path.join(ROOT, "art");
const BRIDGE = process.env.RRMAP_BRIDGE || path.join(process.env.APPDATA || ".", "RROxBridge");
const REPO = path.resolve(ROOT, "..");

const STALE_SECONDS = 8;
const CONTROLS = new Set(["regulator", "brake", "reverser", "whistle", "handvalve"]);
const TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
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

function readSnapshot(name) {
    const full = path.join(BRIDGE, name);
    let buf;
    try {
        buf = fs.readFileSync(full);
    } catch (e) {
        if (e.code === "ENOENT") return { missing: true };
        return { error: e.message };
    }
    let data;
    try {
        data = JSON.parse(buf.toString("utf8"));
    } catch (e) {
        return { torn: true };
    }
    const actual = String(buf.length).padStart(10, "0");
    if (!data || data.complete !== true || String(data.bytes) !== actual) return { torn: true };
    return { data: data };
}

function sleep(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withInboxLock(fn) {
    fs.mkdirSync(BRIDGE, { recursive: true });
    const lock = path.join(BRIDGE, "inbox.lock");
    const deadline = Date.now() + 2000;
    let fd = null;
    while (Date.now() < deadline) {
        try {
            fd = fs.openSync(lock, "wx");
            fs.writeSync(fd, String(process.pid));
            break;
        } catch (e) {
            try {
                const st = fs.statSync(lock);
                if (Date.now() - st.mtimeMs > 5000) fs.unlinkSync(lock);
            } catch (err) {}
            sleep(40);
        }
    }
    if (fd === null) throw new Error("inbox is busy");
    try {
        return fn();
    } finally {
        fs.closeSync(fd);
        try { fs.unlinkSync(lock); } catch (e) {}
    }
}

function nextId() {
    let last = 0;
    try {
        const seq = JSON.parse(fs.readFileSync(path.join(BRIDGE, "ipc_seq.json"), "utf8"));
        ["last_seen_id", "last_done_id"].forEach(function (name) {
            const n = Number(seq[name]);
            if (Number.isFinite(n) && n > last) last = n;
        });
    } catch (e) {}
    try {
        const text = fs.readFileSync(path.join(BRIDGE, "inbox.jsonl"), "utf8");
        text.split(/\n/).forEach(function (line) {
            const m = line.match(/"id"\s*:\s*(\d+)/);
            if (m) last = Math.max(last, Number(m[1]));
        });
    } catch (e) {}
    return last + 1;
}

function hexId(value) {
    const id = String(value == null ? "" : value).replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
    if (!id) throw new Error("bad id");
    return id;
}

function buildCommand(body) {
    const cmd = body && body.cmd;
    const args = body && body.args || {};
    if (cmd === "switch") {
        const state = Number(args.state);
        if (!Number.isInteger(state) || state < 0 || state > 6) throw new Error("bad switch state");
        return { cmd: "switch", args: { id: hexId(args.id), state: state } };
    }
    if (cmd === "engine_control") {
        const control = String(args.control || "");
        const value = Number(args.value);
        if (!CONTROLS.has(control) || !Number.isFinite(value)) throw new Error("bad engine control");
        return { cmd: "engine_control", args: { id: hexId(args.id), control: control, value: value } };
    }
    if (cmd === "rename_frame") {
        // In-game rename (host only; RRWorld checks is_host). Same text rules as map-side names.
        const out = { id: hexId(args.id) };
        ["name", "number"].forEach(function (k) {
            if (args[k] === undefined || args[k] === null) return;
            if (typeof args[k] !== "string" && typeof args[k] !== "number") throw new Error("bad " + k);
            const v = stripControls(args[k]).trim();
            if (Array.from(v).length > NAME_MAX) throw new Error(k + " too long (max " + NAME_MAX + ")");
            out[k] = v;
        });
        if (out.name === undefined && out.number === undefined) throw new Error("nothing to rename");
        return { cmd: "rename_frame", args: out };
    }
    if (cmd === "teleport") {
        const x = Number(args.x);
        const y = Number(args.y);
        const z = Number(args.z);
        if (![x, y, z].every(Number.isFinite)) throw new Error("bad teleport");
        return { cmd: "teleport", args: { x: x, y: y, z: z } };
    }
    throw new Error("command not available");
}

function appendCommand(built) {
    return withInboxLock(function () {
        const id = nextId();
        const ts = Math.floor(Date.now() / 1000);
        const line = JSON.stringify({ v: 1, id: id, ts: ts, cmd: built.cmd, args: built.args });
        if (Buffer.byteLength(line) > 4096) throw new Error("line too long");
        fs.appendFileSync(path.join(BRIDGE, "inbox.jsonl"), line + "\n");
        return { id: id, ts: ts, cmd: built.cmd, line: line };
    });
}

function readEvents(after) {
    let text = "";
    try {
        text = fs.readFileSync(path.join(BRIDGE, "events.jsonl"), "utf8");
    } catch (e) {
        return [];
    }
    const out = [];
    text.split(/\n/).forEach(function (line) {
        if (!line) return;
        try {
            const row = JSON.parse(line);
            if (Number(row.seq) > after) out.push(row);
        } catch (e) {}
    });
    return out.slice(-50);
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

function readBody(req) {
    return new Promise(function (resolve, reject) {
        const chunks = [];
        let size = 0;
        req.on("data", function (chunk) {
            size += chunk.length;
            if (size > 8192) {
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

const server = http.createServer(async function (req, res) {
    try {
        const url = new URL(req.url, "http://127.0.0.1");
        if (req.method === "GET" && url.pathname === "/api/status") {
            sendJson(res, 200, {
                bridge: BRIDGE,
                art: {
                    bg6: fs.existsSync(path.join(ART_ROOT, "bg6", "10")),
                    bg11: fs.existsSync(path.join(ART_ROOT, "bg11", "10")),
                    game: fs.existsSync(path.join(GAME_ART, "maps.json")),
                },
                host: HOST,
                port: PORT,
            });
            return;
        }
        if (req.method === "GET" && (url.pathname === "/api/world" || url.pathname === "/api/tracks")) {
            const name = url.pathname === "/api/world" ? "world.json" : "world_tracks.json";
            const snap = readSnapshot(name);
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
            checkLocalWrite(req);
            const text = await readBody(req);
            let body;
            try { body = JSON.parse(text || "{}"); } catch (e) { throw new Error("bad json"); }
            sendJson(res, 200, { ok: true, names: applyNameEdit(body), max: NAME_MAX });
            return;
        }
        if (req.method === "POST" && url.pathname === "/api/command") {
            checkLocalWrite(req);
            const text = await readBody(req);
            let body;
            try { body = JSON.parse(text || "{}"); } catch (e) { throw new Error("bad json"); }
            const built = buildCommand(body);
            const sent = appendCommand(built);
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
        sendJson(res, 400, { error: e.message || "failed" });
    }
});

server.listen(PORT, HOST, function () {
    console.log("RailLink map at http://" + HOST + ":" + PORT + "/");
    console.log("Bridge " + BRIDGE);
});
