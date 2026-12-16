// RailLink.exe entry point (bundled by release/build.sh with esbuild, then packed as a Node single
// executable application). Runs the hub (127.0.0.1:4733) and the map server (127.0.0.1:4732) in one
// process, like map.bat, and keeps kill_map.bat's rule of one instance:
//   RailLink.exe              start in the background and open the RailLink control window (XZX-54), or open the
//                             control window of the copy that is already running
//   RailLink.exe --restart    stop the running map server and hub (this exe or the old node ones), then start
//   RailLink.exe --stop       stop them and exit
//   --console                run in this console window (as before XZX-54) and still open the control window
//   --no-gui                 console only, no control window (rrmap.json {"gui": false} does the same); opens the map
//   --no-browser             do not open the browser (map or control window)
//   --rebuild-art            build the game map tiles (art\game) again from the game files, even if they look current
// XZX-54: the control window is a local page (release/control.js, RRMap/control/) on 127.0.0.1:4734 only (token in
// %LOCALAPPDATA%\RailLink\control.json or the portable folder), opened as an Edge app window (msedge --app=), else the
// default browser. Closing that window (or its Quit button) stops RailLink like --stop; a reload does not.
// XZX-52: on start, art\game next to the exe is built from the user's own game files (release/mapart.js) when
// maps.json is missing or its pak_stamp no longer matches the game's pak files. That runs in a second copy of this exe
// (--build-art-child) so the map stays usable meanwhile. Only reads the game's pak files.
// Binds 127.0.0.1 only, unless rrmap.json {"remote": true} turns on invite links (XZX-29); the hub never leaves 127.0.0.1.
// Never launches the game. Env overrides: RRMAP_PORT, RRHUB_PORT, RRMAP_BRIDGE.
"use strict";
const path = require("path");
const fs = require("fs");
const http = require("http");
const net = require("net");
const { spawn } = require("child_process");
const mapart = require("./mapart.js");

const VERSION = "__RAILLINK_VERSION__";
let isSea = false;
try { isSea = require("node:sea").isSea(); } catch (e) {}
const APP_DIR = isSea ? path.dirname(process.execPath) : path.resolve(__dirname, "..", "RRMap");
const args = process.argv.slice(isSea ? 1 : 2).map(function (a) { return String(a).toLowerCase(); });
const has = function (f) { return args.indexOf(f) >= 0 || args.indexOf("/" + f.replace(/^--/, "")) >= 0; };

const HOST = "127.0.0.1";
const PORT = Number(process.env.RRMAP_PORT || 4732);
const HUB_PORT = Number(process.env.RRHUB_PORT || 4733);
// XZX-53: hub.json is looked for in %APPDATA%\RailLink and the old %APPDATA%\RROxBridge (or RRMAP_BRIDGE only).
const bridgedir = require("../RRMap/bridgedir.js");
const PORTABLE = fs.existsSync(path.join(APP_DIR, "portable.txt"));
const USER_DIR = PORTABLE ? APP_DIR : path.join(process.env.LOCALAPPDATA || APP_DIR, "RailLink");

const CONTROL_PORT = Number(process.env.RAILLINK_CONTROL_PORT || 4734);
const CONTROL_FILE = path.join(USER_DIR, "control.json");
const CONTROL_PAGES = path.join(APP_DIR, "control");
const LOGS_DIR = process.env.RRHUB_LOGS || path.join(USER_DIR, "logs");
const BACKGROUND = process.env.RAILLINK_BACKGROUND === "1";
const control = require("./control.js");
let logBuffer = null;
let controlServer = null;
let artChild = null;

function say(msg) { console.log("RailLink: " + msg); }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

