// XZX-64 unload points and unload spotting, map side: node --test RRMap/tests/unloaders.test.js
// unloadersFrom (educt storages with positions, receiver / crane / storage preference, older exports without
// positions, supply points left out), cargo matching, empty detection (within 2%, seen-empty memory), first spot,
// Move next car, direction, the 30 m cap, calibration, status lines, and the popup / spotting box wording.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const R = require("../public/route.js");
const LD = require("../public/loaders.js");

function piece(id, type, a, b, conn, extra) {
    const tan = { x: b.x - a.x, y: b.y - a.y, z: 0 };
    return Object.assign({ id: id, type: type, "class": "BP_SplineTrack_914_" + type, switch: false,
        start: { x: a.x, y: a.y, z: 0 }, end: { x: b.x, y: b.y, z: 0 }, start_tangent: tan, end_tangent: tan,
        connections: Object.assign({ start1: null, end1: null, end2: null, end3: null }, conn) }, extra || {});
}
function yard() {
    return { tracks: [piece("AA", "Track", { x: 0, y: 0 }, { x: 30000, y: 0 }, { end1: null })] };
}
const G = R.buildGraph(yard());
const st0 = () => null;

// Sawmill: educt Log with a receiver at (5000, 450), educt Coal storage at (9000, -450), product Lumber crane.
function sawmill(opts) {
    opts = opts || {};
    const e1 = { role: "educt", id: "E1", type: "Log", holds: ["Log"], amount: 0, max: 100, unlimited: false, cranes: [] };
    const e2 = { role: "educt", id: "E2", type: "Coal", holds: ["Coal"], amount: 0, max: 500, unlimited: false, cranes: [] };
    if (!opts.old) {
        Object.assign(e1, { x: 4800, y: 900, z: 0, yaw: 90, rx: 5000, ry: 450, rz: 0 });
        Object.assign(e2, { x: 9000, y: -450, z: 0, yaw: 0 });
    }
    return { industries: [
        { id: "I1", type: "BP_industry_sawmill_C", name: "Sawmill", x: 7000, y: 1500, z: 0,
            storages: [e1, e2, { role: "product", id: "P1", type: "Lumber", holds: ["Lumber"], amount: 5, max: 100, cranes: [] }] },
        { id: "I2", type: "BP_industry_coaltower_C", name: "CoalTower", x: 2000, y: 300, z: 0,
            storages: [{ role: "educt", id: "E9", type: "Coal", holds: ["Coal"], x: 2000, y: 300 }] },
        { id: "I3", type: "BP_industry_logcamp_C", name: "LogCamp", x: 1000, y: 300, z: 0, storages: [{ role: "product", id: "P3", type: "Log", holds: ["Log"] }] },
    ] };
}
// loco leads toward +x, 3 cars behind: loads given per car
function train(x, loads, opts) {
    opts = opts || {};
    const mk = (id, i, l) => Object.assign({ id: id, x: x - 500 * i, y: 0, z: 0, type: "flatcar_logs", loadable: ["Log", "SteelPipe"],
        caps: { Log: 6, SteelPipe: 7 }, freight_type: l ? l[0] : "None", freight_amount: l ? l[1] : 0,
        coupled_front: i === 1 ? "T1" : "C" + (i - 1), coupled_rear: i === 3 ? null : "C" + (i + 1) }, l && l[2] || {});
    return [
        { id: "L1", loco: true, x: x, y: 0, z: 0, reverser: opts.rev == null ? 0.8 : opts.rev, speed: opts.speed || 0, coupled_front: null, coupled_rear: "T1" },
        { id: "T1", is_tender: true, x: x - 500, y: 0, z: 0, coupled_front: "L1", coupled_rear: "C1" },
        mk("C1", 2, loads[0]), mk("C2", 3, loads[1]), mk("C3", 4, loads[2]),
    ];
}
function site(w, label) { return LD.unloadersFrom(w).filter((u) => !label || u.label === label)[0]; }
function P(cars, extra) {
    const w = (extra && extra.world) || sawmill();
    const u = (extra && extra.loader) || site(w, "Sawmill unload point A");
    return Object.assign({ world: w, graph: G, stateOf: st0, idFor: (id) => id, loader: u, loco: cars[0], consist: cars, mode: "first" }, extra || {});
}

