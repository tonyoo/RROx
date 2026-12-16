// XZX-53: bridge folder %APPDATA%\RailLink with fallback to %APPDATA%\RROxBridge while the old RRWorld writes there.
// Temp APPDATA only; never touches the live bridge folders or inbox.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const http = require("http");

const bridgedir = require("../bridgedir.js");
const makeBridge = require("../bridge.js");

function tmpAppData() {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "xzx53-"));
    return d;
}
function world(dir, seq, ageMs) {
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, "world.json");
    const body = sealed({ seq: seq });
    fs.writeFileSync(f, body);
    if (ageMs) { const t = (Date.now() - ageMs) / 1000; fs.utimesSync(f, t, t); }
}
function withEnv(appdata, fn) {
    const oldApp = process.env.APPDATA, oldB = process.env.RRMAP_BRIDGE;
    process.env.APPDATA = appdata;
    delete process.env.RRMAP_BRIDGE;
    try { return fn(); } finally {
        if (oldApp === undefined) delete process.env.APPDATA; else process.env.APPDATA = oldApp;
        if (oldB === undefined) delete process.env.RRMAP_BRIDGE; else process.env.RRMAP_BRIDGE = oldB;
    }
}

test("pick: freshest world.json wins, missing new falls back to old, nothing -> new", () => {
    assert.strictEqual(bridgedir.pick("N", "O", null, null).dir, "N");
    assert.strictEqual(bridgedir.pick("N", "O", null, 5).dir, "O");
    assert.strictEqual(bridgedir.pick("N", "O", 5, null).dir, "N");
    assert.strictEqual(bridgedir.pick("N", "O", 5, 6).dir, "O");
    assert.strictEqual(bridgedir.pick("N", "O", 7, 6).dir, "N");
    assert.strictEqual(bridgedir.pick("N", "O", 6, 6).dir, "N");
});

test("choose: old RRWorld running (only old folder fresh) -> old; after restart new folder fresh -> new", () => {
    const app = tmpAppData();
    withEnv(app, () => {
        const N = path.join(app, "RailLink"), O = path.join(app, "RROxBridge");
        assert.strictEqual(bridgedir.choose().dir, N, "no data anywhere: new folder");
        world(O, 1);
        assert.strictEqual(bridgedir.choose().dir, O, "only old has world.json");
        assert.strictEqual(bridgedir.choose().which, "old");
        fs.mkdirSync(N, { recursive: true });
        fs.writeFileSync(path.join(N, "hub.token"), "x");
        assert.strictEqual(bridgedir.choose().dir, O, "new folder exists (hub files) but no world.json");
        world(N, 2, 60000);
        assert.strictEqual(bridgedir.choose().dir, O, "new world.json older than old");
        world(N, 3);
        assert.strictEqual(bridgedir.choose().dir, N, "new world.json newest");
        world(O, 4, 5000);
        assert.strictEqual(bridgedir.choose().dir, N, "old stopped updating");
        process.env.RRMAP_BRIDGE = path.join(app, "custom");
        assert.strictEqual(bridgedir.choose().dir, path.join(app, "custom"), "RRMAP_BRIDGE pins the folder");
    });
    fs.rmSync(app, { recursive: true, force: true });
});

test("bridge(): reads and command appends follow the active folder; pinned bridge stays put", () => {
    const app = tmpAppData();
    withEnv(app, () => {
        const N = path.join(app, "RailLink"), O = path.join(app, "RROxBridge");
        world(O, 1);
        const b = makeBridge();
        assert.strictEqual(b.bridgeDir(), O);
        assert.strictEqual(b.readSnapshot("world.json").data.seq, 1);
        const r1 = b.appendCommand({ cmd: "ping", args: {} });
        assert.strictEqual(r1.id, 1);
        assert.ok(fs.existsSync(path.join(O, "inbox.jsonl")), "command went to the old folder the old RRWorld reads");
        assert.ok(!fs.existsSync(path.join(N, "inbox.jsonl")));
        // game restarted onto the new RRWorld: it migrated ipc_seq / inbox and writes the new folder
        fs.mkdirSync(N, { recursive: true });
        fs.copyFileSync(path.join(O, "inbox.jsonl"), path.join(N, "inbox.jsonl"));
        world(N, 2);
        assert.strictEqual(b.bridgeDir(), N);
        assert.strictEqual(b.readSnapshot("world.json").data.seq, 2);
        const r2 = b.appendCommand({ cmd: "ping", args: {} });
        assert.strictEqual(r2.id, 2, "id keeps climbing from the copied inbox");
        assert.ok(fs.readFileSync(path.join(N, "inbox.jsonl"), "utf8").includes('"id":2'));
        assert.ok(!fs.readFileSync(path.join(O, "inbox.jsonl"), "utf8").includes('"id":2'));
        const pinned = makeBridge(O);
        assert.strictEqual(pinned.bridgeDir(), O);
    });
    fs.rmSync(app, { recursive: true, force: true });
});

