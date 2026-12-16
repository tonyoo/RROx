// XZX-56: the cruise target speed is kept per train (localStorage raillink.autopilot.mphByTrain), not in one shared
// value. node --test RRMap/tests/cruise_per_train.test.js   (fake DOM, never talks to a live bridge)
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const AP = require("../public/autopilot.js");
const MU = require("../public/mu.js");

function fakeDom() {
    function node(tag) {
        return { tagName: String(tag).toUpperCase(), children: [], className: "", textContent: "", attrs: {}, listeners: {}, disabled: false,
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
const input = (p) => all(p, (n) => n.tagName === "INPUT")[0];
const btn = (p, re) => all(p, (n) => n.tagName === "BUTTON").filter((b) => re.test(b.textContent))[0];
const ms = (mph) => Math.round(AP.mphToMs(mph) * 100) / 100;

function storage(init) {
    const data = Object.assign({}, init || {});
    return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); } };
}

// Two separate trains: A = loco 1A + car 1B, B = loco 2A + car 2B. M = MU train: locos 3A and 3C with 3B between.
function frames() {
    const list = [
        { id: "1A", loco: true, x: 0, y: 0, coupled_rear: "1B" }, { id: "1B", x: -1200, y: 0, coupled_front: "1A" },
        { id: "2A", loco: true, x: 0, y: 5000, coupled_rear: "2B" }, { id: "2B", x: -1200, y: 5000, coupled_front: "2A" },
        { id: "3A", loco: true, coupled_rear: "3B" }, { id: "3B", coupled_front: "3A", coupled_rear: "3C" },
        { id: "3C", loco: true, coupled_front: "3B" },
    ];
    const byId = {};
    list.forEach((f) => { byId[f.id] = f; });
    const consistOf = (item) => {
        const cars = [byId[item.id] || item];
        for (let f = cars[0]; f.coupled_front && byId[f.coupled_front]; f = byId[f.coupled_front]) cars.unshift(byId[f.coupled_front]);
        for (let f = cars[cars.length - 1]; f.coupled_rear && byId[f.coupled_rear]; f = byId[f.coupled_rear]) cars.push(byId[f.coupled_rear]);
        return { cars: cars, lead: cars.find((c) => c.loco) || null };
    };
    return { frameById: (id) => byId[String(id).toUpperCase()] || null, consistOf };
}

