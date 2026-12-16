// RailLink.exe entry point (bundled by release/build.sh with esbuild, then packed as a Node single
// executable application). Runs the hub (127.0.0.1:4733) and the map server (127.0.0.1:4732) in one
// process, like map.bat, and keeps kill_map.bat's rule of one instance:
//   RailLink.exe              start, or open the browser on the copy that is already running
//   RailLink.exe --restart    stop the running map server and hub (this exe or the old node ones), then start
//   RailLink.exe --stop       stop them and exit
//   --no-browser             do not open the browser
//   --rebuild-art            build the game map tiles (art\game) again from the game files, even if they look current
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

function gameDirSetting() {
    try {
        const doc = JSON.parse(fs.readFileSync(path.join(APP_DIR, "rrmap.json"), "utf8").replace(/^\uFEFF/, ""));
        return doc && typeof doc.game_dir === "string" ? doc.game_dir : null;
    } catch (e) { return null; }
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
        const child = spawn(process.execPath, childArgs, { stdio: ["ignore", "inherit", "inherit"], env: env, windowsHide: true });
        child.on("error", function (e) { say("could not start the map image build: " + e.message); });
        child.on("exit", function (code) {
            if (code === 0) say("game map images are ready. The map picks them up within 10 s (or press Ctrl+F5).");
            else say("building the game map images failed (exit " + code + "). The map still works without them; RailLink.exe --rebuild-art tries again.");
        });
        return true;
    } catch (e) {
        say("could not start the map image build: " + e.message);
        return false;
    }
}

function openBrowser(url) {
    if (has("--no-browser") || process.platform !== "win32") return;
    try { spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref(); } catch (e) {}
}

async function main() {
    const url = "http://" + HOST + ":" + PORT + "/";
    if (has("--build-art-child")) { buildArtChild(); return; }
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
    say("close this window to stop the map and the hub. This program never starts the game.");
    try { ensureGameArt(has("--rebuild-art")); } catch (e) { say("game map images not checked: " + e.message); }
    for (let i = 0; i < 20; i++) {
        await sleep(250);
        if ((await probeMap()).kind === "raillink") { openBrowser(url); return; }
    }
}

main().catch(function (e) { console.error("RailLink: " + (e && e.stack || e)); process.exitCode = 1; });