function getJson(port, p) {
    return new Promise((resolve, reject) => {
        http.get({ host: "127.0.0.1", port, path: p }, (res) => {
            let s = ""; res.on("data", (c) => s += c); res.on("end", () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
        }).on("error", reject);
    });
}
function sealed(obj) {
    // RRWorld seals snapshots with bytes (10 digits) and complete: true
    let s = JSON.stringify(Object.assign({}, obj, { bytes: "0000000000", complete: true }));
    const n = String(Buffer.byteLength(s)).padStart(10, "0");
    return s.replace('"bytes":"0000000000"', '"bytes":"' + n + '"');
}

test("server + hub: serve the old folder while it is freshest, switch to the new one when it becomes freshest", async () => {
    const app = tmpAppData();
    const N = path.join(app, "RailLink"), O = path.join(app, "RROxBridge");
    world(O, 1);
    fs.writeFileSync(path.join(O, "world.json"), sealed({ seq: 1, boot_id: "old", t: Math.floor(Date.now() / 1000), level: "OldMap" }));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "xzx53-root-"));
    const port = 48000 + Math.floor(Math.random() * 500), hport = port + 600;
    const env = Object.assign({}, process.env, { APPDATA: app, RRMAP_PORT: String(port), RRHUB_PORT: String(hport),
        RRMAP_ROOT: path.join(__dirname, ".."), RRMAP_DATA: path.join(root, "data"), RRHUB_LOGS: path.join(root, "logs"), RRMAP_NO_GIT_ART: "1" });
    delete env.RRMAP_BRIDGE;
    const kids = [];
    try {
        kids.push(spawn(process.execPath, [path.join(__dirname, "..", "hub.js")], { env, stdio: "ignore" }));
        kids.push(spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env, stdio: "ignore" }));
        let st = null;
        for (let i = 0; i < 40 && !st; i++) { await new Promise((r) => setTimeout(r, 250)); try { st = await getJson(port, "/api/status"); } catch (e) {} }
        assert.ok(st, "server started");
        assert.strictEqual(path.resolve(st.bridge), path.resolve(O));
        assert.strictEqual(st.bridge_folder, "old");
        let w = await getJson(port, "/api/world");
        assert.strictEqual(w.level, "OldMap");
        // hub wrote its files in both folders, same token
        for (let i = 0; i < 20 && !(fs.existsSync(path.join(N, "hub.json")) && fs.existsSync(path.join(O, "hub.json"))); i++) await new Promise((r) => setTimeout(r, 250));
        assert.ok(fs.existsSync(path.join(O, "hub.json")), "hub.json in old folder");
        assert.ok(fs.existsSync(path.join(N, "hub.json")), "hub.json in new folder");
        assert.strictEqual(fs.readFileSync(path.join(N, "hub.token"), "utf8"), fs.readFileSync(path.join(O, "hub.token"), "utf8"));
        // new RRWorld starts writing the new folder
        await new Promise((r) => setTimeout(r, 20));
        fs.writeFileSync(path.join(N, "world.json"), sealed({ seq: 2, boot_id: "new", t: Math.floor(Date.now() / 1000), level: "NewMap" }));
        let ok = false;
        for (let i = 0; i < 30 && !ok; i++) {
            await new Promise((r) => setTimeout(r, 250));
            st = await getJson(port, "/api/status");
            w = await getJson(port, "/api/world");
            ok = st.bridge_folder === "new" && w.level === "NewMap";
        }
        assert.ok(ok, "switched to the new folder: " + JSON.stringify({ b: st.bridge, f: st.bridge_folder, level: w.level }));
        assert.strictEqual(path.resolve(st.bridge), path.resolve(N));
    } finally {
        kids.forEach((k) => { try { k.kill(); } catch (e) {} });
        await new Promise((r) => setTimeout(r, 300));
        fs.rmSync(app, { recursive: true, force: true });
        fs.rmSync(root, { recursive: true, force: true });
    }
});
