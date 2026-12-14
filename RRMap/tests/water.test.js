// XZX-47 Fill water + autofire line, map side: node --test RRMap/tests/water.test.js
// fillWhy gating, result text, the bridge's validation of fill_water, the two-click button on a fake DOM, the
// autofire line in autopilot.js / autopilot-ui.js, and index.html order. Never touches the live bridge.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const W = require("../public/water-ui.js");
const AP = require("../public/autopilot.js");
const makeBridge = require("../bridge.js");

const LOCO = { id: "AB12", loco: true, speed: 0, boiler: { water: 3883, water_max: 4000 } };
const OK = { features: { fill_water: true }, canCommand: true, canControl: true, hasTender: true };

function fakeDom() {
    function node(tag) {
        return { tagName: String(tag).toUpperCase(), children: [], className: "", textContent: "", attrs: {}, listeners: {}, disabled: false, hidden: false, title: "",
            appendChild(c) { this.children.push(c); c.parent = this; return c; },
            setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, fn) { this.listeners[k] = fn; } };
    }
    return { createElement: node };
}
function find(n, pred, out) {
    out = out || [];
    if (pred(n)) out.push(n);
    (n.children || []).forEach((c) => find(c, pred, out));
    return out;
}

test("fillWhy: allowed only for a stopped loco, full control, hosting, new RRWorld build", () => {
    assert.strictEqual(W.fillWhy(LOCO, OK), "");
    assert.match(W.fillWhy(LOCO, Object.assign({}, OK, { features: {} })), /Restart the game/);
    assert.match(W.fillWhy(LOCO, Object.assign({}, OK, { features: { fill_water: false } })), /Restart the game/);
    assert.match(W.fillWhy(LOCO, Object.assign({}, OK, { canCommand: false })), /host in a loaded world/);
    assert.match(W.fillWhy(LOCO, Object.assign({}, OK, { canControl: false })), /View-only link/);
    assert.match(W.fillWhy(Object.assign({}, LOCO, { speed: 0.3 }), OK), /Stop the loco first .*0\.7 mph/);
    assert.match(W.fillWhy(LOCO, Object.assign({}, OK, { speed: -0.25 })), /Stop the loco first/, "live speed from ctx, either direction");
    assert.strictEqual(W.fillWhy(Object.assign({}, LOCO, { speed: 0.2 }), OK), "", "0.2 m/s = 0.45 mph is fine");
    assert.match(W.fillWhy({ id: "X", loco: false }, OK), /locomotives/);
    assert.match(W.fillWhy({ id: "X", loco: true, boiler: null }, Object.assign({}, OK, { hasTender: false })), /no boiler or tender water/);
    assert.strictEqual(W.fillWhy({ id: "X", loco: true, boiler: null }, OK), "", "tender only still works");
});

test("resultText: 'Filled X -> Y' with arrows; failures say so", () => {
    assert.strictEqual(W.resultText({ ok: true, msg: "filled boiler 3,883 -> 4,000 of 4,000 (ChangeWater adds); tender 2,000 -> 3,000 of 3,000 (SetAmountWater)" }),
        "Filled boiler 3,883 \u2192 4,000 of 4,000 (ChangeWater adds); tender 2,000 \u2192 3,000 of 3,000 (SetAmountWater)");
    assert.match(W.resultText({ ok: false, msg: "moving (0.7 mph): stop the loco first (under 0.5 mph)" }), /^Not filled: moving/);
    assert.match(W.resultText(null), /No answer/);
    assert.deepStrictEqual(W.buildArgs("AB12"), { args: { id: "AB12" } });
    assert.ok(W.buildArgs("").error);
});

