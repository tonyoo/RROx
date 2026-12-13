// XZX-44 hold boiler pressure with the cutoff, map side: node --test RRMap/tests/cutoff.test.js
// steamText / isSteam / builders, the bridge's validation of the new fields, and autopilot-ui.js on a fake DOM
// (steam line, the "Hold pressure (cutoff)" switch, permission gating, live toggle vs. preference for the next engage).
// Writes only to a temp folder (never the live bridge).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const AP = require("../public/autopilot.js");
const makeBridge = require("../bridge.js");

const STEAM = { id: "L1", loco: true, boiler: { pressure: 150, pressure_max: 160 } };
const DIESELISH = { id: "L2", loco: true, boiler: null };

test("isSteam: a boiler with a max pressure", () => {
    assert.strictEqual(AP.isSteam(STEAM), true);
    assert.strictEqual(AP.isSteam(DIESELISH), false);
    assert.strictEqual(AP.isSteam({ boiler: { pressure: 100 } }), false);
    assert.strictEqual(AP.isSteam(null), false);
});

test("steamText: cutoff %, boiler psi of max, state; empty without a boiler", () => {
    assert.strictEqual(AP.steamText({ cutoff: 0.62, boiler_psi: 127.6, boiler_max_psi: 160, cutoff_state: "saving steam" }),
        "Cutoff 62% \u00b7 Boiler 128 psi (of 160) \u00b7 notching back to save steam");
    assert.strictEqual(AP.steamText({ cutoff: 0.8, boiler_psi: 160, boiler_max_psi: 160, cutoff_state: "full" }), "Cutoff 80% \u00b7 Boiler 160 psi (of 160)");
    assert.strictEqual(AP.steamText({ cutoff: 0.2, boiler_psi: 100, boiler_max_psi: 130, cutoff_state: "at floor" }), "Cutoff 20% \u00b7 Boiler 100 psi (of 130) \u00b7 at the shortest cutoff");
    assert.match(AP.steamText({ cutoff: 0.5, boiler_psi: 140, boiler_max_psi: 160, cutoff_state: "off" }), /hold off$/);
    assert.match(AP.steamText({ cutoff: 0.5, boiler_psi: 140, boiler_max_psi: 160, cutoff_state: "setter failed" }), /did not respond/);
    assert.strictEqual(AP.steamText({ cutoff: 0.6, cutoff_state: "no boiler" }), "");
    assert.strictEqual(AP.steamText({ active: true, mode: "cruise" }), "", "older RRWorld: no fields, no line");
    assert.strictEqual(AP.steamText(null), "");
    assert.strictEqual(AP.steamText({ cutoff: 0.8, boiler_psi: 150, boiler_max_psi: 160, cutoff_state: "holding 80%" }), "Cutoff 80% \u00b7 Boiler 150 psi (of 160) \u00b7 holding 80%");
    assert.strictEqual(AP.steamText({ cutoff: 0.95, boiler_psi: 150, boiler_max_psi: 160, cutoff_state: "extra power" }), "Cutoff 95% \u00b7 Boiler 150 psi (of 160) \u00b7 extra power");
    assert.match(AP.steamText({ cutoff: 0.9, boiler_psi: 150, boiler_max_psi: 160, cutoff_state: "easing to 80%" }), /easing back to 80%$/);
    assert.strictEqual(AP.steamLow({ boiler_pct: 84 }), true);
    assert.strictEqual(AP.steamLow({ boiler_pct: 79 }), true);
    assert.strictEqual(AP.steamLow({ boiler_pct: 92 }), false);
    assert.strictEqual(AP.holdLabel(true), "Hold pressure (cutoff): ON");
    assert.strictEqual(AP.holdLabel(false), "Hold pressure (cutoff): OFF");
});

test("builders: cruise / auto-stop carry hold_pressure only when given; hold_pressure command", () => {
    assert.deepStrictEqual(AP.buildCruise("L1", 8).args, { action: "engage", id: "L1", mode: "cruise", target_ms: 8 });
    assert.deepStrictEqual(AP.buildCruise("L1", 8, false).args, { action: "engage", id: "L1", mode: "cruise", target_ms: 8, hold_pressure: false });
    assert.deepStrictEqual(AP.buildHoldPressure("L1", true).args, { action: "hold_pressure", id: "L1", enabled: true });
    assert.ok(AP.buildHoldPressure("L1", "yes").error);
    assert.ok(AP.buildHoldPressure(null, true).error);
});