test("unload points from world.json: educt storages, receiver preferred, labels, keys, supply points left out", () => {
    const list = LD.unloadersFrom(sawmill());
    assert.strictEqual(list.length, 2, JSON.stringify(list.map((u) => u.label)));
    const a = list[0], b = list[1];
    assert.strictEqual(a.label, "Sawmill unload point A");
    assert.strictEqual(b.label, "Sawmill unload point B");
    assert.strictEqual(a.kind, "unload");
    assert.strictEqual(a.spotFrom, "receiver");
    assert.deepStrictEqual([a.x, a.y], [5000, 450]);
    assert.deepStrictEqual(a.cargos, ["Log"]);
    assert.strictEqual(b.spotFrom, "storage");
    assert.deepStrictEqual([b.x, b.y], [9000, -450]);
    assert.deepStrictEqual(b.cargos, ["Coal"]);
    assert.strictEqual(a.key, "u:50,5", "keyed by position to the metre, prefixed so it never meets a loader key");
    assert.notStrictEqual(a.key, b.key);
    assert.ok(LD.isUnload(a) && !LD.isUnload(LD.loadersFrom(sawmill())[0] || {}));
    assert.strictEqual(LD.cargosText(a), "Logs");
    assert.ok(!list.some((u) => u.industryName === "CoalTower"), "loco supply points left out");
    assert.ok(!list.some((u) => u.industryName === "LogCamp"), "an industry with only product storages has no unload point");
    assert.deepStrictEqual(LD.unloadersFrom(null), []);
    assert.deepStrictEqual(LD.unloadersFrom({}), []);
});

test("older export without educt positions: one approximate unload point at the industry, taking every input cargo", () => {
    const list = LD.unloadersFrom(sawmill({ old: true }));
    assert.strictEqual(list.length, 1);
    const u = list[0];
    assert.ok(u.approx);
    assert.strictEqual(u.spotFrom, "industry");
    assert.deepStrictEqual([u.x, u.y], [7000, 1500]);
    assert.deepStrictEqual(u.cargos, ["Log", "Coal"]);
    assert.strictEqual(LD.cargosText(u), "Logs, Coal");
    assert.strictEqual(u.label, "Sawmill unload point");
    assert.strictEqual(LD.unloadWord(u), "logs or coal");
});

test("an unloading crane on an educt storage marks the spot; two educts at one spot merge", () => {
    const w = sawmill();
    const e1 = w.industries[0].storages[0];
    delete e1.rx; delete e1.ry;
    e1.cranes = [{ id: "K7", x: 5200, y: 500 }];
    let u = LD.unloadersFrom(w)[0];
    assert.strictEqual(u.spotFrom, "crane");
    assert.deepStrictEqual([u.x, u.y], [5200, 500]);
    const w2 = sawmill();
    Object.assign(w2.industries[0].storages[1], { rx: 5010, ry: 460 });
    const l2 = LD.unloadersFrom(w2);
    assert.strictEqual(l2.length, 1);
    assert.deepStrictEqual(l2[0].cargos, ["Log", "Coal"]);
    assert.strictEqual(l2[0].label, "Sawmill unload point");
});

test("real dumps (older RRWorld): Aurora Falls and Lake Valley give one unload point per industry with inputs", () => {
    for (const f of ["/workspace/xzx62/before/bridge/world.json", "/workspace/xzx62/lake/bridge/world.json"]) {
        if (!fs.existsSync(f)) continue;
        const w = JSON.parse(fs.readFileSync(f, "utf8"));
        const list = LD.unloadersFrom(w);
        const withEduct = w.industries.filter((i) => (i.storages || []).some((s) => s.role === "educt") && !/watertower|coaltower|woodrick|sandhouse/i.test(i.type));
        assert.strictEqual(list.length, withEduct.length, f);
        assert.ok(list.every((u) => u.cargos.length > 0 && u.key.startsWith("u:")));
        assert.ok(list.some((u) => u.industryName === "Sawmill" && u.cargos.indexOf("Log") >= 0));
    }
});