test("bridge: fill_water takes only a hex id", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rl-water-"));
    try {
        const b = makeBridge(dir);
        assert.deepStrictEqual(b.buildCommand({ cmd: "fill_water", args: { id: "ab12", amount: 9999, extra: "x" } }), { cmd: "fill_water", args: { id: "AB12" } });
        assert.throws(() => b.buildCommand({ cmd: "fill_water", args: {} }), /bad id/);
        assert.throws(() => b.buildCommand({ cmd: "fill_water", args: { id: "zz" } }), /bad id/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function mount(ctx, item) {
    W._reset();
    const doc = fakeDom();
    const el = doc.createElement("div");
    const sent = [];
    let ack = null;
    const host = { document: doc, later() {}, ctx: () => ctx,
        sendCommand: (cmd, args, opts) => { sent.push({ cmd, args }); ack = opts.onAck; return Promise.resolve({ id: 1 }); } };
    W.addFillButton(el, item || LOCO, host);
    const btn = find(el, (n) => n.tagName === "BUTTON")[0];
    const result = find(el, (n) => /fill-water-result/.test(n.className))[0];
    return { el, btn, result, sent, ack: (ev) => ack(ev), host, doc };
}

test("button: first click asks to confirm, second sends fill_water, ack shows Filled X -> Y", async () => {
    const m = mount(OK);
    assert.strictEqual(m.btn.textContent, "Fill water");
    assert.strictEqual(m.btn.disabled, false);
    m.btn.listeners.click();
    assert.strictEqual(m.sent.length, 0, "the first click only asks");
    assert.match(m.btn.textContent, /Click again/);
    m.btn.listeners.click();
    assert.deepStrictEqual(m.sent, [{ cmd: "fill_water", args: { id: "AB12" } }]);
    assert.strictEqual(m.btn.disabled, true, "busy while waiting for the ack");
    m.ack({ ok: true, msg: "filled boiler 3,883 -> 4,000 of 4,000 (ChangeWater adds)" });
    assert.strictEqual(m.result.textContent, "Filled boiler 3,883 \u2192 4,000 of 4,000 (ChangeWater adds)");
    assert.strictEqual(m.btn.textContent, "Fill water");
    assert.strictEqual(m.btn.disabled, false);
    // the result survives a rebuild of the supplies box (new world.json)
    const el2 = m.doc.createElement("div");
    W.addFillButton(el2, LOCO, m.host);
    assert.strictEqual(find(el2, (n) => /fill-water-result/.test(n.className))[0].textContent, m.result.textContent);
});

test("button gating: disabled with the reason for view-only, client, moving and old builds; never sends", () => {
    for (const ctx of [Object.assign({}, OK, { canControl: false }), Object.assign({}, OK, { canCommand: false }),
        Object.assign({}, OK, { speed: 1.5 }), Object.assign({}, OK, { features: {} })]) {
        const m = mount(ctx);
        assert.strictEqual(m.btn.disabled, true);
        assert.ok(m.btn.title.length > 10);
        m.btn.listeners.click(); m.btn.listeners.click();
        assert.strictEqual(m.sent.length, 0);
    }
});

test("button: a failed ack is shown as Not filled", () => {
    const m = mount(OK);
    m.btn.listeners.click(); m.btn.listeners.click();
    m.ack({ ok: false, msg: "not host" });
    assert.strictEqual(m.result.textContent, "Not filled: not host");
    assert.match(m.result.className, /bad/);
});

test("autofire line: firing / tender low / failed; nothing for older RRWorld", () => {
    assert.strictEqual(AP.fireText({ autofire_state: "firing from tender", firebox_pct: 42 }), "Firing from tender (firebox 42%)");
    assert.strictEqual(AP.fireText({ autofire_state: "tender fuel low", tender_fuel: 1.46, firebox_pct: 30 }), "Tender fuel low (1.5 left) (firebox 30%)");
    assert.match(AP.fireText({ autofire_state: "setter failed" }), /Autofire stopped/);
    assert.strictEqual(AP.fireText({ autofire_state: "ok", firebox_pct: 70 }), "");
    assert.strictEqual(AP.fireText({ autofire_state: "player aboard" }), "");
    assert.strictEqual(AP.fireText({ active: true, mode: "cruise" }), "");
    assert.match(AP.fireText({ autofire_state: "firing from tender", autofire_water: "feeding water" }), /feeding water from tender/);
    assert.strictEqual(AP.fireLow({ autofire_state: "tender fuel low" }), true);
    assert.strictEqual(AP.fireLow({ autofire_state: "firing from tender" }), false);
});

test("autopilot-ui shows the autofire text on the steam line (orange when the tender is low)", async () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "public", "autopilot-ui.js"), "utf8");
    const doc = (function () {
        function node(tag) {
            return { tagName: String(tag).toUpperCase(), children: [], className: "", textContent: "", attrs: {}, listeners: {}, disabled: false, hidden: false,
                appendChild(c) { this.children.push(c); c.parent = this; return c; },
                setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, fn) { this.listeners[k] = fn; } };
        }
        const body = node("body"); body.contains = () => true;
        return { createElement: node, body: body, getElementById: () => null };
    })();
    const store = {};
    const ls = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
    const win = { RailAutopilot: AP, localStorage: ls };
    const fetchStub = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ local: true }) });
    new Function("window", "document", "fetch", "setInterval", "localStorage", src)(win, doc, fetchStub, () => 0, ls);
    const RUN = { active: true, id: "L1", mode: "cruise", target_ms: 8.94, phase: "cruising", loco_count: 1, hold_pressure: true,
        cutoff_state: "holding 80%", cutoff: 0.8, boiler_psi: 150, boiler_max_psi: 160, boiler_pct: 94,
        autofire_state: "tender fuel low", tender_fuel: 1.5, firebox_pct: 30 };
    const world = { t: 100, host: true, features: { autopilot: true, engines: true }, autopilots: [RUN] };
    const STEAM = { id: "L1", loco: true, boiler: { pressure: 150, pressure_max: 160 } };
    const ui = win.RailAutopilotUI.create({ getWorld: () => world, canCommand: () => true, features: () => world.features, setHint() {},
        frameById: () => STEAM, sendCommand: () => Promise.resolve({}) });
    await new Promise((r) => setImmediate(r));
    const panel = doc.createElement("div");
    ui.addEnginePanel(panel, STEAM);
    ui.refresh();
    const line = find(panel, (n) => /ap-steam/.test(n.className))[0];
    assert.ok(line, "steam line exists");
    assert.match(line.textContent, /Cutoff 80% .* Tender fuel low \(1\.5 left\) \(firebox 30%\)/);
    assert.match(line.className, /low/);
});

test("index.html loads water-ui.js before map.js; map.js wires the button by the boiler water bar", () => {
    const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
    assert.ok(html.indexOf("/water-ui.js") > 0 && html.indexOf("/water-ui.js") < html.indexOf("/map.js"));
    const map = fs.readFileSync(path.join(__dirname, "..", "public", "map.js"), "utf8");
    const i = map.indexOf('addBar(el, "Boiler water"');
    assert.ok(i > 0 && map.indexOf("RailWater.addFillButton", i) > i && map.indexOf("RailWater.addFillButton", i) < map.indexOf('"Firebox fuel"', i));
});