test("bridge: hold_pressure action and engage field validated", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rl-cutoff-"));
    try {
        const b = makeBridge(dir);
        assert.deepStrictEqual(b.buildCommand({ cmd: "autopilot", args: { action: "hold_pressure", id: "ab12", enabled: false } }).args,
            { action: "hold_pressure", id: "AB12", enabled: false });
        assert.throws(() => b.buildCommand({ cmd: "autopilot", args: { action: "hold_pressure", id: "ab12", enabled: "no" } }), /enabled/);
        assert.throws(() => b.buildCommand({ cmd: "autopilot", args: { action: "hold_pressure", enabled: true } }));
        assert.deepStrictEqual(b.buildCommand({ cmd: "autopilot", args: { action: "engage", id: "ab12", mode: "cruise", target_ms: 8, hold_pressure: true } }).args,
            { action: "engage", id: "AB12", mode: "cruise", target_ms: 8, hold_pressure: true });
        assert.throws(() => b.buildCommand({ cmd: "autopilot", args: { action: "engage", id: "ab12", mode: "cruise", target_ms: 8, hold_pressure: 1 } }), /hold_pressure/);
        assert.deepStrictEqual(b.buildCommand({ cmd: "autopilot", args: { action: "engage", id: "ab12", mode: "cruise", target_ms: 8 } }).args,
            { action: "engage", id: "AB12", mode: "cruise", target_ms: 8 }, "no field when the map does not send one");
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ---- autopilot-ui.js on a fake DOM ----
function fakeDom() {
    function node(tag) {
        return { tagName: String(tag).toUpperCase(), children: [], className: "", textContent: "", attrs: {}, listeners: {}, disabled: false, hidden: false,
            appendChild(c) { this.children.push(c); c.parent = this; return c; },
            setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, fn) { this.listeners[k] = fn; } };
    }
    const body = node("body");
    body.contains = () => true;
    return { createElement: node, body: body, getElementById: () => null };
}
function all(n, pred, out) {
    out = out || [];
    if (pred(n)) out.push(n);
    (n.children || []).forEach((c) => all(c, pred, out));
    return out;
}
async function loadUi(me, autopilots) {
    const src = fs.readFileSync(path.join(__dirname, "..", "public", "autopilot-ui.js"), "utf8");
    const sent = [], store = {};
    const ls = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
    const win = { RailAutopilot: AP, localStorage: ls };
    const doc = fakeDom();
    const fetchStub = () => Promise.resolve({ ok: true, json: () => Promise.resolve(me) });
    let tick = null;
    const fn = new Function("window", "document", "fetch", "setInterval", "localStorage", src);
    fn(win, doc, fetchStub, (f) => { tick = f; return 0; }, ls);
    const world = { t: 100, host: true, features: { autopilot: true, engines: true }, autopilots: autopilots || [] };
    const frames = { L1: STEAM, L2: DIESELISH };
    const ui = win.RailAutopilotUI.create({
        getWorld: () => world, canCommand: () => true, features: () => world.features, setHint() {},
        frameById: (id) => frames[id] || null,
        sendCommand: (cmd, args) => { sent.push({ cmd, args }); return Promise.resolve({}); },
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    return { ui, doc, sent, world, store, refresh: () => ui.refresh() };
}
const RUN = { active: true, id: "L1", mode: "cruise", target_ms: 8.94, phase: "cruising", loco_count: 1,
    hold_pressure: true, cutoff_state: "saving steam", cutoff: 0.55, cutoff_max: 0.8, cutoff_min: 0.2, boiler_psi: 121.4, boiler_max_psi: 160, boiler_pct: 76 };

test("loco panel: steam line under the badge; Hold pressure switch only for steam locos and full / local sessions", async () => {
    for (const me of [{ local: true }, { local: false, role: "full" }]) {
        const { ui, doc } = await loadUi(me, [RUN]);
        const panel = doc.createElement("div");
        ui.addEnginePanel(panel, STEAM);
        const line = all(panel, (n) => /ap-steam/.test(n.className))[0];
        assert.ok(line && !line.hidden);
        assert.strictEqual(line.textContent, "Cutoff 55% \u00b7 Boiler 121 psi (of 160) \u00b7 notching back to save steam");
        assert.match(line.className, /low/);
        const sw = all(panel, (n) => n.tagName === "BUTTON" && /Hold pressure/.test(n.textContent));
        assert.strictEqual(sw.length, 1);
        assert.strictEqual(sw[0].textContent, "Hold pressure (cutoff): ON");
        assert.ok(!sw[0].disabled);
        const other = doc.createElement("div");
        ui.addEnginePanel(other, DIESELISH);
        assert.strictEqual(all(other, (n) => /Hold pressure/.test(n.textContent)).length, 0, "no switch on a loco without a boiler");
    }
    const { ui, doc } = await loadUi({ local: false, role: "view" }, [RUN]);
    const panel = doc.createElement("div");
    ui.addEnginePanel(panel, STEAM);
    assert.strictEqual(all(panel, (n) => n.tagName === "BUTTON").length, 0, "view-only: no switch");
    assert.match(all(panel, (n) => /ap-steam/.test(n.className))[0].textContent, /Cutoff 55%/, "view-only still sees the line");
});

test("switch while the train runs: sends hold_pressure for that train; the ON/OFF follows world.json", async () => {
    const { ui, doc, sent, world, store } = await loadUi({ local: true }, [Object.assign({}, RUN)]);
    const panel = doc.createElement("div");
    ui.addEnginePanel(panel, STEAM);
    const sw = all(panel, (n) => n.tagName === "BUTTON" && /Hold pressure/.test(n.textContent))[0];
    sw.listeners.click();
    assert.deepStrictEqual(sent[sent.length - 1], { cmd: "autopilot", args: { action: "hold_pressure", id: "L1", enabled: false } });
    assert.strictEqual(sw.textContent, "Hold pressure (cutoff): OFF", "shows the pending value at once");
    assert.strictEqual(store["raillink.autopilot.holdPressure"], "off");
    world.autopilots = [Object.assign({}, RUN, { hold_pressure: false, cutoff_state: "off" })];
    ui.refresh();
    assert.strictEqual(sw.textContent, "Hold pressure (cutoff): OFF");
    assert.match(all(panel, (n) => /ap-steam/.test(n.className))[0].textContent, /hold off/);
});

test("switch with no autopilot running: a preference carried by the next engage (steam locos only)", async () => {
    const { ui, doc, sent } = await loadUi({ local: true }, []);
    const panel = doc.createElement("div");
    ui.addEnginePanel(panel, STEAM);
    const line = all(panel, (n) => /ap-steam/.test(n.className))[0];
    assert.ok(line.hidden, "no line while nothing runs");
    const sw = all(panel, (n) => n.tagName === "BUTTON" && /Hold pressure/.test(n.textContent))[0];
    assert.strictEqual(sw.textContent, "Hold pressure (cutoff): ON", "default ON");
    const engage = all(panel, (n) => n.tagName === "BUTTON" && n.textContent === "Engage cruise")[0];
    engage.listeners.click();
    assert.strictEqual(sent[0].args.hold_pressure, true);
    sw.listeners.click();
    assert.strictEqual(sent.length, 1, "nothing sent: no train running");
    assert.strictEqual(sw.textContent, "Hold pressure (cutoff): OFF");
    engage.listeners.click();
    assert.strictEqual(sent[1].args.hold_pressure, false);
    const p2 = doc.createElement("div");
    ui.addEnginePanel(p2, DIESELISH);
    all(p2, (n) => n.tagName === "BUTTON" && n.textContent === "Engage cruise")[0].listeners.click();
    assert.ok(!("hold_pressure" in sent[2].args), "no field for a loco without a boiler");
});

test("route panel: the switch shows for a steam loco and auto-stop carries hold_pressure", async () => {
    const { ui, doc, sent } = await loadUi({ local: true }, []);
    const prof = [];
    for (let i = 0; i <= 60; i++) prof.push({ d: i * 500, x: 100000 + i * 500, y: 50000, z: 2000, grade: 0 });
    const cars = [{ id: "A1", x: 99000, y: 50000, z: 2000, mass_kg: 15000 }, Object.assign({}, STEAM, { x: 97800, y: 50000, z: 2000, mass_kg: 57000 })];
    const route = { flip: false, result: { length: 30000, reversed: false, segments: [], switches: [] },
        plan: { switches: [], aligned: 0, misaligned: [], conflicts: [], commands: [] }, profile: { points: prof } };
    const rp = doc.createElement("div");
    ui.routeExtras(rp, { route: route, trainInfo: { consist: { cars: cars, lead: cars[1] } } });
    const sw = all(rp, (n) => n.tagName === "BUTTON" && /Hold pressure/.test(n.textContent));
    assert.strictEqual(sw.length, 1);
    sw[0].listeners.click();
    const b = all(rp, (n) => n.tagName === "BUTTON" && /Auto-stop at destination/.test(n.textContent))[0];
    b.listeners.click();
    assert.strictEqual(sent[0].args.mode, "auto_stop");
    assert.strictEqual(sent[0].args.hold_pressure, false);
});