// {kind: "raillink", status} | {kind: "other"} | {kind: "free"}
function probeMap() {
    return new Promise(function (resolve) {
        const req = http.get({ host: HOST, port: PORT, path: "/api/status", timeout: 2000 }, function (res) {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", function (c) { if (body.length < 65536) body += c; });
            res.on("end", function () {
                try {
                    const doc = JSON.parse(body);
                    if (doc && Number.isInteger(doc.server_pid) && doc.port === PORT) return resolve({ kind: "raillink", status: doc });
                } catch (e) {}
                resolve({ kind: "other" });
            });
        });
        req.on("timeout", function () { req.destroy(); resolve({ kind: "other" }); });
        req.on("error", function (e) { resolve({ kind: e.code === "ECONNREFUSED" ? "free" : "other" }); });
    });
}

function portFree(port) {
    return new Promise(function (resolve) {
        const s = net.connect({ host: HOST, port: port });
        s.setTimeout(1500);
        s.on("connect", function () { s.destroy(); resolve(false); });
        s.on("timeout", function () { s.destroy(); resolve(false); });
        s.on("error", function (e) { resolve(e.code === "ECONNREFUSED"); });
    });
}

function alive(pid) {
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

function killPid(pid, label) {
    if (!pid || pid === process.pid || !alive(pid)) return;
    try { process.kill(pid); say("stopped " + label + " pid " + pid); }
    catch (e) { say("could not stop " + label + " pid " + pid + ": " + e.message); }
}

function hubFilePid() {
    const dirs = process.env.RRMAP_BRIDGE ? [process.env.RRMAP_BRIDGE] : [bridgedir.newDir(), bridgedir.oldDir()];
    for (const d of dirs) {
        try {
            const doc = JSON.parse(fs.readFileSync(path.join(d, "hub.json"), "utf8").replace(/^\uFEFF/, ""));
            if (doc && doc.port === HUB_PORT && Number.isInteger(doc.pid) && alive(doc.pid)) return doc.pid;
        } catch (e) {}
    }
    return 0;
}

// Stops the RailLink map server (pid from its own /api/status) and the hub (pid from hub.json, only while
// something answers on the hub port). Never kills anything else.
async function stopRunning() {
    const p = await probeMap();
    let any = false;
    if (p.kind === "raillink") { killPid(p.status.server_pid, "map server"); any = true; }
    else if (p.kind === "other") say("port " + PORT + " is used by another program. Leaving it alone.");
    if (!(await portFree(HUB_PORT))) {
        const hp = hubFilePid();
        if (hp) { killPid(hp, "hub"); any = true; }
        else say("port " + HUB_PORT + " is in use but hub.json does not name a RailLink hub. Leaving it alone.");
    }
    for (let i = 0; i < 25; i++) {
        if ((await portFree(PORT)) && (await portFree(HUB_PORT))) break;
        await sleep(200);
    }
    if (!any) say("no RailLink map server or hub was running.");
    return { mapFree: await portFree(PORT), hubFree: await portFree(HUB_PORT) };
}

const ART_GAME = path.join(APP_DIR, "art", "game");

const SETTINGS_FILE = path.join(APP_DIR, "rrmap.json");
function readSettingsFile() {
    try {
        const doc = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8").replace(/^\uFEFF/, ""));
        return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : {};
    } catch (e) { return {}; }
}
function gameDirSetting() {
    const doc = readSettingsFile();
    return typeof doc.game_dir === "string" && doc.game_dir ? doc.game_dir : null;
}

// The internal tile-build mode: RAILLINK_ART_GAME / RAILLINK_ART_OUT from the parent (env, because args are lower-cased).
// Stops (and cleans up) if the RailLink that started it goes away, e.g. RailLink.exe --stop / --restart.
function buildArtChild() {
    const parent = Number(process.env.RAILLINK_ART_PARENT || 0);
    let n = 0;
    try {
        mapart.build({
            game: process.env.RAILLINK_ART_GAME, out: process.env.RAILLINK_ART_OUT || ART_GAME,
            log: function (m) { say("map images: " + m); },
            shouldStop: function () { return parent && (++n % 8 === 0) && !alive(parent); },
        });
    } catch (e) { process.exitCode = 1; }
}

// Starts a background build when art\game is missing or stale (or force). Returns true when one was started.
function ensureGameArt(force) {
    const game = mapart.findGame(gameDirSetting());
    const st = mapart.artStatus(ART_GAME, game);
    if (!force && st.ok) { say("game map images: " + st.reason + " (" + ART_GAME + ")"); return false; }
    if (!game) {
        say("game map images are " + (st.reason === "missing" ? "missing" : "not current") + " and Railroads Online was not found in your Steam libraries. Set \"game_dir\" in rrmap.json (the Railroads Online folder) and run RailLink.exe --rebuild-art. Tracks still draw.");
        return false;
    }
    const cur = mapart.readBuildStatus(ART_GAME);
    if (cur && cur.state === "building" && cur.pid && cur.pid !== process.pid && alive(cur.pid)) {
        say("game map images are already being built (pid " + cur.pid + ").");
        return false;
    }
    say("building the game map images from your game files (" + (force ? "--rebuild-art" : st.reason) + "), in the background: about 2 minutes, about 130 MB. The map works meanwhile and shows them when they are done.");
    const childArgs = isSea ? ["--build-art-child"] : [__filename, "--build-art-child"];
    const env = Object.assign({}, process.env, { RAILLINK_ART_GAME: game, RAILLINK_ART_OUT: ART_GAME, RAILLINK_ART_PARENT: String(process.pid) });
    try {
        // Piped (not inherited) so its lines reach the control window's log and logs\raillink.log in background mode.
        const child = spawn(process.execPath, childArgs, { stdio: ["ignore", "pipe", "pipe"], env: env, windowsHide: true });
        artChild = child;
        const relay = function (stream) {
            let rest = "";
            stream.setEncoding("utf8");
            stream.on("data", function (c) {
                rest += c;
                const parts = rest.split(/\r?\n/);
                rest = parts.pop();
                parts.forEach(function (l) { if (l) console.log(l); });
            });
        };
        relay(child.stdout);
        relay(child.stderr);
        child.on("error", function (e) { say("could not start the map image build: " + e.message); });
        child.on("exit", function (code) {
            artChild = null;
            if (code === 0) say("game map images are ready. The map picks them up within 10 s (or press Ctrl+F5).");
            else say("building the game map images failed (exit " + code + "). The map still works without them; RailLink.exe --rebuild-art tries again.");
        });
        return true;
    } catch (e) {
        say("could not start the map image build: " + e.message);
        return false;
    }
}

function openUrl(url) {
    if (process.platform !== "win32") return false;
    try { spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref(); return true; } catch (e) { return false; }
}
function openBrowser(url) {
    if (has("--no-browser")) return;
    openUrl(url);
}

function findEdge() {
    const roots = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
    for (const r of roots) {
        const f = path.join(r, "Microsoft", "Edge", "Application", "msedge.exe");
        if (fs.existsSync(f)) return f;
    }
    return null;
}

// The control window: an Edge app window (no tabs or address bar) with its own small profile, so it opens as its own
// window even when Edge is already running; otherwise the default browser.
function openControlWindow(url) {
    if (has("--no-browser") || process.env.RAILLINK_NO_WINDOW === "1" || process.platform !== "win32") return;
    const edge = findEdge();
    if (edge) {
        try {
            const profile = path.join(process.env.LOCALAPPDATA || USER_DIR, "RailLink", "control-window");
            const child = spawn(edge, ["--app=" + url, "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--window-size=880,920"], { detached: true, stdio: "ignore" });
            child.on("error", function () { openUrl(url); });
            child.unref();
            return;
        } catch (e) {}
    }
    openUrl(url);
}

function openFolder(dir) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
    if (process.platform !== "win32") return { ok: false, msg: dir };
    try { spawn("explorer.exe", [dir], { detached: true, stdio: "ignore" }).unref(); return { ok: true, msg: "opened " + dir }; }
    catch (e) { return { ok: false, msg: e.message }; }
}