async function loadUi(store, list, mu) {
    const src = fs.readFileSync(path.join(__dirname, "..", "public", "autopilot-ui.js"), "utf8");
    const sent = [];
    const win = { RailAutopilot: AP, RailMU: MU, localStorage: store };
    const doc = fakeDom();
    const fetchStub = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ local: true }) });
    new Function("window", "document", "fetch", "setInterval", "localStorage", src)(win, doc, fetchStub, () => 0, store);
    const t = frames();
    const world = { t: 100, host: true, features: { autopilot: true, engines: true }, autopilots: list || [], mu: mu };
    const ui = win.RailAutopilotUI.create({
        getWorld: () => world, frameById: t.frameById, frameTitle: (f) => "Loco " + f.id, consistOf: t.consistOf,
        canCommand: () => true, features: () => world.features, setHint() {},
        sendCommand: (cmd, args) => { sent.push({ cmd, args }); return Promise.resolve({}); },
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    // open a loco's panel (what selecting it on the map does) and return the panel
    const open = (id) => { const p = doc.createElement("div"); ui.addEnginePanel(p, t.frameById(id)); return p; };
    const setTarget = (id, mph) => { const p = open(id); const i = input(p); i.value = String(mph); i.listeners.change(); return p; };
    return { ui, doc, sent, world, open, setTarget, t };
}

test("two trains keep their own cruise targets; switching the selection shows each train's own", async () => {
    const store = storage();
    const h = await loadUi(store);
    assert.strictEqual(input(h.open("1A")).value, "15", "default 15 mph");
    h.setTarget("1A", 25);
    h.setTarget("2A", 10);
    // switch back and forth: each panel shows its own train's target
    assert.strictEqual(input(h.open("1A")).value, "25");
    assert.strictEqual(input(h.open("2A")).value, "10");
    assert.strictEqual(input(h.open("1A")).value, "25");
    // Engage cruise on each sends that train's own target
    let p = h.open("1A");
    btn(p, /^Engage cruise$/).listeners.click();
    p = h.open("2A");
    btn(p, /^Engage cruise$/).listeners.click();
    assert.deepStrictEqual(h.sent.map((s) => [s.args.id, s.args.target_ms]), [["1A", ms(25)], ["2A", ms(10)]]);
    // changing A does not touch B
    h.setTarget("1A", 30);
    assert.strictEqual(input(h.open("2A")).value, "10");
    assert.strictEqual(input(h.open("1A")).value, "30");
    const m = JSON.parse(store.data["raillink.autopilot.mphByTrain"]);
    assert.strictEqual(m["1A"], 30);
    assert.strictEqual(m["2A"], 10);
    assert.strictEqual(store.data["raillink.autopilot.mph"], undefined, "the old shared key is not written");
});

test("re-engaging uses the train's own target; disengage keeps it", async () => {
    const h = await loadUi(storage());
    h.setTarget("1A", 22);
    h.setTarget("2A", 8);
    for (const id of ["1A", "2A", "1A"]) {
        const p = h.open(id);
        btn(p, /^Engage cruise$/).listeners.click();
        btn(p, /^Disengage$/).listeners.click();
    }
    const eng = h.sent.filter((s) => s.args.action === "engage").map((s) => [s.args.id, s.args.target_ms]);
    assert.deepStrictEqual(eng, [["1A", ms(22)], ["2A", ms(8)], ["1A", ms(22)]]);
    // a fresh page (reload) reads the saved per-train targets back
    const saved = storage();
    const a = await loadUi(saved);
    a.setTarget("1A", 22); a.setTarget("2A", 8);
    const b = await loadUi(storage(saved.data));
    assert.strictEqual(input(b.open("1A")).value, "22");
    assert.strictEqual(input(b.open("2A")).value, "8");
});

test("the old shared target is the default for trains without one of their own", async () => {
    const h = await loadUi(storage({ "raillink.autopilot.mph": "18" }));
    assert.strictEqual(input(h.open("1A")).value, "18");
    assert.strictEqual(input(h.open("2A")).value, "18");
    h.setTarget("1A", 28);
    assert.strictEqual(input(h.open("2A")).value, "18", "B keeps the old default");
    assert.strictEqual(input(h.open("1A")).value, "28");
});

test("MU consist: lead and helper loco share one target; another train is unaffected", async () => {
    const mu = { consists: [{ enabled: true, count: 2, locos: [{ id: "3A", facing: 1 }, { id: "3C", facing: 1 }] }] };
    const h = await loadUi(storage(), [], mu);
    h.setTarget("2A", 12);
    h.setTarget("3A", 20);                           // set on the lead
    assert.strictEqual(input(h.open("3C")).value, "20", "helper shows the lead's target");
    h.setTarget("3C", 16);                           // set on the helper
    assert.strictEqual(input(h.open("3A")).value, "16", "lead follows the helper's change");
    const p = h.open("3C");
    btn(p, /^Engage cruise$/).listeners.click();
    assert.strictEqual(h.sent[0].args.target_ms, ms(16));
    assert.strictEqual(input(h.open("2A")).value, "12");
});

test("route panel: auto-stop uses that route train's own cruise target", async () => {
    const h = await loadUi(storage());
    h.setTarget("1A", 25);
    h.setTarget("2A", 10);
    const routeFor = (id) => ({
        trainId: id, flip: false, dest: { x: 1, y: 1 },
        result: { length: 10000, reversed: false, segments: [], switches: [] },
        plan: { switches: [], aligned: 0, misaligned: [], conflicts: [], commands: [] },
        profile: { points: [{ d: 0, x: 0, y: 0, z: 0 }, { d: 5000, x: 5000, y: 0, z: 0 }, { d: 10000, x: 10000, y: 0, z: 0 }] },
    });
    for (const id of ["2A", "1A", "2A"]) {
        const cars = h.t.consistOf(h.t.frameById(id)).cars;
        const p = h.doc.createElement("div");
        h.ui.routeExtras(p, { route: routeFor(id), trainInfo: { consist: { cars: cars, lead: cars[0] } } });
        const b = btn(p, /^Auto-stop at destination/);
        assert.ok(b, "auto-stop button for " + id);
        assert.match(b.textContent, new RegExp("\\(" + (id === "1A" ? 25 : 10) + " mph\\)"));
        b.listeners.click();
    }
    const got = h.sent.filter((s) => s.args.mode === "auto_stop").map((s) => [s.args.id, s.args.target_ms]);
    assert.deepStrictEqual(got, [["2A", ms(10)], ["1A", ms(25)], ["2A", ms(10)]]);
});