test("cargo matching and empty detection", () => {
    const u = site(sawmill(), "Sawmill unload point A");
    const loaded = { id: "C1", freight_type: "Log", freight_amount: 4, caps: { Log: 6 } };
    const coal = { id: "C2", freight_type: "Coal", freight_amount: 4, caps: { Coal: 10 } };
    const empty = { id: "C3", freight_type: "None", freight_amount: 0 };
    assert.ok(LD.unloadMatch({}, u, loaded));
    assert.ok(!LD.unloadMatch({}, u, coal), "carries cargo this point does not take");
    assert.ok(!LD.unloadMatch({}, u, empty), "an empty car never seen loaded is not part of the run");
    assert.ok(LD.unloadMatch({ hadCargo: { C3: "Log" } }, u, empty), "emptied here: still counted");
    assert.ok(!LD.unloadMatch({ hadCargo: { C3: "Coal" } }, u, empty), "emptied of other cargo: not counted");
    assert.ok(!LD.unloadMatch({}, u, Object.assign({ loco: true }, loaded)));
    const any = { kind: "unload", cargos: [] };
    assert.ok(LD.unloadMatch({}, any, coal), "no cargo list: any loaded car");
    assert.strictEqual(LD.emptiness(loaded).empty, false);
    assert.strictEqual(LD.emptiness({ freight_type: "Log", freight_amount: 0.1, caps: { Log: 6 } }).empty, true, "within 2% of empty");
    assert.strictEqual(LD.emptiness({ freight_type: "Log", freight_amount: 0.2, caps: { Log: 6 } }).empty, false);
    assert.strictEqual(LD.emptiness(empty).empty, true);
    assert.strictEqual(LD.emptiness(loaded, 0).empty, true, "seen empty earlier: stays empty even if a stale reading is higher");
});

test("first spot: nearest loaded car carrying the accepted cargo ahead", () => {
    const cars = train(3500, [["Coal", 5], ["Log", 5], ["Log", 4]]);   // C1 at 2500 loaded with coal, C2/C3 logs
    const p = LD.plan(P(cars));
    assert.ok(!p.error, p.error);
    assert.strictEqual(p.car.id, "C2");
    assert.strictEqual(p.n, 2, "only the log cars count");
    assert.ok(Math.abs(p.moveCm - 3000) < 5, "C2 is 30 m short: " + p.moveCm);
    const b = LD.buildSpot(P(cars));
    assert.ok(!b.error, b.error);
    assert.strictEqual(b.args.mode, "auto_stop");
    assert.ok(Math.abs(b.args.target_ms - 2.7 / 2.2369363) < 0.01, "2.7 mph");
    // already there
    const at = train(6000, [["Log", 5], ["Log", 5], null]);   // C1 at 5000
    const a = LD.plan(P(at));
    assert.ok(a.already, JSON.stringify(a.error || a.text));
    assert.match(a.text, /already at Sawmill unload point A/);
});

test("Move next car: skips the car under the point, empty cars and cars with other cargo", () => {
    // C1 at the point (5000) and emptied, C2 empty already, C3 still loaded with logs
    const cars = train(6000, [null, null, ["Log", 6]]);
    const o = P(cars, { mode: "next", hadCargo: { C1: "Log" } });
    const p = LD.plan(o);
    assert.ok(!p.error, JSON.stringify(p.error || p.text));
    assert.strictEqual(p.car.id, "C3");
    assert.ok(Math.abs(p.moveCm - 1000) < 5, "move " + p.moveCm);
    // C1 under the point still loaded: next loaded car ahead is C3
    const cars2 = train(6000, [["Log", 5], ["Coal", 3], ["Log", 6]]);
    const p2 = LD.plan(P(cars2, { mode: "next" }));
    assert.strictEqual(p2.car.id, "C3");
    // a car seen empty earlier but reading loaded again (stale) is not picked
    const p3 = LD.plan(P(train(6000, [null, ["Log", 5], ["Log", 6]]), { mode: "next", hadCargo: { C1: "Log", C2: "Log" }, seenLow: { C2: 0 } }));
    assert.strictEqual(p3.car.id, "C3");
});

test("all empty, no matching car, last car, direction", () => {
    const done = LD.plan(P(train(6000, [null, null, null]), { mode: "next", hadCargo: { C1: "Log", C2: "Log" } }));
    assert.ok(done.done);
    assert.match(done.text, /All 2 cars are empty/);
    const none = LD.plan(P(train(3500, [["Coal", 3], null, null])));
    assert.ok(none.done);
    assert.match(none.text, /No matching car: no car in this train carries logs/);
    const last = LD.plan(P(train(6000, [["Log", 3], null, null]), { mode: "next" }));
    assert.ok(last.done && last.lastOpen, JSON.stringify(last.error || last.text));
    assert.match(last.text, /last car to unload here/);
    const back = LD.plan(P(train(9000, [["Log", 3], ["Log", 3], ["Log", 3]]), { mode: "next" }));
    assert.ok(back.error && back.flip, JSON.stringify(back));
    assert.match(back.error, /Wrong direction: the next car that carries logs is .* behind the unload point/);
    assert.match(LD.plan(P(train(3500, [["Log", 3]], { rev: 0 }))).error, /reverser is in neutral/);
});