// Raw args to pass on to a copy of this exe (process.argv, not lower-cased, without the exe/script paths).
function passArgs(extra, drop) {
    const raw = process.argv.slice(isSea ? 1 : 2).filter(function (a) {
        if (path.resolve(String(a)) === process.execPath) return false;
        return (drop || []).indexOf(String(a).toLowerCase()) < 0;
    });
    const out = raw.concat(extra || []);
    return isSea ? out : [__filename].concat(out);
}

// Every console line also goes to the control window's live log and to logs\raillink.log.
function captureConsole() {
    try { fs.mkdirSync(LOGS_DIR, { recursive: true }); } catch (e) {}
    logBuffer = control.createLogBuffer(2000, path.join(LOGS_DIR, "raillink.log"));
    const util = require("util");
    ["log", "info", "warn", "error"].forEach(function (k) {
        const orig = console[k].bind(console);
        console[k] = function () {
            const text = util.format.apply(null, arguments);
            logBuffer.push(text);
            if (!BACKGROUND) orig(text);
        };
    });
}

function readControlFile() {
    try {
        const doc = JSON.parse(fs.readFileSync(CONTROL_FILE, "utf8"));
        if (doc && doc.token && doc.port && doc.pid && alive(doc.pid)) return doc;
    } catch (e) {}
    return null;
}

