// RailLink.exe entry point (bundled by release/build.sh with esbuild, then packed as a Node single
// executable application). Runs the hub (127.0.0.1:4733) and the map server (127.0.0.1:4732) in one
// process, like map.bat, and keeps kill_map.bat's rule of one instance:
//   RailLink.exe              start, or open the browser on the copy that is already running
//   RailLink.exe --restart    stop the running map server and hub (this exe or the old node ones), then start
//   RailLink.exe --stop       stop them and exit
//   --no-browser             do not open the browser
// Binds 127.0.0.1 only, unless rrmap.json {"remote": true} turns on invite links (XZX-29); the hub never leaves 127.0.0.1.
// Never launches the game. Env overrides: RRMAP_PORT, RRHUB_PORT, RRMAP_BRIDGE.
"use strict";
const path = require("path");
const fs = require("fs");
const http = require("http");
const net = require("net");
const { spawn } = require("child_process");

const VERSION = "__RAILLINK_VERSION__";
let isSea = false;
try { isSea = require("node:sea").isSea(); } catch (e) {}
const APP_DIR = isSea ? path.dirname(process.execPath) : path.resolve(__dirname, "..", "RRMap");
const args = process.argv.slice(isSea ? 1 : 2).map(function (a) { return String(a).toLowerCase(); });
const has = function (f) { return args.indexOf(f) >= 0 || args.indexOf("/" + f.replace(/^--/, "")) >= 0; };

const HOST = "127.0.0.1";
const PORT = Number(process.env.RRMAP_PORT || 4732);
const HUB_PORT = Number(process.env.RRHUB_PORT || 4733);
const BRIDGE = process.env.RRMAP_BRIDGE || path.join(process.env.APPDATA || ".", "RROxBridge");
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
    try {
        const doc = JSON.parse(fs.readFileSync(path.join(BRIDGE, "hub.json"), "utf8").replace(/^\uFEFF/, ""));
        if (doc && doc.port === HUB_PORT && Number.isInteger(doc.pid)) return doc.pid;
    } catch (e) {}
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

function openBrowser(url) {
    if (has("--no-browser") || process.platform !== "win32") return;
    try { spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref(); } catch (e) {}
}

async function main() {
    const url = "http://" + HOST + ":" + PORT + "/";
    say("v" + VERSION + " (" + APP_DIR + ")");
    if (has("--stop")) { await stopRunning(); return; }
    if (has("--restart")) {
        const st = await stopRunning();
        if (!st.mapFree) { say("port " + PORT + " is still busy. Not started."); process.exitCode = 1; return; }
    } else {
        const p = await probeMap();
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
    for (let i = 0; i < 20; i++) {
        await sleep(250);
        if ((await probeMap()).kind === "raillink") { openBrowser(url); return; }
    }
}

main().catch(function (e) { console.error("RailLink: " + (e && e.stack || e)); process.exitCode = 1; });