test("30 m cap per move and stopped gating are the same as for loaders", () => {
    const cars = train(500, [["Log", 3], null, null]);   // C1 at -500? loco 500, C1 at -500 -> 55 m short
    const p = LD.plan(P(cars));
    assert.ok(!p.error, p.error);
    assert.ok(p.moveCm <= 3000 + 1e-6, "move " + p.moveCm);
    assert.ok(p.capped);
    assert.strictEqual(LD.buildSpot(P(cars, { speed: 1 })).error, undefined);
    assert.strictEqual(LD.buildSpot(P(train(500, [["Log", 3]], { speed: 1 }))).error, "Stop the train first.");
});

test("status lines and calibrate", () => {
    const cars = train(6000, [["Log", 4], null, ["Log", 6]]);
    const s = LD.status(P(cars));
    assert.match(s.text, /Car 1 of 2 at Sawmill unload point A, loaded \(Logs 4 of 6\)/, s.text);
    const e = LD.status(P(train(6000, [null, null, ["Log", 6]]), { hadCargo: { C1: "Log" } }));
    assert.match(e.text, /Car 1 is empty .* Press Move next car for the next loaded car/, e.text);
    assert.ok(e.full, "ring marks the finished car");
    const all = LD.status(P(train(6000, [null, null, null]), { hadCargo: { C1: "Log" } }));
    assert.match(all.text, /All 1 car is empty/);
    const c = LD.calibrate(P(train(6200, [["Log", 1], null, null])));
    assert.ok(!c.error, c.error);
    assert.ok(Math.abs(c.biasCm - 200) < 3, "bias " + c.biasCm);
    const far = LD.calibrate(P(train(20000, [null, null, null])));
    assert.match(far.error, /Stop the car you just unloaded at the unload point first/);
});

test("full input storage warning; loaders unchanged", () => {
    const w = sawmill();
    w.industries[0].storages[0].amount = 100;
    assert.match(LD.stockWarning(LD.unloadersFrom(w)[0]), /input storage is full/);
    assert.strictEqual(LD.stockWarning(LD.unloadersFrom(sawmill())[0]), "");
});

// ---- UI ----
function fakeDom() {
    function node(tag) {
        return { tagName: String(tag).toUpperCase(), children: [], className: "", textContent: "", attrs: {}, listeners: {}, disabled: false, title: "",
            appendChild(c) { this.children.push(c); c.parent = this; return c; },
            setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, fn) { this.listeners[k] = fn; } };
    }
    return { createElement: node, body: node("body"), getElementById: () => null };
}
function all(n, pred, out) {
    out = out || [];
    if (pred(n)) out.push(n);
    (n.children || []).forEach((c) => all(c, pred, out));
    return out;
}
const btn = (panel, text) => all(panel, (n) => n.tagName === "BUTTON" && n.textContent === text)[0];
function loadUi(opts) {
    opts = opts || {};
    const src = fs.readFileSync(path.join(__dirname, "..", "public", "loaders-ui.js"), "utf8");
    const mem = opts.mem || {};
    const ls = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } };
    const AP = require("../public/autopilot.js");
    const win = { RailLoaders: LD, RailRoute: R, RailAutopilot: AP, localStorage: ls };
    const doc = fakeDom();
    new Function("window", "document", "setInterval", "localStorage", src)(win, doc, () => 0, ls);
    const state = { cars: opts.cars || train(3500, [["Log", 5], ["Coal", 3], ["Log", 4]]), world: opts.world || sawmill() };
    state.world = Object.assign(state.world, { features: { autopilot: true, engines: true } });
    const sent = [], hints = [];
    const ui = win.RailLoadersUI.create({
        getWorld: () => Object.assign({}, state.world, { frames: state.cars }), getTracks: () => yard(),
        frameById: (id) => state.cars.find((c) => c.id === id) || null, frameTitle: (f) => f.id,
        consistOf: () => ({ cars: state.cars, lead: state.cars[0] }), canCommand: () => true,
        features: () => state.world.features, setHint: (h) => hints.push(h), redraw() {}, layerOn: opts.layerOn || (() => true),
        trainFor: () => ({ frameId: "L1", why: "followed" }), autopilotRole: () => ({ local: true, role: "full" }),
        sendCommand: (cmd, args, o) => { sent.push({ cmd, args }); if (o && o.onAck) o.onAck(opts.ack || { ok: true }); },
        ctx: null, worldToScreen: (x, y) => ({ sx: x / 10, sy: -y / 10 }),
    });
    return { ui, doc, sent, hints, state, mem };
}