let quitting = false;
let stoppedSaid = false;
// Quit: the same end as --stop (the map server, the hub and the bridge all stop because they live in this process),
// but it says so: open control windows show "RailLink is off", map tabs see the server go away (offline.js), and the
// console prints "RailLink stopped".
function quit(reason) {
    if (quitting) return;
    quitting = true;
    say("stopping: " + reason);
    if (controlServer) controlServer.announceOff(reason);
    try { if (artChild) artChild.kill(); } catch (e) {}
    try { const d = JSON.parse(fs.readFileSync(CONTROL_FILE, "utf8")); if (d.pid === process.pid) fs.unlinkSync(CONTROL_FILE); } catch (e) {}
    setTimeout(function () {
        stoppedSaid = true;
        console.log("RailLink stopped. The map server, the hub and the bridge are off (the game keeps running). Start RailLink.exe to turn it back on.");
        setTimeout(function () { process.exit(0); }, BACKGROUND ? 100 : 1500);
    }, 300);
}

// Restart from the control window: a new background copy with the same token stops this one and starts again; the
// open control window reconnects to it (no new window).
function restartFromControl(token) {
    say("restarting (a new RailLink stops this one and starts the map server and the hub again)");
    const env = Object.assign({}, process.env, { RAILLINK_BACKGROUND: "1", RAILLINK_CONTROL_TOKEN: token, RAILLINK_NO_WINDOW: "1" });
    try {
        spawn(process.execPath, passArgs(["--restart", "--no-browser"], ["--restart", "--stop", "--rebuild-art", "--console"]), { detached: true, stdio: "ignore", windowsHide: true, env: env }).unref();
    } catch (e) { say("restart failed: " + e.message); }
}

function localJson(method, p, body) {
    return new Promise(function (resolve) {
        const data = body ? JSON.stringify(body) : null;
        const headers = data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {};
        const req = http.request({ host: HOST, port: PORT, path: p, method: method, headers: headers, timeout: 3000, agent: false }, function (res) {
            let b = "";
            res.setEncoding("utf8");
            res.on("data", function (c) { if (b.length < 1 << 20) b += c; });
            res.on("end", function () { let j = null; try { j = JSON.parse(b); } catch (e) {} resolve({ status: res.statusCode, json: j }); });
            res.on("error", function () { resolve({ status: 0, json: null }); });
        });
        req.on("timeout", function () { req.destroy(); });
        req.on("error", function () { resolve({ status: 0, json: null }); });
        if (data) req.write(data);
        req.end();
    });
}

function lanUrls() {
    const out = [];
    const ifs = require("os").networkInterfaces();
    Object.keys(ifs).forEach(function (n) { (ifs[n] || []).forEach(function (a) { if (a.family === "IPv4" && !a.internal) out.push(a.address + ":" + PORT); }); });
    return out.slice(0, 4);
}

let artCache = { at: 0, v: null };
function artInfo() {
    const build = mapart.readBuildStatus(ART_GAME);
    if (build && build.state === "building" && build.pid && alive(build.pid)) {
        const pct = build.total ? Math.floor(100 * build.done / build.total) : 0;
        return { state: "building", text: "building from your game files: " + pct + "%" + (build.map ? " (" + build.map + ")" : ""), build: build };
    }
    if (Date.now() - artCache.at > 15000) {
        const game = mapart.findGame(gameDirSetting());
        const st = mapart.artStatus(ART_GAME, game);
        let v;
        if (st.ok) v = { state: "ready", text: "ready (" + st.reason + ")" };
        else if (!game) v = { state: "no game", text: st.reason + "; Railroads Online not found: set the game folder below, then Rebuild map images" };
        else v = { state: build && build.state === "failed" ? "failed" : "missing", text: (build && build.state === "failed" ? "last build failed: " + build.error + "; " : "") + st.reason + ": press Rebuild map images" };
        v.game_dir = game;
        artCache = { at: Date.now(), v: v };
    }
    return Object.assign({ build: build }, artCache.v);
}

async function controlStatus(mode, started) {
    const [st, ss] = await Promise.all([localJson("GET", "/api/status"), localJson("GET", "/api/share/settings")]);
    const s = st.json || null;
    const choice = bridgedir.choose();
    return {
        version: VERSION, pid: process.pid, mode: mode, started: started,
        map: { up: !!(s && s.server_pid), url: "http://" + HOST + ":" + PORT + "/", port: PORT, bound: ss.json ? ss.json.bound : null,
            remote: !!(ss.json && ss.json.remote), lan: ss.json && ss.json.remote ? lanUrls() : [] },
        hub: s && s.transport ? s.transport.hub : null,
        transport: s && s.transport ? s.transport.active : null,
        exporter: s ? s.exporter : null,
        bridge: { dir: choice.dir, which: choice.which },
        art: artInfo(),
        dirs: { logs: LOGS_DIR, app: APP_DIR, bridge: choice.dir },
        log_file: logBuffer ? logBuffer.file : null,
    };
}

function controlSettings() {
    const doc = readSettingsFile();
    return { remote: doc.remote === true, open_map: doc.open_map !== false, gui: doc.gui !== false, game_dir: typeof doc.game_dir === "string" ? doc.game_dir : "",
        found_game: mapart.findGame(null), file: SETTINGS_FILE };
}

// Saves remote (through the map server, which rebinds 4732 live), open_map and game_dir (rrmap.json, other keys kept).
async function saveControlSettings(body) {
    const msgs = [];
    let warn = false;
    if (typeof body.remote === "boolean") {
        const r = await localJson("POST", "/api/share/settings", { remote: body.remote });
        if (r.status !== 200) throw new Error("sharing not changed: " + (r.json && r.json.error || "map server not answering"));
        msgs.push("sharing " + (body.remote ? "on" : "off"));
    }
    const doc = readSettingsFile();
    let changed = false;
    if (typeof body.open_map === "boolean" && (doc.open_map !== false) !== body.open_map) {
        if (body.open_map) delete doc.open_map; else doc.open_map = false;
        changed = true;
    }
    if (typeof body.game_dir === "string") {
        const g = body.game_dir.trim().replace(/^"|"$/g, "");
        if (g.length > 400 || /[\u0000-\u001f]/.test(g)) throw new Error("bad game folder");
        if (g !== (typeof doc.game_dir === "string" ? doc.game_dir : "")) {
            if (g) {
                const found = mapart.findGame(g);
                if (!found || path.resolve(found) !== path.resolve(g)) { warn = true; msgs.push("game folder saved, but no Railroads Online pak files were found there"); }
                else msgs.push("game folder saved; press Rebuild map images to use it");
                doc.game_dir = g;
            } else {
                delete doc.game_dir;
                msgs.push("game folder cleared (found through Steam)");
            }
            changed = true;
            artCache.at = 0;
        }
    }
    if (changed) {
        const fresh = readSettingsFile();   // the map server may have just written remote
        ["open_map", "game_dir"].forEach(function (k) { if (k in doc) fresh[k] = doc[k]; else delete fresh[k]; });
        const tmp = SETTINGS_FILE + ".tmp";
        fs.writeFileSync(tmp, JSON.stringify(fresh, null, 2) + "\n", { encoding: "utf8" });
        fs.renameSync(tmp, SETTINGS_FILE);
    }
    return { ok: true, warn: warn, msg: msgs.length ? msgs.join("; ") : "nothing changed" };
}