test("UI: unload popup rows, Spot loaded car, Unload spotting box, Move next car, Stop spotting", () => {
    const u = loadUi();
    const list = u.ui.unloaders();
    assert.strictEqual(list.length, 2);
    const panel = u.doc.createElement("div");
    const rows = [];
    u.ui.addLoaderPanel(panel, list[0], (p, k, v) => rows.push(k + "=" + v));
    assert.ok(rows.indexOf("Takes=Logs") >= 0, rows.join("|"));
    assert.ok(rows.indexOf("Industry=Sawmill") >= 0);
    assert.ok(rows.some((r) => /^Position=freight receiver/.test(r)), rows.join("|"));
    assert.ok(rows.some((r) => /^Track=beside the unload point/.test(r)), rows.join("|"));
    const spot = btn(panel, "Spot loaded car");
    assert.ok(spot && !spot.disabled);
    spot.listeners.click();
    assert.strictEqual(u.sent.length, 1);
    assert.strictEqual(u.sent[0].args.mode, "auto_stop");
    const box = all(panel, (n) => /spotting/.test(n.className) && /unloading/.test(n.className))[0];
    assert.ok(box, "unload spotting box");
    assert.strictEqual(all(box, (n) => n.className === "ap-title")[0].textContent, "Unload spotting");
    assert.ok(btn(box, "Move next car") && btn(box, "Calibrate here") && btn(box, "Stop spotting"));
    assert.match(all(box, (n) => n.className === "route-note")[0].textContent, /beside the unload point.*after a good unload/);
    const sess = JSON.parse(u.mem["raillink-spot-session"]);
    assert.ok(sess["u:50,5"], "session keyed by the unload point: " + Object.keys(sess));
    // the train panel shows the box too
    const tp = u.doc.createElement("div");
    u.ui.addTrainPanel(tp, u.state.cars[2]);
    assert.ok(btn(tp, "Move next car"));
    // Move next car: C1 is spotted? train at 3500, C2 (coal) ..., just check it answers in the box
    btn(tp, "Move next car").listeners.click();
    const res = all(tp, (n) => /spot-result/.test(n.className))[0];
    assert.ok(res.textContent.length > 0, "the result line answers the press");
    assert.doesNotMatch(res.textContent, /loader/);
    btn(tp, "Stop spotting").listeners.click();
    assert.ok(!JSON.parse(u.mem["raillink-spot-session"])["u:50,5"]);
});

test("UI: hit test for unload points, layer toggle, loader hit unaffected", () => {
    const u = loadUi();
    const h = u.ui.hitUnload(500, -45, 10);
    assert.ok(h && h.label === "Sawmill unload point A");
    assert.strictEqual(u.ui.hit(500, -45, 10), null, "no loader there");
    const off = loadUi({ layerOn: (k) => k !== "unloaders" });
    assert.strictEqual(off.ui.hitUnload(500, -45, 10), null, "layer off: not clickable");
});

test("UI: older export popup says the point is at the industry centre", () => {
    const u = loadUi({ world: sawmill({ old: true }) });
    const panel = u.doc.createElement("div");
    const rows = [];
    u.ui.addLoaderPanel(panel, u.ui.unloaders()[0], (p, k, v) => rows.push(k + "=" + v));
    assert.ok(rows.some((r) => /^Position=industry centre/.test(r)), rows.join("|"));
    assert.ok(rows.indexOf("Takes=Logs, Coal") >= 0);
});

test("map.js wires the unload layer, clicks and hover", () => {
    const m = fs.readFileSync(path.join(__dirname, "..", "public", "map.js"), "utf8");
    assert.match(m, /key: "unloaders", label: "Unload points \(spotting\)"/);
    assert.match(m, /hit\.kind === "loader" \|\| hit\.kind === "unloader"/);
    assert.match(m, /hitUnload/);
    const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
    assert.ok(html.indexOf("loaders-ui.js") > 0);
});