async function startControl(mode) {
    const token = /^[A-Za-z0-9_-]{20,64}$/.test(process.env.RAILLINK_CONTROL_TOKEN || "") ? process.env.RAILLINK_CONTROL_TOKEN : control.newToken();
    delete process.env.RAILLINK_CONTROL_TOKEN;
    const started = new Date().toISOString();
    const grace = Number(process.env.RAILLINK_CLOSE_GRACE_MS || 5000);
    controlServer = control.createControl({
        port: CONTROL_PORT, token: token, pageDir: CONTROL_PAGES, themeFile: path.join(APP_DIR, "public", "theme.js"), logs: logBuffer, graceMs: grace,
        log: say,
        actions: {
            status: function () { return controlStatus(mode, started); },
            getSettings: controlSettings,
            saveSettings: saveControlSettings,
            invite: async function (kind) {
                const r = await localJson("POST", "/api/share/invite", { kind: kind });
                if (r.status !== 200 || !r.json || !r.json.url) throw new Error((r.json && r.json.error) || "the map server did not make a link");
                return r.json;
            },
            openMap: async function () { return { ok: openUrl("http://" + HOST + ":" + PORT + "/"), msg: "map opened in your browser" }; },
            openFolder: async function (which) { return openFolder(which === "bridge" ? bridgedir.current() : which === "logs" ? LOGS_DIR : APP_DIR); },
            rebuildArt: async function () {
                const ok = ensureGameArt(true);
                artCache.at = 0;
                return { ok: ok, msg: ok ? "rebuilding the map images in the background (about 2 minutes); see the log" : "not started: see the log" };
            },
            restart: function () { restartFromControl(token); },
            quit: quit,
        },
    });
    try {
        await controlServer.listen();
    } catch (e) {
        say("control window not available (port " + CONTROL_PORT + ": " + e.message + "). The map still works.");
        controlServer = null;
        return null;
    }
    try {
        fs.mkdirSync(USER_DIR, { recursive: true });
        fs.writeFileSync(CONTROL_FILE, JSON.stringify({ port: CONTROL_PORT, token: token, pid: process.pid, version: VERSION }) + "\n", "utf8");
    } catch (e) { say("control.json not written: " + e.message); }
    say("control window at http://127.0.0.1:" + CONTROL_PORT + "/ (this PC only; token in " + CONTROL_FILE + ")");
    return controlServer.url();
}

async function main() {
    const url = "http://" + HOST + ":" + PORT + "/";
    if (has("--build-art-child")) { buildArtChild(); return; }
    const gui = !has("--no-gui") && readSettingsFile().gui !== false;
    const startMode = !has("--stop") && !has("--rebuild-art");
    // GUI mode on Windows: run in a hidden background copy (no console window) and leave this console.
    if (gui && startMode && !has("--console") && !BACKGROUND && isSea && process.platform === "win32") {
        const p0 = await probeMap();
        if (p0.kind === "raillink" && !has("--restart")) {
            const c = readControlFile();
            if (c) { say("already running. Opening the RailLink window."); openControlWindow("http://127.0.0.1:" + c.port + "/?t=" + c.token); }
            else { say("already running (an older RailLink without the window). Opening " + url); openBrowser(url); }
            await sleep(1500);
            return;
        }
        if (p0.kind === "other" && !has("--restart")) { say("port " + PORT + " is used by another program. Not started."); process.exitCode = 1; await sleep(5000); return; }
        say("v" + VERSION + ": starting in the background. The RailLink window opens in a moment; closing it (or Quit) stops RailLink.");
        say("Use RailLink.exe --console to run in this console instead.");
        spawn(process.execPath, passArgs([]), { detached: true, stdio: "ignore", windowsHide: true, env: Object.assign({}, process.env, { RAILLINK_BACKGROUND: "1" }) }).unref();
        for (let i = 0; i < 40; i++) {
            await sleep(250);
            if (readControlFile() && (await probeMap()).kind === "raillink") { await sleep(1000); return; }
        }
        say("RailLink did not start within 10 s. See " + path.join(LOGS_DIR, "raillink.log") + " or run RailLink.exe --console.");
        await sleep(8000);
        return;
    }
    if (startMode) {
        captureConsole();
        process.on("SIGINT", function () { quit("Ctrl+C"); });
        // Any other clean exit (e.g. the hub's own Ctrl+C handler) still says it.
        process.on("exit", function () { if (!stoppedSaid && !has("--stop")) { stoppedSaid = true; console.log("RailLink stopped."); } });
    }
    say("v" + VERSION + " (" + APP_DIR + ")");
    if (has("--stop")) { await stopRunning(); return; }
    if (has("--restart")) {
        const st = await stopRunning();
        if (!st.mapFree) { say("port " + PORT + " is still busy. Not started."); process.exitCode = 1; return; }
    } else {
        const p = await probeMap();
        if (p.kind === "raillink" && has("--rebuild-art")) {
            // The running map serves the new tiles as soon as this build swaps them in.
            say("already running (map server pid " + p.status.server_pid + "). Rebuilding the game map images here; keep this window open.");
            try {
                mapart.build({ game: mapart.findGame(gameDirSetting()), out: ART_GAME, log: function (m) { say("map images: " + m); } });
            } catch (e) { process.exitCode = 1; }
            await sleep(3000);
            return;
        }
        if (p.kind === "raillink" && gui) {
            const c = readControlFile();
            if (c) { say("already running (map server pid " + p.status.server_pid + "). Opening the RailLink window."); openControlWindow("http://127.0.0.1:" + c.port + "/?t=" + c.token); await sleep(1500); return; }
        }
        if (p.kind === "raillink") {
            say("already running (map server pid " + p.status.server_pid + "). Opening " + url);
            say("Use the \"Stop RailLink map\" shortcut or RailLink.exe --restart to restart it.");
            openBrowser(url);
            await sleep(1500);
            return;
        }
        if (p.kind === "other") { say("port " + PORT + " is used by another program. Not started."); process.exitCode = 1; await sleep(4000); return; }
    }
    process.env.RRMAP_ROOT = APP_DIR;
    process.env.RRMAP_DATA = process.env.RRMAP_DATA || path.join(USER_DIR, "data");
    process.env.RRHUB_LOGS = process.env.RRHUB_LOGS || path.join(USER_DIR, "logs");
    process.env.RRHUB_QUIET = process.env.RRHUB_QUIET || "1";
    process.env.RRMAP_NO_GIT_ART = "1";
    if (await portFree(HUB_PORT)) {
        require("../RRMap/hub.js");
    } else {
        say("a hub is already on port " + HUB_PORT + "; the map will use it (or the files).");
    }
    require("../RRMap/server.js");
    const controlUrl = await startControl(BACKGROUND ? "background" : "console");
    if (gui && controlUrl) say("close the RailLink window (or press Quit in it) to stop the map, the hub and the bridge. This program never starts the game.");
    else say("close this window to stop the map and the hub. This program never starts the game.");
    try { ensureGameArt(has("--rebuild-art")); } catch (e) { say("game map images not checked: " + e.message); }
    for (let i = 0; i < 20; i++) {
        await sleep(250);
        if ((await probeMap()).kind === "raillink") {
            if (gui && controlUrl) {
                openControlWindow(controlUrl);
                if (readSettingsFile().open_map !== false) openBrowser(url);
            } else openBrowser(url);
            return;
        }
    }
}

main().catch(function (e) { console.error("RailLink: " + (e && e.stack || e)); process.exitCode = 1; });
